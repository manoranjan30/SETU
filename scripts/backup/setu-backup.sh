#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Linux host only. Database mode never stops or modifies a service.
APP_DIR="${APP_DIR:-/opt/setu/app/SETU}"
BACKUP_ROOT="${BACKUP_ROOT:-/opt/setu/backups}"
APP_CONTAINER="${APP_CONTAINER:-setu_app}"
DB_CONTAINER="${DB_CONTAINER:-setu_postgres}"
DB_USER="${DB_USER:-setu_admin}"
DB_NAME="${DB_NAME:-setu_staging}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
MODE="${1:-check}"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*"; }
need() { command -v "$1" >/dev/null || die "Required command unavailable: $1"; }

[[ "$(uname -s)" == Linux && "$EUID" == 0 ]] || die 'Run as root on the Linux server.'
if [[ "$MODE" == verify ]]; then
  [[ $# == 2 ]] || die 'Usage: setu-backup.sh verify /path/to/backup-set'
  B="$(realpath "$2")"
  [[ -d "$B" && "$(basename "$B")" != .partial-* && -s "$B/SHA256SUMS" && -s "$B/finished-at" ]] || die 'Not a completed backup set.'
  (
    cd "$B"
    sha256sum --quiet -c SHA256SUMS
    [[ -s database/manifest.tsv ]]
    while IFS=$'\t' read -r name file; do
      [[ "$file" =~ ^(app|db-[0-9]+)\.dump$ && -s "database/$file" && -s "database/$file.toc" ]] || die "Invalid dump entry: $name"
    done < database/manifest.tsv
    case "$(cat mode)" in
      database) ;;
      full)
        [[ -d uploads && -s database/globals.sql && -s coordinated-at && -s app-image-id && -s db-image-id ]]
        tar -tzf settings/host-settings.tar.gz >/dev/null
        tar -tzf application-source.tar.gz >/dev/null
        gzip -t images.tar.gz
        gzip -t app-filesystem.tar.gz
        ;;
      *) die 'Unknown backup mode.' ;;
    esac
  )
  log "VERIFIED: $B"
  exit 0
fi
case "$MODE" in
  check|database) [[ $# -le 1 ]] || die 'Unexpected arguments.' ;;
  full) [[ "${2:-}" == --maintenance && $# == 2 ]] || die 'Full mode requires --maintenance (approved application downtime).' ;;
  *) die 'Usage: setu-backup.sh check | database | full --maintenance | verify /path/to/backup-set' ;;
esac
for cmd in docker python3 realpath sha256sum flock df; do need "$cmd"; done
[[ -d "$APP_DIR" ]] || die "Application directory not found: $APP_DIR"
APP_DIR="$(realpath "$APP_DIR")"
BACKUP_ROOT="$(realpath -m "$BACKUP_ROOT")"
[[ "$BACKUP_ROOT" != / && "$BACKUP_ROOT" != "$APP_DIR" && "$BACKUP_ROOT" != "$APP_DIR/"* ]] || die 'Backup root must be outside the application directory.'
[[ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER")" == true ]] || die 'Database is not running.'
[[ "$(docker inspect -f '{{.Id}}' "$APP_CONTAINER")" != "$(docker inspect -f '{{.Id}}' "$DB_CONTAINER")" ]] || die 'Application and DB must be different containers.'

pg() { docker exec "$DB_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
pg -Atc 'SELECT current_database();' | grep -Fxq "$DB_NAME" || die 'Database check failed.'

# Inspect only mount metadata; never dump secrets to the terminal.
mounts="$(docker inspect -f '{{json .Mounts}}' "$APP_CONTAINER")"
workdir="$(docker inspect -f '{{.Config.WorkingDir}}' "$APP_CONTAINER")"
upload_dir="$(docker exec "$APP_CONTAINER" sh -c 'printf "%s" "${UPLOAD_DIR:-$PWD/uploads}"' 2>/dev/null || true)"
upload_dir="${upload_dir:-$workdir/uploads}"
UPLOAD_SOURCE="$(python3 -c 'import json,sys
mounts=json.loads(sys.argv[1]); dest=sys.argv[2]
matches=[m for m in mounts if m["Destination"]==dest and m["Type"]=="bind"]
if len(matches)!=1: sys.exit("Expected one host upload bind mount; inspect actual storage before proceeding.")
print(matches[0]["Source"])' "$mounts" "$upload_dir")"
[[ -d "$UPLOAD_SOURCE" ]] || die 'Upload bind source does not exist.'
UPLOAD_SOURCE="$(realpath "$UPLOAD_SOURCE")"
[[ "$UPLOAD_SOURCE" != / && "$BACKUP_ROOT" != "$UPLOAD_SOURCE" && "$BACKUP_ROOT" != "$UPLOAD_SOURCE/"* && "$UPLOAD_SOURCE" != "$BACKUP_ROOT/"* ]] || die 'Unsafe upload/backup path overlap.'

if [[ "$MODE" == check ]]; then
  log 'Read-only inventory'
  docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
  docker inspect -f '{{.Name}} {{json .Mounts}}' "$APP_CONTAINER" "$DB_CONTAINER"
  pg -c "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname;"
  printf 'Upload path: %s\n' "$UPLOAD_SOURCE"
  du -sh "$UPLOAD_SOURCE"
  df -h "$APP_DIR"
  log 'Full-backup command availability'
  for cmd in rsync tar gzip curl git nginx iptables-save docker-compose; do
    if command -v "$cmd" >/dev/null; then printf 'OK %s\n' "$cmd"; else printf 'MISSING %s\n' "$cmd"; fi
  done
  log 'No data or services changed.'
  exit 0
fi

install -d -m 700 "$BACKUP_ROOT"
[[ ! -L "$BACKUP_ROOT" ]] || die 'Backup root must not be a symbolic link.'
[[ "$(stat -c '%u:%a' "$BACKUP_ROOT")" == 0:700 ]] || die 'Backup root must be owned by root with mode 700.'
exec 9>"$BACKUP_ROOT/.backup.lock"
flock -n 9 || { log 'SKIPPED: another backup is running.'; exit 75; }
free_bytes="$(df -PB1 "$BACKUP_ROOT" | awk 'NR==2{print $4}')"
db_bytes="$(pg -Atc 'SELECT pg_database_size(current_database());')"
(( free_bytes > db_bytes + 1024*1024*1024 )) || die 'Insufficient free space for database dump plus safety reserve.'
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
SET="$(mktemp -d "$BACKUP_ROOT/.partial-${MODE}-${stamp}-XXXXXX")"
FINAL="$BACKUP_ROOT/$(basename "$SET" | sed 's/^\.partial-//')"
stopped=0
cleanup() {
  rc=$?
  if (( stopped )); then
    log 'Restarting original application container'
    if ! docker start "$APP_CONTAINER" >/dev/null; then
      printf 'URGENT: manually start %s\n' "$APP_CONTAINER" >&2
      rc=1
    fi
  fi
  if (( rc != 0 )); then printf 'Backup incomplete (not a recovery set): %s\n' "$SET" >&2; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

printf '%s\n' "$MODE" > "$SET/mode"
date -u +%FT%TZ > "$SET/started-at"
printf '%s\n' "$DB_NAME" > "$SET/app-database"
printf '%s\n' "$UPLOAD_SOURCE" > "$SET/upload-source"
docker inspect -f '{{.Image}}' "$DB_CONTAINER" > "$SET/db-image-id"
docker inspect -f '{{.Image}}' "$APP_CONTAINER" > "$SET/app-image-id"
mkdir "$SET/database"

dump_database() {
  local name="$1" file="$2"
  log "Dumping database $name"
  docker exec "$DB_CONTAINER" nice -n 10 pg_dump -U "$DB_USER" -d "$name" -Fc -Z 1 --lock-wait-timeout=5s > "$file"
  [[ -s "$file" ]] || die 'Empty database dump.'
  docker exec -i "$DB_CONTAINER" pg_restore -l < "$file" > "$file.toc"
}

if [[ "$MODE" == database ]]; then
  # Only the application DB; no uploads or host state in this recovery set.
  dump_database "$DB_NAME" "$SET/database/app.dump"
  printf '%s\t%s\n' "$DB_NAME" 'app.dump' > "$SET/database/manifest.tsv"
else
  for cmd in rsync tar gzip curl git nginx iptables-save docker-compose; do need "$cmd"; done
  [[ "$(docker inspect -f '{{.State.Running}}' "$APP_CONTAINER")" == true ]] || die 'Full backup expects a running application.'
  pg -Atc 'SELECT rolsuper FROM pg_roles WHERE rolname=current_user' | grep -qx t || die 'Full backup requires a PostgreSQL role able to dump all databases and globals.'
  curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null || die 'Existing application health check failed; no downtime initiated.'
  # Do not silently omit unknown mounts. Additional persistent mounts need a reviewed extension.
  python3 -c 'import json,sys
m=json.loads(sys.argv[1]); d=sys.argv[2]
if len(m)!=1 or m[0]["Destination"]!=d or m[0]["Type"]!="bind": sys.exit("Additional or unsupported app mounts found; extend backup inventory before full backup.")' "$mounts" "$upload_dir"
  upload_bytes="$(du -sb "$UPLOAD_SOURCE" | cut -f1)"
  free_bytes="$(df -PB1 "$BACKUP_ROOT" | awk 'NR==2{print $4}')"
  # Reserve a minimum margin for database, source, settings and image archives.
  (( free_bytes > upload_bytes + 5*1024*1024*1024 )) || die 'Insufficient free space for the upload copy and backup archives.'
  if [[ -n "$(find "$UPLOAD_SOURCE" -type l -print -quit)" ]]; then die 'Upload symlinks found; inventory their targets before full backup.'; fi
  # Retain actual deployment configuration and credentials in this root-only set.
  mkdir "$SET/settings" "$SET/uploads"
  docker inspect "$APP_CONTAINER" "$DB_CONTAINER" > "$SET/settings/containers.json"
  docker ps -a > "$SET/settings/containers.txt"
  docker diff "$APP_CONTAINER" > "$SET/settings/app-writable-layer.txt"
  docker version > "$SET/settings/docker-version.txt"
  (cd "$APP_DIR"; docker-compose -f docker-compose.yml config > "$SET/settings/compose-resolved.yml"; git rev-parse HEAD > "$SET/settings/git-revision.txt"; git status --porcelain > "$SET/settings/git-status.txt")
  nginx -T > "$SET/settings/nginx.txt" 2>&1
  iptables-save > "$SET/settings/iptables.txt"
  dpkg-query -W > "$SET/settings/packages.txt"
  lsblk -f > "$SET/settings/disks.txt"
  findmnt > "$SET/settings/mounts.txt"
  ip addr > "$SET/settings/network.txt"
  ip route > "$SET/settings/routes.txt"
  systemctl list-unit-files > "$SET/settings/services.txt"
  systemctl list-timers --all > "$SET/settings/timers.txt"
  pg -c 'SELECT name,setting,unit,source,pending_restart FROM pg_settings ORDER BY name' > "$SET/settings/postgres-settings.txt"
  mkdir "$SET/settings/postgres"
  for parameter in config_file hba_file ident_file; do
    path="$(pg -Atc "SHOW $parameter;")"
    docker cp "$DB_CONTAINER:$path" "$SET/settings/postgres/$parameter"
  done
  pg_data="$(pg -Atc 'SHOW data_directory;')"
  if docker exec "$DB_CONTAINER" test -f "$pg_data/postgresql.auto.conf"; then
    docker cp "$DB_CONTAINER:$pg_data/postgresql.auto.conf" "$SET/settings/postgres/postgresql.auto.conf"
  fi
  host_paths=(etc var/spool/cron)
  [[ ! -d /root/.ssh ]] || host_paths+=(root/.ssh)
  tar -C / -czf "$SET/settings/host-settings.tar.gz" "${host_paths[@]}"
  # Source archive contains local overrides, Git state and untracked configuration.
  tar -C "$APP_DIR" --exclude='./backend/uploads' --exclude='./backend/node_modules' \
    --exclude='./frontend/node_modules' --exclude='./backend/dist' --exclude='./frontend/dist' \
    -czf "$SET/application-source.tar.gz" .
  log 'Saving exact running images (before maintenance)'
  docker image save "$(cat "$SET/app-image-id")" "$(cat "$SET/db-image-id")" | nice -n 10 gzip -1 > "$SET/images.tar.gz"
  log 'Pre-copying uploads while application is online'
  # Files may disappear while live users replace attachments. The final
  # quiesced copy must succeed; a vanished file in this preliminary pass is OK.
  rsync_rc=0
  rsync -aH --numeric-ids "$UPLOAD_SOURCE/" "$SET/uploads/" || rsync_rc=$?
  (( rsync_rc == 0 || rsync_rc == 24 )) || die 'Pre-copy failed; no service was stopped.'
  [[ "$(realpath "$SET/uploads")" == "$SET/uploads" && "$SET/uploads" == "$BACKUP_ROOT/.partial-"* ]] || die 'Unexpected copy destination.'

  log 'Maintenance: stopping only the SETU application'
  stopped=1
  docker stop -t 120 "$APP_CONTAINER" >/dev/null
  # Fail closed if an independent database client is still connected.
  writers="$(pg -Atc "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid() AND datname IS NOT NULL AND datname NOT IN ('template0','template1')")"
  [[ "$writers" == 0 ]] || die 'Other PostgreSQL clients are connected. Coordinate their shutdown before taking a full recovery set.'
  # Capture every non-template connectable database, including postgres.
  pg -Atc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname" > "$SET/database/names.txt"
  : > "$SET/database/manifest.tsv"
  index=0
  while IFS= read -r name; do
    [[ "$name" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || die 'Unsupported database name; review inventory.'
    ((index+=1))
    file="db-${index}.dump"
    dump_database "$name" "$SET/database/$file"
    printf '%s\t%s\n' "$name" "$file" >> "$SET/database/manifest.tsv"
  done < "$SET/database/names.txt"
  docker exec "$DB_CONTAINER" pg_dumpall -U "$DB_USER" --globals-only > "$SET/database/globals.sql"
  # Delete only from the newly created private staging copy, never the live source.
  rsync -aH --numeric-ids --checksum --delete "$UPLOAD_SOURCE/" "$SET/uploads/"
  if [[ -n "$(find "$SET/uploads" -type l -print -quit)" ]]; then die 'Upload symlink appeared during copy; review storage before retrying.'; fi
  # Preserve the actual container filesystem, including files written outside
  # the upload bind mount. This is a recovery artifact, not a bootable image.
  docker export "$APP_CONTAINER" | nice -n 10 gzip -1 > "$SET/app-filesystem.tar.gz"
  date -u +%FT%TZ > "$SET/coordinated-at"
  docker start "$APP_CONTAINER" >/dev/null
  stopped=0
  for attempt in {1..60}; do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null; then break; fi
    [[ "$attempt" -lt 60 ]] || die 'Application restarted but health check failed; investigate before continuing.'
    sleep 2
  done
  log 'Application is healthy; maintenance complete'
fi

date -u +%FT%TZ > "$SET/finished-at"
log 'Verifying checksums'
(
  cd "$SET"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum --quiet -c SHA256SUMS
  if [[ "$MODE" == full ]]; then
    tar -tzf settings/host-settings.tar.gz >/dev/null
    tar -tzf application-source.tar.gz >/dev/null
    gzip -t images.tar.gz
    gzip -t app-filesystem.tar.gz
  fi
)
mv -T "$SET" "$FINAL"
log "LOCAL BACKUP COMPLETE: $FINAL"
log 'Transfer to encrypted off-server storage and perform an isolated restore drill before accepting recovery readiness.'
