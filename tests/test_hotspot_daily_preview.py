"""Offline tests for the deterministic daily Top 10 preview; no Telegram/network."""
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fixture = load("archive_test_fixture", ROOT / "tests/test_archive_hotspot_snapshot.py")
preview = load("hotspot_daily_preview", ROOT / "scripts/hotspot-daily-preview.py")


class PreviewTests(unittest.TestCase):
    def test_top_ten_are_forecasts_with_window_model_and_method_attribution(self):
        document = fixture.snapshot()
        svg, caption = preview.render(document)
        self.assertIn("WetBulbWatch", svg)
        self.assertIn("FORECAST", svg)
        self.assertIn("2026-12-23 10:00–2026-12-24 10:00 UTC", svg)
        self.assertIn("ECMWF IFS", svg)
        self.assertIn("Open-Meteo", svg)
        self.assertIn("Romps", svg)
        self.assertIn("City 9", svg)
        self.assertNotIn("City 10", svg)
        self.assertIn("39.9°C", svg)
        self.assertIn("forecast, not observations", caption.lower())
        self.assertIn("2026-12-23 10:00–2026-12-24 10:00 UTC", caption)
        self.assertIn("ECMWF IFS", caption)
        self.assertIn("Open-Meteo", caption)
        self.assertIn("Romps", caption)
        self.assertEqual((svg, caption), preview.render(document))

    def test_rejects_invalid_rankings_and_escapes_untrusted_location_names(self):
        document = fixture.snapshot()
        document["hotspots"][0]["rank"] = 2
        with self.assertRaises(ValueError):
            preview.render(document)
        document["hotspots"][0]["rank"] = 1
        document["hotspots"][0]["name"] = "<script>alert('x')</script>"
        document["hotspots"][0]["country"] = "A&B"
        svg, _ = preview.render(document)
        self.assertNotIn("<script>", svg)
        self.assertIn("&lt;script&gt;", svg)
        self.assertIn("A&amp;B", svg)


if __name__ == "__main__":
    unittest.main()
