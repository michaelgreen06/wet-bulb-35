"""Contract for an independent, removable no-LLM daily archive scheduler."""
import configparser
import unittest
from pathlib import Path

UNITS = Path(__file__).resolve().parents[1] / "ops" / "hotspot-archive"


def unit(filename):
    parser = configparser.ConfigParser(interpolation=None)
    with (UNITS / filename).open(encoding="utf-8") as handle:
        parser.read_file(handle)
    return parser


class ScheduleTests(unittest.TestCase):
    def test_timer_runs_daily_and_catches_up_after_downtime(self):
        timer = unit("wetbulb35-hotspot-archive.timer")
        self.assertEqual(timer["Timer"]["OnCalendar"], "*-*-* 09:00:00 UTC")
        self.assertEqual(timer["Timer"]["Persistent"], "true")
        self.assertEqual(timer["Timer"]["Unit"], "wetbulb35-hotspot-archive.service")
        self.assertEqual(timer["Install"]["WantedBy"], "timers.target")

    def test_service_uses_first_party_acquisition_with_bounded_retries(self):
        service = unit("wetbulb35-hotspot-archive.service")
        command = service["Service"]["ExecStart"]
        self.assertIn("/usr/bin/flock -n %t/wetbulb35-hotspot-archive.lock", command)
        self.assertIn("archive-published-hotspot.py", command)
        self.assertIn("%h/.local/share/wetbulb35/forecast-archive", command)
        self.assertNotIn("open-meteo", command.lower())
        self.assertEqual(service["Service"]["Type"], "oneshot")
        self.assertEqual(service["Service"]["Restart"], "on-failure")
        self.assertEqual(service["Service"]["RestartSec"], "1h")
        self.assertEqual(service["Unit"]["StartLimitIntervalSec"], "24h")
        self.assertEqual(service["Unit"]["StartLimitBurst"], "3")
        self.assertEqual(service["Service"]["StandardOutput"], "journal")
        self.assertEqual(service["Service"]["StandardError"], "journal")
        self.assertEqual(service["Service"]["Environment"], "TMPDIR=%h/.hermes/cache/scratch")
        self.assertNotIn("cron", command.lower())


if __name__ == "__main__":
    unittest.main()
