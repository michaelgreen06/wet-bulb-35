"""No-network tests for the scheduled, no-LLM daily preview entrypoint."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/send-wetbulbwatch-daily.py"


def load():
    spec = importlib.util.spec_from_file_location("send_wetbulbwatch_daily", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DailyEntryTests(unittest.TestCase):
    def test_loads_only_private_home_chat_and_token(self):
        module = load()
        with tempfile.TemporaryDirectory() as folder:
            env = Path(folder) / ".env"
            env.write_text("TELEGRAM_BOT_TOKEN=123:secret\nTELEGRAM_HOME_CHANNEL=987654321\nTELEGRAM_ALLOWED_USERS=987654321\n")
            os.chmod(env, 0o600)
            self.assertEqual(module.load_telegram_home(env), ("987654321", "123:secret"))
            for alteration in ("TELEGRAM_HOME_CHANNEL=-100987654321", "TELEGRAM_ALLOWED_USERS=12345",
                               "TELEGRAM_BOT_TOKEN=bad", "TELEGRAM_BOT_TOKEN=456:other"):
                key = alteration.split("=", 1)[0]
                original = env.read_text()
                env.write_text(original.replace(next(row for row in original.splitlines() if row.startswith(key + "=")), alteration))
                if alteration == "TELEGRAM_BOT_TOKEN=456:other":
                    env.write_text(original + alteration + "\n")
                with self.subTest(alteration=alteration), self.assertRaises(ValueError):
                    module.load_telegram_home(env)
                env.write_text(original)
            for allowed in ("prefix987654321", "987654321suffix", "987654321;unparsed"):
                env.write_text("TELEGRAM_BOT_TOKEN=123:secret\nTELEGRAM_HOME_CHANNEL=987654321\n"
                               f"TELEGRAM_ALLOWED_USERS={allowed}\n")
                with self.subTest(allowed=allowed), self.assertRaises(ValueError):
                    module.load_telegram_home(env)
            env.write_text("TELEGRAM_BOT_TOKEN=123:secret\nTELEGRAM_HOME_CHANNEL=987654321\n"
                           "TELEGRAM_ALLOWED_USERS=12345, 987654321\n")
            self.assertEqual(module.load_telegram_home(env), ("987654321", "123:secret"))
            os.chmod(env, 0o644)
            with self.assertRaises(ValueError):
                module.load_telegram_home(env)
            os.chmod(env, 0o600)
            alias = Path(folder) / "alias"
            alias.symlink_to(env)
            with self.assertRaises(ValueError):
                module.load_telegram_home(alias)

    def test_entrypoint_uses_existing_private_archive_and_reports_confirmed_receipt(self):
        module = load()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            env = root / ".env"
            env.write_text("TELEGRAM_BOT_TOKEN=123:secret\nTELEGRAM_HOME_CHANNEL=987654321\nTELEGRAM_ALLOWED_USERS=987654321\n")
            os.chmod(env, 0o600)
            (root / "storage").mkdir()
            called = []
            def fake_deliver(*args):
                called.append(args)
                return {"status": "sent", "destination": "987654321", "message_id": 45}
            with patch.object(module.delivery, "deliver", fake_deliver):
                response = module.run(env, root / "storage")
            self.assertEqual(response, {"status": "sent", "destination": "987654321", "message_id": 45})
            self.assertEqual(called[0][:5], (root / "storage/forecast-archive", root / "storage/daily-previews",
                                                  root / "storage/daily-preview-receipts", "987654321", "123:secret"))
            self.assertEqual(len(called), 1)
            self.assertEqual(list((root / "storage").iterdir()), [])


if __name__ == "__main__":
    unittest.main()
