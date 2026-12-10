
#!/usr/bin/env python3

import json
import math
import sys
import urllib.request

from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


BASE_URL = (
    "https://data.darts.isas.jaxa.jp/pub/calet/"
    "cal-v1.1/CHD/level1.1/obs/2026/"
)

DATES = [
    "20261207",
    "20261208",
    "20261209",
]

OUTPUT = Path("AT/calet-chd-inspection.json")


def download_file(date):
    filename = f"CHD_{date[2:]}.dat"
    url = BASE_URL + filename

    print(f"\nDownloading {filename}")
    print(f"URL: {url}")

    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "AstronomicalTime-CALET-Research/1.0"
        },
    )

    with urllib.request.urlopen(
        request,
        timeout=180,
    ) as response:
        data = response.read()

    if not data:
        raise RuntimeError(f"Empty download: {filename}")

    print(f"Downloaded bytes: {len(data):,}")

    return filename, data


def parse_records(data):
    records = []
    skipped_lines = 0

    for line_number, raw_line in enumerate(
        data.decode("ascii", errors="replace").splitlines(),
        start=1,
    ):
        line = raw_line.strip()

        if not line or line.startswith("#"):
            continue

        fields = line.split()

        if len(fields) != 8:
            skipped_lines += 1
            continue

        try:
            values = [float(value) for value in fields]
        except ValueError:
            skipped_lines += 1
            continue

        if not all(math.isfinite(value) for value in values):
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

    return records, skipped_lines


def summarize(filename, data, records, skipped_lines):
    flag_counts = Counter(
        record["flag"] for record in records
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

    other_flags = [
        record for record in records
        if record["flag"] not in (0, 1, 2)
    ]

    print(f"\n{'=' * 55}")
    print(f"FILE: {filename}")
    print(f"{'=' * 55}")

    print("Downloaded bytes:", f"{len(data):,}")
    print("Total valid records:", len(records))
    print("Skipped lines:", skipped_lines)

    print("\nFlag distribution:")
    print(json.dumps(
        dict(sorted(flag_counts.items())),
        indent=2,
    ))

    print("\nFirst five parsed records:")

    for record in records[:5]:
        print(json.dumps(record))

    print("\nQuality counts:")
    print("Nominal (1):", len(nominal))
    print("Abnormal (0):", len(abnormal))
    print("Undetermined (2):", len(undetermined))
    print("Other flags:", len(other_flags))

    result = {
        "filename": filename,
        "download_bytes": len(data),
        "total_records": len(records),
        "skipped_lines": skipped_lines,
        "flag_distribution": {
            str(key): value
            for key, value in sorted(flag_counts.items())
        },
        "nominal_records": len(nominal),
        "abnormal_records": len(abnormal),
        "undetermined_records": len(undetermined),
        "other_flag_records": len(other_flags),
        "sample_records": records[:5],
        "nominal_summary": None,
    }

    if not records:
        result["diagnostic"] = "No valid records parsed."
        return result

    timestamps = [
        record["unix_time"] for record in records
    ]

    result["all_records_time_range_utc"] = {
        "start": datetime.fromtimestamp(
            min(timestamps),
            timezone.utc,
        ).isoformat(),
        "end": datetime.fromtimestamp(
            max(timestamps),
            timezone.utc,
        ).isoformat(),
    }

    if not nominal:
        result["diagnostic"] = (
            "No records with flag value 1. "
            "Nominal scientific summaries were not calculated."
        )

        print("\nWARNING: No nominal records.")
        print("Retaining diagnostic information only.")

        return result

    total_duration = sum(
        record["duration"] for record in nominal
    )

    total_x = sum(
        record["count_x"] for record in nominal
    )

    total_y = sum(
        record["count_y"] for record in nominal
    )

    rates_x = [
        record["count_x"] / record["duration"]
        for record in nominal
    ]

    rates_y = [
        record["count_y"] / record["duration"]
        for record in nominal
    ]

    nominal_timestamps = [
        record["unix_time"] for record in nominal
    ]

    def weighted_rate(count):
        if total_duration <= 0:
            return None

        return count / total_duration

    summary = {
        "observation_start_utc": datetime.fromtimestamp(
            min(nominal_timestamps),
            timezone.utc,
        ).isoformat(),

        "observation_end_utc": datetime.fromtimestamp(
            max(nominal_timestamps),
            timezone.utc,
        ).isoformat(),

        "total_nominal_exposure_seconds": total_duration,

        "maximum_bin_duration_seconds": max(
            record["duration"] for record in nominal
        ),

        "bins_over_60_seconds": sum(
            1 for record in nominal
            if record["duration"] > 60
        ),

        "nominal_counts_x": total_x,
        "nominal_counts_y": total_y,

        "weighted_rate_x_counts_per_second": weighted_rate(
            total_x
        ),

        "weighted_rate_y_counts_per_second": weighted_rate(
            total_y
        ),

        "minimum_rate_x": min(rates_x),
        "maximum_rate_x": max(rates_x),

        "minimum_rate_y": min(rates_y),
        "maximum_rate_y": max(rates_y),

        "mean_iss_latitude": sum(
            record["latitude"] for record in nominal
        ) / len(nominal),

        "mean_iss_longitude": sum(
            record["longitude"] for record in nominal
        ) / len(nominal),

        "mean_iss_altitude_km": sum(
            record["altitude_km"] for record in nominal
        ) / len(nominal),
    }

    result["nominal_summary"] = summary

    print("\nNominal measurement summary:")
    print(json.dumps(summary, indent=2))

    return result


def main():
    now = datetime.now(timezone.utc)

    results = []

    for date in DATES:
        filename, data = download_file(date)

        records, skipped_lines = parse_records(data)

        result = summarize(
            filename,
            data,
            records,
            skipped_lines,
        )

        results.append(result)

    report = {
        "generated_at_utc": now.isoformat(),

        "source": "JAXA ISAS DARTS",

        "dataset": (
            "CALET CAL/CHD Level 1.1 v1.1"
        ),

        "source_url": BASE_URL,

        "dates_inspected": DATES,

        "column_definitions": {
            "1": "UTC Unix timestamp",
            "2": "Integration duration in seconds",
            "3": "CHD-X counts",
            "4": "CHD-Y counts",
            "5": "ISS latitude in degrees",
            "6": "ISS longitude in degrees",
            "7": "ISS altitude in kilometres",
            "8": "Data-operation flag",
        },

        "flag_meanings": {
            "0": "Abnormal",
            "1": "Nominal",
            "2": "Undetermined",
            "other": "Unclassified; requires investigation",
        },

        "processing_policy": {
            "nominal_flag": 1,
            "non_nominal_records_retained": True,
            "non_nominal_records_used_in_summary": False,
            "unknown_flags_rejected_from_summary": True,
        },

        "results": results,
    }

    OUTPUT.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    OUTPUT.write_text(
        json.dumps(report, indent=2),
        encoding="utf-8",
    )

    print(f"\n{'=' * 55}")
    print("CALET INSPECTION COMPLETED")
    print(f"{'=' * 55}")

    print("Files inspected:", len(results))

    print(
        "Files with nominal records:",
        sum(
            1 for result in results
            if result["nominal_records"] > 0
        ),
    )

    print(
        "Files without nominal records:",
        sum(
            1 for result in results
            if result["nominal_records"] == 0
        ),
    )

    print("Report:", OUTPUT)


if __name__ == "__main__":
    try:
        main()

    except Exception as exc:
        print(
            f"CALET inspection failed: {exc}",
            file=sys.stderr,
        )
        raise
