#!/usr/bin/env python3
"""Render an offline preview from a validated processed Top 50 forecast.

No weather requests or publication. Telegram delivery is a separate increment.
"""
import argparse
import ctypes
import errno
import gzip
import html
import importlib.util
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import unicodedata

ARCHIVE_SCRIPT = Path(__file__).with_name("archive-hotspot-snapshot.py")
spec = importlib.util.spec_from_file_location("archive_hotspot_snapshot", ARCHIVE_SCRIPT)
assert spec is not None and spec.loader is not None
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)


def render(document):
    """Return (SVG, caption) only for a complete source-attributed Top 50."""
    archive.validate(document)
    window = (document["validFrom"][:16].replace("T", " ") + "–" +
              document["validTo"][:16].replace("T", " ") + " UTC")
    # Processed provenance is validated but has no field-length limits. Keep
    # the PNG readable and the Telegram caption under its UTF-16 photo limit.
    def short_label(value, limit):
        clean = re.sub(r"[\x00-\x1f\x7f\ud800-\udfff\ufffe\uffff]", " ", value)
        return clean if len(clean) <= limit else clean[:limit - 1] + "…"

    provider = short_label(document["provider"]["name"], 48)
    model = short_label(document["discovery"]["source"], 32)
    method = (short_label(document["method"]["name"], 32) + " v" +
              short_label(document["method"]["version"], 20))
    attribution = f"{model} via {provider} · {method} wet-bulb method"
    rows = document["hotspots"][:10]

    def text(x, y, value, size=28, fill="#e9f5ff", weight="normal"):
        # HTML escaping does not remove XML 1.0 forbidden control characters.
        # A valid processed location may contain one and break PNG conversion.
        safe = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", " ", str(value))
        return (f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" '
                f'font-family="DejaVu Sans, sans-serif" font-weight="{weight}">'
                f'{html.escape(safe, quote=True)}</text>')

    lines = ['<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1050" viewBox="0 0 1200 1050" role="img" aria-label="WetBulbWatch top 10 global wet bulb forecast">',
             '<rect width="1200" height="1050" fill="#0b1930"/>',
             '<rect x="40" y="36" width="1120" height="978" rx="30" fill="#142744"/>',
             text(82, 102, "WetBulbWatch", 48, "#ffffff", "bold"),
             text(82, 151, "TOP 10 GLOBAL WET BULB FORECAST", 30, "#7cdbf4", "bold"),
             text(82, 198, window, 24)]
    def display_width(value):
        return sum(2 if unicodedata.east_asian_width(char) in ("W", "F") else 1
                   for char in value)

    def fit_label(value, budget):
        if display_width(value) <= budget:
            return value
        used = 0
        prefix = []
        for char in value:
            width = display_width(char)
            if used + width > budget - 1:
                break
            prefix.append(char)
            used += width
        return "".join(prefix) + "…"

    # Keep graphic attribution on separate, width-bounded lines. The caption
    # retains fuller (still bounded) provenance and model initialization.
    graphic_source = f"Source: {fit_label(model, 24)} via {fit_label(provider, 24)}"
    graphic_method = (f"Method: {fit_label(short_label(document['method']['name'], 32), 26)} v"
                      f"{fit_label(short_label(document['method']['version'], 20), 12)} wet-bulb")
    for row in rows:
        y = 248 + (row["rank"] - 1) * 66
        # Bound actual wide-glyph occupancy, not just codepoint count, and
        # reserve room for the country before shortening the city name.
        country = fit_label(row["country"], 20)
        suffix = ", " + country
        name = fit_label(row["name"], 45 - display_width(suffix))
        label = name + suffix
        lines.extend([f'<rect x="72" y="{y-36}" width="1056" height="54" rx="12" fill="#1b3555"/>',
                      text(96, y, f'{row["rank"]:02d}', 28, "#7cdbf4", "bold"),
                      text(160, y, label, 25),
                      text(920, y, f'{row["maximumWetBulbC"]:.1f}°C', 29, "#ffffff", "bold")])
    lines.extend([text(82, 920, graphic_source, 21),
                  text(82, 950, graphic_method, 21),
                  text(82, 985, "Forecast, not observations · Values may change", 21, "#b6cadc"),
                  "</svg>"])
    # Cron delivery parses MEDIA: directives from stdout. Never allow a
    # location name from the processed feed to forge an attachment directive.
    safe_place = short_label(rows[0]["name"], 80) + ", " + short_label(rows[0]["country"], 60)
    caption = ("WetBulbWatch · Top 10 global wet bulb forecast (forecast, not observations)\n"
               f"Window: {window}\n"
               f"Highest: {safe_place} — {rows[0]['maximumWetBulbC']:.1f}°C\n"
               f"Source: {attribution}; model initialized {document['discovery']['initialization']}. "
               "Forecasts may change; follow local heat guidance.")
    # Provenance is also source data, not trusted text. Strip forged media
    # directives across the whole caption before cron appends its one PNG.
    caption = re.sub(r"(?i)media\s*:", "MEDIA∶", caption)
    return "\n".join(lines) + "\n", caption


def png_from_svg(svg):
    """Convert only our generated SVG locally; bound runtime and output size."""
    result = subprocess.run(["rsvg-convert", "--format=png"], input=svg.encode("utf-8"),
                            capture_output=True, timeout=20, check=True)
    png = result.stdout
    if (len(png) < 24 or len(png) > 10 * 1024 * 1024 or
            png[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" or
            struct.unpack(">II", png[16:24]) != (1200, 1050)):
        raise ValueError("converter did not produce the expected PNG")
    return png


def rename_exclusive(staged, destination):
    """Atomically publish the completed directory without replacing a competing writer."""
    libc = ctypes.CDLL(None, use_errno=True)
    renameat2 = getattr(libc, "renameat2", None)
    if renameat2 is None:
        raise OSError(errno.ENOSYS, "exclusive directory rename unavailable")
    renameat2.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int,
                          ctypes.c_char_p, ctypes.c_uint)
    renameat2.restype = ctypes.c_int
    # Linux renameat2 RENAME_NOREPLACE; unlike os.rename this refuses even an
    # empty destination directory created after the existence check.
    if renameat2(-100, os.fsencode(staged), -100, os.fsencode(destination), 1) != 0:
        code = ctypes.get_errno()
        if code == errno.EEXIST:
            raise FileExistsError(code, os.strerror(code), destination)
        raise OSError(code, os.strerror(code), destination)


def write_preview(document, destination):
    """Publish PNG and caption as one new directory; never replace an existing preview."""
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(destination)
    svg, caption = render(document)
    png = png_from_svg(svg)
    # The staging directory shares the destination filesystem. Readers see
    # either no directory or both finished files, never a half-written pair.
    with tempfile.TemporaryDirectory(prefix=".preview-", dir=destination.parent) as staging:
        staged = Path(staging)
        (staged / "forecast.png").write_bytes(png)
        (staged / "caption.txt").write_text(caption + "\n", encoding="utf-8")
        if destination.exists() or destination.is_symlink():
            raise FileExistsError(destination)
        rename_exclusive(staged, destination)
    return destination / "forecast.png", destination / "caption.txt"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="existing processed JSON or archived .json.gz")
    parser.add_argument("--output-dir", type=Path,
                        help="new directory for atomic forecast.png and caption.txt; parent must exist")
    args = parser.parse_args()
    if args.snapshot.stat().st_size > archive.MAX_INPUT_BYTES:
        parser.error("snapshot exceeds input size limit")
    if args.snapshot.suffix == ".gz":
        with gzip.open(args.snapshot, "rb") as stream:
            raw = stream.read(archive.MAX_INPUT_BYTES + 1)
    else:
        raw = args.snapshot.read_bytes()
    if len(raw) > archive.MAX_INPUT_BYTES:
        parser.error("uncompressed snapshot exceeds input size limit")
    document = json.loads(raw)
    if args.output_dir:
        png, caption = write_preview(document, args.output_dir)
        print(png)
        print(caption)
    else:
        svg, caption = render(document)
        print(svg)
        print(caption)


if __name__ == "__main__":
    main()
