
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

TEST_OUTPUT_FILE = Path(
    "results/calet-cgbm-ground-test.json"
)
TEST_REPORT_FILE = Path(
    "results/calet-cgbm-ground-test-report.json"
)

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
    """Collect page text, image metadata and anchor URLs."""

    def __init__(self):
        super().__init__()
        self.links = []
        self.images = []
        self.image_details = []
        self.text_parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])

        elif tag == "img" and attrs.get("src"):
            self.images.append(attrs["src"])
            self.image_details.append({
                "src": attrs["src"],
                "alt": attrs.get("alt"),
            })

    def handle_data(self, data):
        self.text_parts.append(data)


def parse_ground_event_page(html: str, page_url: str):
    """Extract authoritative metadata and plot references."""

    parser = DetailParser()
    parser.feed(html)

    page_text = re.sub(
        r"\s+",
        " ",
        " ".join(parser.text_parts),
    ).strip()

    def extract(pattern, label):
        match = re.search(pattern, page_text, re.IGNORECASE)
        if not match:
            raise ValueError(
                f"Missing required event-page field: {label}"
            )
        return match.group(1).strip()

    trigger_id = extract(
        r"Trigger number:\s*(\d+)",
        "Trigger number",
    )

    trigger_date = extract(
        r"Trigger date:\s*(\d{4}/\d{2}/\d{2})",
        "Trigger date",
    )

    trigger_time_ut = extract(
        r"Trigger time UT:\s*"
        r"(\d{2}:\d{2}:\d{2}(?:\.\d+)?)",
        "Trigger time UT",
    )

    event_name = extract(
        r"CGBM observations of\s+([A-Za-z0-9_-]+)",
        "Event designation",
    )

    trigger_datetime = datetime.strptime(
        f"{trigger_date} {trigger_time_ut}",
        "%Y/%m/%d %H:%M:%S.%f"
        if "." in trigger_time_ut
        else "%Y/%m/%d %H:%M:%S",
    ).replace(tzinfo=timezone.utc)


    detector_match = re.search(
        r"Trigger detector\(s\):\s*(.*?)\s+Flight alert notice:",
        page_text,
        re.IGNORECASE,
    )

    flight_match = re.search(
        r"Flight alert notice:\s*(https?://\S+)",
        page_text,
        re.IGNORECASE,
    )

    flight_alert = (
        flight_match.group(1).rstrip(".,;)")
        if flight_match else None
    )


    expected_plots = {
        "hxm1": "HXM1",
        "hxm2": "HXM2",
        "sgm": "SGM",
        "sgm_t90": "SGM T90",
    }

    plots = []

    for item in parser.image_details:
        filename = Path(
            urlparse(urljoin(page_url, item["src"])).path
        ).name

        if not filename.lower().endswith(".png"):
            continue

        plots.append({
            "filename": filename,
            "source_url": urljoin(page_url, item["src"]),
            "alt": item["alt"],
        })

    return {
        "trigger_id": trigger_id,
        "event_name": event_name,
        "trigger_date": trigger_date,
        "trigger_time_ut": trigger_time_ut,
        "observation_datetime_utc": (
            trigger_datetime.isoformat()
        ),
        "trigger_detectors": (
            detector_match.group(1).strip()
            if detector_match else None
        ),
        "flight_alert_url": flight_alert,
        "ground_page_url": page_url,
        "plots": plots,
        "plot_count": len(plots),
        "expected_plot_count": len(expected_plots),
    }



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
    parsed = urlparse(url)
    path = parsed.path.lower()

    if path.endswith((".png", ".jpg", ".jpeg", ".gif")):
        return "ground_lightcurve_image"

    if path.endswith((".txt", ".dat", ".csv", ".asc")):
        if "/flight/" in path:
            return "flight_ascii_lightcurve"

        if "/ground/" in path:
            return "ground_ascii_lightcurve"

        return "ascii_lightcurve"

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
    """Retrieve only the four ready-made ground lightcurve plots."""

    metadata = parse_ground_event_page(html, page_url)

    if metadata["trigger_id"] != trigger_id:
        raise ValueError(
            f"Trigger ID mismatch: expected {trigger_id}, "
            f"received {metadata['trigger_id']}"
        )

    if metadata["plot_count"] != metadata["expected_plot_count"]:
        raise ValueError(
            f"Expected {metadata['expected_plot_count']} ground plots, "
            f"found {metadata['plot_count']}"
        )

    destination_dir = MEDIA_ROOT / trigger_id
    destination_dir.mkdir(parents=True, exist_ok=True)

    media = []
    errors = []

    for plot in metadata["plots"]:
        url = plot["source_url"]
        filename = safe_filename(url)

        if not filename:
            errors.append({
                "url": url,
                "error": "Could not determine a safe filename.",
            })
            continue

        destination = destination_dir / filename

        item = {
            "type": "ground_lightcurve_image",
            "source_url": url,
            "filename": filename,
            "alt": plot["alt"],
            "download_status": "pending",
            "bytes": None,
        }

        try:
            data = fetch_bytes(url)

            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Downloaded file is not a valid PNG.")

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

    flight_match_found = bool(candidate)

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
        "ground_event_metadata": None,
        "flight_candidate": {
            "match_status": (
                "exact_trigger_id_match"
                if flight_match_found
                else "not_matched"
            ),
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
            "ground_images_retrieved": False,
            "expected_ground_images": 4,
            "ground_images_downloaded": 0,
            "media_retrieval_complete": False,
        },
        "retrieval_errors": errors,
    }

    try:
        html = fetch_text(event["ground_page_url"])
        result["validation"]["ground_page_retrieved"] = True

        ground_metadata = parse_ground_event_page(
            html,
            event["ground_page_url"],
        )

        if ground_metadata["trigger_id"] != trigger_id:
            raise ValueError(
                "Trigger ID mismatch: "
                f"archive={trigger_id}, "
                f"event_page={ground_metadata['trigger_id']}"
            )

        result["ground_event_metadata"] = ground_metadata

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

    media_failed = sum(
        item["download_status"] == "failed"
        for item in result["media"]
    )

    result["validation"]["ground_images_downloaded"] = (
        images_downloaded
    )

    result["validation"]["ground_images_retrieved"] = (
        images_downloaded == 4
    )

    result["validation"]["media_retrieval_complete"] = (
        images_downloaded == 4
        and media_failed == 0
        and not errors
    )

    report = {
        "trigger_id": trigger_id,
        "test_mode": test_mode,
        "flight_match_found": flight_match_found,
        "ground_page_retrieved": (
            result["validation"]["ground_page_retrieved"]
        ),
        "media_count": len(result["media"]),
        "expected_ground_images": 4,
        "ground_images_downloaded": images_downloaded,
        "media_retrieval_complete": (
            result["validation"]["media_retrieval_complete"]
        ),
        "media_failed": media_failed,
        "media": result["media"],
        "errors": errors,
    }

    return result, report



def main():
    parser = argparse.ArgumentParser(
        description=(
            "Discover recent CALET CGBM ground-archive events "
            "and retrieve their ground media."
        )
    )

    parser.add_argument(
        "--input",
        default=None,
        help=(
            "Optional flight-candidate JSON for exact trigger-ID "
            "metadata matching."
        ),
    )

    parser.add_argument(
        "--latest-limit",
        type=int,
        default=20,
        help="Number of latest ground-archive entries to retrieve.",
    )
    
    parser.add_argument(
        "--test-trigger-id",
        help="Retrieve one specified ground event as an isolated test.",
    )

    parser.add_argument(
        "--delay",
        type=float,
        default=0.2,
        help="Delay between event retrievals in seconds.",
    )

    args = parser.parse_args()

    if args.latest_limit < 1:
        raise SystemExit("--latest-limit must be at least 1.")

    candidates = {}

    if args.input:
        input_path = Path(args.input)

        if not input_path.exists():
            raise SystemExit(
                f"Flight-candidate file not found: {input_path}"
            )

        candidates = load_candidates(input_path)

    if args.test_trigger_id:
        trigger_id = args.test_trigger_id.strip()

        if not re.fullmatch(r"\d{8,12}", trigger_id):
            raise SystemExit(
                "--test-trigger-id must contain 8 to 12 digits."
            )

        print(
            f"Retrieving isolated ground-event test: {trigger_id}"
        )

        event_url = urljoin(
            GROUND_ARCHIVE_URL,
            f"{trigger_id}/index.html",
        )

        event = {
            "trigger_id": trigger_id,
            "ground_page_url": event_url,
            "discovery_mode": "direct_test_trigger_id",
        }

        record, event_report = process_match(
            event,
            candidate=candidates.get(trigger_id),
            test_mode=True,
        )

        output = {
            "schema_version": "1.0",
            "mission": "CALET",
            "instrument": "CGBM",
            "discovery_mode": "direct_test_trigger_id",
            "source": event_url,
            "retrieved_at_utc": utc_now(),
            "shortlist_count": 0,
            "test_record_count": 1,
            "records": [record],
        }

        report = {
            "source": event_url,
            "retrieved_at_utc": utc_now(),
            "test_mode": True,
            "requested_trigger_id": trigger_id,
            "test_record_count": 1,
            "records": [event_report],
            "errors": record["retrieval_errors"],
        }

        write_json(TEST_OUTPUT_FILE, output)
        write_json(TEST_REPORT_FILE, report)

        print()
        print(f"Ground page retrieved: {event_report['ground_page_retrieved']}")
        print(f"Ground images downloaded: {event_report['ground_images_downloaded']}")
        print(f"Media failures: {event_report['media_failed']}")
        print(f"Test output: {TEST_OUTPUT_FILE}")
        print(f"Test report: {TEST_REPORT_FILE}")

        return

    report = {
        "source": GROUND_ARCHIVE_URL,
        "discovery_mode": "latest_ground_archive_entries",
        "input_file": args.input,
        "requested_limit": args.latest_limit,
        "retrieved_at_utc": utc_now(),
        "flight_candidate_count": len(candidates),
        "ground_archive_event_count": 0,
        "selected_ground_event_count": 0,
        "flight_metadata_match_count": 0,
        "shortlist_count": 0,
        "ground_pages_retrieved": 0,
        "ground_images_downloaded": 0,
        "media_failed": 0,
        "records": [],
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
        raise SystemExit(
            f"Ground archive retrieval failed: {exc}"
        )

    report["ground_archive_event_count"] = len(archive_events)

    # The archive is presented newest first.
    # Determine eligibility using the explicit date on each ground page.
    current_year = int(utc_now()[:4])
    cutoff_date = f"{current_year - 1:04d}-01-01"

    eligible_events = []
    report["archive_entries_scanned_for_dates"] = 0
    report["date_discovery_errors"] = []
    report["eligibility_window_start"] = cutoff_date

    for event in archive_events:
        trigger_id = event["trigger_id"]
        report["archive_entries_scanned_for_dates"] += 1

        try:
            page_html = fetch_text(event["ground_page_url"])
            metadata = parse_ground_event_page(
                page_html,
                event["ground_page_url"],
            )

            if metadata["trigger_id"] != trigger_id:
                raise ValueError(
                    f"Trigger ID mismatch: archive={trigger_id}, "
                    f"page={metadata['trigger_id']}"
                )

            event_date = metadata["observation_datetime_utc"][:10]

            # Archive is newest first, so older entries end the scan.
            if event_date < cutoff_date:
                break

            event["trigger_date"] = metadata["trigger_date"]
            event["observation_datetime_utc"] = (
                metadata["observation_datetime_utc"]
            )

            eligible_events.append(event)

        except Exception as exc:
            report["date_discovery_errors"].append({
                "trigger_id": trigger_id,
                "error": str(exc),
            })

    selected_events = eligible_events[:args.latest_limit]

    report["eligible_ground_event_count"] = len(eligible_events)
    report["selected_ground_event_count"] = len(selected_events)
    report["outside_window_boundary_reached"] = (
        len(eligible_events) < len(archive_events)
    )

    shortlist = []

    for index, event in enumerate(selected_events, start=1):
        trigger_id = event["trigger_id"]
        candidate = candidates.get(trigger_id)

        print(
            f"[{index}/{len(selected_events)}] "
            f"Retrieving ground event {trigger_id}..."
        )

        try:
            record, event_report = process_match(
                event,
                candidate=candidate,
                test_mode=False,
            )

            shortlist.append(record)
            report["records"].append(event_report)

            report["ground_pages_retrieved"] += int(
                event_report["ground_page_retrieved"]
            )
            report["flight_metadata_match_count"] += int(
                event_report["flight_match_found"]
            )
            report["ground_images_downloaded"] += (
                event_report["ground_images_downloaded"]
            )
            report["media_failed"] += event_report["media_failed"]

            print(
                f"  images="
                f"{event_report['ground_images_downloaded']}/4; "
                f"complete="
                f"{event_report['media_retrieval_complete']}; "
                f"failed={event_report['media_failed']}"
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
        "discovery_mode": "latest_ground_archive_entries",
        "source": GROUND_ARCHIVE_URL,
        "retrieved_at_utc": utc_now(),
        "requested_limit": args.latest_limit,
        "ground_archive_event_count": len(archive_events),
        "shortlist_count": len(shortlist),
        "records": shortlist,
    }

    write_json(OUTPUT_FILE, output)

    report["completed_at_utc"] = utc_now()
    report["shortlist_count"] = len(shortlist)

    write_json(REPORT_FILE, report)

    print()
    print(f"Ground archive events: {len(archive_events)}")
    print(f"Selected entries:      {len(selected_events)}")
    print(f"Shortlisted:           {len(shortlist)}")
    print(
        "Flight metadata matches: "
        f"{report['flight_metadata_match_count']}"
    )
    print(
        "Ground images downloaded: "
        f"{report['ground_images_downloaded']}"
    )
    print(f"Media failures:        {report['media_failed']}")
    print(f"Errors:                {len(report['errors'])}")
    print(f"Output:                {OUTPUT_FILE}")
    print(f"Report:                {REPORT_FILE}")


if __name__ == "__main__":
    main()

