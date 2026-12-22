# SETU Automated Backup Guide

[Backup design and recovery policy](database-backup.md) | [Performance rollout](redis-postgresql-rollout.md)

The scripts are in `scripts/backup` in the SETU repository. They are prepared for review but have not been installed, scheduled or executed against staging.

## First backup using Git

After the reviewed scripts have been committed and pushed to the repository, check the staging working tree in PuTTY before pulling. If it has server-specific changes or diverged history, stop and resolve them without discarding local configuration. On a clean, up-to-date branch:

```bash
cd /opt/setu/app/SETU
git status --short
git pull --ff-only origin master
bash scripts/backup/setu-backup.sh check
```

The single backup entry point includes its own verification. After preflight, schedule a maintenance window, pause any ongoing AI or upload jobs, ensure no separate clients are connected to the database, and run:

```bash
bash scripts/backup/setu-backup.sh full --maintenance
```

It automatically verifies checksums and archive readability before displaying `LOCAL BACKUP COMPLETE`. No Docker rebuild or PostgreSQL restart is required. To recheck later, run `bash scripts/backup/setu-backup.sh verify /opt/setu/backups/<actual-set>`. Separate restoration tooling remains available for the recovery drill. No frequent schedule is enabled by this command.

## Transfer with PuTTY

On the server in PuTTY, create a dedicated root-only tools directory:

```bash
install -d -m 700 /root/setu-backup-tools
```

On the Windows workstation, run from PowerShell in the SETU repository:

```powershell
& "C:\Program Files\PuTTY\pscp.exe" ".\scripts\backup\*.sh" root@202.21.35.57:/root/setu-backup-tools/
```

Confirm the SSH host fingerprint against your known PuTTY server entry, then enter the root password at the prompt. No password is stored in the command. Back in PuTTY:

```bash
cd /root/setu-backup-tools
sed -i 's/\r$//' ./*.sh
chmod 700 ./*.sh
for f in ./*.sh; do bash -n "$f" || break; done
bash ./setu-backup.sh check
```

There is no need to pull the application repository or rebuild containers. The examples below use repository-relative paths if installed there; with PSCP use `/root/setu-backup-tools/setu-backup.sh`, `/root/setu-backup-tools/setu-verify.sh` and `/root/setu-backup-tools/setu-restore.sh` instead.

## Before deployment

- Run commands on the Linux VM as root. Confirm the existing database is `setu_staging` and its role is `setu_admin`. Defaults match the server previously reported; environment variables `APP_DIR`, `BACKUP_ROOT`, `APP_CONTAINER`, `DB_CONTAINER`, `DB_USER`, `DB_NAME` and `HEALTH_URL` allow server-specific configuration.
- Obtain the three reviewed scripts without replacing production Compose, secrets or local Git changes. Git pull is not required to test a script; the files can be transferred independently by an authorized administrator.
- Confirm this server has Bash, Python 3, Docker, docker-compose, rsync, tar, gzip, curl, Git, Nginx, util-linux and standard GNU utilities. Install missing packages only after approval.
- Check other database writers, background AI jobs, offline uploads, additional containers and storage mounts. Full mode assumes only `setu_app` writes SETU data; it refuses extra application mounts rather than silently omitting them. Extend the inventory for other required mounts or services. Schedule a maintenance window and pause AI processing before taking a coordinated backup.
- Do not store secrets or backup archives in the Git repository. Local sets contain sensitive data and must be transferred with encryption to separate company-controlled storage.

## Step 1: Read-only preflight

```bash
cd /opt/setu/app/SETU
bash scripts/backup/setu-backup.sh check
```

Review the detected upload mount, database list, disk capacity and running containers. No service stop, database change or backup is performed in check mode.

## Step 2: Online database backup

```bash
time nice -n 10 ionice -c2 -n7 bash scripts/backup/setu-backup.sh database
```

This creates one custom-format, low-compression, single-process dump of the application database, validates its archive listing and creates SHA-256 checksums. The script does not stop any container, does not change database parameters and uses a five-second database lock wait limit. It rejects concurrent backup attempts using a file lock. A local backup path is printed only after successful verification. Failed sets have a `.partial-` prefix and are never treated as valid.

Watch `docker stats`, API response latency, `vmstat 1` and available disk space during this trial. Record actual duration, compressed size and performance. Avoid overlap with deployment migrations, report batches, AI jobs or other backup jobs.

## Step 3: Full coordinated backup

After reviewing the online dump and obtaining approval for downtime:

```bash
cd /opt/setu/app/SETU
bash scripts/backup/setu-backup.sh full --maintenance
```

Before stopping the application, the script captures the actual Compose configuration, running image IDs, host and DB configuration, source including local changes, exact Docker images and a preliminary upload copy. It then stops only the existing SETU app container, leaves PostgreSQL running, dumps all connectable non-template databases and cluster globals, reconciles the uploaded files into the newly created backup directory and exports the app's container filesystem to preserve files outside the known mount. It restarts the same container and checks the existing DB-aware health endpoint. It does not rebuild, remove, replace or prune containers or volumes. If a command fails after the stop, the exit trap attempts to restart the app. A forced kill or power failure may bypass the trap; always check service health after interruption.

This mode is not zero downtime. The maintenance duration depends on all DB dumps, final file reconciliation and the container export; large file sets can take longer. Verify the script's output and avoid using full mode hourly. A separate VM snapshot and external settings inventory are still required for complete host disaster recovery. The app container export is a recovery artifact, not a substitute for its image or mounted storage.

## Step 4: Integrity check

Use the exact directory printed by the script:

```bash
bash scripts/backup/setu-verify.sh /opt/setu/backups/full-REPLACE-WITH-ACTUAL-SET
```

The verifier checks all listed SHA-256 checksums, database manifest, dump listing, archive integrity and required full-set artifacts. It does not mutate live data. Retain the printed verification outcome.

## Step 5: Remote encrypted copy

### One-time encrypted export and PuTTY transfer

For the completed full backup on Purvankara-VM3, run on the server:

```bash
cd /opt/setu/app/SETU
B=/opt/setu/backups/full-20261222T174125Z-5WN25K
bash scripts/backup/setu-backup.sh verify "$B"
command -v gpg
bash scripts/backup/setu-export-encrypted.sh "$B"
```

The export asks for a passphrase through GnuPG. Use a unique strong passphrase and save it in the company-approved vault. This adds a separate encrypted archive and checksum; it does not change live data. If GnuPG is unavailable, arrange installation with the administrator. Run off-peak and ensure enough free space. Do not transfer the unencrypted backup.

On the Windows workstation, from PowerShell, select an approved off-server location (example below is a company-controlled local disk; replace with the actual approved path):

```powershell
$dest = "C:\SETU-Recovery"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
& "C:\Program Files\PuTTY\pscp.exe" root@202.21.35.57:/opt/setu/backups/full-20261222T174125Z-5WN25K.tar.gpg $dest
& "C:\Program Files\PuTTY\pscp.exe" root@202.21.35.57:/opt/setu/backups/full-20261222T174125Z-5WN25K.tar.gpg.sha256 $dest
$archive = Join-Path $dest "full-20261222T174125Z-5WN25K.tar.gpg"
$expected = ((Get-Content "$archive.sha256" -Raw) -split '\s+')[0]
$actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash
if ($actual -ne $expected) { throw "Backup checksum mismatch" }
"Encrypted copy checksum verified"
```

Compare the SSH host fingerprint to the trusted saved server fingerprint. Keep the encrypted archive and checksum on separate approved storage with access controls and retention, not just a workstation if the organization requires a dedicated backup repository. On a separate recovery host, verify the checksum and test decryption into a fresh private directory using `gpg --decrypt` followed by `tar`. A successful copy alone does not prove recoverability.

### Long-term encrypted repository

The local copy is not disaster protection. Use the approved corporate backup destination. Recommended for growth: an encrypted deduplicating repository such as Restic, with a securely stored password file and separately managed storage credentials. The destination and authentication must be configured and tested by the administrator before scheduling uploads. Example after Restic and an authorized repository are already provisioned:

```bash
export RESTIC_REPOSITORY='REPLACE_WITH_APPROVED_REPOSITORY'
export RESTIC_PASSWORD_FILE='/root/.config/setu-backup/restic-password'
restic backup /opt/setu/backups/full-REPLACE-WITH-ACTUAL-SET --tag setu-full
restic snapshots --tag setu-full
restic check
```

Do not paste the repository password or credentials into chat or a command that will enter shell history. Encrypt backup data at rest and restrict access. Verify remote restoration, not just upload completion. No remote upload, pruning or deletion is automatically configured by the provided scripts.

## Step 6: Restore drill, never on the original database

Prefer a separate Linux recovery VM. Retrieve a trusted full backup directory there, including all files listed in SHA256SUMS, then run:

```bash
cd /opt/setu/app/SETU
ALLOW_IMAGE_LOAD=yes bash scripts/backup/setu-restore.sh --isolated /path/to/full-backup
```

The script verifies the set, creates a unique recovery directory and a uniquely named PostgreSQL container/volume using the exact recorded database image. PostgreSQL has no network or published port, a temporary bootstrap role and limited CPU/memory. It restores the captured global roles and databases there. The backup must originate from a trusted server; SQL dumps execute SQL. It extracts source, uploaded files and host settings into the separate recovery directory, not their original production locations. The container filesystem archive is available for inspecting extra files. It never accepts a production target, modifies existing containers, replaces host settings, automatically starts the restored application, or removes an existing database.

For the first drill on the existing VM (off-peak only), omit ALLOW_IMAGE_LOAD so the original image is used without touching image tags:

```bash
cd /opt/setu/app/SETU
bash scripts/backup/setu-restore.sh --isolated /opt/setu/backups/full-20261222T174125Z-5WN25K
```

Use the printed recovery directory and exact recovery container name. Read the generated `*.verify.txt` files and `uploads-verify.txt` (empty means no differing file contents). Stop only the named recovery container using the command printed at the end. Check `docker ps` and `curl -4 --max-time 15 http://127.0.0.1:3000/api/health` to confirm staging remains healthy. Recovery uses additional disk, CPU and RAM, so do not run concurrently with production load testing or large AI jobs. A full user-facing application recovery test still needs the isolated application environment.

Review database verification outputs, role/ownership configuration and critical record/file counts. Validate application behavior on the isolated recovery environment with outgoing mail, notifications, external integrations and migrations disabled. Review original Postgres parameter files, Nginx and other host configuration before applying any settings to a replacement VM. Only after sign-off should an authorized administrator plan a production cutover; a restore to a previous timestamp necessarily discards changes after that timestamp unless they are recovered separately. An hourly database-only dump is not a coordinated full restore point.

## Step 7: Schedule after successful trial

Do not install a cron schedule until the backup and recovery drill have been approved. The initial recommendation is hourly DB dumps (low-priority), daily off-peak coordinated backups, and periodic archived server configuration/VM snapshots. To activate just the hourly DB schedule, after review, use `crontab -e` as root:

```cron
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 * * * * nice -n 10 ionice -c2 -n7 /bin/bash /opt/setu/app/SETU/scripts/backup/setu-backup.sh database >> /var/log/setu-backup.log 2>&1
```

Keep full backups manual pending agreement on downtime and measured duration. Configure log rotation, retention and alerting before leaving any automated schedule unattended. The scripts deliberately do not automatically delete older backup sets; retention must only remove verified off-server sets. The lock avoids overlap, and a skipped attempt exits with code 75. Monitor success, failures and skipped backups.

## Performance and growth

The 140 MB database is small today; actual compressed size and dump duration must be measured. Hourly logical dumps usually permit normal reads/writes, but they consume CPU, disk I/O, and a connection, and may compete with exclusive DDL locks. Low priority is best-effort, not a hard resource guarantee. Avoid parallel dump on the 4-vCPU VM. Host ionice does not automatically control all container or PostgreSQL-server I/O.

As the database and file stores grow, replace frequent full logical copies with a maintained PostgreSQL base-backup/WAL-archiving strategy (including tested point-in-time recovery) and versioned, incremental file backups using a deduplicating tool. Coordinate database and attachment recovery points; WAL alone does not recreate missing photos/documents. Retain periodic logical dumps for portability. Use cloud/host snapshots only with a verified consistency/recovery procedure. Move large backup work off the primary VM when possible, and monitor backup duration, storage utilization, I/O wait, application p95 latency and WAL archive health.

References: [PostgreSQL logical backups](https://www.postgresql.org/docs/15/app-pgdump.html), [PostgreSQL point-in-time recovery](https://www.postgresql.org/docs/15/continuous-archiving.html), [Restic recovery](https://restic.readthedocs.io/en/stable/050_restore.html).
