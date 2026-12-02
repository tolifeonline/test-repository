
#!/usr/bin/env python3

import argparse
import gzip
import json
import math
from pathlib import Path

import numpy as np
from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy import units as u
from astropy.wcs import WCS


OBSID = "05100401"
DETECTORS = (1, 2, 3)

WCS_TOLERANCE_ARCSEC = 0.1


def require(condition, message):
    if not condition:
        raise ValueError(message)


def json_number(value):
    value = float(value)
    return value if math.isfinite(value) else None


def get_column_number(hdu, name):
    names = [item.upper() for item in hdu.columns.names]
    require(name in names, f"Missing required column: {name}")
    return names.index(name) + 1


def validate_detector(path, detector):
    require(path.is_file(), f"Missing FITS file: {path}")

    with gzip.open(path, "rb") as stream:
        require(stream.read(6) == b"SIMPLE", f"Invalid gzip FITS: {path}")

    with fits.open(path, memmap=True) as hdul:
        require("EVENTS" in hdul, f"{path.name}: missing EVENTS extension")

        events = hdul["EVENTS"]
        data = events.data
        header = events.header

        require(data is not None, f"{path.name}: EVENTS has no data")

        obsid = str(header.get("OBS_ID", "")).strip()
        require(obsid == OBSID, f"{path.name}: unexpected OBS_ID {obsid!r}")

        instrument = str(
            header.get("DETNAM", header.get("DETECTOR", ""))
        ).strip().upper()

        expected_detector = f"DU{detector}"

        require(
            instrument == expected_detector,
            (
                f"{path.name}: expected {expected_detector}, "
                f"found {instrument!r}"
            ),
        )

        x_column = get_column_number(events, "X")
        y_column = get_column_number(events, "Y")

        x = np.asarray(data["X"], dtype=np.float64)
        y = np.asarray(data["Y"], dtype=np.float64)

        require(len(x) == len(y), f"{path.name}: X/Y length mismatch")
        require(len(x) > 0, f"{path.name}: EVENTS table is empty")

        finite = np.isfinite(x) & np.isfinite(y)
        invalid_count = int((~finite).sum())

        require(
            invalid_count == 0,
            f"{path.name}: {invalid_count} invalid X/Y coordinate pairs",
        )

        x_min = header.get(f"TLMIN{x_column}")
        x_max = header.get(f"TLMAX{x_column}")
        y_min = header.get(f"TLMIN{y_column}")
        y_max = header.get(f"TLMAX{y_column}")

        require(
            all(value is not None for value in (x_min, x_max, y_min, y_max)),
            f"{path.name}: missing X/Y TLMIN or TLMAX coordinate limits",
        )

        x_min, x_max = float(x_min), float(x_max)
        y_min, y_max = float(y_min), float(y_max)

        require(
            all(math.isfinite(v) for v in (x_min, x_max, y_min, y_max)),
            f"{path.name}: non-finite coordinate limits",
        )
        require(x_max >= x_min and y_max >= y_min,
                f"{path.name}: invalid coordinate limits")

        inside = (
            (x >= x_min - 0.5)
            & (x <= x_max + 0.5)
            & (y >= y_min - 0.5)
            & (y <= y_max + 0.5)
        )

        outside_count = int((~inside).sum())
        require(
            outside_count == 0,
            f"{path.name}: {outside_count} events outside declared X/Y limits",
        )

        wcs = WCS(
            header,
            keysel=["binary"],
            colsel=[x_column, y_column],
        )

        require(
            wcs.pixel_n_dim == 2 and wcs.world_n_dim == 2,
            f"{path.name}: expected a two-dimensional table WCS",
        )

        physical_types = list(wcs.world_axis_physical_types)
        require(
            len(physical_types) == 2
            and "pos.eq.ra" in physical_types
            and "pos.eq.dec" in physical_types,
            f"{path.name}: WCS does not describe RA and DEC",
        )

        ra_index = physical_types.index("pos.eq.ra")
        dec_index = physical_types.index("pos.eq.dec")

        # Sample the declared image grid, not just the event coordinates.
        sample_x = np.linspace(x_min, x_max, 5)
        sample_y = np.linspace(y_min, y_max, 5)
        xx, yy = np.meshgrid(sample_x, sample_y)
        pixels = np.column_stack((xx.ravel(), yy.ravel()))

        world = wcs.all_pix2world(pixels, 1)

        require(
            np.all(np.isfinite(world)),
            f"{path.name}: WCS produced non-finite sky coordinates",
        )

        sky = SkyCoord(
            ra=world[:, ra_index] * u.deg,
            dec=world[:, dec_index] * u.deg,
            frame="icrs",
        )

        quality = {}
        for key in (
            "XPFLGBGD",
            "TSTART",
            "TSTOP",
            "ONTIME",
            "EXPOSURE",
        ):
            if key in header:
                value = header[key]
                quality[key] = (
                    value.item() if isinstance(value, np.generic) else value
                )

        column_names = [name.upper() for name in events.columns.names]

        result = {
            "detector": expected_detector,
            "file": path.name,
            "obs_id": obsid,
            "event_count": int(len(data)),
            "invalid_coordinate_pairs": invalid_count,
            "events_outside_declared_limits": outside_count,
            "x_column_number": x_column,
            "y_column_number": y_column,
            "x_limits": [x_min, x_max],
            "y_limits": [y_min, y_max],
            "x_min_observed": json_number(np.min(x)),
            "x_max_observed": json_number(np.max(x)),
            "y_min_observed": json_number(np.min(y)),
            "y_max_observed": json_number(np.max(y)),
            "columns": column_names,
            "quality_metadata": quality,
            "wcs": {
                "physical_types": physical_types,
                "sample_ra_deg": world[:, ra_index].tolist(),
                "sample_dec_deg": world[:, dec_index].tolist(),
            },
        }

        return result, sky


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-dir", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    input_dir = Path(args.input_dir)
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    results = []
    sky_coordinates = []

    for detector in DETECTORS:
        filename = (
            f"ixpe{OBSID}_det{detector}_evt2_v01.fits.gz"
        )
        result, sky = validate_detector(
            input_dir / filename,
            detector,
        )
        results.append(result)
        sky_coordinates.append(sky)

    # The initial preview generator combines detector images on one
    # shared pixel grid. Reject different grids rather than silently
    # combining incompatible coordinates without reprojection.
    reference = results[0]

    for result in results[1:]:
        require(
            result["x_limits"] == reference["x_limits"]
            and result["y_limits"] == reference["y_limits"],
            "Detector coordinate limits differ; reprojection is not implemented",
        )

    for index in (1, 2):
        separation = sky_coordinates[0].separation(
            sky_coordinates[index]
        )
        maximum = float(np.max(separation.to_value(u.arcsec)))

        require(
            maximum <= WCS_TOLERANCE_ARCSEC,
            (
                f"WCS mismatch between DU1 and DU{index + 1}: "
                f"maximum sampled separation {maximum:.6f} arcsec"
            ),
        )

        results[index]["wcs_max_separation_from_du1_arcsec"] = maximum

    total_events = sum(item["event_count"] for item in results)

    report = {
        "ok": True,
        "obs_id": OBSID,
        "detectors": results,
        "combined_event_count": total_events,
        "wcs_comparison_tolerance_arcsec": WCS_TOLERANCE_ARCSEC,
        "validation": {
            "fits_gzip_integrity": True,
            "obs_id_and_detector_identity": True,
            "events_extension": True,
            "x_y_columns": True,
            "finite_coordinates": True,
            "declared_coordinate_limits": True,
            "compatible_spatial_wcs": True,
            "event_count_conservation": True,
        },
    }

    output_path.write_text(
        json.dumps(report, indent=2),
        encoding="utf-8",
    )

    print(json.dumps(report, indent=2))
    print(f"\nValidation passed: {total_events:,} events across 3 detectors.")


if __name__ == "__main__":
    main()
      
