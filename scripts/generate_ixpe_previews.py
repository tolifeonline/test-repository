
#!/usr/bin/env python3

import argparse
import json
from pathlib import Path

import numpy as np
from astropy.io import fits
from PIL import Image


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load_events(path, expected_count):
    with fits.open(path, memmap=True) as hdul:
        data = hdul["EVENTS"].data

        x = np.asarray(data["X"], dtype=np.float64)
        y = np.asarray(data["Y"], dtype=np.float64)

        require(
            len(x) == expected_count,
            f"{path.name}: event count changed after validation",
        )
        require(
            np.all(np.isfinite(x)) and np.all(np.isfinite(y)),
            f"{path.name}: invalid coordinates found during generation",
        )

        return x, y


def make_histogram(x, y, x_limits, y_limits):
    x_min, x_max = x_limits
    y_min, y_max = y_limits

    width = int(round(x_max - x_min + 1))
    height = int(round(y_max - y_min + 1))

    require(width > 0 and height > 0, "Invalid preview dimensions")

    x_edges = np.arange(x_min - 0.5, x_max + 1.5, 1.0)
    y_edges = np.arange(y_min - 0.5, y_max + 1.5, 1.0)

    image, _, _ = np.histogram2d(
        y,
        x,
        bins=(y_edges, x_edges),
    )

    counts = image.astype(np.uint64)

    require(
        int(counts.sum()) == len(x),
        "Event-count conservation failed while creating preview",
    )

    # Y increases northward for the validated IXPE grid.
    # Flip vertically so north is at the top of the displayed image.
    return np.flipud(counts)


def colourise(counts, upper_limit):
    values = np.log1p(counts.astype(np.float64))
    scale = np.log1p(float(upper_limit))

    if scale <= 0:
        scale = 1.0

    t = np.clip(values / scale, 0.0, 1.0)

    # Three-stop dark-purple-warm display palette.
    stops = np.array(
        [
            [5, 8, 20],
            [112, 64, 128],
            [255, 224, 160],
        ],
        dtype=np.float64,
    )

    midpoint = 0.55
    lower = np.clip(t / midpoint, 0.0, 1.0)
    upper = np.clip((t - midpoint) / (1.0 - midpoint), 0.0, 1.0)

    rgb = np.empty((*t.shape, 3), dtype=np.uint8)

    for channel in range(3):
        first = stops[0, channel] + lower * (
            stops[1, channel] - stops[0, channel]
        )
        second = stops[1, channel] + upper * (
            stops[2, channel] - stops[1, channel]
        )

        rgb[..., channel] = np.where(
            t <= midpoint,
            first,
            second,
        ).clip(0, 255).astype(np.uint8)

    return rgb


def save_preview(counts, path):
    nonzero = counts[counts > 0]

    require(nonzero.size > 0, f"No events available for {path.name}")

    upper_limit = float(np.percentile(nonzero, 99.7))
    upper_limit = max(upper_limit, 1.0)

    rgb = colourise(counts, upper_limit)
    Image.fromarray(rgb, mode="RGB").save(path, format="PNG")

    with Image.open(path) as image:
        image.verify()

    return {
        "file": path.name,
        "width": int(counts.shape[1]),
        "height": int(counts.shape[0]),
        "format": "PNG",
        "mode": "RGB",
        "event_count": int(counts.sum()),
        "nonzero_pixels": int(np.count_nonzero(counts)),
        "maximum_pixel_count": int(counts.max()),
        "display_stretch": "log1p",
        "display_upper_percentile": 99.7,
        "display_upper_limit": upper_limit,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-dir", required=True)
    parser.add_argument("--inspection", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--report", required=True)
    args = parser.parse_args()

    input_dir = Path(args.input_dir)
    output_dir = Path(args.output_dir)
    report_path = Path(args.report)

    output_dir.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)

    inspection = json.loads(
        Path(args.inspection).read_text(encoding="utf-8")
    )

    require(inspection.get("ok") is True, "FITS inspection did not pass")

    detector_results = inspection["detectors"]
    require(len(detector_results) == 3, "Expected three detector records")

    reference = detector_results[0]
    x_limits = reference["x_limits"]
    y_limits = reference["y_limits"]

    detector_images = []
    preview_results = []

    for detector in detector_results:
        require(
            detector["x_limits"] == x_limits
            and detector["y_limits"] == y_limits,
            "Detector grids differ; cannot combine without reprojection",
        )

        path = input_dir / detector["file"]
        x, y = load_events(path, detector["event_count"])

        counts = make_histogram(x, y, x_limits, y_limits)

        preview_path = output_dir / (
            f"ixpe-{inspection['obs_id']}-{detector['detector'].lower()}.png"
        )

        preview_results.append(save_preview(counts, preview_path))
        detector_images.append(counts)

    combined = np.zeros_like(detector_images[0], dtype=np.uint64)

    for counts in detector_images:
        combined += counts

    expected_total = int(inspection["combined_event_count"])
    actual_total = int(combined.sum())

    require(
        actual_total == expected_total,
        (
            f"Combined event-count mismatch: "
            f"expected {expected_total}, got {actual_total}"
        ),
    )

    combined_path = output_dir / (
        f"ixpe-{inspection['obs_id']}-combined.png"
    )

    combined_result = save_preview(combined, combined_path)
    preview_results.append(combined_result)

    report = {
        "ok": True,
        "obs_id": inspection["obs_id"],
        "combined_event_count": actual_total,
        "preview_count": len(preview_results),
        "previews": preview_results,
        "processing": {
            "image_grid": "FITS X/Y TLMIN/TLMAX",
            "pixel_binning": "1 coordinate unit per pixel",
            "event_selection": "All EVENTS rows",
            "pi_filtering": False,
            "event_weighting": False,
            "exposure_correction": False,
            "background_subtraction": False,
            "combined_method": "Per-pixel raw event-count addition",
            "display_stretch": "Logarithmic log1p",
            "display_percentile": 99.7,
            "orientation": "Vertical flip; north at top for validated grid",
            "scientific_interpretation": (
                "Raw event-count visualisation; not flux-calibrated "
                "or exposure-corrected science imaging"
            ),
        },
    }

    report_path.write_text(
        json.dumps(report, indent=2),
        encoding="utf-8",
    )

    print(json.dumps(report, indent=2))
    print(f"\nGenerated {len(preview_results)} previews.")
    print(f"Combined event count: {actual_total:,}")


if __name__ == "__main__":
    main()
  
