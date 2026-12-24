# Encrypted backup and restore runbook

This runbook uses generic paths and synthetic accounts only. Keep real hostnames, share names, passphrases, and private configuration out of git, issues, pull requests, and logs.

The family service stores household data in five directories: `/data`, `/originals`, `/manifests`, `/captures`, and `/config`. Encrypted archives go to a separate target such as `/backups/kitchen`. The long-running service should not mount that backup target.

## Passphrase

The operator supplies the backup passphrase out of band. It must be at least 12 characters.

Use one of:

- `KITCHEN_BACKUP_PASSPHRASE` in the process environment for that command only
- `KITCHEN_BACKUP_PASSPHRASE_FILE` pointing at an absolute path whose file is readable only by the operator

Do not put the passphrase on the command line, in git, next to the archives, or in the status file. Do not set both variables at once.

A synthetic test value such as `synthetic-backup-passphrase` is only for offline proofs. Do not reuse it for a real backup.

## Stop the service

Stop the service before a backup so SQLite is closed and no recognition lease is active. The scheduled runner calls the same backup checks as `family/backup.js`. A process that still has the database, wal, or shm file open or memory-mapped counts as a holder, including a mapping that remains after the descriptor is closed. A non-root run is refused unless `--service-stopped` is passed after a real stop. Re-run with `sudo` on the host, or stop the service and pass `--service-stopped` only after it has stopped.

## One scheduled backup

```sh
export KITCHEN_BACKUP_PASSPHRASE_FILE=/private/backup.pass
node family/backup-schedule.js once \
  --data /data \
  --originals /originals \
  --manifests /manifests \
  --captures /captures \
  --config /config \
  --target /backups/kitchen \
  --retain 7 \
  --service-stopped
```

The runner:

1. Takes an exclusive lock at `/backups/kitchen/backup.lock` so a second run cannot write at the same time
2. Writes a new `kitchen-YYYYMMDDTHHMMSSmmmZ.hckb` archive through a `.partial` file and an atomic rename
3. Keeps the newest `--retain` archives and deletes older matching archives
4. Writes `/backups/kitchen/backup-status.json` with pass or fail, timestamps, retention count, and a sanitized error summary

`watch` repeats the same run on `--interval-ms` (default 24 hours). A host scheduler can also invoke `once` on its own interval.

## Status

```sh
node family/backup-schedule.js status --target /backups/kitchen
```

Unauthenticated `GET /health` returns only `{"ok":true}`. An admin session can read `GET /admin/backup-status` after the private service config sets `backupStatusFile` to the absolute status path. That response includes last-backup time, pass/fail/stale/never, retention count, and a sanitized error. It does not include the passphrase or filesystem paths.

## Restore drill

From a clean checkout, with Node 24:

```sh
npm ci --omit=dev --ignore-scripts --prefix family
KITCHEN_BACKUP_PASSPHRASE=synthetic-backup-passphrase node family/prove-restore.js
```

The proof seeds synthetic households, stops the service, runs the scheduled backup runner, restores that archive into empty directories, and checks counts, hashes, originals, captures, and household isolation.

## Manual restore

Restore only into empty directories.

1. Stop the service.
2. Move the current `/data`, `/originals`, `/manifests`, `/captures`, and `/config` directories aside. Keep that copy until the restore is verified.
3. Create five empty directories.
4. Run:

```sh
export KITCHEN_BACKUP_PASSPHRASE_FILE=/private/backup.pass
node family/backup.js restore \
  --data /data \
  --originals /originals \
  --manifests /manifests \
  --captures /captures \
  --config /config \
  --archive /backups/kitchen/kitchen-YYYYMMDDTHHMMSSmmmZ.hckb
```

5. Compare the restore JSON counts and hashes with the inventory saved beside the archive.
6. Start the service. Confirm one household plan and confirm another household cannot read it.

A wrong passphrase leaves the empty directories empty. If ownership check fails after files are restored, do not retry restore. Run the printed `chown` command, then `node family/backup.js verify-owner` with the same five paths.

## Pre/post-upgrade guard

Stop the service, take the encrypted backup, then record a non-PII baseline before starting the new revision. A plain copy of `kitchen.sqlite` is enough for the guard. An encrypted `.hckb` archive also works when the backup passphrase is in the environment.

```sh
node family/upgrade-guard.js pre \
  --database /data/kitchen.sqlite \
  --backup /backups/kitchen/kitchen-pre.sqlite \
  --manifest /backups/kitchen/upgrade-baseline.json
```

After the upgraded process starts:

```sh
node family/upgrade-guard.js post \
  --database /data/kitchen.sqlite \
  --backup /backups/kitchen/kitchen-pre.sqlite \
  --manifest /backups/kitchen/upgrade-baseline.json
```

The baseline JSON holds the backup path, size, SHA-256 digest, table counts, and hashed key fingerprints. It does not hold emails, names, phone numbers, tokens, or session secrets. Keep it next to the backup, outside git. If `post` exits non-zero, follow the printed rollback steps and restore the verified pre-upgrade backup. The container upgrade sequence is in [docs/synology-family-service.md](synology-family-service.md).

## Rollback

If a restore is wrong, stop the service, move the failed restore aside, put the preserved directories back, and start the service again. Keep at least one verified encrypted archive until the replacement is proven.
