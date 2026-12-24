"""Offline ingestion tests; no weather requests or production writes."""
import gzip
import io
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "archive-hotspot-snapshot.py"
spec = importlib.util.spec_from_file_location("archive_hotspot_snapshot", SCRIPT)
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)
PUBLISHED_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "archive-published-hotspot.py"
published_spec = importlib.util.spec_from_file_location("archive_published_hotspot", PUBLISHED_SCRIPT)
assert published_spec is not None and published_spec.loader is not None
published = importlib.util.module_from_spec(published_spec)
published_spec.loader.exec_module(published)


def snapshot():
    return {
        "schemaVersion": 1,
        "generatedAt": "2026-12-23T09:00:00Z",
        "validFrom": "2026-12-23T10:00:00Z",
        "validTo": "2026-12-24T10:00:00Z",
        "forecastHours": 24,
        "method": {"name": "Romps", "version": "1", "phase": "liquid"},
        "provider": {"name": "Open-Meteo", "model": "ecmwf_ifs025", "interval": "hourly"},
        "discovery": {"source": "ECMWF IFS", "initialization": "2026-12-23T00:00:00Z", "steps": [0, 3]},
        "counts": {"published": 50},
        "hotspots": [{"rank": index + 1, "path": f"/wetbulb-temperature/city-{index}/", "name": f"City {index}",
                      "country": "Test", "latitude": index / 2, "longitude": -index / 2,
                      "maximumWetBulbC": 40 - index / 10, "peakTime": "2026-12-23T12:00:00Z",
                      "airTemperatureC": 42, "dewPointC": 30, "surfacePressureHpa": 1000}
                     for index in range(50)],
    }


class ArchiveTests(unittest.TestCase):
    def test_public_acquisition_only_uses_bounded_first_party_snapshot(self):
        class Response(io.BytesIO):
            status = 200
            headers = {"content-type": "application/json; charset=UTF-8"}
            def geturl(self):
                return published.SNAPSHOT_URL

        content = json.dumps(snapshot()).encode()
        def opener(request, timeout):
            self.assertEqual(request.full_url, "https://www.wetbulb35.com/api/inhabited-hotspots")
            self.assertEqual(request.get_method(), "GET")
            self.assertGreater(timeout, 0)
            return Response(content)

        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder) / "archive"
            target = published.acquire_and_ingest(directory, opener=opener)
            self.assertEqual(json.loads(gzip.decompress(target.read_bytes())), snapshot())
            self.assertEqual(published.acquire_and_ingest(directory, opener=opener), target)
            self.assertEqual(len(list(directory.rglob("*.json.gz"))), 1)

    def test_public_acquisition_requires_explicit_existing_scratch(self):
        with tempfile.TemporaryDirectory() as folder:
            missing = Path(folder) / "missing-scratch"
            with patch.dict("os.environ", {"TMPDIR": str(missing)}), self.assertRaises(ValueError):
                published.acquire_and_ingest(Path(folder) / "archive", opener=lambda request, timeout: self.fail("network must not run"))
            self.assertFalse((Path(folder) / "archive").exists())

    def test_public_acquisition_fails_closed_on_redirect_error_or_oversize(self):
        class Response(io.BytesIO):
            headers = {"content-type": "application/json"}
            status = 200
            url = published.SNAPSHOT_URL
            def geturl(self):
                return self.url

        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder) / "archive"
            for url, status, body in (("https://other.example/api", 200, b"{}"),
                                      (published.SNAPSHOT_URL, 503, b"{}"),
                                      (published.SNAPSHOT_URL, 200, b"x" * (archive.MAX_INPUT_BYTES + 1))):
                response = Response(body)
                response.url, response.status = url, status
                with self.subTest(url=url, status=status, size=len(body)):
                    with self.assertRaises(ValueError):
                        published.acquire_and_ingest(directory, opener=lambda request, timeout: response)
                    self.assertFalse(directory.exists())

    def test_validation_rejects_missing_provenance_short_or_duplicate_rankings(self):
        for edit in (lambda d: d["hotspots"].pop(),
                     lambda d: d["discovery"].pop("initialization"),
                     lambda d: d["hotspots"][1].update(rank=1),
                     lambda d: d["hotspots"][1].update(path=d["hotspots"][0]["path"]),
                     lambda d: d["hotspots"][1].update(maximumWetBulbC=float("nan")),
                     lambda d: d["hotspots"][1].update(maximumWetBulbC=100),
                     lambda d: d["discovery"].update(steps=[3, 0]),
                     lambda d: d["hotspots"][0].update(peakTime="2026-12-25T00:00:00Z")):
            document = snapshot()
            edit(document)
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                archive.validate(document)

    def test_compressed_round_trip_and_idempotence(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "input.json"
            dest = Path(folder) / "archive"
            document = snapshot()
            source.write_text(json.dumps(document), encoding="utf-8")
            first = archive.ingest(source, dest)
            self.assertEqual(json.loads(gzip.decompress(first.read_bytes())), document)
            self.assertEqual(archive.ingest(source, dest), first)
            self.assertEqual(len(list(dest.rglob("*.json.gz"))), 1)
            changed = snapshot()
            changed["hotspots"][0]["maximumWetBulbC"] = 99
            source.write_text(json.dumps(changed), encoding="utf-8")
            with self.assertRaises(ValueError):
                archive.ingest(source, dest)
            self.assertEqual(json.loads(gzip.decompress(first.read_bytes())), document)

    def test_free_space_and_cap_fail_closed_before_directory_creation(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "input.json"
            dest = Path(folder) / "archive"
            source.write_text(json.dumps(snapshot()), encoding="utf-8")
            with patch.object(archive, "disk_free_bytes", return_value=0), self.assertRaises(ValueError):
                archive.ingest(source, dest)
            self.assertFalse(dest.exists())
            with patch.object(archive, "MAX_ARCHIVE_BYTES", 1), self.assertRaises(ValueError):
                archive.ingest(source, dest)
            self.assertFalse(dest.exists())


if __name__ == "__main__":
    unittest.main()
