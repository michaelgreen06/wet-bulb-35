#!/usr/bin/env python3
"""Archive an existing processed inhabited Top 50 snapshot locally; never fetch weather.

A later, independently approved scheduler can supply an already-published snapshot.
This CLI itself performs no network access and never rewrites a historical record.
"""
import argparse
import datetime as dt
import gzip
import json
import math
import os
import shutil
import tempfile
from pathlib import Path

MAX_ARCHIVE_BYTES = 2 * 1024**3
MIN_FREE_BYTES = 10 * 1024**3
MAX_INPUT_BYTES = 1024**2


def utc(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise ValueError("timestamps must be UTC ISO-8601")
    try:
        parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise ValueError("invalid UTC timestamp") from error
    if parsed.utcoffset() != dt.timedelta(0):
        raise ValueError("timestamps must be UTC")
    return parsed


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def validate(document):
    """Check essential archival invariants, including ranking and source metadata."""
    if not isinstance(document, dict) or document.get("schemaVersion") != 1 or document.get("forecastHours") != 24:
        raise ValueError("expected the processed 24-hour inhabited hotspot snapshot v1")
    start, end = utc(document.get("validFrom")), utc(document.get("validTo"))
    generated = utc(document.get("generatedAt"))
    if end - start != dt.timedelta(hours=24) or generated >= end:
        raise ValueError("invalid forecast window or generation time")
    discovery, method, provider, counts = (document.get(key) for key in ("discovery", "method", "provider", "counts"))
    if not all(isinstance(part, dict) for part in (discovery, method, provider, counts)):
        raise ValueError("missing provenance or count metadata")
    if not all(nonempty(part.get(key)) for part, key in
               ((discovery, "source"), (method, "name"), (method, "version"),
                (provider, "name"), (provider, "model"))):
        raise ValueError("missing source/model/method version")
    steps = discovery.get("steps")
    if (not isinstance(steps, list) or not steps
        or any(type(step) is not int or step < 0 for step in steps)
        or steps != sorted(set(steps))):
        raise ValueError("invalid model steps")
    if utc(discovery.get("initialization")) > start:
        raise ValueError("model initialization follows forecast window")
    rows = document.get("hotspots")
    if not isinstance(rows, list) or len(rows) != 50 or counts.get("published") != 50:
        raise ValueError("archive requires a complete processed Top 50")
    paths = set()
    cells = set()
    previous_wet_bulb = float("inf")
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict) or type(row.get("rank")) is not int or row["rank"] != index:
            raise ValueError("nonconsecutive hotspot ranking")
        path = row.get("path")
        if not nonempty(path) or path in paths or not nonempty(row.get("name")) or not nonempty(row.get("country")):
            raise ValueError("invalid or repeated location")
        paths.add(path)
        model_cell = row.get("modelCell")
        if model_cell is not None:
            if not isinstance(model_cell, dict) or not nonempty(model_cell.get("cellId")) or model_cell["cellId"] in cells:
                raise ValueError("invalid or repeated model cell")
            cells.add(model_cell["cellId"])
        for field, minimum, maximum in (("latitude", -90, 90), ("longitude", -180, 180),
                                        ("maximumWetBulbC", -100, 100), ("airTemperatureC", -100, 100),
                                        ("dewPointC", -100, 100), ("surfacePressureHpa", 0, 2000)):
            value = row.get(field)
            if not finite(value) or not minimum <= value <= maximum or (field == "surfacePressureHpa" and value == 0):
                raise ValueError(f"invalid {field} in ranking")
        if not start <= utc(row.get("peakTime")) < end:
            raise ValueError("peak outside forecast window")
        if row["maximumWetBulbC"] > previous_wet_bulb:
            raise ValueError("hotspots must be ranked by descending wet bulb")
        previous_wet_bulb = row["maximumWetBulbC"]
    return start, utc(discovery["initialization"])


def disk_free_bytes(path):
    return shutil.disk_usage(path).free


def ingest(source: Path, directory: Path):
    source = Path(source)
    directory = Path(directory)
    if source.stat().st_size > MAX_INPUT_BYTES:
        raise ValueError("source exceeds the processed snapshot size limit")
    document = json.loads(source.read_text(encoding="utf-8"))
    window, initialization = validate(document)
    payload = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    compressed = gzip.compress(payload, compresslevel=9, mtime=0)
    # One canonical record per initialization and forecast window. A differing
    # rerun must not silently overwrite the first archived forecast.
    target = directory / window.strftime("%Y/%m/%d") / (initialization.strftime("%Y%m%dT%H%M%SZ") + "-" + window.strftime("%Y%m%dT%H%M%SZ") + ".json.gz")
    if directory.is_symlink() or target.is_symlink():
        raise ValueError("archive path must not be a symlink")
    if target.exists():
        if gzip.decompress(target.read_bytes()) == payload:
            return target
        raise ValueError("conflicting snapshot for the same model run and forecast window")
    if directory.exists() and not directory.is_dir():
        raise ValueError("archive path is not a directory")
    ancestor = directory
    while not ancestor.exists():
        ancestor = ancestor.parent
    existing_size = sum(p.stat().st_size for p in directory.rglob("*.json.gz")) if directory.exists() else 0
    if existing_size + len(compressed) > MAX_ARCHIVE_BYTES:
        raise ValueError("archive exceeds 2 GiB cap")
    if disk_free_bytes(ancestor) - len(compressed) < MIN_FREE_BYTES:
        raise ValueError("archive would breach 10 GiB free-space floor")
    target.parent.mkdir(parents=True, exist_ok=True)
    # Stage in the same directory for a durable, atomic, exclusive final link.
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".archive-", delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(compressed)
            handle.flush()
            os.fsync(handle.fileno())
        # Recheck after staging, so another writer or unrelated disk use cannot
        # cause this process to publish an archive below the free-space floor.
        if disk_free_bytes(target.parent) < MIN_FREE_BYTES:
            raise ValueError("free-space floor breached during staging")
        os.link(temporary, target, follow_symlinks=False)
        fd = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except FileExistsError as error:
        raise ValueError("concurrent archive writer; retry after inspection") from error
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="existing processed inhabited snapshot JSON")
    parser.add_argument("archive_directory", type=Path, help="private local archive directory")
    args = parser.parse_args()
    target = ingest(args.source, args.archive_directory)
    print(f"Archived: {target}; compressed bytes: {target.stat().st_size}; annual daily estimate: {target.stat().st_size * 365 / 1024**2:.2f} MiB")


if __name__ == "__main__":
    main()
