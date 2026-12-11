
#!/usr/bin/env python3
"""Match CALET CGBM flight candidates against the ground archive.

For exact ground-archive matches, retrieve the ground event page and
associated lightcurve media.

A known archive event can also be retrieved independently with
--test-trigger-id. Test records are kept separate from the candidate
shortlist.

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
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen


GROUND_ARCHIVE_URL = (
    "https://cgbm.calet.jp/cgbm_trigger/ground/"
)

DEFAULT_INPUT_FILE = Path("results/calet-cgbm-samples2.json")
OUTPUT_FILE = Path("results/calet-cgbm-ground-shortlist.json")
REPORT_FILE = Path("results/calet-cgbm-ground-shortlist-report.json")
MEDIA_ROOT = Path("results/calet-cgbm-ground")

USER_AGENT = "AstronomicalTime-CALET-research/1.0"
TIMEOUT_SECONDS = 45
MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024

TRIGGER_ID_PATTERN = re.compile(r"(?<!\d)(\d{8,12})(?!\d)")


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def write_json(path: Path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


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
    return fetch_bytes(url).decode("utf-8", errors="replace")


class ArchiveParser(HTMLParser):
    """Extract event rows and their links from the archive index."""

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
            self.cell = {
                "text": "",
                "links": [],
            }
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
    """Collect anchor and image URLs from a ground event page."""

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


def clean_cell_text(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def parse_ground_archive(html: str):
    parser = ArchiveParser()
    parser.feed(html)

    events = []

    for row in parser.rows:
        cells = row["cells"]

        if not cells:
            continue

        values = [
            clean_cell_text(cell["text"])
            for cell in cells
        ]

        # The archive's first column contains the trigger ID.
        trigger_match = TRIGGER_ID_PATTERN.search(values[0])

        if not trigger_match:
            continue

        trigger_id = trigger_match.group(1)

        # Prefer the link in the trigger-ID cell.
        page_url = None

        for link in cells[0]["links"]:
            href = link.get("href")
            if href:
                page_url = urljoin(GROUND_ARCHIVE_URL, href)
                break

        # Some archive layouts may put the event link in another cell.
        if not page_url:
            for cell in cells[1:]:
                for link in cell["links"]:
                    href = link.get("href")
                    if href:
                        page_url = urljoin(GROUND_ARCHIVE_URL, href)
                        break
                if page_url:
                    break

        if not page_url:
            continue

        events.append({
            "trigger_id": trigger_id,
            "event_name": values[1] if len(values) > 1 else None,
            "event_time": values[2] if len(values) > 2 else None,
            "mdc_time": values[3] if len(values) > 3 else None,
            "detection_type": values[4] if len(values) > 4 else None,
            "gcn_notice_available": (
                values[5] if len(values) > 5 else None
            ),
            "ground_page_url": page_url,
            "archive_row": values,
        })

    # Deduplicate by exact trigger ID, retaining the first archive row.
    unique = {}

    for event in events:
        unique.setdefault(event["trigger_id"], event)

    return list(unique.values())


def extract_trigger_id(record):
    """Find a trigger ID without assuming one fixed record schema."""

    direct = record.get("trigger_id")

    if direct is not None:
        match = TRIGGER_ID_PATTERN.search(str(direct))
        if match:
            return match.group(1)

    record_id = record.get("record_id")

    if record_id is not None:
        match = TRIGGER_ID_PATTERN.search(str(record_id))
        if match:
            return match.group(1)

    return None


def load_candidates(path: Path):
    payload = json.loads(path.read_text(encoding="utf-8"))

    if isinstance(payload, list):
        records = payload
    elif isinstance(payload, dict):
        records = payload.get("records", [])
    else:
        raise ValueError("Input JSON must contain an object or array.")

    if not isinstance(records, list):
        raise ValueError("Input JSON 'records' field must be an array.")

    candidates = {}

    for record in records:
        if not isinstance(record, dict):
            continue

        trigger_id = extract_trigger_id(record)

        if trigger_id:
            candidates[trigger_id] = record

    return candidates


def classify_media(url: str):
    path = urlparse(url).path.lower()

    if path.endswith((".png", ".jpg", ".jpeg", ".gif")):
        return "ground_lightcurve_image"

    if path.endswith((".txt", ".dat", ".csv", ".asc")):
        return "ground_ascii_lightcurve"

    return None


def safe_filename(url: str):
    name = Path(urlparse(url).path).name

    if not name:
        return None

    # Avoid path traversal and unusual filename characters.
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name)

    if name in ("", ".", ".."):
        return None

    return name


def retrieve_ground_media(trigger_id: str, page_url: str, html: str):
    parser = DetailParser()
    parser.feed(html)

    discovered_urls = []
    seen = set()

    for reference in parser.links + parser.images:
        url = urljoin(page_url, reference)

        if url not in seen:
            seen.add(url)
            discovered_urls.append(url)

    destination_dir = MEDIA_ROOT / trigger_id
    destination_dir.mkdir(parents=True, exist_ok=True)

    media = []
    errors = []

    for url in discovered_urls:
        media_type = classify_media(url)

        if not media_type:
            continue

        filename = safe_filename(url)

        if not filename:
            errors.append({
                "url": url,
                "error": "Could not determine a safe filename.",
            })
            continue

        destination = destination_dir / filename

        item = {
            "type": media_type,
            "source_url": url,
            "filename": filename,
            "download_status": "pending",
            "bytes": None,
        }

        try:
            data = fetch_bytes(url)
            destination.write_bytes(data)

            item["local_path"] = destination.as_posix()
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


def process_match(event, candidate=None, test_mode=False):
    trigger_id = event["trigger_id"]
    candidate = candidate or {}
    errors = []

    observation = candidate.get("observation") or {}
    measurement = candidate.get("measurement") or {}

    result = {
        "schema_version": "1.0",
        "record_id": f"calet-cgbm-ground-{trigger_id}",
        "trigger_id": trigger_id,
        "mission": "CALET",
        "instrument": "CGBM",
        "selection_status": (
            "ground_archive_retrieval_test"
            if test_mode
            else "ground_archive_shortlisted"
        ),
        "retrieval_test": test_mode,
        "classification_status": "not_assessed",
        "ground_archive": event,
        "flight_candidate": {
            "record_id": candidate.get("record_id"),
            "trigger_time_utc": observation.get("start_utc"),
            "significance_sigma": measurement.get(
                "significance_sigma"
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
        "retrieval_errors": errors,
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
            "stage": "ground_page_or_media",
            "error": str(exc),
        })

    images_downloaded = sum(
        item["type"] == "ground_lightcurve_image"
        and item["download_status"] == "downloaded"
        for item in result["media"]
    )

    ascii_downloaded = sum(
        item["type"] == "ground_ascii_lightcurve"
        and item["download_status"] == "downloaded"
        for item in result["media"]
    )

    result["validation"]["media_retrieval_complete"] = (
        images_downloaded > 0
        and ascii_downloaded > 0
        and not errors
    )

    report = {
        "trigger_id": trigger_id,
        "test_mode": test_mode,
        "ground_page_retrieved": (
            result["validation"]["ground_page_retrieved"]
        ),
        "media_count": len(result["media"]),
        "images_downloaded": images_downloaded,
        "ascii_downloaded": ascii_downloaded,
        "media_failed": sum(
            item["download_status"] == "failed"
            for item in result["media"]
        ),
        "media": result["media"],
        "errors": errors,
    }

    return result, report


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Match CALET CGBM flight candidates to the ground archive "
            "and retrieve ground event media."
        )
    )

    parser.add_argument(
        "--input",
        default=str(DEFAULT_INPUT_FILE),
        help="Flight-candidate JSON input file.",
    )

    parser.add_argument(
        "--delay",
        type=float,
        default=0.2,
        help="Delay between event retrievals in seconds.",
    )

    parser.add_argument(
        "--test-trigger-id",
        help=(
            "Additionally retrieve one known ground-archive event "
            "for testing. It is kept separate from the shortlist."
        ),
    )

    args = parser.parse_args()

    input_path = Path(args.input)

    if not input_path.exists():
        raise SystemExit(f"Candidate file not found: {input_path}")

    candidates = load_candidates(input_path)

    report = {
        "source": GROUND_ARCHIVE_URL,
        "input_file": str(input_path),
        "retrieved_at_utc": utc_now(),
        "candidate_count": len(candidates),
        "ground_archive_event_count": 0,
        "matched_count": 0,
        "unmatched_count": 0,
        "matches": [],
        "unmatched_trigger_ids": [],
        "test_retrieval": None,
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
            record, event_report = process_match(
                event,
                candidate,
                test_mode=False,
            )

            shortlist.append(record)
            report["matches"].append(event_report)

            print(
                f"  images={event_report['images_downloaded']}; "
                f"ASCII={event_report['ascii_downloaded']}; "
                f"failed={event_report['media_failed']}"
            )

        except Exception as exc:
            report["errors"].append({
                "trigger_id": trigger_id,
                "stage": "candidate_processing",
                "error": str(exc),
            })

        time.sleep(max(0.0, args.delay))

    # Run an independent known-event test, if requested.
    # It does not affect candidate matching or shortlist counts.
    test_records = []

    if args.test_trigger_id:
        test_id = str(args.test_trigger_id).strip()
        test_event = archive_by_id.get(test_id)

        if test_event:
            print(f"\nRunning ground-media test for {test_id}...")

            try:
                test_record, test_report = process_match(
                    test_event,
                    candidate={},
                    test_mode=True,
                )

                test_records.append(test_record)
                report["test_retrieval"] = test_report

                print(
                    f"  images={test_report['images_downloaded']}; "
                    f"ASCII={test_report['ascii_downloaded']}; "
                    f"failed={test_report['media_failed']}"
                )

            except Exception as exc:
                report["test_retrieval"] = {
                    "trigger_id": test_id,
                    "test_mode": True,
                    "test_status": "failed",
                    "error": str(exc),
                }

        else:
            report["test_retrieval"] = {
                "trigger_id": test_id,
                "test_mode": True,
                "test_status": "not_found_in_ground_archive",
            }

    output = {
        "schema_version": "1.0",
        "mission": "CALET",
        "instrument": "CGBM",
        "source": GROUND_ARCHIVE_URL,
        "retrieved_at_utc": utc_now(),
        "candidate_count": len(candidates),
        "shortlist_count": len(shortlist),
        "records": shortlist,
        "unmatched_trigger_ids": report["unmatched_trigger_ids"],
        "test_records": test_records,
    }

    write_json(OUTPUT_FILE, output)

    report["completed_at_utc"] = utc_now()
    report["shortlist_count"] = len(shortlist)

    write_json(REPORT_FILE, report)

    print()
    print(f"Ground archive events: {len(archive_events)}")
    print(f"Flight candidates:     {len(candidates)}")
    print(f"Ground matches:        {len(matches)}")
    print(f"Shortlisted:           {len(shortlist)}")
    print(f"Unmatched:             {report['unmatched_count']}")

    if args.test_trigger_id:
        test_result = report.get("test_retrieval") or {}
        print(
            "Test retrieval:       "
            f"{test_result.get('trigger_id')} "
            f"({test_result.get('test_status', 'processed')})"
        )

    print(f"Output:                {OUTPUT_FILE}")
    print(f"Report:                {REPORT_FILE}")


if __name__ == "__main__":
    main()
ve(archive_html)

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
