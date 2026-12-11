
#!/usr/bin/env python3
"""Extract recent CALET CGBM flight-trigger samples from the GCN archive.

Standard-library only. Does not classify triggers as confirmed GRBs.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


ARCHIVE_URL = "https://gcn.gsfc.nasa.gov/gcn/calet_triggers.html"
NOTICE_BASE = "https://gcn.gsfc.nasa.gov/gcn/other/"
FLIGHT_BASE = "https://cgbm.calet.jp/cgbm_trigger/flight/"
GROUND_BASE = "https://cgbm.calet.jp/cgbm_trigger/ground/"

USER_AGENT = "AstronomicalTime-CALET-research/1.0"
TIMEOUT_SECONDS = 45
MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024

OUTPUT_RECORDS = Path("results/calet-cgbm-samples.json")
OUTPUT_REPORT = Path("results/calet-cgbm-extraction-report.json")
MEDIA_ROOT = Path("results/calet-cgbm")

DETECTOR_NAMES = ["HXM1", "HXM2", "SGM"]


class ArchiveParser(HTMLParser):
    """Extract table rows and links from the GCN archive."""

    def __init__(self):
        super().__init__()
        self.rows = []
        self.current_row = None
        self.current_cell = None
        self.current_anchor = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag == "tr":
            self.current_row = {"cells": [], "links": []}

        elif tag in ("td", "th") and self.current_row is not None:
            self.current_cell = {"text": "", "links": []}
            self.current_row["cells"].append(self.current_cell)

        elif tag == "a" and self.current_row is not None:
            href = attrs.get("href")
            self.current_anchor = {
                "href": href,
                "text": "",
            }

        elif tag == "br" and self.current_cell is not None:
            self.current_cell["text"] += " "

    def handle_data(self, data):
        if self.current_anchor is not None:
            self.current_anchor["text"] += data

        if self.current_cell is not None:
            self.current_cell["text"] += data

    def handle_endtag(self, tag):
        if tag == "a" and self.current_anchor is not None:
            if self.current_row is not None:
                self.current_row["links"].append(self.current_anchor)

                if self.current_cell is not None:
                    self.current_cell["links"].append(self.current_anchor)

            self.current_anchor = None

        elif tag in ("td", "th"):
            self.current_cell = None

        elif tag == "tr" and self.current_row is not None:
            if self.current_row["cells"]:
                self.rows.append(self.current_row)
            self.current_row = None


class LinkParser(HTMLParser):
    """Extract links and image references from a detail page."""

    def __init__(self):
        super().__init__()
        self.links = []
        self.images = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])

        elif tag == "img" and attrs.get("src"):
            self.images.append(attrs["src"])


def fetch_bytes(url: str) -> bytes:
    request = Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "*/*",
        },
    )

    with urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        data = response.read(MAX_DOWNLOAD_BYTES + 1)

    if len(data) > MAX_DOWNLOAD_BYTES:
        raise ValueError(
            f"Download exceeded {MAX_DOWNLOAD_BYTES} bytes: {url}"
        )

    return data


def fetch_text(url: str) -> str:
    data = fetch_bytes(url)

    # GCN pages are predominantly ASCII/UTF-8 text.
    return data.decode("utf-8", errors="replace")


def write_json(path: Path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def parse_archive(html: str, limit: int):
    parser = ArchiveParser()
    parser.feed(html)

    events = []

    for row in parser.rows:
        cells = row["cells"]

        if len(cells) < 8:
            continue

        values = [
            re.sub(r"\s+", " ", cell["text"]).strip()
            for cell in cells
        ]

        trigger_id = values[0]

        if not re.fullmatch(r"\d{8,12}", trigger_id):
            continue

        date_text = values[1]
        time_text = values[2]

        try:
            trigger_dt = datetime.strptime(
                f"{date_text} {time_text}",
                "%y/%m/%d %H:%M:%S.%f",
            ).replace(tzinfo=timezone.utc)
        except ValueError:
            try:
                trigger_dt = datetime.strptime(
                    f"{date_text} {time_text}",
                    "%y/%m/%d %H:%M:%S",
                ).replace(tzinfo=timezone.utc)
            except ValueError:
                trigger_dt = None

        links = row["links"]

        notice_url = None
        lightcurve_url = None

        for link in links:
            href = link.get("href") or ""
            absolute = urljoin(ARCHIVE_URL, href)

            if trigger_id in href and ".calet" in href:
                notice_url = absolute

            if "cgbm.calet.jp" in absolute:
                lightcurve_url = absolute

        events.append({
            "trigger_id": trigger_id,
            "trigger_date_archive": date_text,
            "trigger_time_archive": time_text,
            "trigger_time_utc": (
                trigger_dt.isoformat().replace("+00:00", "Z")
                if trigger_dt else None
            ),
            "significance_sigma_archive": parse_float(values[3]),
            "energy_band_archive": values[4],
            "detector_flags_archive": values[5],
            "archive_comments": values[7],
            "notice_url": notice_url,
            "lightcurve_url": lightcurve_url,
        })

    # The archive is already ordered newest first.
    return events[:limit]


def parse_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_notice(text: str):
    """Parse key/value fields from a plain-text GCN notice."""

    fields = {}

    for line in text.splitlines():
        match = re.match(r"^\s*([A-Z0-9_]+)\s*:\s*(.*?)\s*$", line)

        if match:
            key, value = match.groups()
            fields[key] = value

    return fields


def parse_detail_metadata(text: str):
    """Extract useful metadata from the CGBM detail page."""

    metadata = {}

    patterns = {
        "notice_date": r"NOTICE_DATE:\s*(.+)",
        "notice_type": r"NOTICE_TYPE:\s*(.+)",
        "trigger_number": r"TRIGGER_NUM:\s*(\d+)",
        "significance_sigma": r"LC_SIGNIF:\s*([0-9.]+)",
        "trigger_date": r"TRIG_DATE:\s*(.+)",
        "trigger_time": r"TRIG_TIME:\s*(.+)",
        "foreground_duration_seconds": r"FG_DUR:\s*([0-9.]+)",
        "background_duration_1_seconds": r"BG_DUR1:\s*([0-9.]+)",
        "background_duration_2_seconds": r"BG_DUR2:\s*([0-9.]+)",
        "energy_band": r"E_Band:\s*(.+)",
        "detector_flags": r"TRIG_DET:\s*(.+)",
        "boresight_ra_deg": r"BORESIGHT_RA:\s*([-0-9.]+)",
        "boresight_dec_deg": r"BORESIGHT_DEC:\s*([-0-9.]+)",
        "spacecraft_longitude_deg": r"SC_LONG:\s*([-0-9.]+)",
        "spacecraft_latitude_deg": r"SC_LAT:\s*([-0-9.]+)",
        "trigger_time_mdc": r"TrigTimeMDC:\s*([0-9.]+)",
    }

    for key, pattern in patterns.items():
        match = re.search(pattern, text, re.IGNORECASE)

        if match:
            metadata[key] = match.group(1).strip()

    for key in (
        "significance_sigma",
        "foreground_duration_seconds",
        "background_duration_1_seconds",
        "background_duration_2_seconds",
        "boresight_ra_deg",
        "boresight_dec_deg",
        "spacecraft_longitude_deg",
        "spacecraft_latitude_deg",
        "trigger_time_mdc",
    ):
        if key in metadata:
            metadata[key] = parse_float(metadata[key])

    if "detector_flags" in metadata:
        metadata["detector_flags"] = metadata["detector_flags"].split()

    return metadata


def safe_filename(url: str):
    name = Path(urlparse(url).path).name
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name)

    if not name:
        name = "download"

    return name[:180]


def classify_media(url: str):
    path = urlparse(url).path.lower()

    if path.endswith((".gif", ".jpg", ".jpeg", ".png")):
        return "lightcurve_image"

    if path.endswith((".txt", ".dat", ".csv", ".asc")):
        return "ascii_lightcurve"

    if path.endswith((".pdf", ".ps")):
        return "document"

    return "other"


def unique_urls(urls):
    result = []
    seen = set()

    for url in urls:
        if not url:
            continue

        absolute = urljoin(ARCHIVE_URL, url)

        if absolute not in seen:
            seen.add(absolute)
            result.append(absolute)

    return result



def retrieve_media(
    detail_url: str,
    detail_html: str,
    trigger_id: str,
    download_images: bool = False,
):
    parser = LinkParser()
    parser.feed(detail_html)

    urls = unique_urls(
        [urljoin(detail_url, item) for item in parser.links]
        + [urljoin(detail_url, item) for item in parser.images]
    )

    trigger_dir = MEDIA_ROOT / trigger_id
    trigger_dir.mkdir(parents=True, exist_ok=True)

    media = []
    errors = []

    for url in urls:
        kind = classify_media(url)

        if kind == "other":
            continue

        filename = safe_filename(url)
        destination = trigger_dir / filename

        item = {
            "type": kind,
            "source_url": url,
            "filename": filename,
            "download_status": "not_requested",
            "bytes": None,
        }

        # ASCII data are always downloaded.
        should_download = (
            kind == "ascii_lightcurve"
            or (kind == "lightcurve_image" and download_images)
        )

        if should_download:
            try:
                data = fetch_bytes(url)
                destination.write_bytes(data)

                item["local_path"] = str(destination).replace("\\", "/")
                item["download_status"] = "downloaded"
                item["bytes"] = len(data)

            except Exception as exc:
                item["download_status"] = "failed"
                item["error"] = str(exc)

                errors.append({
                    "url": url,
                    "error": str(exc),
                })

        media.append(item)

        time.sleep(0.1)

    return media, errors



def check_ground_notice(trigger_id: str):
    """Check whether a ground-processed event page is available."""

    url = f"{GROUND_BASE}{trigger_id}/"

    try:
        html = fetch_text(url)

        if len(html.strip()) < 20:
            return {
                "available": False,
                "url": url,
                "reason": "Empty or very short response",
            }

        return {
            "available": True,
            "url": url,
            "reason": None,
        }

    except HTTPError as exc:
        return {
            "available": False,
            "url": url,
            "reason": f"HTTP {exc.code}",
        }

    except Exception as exc:
        return {
            "available": False,
            "url": url,
            "reason": str(exc),
        }


def make_record(event, notice_fields, detail_metadata, media, ground):
    trigger_id = event["trigger_id"]

    trigger_time = (
        event.get("trigger_time_utc")
        or notice_fields.get("TRIGGER_TIME")
    )

    significance = (
        detail_metadata.get("significance_sigma")
        or event.get("significance_sigma_archive")
    )

    energy_band = (
        detail_metadata.get("energy_band")
        or event.get("energy_band_archive")
    )

    detector_flags = (
        detail_metadata.get("detector_flags")
        or event.get("detector_flags_archive", "").split()
    )

    return {
        "schema_version": "1.0",
        "record_id": f"calet-cgbm-{trigger_id}",
        "mission": "CALET",
        "stream": "CGBM_TRANSIENT",
        "instrument": "CGBM",
        "detector": DETECTOR_NAMES,
        "title": f"CALET CGBM transient trigger {trigger_id}",
        "phenomenon": "X-ray and gamma-ray transient candidate",
        "scientific_objective": (
            "Detect and characterise brief high-energy transient emissions."
        ),
        "observation": {
            "start_utc": trigger_time,
            "end_utc": None,
            "time_type": "trigger_time",
        },
        "measurement": {
            "quantity": "detector_counts",
            "energy_band": energy_band,
            "significance_sigma": significance,
            "foreground_duration_seconds": (
                detail_metadata.get("foreground_duration_seconds")
            ),
            "detector_status": detector_flags,
            "ascii_bin_duration_seconds": 0.125,
            "ascii_measurement_description": (
                "MDC time followed by detector energy-channel counts; "
                "counts are reported per 0.125-second bin."
            ),
        },
        "classification": {
            "label": "transient_trigger_candidate",
            "confirmation_status": "unconfirmed",
            "basis": "CALET GCN flight notice",
            "ground_notice_available": ground["available"],
            "ground_notice_url": ground["url"],
        },
        "media": media,
        "data_sources": [
            {
                "role": "gcn_archive",
                "url": ARCHIVE_URL,
            },
            {
                "role": "gcn_notice",
                "url": event.get("notice_url"),
            },
            {
                "role": "cgbm_flight_detail",
                "url": event.get("lightcurve_url"),
            },
        ],
        "source_metadata": {
            "archive": event,
            "gcn_notice_fields": notice_fields,
            "detail_page_metadata": detail_metadata,
        },
        "validation": {
            "status": "retrieval_checked",
            "checks": [
                "Archive entry parsed",
                "Individual trigger page retrieved",
                "Source URLs preserved",
                "Media download attempted",
                "Ground-page availability checked",
            ],
            "scientific_classification_verified": False,
            "ascii_data_parsed": False,
        },
    }



def process_event(event, download_images=False):
    trigger_id = event["trigger_id"]
    errors = []

    notice_fields = {}
    detail_metadata = {}
    media = []

    notice_url = event.get("notice_url")
    detail_url = event.get("lightcurve_url")

    if notice_url:
        try:
            notice_text = fetch_text(notice_url)
            notice_fields = parse_notice(notice_text)
        except Exception as exc:
            errors.append({
                "stage": "gcn_notice",
                "error": str(exc),
                "url": notice_url,
            })
    else:
        errors.append({
            "stage": "gcn_notice",
            "error": "No notice URL found in archive row",
        })

    if detail_url:
        try:
            detail_html = fetch_text(detail_url)
            detail_metadata = parse_detail_metadata(detail_html)

            media, media_errors = retrieve_media(
                detail_url,
                detail_html,
                trigger_id,
                download_images=download_images,
            )

            for error in media_errors:
                error["stage"] = "media"
                errors.append(error)

        except Exception as exc:
            errors.append({
                "stage": "detail_page",
                "error": str(exc),
                "url": detail_url,
            })
    else:
        errors.append({
            "stage": "detail_page",
            "error": "No lightcurve detail URL found in archive row",
        })

    ground = check_ground_notice(trigger_id)

    record = make_record(
        event,
        notice_fields,
        detail_metadata,
        media,
        ground,
    )

    record["validation"]["checks"].append(
        "Ground-processed page availability checked"
    )

    if errors:
        record["validation"]["status"] = "retrieval_partial"

    if not detail_metadata:
        record["validation"]["status"] = "retrieval_incomplete"

    return record, {
        "trigger_id": trigger_id,
        "notice_retrieved": bool(notice_fields),
        "detail_page_retrieved": bool(detail_metadata),
        "ground_notice_available": ground["available"],

        # Total source media references discovered.
        "media_count": len(media),

        # Actual download results.
        "media_downloaded": sum(
            item["download_status"] == "downloaded"
            for item in media
        ),
        "media_failed": sum(
            item["download_status"] == "failed"
            for item in media
        ),
        "media_not_requested": sum(
            item["download_status"] == "not_requested"
            for item in media
        ),

        # Download breakdown by media type.
        "ascii_downloaded": sum(
            item["type"] == "ascii_lightcurve"
            and item["download_status"] == "downloaded"
            for item in media
        ),
        "ascii_failed": sum(
            item["type"] == "ascii_lightcurve"
            and item["download_status"] == "failed"
            for item in media
        ),
        "images_downloaded": sum(
            item["type"] == "lightcurve_image"
            and item["download_status"] == "downloaded"
            for item in media
        ),
        "images_not_requested": sum(
            item["type"] == "lightcurve_image"
            and item["download_status"] == "not_requested"
            for item in media
        ),

        "errors": errors,
    }



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--limit",
        type=int,
        default=10,
        help="Number of most recent archive entries to inspect.",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.2,
        help="Delay between requests in seconds.",
    )
    parser.add_argument(
    "--download-images",
    action="store_true",
    help="Download lightcurve images as well as ASCII data.",
    )
    args = parser.parse_args()

    if args.limit < 1 or args.limit > 100:
        raise SystemExit("--limit must be between 1 and 100")

    report = {
        "source": ARCHIVE_URL,
        "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
        "requested_limit": args.limit,
        "events_found": 0,
        "events_processed": 0,
        "records": [],
        "errors": [],
    }

    print(f"Retrieving GCN archive: {ARCHIVE_URL}")

    try:
        archive_html = fetch_text(ARCHIVE_URL)
    except Exception as exc:
        report["errors"].append({
            "stage": "archive",
            "error": str(exc),
        })
        write_json(OUTPUT_REPORT, report)
        raise SystemExit(f"Could not retrieve GCN archive: {exc}")

    events = parse_archive(archive_html, args.limit)
    report["events_found"] = len(events)

    if not events:
        write_json(OUTPUT_REPORT, report)
        raise SystemExit("No trigger entries could be parsed from the archive.")

    records = []

    for index, event in enumerate(events, start=1):
        trigger_id = event["trigger_id"]

        print(
            f"[{index}/{len(events)}] "
            f"Inspecting CALET CGBM {trigger_id}..."
        )

        try:
            record, event_report = process_event(
                event,
                download_images=args.download_images,
            )
            records.append(record)
            report["records"].append(event_report)
            report["events_processed"] += 1

            print(
                f"  status={record['validation']['status']}; "
                f"media={event_report['media_downloaded']}/"
                f"{event_report['media_count']}; "
                f"ground={event_report['ground_notice_available']}"
            )

        except Exception as exc:
            report["errors"].append({
                "trigger_id": trigger_id,
                "stage": "event_processing",
                "error": str(exc),
            })
            print(f"  FAILED: {exc}")

        if index < len(events):
            time.sleep(max(0.0, args.delay))

    write_json(OUTPUT_RECORDS, {
        "schema_version": "1.0",
        "mission": "CALET",
        "stream": "CGBM_TRANSIENT",
        "source": ARCHIVE_URL,
        "retrieved_at_utc": datetime.now(timezone.utc).isoformat(),
        "record_count": len(records),
        "records": records,
    })

    report["completed_at_utc"] = datetime.now(timezone.utc).isoformat()
    report["record_count"] = len(records)

    write_json(OUTPUT_REPORT, report)

    print()
    print(f"Records: {OUTPUT_RECORDS}")
    print(f"Report:  {OUTPUT_REPORT}")
    print(f"Processed: {report['events_processed']}/{report['events_found']}")

    if report["errors"]:
        print(f"Errors: {len(report['errors'])}")

    if report["events_processed"] == 0:
        raise SystemExit("No events were successfully processed.")


if __name__ == "__main__":
    main()
