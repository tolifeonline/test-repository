
#!/usr/bin/env python3
"""Match CALET CGBM flight candidates against the ground archive.

Downloads ground-page media only for exact trigger-ID matches.
Standard-library only.
"""

from __future__ import annotations

import argparse
import json
import re
import time
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


GROUND_ARCHIVE_URL = (
    "https://cgbm.calet.jp/cgbm_trigger/ground/"
)

INPUT_FILE = Path("results/calet-cgbm-samples2.json")
OUTPUT_FILE = Path("results/calet-cgbm-ground-shortlist.json")
REPORT_FILE = Path("results/calet-cgbm-ground-shortlist-report.json")
MEDIA_ROOT = Path("results/calet-cgbm-ground")

USER_AGENT = "AstronomicalTime-CALET-research/1.0"
TIMEOUT_SECONDS = 45
MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024


class ArchiveParser(HTMLParser):
    """Parse the ground archive event table."""

    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None
        self.anchor = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag == "tr":
            self.row = {"cells": []}

        elif tag in ("td", "th") and self.row is not None:
            self.cell = {"text": "", "links": []}
            self.row["cells"].append(self.cell)

        elif tag == "a" and self.cell is not None:
            self.anchor = {
                "href": attrs.get("href"),
                "text": "",
            }

    def handle_data(self, data):
        if self.cell is not None:
            self.cell["text"] += data

        if self.anchor is not None:
            self.anchor["text"] += data

    def handle_endtag(self, tag):
        if tag == "a" and self.anchor is not None:
            if self.cell is not None:
                self.cell["links"].append(self.anchor)
            self.anchor = None

        elif tag in ("td", "th"):
            self.cell = None

        elif tag == "tr" and self.row is not None:
            if self.row["cells"]:
                self.rows.append(self.row)
            self.row = None


class DetailParser(HTMLParser):
    """Find ground-page media links."""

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


def fetch_bytes(url):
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
        raise ValueError(f"Download too large: {url}")

    return data


def fetch_text(url):
    return fetch_bytes(url).decode("utf-8", errors="replace")


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def parse_ground_archive(html):
    parser = ArchiveParser()
    parser.feed(html)

    events = []

    for row in parser.rows:
        cells = row["cells"]

        if len(cells) < 6:
            continue

        values = [
            re.sub(r"\s+", " ", cell["text"]).strip()
            for cell in cells
        ]

        trigger_id = values[0]

        if not re.fullmatch(r"\d{8,12}", trigger_id):
            continue

        id_links = cells[0]["links"]
        if not id_links:
            continue

        page_url = urljoin(
            GROUND_ARCHIVE_URL,
            id_links[0].get("href", ""),
        )

        events.append({
            "trigger_id": trigger_id,
            "event_name": values[1],
            "event_time": values[2],
            "mdc_time": values[3],
            "detection_type": values[4],
            "gcn_notice_available": values[5],
            "ground_page_url": page_url,
        })

    return events


def classify_media(url):
    path = urlparse(url).path.lower()

    if path.endswith((".png", ".jpg", ".jpeg", ".gif")):
        return "ground_lightcurve_image"

    if path.endswith((".txt", ".dat", ".csv", ".asc")):
        return "ground_ascii_lightcurve"

    return None


def retrieve_ground_media(trigger_id, page_url, html):
    parser = DetailParser()
    parser.feed(html)

    urls = []
    seen = set()

    for item in parser.links + parser.images:
        url = urljoin(page_url, item)

        if url not in seen:
            seen.add(url)
            urls.append(url)

    destination_dir = MEDIA_ROOT / trigger_id
    destination_dir.mkdir(parents=True, exist_ok=True)

    media = []
    errors = []

    for url in urls:
        media_type = classify_media(url)

        if not media_type:
            continue

        filename = Path(urlparse(url).path).name

        if not filename:
            continue

        item = {
            "type": media_type,
            "source_url": url,
            "filename": filename,
            "download_status": "pending",
            "bytes": None,
        }

        try:
            data = fetch_bytes(url)
            destination = destination_dir / filename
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


def load_candidates(path):
    payload = json.loads(path.read_text(encoding="utf-8"))

    records = payload.get("records", [])

    return {
        str(record["record_id"]).rsplit("-", 1)[-1]: record
        for record in records
        if record.get("record_id")
    }


def process_match(event, candidate):
    trigger_id = event["trigger_id"]
    errors = []

    result = {
        "schema_version": "1.0",
        "record_id": f"calet-cgbm-ground-{trigger_id}",
        "trigger_id": trigger_id,
        "mission": "CALET",
        "instrument": "CGBM",
        "selection_status": "ground_archive_shortlisted",
        "classification_status": "not_assessed",
        "ground_archive": event,
        "flight_candidate": {
            "record_id": candidate.get("record_id"),
            "trigger_time_utc": (
                candidate.get("observation", {}).get("start_utc")
            ),
            "significance_sigma": (
                candidate.get("measurement", {}).get(
                    "significance_sigma"
                )
            ),
        },
        "media": [],
        "data_sources": [
            {
                "role": "ground_archive",
                "url": GROUND_ARCHIVE_URL,
            },
            {
                "role": "ground_event_page",
                "url": event["ground_page_url"],
            },
        ],
        "validation": {
            "ground_archive_match": True,
            "ground_page_retrieved": False,
            "media_retrieval_complete": False,
        },
    }

    try:
        html = fetch_text(event["ground_page_url"])

        result["validation"]["ground_page_retrieved"] = True

        media, media_errors = retrieve_ground_media(
            trigger_id,
            event["ground_page_url"],
            html,
        )

        result["media"] = media
        errors.extend(media_errors)

    except Exception as exc:
        errors.append({
            "stage": "ground_page",
            "error": str(exc),
        })

    image_count = sum(
        item["type"] == "ground_lightcurve_image"
        and item["download_status"] == "downloaded"
        for item in result["media"]
    )

    ascii_count = sum(
        item["type"] == "ground_ascii_lightcurve"
        and item["download_status"] == "downloaded"
        for item in result["media"]
    )

    result["validation"]["media_retrieval_complete"] = (
        image_count > 0 and ascii_count > 0 and not errors
    )

    result["retrieval_errors"] = errors

    report = {
        "trigger_id": trigger_id,
        "ground_page_retrieved": (
            result["validation"]["ground_page_retrieved"]
        ),
        "media_count": len(result["media"]),
        "images_downloaded": image_count,
        "ascii_downloaded": ascii_count,
        "errors": errors,
    }

    return result, report


def main():
    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--input",
        default=str(INPUT_FILE),
        help="Existing flight-candidate JSON file.",
    )

    parser.add_argument(
        "--delay",
        type=float,
        default=0.2,
        help="Delay between event requests.",
    )

    args = parser.parse_args()

    input_path = Path(args.input)

    if not input_path.exists():
        raise SystemExit(f"Candidate file not found: {input_path}")

    candidates = load_candidates(input_path)

    report = {
        "source": GROUND_ARCHIVE_URL,
        "input_file": str(input_path),
        "retrieved_at_utc": datetime.now(
            timezone.utc
        ).isoformat(),
        "candidate_count": len(candidates),
        "ground_archive_event_count": 0,
        "matched_count": 0,
        "unmatched_count": 0,
        "matches": [],
        "unmatched_trigger_ids": [],
        "errors": [],
    }

    print(f"Retrieving ground archive: {GROUND_ARCHIVE_URL}")

    try:
        archive_html = fetch_text(GROUND_ARCHIVE_URL)
        archive_events = parse_ground_archive(archive_html)

    except Exception as exc:
        report["errors"].append({
            "stage": "ground_archive",
            "error": str(exc),
        })
        write_json(REPORT_FILE, report)
        raise SystemExit(f"Ground archive retrieval failed: {exc}")

    report["ground_archive_event_count"] = len(archive_events)

    archive_by_id = {
        event["trigger_id"]: event
        for event in archive_events
    }

    matches = []

    for trigger_id, candidate in candidates.items():
        event = archive_by_id.get(trigger_id)

        if event:
            matches.append((event, candidate))
        else:
            report["unmatched_trigger_ids"].append(trigger_id)

    report["matched_count"] = len(matches)
    report["unmatched_count"] = len(report["unmatched_trigger_ids"])

    shortlist = []

    for index, (event, candidate) in enumerate(matches, start=1):
        trigger_id = event["trigger_id"]

        print(
            f"[{index}/{len(matches)}] "
            f"Retrieving ground event {trigger_id}..."
        )

        try:
            record, event_report = process_match(event, candidate)
            shortlist.append(record)
            report["matches"].append(event_report)

            print(
                f"  images={event_report['images_downloaded']}; "
                f"ASCII={event_report['ascii_downloaded']}"
            )

        except Exception as exc:
            report["errors"].append({
                "trigger_id": trigger_id,
                "stage": "event_processing",
                "error": str(exc),
            })

        time.sleep(max(0.0, args.delay))

    output = {
        "schema_version": "1.0",
        "mission": "CALET",
        "instrument": "CGBM",
        "source": GROUND_ARCHIVE_URL,
        "retrieved_at_utc": datetime.now(
            timezone.utc
        ).isoformat(),
        "candidate_count": len(candidates),
        "shortlist_count": len(shortlist),
        "records": shortlist,
        "unmatched_trigger_ids": report["unmatched_trigger_ids"],
    }

    write_json(OUTPUT_FILE, output)

    report["completed_at_utc"] = datetime.now(
        timezone.utc
    ).isoformat()
    report["shortlist_count"] = len(shortlist)

    write_json(REPORT_FILE, report)

    print()
    print(f"Ground archive events: {len(archive_events)}")
    print(f"Flight candidates:     {len(candidates)}")
    print(f"Ground matches:        {len(matches)}")
    print(f"Shortlisted:           {len(shortlist)}")
    print(f"Unmatched:             {report['unmatched_count']}")
    print(f"Output:                {OUTPUT_FILE}")
    print(f"Report:                {REPORT_FILE}")


if __name__ == "__main__":
    main()
