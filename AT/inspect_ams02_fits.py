
#!/usr/bin/env python3

import argparse
import json
from pathlib import Path

import numpy as np
from astropy.io import fits


def safe_value(value):
    if isinstance(value, np.ndarray):
        return {
            "shape": list(value.shape),
            "dtype": str(value.dtype),
            "sample": value[:5].tolist()
            if value.ndim else value.item(),
        }

    if isinstance(value, np.generic):
        return value.item()

    return value


def inspect_fits(path):
    result = {
        "file": path.name,
        "sizeBytes": path.stat().st_size,
        "hdus": [],
    }

    with fits.open(path, memmap=False) as hdul:
        for index, hdu in enumerate(hdul):
            header = hdu.header

            item = {
                "index": index,
                "type": type(hdu).__name__,
                "name": header.get("EXTNAME", "PRIMARY"),
                "header": {},
                "columns": [],
            }

            for key in (
                "TELESCOP", "INSTRUME", "OBJECT",
                "DATE-OBS", "DATE-END", "TIMESYS",
                "TIMEUNIT", "MJDREFI", "MJDREFF",
                "EXPOSURE", "LIVETIME", "ONTIME",
                "OBS_ID", "ORIGIN", "CREATOR",
                "NAXIS", "NAXIS1", "NAXIS2",
                "TFIELDS", "EXTNAME",
            ):
                if key in header:
                    item["header"][key] = safe_value(
                        header[key]
                    )

            if hdu.data is not None:
                item["dataShape"] = list(hdu.data.shape)

            if getattr(hdu, "columns", None) is not None:
                names = hdu.columns.names or []

                for column in hdu.columns:
                    name = column.name
                    values = hdu.data[name]

                    entry = {
                        "name": name,
                        "format": column.format,
                        "unit": column.unit,
                        "dimension": column.dim,
                        "null": column.null,
                    }

                    if values is not None:
                        entry["dtype"] = str(values.dtype)
                        entry["shape"] = list(values.shape)

                        if len(values):
                            entry["sample"] = safe_value(
                                values[:5]
                            )

                        if np.issubdtype(
                            values.dtype, np.number
                        ):
                            finite = np.asarray(
                                values, dtype=np.float64
                            )
                            finite = finite[
                                np.isfinite(finite)
                            ]

                            if finite.size:
                                entry["statistics"] = {
                                    "min": float(finite.min()),
                                    "max": float(finite.max()),
                                    "mean": float(finite.mean()),
                                    "finiteCount": int(
                                        finite.size
                                    ),
                                }

                    item["columns"].append(entry)

            result["hdus"].append(item)

    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("fits_files", nargs="+")
    parser.add_argument(
        "--output",
        default="ams02-fits-inspection.json",
    )
    args = parser.parse_args()

    reports = []

    for filename in args.fits_files:
        path = Path(filename)

        if not path.is_file():
            raise FileNotFoundError(path)

        print(f"Inspecting {path}")
        reports.append(inspect_fits(path))

    output = Path(args.output)
    output.write_text(
        json.dumps(reports, indent=2, default=str),
        encoding="utf-8",
    )

    print(f"\nReport saved: {output}")


if __name__ == "__main__":
    main()
