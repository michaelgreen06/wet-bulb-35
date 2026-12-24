#!/usr/bin/env python3
"""Read only the already-published first-party Top 50 snapshot; archive locally.

No weather-provider endpoints, credentials, publication writes or paid API calls.
This is not scheduled by the sprint; scheduling requires separate restore/size checks.
"""
import argparse
import importlib.util
import os
import shutil
import tempfile
import urllib.request
from pathlib import Path

SNAPSHOT_URL = "https://www.wetbulb35.com/api/inhabited-hotspots"
ARCHIVE_SCRIPT = Path(__file__).with_name("archive-hotspot-snapshot.py")
spec = importlib.util.spec_from_file_location("archive_hotspot_snapshot", ARCHIVE_SCRIPT)
assert spec is not None and spec.loader is not None
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def first_party_open(request, timeout):
    return urllib.request.build_opener(NoRedirect()).open(request, timeout=timeout)


def acquire_and_ingest(directory: Path, opener=first_party_open):
    """Fail closed on HTTP errors/redirects, malformed or oversized responses."""
    scratch_value = os.environ.get("TMPDIR")
    if not scratch_value:
        raise ValueError("an explicit TMPDIR scratch directory is required")
    scratch = Path(scratch_value)
    if not scratch.is_dir() or scratch.is_symlink():
        raise ValueError("TMPDIR scratch directory must exist and not be a symlink")
    # The public CDN currently rejects Python's default urllib User-Agent (403).
    request = urllib.request.Request(SNAPSHOT_URL, headers={"Accept": "application/json", "User-Agent": "curl/8.5.0"}, method="GET")
    with opener(request, timeout=15) as response:
        if response.status != 200 or response.geturl() != SNAPSHOT_URL:
            raise ValueError("published snapshot endpoint did not return HTTP 200 directly")
        if not response.headers.get("content-type", "").lower().startswith("application/json"):
            raise ValueError("published snapshot is not JSON")
        if int(response.headers.get("content-length", "0")) > archive.MAX_INPUT_BYTES:
            raise ValueError("published snapshot exceeds input limit")
        content = response.read(archive.MAX_INPUT_BYTES + 1)
    if len(content) > archive.MAX_INPUT_BYTES:
        raise ValueError("published snapshot exceeds input limit")
    # Input is transient and never retained as a second uncompressed archive.
    if shutil.disk_usage(scratch).free - len(content) < archive.MIN_FREE_BYTES:
        raise ValueError("download staging would breach the free-space floor")
    with tempfile.TemporaryDirectory(prefix="hotspot-archive-", dir=scratch) as folder:
        source = Path(folder) / "snapshot.json"
        source.write_bytes(content)
        return archive.ingest(source, Path(directory))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive_directory", type=Path, help="private local archive directory")
    args = parser.parse_args()
    target = acquire_and_ingest(args.archive_directory)
    print(f"Archived: {target}; compressed bytes: {target.stat().st_size}; annual daily estimate: {target.stat().st_size * 365 / 1024**2:.2f} MiB")


if __name__ == "__main__":
    main()
