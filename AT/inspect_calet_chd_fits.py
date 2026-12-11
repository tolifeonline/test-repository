
#!/usr/bin/env python3
"""
import gzip

Inspect CALET CHD Level 1.1 v1.1 FITS files against their
corresponding original DARTS ASCII files.

Scope:
- Three representative dates: recent, intermediate, historical.
- Compare original source columns row by row.
- Compare flag distributions between ASCII and FITS.
- Inspect FITS headers and checksum status.
- Independently verify derived rate and error columns.
- Do not interpret or filter quality flags.

Output:
    results/calet-chd-fits-inspection.json

Dependencies:
    Python 3.11+
    numpy
    astropy
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

import numpy as np
from astropy.io import fits


BASE_URL = (
    "https://data.darts.isas.jaxa.jp/pub/calet/"
    "cal-v1.1/CHD/level1.1/obs"
)

DATES = [
    "20261209",
    "20251201",
    "20241201",
]

OUTPUT = Path("results/calet-chd-fits-inspection.json")
REQUEST_TIMEOUT = 180

USER_AGENT = "AstronomicalTime-CALET-FITS-Inspector/1.0"

# The FITS archive guide specifies these original source columns.
SOURCE_COLUMNS = {
    "unix_time": ("UNIXTIME", "TIME_UNIX"),
    "duration": ("DURATION",),
    "count_x": ("COUNT_CHDX", "COUNT_X"),
    "count_y": ("COUNT_CHDY", "COUNT_Y"),
    "latitude": ("LATITUDE",),
    "longitude": ("LONGITUDE",),
    "altitude_km": ("ALTITUDE",),
    "flag": ("FLAG",),
}

# FITS-derived columns described by the CALET archive guide.
DERIVED_COLUMNS = {
    "rate_x": ("RATE_CHDX",),
    "rate_y": ("RATE_CHDY",),
    "error_x": ("ERROR_CHDX",),
    "error_y": ("ERROR_CHDY",),
    "fractional_exposure": ("FRACEXP",),
}

# Numeric comparison tolerances. These are comparison tolerances,
# not scientific acceptance thresholds.
FLOAT_RTOL = 1e-6
FLOAT_ATOL = 1e-5


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def json_safe(value: Any) -> Any:
    """Convert NumPy and non-finite values into JSON-safe values."""
    if isinstance(value, dict):
        return {str(k): json_safe(v) for k, v in value.items()}

    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]

    if isinstance(value, np.ndarray):
        return json_safe(value.tolist())

    if isinstance(value, np.generic):
        return json_safe(value.item())

    if isinstance(value, float):
        if not math.isfinite(value):
            return None

    if isinstance(value, (str, int, float, bool)) or value is None:
        return value

    return str(value)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def download(url: str) -> tuple[bytes, dict[str, Any]]:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT},
    )

    with urllib.request.urlopen(
        request,
        timeout=REQUEST_TIMEOUT,
    ) as response:
        payload = response.read()

        metadata = {
            "http_status": response.status,
            "content_type": response.headers.get("Content-Type"),
            "content_length": response.headers.get("Content-Length"),
            "last_modified": response.headers.get("Last-Modified"),
            "etag": response.headers.get("ETag"),
            "final_url": response.geturl(),
        }

    metadata["download_bytes"] = len(payload)
    metadata["sha256"] = sha256(payload)

    return payload, metadata


def source_urls(date: str) -> dict[str, str]:
    year = date[:4]
    short_date = date[2:]

    directory = f"{BASE_URL}/{year}"

    return {
        "ascii": f"{directory}/CHD_{short_date}.dat",
        "fits": f"{directory}/ccal_{date}_chd.lc.gz",
    }


def parse_ascii(payload: bytes) -> dict[str, np.ndarray]:
    """
    Parse the eight documented ASCII columns.

    Lines that are blank, comments, malformed, or contain non-finite
    values are counted as skipped. The script does not silently
    remove records based on their quality flag.
    """
    rows = []
    skipped = 0
    comments = []

    text = payload.decode("utf-8", errors="replace")

    for line_number, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()

        if not stripped:
            continue

        if stripped.startswith("#"):
            if len(comments) < 30:
                comments.append(stripped)
            continue

        parts = stripped.split()

        if len(parts) != 8:
            skipped += 1
            continue

        try:
            values = [float(item) for item in parts]
        except ValueError:
            skipped += 1
            continue

        if not all(math.isfinite(value) for value in values):
            skipped += 1
            continue

        if values[1] <= 0:
            skipped += 1
            continue

        rows.append(values)

    if not rows:
        raise ValueError("No valid ASCII measurement rows found")

    array = np.asarray(rows, dtype=np.float64)

    return {
        "unix_time": array[:, 0],
        "duration": array[:, 1],
        "count_x": array[:, 2],
        "count_y": array[:, 3],
        "latitude": array[:, 4],
        "longitude": array[:, 5],
        "altitude_km": array[:, 6],
        "flag": array[:, 7].astype(np.int64),
        "_skipped": np.asarray([skipped]),
        "_comments": np.asarray(comments, dtype=object),
    }


def find_column(
    available_names: list[str],
    candidates: tuple[str, ...],
) -> str | None:
    lookup = {name.upper(): name for name in available_names}

    for candidate in candidates:
        if candidate.upper() in lookup:
            return lookup[candidate.upper()]

    return None


def find_table_hdu(hdul: fits.HDUList) -> tuple[int, Any]:
    for index, hdu in enumerate(hdul):
        if getattr(hdu, "data", None) is None:
            continue

        names = getattr(getattr(hdu.data, "dtype", None), "names", None)

        if names:
            return index, hdu

    raise ValueError("No binary table HDU found in FITS file")


def header_value(header: fits.Header, key: str) -> Any:
    value = header.get(key)

    if isinstance(value, np.generic):
        value = value.item()

    return json_safe(value)


def header_summary(header: fits.Header) -> dict[str, Any]:
    keys = [
        "TELESCOP",
        "INSTRUME",
        "DETNAM",
        "OBS_ID",
        "DATE-OBS",
        "DATE-END",
        "ORIGIN",
        "CREATOR",
        "DATE",
        "CHECKSUM",
        "DATASUM",
        "TIMESYS",
        "TIMEUNIT",
        "TIMEPIXR",
        "CLOCKAPP",
        "TIMEDEL",
        "TELAPSE",
        "ONTIME",
        "EXPOSURE",
        "DEADAPP",
        "HDUCLASS",
        "HDUCLAS1",
        "PROCVER",
        "CALDBVER",
        "SEQPNUM",
    ]

    return {key: header_value(header, key) for key in keys}


def column_metadata(hdu: Any) -> list[dict[str, Any]]:
    result = []

    for column in hdu.columns:
        result.append({
            "name": column.name,
            "format": column.format,
            "unit": column.unit,
            "null": column.null,
            "dim": column.dim,
        })

    return result


def numeric_summary(values: np.ndarray) -> dict[str, Any]:
    values = np.asarray(values, dtype=np.float64)
    finite = values[np.isfinite(values)]

    if finite.size == 0:
        return {"count": 0}

    return {
        "count": int(finite.size),
        "minimum": float(np.min(finite)),
        "maximum": float(np.max(finite)),
        "mean": float(np.mean(finite)),
        "median": float(np.median(finite)),
        "standard_deviation": float(np.std(finite)),
        "first_five": finite[:5].tolist(),
    }


def flag_distribution(values: np.ndarray) -> dict[str, int]:
    counts = Counter(int(value) for value in values)

    return {
        str(key): int(counts[key])
        for key in sorted(counts)
    }


def resolve_fits_columns(
    data: Any,
) -> tuple[dict[str, str], dict[str, str]]:
    names = list(data.names or [])

    source = {}
    derived = {}

    for logical_name, candidates in SOURCE_COLUMNS.items():
        found = find_column(names, candidates)

        if found is not None:
            source[logical_name] = found

    for logical_name, candidates in DERIVED_COLUMNS.items():
        found = find_column(names, candidates)

        if found is not None:
            derived[logical_name] = found

    return source, derived


def compare_arrays(
    ascii_values: np.ndarray,
    fits_values: np.ndarray,
    exact: bool = False,
) -> dict[str, Any]:
    ascii_values = np.asarray(ascii_values)
    fits_values = np.asarray(fits_values)

    result = {
        "ascii_count": int(ascii_values.size),
        "fits_count": int(fits_values.size),
        "same_length": bool(ascii_values.size == fits_values.size),
    }

    if ascii_values.size != fits_values.size:
        result["match"] = False
        result["reason"] = "Different row counts"
        return result

    if exact:
        matches = np.array_equal(ascii_values, fits_values)
        result["match"] = bool(matches)
        result["mismatch_count"] = int(
            np.count_nonzero(ascii_values != fits_values)
        )
        return result

    matches = np.isclose(
        ascii_values,
        fits_values,
        rtol=FLOAT_RTOL,
        atol=FLOAT_ATOL,
        equal_nan=False,
    )

    differences = np.abs(
        ascii_values.astype(np.float64)
        - fits_values.astype(np.float64)
    )

    result["match"] = bool(np.all(matches))
    result["mismatch_count"] = int(np.count_nonzero(~matches))
    result["maximum_absolute_difference"] = (
        float(np.max(differences)) if differences.size else 0.0
    )

    if np.any(~matches):
        indices = np.flatnonzero(~matches)[:10]
        result["first_mismatches"] = [
            {
                "row": int(index),
                "ascii": float(ascii_values[index]),
                "fits": float(fits_values[index]),
            }
            for index in indices
        ]

    return result



def verify_derived_columns(
    data: dict[str, np.ndarray],
) -> dict[str, Any]:
    required = ["duration", "count_x", "count_y"]

    if not all(name in data for name in required):
        return {
            "status": "not_testable",
            "reason": "Required original columns are missing",
        }

    duration = np.asarray(data["duration"], dtype=np.float64)
    count_x = np.asarray(data["count_x"], dtype=np.float64)
    count_y = np.asarray(data["count_y"], dtype=np.float64)

    valid = (
        np.isfinite(duration)
        & (duration > 0)
        & np.isfinite(count_x)
        & np.isfinite(count_y)
    )

    expected = {
        "rate_x": count_x[valid] / duration[valid],
        "rate_y": count_y[valid] / duration[valid],
        "error_x": np.sqrt(np.maximum(count_x[valid], 0)) / duration[valid],
        "error_y": np.sqrt(np.maximum(count_y[valid], 0)) / duration[valid],
    }

    checks = {}

    for logical_name, expected_values in expected.items():
        if logical_name not in data:
            checks[logical_name] = {
                "match": None,
                "reason": "FITS column not found",
            }
            continue

        actual = np.asarray(data[logical_name], dtype=np.float64)[valid]
        checks[logical_name] = compare_arrays(expected_values, actual)

    if "fractional_exposure" in data:
        checks["fractional_exposure"] = {
            "summary": numeric_summary(data["fractional_exposure"]),
            "note": (
                "Profiled but not independently verified. "
                "The archive guide defines it as DURATION / TIMEDEL."
            ),
        }

    return {
        "status": "checked",
        "checks": checks,
    }



def decompress_fits_payload(payload: bytes) -> bytes:
    """Decompress a gzip FITS file and validate its FITS signature."""

    if payload.startswith(b"\x1f\x8b"):
        try:
            decompressed = gzip.decompress(payload)
        except gzip.BadGzipFile as exc:
            raise ValueError(
                f"Downloaded file has a gzip signature but is invalid: {exc}"
            ) from exc
        except EOFError as exc:
            raise ValueError(
                f"Downloaded gzip file is incomplete: {exc}"
            ) from exc
    else:
        decompressed = payload

    if not decompressed.startswith(b"SIMPLE  ="):
        preview = decompressed[:200].decode(
            "ascii", errors="replace"
        )

        raise ValueError(
            "Downloaded content is neither a recognised gzip-compressed "
            "FITS file nor an uncompressed FITS file. "
            f"First 200 bytes: {preview!r}"
        )

    return decompressed


def inspect_fits(payload: bytes) -> dict[str, Any]:
    with fits.open(
        BytesIO(payload),
        mode="readonly",
        memmap=False,
        checksum=True,
    ) as hdul:
        hdu_index, table_hdu = find_table_hdu(hdul)
        data = table_hdu.data

        source_map, derived_map = resolve_fits_columns(data)

        primary_header = header_summary(hdul[0].header)
        extension_header = header_summary(table_hdu.header)

        checksum_results = []

        for index, hdu in enumerate(hdul):
            checksum_results.append({
                "hdu_index": index,
                "name": hdu.name,
                "verify_checksum": hdu.verify_checksum(),
                "verify_datasum": hdu.verify_datasum(),
                "has_checksum": "CHECKSUM" in hdu.header,
                "has_datasum": "DATASUM" in hdu.header,
            })

        extracted = {}

        for logical_name, column_name in source_map.items():
            extracted[logical_name] = np.asarray(
                data[column_name]
            )

        for logical_name, column_name in derived_map.items():
            extracted[logical_name] = np.asarray(
                data[column_name]
            )

        flag_values = extracted.get("flag")

        return {
            "hdu_count": len(hdul),
            "table_hdu_index": hdu_index,
            "table_hdu_name": table_hdu.name,
            "row_count": int(len(data)),
            "primary_header": primary_header,
            "extension_header": extension_header,
            "column_metadata": column_metadata(table_hdu),
            "source_column_mapping": source_map,
            "derived_column_mapping": derived_map,
            "missing_source_columns": [
                key for key in SOURCE_COLUMNS
                if key not in source_map
            ],
            "flag_distribution": (
                flag_distribution(flag_values)
                if flag_values is not None else None
            ),
            "numeric_profiles": {
                name: numeric_summary(values)
                for name, values in extracted.items()
                if name != "flag"
            },
            "checksum_results": checksum_results,
            "extracted_columns": extracted,
        }


def compare_ascii_to_fits(
    ascii_data: dict[str, np.ndarray],
    fits_data: dict[str, Any],
) -> dict[str, Any]:
    fits_columns = fits_data["extracted_columns"]

    comparisons = {}

    for logical_name in SOURCE_COLUMNS:
        if logical_name not in fits_columns:
            comparisons[logical_name] = {
                "match": None,
                "reason": "Corresponding FITS column unavailable",
            }
            continue

        comparisons[logical_name] = compare_arrays(
            ascii_data[logical_name],
            fits_columns[logical_name],
            exact=(logical_name == "flag"),
        )

    ascii_flags = flag_distribution(ascii_data["flag"])

    fits_flags = (
        flag_distribution(fits_columns["flag"])
        if "flag" in fits_columns else None
    )

    all_match = all(
        result.get("match") is True
        for result in comparisons.values()
    )

    return {
        "all_source_columns_match": all_match,
        "ascii_row_count": int(len(ascii_data["unix_time"])),
        "fits_row_count": int(fits_data["row_count"]),
        "ascii_flag_distribution": ascii_flags,
        "fits_flag_distribution": fits_flags,
        "flag_distributions_match": ascii_flags == fits_flags,
        "source_column_comparisons": comparisons,
    }


def inspect_date(date: str) -> dict[str, Any]:
    urls = source_urls(date)

    result = {
        "requested_date": date,
        "urls": urls,
        "status": "failed",
    }

    try:
        ascii_payload, ascii_download = download(urls["ascii"])
        fits_payload, fits_download = download(urls["fits"])
        
        ascii_data = parse_ascii(ascii_payload)
        
        fits_uncompressed = decompress_fits_payload(fits_payload)
        
        fits_download["uncompressed_bytes"] = len(fits_uncompressed)
        fits_download["uncompressed_sha256"] = sha256(fits_uncompressed)
        
        fits_report = inspect_fits(fits_uncompressed)
        comparison = compare_ascii_to_fits(
            ascii_data,
            fits_report,
        )

        fits_columns = fits_report.pop("extracted_columns")

        derived_check = verify_derived_columns(fits_columns)

        result.update({
            "status": "success",
            "ascii_download": ascii_download,
            "fits_download": fits_download,
            "ascii_row_count": int(len(ascii_data["unix_time"])),
            "ascii_skipped_lines": int(ascii_data["_skipped"][0]),
            "ascii_comments": ascii_data["_comments"].tolist(),
            "ascii_flag_distribution": flag_distribution(
                ascii_data["flag"]
            ),
            "ascii_time_range_unix": {
                "start": float(np.min(ascii_data["unix_time"])),
                "end": float(np.max(ascii_data["unix_time"])),
            },
            "fits": fits_report,
            "ascii_fits_comparison": comparison,
            "derived_column_verification": derived_check,
        })

    except urllib.error.HTTPError as exc:
        result["error"] = {
            "type": "HTTPError",
            "code": exc.code,
            "reason": str(exc.reason),
        }

    except urllib.error.URLError as exc:
        result["error"] = {
            "type": "URLError",
            "reason": str(exc.reason),
        }

    except Exception as exc:
        result["error"] = {
            "type": type(exc).__name__,
            "message": str(exc),
        }

    return result


def main() -> int:
    report = {
        "report_type": "CALET CHD ASCII versus FITS inspection",
        "report_version": "1.0",
        "generated_at_utc": utc_now(),
        "source": {
            "organisation": "JAXA ISAS DARTS",
            "dataset": "CALET CAL/CHD Level 1.1 v1.1",
            "base_url": BASE_URL,
            "archive_guide": (
                "https://heasarc.gsfc.nasa.gov/docs/calet/archive/"
                "calet_archive_20250720.pdf"
            ),
        },
        "inspection_dates": DATES,
        "methodology": [
            "Download matching daily ASCII and compressed FITS files.",
            "Compare original measurement columns row by row.",
            "Compare flag values exactly.",
            "Inspect primary and extension FITS headers.",
            "Check FITS CHECKSUM and DATASUM verification results.",
            "Independently calculate rate and error columns.",
            "Do not assign scientific meaning to flag values.",
            "Do not remove records based on their flag.",
        ],
        "comparison_tolerances": {
            "relative_tolerance": FLOAT_RTOL,
            "absolute_tolerance": FLOAT_ATOL,
            "flag_comparison": "exact",
        },
        "results": [],
    }

    for date in DATES:
        print(f"Inspecting CALET CHD {date}...", flush=True)
        item = inspect_date(date)
        report["results"].append(item)

        if item["status"] == "success":
            comparison = item["ascii_fits_comparison"]

            print(
                f"  ASCII rows: {item['ascii_row_count']}; "
                f"FITS rows: {item['fits']['row_count']}; "
                f"source columns match: "
                f"{comparison['all_source_columns_match']}; "
                f"flag distributions match: "
                f"{comparison['flag_distributions_match']}",
                flush=True,
            )
        else:
            print(
                f"  FAILED: {item.get('error')}",
                flush=True,
            )

    successful = [
        item for item in report["results"]
        if item["status"] == "success"
    ]

    report["summary"] = {
        "requested_dates": len(DATES),
        "successful_dates": len(successful),
        "failed_dates": len(DATES) - len(successful),
        "all_ascii_fits_source_columns_match": (
            all(
                item["ascii_fits_comparison"][
                    "all_source_columns_match"
                ]
                for item in successful
            )
            if successful else False
        ),
        "all_flag_distributions_match": (
            all(
                item["ascii_fits_comparison"][
                    "flag_distributions_match"
                ]
                for item in successful
            )
            if successful else False
        ),
    }

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    with OUTPUT.open("w", encoding="utf-8") as handle:
        json.dump(
            json_safe(report),
            handle,
            indent=2,
            allow_nan=False,
        )

    print()
    print(f"Report written to {OUTPUT}")
    print(json.dumps(report["summary"], indent=2))

    return 0 if successful else 1


if __name__ == "__main__":
    sys.exit(main())
