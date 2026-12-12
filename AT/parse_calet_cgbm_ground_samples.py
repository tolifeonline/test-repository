
#!/usr/bin/env python3
"""
Parse CALET CGBM flight-source ASCII lightcurves associated with
events shortlisted from the ground-processed archive.

Important:
- Ground archive membership determines shortlist inclusion.
- The ASCII lightcurves are flight-source data, not ground-processed ASCII.
- MDC timestamps are preserved; no UTC conversion is attempted.
- The 24 count channels are summarised individually.
- No event classification or GRB confirmation is inferred.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


EXPECTED_COLUMNS = 25
CHANNELS_PER_DETECTOR = 8
NOMINAL_INTERVAL_SECONDS = 0.125

DETECTORS = ("HXM1", "HXM2", "SGM")


def finite_number(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("non-finite numeric value")
    return number


def percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None

    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = math.floor(position)
    upper = math.ceil(position)

    if lower == upper:
        return ordered[lower]

    weight = position - lower
    return ordered[lower] * (1 - weight) + ordered[upper] * weight


def channel_name(index: int) -> tuple[str, str]:
    detector_index = index // CHANNELS_PER_DETECTOR
    channel_index = index % CHANNELS_PER_DETECTOR + 1

    detector = DETECTORS[detector_index]
    return detector, f"{detector}_CH{channel_index:02d}"


def parse_ascii_file(path: Path) -> dict[str, Any]:
    timestamps: list[float] = []
    channel_values: list[list[float]] = [
        [] for _ in range(EXPECTED_COLUMNS - 1)
    ]

    total_lines = 0
    blank_lines = 0
    malformed_rows = 0
    malformed_examples: list[dict[str, Any]] = []
    non_integer_count_values = 0
    negative_count_values = 0

    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line_number, raw_line in enumerate(handle, start=1):
            total_lines += 1
            line = raw_line.strip()

            if not line:
                blank_lines += 1
                continue

            fields = line.split()

            if len(fields) != EXPECTED_COLUMNS:
                malformed_rows += 1
                if len(malformed_examples) < 10:
                    malformed_examples.append({
                        "line": line_number,
                        "reason": "incorrect_column_count",
                        "columns_found": len(fields),
                    })
                continue

            try:
                values = [finite_number(item) for item in fields]
            except ValueError as exc:
                malformed_rows += 1
                if len(malformed_examples) < 10:
                    malformed_examples.append({
                        "line": line_number,
                        "reason": "invalid_numeric_value",
                        "detail": str(exc),
                    })
                continue

            timestamps.append(values[0])

            for channel_index, value in enumerate(values[1:]):
                channel_values[channel_index].append(value)

                if value < 0:
                    negative_count_values += 1

                if not math.isclose(value, round(value), abs_tol=1e-8):
                    non_integer_count_values += 1

    if not timestamps:
        return {
            "status": "no_valid_rows",
            "source_file": str(path),
            "total_lines": total_lines,
            "valid_rows": 0,
            "malformed_rows": malformed_rows,
            "blank_lines": blank_lines,
            "malformed_examples": malformed_examples,
        }

    intervals = [
        timestamps[index] - timestamps[index - 1]
        for index in range(1, len(timestamps))
    ]

    positive_intervals = [value for value in intervals if value > 0]
    duplicate_steps = sum(value == 0 for value in intervals)
    decreasing_steps = sum(value < 0 for value in intervals)

    median_interval = (
        statistics.median(positive_intervals)
        if positive_intervals else None
    )

    interval_outliers = []
    if median_interval is not None:
        # Report unusually large or small positive intervals relative to
        # the observed median. This is diagnostic, not an automatic rejection.
        lower_limit = median_interval * 0.5
        upper_limit = median_interval * 1.5

        interval_outliers = [
            value for value in positive_intervals
            if value < lower_limit or value > upper_limit
        ]

    largest_gaps = sorted(
        positive_intervals,
        reverse=True
    )[:10]

    channel_summaries = []

    for index, values in enumerate(channel_values):
        detector, name = channel_name(index)

        if not values:
            channel_summaries.append({
                "detector": detector,
                "channel": name,
                "valid_values": 0,
            })
            continue

        peak_index = max(range(len(values)), key=values.__getitem__)

        channel_summaries.append({
            "detector": detector,
            "channel": name,
            "valid_values": len(values),
            "total_counts": sum(values),
            "mean_counts_per_bin": statistics.mean(values),
            "median_counts_per_bin": statistics.median(values),
            "minimum_counts_per_bin": min(values),
            "maximum_counts_per_bin": values[peak_index],
            "peak_row_index": peak_index,
            "peak_mdc_timestamp": timestamps[peak_index],
        })

    return {
        "status": "parsed",
        "source_file": str(path),
        "format": {
            "expected_columns": EXPECTED_COLUMNS,
            "timestamp_column": 1,
            "count_channel_columns": 24,
            "detector_channel_groups": {
                "HXM1": "columns 2-9",
                "HXM2": "columns 10-17",
                "SGM": "columns 18-25",
            },
        },
        "row_validation": {
            "total_lines": total_lines,
            "blank_lines": blank_lines,
            "valid_rows": len(timestamps),
            "malformed_rows": malformed_rows,
            "malformed_examples": malformed_examples,
            "negative_count_values": negative_count_values,
            "non_integer_count_values": non_integer_count_values,
        },
        "time_series": {
            "timestamp_reference": "MDC; no UTC conversion applied",
            "first_mdc_timestamp": timestamps[0],
            "last_mdc_timestamp": timestamps[-1],
            "timestamp_span_seconds": timestamps[-1] - timestamps[0],
            "interval_count": len(intervals),
            "positive_interval_count": len(positive_intervals),
            "median_positive_interval_seconds": median_interval,
            "minimum_positive_interval_seconds": (
                min(positive_intervals) if positive_intervals else None
            ),
            "maximum_positive_interval_seconds": (
                max(positive_intervals) if positive_intervals else None
            ),
            "p05_positive_interval_seconds": percentile(
                positive_intervals, 0.05
            ),
            "p95_positive_interval_seconds": percentile(
                positive_intervals, 0.95
            ),
            "nominal_interval_reference_seconds": (
                NOMINAL_INTERVAL_SECONDS
            ),
            "duplicate_timestamp_steps": duplicate_steps,
            "decreasing_timestamp_steps": decreasing_steps,
            "positive_interval_outliers_vs_median": len(interval_outliers),
            "largest_positive_intervals_seconds": largest_gaps,
        },
        "channels": channel_summaries,
        "interpretation_notes": [
            "Channel statistics are reported separately.",
            "Do not sum all 24 channels as a single physical count total.",
            "Channel energy ranges may overlap.",
            "MDC timestamps have not been converted to UTC.",
            "Lightcurve statistics alone do not establish event classification.",
        ],
    }


def find_ascii_media(record: dict[str, Any]) -> dict[str, Any] | None:
    media = record.get("media", [])

    if not isinstance(media, list):
        return None

    for item in media:
        if (
            isinstance(item, dict)
            and item.get("type") == "flight_ascii_lightcurve"
        ):
            return item

    return None


def analyse_record(
    record: dict[str, Any],
    repository_root: Path,
) -> dict[str, Any]:
    ground = record.get("ground_archive") or {}
    media = find_ascii_media(record)

    result = {
        "record_id": record.get("record_id"),
        "trigger_id": record.get("trigger_id"),
        "selection_status": record.get("selection_status"),
        "classification_status": record.get("classification_status"),
        "ground_archive": {
            "event_name": ground.get("event_name"),
            "event_time": ground.get("event_time"),
            "mdc_time": ground.get("mdc_time"),
            "detection_type": ground.get("detection_type"),
            "gcn_notice_available": ground.get("gcn_notice_available"),
            "ground_page_url": ground.get("ground_page_url"),
        },
        "flight_ascii": None,
        "ground_images": [],
    }

    if isinstance(record.get("media"), list):
        for item in record["media"]:
            if (
                isinstance(item, dict)
                and item.get("type") == "ground_lightcurve_image"
            ):
                result["ground_images"].append({
                    "source_url": item.get("source_url"),
                    "download_status": item.get("download_status"),
                    "local_path": item.get("local_path"),
                })

    if media is None:
        result["flight_ascii"] = {
            "status": "not_listed",
            "source_type": "flight_ascii_lightcurve",
        }
        return result

    ascii_result = {
        "source_type": "flight_ascii_lightcurve",
        "source_url": media.get("source_url"),
        "download_status": media.get("download_status"),
        "local_path": media.get("local_path"),
    }

    local_path = media.get("local_path")

    if media.get("download_status") != "downloaded" or not local_path:
        ascii_result["status"] = "not_downloaded"
        result["flight_ascii"] = ascii_result
        return result

    path = repository_root / local_path

    if not path.is_file():
        ascii_result["status"] = "missing_local_file"
        result["flight_ascii"] = ascii_result
        return result

    try:
        parsed = parse_ascii_file(path)
        ascii_result["status"] = parsed.get("status")
        ascii_result["analysis"] = parsed
    except (OSError, UnicodeError, ValueError) as exc:
        ascii_result["status"] = "parse_error"
        ascii_result["error"] = str(exc)

    result["flight_ascii"] = ascii_result
    return result


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Analyse CALET CGBM ground-shortlisted event lightcurves."
    )
    parser.add_argument(
        "--input",
        default="results/calet-cgbm-ground-shortlist3.json",
        help="Ground shortlist JSON input.",
    )
    parser.add_argument(
        "--output",
        default="results/calet-cgbm-ground-analysis3.json",
        help="Analysis JSON output.",
    )
    parser.add_argument(
        "--root",
        default=".",
        help="Repository root used to resolve local media paths.",
    )

    args = parser.parse_args()

    repository_root = Path(args.root).resolve()
    input_path = repository_root / args.input
    output_path = repository_root / args.output

    if not input_path.is_file():
        print(f"ERROR: Input file not found: {input_path}", file=sys.stderr)
        return 1

    try:
        with input_path.open("r", encoding="utf-8") as handle:
            source = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: Cannot read input JSON: {exc}", file=sys.stderr)
        return 1

    records = source.get("records")

    if not isinstance(records, list):
        print("ERROR: Input JSON does not contain a records array.", file=sys.stderr)
        return 1

    analysed_records = [
        analyse_record(record, repository_root)
        for record in records
        if isinstance(record, dict)
    ]

    status_counts: dict[str, int] = {}

    for record in analysed_records:
        status = (
            (record.get("flight_ascii") or {}).get("status")
            or "unknown"
        )
        status_counts[status] = status_counts.get(status, 0) + 1

    output = {
        "schema_version": "1.0",
        "mission": "CALET",
        "instrument": "CGBM",
        "analysis_type": "ground_shortlist_flight_ascii_diagnostics",
        "source_shortlist": str(args.input),
        "source_archive": source.get("source"),
        "source_retrieved_at_utc": source.get("retrieved_at_utc"),
        "analysis_generated_at_utc": datetime.now(
            timezone.utc
        ).isoformat(),
        "record_count": len(analysed_records),
        "flight_ascii_status_counts": status_counts,
        "methodology": {
            "shortlist_basis": (
                "Presence in the CALET CGBM ground-processed archive."
            ),
            "ascii_provenance": (
                "Flight-source ASCII lightcurve linked from each event."
            ),
            "timestamp_handling": (
                "MDC values retained without conversion to UTC."
            ),
            "channel_handling": (
                "24 channels analysed individually in HXM1, HXM2 and SGM groups."
            ),
            "classification": (
                "Not inferred by this parser; classification remains a separate assessment."
            ),
            "interval_diagnostics": (
                "Intervals are descriptive diagnostics, not automatic event rejection criteria."
            ),
        },
        "records": analysed_records,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)

    with output_path.open("w", encoding="utf-8") as handle:
        json.dump(output, handle, indent=2, ensure_ascii=False)
        handle.write("\n")

    print(f"Input:                  {input_path}")
    print(f"Output:                 {output_path}")
    print(f"Ground shortlist rows:  {len(records)}")
    print(f"Analysed records:       {len(analysed_records)}")
    print("Flight ASCII statuses:")

    for status, count in sorted(status_counts.items()):
        print(f"  {status}: {count}")

    print("Parser completed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
