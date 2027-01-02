"""Offline characterization of host-pinned migration dependencies; no API calls."""
import importlib.util
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class AnalyticsMigrationGate(unittest.TestCase):
    def test_search_cohort_cannot_be_repointed_by_environment_alone(self):
        tracker = load("migration_gsc_tracker", "scripts/gsc_tracker.py")
        with self.assertRaisesRegex(ValueError, "GSC_SITE_URL"):
            tracker.validate_site_url("sc-domain:wetbulbwatch.com")
        with self.assertRaisesRegex(ValueError, "base URL must be"):
            tracker.build_cohort(Path("unused"), Path("unused"), "https://www.wetbulbwatch.com")
        checklist = (ROOT / "docs/wetbulbwatch-migration-checklist.md").read_text()
        self.assertIn("gsc_tracker.py", checklist)
        self.assertIn("separate new-domain cohort", checklist)

    def test_old_host_ga4_reports_exclude_new_host_rows_by_default(self):
        ga4 = load("migration_ga4", "scripts/wetbulb_ga4.py")
        old = {"hostName": "www.wetbulb35.com", "sessions": "3", "landingPagePlusQueryString": "/"}
        new = {"hostName": "www.wetbulbwatch.com", "sessions": "4", "landingPagePlusQueryString": "/"}
        self.assertEqual(ga4.production_rows([old, new]), [old])
        self.assertEqual(ga4.aggregate_pages([old, new])["totals"]["sessions"], 3)
        checklist = (ROOT / "docs/wetbulbwatch-migration-checklist.md").read_text()
        self.assertIn("GA4_PRODUCTION_HOST", checklist)
        self.assertIn("separate old/new host reporting", checklist)


if __name__ == "__main__":
    unittest.main()
