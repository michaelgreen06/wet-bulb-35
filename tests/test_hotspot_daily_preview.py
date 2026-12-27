"""Offline tests for the deterministic daily Top 10 preview; no Telegram/network."""
import importlib.util
import shutil
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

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

    def test_long_valid_location_keeps_photo_caption_deliverable(self):
        document = fixture.snapshot()
        document["hotspots"][0]["name"] = "Very long place " + "x" * 2000
        document["hotspots"][0]["country"] = "Testland " + "🌡" * 2000
        svg, caption = preview.render(document)
        self.assertIn("Very long place", svg)
        self.assertIn("Very long place", caption)
        self.assertIn("Testland", caption)
        self.assertIn("…", caption)
        self.assertIn("Source: ECMWF IFS via Open-Meteo", caption)
        self.assertLessEqual(len(caption.encode("utf-16-le")) // 2, 1024)

    def test_long_city_keeps_country_visible_in_graphic(self):
        document = fixture.snapshot()
        document["hotspots"][0]["name"] = "Very long city name " + "x" * 200
        document["hotspots"][0]["country"] = "Testland"
        svg, caption = preview.render(document)
        self.assertIn("Very long city", svg)
        self.assertIn("…, Testland", svg)
        self.assertIn("Testland", caption)
        ET.fromstring(svg)
        if shutil.which("rsvg-convert"):
            self.assertEqual(preview.png_from_svg(svg)[:8], b"\x89PNG\r\n\x1a\n")

    def test_long_country_keeps_city_visible_in_graphic(self):
        document = fixture.snapshot()
        document["hotspots"][0]["country"] = "VeryLongCountry" * 20
        svg, _ = preview.render(document)
        label = ET.fromstring(svg).find("{http://www.w3.org/2000/svg}text[@x='160']")
        if label is None or label.text is None:
            self.fail("first location label is missing")
        self.assertTrue(label.text.startswith("City 0, VeryLong"))
        self.assertTrue(label.text.endswith("…"))
        self.assertLessEqual(len(label.text), 45)

    def test_wide_location_characters_do_not_push_temperature_off_graphic(self):
        document = fixture.snapshot()
        document["hotspots"][0]["name"] = "東京" * 30
        document["hotspots"][0]["country"] = "日本"
        svg, _ = preview.render(document)
        label = ET.fromstring(svg).find("{http://www.w3.org/2000/svg}text[@x='160']")
        if label is None or label.text is None:
            self.fail("first location label is missing")
        self.assertTrue(label.text.startswith("東京"))
        self.assertTrue(label.text.endswith(", 日本"))
        self.assertIn("…", label.text)
        # Wide glyphs consume roughly twice the horizontal budget of Latin.
        import unicodedata
        width = sum(2 if unicodedata.east_asian_width(char) in ("W", "F") else 1
                    for char in label.text)
        self.assertLessEqual(width, 45)
        if shutil.which("rsvg-convert"):
            self.assertEqual(preview.png_from_svg(svg)[:8], b"\x89PNG\r\n\x1a\n")

    def test_long_valid_provenance_keeps_caption_deliverable(self):
        document = fixture.snapshot()
        document["discovery"]["source"] = "ECMWF IFS " + "🌡" * 1200
        document["provider"]["name"] = "Open-Meteo " + "x" * 1200
        document["method"]["name"] = "Romps " + "y" * 1200
        document["method"]["version"] = "1.0 " + "z" * 1200
        svg, caption = preview.render(document)
        self.assertIn("ECMWF IFS", caption)
        self.assertIn("Open-Meteo", caption)
        self.assertIn("Romps", caption)
        self.assertIn("…", caption)
        self.assertLessEqual(len(caption.encode("utf-16-le")) // 2, 1024)
        self.assertLess(len(svg), 10000)

    def test_long_provenance_remains_inside_graphic_footer(self):
        document = fixture.snapshot()
        document["discovery"]["source"] = "ECMWF IFS " + "東京" * 50
        document["provider"]["name"] = "Open-Meteo " + "日本" * 50
        document["method"]["name"] = "Romps " + "東京" * 50
        document["method"]["version"] = "1.0 " + "日本" * 50
        svg, caption = preview.render(document)
        root = ET.fromstring(svg)
        footer = [node.text or "" for node in root.findall("{http://www.w3.org/2000/svg}text")
                  if int(node.attrib["y"]) > 900]
        self.assertEqual(len(footer), 3)
        self.assertIn("ECMWF IFS", footer[0])
        self.assertIn("Open-Meteo", footer[0])
        self.assertIn("Romps", footer[1])
        self.assertIn("Forecast, not observations", footer[2])
        import unicodedata
        for line in footer:
            width = sum(2 if unicodedata.east_asian_width(char) in ("W", "F") else 1
                        for char in line)
            self.assertLessEqual(width, 75, line)
        self.assertIn("model initialized", caption)
        if shutil.which("rsvg-convert"):
            self.assertEqual(preview.png_from_svg(svg)[:8], b"\x89PNG\r\n\x1a\n")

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


    def test_valid_source_controls_cannot_invalidate_svg(self):
        document = fixture.snapshot()
        document["hotspots"][0]["name"] = "City\x01 One"
        document["hotspots"][1]["country"] = "Country\x0b Two"
        document["provider"]["name"] = "Open\x02-Meteo\ud800"
        svg, caption = preview.render(document)
        ET.fromstring(svg)
        self.assertNotIn("\x01", svg)
        self.assertNotIn("\x0b", svg)
        self.assertNotIn("\x02", svg)
        self.assertNotIn("\ud800", svg + caption)
        (svg + caption).encode("utf-8")
        self.assertIn("City  One", svg)
        self.assertIn("Open -Meteo", svg)
        self.assertIn("City  One", caption)
        if shutil.which("rsvg-convert"):
            self.assertEqual(preview.png_from_svg(svg)[:8], b"\x89PNG\r\n\x1a\n")

    @unittest.skipUnless(shutil.which("rsvg-convert"), "rsvg-convert is required")
    def test_png_and_caption_are_published_together_without_overwriting(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "daily-preview"
            png, caption = preview.write_preview(fixture.snapshot(), target)
            self.assertEqual((png.name, caption.name), ("forecast.png", "caption.txt"))
            data = png.read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II", data[16:24]), (1200, 1050))
            self.assertIn("Forecasts may change", caption.read_text())
            with self.assertRaises(FileExistsError):
                preview.write_preview(fixture.snapshot(), target)
            self.assertEqual(data, png.read_bytes())
            self.assertEqual([item.name for item in Path(directory).iterdir()], ["daily-preview"])

    @unittest.skipUnless(shutil.which("rsvg-convert"), "rsvg-convert is required")
    def test_competing_empty_directory_cannot_be_replaced_during_publish(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "daily-preview"
            original_publish = preview.rename_exclusive
            def competing_writer(staged, destination):
                target.mkdir()
                return original_publish(staged, destination)
            with patch.object(preview, "rename_exclusive", side_effect=competing_writer):
                with self.assertRaises(FileExistsError):
                    preview.write_preview(fixture.snapshot(), target)
            self.assertTrue(target.is_dir())
            self.assertEqual(list(target.iterdir()), [])
            self.assertEqual([item.name for item in Path(directory).iterdir()], ["daily-preview"])

    def test_failed_conversion_leaves_no_partial_artifact(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "daily-preview"
            with patch.object(preview, "png_from_svg", side_effect=RuntimeError("converter failed")):
                with self.assertRaisesRegex(RuntimeError, "converter failed"):
                    preview.write_preview(fixture.snapshot(), target)
            self.assertFalse(target.exists())
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_bad_png_is_rejected_before_publish(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "daily-preview"
            with patch.object(preview.subprocess, "run", return_value=type("Result", (), {"stdout": b"not a PNG"})()):
                with self.assertRaises(ValueError):
                    preview.write_preview(fixture.snapshot(), target)
            self.assertFalse(target.exists())

if __name__ == "__main__":
    unittest.main()
