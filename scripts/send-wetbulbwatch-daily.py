#!/usr/bin/env python3
"""No-LLM daily Top 10 Telegram preview from the private processed archive.

This is not scheduled by the temporary sprint job. Never fetch weather data.
An uncertain send remains fenced by hotspot-daily-delivery's receipt.
"""
import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import re
import stat

DELIVERY_SCRIPT = Path(__file__).with_name("hotspot-daily-delivery.py")
spec = importlib.util.spec_from_file_location("hotspot_daily_delivery", DELIVERY_SCRIPT)
assert spec is not None and spec.loader is not None
delivery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delivery)


def load_telegram_home(path):
    """Read three explicit Hermes env values without executing or logging secrets."""
    path = Path(path)
    info = path.stat()
    if (path.is_symlink() or not stat.S_ISREG(info.st_mode) or
            info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise ValueError("Telegram config must be a private owned regular file")
    required = {"TELEGRAM_BOT_TOKEN", "TELEGRAM_HOME_CHANNEL", "TELEGRAM_ALLOWED_USERS"}
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, marker, value = line.partition("=")
        if marker and key in required:
            if key in values:
                raise ValueError("duplicate Telegram config key")
            values[key] = value.strip()
    home = values.get("TELEGRAM_HOME_CHANNEL", "")
    token = values.get("TELEGRAM_BOT_TOKEN", "")
    allowed = values.get("TELEGRAM_ALLOWED_USERS", "")
    # Parse whole allowlist entries, not digit substrings inside malformed
    # identifiers; an invalid list must never authorize a Telegram send.
    if (not re.fullmatch(r"[0-9]+", home) or
            not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token) or
            not re.fullmatch(r"[0-9]+(?:[\s,]+[0-9]+)*", allowed) or
            home not in re.split(r"[\s,]+", allowed)):
        raise ValueError("Telegram home user and bot config are not valid")
    return home, token


def run(env_path, storage_root, now=None):
    home, token = load_telegram_home(env_path)
    root = Path(storage_root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("private forecast storage root is unavailable")
    return delivery.deliver(root / "forecast-archive", root / "daily-previews",
                            root / "daily-preview-receipts", home, token,
                            now if now is not None else dt.datetime.now(dt.timezone.utc))


def main():
    home = Path.home()
    receipt = run(home / ".hermes/.env", home / ".local/share/wetbulb35")
    # Never print the credential or arbitrary Telegram response text.
    print(json.dumps({"status": receipt["status"], "destination": receipt["destination"],
                      "message_id": receipt["message_id"]}))


if __name__ == "__main__":
    main()
