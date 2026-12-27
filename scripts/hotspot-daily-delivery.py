#!/usr/bin/env python3
"""Prepare current archived forecasts and provide receipt-guarded delivery.

The CLI prints caption and one MEDIA: PNG path for Hermes' native cron delivery.
The CLI does not send messages, schedule jobs, fetch weather, or modify archives.
The separately callable deliver() wires send_telegram_photo under send_once.
"""
import argparse
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import struct
import tempfile
import urllib.request
import uuid
import zlib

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
    """Pick the latest current model run, then its newest generated snapshot."""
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
            generated = preview.archive.utc(document["generatedAt"])
            initialization = preview.archive.utc(document["discovery"]["initialization"])
            if start <= now < end and initialization <= generated <= now:
                candidates.append((initialization, generated, start, path))
        except (ValueError, OSError, EOFError, json.JSONDecodeError,
                gzip.BadGzipFile, zlib.error):
            continue
    if not candidates:
        raise ValueError("no current validated archived forecast; refusing stale preview")
    return max(candidates)[3]


def prepare_artifacts(archive_dir, output_root, now):
    """Return a validated current PNG and caption, reusing only identical artifacts."""
    snapshot = select_snapshot(archive_dir, now)
    document = read_snapshot(snapshot)
    window = preview.archive.utc(document["validFrom"])
    initialization = preview.archive.utc(document["discovery"]["initialization"])
    generated = preview.archive.utc(document["generatedAt"])
    output_root = Path(output_root)
    if output_root.is_symlink():
        raise ValueError("output root must not be a symlink")
    output_root.mkdir(parents=True, exist_ok=True)
    # Multiple publications can share a window and model initialization.
    # Keep each generation immutable; the daily receipt still prevents resends.
    target = output_root / (window.strftime("%Y%m%dT%H%M%SZ") + "-" +
                            initialization.strftime("%Y%m%dT%H%M%SZ") + "-" +
                            generated.strftime("%Y%m%dT%H%M%SZ"))
    def verify_existing():
        png, caption = target / "forecast.png", target / "caption.txt"
        if (target.is_symlink() or not target.is_dir() or png.is_symlink() or
                caption.is_symlink() or not png.is_file() or not caption.is_file() or
                png.stat().st_size > 10 * 1024 * 1024 or caption.stat().st_size > 16 * 1024):
            raise ValueError("existing preview differs from current forecast")
        svg, expected_caption = preview.render(document)
        if (png.read_bytes() != preview.png_from_svg(svg) or
                caption.read_bytes() != (expected_caption + "\n").encode("utf-8")):
            raise ValueError("existing preview differs from current forecast")
        return png, caption

    if target.exists() or target.is_symlink():
        return verify_existing()
    try:
        return preview.write_preview(document, target)
    except FileExistsError:
        # Another writer may have won the exclusive publish after our check.
        # Reuse only its complete, byte-identical pair; never overwrite it.
        if target.exists() or target.is_symlink():
            return verify_existing()
        raise


def prepare(archive_dir, output_root, now):
    png, caption = prepare_artifacts(archive_dir, output_root, now)
    # Native Hermes cron delivery strips this directive and sends the PNG.
    # Preparation is not a send; only deliver() enters the receipt-guarded transport.
    return caption.read_text(encoding="utf-8").strip() + "\nMEDIA:" + str(png.resolve())


def valid_photo_caption(caption):
    # Telegram measures text offsets in UTF-16 units. Count astral symbols as
    # two units so a rejected caption cannot consume the day's send receipt.
    return isinstance(caption, str) and bool(caption.strip()) and len(caption.encode("utf-16-le")) // 2 <= 1024


def valid_chat_id(destination):
    """Accept canonical nonzero decimal IDs matching Telegram's numeric reply."""
    return (isinstance(destination, str) and
            re.fullmatch(r"-?[1-9][0-9]*", destination) is not None)


def deliver(archive_dir, output_root, receipt_root, destination, token, now):
    """Send the current archived preview once per UTC day, with no weather fetches."""
    if not valid_chat_id(destination):
        raise ValueError("destination must be a numeric Telegram chat id")
    if not isinstance(token, str) or not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
        raise ValueError("invalid Telegram bot token")
    png, caption_path = prepare_artifacts(archive_dir, output_root, now)
    caption = caption_path.read_text(encoding="utf-8").strip()
    # A deterministic validation failure must not consume the day's exclusive
    # receipt claim. Only the transport's uncertain outcome needs that fence.
    if not valid_photo_caption(caption):
        raise ValueError("Telegram photo caption exceeds limit or is empty")
    return send_once(png, caption, destination, now, receipt_root,
                     lambda path, text, chat: send_telegram_photo(path, text, chat, token))


def send_telegram_photo(png, caption, destination, token, opener=urllib.request.urlopen):
    """Send one photo; return only a confirmed message id in the requested chat.

    Call only inside send_once's exclusive claim. An HTTP error/timeout can
    have an unknown outcome and must never trigger an automatic retry.
    """
    if not valid_chat_id(destination):
        raise ValueError("destination must be a numeric Telegram chat id")
    if not isinstance(token, str) or not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
        raise ValueError("invalid Telegram bot token")
    if not valid_photo_caption(caption):
        raise ValueError("Telegram photo caption exceeds limit or is empty")
    png = Path(png)
    if png.is_symlink() or not png.is_file() or not 0 < png.stat().st_size <= 10 * 1024 * 1024:
        raise ValueError("preview PNG is unavailable or too large")
    boundary = "WetBulbWatch" + uuid.uuid4().hex
    data = bytearray()
    for name, value in (("chat_id", destination.encode("ascii")),
                        ("caption", caption.encode("utf-8"))):
        data.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n".encode("ascii"))
        data.extend(value + b"\r\n")
    data.extend((f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; "
                 'filename="forecast.png"\r\nContent-Type: image/png\r\n\r\n').encode("ascii"))
    data.extend(png.read_bytes())
    data.extend(f"\r\n--{boundary}--\r\n".encode("ascii"))
    request = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendPhoto",
                                     data=bytes(data), method="POST",
                                     headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with opener(request, timeout=20) as response:
            payload = response.read(4097)
    except Exception:
        # urllib errors can include the token-bearing URL in their exception.
        raise RuntimeError("Telegram transport failed; delivery outcome unknown") from None
    try:
        if len(payload) > 4096:
            raise ValueError("oversized Telegram response")
        result = json.loads(payload)
        if result["ok"] is not True:
            raise ValueError("Telegram did not confirm send")
        message = result["result"]
        message_id = message["message_id"]
        chat_id = message["chat"]["id"]
        if (type(message_id) is not int or message_id <= 0 or
                type(chat_id) is not int or str(chat_id) != destination):
            raise ValueError("unconfirmed Telegram message")
        return message_id
    except (KeyError, TypeError, ValueError, json.JSONDecodeError):
        raise ValueError("Telegram response does not confirm delivery to requested chat") from None


def send_once(png, caption, destination, now, receipt_root, sender):
    """Fence an uncertain send; persist success only after a confirmed message id.

    The caller owns transport and must not retry a send with unknown outcome.
    The prepare-only CLI does not call this function or send messages.
    """
    if now.tzinfo is None or now.utcoffset() != dt.timedelta(0):
        raise ValueError("current time must be UTC")
    if not valid_chat_id(destination):
        raise ValueError("destination must be a numeric Telegram chat id")
    if not valid_photo_caption(caption):
        raise ValueError("Telegram photo caption exceeds limit or is empty")
    png = Path(png)
    if png.is_symlink() or not png.is_file() or not 0 < png.stat().st_size <= 10 * 1024 * 1024:
        raise ValueError("preview PNG is unavailable or too large")
    with png.open("rb") as stream:
        header = stream.read(24)
    if (header[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" or
            len(header) != 24 or struct.unpack(">II", header[16:24]) != (1200, 1050)):
        raise ValueError("preview PNG has an invalid header or dimensions")
    digest = hashlib.sha256(png.read_bytes()).hexdigest()
    root = Path(receipt_root)
    if root.is_symlink():
        raise ValueError("receipt root must not be a symlink")
    root.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(destination.encode("ascii")).hexdigest()[:20]
    receipt_path = root / f"{now:%Y-%m-%d}-{key}.json"
    expected = {"day": now.date().isoformat(), "destination": destination,
                "sha256": digest, "caption_sha256": hashlib.sha256(caption.encode("utf-8")).hexdigest()}
    try:
        # Exclusive creation is the multi-process claim. Any crash leaves an
        # unknown outcome that needs manual reconciliation, never a blind retry.
        with receipt_path.open("x", encoding="utf-8") as stream:
            os.chmod(receipt_path, 0o600)
            json.dump({**expected, "status": "unknown"}, stream)
            stream.flush()
            os.fsync(stream.fileno())
        fd = os.open(root, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except FileExistsError:
        if receipt_path.is_symlink():
            raise RuntimeError("unknown delivery state: symlink receipt")
        try:
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise RuntimeError("unknown delivery state: invalid receipt") from exc
        if any(receipt.get(k) != v for k, v in expected.items()):
            raise ValueError("different preview or destination already claimed this day")
        if receipt.get("status") != "sent":
            raise RuntimeError("unknown delivery outcome; do not retry automatically")
        if type(receipt.get("message_id")) is not int or receipt["message_id"] <= 0:
            raise RuntimeError("unknown delivery state: missing confirmed message id")
        return receipt
    message_id = sender(png, caption, destination)
    if isinstance(message_id, bool) or not isinstance(message_id, int) or message_id <= 0:
        raise ValueError("send outcome unknown: no confirmed Telegram message id")
    # The sender reads the path after the receipt hash is captured. If another
    # writer changes it during transport, do not confirm a different photo as
    # the archived preview; keep the unknown receipt to prevent a duplicate.
    try:
        if hashlib.sha256(png.read_bytes()).hexdigest() != digest:
            raise RuntimeError("preview changed during send; delivery outcome unknown")
    except OSError:
        raise RuntimeError("preview changed during send; delivery outcome unknown") from None
    receipt = {**expected, "status": "sent", "message_id": message_id}
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root,
                                     prefix=".receipt-", delete=False) as stream:
        staged = Path(stream.name)
        os.chmod(staged, 0o600)
        json.dump(receipt, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(staged, receipt_path)
    fd = os.open(root, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive_dir", type=Path, help="private processed forecast archive")
    parser.add_argument("output_root", type=Path, help="private directory for generated preview pairs")
    args = parser.parse_args()
    print(prepare(args.archive_dir, args.output_root, dt.datetime.now(dt.timezone.utc)))


if __name__ == "__main__":
    main()
