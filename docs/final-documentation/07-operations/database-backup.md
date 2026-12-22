# Server Backup and Disaster Recovery

[Back to Index](../README.md) | [Server Deployment](server-deployment.md) | [Redis and PostgreSQL Rollout](redis-postgresql-rollout.md)

For the prepared scripts and step-by-step Linux instructions, use the [Automated Backup Guide](automated-backup-guide.md).

Status: proposed operations plan; commands have not been executed on staging.

## Recovery objectives

Protect the SETU staging deployment, including its database, attachments, application version, credentials and host settings. The reported VM has 4 vCPUs, approximately 8 GiB RAM, 1 TB disk and a 140 MB PostgreSQL database. Storage consumption and recovery time must be measured, especially for uploaded files.

| Objective | Initial proposed target |
| --- | --- |
| Routine recovery point objective (RPO) | At most 24 hours after a successful coordinated daily backup |
| Improved database RPO | 1 hour with more frequent dumps; 5-15 minutes after verified WAL archiving |
| Full application RPO | Limited by the oldest recoverable matching database and file snapshot |
| Recovery time objective (RTO) | 2-4 hours, subject to a measured full restore drill |
| Before infrastructure changes | Fresh coordinated backup and verified recovery path |

Logical database dumps are consistent at their own snapshot time even during concurrent writes. Uploaded files are independent of that snapshot. Copying the two while users are uploading or deleting documents cannot guarantee that they match. The first backup before Redis must therefore be coordinated during an approved maintenance window.

## 1. What must be backed up

| Category | Contents | Method |
| --- | --- | --- |
| PostgreSQL | All application records, workflow history, permissions, vendor grants, settings, migration history, mappings and audit logs | Custom-format logical dump of each application database |
| PostgreSQL globals | Database roles, grants, tablespaces | `pg_dumpall --globals-only` using a sufficiently privileged role |
| PostgreSQL settings | Version, extensions, active parameters, configuration files, overrides and actual data-volume name | SQL inventory and copies of configuration files; no live raw data-directory archive |
| Uploads | Snag photos, clearance evidence, EHS documents, drawings, APKs, signatures/files and other attachments | Archive the actual host bind mount and any additional persistent mounts |
| Application | Full deployed source, Git state, local server changes, lockfiles, Dockerfiles and deployment scripts | Secure source archive; Git bundle if needed; exact running application image |
| Runtime configuration | Compose files, override files, environment files, JWT secrets, Firebase credentials and externally managed secrets | Encrypted configuration archive, restricted access |
| Linux and proxy | Nginx, TLS certificates, Docker daemon configuration, systemd services, root/user cron jobs, firewall, network, mount and package configuration | Host settings archive plus explicit inventories |
| Entire VM | Operating system, boot configuration, installed software and disk layout | Provider-managed image/snapshot; coordinate with database backup |
| Remote integrations | External DNS, cloud storage, external secret stores, firewall/security group rules and external services | Export configuration separately where applicable |

The repository's default Compose configuration mounts `./backend/uploads` to `/usr/src/app/uploads` and uses a named PostgreSQL data volume. Production may differ; use live Docker inspection rather than assuming the repository defaults. Some older upload controllers use paths relative to the container working directory, so also inspect container changes and all mounts before declaring a backup complete.

## 2. Backup storage and security

- Local working directory: `/opt/setu/backups`, outside the application repository, root-only.
- Keep a second encrypted copy on separate company-controlled infrastructure. A local backup on the same 1 TB disk is not protection against VM or disk loss.
- Keep at least one immutable or offline copy. Use the 3-2-1 approach: three copies, two separate storage types or systems, one off-site.
- Use independently recoverable encryption keys in the company secret vault. Never put backup archives, credentials or resolved Compose configuration in Git or chat.
- Proposed retention: daily sets for 14 days, weekly sets for 8 weeks, monthly sets for 12 months, plus pre-release backups until the release is accepted. Check storage usage before applying retention; delete only verified older sets after the off-site copy is confirmed.
- Limit backup I/O and compression during working hours. Measure elapsed time and free storage.

## 3. First coordinated backup runbook

These are server-side Bash commands for the reported deployment. Do not run them on the Windows workstation. Run commands in order as root, during an approved maintenance window for step 3C. Stop on any unexpected result. Do not paste the generated secret-bearing files into chat.

### A. Discover actual configuration (read-only)

```bash
cd /opt/setu/app/SETU
docker-compose -f docker-compose.yml ps
docker inspect setu_app setu_postgres --format '{{.Name}} {{json .Mounts}}'
docker inspect setu_app --format '{{.Config.WorkingDir}} {{.Image}}'
docker diff setu_app
docker exec setu_postgres psql -U setu_admin -d setu_staging -Atc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname;"
du -sh /opt/setu/app/SETU/backend/uploads
df -h /opt/setu
```

Check actual container names, database names, additional volumes, symlinks/external storage, configuration paths and space. Back up any additional business databases similarly. If the PostgreSQL role cannot dump globals, arrange appropriate backup credentials; do not silently omit globals. Confirm there are no external writers or independent scheduled jobs that can change database/file state during the coordinated backup.

### B. Create a protected backup set and capture configuration

```bash
umask 077
set -euo pipefail
cd /opt/setu/app/SETU
install -d -m 700 /opt/setu/backups
B="/opt/setu/backups/setu_$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -m 700 "$B"
docker inspect setu_app setu_postgres > "$B/containers.json"
docker-compose -f docker-compose.yml config > "$B/compose-resolved.yml"
git rev-parse HEAD > "$B/git-revision.txt"
git status --porcelain > "$B/git-status.txt"
git diff HEAD > "$B/local-changes.patch"
docker version > "$B/docker-version.txt"
docker-compose version > "$B/compose-version.txt"
dpkg-query -W > "$B/packages.txt"
lsblk -f > "$B/disks.txt"
findmnt > "$B/mounts.txt"
ip addr > "$B/network.txt"
ip route > "$B/routes.txt"
systemctl list-unit-files > "$B/services.txt"
systemctl list-timers --all > "$B/timers.txt"
if command -v ufw >/dev/null; then ufw status verbose > "$B/firewall.txt"; fi
iptables-save > "$B/iptables.txt"
nginx -T > "$B/nginx-config.txt" 2>&1
tar -C / -czf "$B/host-settings.tar.gz" etc var/spool/cron
docker exec setu_postgres psql -U setu_admin -d setu_staging -X -P pager=off -c "SELECT name, setting, unit, source, pending_restart FROM pg_settings ORDER BY name" > "$B/postgres-settings.txt"
docker exec setu_postgres psql -U setu_admin -d setu_staging -X -c "SELECT version(); SELECT extname,extversion FROM pg_extension ORDER BY extname;" > "$B/postgres-version-extensions.txt"
PG_CONF="$(docker exec setu_postgres psql -U setu_admin -d setu_staging -Atc 'SHOW config_file;')"
PG_HBA="$(docker exec setu_postgres psql -U setu_admin -d setu_staging -Atc 'SHOW hba_file;')"
PG_DATA="$(docker exec setu_postgres psql -U setu_admin -d setu_staging -Atc 'SHOW data_directory;')"
mkdir -m 700 "$B/postgres-config"
docker cp "setu_postgres:$PG_CONF" "$B/postgres-config/postgresql.conf"
docker cp "setu_postgres:$PG_HBA" "$B/postgres-config/pg_hba.conf"
if docker exec setu_postgres test -f "$PG_DATA/postgresql.auto.conf"; then
  docker cp "setu_postgres:$PG_DATA/postgresql.auto.conf" "$B/postgres-config/postgresql.auto.conf"
fi
```

The host archive includes sensitive files, configuration and possibly keys. Secure it immediately. Capture any nonstandard service paths, certificate symlink targets outside `/etc`, custom scripts, backup jobs, user SSH authorized keys and external secret references separately. Inspect PostgreSQL included configuration files and the ident file, and capture them too if used. Do not tar the live PostgreSQL data volume.

Capture the repository including untracked configuration and local changes, excluding generated dependencies and the upload directory that will be backed up separately:

```bash
tar -C /opt/setu/app \
  --exclude='SETU/backend/uploads' \
  --exclude='SETU/backend/node_modules' \
  --exclude='SETU/frontend/node_modules' \
  --exclude='SETU/backend/dist' \
  --exclude='SETU/frontend/dist' \
  -czf "$B/application-source.tar.gz" SETU
APP_IMAGE="$(docker inspect setu_app --format '{{.Image}}')"
DB_IMAGE="$(docker inspect setu_postgres --format '{{.Image}}')"
docker image save "$APP_IMAGE" "$DB_IMAGE" | gzip > "$B/images.tar.gz"
```

The shell uses `set -euo pipefail` so a failed command or pipeline stops the run. Confirm all commands succeeded. The exact deployed images may contain credentials. Keep them encrypted. Include other required service images if the live deployment has them. Do not rebuild the application during backup.

### C. Capture the coordinated data set

Stop application writes, not PostgreSQL. On a single-app deployment, stop only the previously running app container after draining active requests and waiting for in-flight syncs. Stop any other writers identified in step A. Confirm the actual upload bind mount before using the following path. Use a fresh shell/subshell with a trap so a successful or ordinary failed backup attempt does not leave the application stopped:

```bash
(
  set -euo pipefail
  docker inspect setu_app --format '{{.State.Running}}' | grep -qx true
  trap 'docker start setu_app >/dev/null || echo "URGENT: restart setu_app manually" >&2' EXIT
  docker stop -t 120 setu_app >/dev/null
  docker exec setu_postgres pg_dump -U setu_admin -d setu_staging -Fc > "$B/setu_staging.dump"
  docker exec setu_postgres pg_dumpall -U setu_admin --globals-only > "$B/postgres-globals.sql"
  tar -C /opt/setu/app/SETU/backend -czf "$B/uploads.tar.gz" uploads
  test -s "$B/setu_staging.dump"
  test -s "$B/uploads.tar.gz"
)
docker ps --filter name=setu_app
docker logs setu_app --tail 60
```

Do not use `docker-compose down -v`, delete volumes, or overwrite any database. The stop/start approach above assumes only the SETU web container is writing and that the uploads path matches the inventory. Extend it for every other writer/database/mount; abort if inventories are incomplete. A trap does not survive a forced kill or power outage, so check the app after interruption. Use the same app version and environment on restart. Verify the app is healthy before ending the maintenance window.

### D. Verify and transfer

```bash
docker exec -i setu_postgres pg_restore -l < "$B/setu_staging.dump" > "$B/database-contents.txt"
tar -tzf "$B/uploads.tar.gz" > "$B/uploads-file-list.txt"
tar -tzf "$B/application-source.tar.gz" > "$B/source-file-list.txt"
tar -tzf "$B/host-settings.tar.gz" > "$B/host-settings-file-list.txt"
gzip -t "$B/images.tar.gz"
(
  cd "$B"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum -c SHA256SUMS
)
du -sh "$B"
```

Archive listing is not proof of restorability. After verification, encrypt the entire backup set using the organization's approved backup tooling and transfer to separate storage. Verify the remote copy and confirm that the encryption key is recoverable. Mark the set complete only after verification; do not treat a partly generated directory as a valid backup. Remove plaintext working copies only after encrypted remote recovery is verified and retention policy authorizes it.

## 4. Recovery drill

Do this before Redis deployment, on an isolated VM or private Compose project with distinct port, database volume and upload directory. The current VM has only 4 vCPUs and 8 GB RAM, so a separate VM is preferred.

1. Verify hashes, decrypt the selected backup and inspect the manifest and images.
2. Recreate the target PostgreSQL 15 instance with the captured application roles and needed extensions. Review the globals file before applying it to the empty cluster: bootstrap role/tablespace conflicts must be handled deliberately. Do not replay it against staging.
3. Create an empty recovery database and restore using `pg_restore --exit-on-error --single-transaction`. For example, after creating separate container `setu_restore_postgres` and empty database `setu_restore` with the recorded roles:

   ```bash
   docker exec -i setu_restore_postgres pg_restore \
     -U setu_admin -d setu_restore --exit-on-error --single-transaction \
     < "$B/setu_staging.dump"
   ```

4. Restore archives into separate directories with the original file ownership and paths. Validate archive contents and permissions first. Restore host configs selectively to the new host, not by blindly extracting `/etc` over a running server.
5. Start the exact saved application version against the recovery database and recovery uploads. Disable automatic migration on first restore startup where supported; verify the migration history matches the image. Keep public traffic, mail, push notifications, scheduled jobs and outbound integration calls disabled during the drill.
6. Compare row counts and critical record IDs with the backup baseline. Verify Admin, internal project roles and vendor project grants; RFI, pour card, snag workflow and history; EHS expiry status; planning and financial quantities; finishing progress; document and image URLs; report generation and signatures.
7. Record restore duration, data/file discrepancies, exceptions and recovery decisions. Obtain sign-off before the backup is accepted.

For complete VM loss, recreate Linux/Docker or restore a provider VM image, restore exact deployment configuration and data, verify Nginx/TLS, and switch traffic only after successful validation. Preserve the original failed VM/volumes where possible. A rollback to an older backup loses changes after its recovery point; do not do it automatically after a failed software deployment.

## 5. Routine automation (planned)

Implement a root-restricted backup runner with a lock to avoid overlapping jobs, unique timestamped directories, command exit checks, structured logs, checksums, encryption, remote transfer, retention and failure alerts. Schedule off-peak daily coordinated backups or coordinated snapshots if a short maintenance window is unacceptable. Add frequent online database dumps for additional protection; label them database-only until matched with the corresponding file snapshot. Later introduce PostgreSQL base backups and WAL archiving for point-in-time recovery, together with versioned file backups. Run a restore drill monthly and before major deployments. VM snapshots supplement, not replace, independently recoverable database and file backups.

References: [PostgreSQL 15 pg_dump](https://www.postgresql.org/docs/15/app-pgdump.html), [pg_dumpall](https://www.postgresql.org/docs/15/app-pg-dumpall.html), [Point-in-time recovery](https://www.postgresql.org/docs/15/continuous-archiving.html).

