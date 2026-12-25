#!/usr/bin/env python3
"""Prepare a current archived forecast for a future no-agent Telegram delivery.

Print caption and one MEDIA: PNG path for Hermes' native cron delivery. This
script does not send messages, schedule jobs, fetch weather, or modify archives.
"""
import argparse
import datetime as dt
import gzip
import importlib.util
import json
from pathlib import Path

PREVIEW_SCRIPT = Path(__file__).with_name("hotspot-daily-preview.py")
spec = importlib.util.spec_from_file_location("hotspot_daily_preview", PREVIEW_SCRIPT)
assert spec is not None and spec.loader is not None
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


def read_snapshot(path):
    if path.is_symlink() or path.stat().st_size > preview.archive.MAX_INPUT_BYTES:
        raise ValueError("invalid archive path or compressed size")
    with gzip.open(path, "rb") as stream:
        raw = stream.read(preview.archive.MAX_INPUT_BYTES + 1)
    if len(raw) > preview.archive.MAX_INPUT_BYTES:
        raise ValueError("archive exceeds uncompressed size limit")
    document = json.loads(raw)
    preview.archive.validate(document)
    return document


def select_snapshot(directory, now):
    """Pick the latest model initialization whose 24-hour window contains now."""
    if now.tzinfo is None or now.utcoffset() != dt.timedelta(0):
        raise ValueError("current time must be UTC")
    directory = Path(directory)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("archive directory is unavailable")
    candidates = []
    for path in directory.rglob("*.json.gz"):
        try:
            document = read_snapshot(path)
            start = preview.archive.utc(document["validFrom"])
            end = preview.archive.utc(document["validTo"])
            if start <= now < end:
                candidates.append((preview.archive.utc(document["discovery"]["initialization"]), start, path))
        except (ValueError, OSError, EOFError, json.JSONDecodeError, gzip.BadGzipFile):
            continue
    if not candidates:
        raise ValueError("no current validated archived forecast; refusing stale preview")
    return max(candidates)[2]


def prepare(archive_dir, output_root, now):
    snapshot = select_snapshot(archive_dir, now)
    document = read_snapshot(snapshot)
    window = preview.archive.utc(document["validFrom"])
    initialization = preview.archive.utc(document["discovery"]["initialization"])
    output_root = Path(output_root)
    if output_root.is_symlink():
        raise ValueError("output root must not be a symlink")
    output_root.mkdir(parents=True, exist_ok=True)
    target = output_root / (window.strftime("%Y%m%dT%H%M%SZ") + "-" + initialization.strftime("%Y%m%dT%H%M%SZ"))
    if target.exists() or target.is_symlink():
        png, caption = target / "forecast.png", target / "caption.txt"
        if (target.is_symlink() or not target.is_dir() or png.is_symlink() or
                caption.is_symlink() or not png.is_file() or not caption.is_file() or
                png.stat().st_size > 10 * 1024 * 1024 or caption.stat().st_size > 16 * 1024):
            raise ValueError("existing preview differs from current forecast")
        svg, expected_caption = preview.render(document)
        if (png.read_bytes() != preview.png_from_svg(svg) or
                caption.read_bytes() != (expected_caption + "\n").encode("utf-8")):
            raise ValueError("existing preview differs from current forecast")
    else:
        png, caption = preview.write_preview(document, target)
    # Preparation retry may replay this output; actual transport must enforce
    # once-per-day delivery separately, after confirming send success.
    # Native Hermes cron delivery strips this directive and sends the PNG.
    return caption.read_text(encoding="utf-8").strip() + "\nMEDIA:" + str(png.resolve())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive_dir", type=Path, help="private processed forecast archive")
    parser.add_argument("output_root", type=Path, help="private directory for generated preview pairs")
    args = parser.parse_args()
    print(prepare(args.archive_dir, args.output_root, dt.datetime.now(dt.timezone.utc)))


if __name__ == "__main__":
    main()
