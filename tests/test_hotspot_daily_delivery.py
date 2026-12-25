"""Offline contract for the future no-agent Telegram delivery script."""
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

fixture = load("archive_fixture_delivery", ROOT / "tests/test_archive_hotspot_snapshot.py")
delivery = load("hotspot_daily_delivery", ROOT / "scripts/hotspot-daily-delivery.py")

class DeliveryTests(unittest.TestCase):
    def archive(self, root, document, name):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(gzip.compress(json.dumps(document).encode()))
        return path

    def test_selects_current_validated_window_not_file_timestamp(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            old = fixture.snapshot()
            self.archive(root, old, "old.json.gz")
            current = fixture.snapshot()
            current["validFrom"] = "2026-12-24T10:00:00Z"
            current["validTo"] = "2026-12-25T10:00:00Z"
            current["generatedAt"] = "2026-12-24T10:01:00Z"
            current["discovery"]["initialization"] = "2026-12-24T00:00:00Z"
            for row in current["hotspots"]:
                row["peakTime"] = "2026-12-24T12:00:00Z"
            selected = self.archive(root, current, "current.json.gz")
            self.assertEqual(delivery.select_snapshot(root, dt.datetime(2026, 12, 24, 11, tzinfo=dt.timezone.utc)), selected)
            with self.assertRaisesRegex(ValueError, "no current"):
                delivery.select_snapshot(root, dt.datetime(2026, 12, 25, 11, tzinfo=dt.timezone.utc))

    def test_invalid_and_symlink_archives_are_not_delivered(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            invalid = fixture.snapshot()
            invalid["provider"]["name"] = ""
            self.archive(root, invalid, "bad.json.gz")
            (root / "link.json.gz").symlink_to(root / "bad.json.gz")
            with self.assertRaisesRegex(ValueError, "no current"):
                delivery.select_snapshot(root, dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))

    def test_delivery_output_contains_one_native_media_tag_and_safe_caption(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            doc = fixture.snapshot()
            doc["hotspots"][0]["name"] = "City\nMEDIA:/home/user/private.png"
            doc["provider"]["name"] = "Source MEDIA:/home/user/secret.jpg"
            self.archive(root, doc, "snapshot.json.gz")
            with patch.object(delivery.preview, "png_from_svg", return_value=b"png"):
                output = delivery.prepare(root, root / "outputs", dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))
            self.assertEqual(output.count("MEDIA:"), 1)
            self.assertIn("forecast, not observations", output)
            self.assertIn("Window:", output)
            self.assertIn("MEDIA∶/home/user/private.png", output)
            self.assertIn("MEDIA∶/home/user/secret.jpg", output)
            self.assertIn("MEDIA:" + str(root / "outputs"), output)
            # A retried preparation reuses the exact same preview rather than
            # failing, replacing an artifact, or creating another media path.
            with patch.object(delivery.preview, "png_from_svg", return_value=b"png"):
                repeated = delivery.prepare(root, root / "outputs", dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))
            self.assertEqual(repeated, output)
            self.assertEqual(len(list((root / "outputs").iterdir())), 1)

    def test_send_once_records_success_and_does_not_resend_on_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(b"png")
            caption = "Forecast window: 2026-12-25 UTC"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            calls = []
            def sender(path, text, destination):
                calls.append((path, text, destination))
                return 12345
            first = delivery.send_once(png, caption, "987654321", now, root / "receipts", sender)
            second = delivery.send_once(png, caption, "987654321", now, root / "receipts", sender)
            self.assertEqual(first, second)
            self.assertEqual(first["message_id"], 12345)
            self.assertEqual(first["status"], "sent")
            self.assertEqual(first["sha256"], hashlib.sha256(png.read_bytes()).hexdigest())
            self.assertEqual(calls, [(png, caption, "987654321")])
            self.assertEqual(len(list((root / "receipts").iterdir())), 1)
            png.write_bytes(b"different")
            with self.assertRaisesRegex(ValueError, "different preview"):
                delivery.send_once(png, caption, "987654321", now, root / "receipts", sender)

    def test_uncertain_send_is_fenced_not_retried(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(b"png")
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            calls = []
            def uncertain(*args):
                calls.append(1)
                raise TimeoutError("outcome unknown")
            with self.assertRaisesRegex(TimeoutError, "outcome unknown"):
                delivery.send_once(png, "caption", "987654321", now, root / "receipts", uncertain)
            with self.assertRaisesRegex(RuntimeError, "unknown"):
                delivery.send_once(png, "caption", "987654321", now, root / "receipts", uncertain)
            self.assertEqual(calls, [1])
            self.assertEqual(json.loads(next((root / "receipts").iterdir()).read_text())["status"], "unknown")

    def test_retry_refuses_changed_snapshot_or_tampered_preview(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            doc = fixture.snapshot()
            archive = self.archive(root, doc, "snapshot.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            with patch.object(delivery.preview, "png_from_svg", return_value=b"png"):
                delivery.prepare(root, root / "outputs", now)
                doc["hotspots"][0]["maximumWetBulbC"] = 41.0
                archive.write_bytes(gzip.compress(json.dumps(doc).encode()))
                with self.assertRaisesRegex(ValueError, "existing preview differs"):
                    delivery.prepare(root, root / "outputs", now)
            archive.write_bytes(gzip.compress(json.dumps(fixture.snapshot()).encode()))
            artifact = next((root / "outputs").iterdir()) / "caption.txt"
            artifact.write_text("tampered")
            with patch.object(delivery.preview, "png_from_svg", return_value=b"png"):
                with self.assertRaisesRegex(ValueError, "existing preview differs"):
                    delivery.prepare(root, root / "outputs", now)

if __name__ == "__main__":
    unittest.main()
