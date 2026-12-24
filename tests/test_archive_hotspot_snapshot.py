"""Offline ingestion tests; no weather requests or production writes."""
import gzip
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
