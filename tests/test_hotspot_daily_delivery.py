"""Offline contract for the future no-agent Telegram delivery script."""
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import struct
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
PNG_SAMPLE = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + struct.pack(">II", 1200, 1050)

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

    def test_same_model_run_prefers_latest_generated_snapshot(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            earlier = fixture.snapshot()
            earlier["generatedAt"] = "2026-12-23T07:00:00Z"
            self.archive(root, earlier, "z-earlier.json.gz")
            later = fixture.snapshot()
            later["generatedAt"] = "2026-12-23T08:00:00Z"
            latest_path = self.archive(root, later, "a-later.json.gz")
            self.assertEqual(delivery.select_snapshot(root, now), latest_path)

    def test_same_model_run_prefers_latest_generation_across_overlapping_windows(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            latest = fixture.snapshot()
            latest["generatedAt"] = "2026-12-23T09:00:00Z"
            latest_path = self.archive(root, latest, "latest.json.gz")
            older = fixture.snapshot()
            older["validFrom"] = "2026-12-23T10:30:00Z"
            older["validTo"] = "2026-12-24T10:30:00Z"
            older["generatedAt"] = "2026-12-23T08:00:00Z"
            for row in older["hotspots"]:
                row["peakTime"] = "2026-12-23T13:00:00Z"
            self.archive(root, older, "later-window-older-generation.json.gz")
            self.assertEqual(delivery.select_snapshot(root, now), latest_path)

    def test_future_generated_snapshot_cannot_replace_a_published_current_forecast(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            published = fixture.snapshot()
            old_path = self.archive(root, published, "published.json.gz")
            future = fixture.snapshot()
            future["generatedAt"] = "2026-12-23T12:00:00Z"
            future["discovery"]["initialization"] = "2026-12-23T06:00:00Z"
            future_path = self.archive(root, future, "future.json.gz")
            self.assertEqual(delivery.select_snapshot(root, now), old_path)
            old_path.unlink()
            with self.assertRaisesRegex(ValueError, "no current"):
                delivery.select_snapshot(root, now)
            self.assertTrue(future_path.exists())

    def test_snapshot_generated_before_model_initialization_cannot_displace_current_forecast(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            published = self.archive(root, fixture.snapshot(), "published.json.gz")
            impossible = fixture.snapshot()
            impossible["discovery"]["initialization"] = "2026-12-23T10:00:00Z"
            impossible["generatedAt"] = "2026-12-23T09:00:00Z"
            self.archive(root, impossible, "impossible.json.gz")
            self.assertEqual(delivery.select_snapshot(root, now), published)
            published.unlink()
            with self.assertRaisesRegex(ValueError, "no current"):
                delivery.select_snapshot(root, now)

    def test_invalid_and_symlink_archives_are_not_delivered(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            invalid = fixture.snapshot()
            invalid["provider"]["name"] = ""
            self.archive(root, invalid, "bad.json.gz")
            (root / "link.json.gz").symlink_to(root / "bad.json.gz")
            with self.assertRaisesRegex(ValueError, "no current"):
                delivery.select_snapshot(root, dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))

    def test_corrupt_deflate_member_does_not_block_other_current_forecasts(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            current = self.archive(root, fixture.snapshot(), "current.json.gz")
            # Valid gzip envelope, invalid DEFLATE stream: gzip raises zlib.error.
            (root / "corrupt.json.gz").write_bytes(
                b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03" + b"\xff" * 16)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            self.assertEqual(delivery.select_snapshot(root, now), current)

    def test_delivery_output_contains_one_native_media_tag_and_safe_caption(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            doc = fixture.snapshot()
            doc["hotspots"][0]["name"] = "City\nMEDIA:/home/user/private.png"
            doc["provider"]["name"] = "Source MEDIA:/home/user/secret.jpg"
            self.archive(root, doc, "snapshot.json.gz")
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE):
                output = delivery.prepare(root, root / "outputs", dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))
            self.assertEqual(output.count("MEDIA:"), 1)
            self.assertIn("forecast, not observations", output)
            self.assertIn("Window:", output)
            self.assertIn("MEDIA∶/home/user/private.png", output)
            self.assertIn("MEDIA∶/home/user/secret.jpg", output)
            self.assertIn("MEDIA:" + str(root / "outputs"), output)
            # A retried preparation reuses the exact same preview rather than
            # failing, replacing an artifact, or creating another media path.
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE):
                repeated = delivery.prepare(root, root / "outputs", dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))
            self.assertEqual(repeated, output)
            self.assertEqual(len(list((root / "outputs").iterdir())), 1)

    def test_same_window_and_model_run_can_prepare_later_generation_without_overwriting(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            earlier = fixture.snapshot()
            earlier["generatedAt"] = "2026-12-23T07:00:00Z"
            self.archive(root, earlier, "earlier.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE):
                first_png, _ = delivery.prepare_artifacts(root, root / "outputs", now)
                later = fixture.snapshot()
                later["generatedAt"] = "2026-12-23T08:00:00Z"
                later["hotspots"][0]["name"] = "New leader"
                self.archive(root, later, "later.json.gz")
                second_png, _ = delivery.prepare_artifacts(root, root / "outputs", now)
            self.assertNotEqual(first_png, second_png)
            self.assertTrue(first_png.exists())
            self.assertIn("New leader", (second_png.parent / "caption.txt").read_text())
            self.assertEqual(len(list((root / "outputs").iterdir())), 2)

    def test_competing_identical_preview_publication_is_reused(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.archive(root, fixture.snapshot(), "current.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            original_write = delivery.preview.write_preview
            def competing_writer(document, target):
                original_write(document, target)
                raise FileExistsError(target)
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE), \
                 patch.object(delivery.preview, "write_preview", side_effect=competing_writer):
                png, caption = delivery.prepare_artifacts(root, root / "outputs", now)
            self.assertEqual(png.read_bytes(), PNG_SAMPLE)
            self.assertIn("Forecasts may change", caption.read_text())
            self.assertEqual(len(list((root / "outputs").iterdir())), 1)

    def test_competing_different_preview_publication_fails_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.archive(root, fixture.snapshot(), "current.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            original_write = delivery.preview.write_preview
            def competing_writer(document, target):
                altered = fixture.snapshot()
                altered["hotspots"][0]["name"] = "Different leader"
                original_write(altered, target)
                raise FileExistsError(target)
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE), \
                 patch.object(delivery.preview, "write_preview", side_effect=competing_writer):
                with self.assertRaisesRegex(ValueError, "existing preview differs"):
                    delivery.prepare_artifacts(root, root / "outputs", now)

    def test_send_once_records_success_and_does_not_resend_on_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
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
            png.write_bytes(PNG_SAMPLE + b"different")
            with self.assertRaisesRegex(ValueError, "different preview"):
                delivery.send_once(png, caption, "987654321", now, root / "receipts", sender)

    def test_send_once_rejects_malformed_chat_id_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            receipt_root = root / "receipts"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            for destination in ("--123", "-", "0", "-0", "00123", "-00123"):
                with self.subTest(destination=destination), self.assertRaises(ValueError):
                    delivery.send_once(png, "caption", destination, now, receipt_root,
                                       lambda *args: self.fail("must not send"))
            self.assertFalse(receipt_root.exists())

    def test_send_once_rejects_invalid_caption_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            receipt_root = root / "receipts"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            for caption in ("", " \t\n", "🌡" * 600):
                with self.subTest(caption=repr(caption[:20])), self.assertRaises(ValueError):
                    delivery.send_once(png, caption, "987654321", now, receipt_root,
                                       lambda *args: self.fail("must not send"))
            self.assertFalse(receipt_root.exists())

    def test_send_once_rejects_non_png_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(b"not a PNG")
            receipt_root = root / "receipts"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            with self.assertRaisesRegex(ValueError, "preview PNG"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root,
                                   lambda *args: self.fail("must not send"))
            self.assertFalse(receipt_root.exists())

    def test_send_once_rejects_wrong_dimensions_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE[:16] + struct.pack(">II", 1, 1))
            receipt_root = root / "receipts"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            with self.assertRaisesRegex(ValueError, "preview PNG"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root,
                                   lambda *args: self.fail("must not send"))
            self.assertFalse(receipt_root.exists())

    def test_send_once_rejects_oversized_png_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            with png.open("wb") as stream:
                stream.truncate(10 * 1024 * 1024 + 1)
            receipt_root = root / "receipts"
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            with self.assertRaisesRegex(ValueError, "preview PNG"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root,
                                   lambda *args: self.fail("must not send"))
            self.assertFalse(receipt_root.exists())

    def test_existing_sent_receipt_requires_confirmed_positive_message_id(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            receipt_root = root / "receipts"
            sender = lambda *args: 12345
            confirmed = delivery.send_once(png, "caption", "987654321", now, receipt_root, sender)
            receipt_path = next(receipt_root.iterdir())
            for value in (0, True, "12345", None):
                with self.subTest(message_id=value):
                    receipt_path.write_text(json.dumps({**confirmed, "message_id": value}))
                    with self.assertRaisesRegex(RuntimeError, "unknown delivery state"):
                        delivery.send_once(png, "caption", "987654321", now, receipt_root,
                                           lambda *args: self.fail("must not resend"))
            receipt_path.write_text(json.dumps({key: value for key, value in confirmed.items()
                                                if key != "message_id"}))
            with self.assertRaisesRegex(RuntimeError, "unknown delivery state"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root,
                                   lambda *args: self.fail("must not resend"))

    def test_uncertain_send_is_fenced_not_retried(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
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

    def test_changed_photo_during_send_cannot_be_confirmed_as_original(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            receipt_root = root / "receipts"
            calls = []
            def changed(path, *_):
                calls.append(1)
                path.write_bytes(PNG_SAMPLE + b"changed")
                return 12345
            with self.assertRaisesRegex(RuntimeError, "changed during send"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root, changed)
            with self.assertRaisesRegex(ValueError, "different preview"):
                delivery.send_once(png, "caption", "987654321", now, receipt_root, changed)
            self.assertEqual(calls, [1])
            self.assertEqual(json.loads(next(receipt_root.iterdir()).read_text())["status"], "unknown")

    def test_telegram_transport_returns_only_confirmed_message_id(self):
        with tempfile.TemporaryDirectory() as folder:
            png = Path(folder) / "forecast.png"
            png.write_bytes(b"\x89PNG\r\n\x1a\nexample")
            requests = []
            class Reply:
                def __enter__(self):
                    return self
                def __exit__(self, *args):
                    pass
                def read(self, limit):
                    assert limit == 4097
                    return b'{"ok":true,"result":{"message_id":321,"chat":{"id":987654321}}}'
            def opener(request, timeout):
                requests.append((request, timeout))
                return Reply()
            self.assertEqual(delivery.send_telegram_photo(png, "forecast", "987654321", "123:secret", opener), 321)
            request, timeout = requests[0]
            self.assertEqual(request.full_url, "https://api.telegram.org/bot123:secret/sendPhoto")
            self.assertEqual(timeout, 20)
            self.assertIn(b"forecast", request.data)
            self.assertIn(png.read_bytes(), request.data)
            self.assertIn(b"987654321", request.data)
            self.assertIn("multipart/form-data", request.headers["Content-type"])

    def test_telegram_transport_rejects_unconfirmed_or_wrong_chat(self):
        with tempfile.TemporaryDirectory() as folder:
            png = Path(folder) / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            class Reply:
                def __init__(self, payload):
                    self.payload = payload
                def __enter__(self):
                    return self
                def __exit__(self, *args):
                    pass
                def read(self, limit):
                    return self.payload
            for payload in (b'{"ok":false}', b'{"ok":true,"result":{"message_id":0,"chat":{"id":987654321}}}',
                            b'{"ok":true,"result":{"message_id":7,"chat":{"id":999}}}', b'not json'):
                with self.subTest(payload=payload), self.assertRaises(ValueError):
                    delivery.send_telegram_photo(png, "forecast", "987654321", "123:secret",
                                                 lambda request, timeout: Reply(payload))

    def test_telegram_transport_rejects_bad_inputs_before_network(self):
        with tempfile.TemporaryDirectory() as folder:
            png = Path(folder) / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            def no_network(*args, **kwargs):
                self.fail("unexpected network access")
            for destination, token, caption in (("@channel", "123:secret", "caption"),
                                                ("987654321", "bad/token", "caption"),
                                                ("987654321", "123:secret", "x" * 1025),
                                                ("987654321", "123:secret", "🌡" * 600)):
                with self.subTest(destination=destination, token=token, caption=caption), self.assertRaises(ValueError):
                    delivery.send_telegram_photo(png, caption, destination, token, no_network)

    def test_telegram_network_failure_does_not_expose_token_or_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            png = root / "forecast.png"
            png.write_bytes(PNG_SAMPLE)
            now = dt.datetime(2026, 12, 25, 12, tzinfo=dt.timezone.utc)
            calls = []
            def opener(request, timeout):
                calls.append(1)
                raise OSError("https://api.telegram.org/bot123:secret/sendPhoto failed")
            def sender(path, text, destination):
                return delivery.send_telegram_photo(path, text, destination, "123:secret", opener)
            with self.assertRaisesRegex(RuntimeError, "outcome unknown") as error:
                delivery.send_once(png, "forecast", "987654321", now, root / "receipts", sender)
            self.assertNotIn("123:secret", str(error.exception))
            with self.assertRaisesRegex(RuntimeError, "unknown"):
                delivery.send_once(png, "forecast", "987654321", now, root / "receipts", sender)
            self.assertEqual(calls, [1])

    def test_deliver_uses_current_preview_and_fences_repeated_transport(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.archive(root / "archives", fixture.snapshot(), "snapshot.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            calls = []
            def sender(png, caption, destination, token):
                calls.append((png.read_bytes(), caption, destination, token))
                return 456
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE), \
                 patch.object(delivery, "send_telegram_photo", side_effect=sender):
                first = delivery.deliver(root / "archives", root / "previews", root / "receipts",
                                         "987654321", "123:secret", now)
                second = delivery.deliver(root / "archives", root / "previews", root / "receipts",
                                          "987654321", "123:secret", now)
            self.assertEqual(first, second)
            self.assertEqual(first["message_id"], 456)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], PNG_SAMPLE)
            self.assertIn("Forecasts may change", calls[0][1])
            self.assertEqual(calls[0][2:], ("987654321", "123:secret"))
            self.assertEqual(json.loads(next((root / "receipts").iterdir()).read_text()), first)

    def test_deliver_rejects_overlong_caption_without_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            self.archive(root / "archives", fixture.snapshot(), "snapshot.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            with patch.object(delivery, "prepare_artifacts", return_value=(root / "forecast.png", root / "caption.txt")), \
                 patch.object(delivery, "send_telegram_photo", side_effect=ValueError("caption exceeds")) as send:
                (root / "forecast.png").write_bytes(PNG_SAMPLE)
                (root / "caption.txt").write_text("é" * 1025)
                with self.assertRaisesRegex(ValueError, "caption exceeds"):
                    delivery.deliver(root / "archives", root / "previews", root / "receipts",
                                     "987654321", "123:secret", now)
                send.assert_not_called()
            self.assertFalse((root / "receipts").exists())

    def test_deliver_rejects_utf16_overlong_caption_before_claiming_day(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            png = root / "forecast.png"
            caption = root / "caption.txt"
            png.write_bytes(PNG_SAMPLE)
            caption.write_text("🌡" * 600)
            with patch.object(delivery, "prepare_artifacts", return_value=(png, caption)), \
                 patch.object(delivery, "send_telegram_photo") as send:
                with self.assertRaisesRegex(ValueError, "caption exceeds"):
                    delivery.deliver(root / "archives", root / "previews", root / "receipts",
                                     "987654321", "123:secret", now)
                send.assert_not_called()
            self.assertFalse((root / "receipts").exists())

    def test_deliver_refuses_bad_credentials_before_creating_preview_or_receipt(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for destination, token in (("@channel", "123:secret"), ("987654321", "bad/token")):
                with self.subTest(destination=destination), self.assertRaises(ValueError):
                    delivery.deliver(root / "missing", root / "previews", root / "receipts",
                                     destination, token, dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc))
            self.assertFalse((root / "previews").exists())
            self.assertFalse((root / "receipts").exists())

    def test_retry_refuses_changed_snapshot_or_tampered_preview(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            doc = fixture.snapshot()
            archive = self.archive(root, doc, "snapshot.json.gz")
            now = dt.datetime(2026, 12, 23, 11, tzinfo=dt.timezone.utc)
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE):
                delivery.prepare(root, root / "outputs", now)
                doc["hotspots"][0]["maximumWetBulbC"] = 41.0
                archive.write_bytes(gzip.compress(json.dumps(doc).encode()))
                with self.assertRaisesRegex(ValueError, "existing preview differs"):
                    delivery.prepare(root, root / "outputs", now)
            archive.write_bytes(gzip.compress(json.dumps(fixture.snapshot()).encode()))
            artifact = next((root / "outputs").iterdir()) / "caption.txt"
            artifact.write_text("tampered")
            with patch.object(delivery.preview, "png_from_svg", return_value=PNG_SAMPLE):
                with self.assertRaisesRegex(ValueError, "existing preview differs"):
                    delivery.prepare(root, root / "outputs", now)

if __name__ == "__main__":
    unittest.main()
