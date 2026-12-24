# Private family service on Synology

> **Deferred for the desktop pilot.** [Owner decision and priorities](https://github.com/mna42603/haven-creek-kitchen/issues/19). Do not provision, change or deploy NAS, LAN, Tailscale, SMTP or wedding services. There is no automatic restart date. Use the [desktop handoff](https://github.com/mna42603/haven-creek-kitchen/issues/38) instead.

Offline runbook for the Haven Creek family service on a Synology NAS on DSM 7.2 with Container Manager. Tested resource caps are 1 CPU and 512 MB. The public cookbook on GitHub Pages stays separate. This document does not install or change a NAS.

Do not install or change the NAS before Friday 18 Dec 2026. Another event uses the same NAS on Thursday 17 Dec 2026. After that date, any NAS change needs the owner's approval. No production cutover is authorized by this runbook.

## What the container is

`family/compose.yaml` starts one service on a bridge network. It is not host networking and not privileged. It drops all capabilities, runs read-only as a non-root user, restarts unless stopped, and limits itself to 1 CPU and 512 MB so other containers keep the rest of the NAS.

The published port defaults to `127.0.0.1:3080` and is set with `KITCHEN_PUBLISH`. Do not use host ports 80, 443, 5000, or 5001. DSM and other services already use those. Inside the container the process listens on 3080 because the container has its own network namespace. That is not a host bind on 3080 unless `KITCHEN_PUBLISH` says so.

Persistent directories:

| Mount | Contents |
|---|---|
| `/data` | `kitchen.sqlite` (membership, plans, credits, drafts) |
| `/originals` | extra immutable files kept outside the web root |
| `/manifests` | checksum manifests for those files |
| `/captures` | capture originals, including `*.part` files, outside the site |
| `/run/secrets/kitchen.json` | private configuration, read-only, not in git |

`KITCHEN_DATA_VOLUME`, `KITCHEN_ORIGINALS_VOLUME`, `KITCHEN_MANIFESTS_VOLUME`, and `KITCHEN_CAPTURE_VOLUME` may be named volumes or absolute bind paths such as `/volume1/<share>/kitchen-data`. The image is `haven-creek-kitchen:${KITCHEN_IMAGE_REV:-1}`.

The image copies `family/captures/` so the capture modules are present after that directory lands. Until then the directory is only a placeholder, and the service still starts. Either this change or the storage change can merge first. After both are on the same branch, keep this Dockerfile's `COPY family/captures/ ./captures/` line and this `/captures` mount.

Capture storage and the worker stay off unless the private config says otherwise. Omit `captureDirectory` and `workerToken`. The startup log then says `kitchen-captures off` and `kitchen-worker off`. To enable storage later, set `captureDirectory` to `/captures` in that private file only. To enable the worker later, add a `workerToken` of at least 32 random bytes in that same file and on the worker, then restart. Do not put the token in git, compose, or the image. Removing it and restarting revokes the worker. The agreed lease and result contract, including a 3 MiB result JSON limit and heartbeat `ttlMs`, is recorded at https://github.com/mna42603/haven-creek-kitchen/issues/21#issuecomment-7712902781.

The service is published on loopback only. How a desktop worker reaches that port (a private proxy listener or a tunnel) is not decided. Agree the route and its TLS origin on #21 and #23 with the owner before enabling the worker. That agreement is not a NAS change, and no NAS change happens before Friday 18 Dec 2026.

The image is pinned to the `node:24-bookworm-slim` manifest list digest in `family/Dockerfile`, which includes linux/amd64. The container user defaults to UID/GID 1000. Override both the image build and the compose user together with `KITCHEN_UID` and `KITCHEN_GID` so they match the share owner. The running container cannot change ownership itself.

Sign-in mail uses the SMTP settings in the private config. `smtp.transport: "log"` exists only for the offline tests and writes codes to a local file. Do not use it on the NAS. The startup log says `kitchen-mail smtp` for a real account and `kitchen-mail log` for the test transport. Stop the service if the NAS log says `kitchen-mail log`.

## Facts the owner must provide

Collect these before any install. Do not put the values in git, issues, pull requests, or this file.

| Fact | Why it is required |
|---|---|
| Free capacity on the target volume, in bytes, after the other shares | The database, capture files, and backups all live here. A capture holds at most eight originals of 12 MiB each. |
| Volume and share that will hold the service | Bind paths stay on that share. Use a placeholder such as `/volume1/<share>` until the owner names it privately. |
| UID and GID that own the share | They must match `KITCHEN_UID` and `KITCHEN_GID`. Named volumes inherit the image directory owner. Bind mounts do not. |
| Whether the share is encrypted at rest, and who unlocks it | A locked share makes the container look healthy while writes fail. |
| HTTPS certificate source and the reverse-proxy application | The service expects a dedicated HTTPS origin. The proxy must forward the original Host header, disable caching, and disable access-log body capture. |
| Reverse-proxy body size, timeout, and rate limits | Original uploads are 12 MiB per file and result JSON is 3 MiB. The proxy must not cache `/pin` or `/verify`, and should rate-limit those paths per client. Keep `/internal/jobs/` on the private network. |
| Free loopback host port | Default `127.0.0.1:3080`. It must not be 80, 443, 5000, or 5001, and it must not collide with another container. |
| SMTP reachability from the NAS: host, port, and TLS mode | The process checks SMTP at startup. No mailbox password belongs in git. Use a dedicated mailbox. |
| First owner account: display name and email, held privately, and whether that person is the only admin | The first member of the first household is the owner. Admin still requires the matching configured id and email. |
| Backup target share, free space, and who holds the backup passphrase | The passphrase is at least 12 characters, lives only in the operator's environment, and is not written next to the backup. |
| Container Manager compose version and installed memory | Tested caps are 1 CPU and 512 MB on DSM 7.2 so the service can share the NAS. |
| Outbound firewall for the SMTP port | The container needs no inbound port of its own. Only the proxy on the NAS connects to the loopback port. |
| NAS clock timezone | PIN expiry and lease expiry are based on that clock. |
| How many encrypted backups to keep, and whether deleting originals is allowed | Restore checks every checksum before the new volume is trusted. |
| Confirmation that unrelated containers, GitHub Pages, and the 17 Dec event workload stay untouched | `docker compose down` must not use the volumes flag. Do not restart other projects. |

## Install

1. On a machine other than the NAS, run the offline proof in [Rerun the proof](#rerun-the-proof). Do this before copying anything to the NAS.
2. After Friday 18 Dec 2026, and only with the owner's approval, copy a clean checkout to the NAS. Leave the private config outside the checkout.
3. Create the data, originals, manifests, captures, and backup directories on the share. `chown` them to the container UID/GID. `chmod 700` the directories. `chmod 600` the config file.
4. Write the private config from [family/README.md](../family/README.md) with `database` set to `/data/kitchen.sqlite` and `port` set to `3080`. Do not add `captureDirectory` or `workerToken`. Start with one admin who is the only member of the first household. Use real SMTP settings, not the log transport. Addresses in the example file are placeholders.
5. From the checkout root:

```sh
export KITCHEN_CONFIG=/volume1/<share>/kitchen-private/kitchen.json
export KITCHEN_UID=1000
export KITCHEN_GID=1000
export KITCHEN_PUBLISH=127.0.0.1:3080
export KITCHEN_IMAGE_REV=1
docker compose -f family/compose.yaml up -d --build
docker compose -f family/compose.yaml ps
docker compose -f family/compose.yaml logs --tail 30 kitchen
```

6. Point the NAS reverse proxy at `127.0.0.1` and the published port. Preserve the Host header. Do not expose the container port on the LAN.
7. Confirm the log contains `kitchen-mail smtp`, `kitchen-captures off`, `kitchen-worker off`, and `kitchen-listening 3080`, and that the container health check is healthy. The check requests the sign-in page inside the container.

## First owner setup

Open the HTTPS origin. The first configured member requests a PIN. The code expires after ten minutes or five attempts. A session lasts twelve hours. Restarting the container clears sessions and outstanding codes. Membership and plans stay in `/data`.

Confirm delivery to that one mailbox before adding anyone else. Adding a person does not send mail. The owner adds members only inside their own household. Removal revokes sessions and outstanding codes. Household plans are not readable by another household. Original files are not served from the web root.

## Backup

Stop the service before a backup. `docker compose -f family/compose.yaml stop` ends leasing and closes SQLite. The backup refuses immediately unless it is running as root. Run it with `sudo` on the host so it can read every process's file descriptors, including each thread's own table at `/proc/<pid>/task/<tid>/fd`, and every remaining mapping at `/proc/<pid>/map_files`. A process that only has the database, wal, or shm file memory-mapped, with no open descriptor, still counts as a holder. If `map_files` is absent or cannot be read, the check falls back to `/proc/<pid>/maps`. A non-root run is refused before it looks at `/proc`, because a restricted `/proc` can hide other users' processes and look falsely quiet. The refusal asks the operator to re-run with `sudo`, or to stop the service and pass `--service-stopped` only after it has stopped. The live check compares device and inode of open descriptors and mapped files with the database, its wal file, and its shm file, so a container path such as `/data/kitchen.sqlite` is still detected from the host. If any descriptor directory, mapping directory, or link cannot be read, the command exits non-zero. It does not try to decide which processes could open the file. Otherwise stop the service and pass `--service-stopped` only on `backup`, and only after that stop has finished; other commands reject the flag. It records the operator's assertion and does not inspect descriptors. A one-off container cannot see another container's processes. Stop the service on the host and run this check as root there. Unknown flags are rejected. The command checkpoints and copies that closed database. The archive includes the database, originals, manifests, the capture directory (including partial uploads), and the private config. The format is `HCKB`, version 1, scrypt (N=16384, r=8, p=1) and AES-256-GCM. A wrong passphrase fails authentication and does not write into the destination.

Take a backup before every upgrade. Choose a new file name each time. Do not reuse a name. The command refuses to overwrite.

```sh
export KITCHEN_BACKUP_PASSPHRASE
sudo --preserve-env=KITCHEN_BACKUP_PASSPHRASE node family/backup.js backup \
  --data /volume1/<share>/kitchen-data \
  --originals /volume1/<share>/kitchen-originals \
  --manifests /volume1/<share>/kitchen-manifests \
  --captures /volume1/<share>/kitchen-captures \
  --config /volume1/<share>/kitchen-private \
  --out /volume1/<share>/kitchen-backups/kitchen-YYYYMMDDTHHMMSSZ.hckb
sudo chown "$(id -u):$(id -g)" /volume1/<share>/kitchen-backups/kitchen-YYYYMMDDTHHMMSSZ.hckb
node family/backup.js inventory \
  --data /volume1/<share>/kitchen-data \
  --originals /volume1/<share>/kitchen-originals \
  --manifests /volume1/<share>/kitchen-manifests \
  --captures /volume1/<share>/kitchen-captures \
  --config /volume1/<share>/kitchen-private
```

Keep the inventory JSON with the archive, outside git. It has counts and SHA-256 hashes, not the file contents. For named volumes, mount those volumes and the config directory into a one-off container and run the same command with the in-container paths `/data`, `/originals`, `/manifests`, `/captures`, and a read-only mount of the config directory. Do not add the backup share to the long-running service.

`chmod 600` the `.hckb` file. The passphrase stays in the operator's environment for that shell only.

## Restore

Restore only into empty directories. The command refuses a directory that already contains a file, so it cannot merge over a live volume.

1. `docker compose -f family/compose.yaml stop`. Do not use `down -v`.
2. Move the current data, originals, manifests, captures, and config directory aside. They are the rollback copy if the restore is wrong. Keep partial capture files with that copy.
3. Create five empty directories and `chown` them to the container UID/GID.
4. Run `node family/backup.js restore` with `--archive` and the five empty paths. Set `KITCHEN_UID` and `KITCHEN_GID` to the container user (1000:1000 unless the image was built with other ids). The command prints `chown -R <uid>:<gid>` for the five paths. Run as that user, or as root, and it checks the ownership. Otherwise it exits non-zero and prints the same command. Restore writes each file mode 0600. It also needs free space in the system temporary directory of about twice the archive size while it decrypts and checks the copy, and it removes those temporary files before it returns.
5. If the ownership check fails, the files are already restored. Do not retry restore; a second restore stops because the directories are not empty. Run the printed `chown -R` command, then re-run `node family/backup.js verify-owner` with the same five paths. The container cannot read a database owned by another user.
6. Compare the restore JSON to the inventory saved with the backup. Counts and hashes must match, including every capture file and the schema hash.
7. If the restored config's `database` path does not match the new mount, edit that private file before start. A same-path restore needs no edit.
8. Start the image that matches the backup. Confirm a household plan and confirm another household cannot read it.

A failed passphrase check leaves the empty directories empty.

## Upgrade

1. Take an encrypted backup and save the inventory.
2. Copy `/data/kitchen.sqlite` to a plain backup file, or keep the `.hckb` archive from step 1. Run the pre-upgrade guard and keep the baseline JSON outside git:

```sh
node family/upgrade-guard.js pre \
  --database /volume1/<share>/kitchen-data/kitchen.sqlite \
  --backup /volume1/<share>/kitchen-backups/kitchen-pre.sqlite \
  --manifest /volume1/<share>/kitchen-backups/upgrade-baseline.json
```

   For an encrypted archive, set `KITCHEN_BACKUP_PASSPHRASE_FILE` and pass that `.hckb` path as `--backup`. The guard checks that the backup exists, is non-empty, and matches SHA-256. A plain `.sqlite` backup also runs `PRAGMA integrity_check`. An encrypted archive does the same decrypt and integrity check when the passphrase is present. The baseline stores backup size, digest, per-table counts, and hashed key fingerprints only.

3. Tag the running image so rollback still has it:

```sh
docker image tag haven-creek-kitchen:${KITCHEN_IMAGE_REV:-1} haven-creek-kitchen:previous
```

4. Build the new revision with `KITCHEN_IMAGE_REV` set to the new value and `docker compose -f family/compose.yaml up -d --build`.
5. After the upgraded container starts, run the post-upgrade guard against the same database, backup, and manifest:

```sh
node family/upgrade-guard.js post \
  --database /volume1/<share>/kitchen-data/kitchen.sqlite \
  --backup /volume1/<share>/kitchen-backups/kitchen-pre.sqlite \
  --manifest /volume1/<share>/kitchen-backups/upgrade-baseline.json
```

   Exit 0 means the live database passed `PRAGMA integrity_check`, the backup digest still matches, no tracked user-data table shrank, and every pre-upgrade member, recipe, capture, draft, and setting fingerprint is still present. A non-zero exit prints the exact diff and rollback steps that restore the verified pre-upgrade backup. Production restart clears the `sessions` table; a full session clear is reported and is not treated as a data wipe. A partial session loss still fails.

6. Confirm health, `kitchen-mail smtp`, and the saved inventory counts. Do not delete `haven-creek-kitchen:previous`.

## Rollback

Use this when the new image misbehaves and the data format is still compatible.

1. Stop leasing, then `docker compose -f family/compose.yaml stop`. This drops in-memory sessions. Pending capture files, including partial uploads, stay on `/captures`. Do not delete them to roll back.
2. Set `KITCHEN_IMAGE_REV` to the previous tag, or run `haven-creek-kitchen:previous` with the same volume mounts. Do not remove the volumes. Leave `workerToken` unset unless the owner has already enabled the worker in the private config.
3. Start that image. Compare inventory counts and hashes with the pre-upgrade inventory. Household plans, capture-file hashes, and original-file hashes must match. The log should show `kitchen-worker off` when the token is absent. A heartbeat, when the worker is enabled, renews the five-minute lease and returns `expires` and `ttlMs`.
4. If the new image changed the database in a way the previous image cannot read, stop it, move the volume aside, restore the pre-upgrade encrypted backup into empty directories, and start the previous image again.

The offline test `rollback to the previous image leaves household data intact` seeds data on image revision 2 and reads it back on revision 1.

## Uninstall

1. `docker compose -f family/compose.yaml stop`.
2. Remove the project with `docker compose -f family/compose.yaml down`. Do not pass `--volumes` unless the owner has a tested backup and has approved deletion.
3. Remove the reverse-proxy rule for this origin.
4. Leave the backup files and the passphrase with the owner.
5. Do not remove other containers, shares, or the public site.

## Rerun the proof

From a clean checkout, with Node 24:

```sh
npm ci --omit=dev --ignore-scripts --prefix family
node --test family/test.js family/staging.test.js family/upgrade-guard.test.js
KITCHEN_BACKUP_PASSPHRASE=synthetic-backup-passphrase node family/prove-restore.js
```

The passphrase above is a synthetic test value. Do not reuse it for a real backup. `prove-restore.js` copies a clean checkout, installs from the lockfile, seeds synthetic households through the local log transport, writes a synthetic original, runs the scheduled encrypted backup runner, restores that archive into empty directories, and checks counts and hashes. It does not open a network SMTP connection. The repeatable operator steps are in [docs/backup-restore-runbook.md](backup-restore-runbook.md).

No step in this runbook sends external mail, contacts a NAS, or starts a recognition worker.
