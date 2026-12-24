"""Stable archive installation never starts a timer or replaces foreign files."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "install-hotspot-archive.py"


def load_installer():
    spec = importlib.util.spec_from_file_location("install_hotspot_archive", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class InstallTests(unittest.TestCase):
    def test_installs_byte_identical_scripts_and_units_without_activation(self):
        module = load_installer()
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            with patch.object(module, "SOURCE", Path(__file__).resolve().parents[1]):
                paths = module.install(home)
                self.assertEqual(len(paths), 4)
                self.assertEqual(module.install(home), paths)
            self.assertEqual((home / ".local/lib/wetbulb35-archive/archive-published-hotspot.py").read_bytes(),
                             (SCRIPT.parent / "archive-published-hotspot.py").read_bytes())
            self.assertEqual((home / ".local/lib/wetbulb35-archive/archive-hotspot-snapshot.py").read_bytes(),
                             (SCRIPT.parent / "archive-hotspot-snapshot.py").read_bytes())
            self.assertEqual((home / ".config/systemd/user/wetbulb35-hotspot-archive.timer").read_bytes(),
                             (SCRIPT.parents[1] / "ops/hotspot-archive/wetbulb35-hotspot-archive.timer").read_bytes())
            self.assertFalse((home / ".local/share/wetbulb35/forecast-archive").exists())

    def test_conflicting_existing_unit_aborts_before_any_copy(self):
        module = load_installer()
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            unit = home / ".config/systemd/user/wetbulb35-hotspot-archive.timer"
            unit.parent.mkdir(parents=True)
            unit.write_text("foreign unit", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                module.install(home)
            self.assertEqual(unit.read_text(encoding="utf-8"), "foreign unit")
            self.assertFalse((home / ".local/lib/wetbulb35-archive").exists())


if __name__ == "__main__":
    unittest.main()
