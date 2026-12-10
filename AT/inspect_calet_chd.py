
#!/usr/bin/env python3

import json
import math
import sys
import urllib.request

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

    print(f"Downloading {filename}")

    request = urllib.request.Request(
        url,
        headers={"User-Agent": "AstronomicalTime-CALET-Research/1.0"},
    )

    with urllib.request.urlopen(request, timeout=180) as response:
        data = response.read()

    if not data:
        raise RuntimeError(f"Empty download: {filename}")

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

        timestamp, duration, count_x, count_y = values[:4]
        latitude, longitude, altitude, flag = values[4:]

        if duration <= 0:
            skipped_lines += 1
            continue

        records.append({
            "unix_time": timestamp,
            "duration": duration,
            "count_x": count_x,
            "count_y": count_y,
            "latitude": latitude,
            "longitude": longitude,
            "altitude_km": altitude,
            "flag": int(flag),
        })

    if not records:
        raise RuntimeError("No valid eight-column records found")

    return records, skipped_lines


def summarize(filename, data, records, skipped_lines):
    nominal = [r for r in records if r["flag"] == 1]
    abnormal = [r for r in records if r["flag"] == 0]
    undetermined = [r for r in records if r["flag"] == 2]

    if not nominal:
        raise RuntimeError(f"No nominal records in {filename}")

    timestamps = [r["unix_time"] for r in records]
    durations = [r["duration"] for r in records]

    total_duration = sum(r["duration"] for r in nominal)
    total_x = sum(r["count_x"] for r in nominal)
    total_y = sum(r["count_y"] for r in nominal)

    def weighted_rate(count):
        return count / total_duration if total_duration else None

    nominal_rates_x = [
        r["count_x"] / r["duration"]
        for r in nominal
    ]

    nominal_rates_y = [
        r["count_y"] / r["duration"]
        for r in nominal
    ]

    start = datetime.fromtimestamp(
        min(timestamps), timezone.utc
    )

    end = datetime.fromtimestamp(
        max(timestamps), timezone.utc
    )

    return {
        "filename": filename,
        "download_bytes": len(data),
        "total_records": len(records),
        "skipped_lines": skipped_lines,
        "nominal_records": len(nominal),
        "abnormal_records": len(abnormal),
        "undetermined_records": len(undetermined),
        "observation_start_utc": start.isoformat(),
        "observation_end_utc": end.isoformat(),
        "first_unix_time": min(timestamps),
        "last_unix_time": max(timestamps),
        "total_nominal_exposure_seconds": total_duration,
        "maximum_bin_duration_seconds": max(durations),
        "bins_over_60_seconds": sum(
            1 for d in durations if d > 60
        ),
        "nominal_counts_x": total_x,
        "nominal_counts_y": total_y,
        "weighted_rate_x_counts_per_second": weighted_rate(total_x),
        "weighted_rate_y_counts_per_second": weighted_rate(total_y),
        "minimum_rate_x": min(nominal_rates_x),
        "maximum_rate_x": max(nominal_rates_x),
        "minimum_rate_y": min(nominal_rates_y),
        "maximum_rate_y": max(nominal_rates_y),
        "mean_iss_latitude": sum(
            r["latitude"] for r in nominal
        ) / len(nominal),
        "mean_iss_altitude_km": sum(
            r["altitude_km"] for r in nominal
        ) / len(nominal),
    }


def main():
    results = []

    for date in DATES:
        filename, data = download_file(date)
        records, skipped = parse_records(data)

        result = summarize(
            filename,
            data,
            records,
            skipped,
        )

        results.append(result)

        print(
            filename,
            "records:", result["total_records"],
            "nominal:", result["nominal_records"],
            "exposure:", round(
                result["total_nominal_exposure_seconds"], 2
            ),
        )

    report = {
        "generated_at_utc": datetime.now(
            timezone.utc
        ).isoformat(),
        "source": "JAXA ISAS DARTS",
        "dataset": "CALET CAL/CHD Level 1.1 v1.1",
        "source_url": BASE_URL,
        "dates_inspected": DATES,
        "flag_meanings": {
            "0": "abnormal",
            "1": "nominal",
            "2": "undetermined",
        },
        "results": results,
    }

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    OUTPUT.write_text(
        json.dumps(report, indent=2),
        encoding="utf-8",
    )

    print("\nInspection report:", OUTPUT)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(
            f"CALET inspection failed: {exc}",
            file=sys.stderr,
        )
        raise
