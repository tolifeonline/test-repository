
#!/usr/bin/env python3

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from pyvo.dal import TAPService


TAP_URL = "https://heasarc.gsfc.nasa.gov/xamin/vo/tap"

MAX_ROWS = 500
RATE_SELECTION_COUNT = 3
SPECTRUM_SELECTION_COUNT = 6

OUTPUT_FILE = Path("AT/ams02-discovery.json")


def json_value(value):
    """Convert Astropy/NumPy values into JSON-compatible values."""
    if value is None:
        return None

    if hasattr(value, "mask") and getattr(value, "mask", False):
        return None

    if hasattr(value, "item"):
        try:
            value = value.item()
        except (ValueError, TypeError):
            pass

    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace").strip()

    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except (ValueError, TypeError):
            pass

    if isinstance(value, (str, int, float, bool)):
        return value

    return str(value)


def normalise_name(value):
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def find_catalogue_table(service, catalogue):
    """Find the catalogue table from the TAP service metadata."""
    matches = []

    for table_name in service.tables.keys():
        short_name = str(table_name).split(".")[-1]

        if short_name.lower() == catalogue.lower():
            matches.append(str(table_name))

    if not matches:
        available = [
            str(name)
            for name in service.tables.keys()
            if "ams02" in str(name).lower()
        ]

        raise RuntimeError(
            f"Could not find {catalogue}. "
            f"AMS-02 tables advertised by TAP: {available}"
        )

    return matches[0]



def fetch_catalogue(service, catalogue):
    table_name = find_catalogue_table(service, catalogue)

    if catalogue.lower() == "ams02rates":
        query = (
            f"SELECT TOP {MAX_ROWS} * "
            f"FROM {table_name} "
            f"ORDER BY end_time DESC"
        )
    else:
        query = (
            f"SELECT TOP {MAX_ROWS} * "
            f"FROM {table_name}"
        )

    print(f"\nQuerying {catalogue}: {table_name}")
    print(f"ADQL: {query}")

    result = service.search(query)
    table = result.to_table()

    records = []

    for row in table:
        record = {}

        for column in table.colnames:
            record[column] = json_value(row[column])

        records.append(record)

    print(f"Retrieved {len(records)} records from {catalogue}")

    return {
        "table": table_name,
        "columns": list(table.colnames),
        "records": records,
    }



def get_field(record, field_name):
    wanted = normalise_name(field_name)

    for key, value in record.items():
        if normalise_name(key) == wanted:
            return value

    return None


def date_sort_key(record):
    value = (
        get_field(record, "End_Time")
        or get_field(record, "Time")
    )

    if value is None:
        return ""

    return str(value)


def has_data_file(record):
    value = get_field(record, "Data_File")
    return bool(value and str(value).strip())


def select_rate_records(records):
    candidates = [
        record for record in records
        if has_data_file(record)
    ]

    candidates.sort(
        key=date_sort_key,
        reverse=True,
    )

    selected = []

    for record in candidates[:RATE_SELECTION_COUNT]:
        selected.append({
            "selection_reason": (
                "One of the most recent daily particle-rate datasets"
            ),
            "record": record,
        })

    return selected


def select_spectrum_records(records):
    candidates = [
        record for record in records
        if has_data_file(record)
    ]

    candidates.sort(
        key=date_sort_key,
        reverse=True,
    )

    selected = []
    selected_species = set()

    for record in candidates:
        species = get_field(record, "Species")

        species_key = (
            str(species).strip().lower()
            if species is not None
            else str(get_field(record, "Record_ID"))
        )

        if species_key in selected_species:
            continue

        selected_species.add(species_key)

        selected.append({
            "selection_reason": (
                "Representative published spectral dataset; "
                "prefers a different particle species"
            ),
            "record": record,
        })

        if len(selected) >= SPECTRUM_SELECTION_COUNT:
            break

    return selected


def main():
    print("AMS-02 HEASARC catalogue discovery")
    print(f"TAP endpoint: {TAP_URL}")

    service = TAPService(TAP_URL)

    rates = fetch_catalogue(service, "ams02rates")
    spectra = fetch_catalogue(service, "ams02spec")

    selected_rates = select_rate_records(rates["records"])
    selected_spectra = select_spectrum_records(spectra["records"])

    output = {
        "generated_at_utc": datetime.now(
            timezone.utc
        ).isoformat(),
        "tap_endpoint": TAP_URL,
        "selection_limits": {
            "catalogue_rows_retrieved": MAX_ROWS,
            "daily_rate_records": RATE_SELECTION_COUNT,
            "spectral_records": SPECTRUM_SELECTION_COUNT,
        },
        "catalogues": {
            "AMS02RATES": {
                "table": rates["table"],
                "columns": rates["columns"],
                "records_retrieved": len(rates["records"]),
                "records": rates["records"],
                "selected": selected_rates,
            },
            "AMS02SPEC": {
                "table": spectra["table"],
                "columns": spectra["columns"],
                "records_retrieved": len(spectra["records"]),
                "records": spectra["records"],
                "selected": selected_spectra,
            },
        },
        "download_status": (
            "Not attempted. Data_File values are catalogue references, "
            "not assumed to be direct download URLs."
        ),
    }

    OUTPUT_FILE.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    OUTPUT_FILE.write_text(
        json.dumps(output, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    print("\nSelection summary")
    print("-----------------")
    print(
        f"Daily rate records selected: "
        f"{len(selected_rates)}"
    )
    print(
        f"Spectral records selected: "
        f"{len(selected_spectra)}"
    )

    for label, selected in (
        ("AMS02RATES", selected_rates),
        ("AMS02SPEC", selected_spectra),
    ):
        print(f"\n{label}")

        for item in selected:
            record = item["record"]

            print(
                "  Record:",
                get_field(record, "Record_ID"),
                "| Time:",
                get_field(record, "Time"),
                "| End:",
                get_field(record, "End_Time"),
                "| Species:",
                get_field(record, "Species"),
                "| Data_File:",
                get_field(record, "Data_File"),
            )

    print(f"\nDiscovery report written to: {OUTPUT_FILE}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"AMS-02 discovery failed: {exc}", file=sys.stderr)
        raise
