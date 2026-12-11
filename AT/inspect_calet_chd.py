
#!/usr/bin/env python3

import hashlib
import json
import math
import statistics
import sys
import urllib.error
import urllib.request

from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


# ------------------------------------------------------------
# Configuration
# ------------------------------------------------------------

BASE_URL = (
    "https://data.darts.isas.jaxa.jp/pub/calet/"
    "cal-v1.1/CHD/level1.1/obs/"
)

DATES = [
    # Recent observations
    "20261209",
    "20261208",
    "20261207",

    # Historical comparisons
    "20261101",
    "20260901",
    "20260601",
    "20260301",
    "20251201",
    "20241201",
]

OUTPUT = Path("AT/calet-chd-inspection.json")

REQUEST_TIMEOUT = 180

USER_AGENT = "AstronomicalTime-CALET-Research/2.0"

LONG_DURATION_SECONDS = 60
LARGE_GAP_SECONDS = 60

FLAG_MEANINGS = {
    "0": "Abnormal",
    "1": "Nominal",
    "2": "Undetermined",
    "other": "Unclassified; requires investigation",
}


# ------------------------------------------------------------
# Source column definitions
# ------------------------------------------------------------

COLUMN_DEFINITIONS = {
    "unix_time": {
        "column": 1,
        "name": "UTC Unix timestamp",
        "unit": "seconds",
        "description": "Measurement timestamp in UTC Unix time.",
    },
    "duration": {
        "column": 2,
        "name": "Integration duration",
        "unit": "seconds",
        "description": "Duration represented by the measurement.",
    },
    "count_x": {
        "column": 3,
        "name": "CHD-X counts",
        "unit": "counts",
        "description": "Recorded counts in CHD-X.",
    },
    "count_y": {
        "column": 4,
        "name": "CHD-Y counts",
        "unit": "counts",
        "description": "Recorded counts in CHD-Y.",
    },
    "latitude": {
        "column": 5,
        "name": "ISS latitude",
        "unit": "degrees",
        "description": "ISS latitude associated with the measurement.",
    },
    "longitude": {
        "column": 6,
        "name": "ISS longitude",
        "unit": "degrees",
        "description": "ISS longitude associated with the measurement.",
    },
    "altitude_km": {
        "column": 7,
        "name": "ISS altitude",
        "unit": "kilometres",
        "description": "ISS altitude associated with the measurement.",
    },
    "flag": {
        "column": 8,
        "name": "Data-operation flag",
        "unit": None,
        "description": "CALET data-operation quality/status flag.",
    },
}


NUMERIC_FIELDS = [
    "unix_time",
    "duration",
    "count_x",
    "count_y",
    "latitude",
    "longitude",
    "altitude_km",
]


# ------------------------------------------------------------
# General utilities
# ------------------------------------------------------------

def utc_iso(timestamp):
    return datetime.fromtimestamp(
        timestamp,
        timezone.utc,
    ).isoformat()


def percentile(values, fraction):
    """Calculate a linearly interpolated percentile."""

    if not values:
        return None

    ordered = sorted(values)

    if len(ordered) == 1:
        return ordered[0]

    position = (len(ordered) - 1) * fraction

    lower = math.floor(position)
    upper = math.ceil(position)

    if lower == upper:
        return ordered[lower]

    weight = position - lower

    return (
        ordered[lower] * (1 - weight)
        + ordered[upper] * weight
    )


def numeric_summary(values):
    """Summarise a numeric parameter."""

    values = [
        float(value)
        for value in values
        if math.isfinite(float(value))
    ]

    if not values:
        return None

    return {
        "count": len(values),
        "minimum": min(values),
        "maximum": max(values),
        "mean": statistics.mean(values),
        "median": statistics.median(values),
        "standard_deviation": (
            statistics.pstdev(values)
            if len(values) > 1
            else 0.0
        ),
        "percentile_05": percentile(values, 0.05),
        "percentile_25": percentile(values, 0.25),
        "percentile_75": percentile(values, 0.75),
        "percentile_95": percentile(values, 0.95),
        "first_five_values": values[:5],
    }


def safe_mean(values):
    return statistics.mean(values) if values else None


def file_sha256(data):
    return hashlib.sha256(data).hexdigest()


# ------------------------------------------------------------
# Download and source metadata
# ------------------------------------------------------------

def download_file(date):
    """
    Download a daily file from its year-specific directory.

    Example:
    20261209 ->
    .../obs/2026/CHD_261209.dat
    """

    year = date[:4]
    filename = f"CHD_{date[2:]}.dat"

    url = f"{BASE_URL}{year}/{filename}"

    print(f"\nDownloading {filename}")
    print(f"URL: {url}")

    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
        },
    )

    with urllib.request.urlopen(
        request,
        timeout=REQUEST_TIMEOUT,
    ) as response:

        data = response.read()

        response_metadata = {
            "http_status": response.status,
            "content_type": response.headers.get(
                "Content-Type"
            ),
            "content_length_header": response.headers.get(
                "Content-Length"
            ),
            "last_modified": response.headers.get(
                "Last-Modified"
            ),
            "etag": response.headers.get("ETag"),
            "content_encoding": response.headers.get(
                "Content-Encoding"
            ),
            "final_url": response.geturl(),
        }

    if not data:
        raise RuntimeError(
            f"Empty download: {filename}"
        )

    digest = file_sha256(data)

    print("Downloaded bytes:", f"{len(data):,}")
    print("SHA-256:", digest)

    return {
        "filename": filename,
        "requested_date": date,
        "source_year": year,
        "url": url,
        "data": data,
        "download_bytes": len(data),
        "sha256": digest,
        "response_metadata": response_metadata,
    }


# ------------------------------------------------------------
# Data parsing
# ------------------------------------------------------------

def parse_records(data):
    records = []
    skipped_lines = 0
    comment_lines = []

    decoded = data.decode(
        "ascii",
        errors="replace",
    )

    lines = decoded.splitlines()

    for line_number, raw_line in enumerate(
        lines,
        start=1,
    ):
        line = raw_line.strip()

        if not line:
            continue

        if line.startswith("#"):
            comment_lines.append(line)
            continue

        fields = line.split()

        if len(fields) != 8:
            skipped_lines += 1
            continue

        try:
            values = [
                float(value)
                for value in fields
            ]
        except ValueError:
            skipped_lines += 1
            continue

        if not all(
            math.isfinite(value)
            for value in values
        ):
            skipped_lines += 1
            continue

        (
            timestamp,
            duration,
            count_x,
            count_y,
            latitude,
            longitude,
            altitude,
            flag_value,
        ) = values

        if duration <= 0:
            skipped_lines += 1
            continue

        if not flag_value.is_integer():
            skipped_lines += 1
            continue

        records.append({
            "source_line": line_number,
            "unix_time": timestamp,
            "duration": duration,
            "count_x": count_x,
            "count_y": count_y,
            "latitude": latitude,
            "longitude": longitude,
            "altitude_km": altitude,
            "flag": int(flag_value),
        })

    return {
        "records": records,
        "skipped_lines": skipped_lines,
        "comment_lines": comment_lines,
        "total_source_lines": len(lines),
    }


# ------------------------------------------------------------
# Derived measurement parameters
# ------------------------------------------------------------

def add_derived_parameters(records):
    """
    Calculate detector count rates.

    Original counts and integration durations are retained.
    """

    for record in records:
        duration = record["duration"]

        record["rate_x_counts_per_second"] = (
            record["count_x"] / duration
        )

        record["rate_y_counts_per_second"] = (
            record["count_y"] / duration
        )


# ------------------------------------------------------------
# Parameter profiling
# ------------------------------------------------------------

def profile_parameters(records):
    profiles = {}

    for field, definition in COLUMN_DEFINITIONS.items():

        if field == "flag":
            continue

        values = [
            record[field]
            for record in records
        ]

        profiles[field] = {
            **definition,
            "statistics": numeric_summary(values),
        }

    derived_fields = {
        "rate_x_counts_per_second": (
            "Derived CHD-X count rate."
        ),
        "rate_y_counts_per_second": (
            "Derived CHD-Y count rate."
        ),
    }

    for field, description in derived_fields.items():

        values = [
            record[field]
            for record in records
        ]

        profiles[field] = {
            "name": field,
            "unit": "counts per second",
            "description": (
                description
                + " Calculated as counts divided by "
                "integration duration."
            ),
            "statistics": numeric_summary(values),
        }

    return profiles


# ------------------------------------------------------------
# Sampling and observation coverage
# ------------------------------------------------------------

def profile_sampling(records):

    if not records:
        return {
            "record_count": 0,
            "status": "no_records",
        }

    timestamps_in_source_order = [
        record["unix_time"]
        for record in records
    ]

    ordered_timestamps = sorted(
        timestamps_in_source_order
    )

    sorted_intervals = [
        ordered_timestamps[index]
        - ordered_timestamps[index - 1]
        for index in range(1, len(ordered_timestamps))
    ]

    positive_intervals = [
        value for value in sorted_intervals
        if value > 0
    ]

    source_order_intervals = [
        timestamps_in_source_order[index]
        - timestamps_in_source_order[index - 1]
        for index in range(1, len(timestamps_in_source_order))
    ]

    median_interval = (
        statistics.median(positive_intervals)
        if positive_intervals
        else None
    )

    durations = [
        record["duration"]
        for record in records
    ]

    return {
        "record_count": len(records),

        "observation_start_utc": utc_iso(
            min(ordered_timestamps)
        ),

        "observation_end_utc": utc_iso(
            max(ordered_timestamps)
        ),

        "elapsed_time_seconds": (
            max(ordered_timestamps)
            - min(ordered_timestamps)
        ),

        "elapsed_time_hours": (
            max(ordered_timestamps)
            - min(ordered_timestamps)
        ) / 3600,

        "timestamp_interval_seconds": numeric_summary(
            positive_intervals
        ),

        "median_timestamp_interval_seconds": median_interval,

        "gaps_over_5_seconds": sum(
            1 for value in positive_intervals
            if value > 5
        ),

        "gaps_over_60_seconds": sum(
            1 for value in positive_intervals
            if value > LARGE_GAP_SECONDS
        ),

        "largest_timestamp_gap_seconds": (
            max(positive_intervals)
            if positive_intervals
            else None
        ),

        "duplicate_timestamps": (
            len(ordered_timestamps)
            - len(set(ordered_timestamps))
        ),

        "out_of_order_source_steps": sum(
            1 for value in source_order_intervals
            if value < 0
        ),

        "nonincreasing_source_steps": sum(
            1 for value in source_order_intervals
            if value <= 0
        ),

        "integration_duration_seconds": numeric_summary(
            durations
        ),

        "integration_durations_over_60_seconds": sum(
            1 for value in durations
            if value > LONG_DURATION_SECONDS
        ),
    }


# ------------------------------------------------------------
# Data integrity diagnostics
# ------------------------------------------------------------

def check_integrity(records):

    checks = {
        "negative_count_x": 0,
        "negative_count_y": 0,
        "latitude_outside_valid_range": 0,
        "longitude_outside_valid_range": 0,
        "negative_altitude": 0,
        "duration_over_60_seconds": 0,
        "non_integer_count_x": 0,
        "non_integer_count_y": 0,
    }

    for record in records:

        if record["count_x"] < 0:
            checks["negative_count_x"] += 1

        if record["count_y"] < 0:
            checks["negative_count_y"] += 1

        if not -90 <= record["latitude"] <= 90:
            checks["latitude_outside_valid_range"] += 1

        if not -180 <= record["longitude"] <= 180:
            checks["longitude_outside_valid_range"] += 1

        if record["altitude_km"] < 0:
            checks["negative_altitude"] += 1

        if record["duration"] > LONG_DURATION_SECONDS:
            checks["duration_over_60_seconds"] += 1

        if not record["count_x"].is_integer():
            checks["non_integer_count_x"] += 1

        if not record["count_y"].is_integer():
            checks["non_integer_count_y"] += 1

    return {
        "checks": checks,
        "interpretation": (
            "Structural and diagnostic checks only. "
            "They do not replace the CALET quality flag "
            "or establish scientific validity."
        ),
    }


# ------------------------------------------------------------
# Flag-based analysis
# ------------------------------------------------------------

def classify_flags(records):

    flag_counts = Counter(
        record["flag"]
        for record in records
    )

    nominal = [
        record for record in records
        if record["flag"] == 1
    ]

    abnormal = [
        record for record in records
        if record["flag"] == 0
    ]

    undetermined = [
        record for record in records
        if record["flag"] == 2
    ]

    other = [
        record for record in records
        if record["flag"] not in (0, 1, 2)
    ]

    return {
        "distribution": {
            str(key): value
            for key, value in sorted(flag_counts.items())
        },

        "nominal": nominal,
        "abnormal": abnormal,
        "undetermined": undetermined,
        "other": other,
    }


def profile_by_flag(classification):

    groups = {
        "nominal_flag_1": classification["nominal"],
        "abnormal_flag_0": classification["abnormal"],
        "undetermined_flag_2": classification["undetermined"],
        "other_flags": classification["other"],
    }

    output = {}

    for name, records in groups.items():

        output[name] = {
            "record_count": len(records),

            "parameter_profiles": profile_parameters(
                records
            ),

            "sampling": profile_sampling(records),
        }

    return output


# ------------------------------------------------------------
# Nominal scientific summary
# ------------------------------------------------------------

def nominal_summary(records):
    """
    Scientific summary uses flag 1 only.
    """

    if not records:
        return None

    total_duration = sum(
        record["duration"]
        for record in records
    )

    total_x = sum(
        record["count_x"]
        for record in records
    )

    total_y = sum(
        record["count_y"]
        for record in records
    )

    timestamps = [
        record["unix_time"]
        for record in records
    ]

    return {
        "quality_selection": {
            "flag": 1,
            "meaning": "Nominal",
            "records_included": len(records),
        },

        "observation_start_utc": utc_iso(
            min(timestamps)
        ),

        "observation_end_utc": utc_iso(
            max(timestamps)
        ),

        "total_nominal_exposure_seconds": total_duration,

        "nominal_counts_x": total_x,
        "nominal_counts_y": total_y,

        "weighted_rate_x_counts_per_second": (
            total_x / total_duration
            if total_duration > 0
            else None
        ),

        "weighted_rate_y_counts_per_second": (
            total_y / total_duration
            if total_duration > 0
            else None
        ),

        "rate_x_distribution": numeric_summary([
            record["rate_x_counts_per_second"]
            for record in records
        ]),

        "rate_y_distribution": numeric_summary([
            record["rate_y_counts_per_second"]
            for record in records
        ]),

        "iss_position": {
            "mean_latitude_degrees": safe_mean([
                record["latitude"]
                for record in records
            ]),

            "mean_longitude_degrees": safe_mean([
                record["longitude"]
                for record in records
            ]),

            "mean_altitude_km": safe_mean([
                record["altitude_km"]
                for record in records
            ]),
        },
    }


# ------------------------------------------------------------
# Date consistency diagnostic
# ------------------------------------------------------------

def check_requested_date(requested_date, records):

    actual_dates = sorted({
        datetime.fromtimestamp(
            record["unix_time"],
            timezone.utc,
        ).strftime("%Y%m%d")
        for record in records
    })

    return {
        "requested_date": requested_date,
        "actual_utc_dates_found": actual_dates,
        "requested_date_present": (
            requested_date in actual_dates
        ),
        "date_mismatch": (
            bool(actual_dates)
            and requested_date not in actual_dates
        ),
    }


# ------------------------------------------------------------
# One-file inspection
# ------------------------------------------------------------

def inspect_file(download):

    filename = download["filename"]
    data = download["data"]

    parsed = parse_records(data)

    records = parsed["records"]

    add_derived_parameters(records)

    classification = classify_flags(records)

    nominal = classification["nominal"]

    print(f"\n{'=' * 65}")
    print(f"FILE: {filename}")
    print(f"{'=' * 65}")

    print("Downloaded bytes:", f"{len(data):,}")
    print("SHA-256:", download["sha256"])
    print("Valid records:", len(records))
    print("Skipped lines:", parsed["skipped_lines"])

    print("\nFlag distribution:")

    print(json.dumps(
        classification["distribution"],
        indent=2,
    ))

    print("\nFirst five records:")

    for record in records[:5]:
        print(json.dumps(record))

    print("\nNominal records:", len(nominal))
    print(
        "Abnormal records:",
        len(classification["abnormal"]),
    )
    print(
        "Undetermined records:",
        len(classification["undetermined"]),
    )
    print(
        "Other flags:",
        len(classification["other"]),
    )

    result = {
        "filename": filename,

        "requested_date": download["requested_date"],
        "source_year": download["source_year"],

        "source_url": download["url"],

        "download_bytes": download["download_bytes"],
        "sha256": download["sha256"],

        "download_response": download["response_metadata"],

        "source_file_comments": parsed["comment_lines"],
        "total_source_lines": parsed["total_source_lines"],

        "total_records": len(records),
        "skipped_lines": parsed["skipped_lines"],

        "flag_distribution": classification["distribution"],

        "nominal_records": len(nominal),
        "abnormal_records": len(classification["abnormal"]),
        "undetermined_records": len(classification["undetermined"]),
        "other_flag_records": len(classification["other"]),

        "sample_records": records[:5],

        "parameter_profiles": profile_parameters(records),

        "sampling": profile_sampling(records),

        "integrity_diagnostics": check_integrity(records),

        "flag_parameter_profiles": profile_by_flag(
            classification
        ),

        "requested_date_check": check_requested_date(
            download["requested_date"],
            records,
        ),

        "nominal_summary": nominal_summary(nominal),
    }

    if not records:

        result["diagnostic"] = (
            "No valid records were parsed. "
            "This file cannot be assessed scientifically."
        )

    elif not nominal:

        result["diagnostic"] = (
            "No records with flag value 1. "
            "Nominal scientific summaries were not calculated. "
            "Non-nominal records are retained for diagnostics."
        )

        print("\nWARNING: No nominal records.")
        print("Diagnostic profiles retained.")

    else:

        result["diagnostic"] = (
            "Nominal records are available. "
            "Scientific summary uses flag 1 only."
        )

        print("\nNominal scientific summary:")

        print(json.dumps(
            result["nominal_summary"],
            indent=2,
        ))

    return result


# ------------------------------------------------------------
# Cross-file comparison
# ------------------------------------------------------------

def compare_files(results):

    output = {
        "files_compared": len(results),
        "files": [],
    }

    for result in results:

        sampling = result.get("sampling", {})
        nominal = result.get("nominal_summary")

        output["files"].append({

            "filename": result["filename"],

            "requested_date": result["requested_date"],

            "download_bytes": result["download_bytes"],

            "sha256": result["sha256"],

            "total_records": result["total_records"],

            "skipped_lines": result["skipped_lines"],

            "flag_distribution": result["flag_distribution"],

            "nominal_records": result["nominal_records"],

            "observation_start_utc": sampling.get(
                "observation_start_utc"
            ),

            "observation_end_utc": sampling.get(
                "observation_end_utc"
            ),

            "median_timestamp_interval_seconds": sampling.get(
                "median_timestamp_interval_seconds"
            ),

            "nominal_weighted_rate_x": (
                nominal.get("weighted_rate_x_counts_per_second")
                if nominal else None
            ),

            "nominal_weighted_rate_y": (
                nominal.get("weighted_rate_y_counts_per_second")
                if nominal else None
            ),
        })

    return output


# ------------------------------------------------------------
# Failed retrieval reporting
# ------------------------------------------------------------

def retrieve_and_inspect(date):

    try:

        download = download_file(date)

        return inspect_file(download)

    except urllib.error.HTTPError as exc:

        print(
            f"HTTP error retrieving {date}: "
            f"{exc.code} {exc.reason}",
            file=sys.stderr,
        )

        return {
            "requested_date": date,
            "status": "download_failed",
            "error_type": "HTTPError",
            "http_status": exc.code,
            "error": str(exc),
        }

    except urllib.error.URLError as exc:

        print(
            f"Network error retrieving {date}: {exc}",
            file=sys.stderr,
        )

        return {
            "requested_date": date,
            "status": "download_failed",
            "error_type": "URLError",
            "error": str(exc),
        }

    except Exception as exc:

        print(
            f"Inspection error for {date}: {exc}",
            file=sys.stderr,
        )

        return {
            "requested_date": date,
            "status": "inspection_failed",
            "error_type": type(exc).__name__,
            "error": str(exc),
        }


# ------------------------------------------------------------
# Main
# ------------------------------------------------------------

def main():

    generated_at = datetime.now(timezone.utc)

    print("CALET CHD Level 1.1 v1.1 data inspection")
    print("Source: JAXA ISAS DARTS")
    print("Base URL:", BASE_URL)

    print("\nDates scheduled for inspection:")

    for date in DATES:
        print(" ", date)

    results = []

    for date in DATES:

        result = retrieve_and_inspect(date)

        results.append(result)

    successful = [
        result for result in results
        if result.get("status") not in (
            "download_failed",
            "inspection_failed",
        )
    ]

    failed = [
        result for result in results
        if result.get("status") in (
            "download_failed",
            "inspection_failed",
        )
    ]

    nominal_files = [
        result for result in successful
        if result.get("nominal_records", 0) > 0
    ]

    comparison = compare_files(successful)

    report = {

        "report_type": (
            "CALET CHD recent and historical data inspection"
        ),

        "report_version": "3.0",

        "generated_at_utc": generated_at.isoformat(),

        "source": {
            "organisation": "JAXA ISAS DARTS",
            "dataset": "CALET CAL/CHD Level 1.1 v1.1",
            "base_url": BASE_URL,
            "dataset_page": (
                "https://darts.isas.jaxa.jp/en/datasets/"
                "darts:calet-cal-chd-1.1/"
            ),
        },

        "retrieval_plan": {
            "dates_requested": DATES,

            "retrieval_years": sorted({
                date[:4] for date in DATES
            }),

            "requested_file_count": len(DATES),

            "successful_file_count": len(successful),

            "failed_file_count": len(failed),
        },

        "column_definitions": COLUMN_DEFINITIONS,

        "derived_parameters": {

            "rate_x_counts_per_second": (
                "CHD-X counts divided by integration duration."
            ),

            "rate_y_counts_per_second": (
                "CHD-Y counts divided by integration duration."
            ),
        },

        "flag_meanings": FLAG_MEANINGS,

        "processing_policy": {

            "nominal_flag": 1,

            "nominal_scientific_summary_uses_flag_1_only": True,

            "non_nominal_records_retained": True,

            "undetermined_flag_2_automatically_accepted": False,

            "unknown_flags_automatically_accepted": False,

            "long_duration_records_automatically_removed": False,

            "diagnostic_thresholds": {
                "long_integration_duration_seconds": (
                    LONG_DURATION_SECONDS
                ),

                "large_timestamp_gap_seconds": (
                    LARGE_GAP_SECONDS
                ),
            },
        },

        "methodology_notes": [

            (
                "All eight source columns are parsed as numeric "
                "values. Non-finite values and records with "
                "non-positive duration are skipped."
            ),

            (
                "Derived count rates are calculated as counts "
                "divided by integration duration."
            ),

            (
                "Parameter profiles include all parsed records "
                "unless a flag-specific group is specified."
            ),

            (
                "Only flag 1 contributes to the nominal "
                "scientific summary."
            ),

            (
                "Flag 2 and other non-nominal records are retained "
                "for investigation and are not silently accepted."
            ),

            (
                "Long durations and timestamp gaps are reported "
                "as diagnostics, not automatic rejection criteria."
            ),

            (
                "Structural checks do not establish scientific "
                "validity or replace the CALET quality flag."
            ),

            (
                "Historical records are used for comparison and "
                "are not automatically treated as current observations."
            ),

            (
                "A failed historical download does not stop "
                "the inspection of other dates."
            ),
        ],

        "cross_file_comparison": comparison,

        "failed_retrievals": failed,

        "results": results,
    }

    OUTPUT.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    OUTPUT.write_text(
        json.dumps(
            report,
            indent=2,
            ensure_ascii=False,
            allow_nan=False,
        ),
        encoding="utf-8",
    )

    print(f"\n{'=' * 65}")
    print("CALET INSPECTION COMPLETED")
    print(f"{'=' * 65}")

    print("Files requested:", len(DATES))
    print("Files successfully inspected:", len(successful))
    print("Files with retrieval/inspection failures:", len(failed))
    print("Files with nominal records:", len(nominal_files))

    print("\nCross-file flag comparison:")

    for item in comparison["files"]:

        print(
            item["filename"],
            "| Records:", item["total_records"],
            "| Flags:", item["flag_distribution"],
            "| Nominal:", item["nominal_records"],
        )

    if failed:

        print("\nFailed retrievals:")

        for item in failed:

            print(
                item["requested_date"],
                "|",
                item.get("error_type"),
                "|",
                item.get("error"),
            )

    print("\nReport:", OUTPUT)


if __name__ == "__main__":

    try:
        main()

    except Exception as exc:

        print(
            f"CALET inspection failed: {exc}",
            file=sys.stderr,
        )

        raise
