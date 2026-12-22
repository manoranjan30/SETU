#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Restore only to newly created paths and an isolated Docker container.
# Never accepts an existing database or a production container as a target.
die() { echo "ERROR: $*" >&2; exit 1; }
[[ "$(uname -s)" == Linux && "$EUID" == 0 ]] || die 'Run on a Linux recovery host as root.'
[[ $# == 2 && "$1" == --isolated ]] || die 'Usage: setu-restore.sh --isolated /path/to/trusted-full-backup'
B="$(realpath "$2")"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$HERE/setu-verify.sh" "$B"
[[ "$(cat "$B/mode")" == full ]] || die 'A full set is required to restore roles, files and settings together.'
ROOT="$(realpath -m "${RESTORE_ROOT:-/opt/setu/recovery}")"
[[ "$ROOT" != / && "$ROOT" != /opt/setu/app && "$ROOT" != /opt/setu/app/* && "$ROOT" != "$B" && "$ROOT" != "$B/"* && "$B" != "$ROOT/"* ]] || die 'Unsafe recovery path.'
install -d -m 700 "$ROOT"
DEST="$(mktemp -d "$ROOT/restore-XXXXXXXX")"
NAME="setu_recovery_$(basename "$DEST" | tr '-' '_')"
VOLUME="${NAME}_pgdata"
BOOT="recovery_$(date +%s)_$RANDOM"
DB_IMAGE="$(cat "$B/db-image-id")"
[[ "$DB_IMAGE" =~ ^sha256:[a-f0-9]{64}$ ]] || die 'Invalid recorded database image ID.'
if docker container inspect "$NAME" >/dev/null 2>&1 || docker volume inspect "$VOLUME" >/dev/null 2>&1; then die 'Recovery container or volume already exists.'; fi

echo "Recovery directory: $DEST"
echo "Recovery container: $NAME (no network, no published ports)"
mkdir "$DEST/uploads" "$DEST/source" "$DEST/host-settings" "$DEST/inventory"
rsync -aH --numeric-ids "$B/uploads/" "$DEST/uploads/"
tar -xzf "$B/application-source.tar.gz" -C "$DEST/source" --no-same-owner
tar -xzf "$B/settings/host-settings.tar.gz" -C "$DEST/host-settings"
cp -a "$B/settings/." "$DEST/inventory/"
echo 'The original container filesystem is preserved in app-filesystem.tar.gz in the backup; inspect and recover extra files selectively.'

if ! docker image inspect "$DB_IMAGE" >/dev/null 2>&1; then
  echo 'Loading recorded images. Use a dedicated recovery host to avoid changing production image tags.'
  [[ "${ALLOW_IMAGE_LOAD:-no}" == yes ]] || die 'Recorded DB image is absent. On a dedicated recovery host, set ALLOW_IMAGE_LOAD=yes.'
  gzip -dc "$B/images.tar.gz" | docker image load
  docker image inspect "$DB_IMAGE" >/dev/null
fi
docker run -d --name "$NAME" --network none --memory 2g --cpus 2 \
  -e "POSTGRES_USER=$BOOT" -e POSTGRES_HOST_AUTH_METHOD=trust \
  --mount "type=volume,source=$VOLUME,target=/var/lib/postgresql/data" \
  "$DB_IMAGE" > "$DEST/container-id"
# Record identifiers immediately so a failed drill can be inspected/stopped.
echo "$NAME" > "$DEST/recovery-container"
echo "$VOLUME" > "$DEST/recovery-volume"
echo "$BOOT" > "$DEST/recovery-bootstrap-role"
trap 'rc=$?; if (( rc != 0 )); then echo "Restore incomplete: $DEST. Stop only recovery container $NAME when finished investigating." >&2; docker stop "$NAME" >/dev/null 2>&1 || true; fi; exit "$rc"' EXIT
for i in {1..60}; do
  if docker exec "$NAME" pg_isready -U "$BOOT" -d postgres >/dev/null 2>&1 &&
     docker logs "$NAME" 2>&1 | grep 'PostgreSQL init process complete' >/dev/null; then break; fi
  [[ "$i" != 60 ]] || die 'Recovery PostgreSQL not ready. Inspect its logs.'
  sleep 2
done
[[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME")" == none ]] || die 'Recovery container is not isolated.'

# The backup is privileged SQL. Restore only trusted, verified backup sets.
# A unique bootstrap role avoids collision with the original database roles.
docker exec -i "$NAME" psql -X -v ON_ERROR_STOP=1 -U "$BOOT" -d postgres < "$B/database/globals.sql"
while IFS=$'\t' read -r name file; do
  [[ "$name" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ && "$file" =~ ^db-[0-9]+\.dump$ ]] || die 'Invalid database manifest.'
  echo "Restoring $name"
  if [[ "$name" == postgres ]]; then
    docker exec -i "$NAME" pg_restore -U "$BOOT" -d postgres --exit-on-error --single-transaction < "$B/database/$file"
  else
    docker exec -i "$NAME" pg_restore -U "$BOOT" -d postgres --create --exit-on-error < "$B/database/$file"
  fi
  docker exec "$NAME" psql -X -v ON_ERROR_STOP=1 -U "$BOOT" -d "$name" -c "SELECT current_database(), count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema');" > "$DEST/$file.verify.txt"
done < "$B/database/manifest.tsv"
diff -qr "$B/uploads" "$DEST/uploads" > "$DEST/uploads-verify.txt"
date -u +%FT%TZ > "$DEST/restore-complete"
echo "RESTORE DRILL COMPLETE: $DEST"
echo 'Database restored only in the new isolated container. Source, uploads and host settings extracted only under recovery directory.'
echo 'No live configuration applied. Review data counts and manually validate the application on a disconnected recovery environment before any cutover.'
echo "Stop the recovery database when finished: docker stop $NAME"
