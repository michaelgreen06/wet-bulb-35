# Local processed-hotspot archive runbook (not the website deployment)

Scope: user-level systemd timer and local private `~/.local/share/wetbulb35/forecast-archive/` only. The source is the existing public, processed first-party Top 50 JSON endpoint; no weather-provider or paid API call is made by these scripts. The retired Vercel project is not a dependency. There is no pre-existing archive to snapshot at initial installation; do not replace any existing service, files, or data. Website deployments, DNS, Cloudflare bindings and sprint cron jobs are outside this procedure.

## Preflight, install, and activation gate

Run from this sprint worktree, with user systemd available:

```sh
python3 -m unittest discover -s tests -p 'test_*hotspot*archive*.py' -v
python3 -m unittest discover -s tests -p test_archive_hotspot_snapshot.py -v
systemd-analyze verify ops/hotspot-archive/*.service ops/hotspot-archive/*.timer
systemctl --user is-enabled wetbulb35-hotspot-archive.timer  # expect not-found or disabled
systemctl --user is-active wetbulb35-hotspot-archive.timer   # expect inactive
df -BG "$HOME"  # require at least 10 GiB available
python3 scripts/install-hotspot-archive.py
systemctl --user daemon-reload
systemctl --user cat wetbulb35-hotspot-archive.service wetbulb35-hotspot-archive.timer
```

The installer copies both Python files and both units into stable user-local paths. It refuses conflicting files, can be rerun with identical files, and does **not** create an archive directory or start a timer. The service sets `TMPDIR=%h/.hermes/cache/scratch`; this directory must exist as a real directory before activation, because acquisition fails closed rather than falling back to the system temporary directory. If the service or timer already exists and differs, stop: inspect/backup it before considering replacement. Do not install updates while the timer is running. The service's lock and 3-starts/24h limit constrain duplicate work and retries. The timer runs daily at 09:00 UTC, with a single persistent catch-up when resumed.

Before enabling: perform a scratch-only real snapshot round-trip with the installed scripts, check its source attribution and the complete Top 50 with the restore command below, check actual compressed size and annual estimate (`compressed bytes × 365`), confirm the 2 GiB cap and 10 GiB free floor, and verify the first-party endpoint is still R2-backed and requires no additional weather-provider request. Confirm there are no external storage/database or production website changes. Record the dated scratch result, available disk, archive destination and rollback path. Only then, under the sprint's narrow archive-activation approval:

```sh
systemctl --user enable --now wetbulb35-hotspot-archive.timer
systemctl --user list-timers wetbulb35-hotspot-archive.timer
systemctl --user status wetbulb35-hotspot-archive.service wetbulb35-hotspot-archive.timer
journalctl --user -u wetbulb35-hotspot-archive.service -n 30 --no-pager
```

On each run the ingestion rejects malformed/incomplete provenance or rankings, limits uncompressed input to 1 MiB, writes gzip with an atomic exclusive link, refuses changed duplicates, rejects any aggregate archive above 2 GiB, and checks the local filesystem stays above 10 GiB free. Failed invocations go to the user journal; the timer never invokes an LLM. No automatic deletion is configured: when the cap is reached, it stops writing and requires review, rather than silently discarding history.

## Restore and rollback

Inspect one stored record (substitute its actual path) without touching the live archive:

```sh
gzip -t "$HOME/.local/share/wetbulb35/forecast-archive/YYYY/MM/DD/RUN-WINDOW.json.gz"
python3 -c 'import gzip,json,runpy,sys; a=runpy.run_path(sys.argv[1]); d=json.loads(gzip.decompress(open(sys.argv[2],"rb").read())); a["validate"](d); print(len(d["hotspots"]),d["discovery"]["initialization"],d["method"]["version"],d["validFrom"],d["validTo"])' "$HOME/.local/lib/wetbulb35-archive/archive-hotspot-snapshot.py" "$HOME/.local/share/wetbulb35/forecast-archive/YYYY/MM/DD/RUN-WINDOW.json.gz"
```

Expected: 50 rows, model initialization, method version, 24-hour window. To export a portable JSON copy, run `gzip -dc FILE.json.gz > RESTORED.json` in a separate destination with adequate free disk; validate the restored JSON before using it. Records are plain gzip JSON and require no R2 connection to restore.

Rollback only this archive (not sprint or website):

```sh
systemctl --user disable --now wetbulb35-hotspot-archive.timer
systemctl --user stop wetbulb35-hotspot-archive.service
systemctl --user reset-failed wetbulb35-hotspot-archive.service  # only if loaded; not applicable before the first run
systemctl --user is-active wetbulb35-hotspot-archive.timer  # expect inactive
```

Retain the data by default. Only after reviewing ownership/contents, remove the four installed files listed by the installer and run `systemctl --user daemon-reload`. Never delete the archive directory as part of disabling the timer; back it up and confirm restore before any separate data deletion. To restart after diagnosing a failure, first ensure the service is stopped, check `journalctl --user -u wetbulb35-hotspot-archive.service`, disk and archive health, then `systemctl --user reset-failed wetbulb35-hotspot-archive.service` and `systemctl --user start wetbulb35-hotspot-archive.service`; the exclusive lock and archive identity preserve one stored record per model run/window.
