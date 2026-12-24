#!/usr/bin/env python3
"""Install the independently scheduled archive files, without enabling or starting it.

Refuse to replace different existing files; rerunning an identical install is safe.
Review the installed paths and run the restore checks before enabling the timer.
"""
import os
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1]
FILES = (
    ("scripts/archive-hotspot-snapshot.py", ".local/lib/wetbulb35-archive/archive-hotspot-snapshot.py"),
    ("scripts/archive-published-hotspot.py", ".local/lib/wetbulb35-archive/archive-published-hotspot.py"),
    ("ops/hotspot-archive/wetbulb35-hotspot-archive.service", ".config/systemd/user/wetbulb35-hotspot-archive.service"),
    ("ops/hotspot-archive/wetbulb35-hotspot-archive.timer", ".config/systemd/user/wetbulb35-hotspot-archive.timer"),
)


def install(home: Path):
    home = Path(home)
    if not home.is_dir() or home.is_symlink():
        raise ValueError("home must be an existing non-symlink directory")
    items = [(SOURCE / source, home / dest) for source, dest in FILES]
    # Preflight all destinations before modifying any of them.
    for source, dest in items:
        if not source.is_file():
            raise FileNotFoundError(source)
        current = dest.parent
        while current != home:
            if current.is_symlink() or (current.exists() and not current.is_dir()):
                raise ValueError(f"unsafe installation directory: {current}")
            current = current.parent
        if dest.is_symlink() or (dest.exists() and dest.read_bytes() != source.read_bytes()):
            raise FileExistsError(f"refusing to replace existing archive file: {dest}")
    for source, dest in items:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            continue
        try:
            fd = os.open(dest, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError as error:
            raise FileExistsError(f"concurrent installation at {dest}") from error
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(source.read_bytes())
                handle.flush()
                os.fsync(handle.fileno())
        except BaseException:
            dest.unlink(missing_ok=True)
            raise
    return [dest for _, dest in items]


if __name__ == "__main__":
    for path in install(Path.home()):
        print(path)
    print("Files installed; timer remains disabled. Validate restore before activation.")
