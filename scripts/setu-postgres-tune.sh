#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

db=setu_postgres
app=setu_app
role=setu_admin
database=setu_staging
data=/var/lib/postgresql/data
root=/root/setu-runtime/postgres-tuning
params="'shared_buffers','effective_cache_size','work_mem','maintenance_work_mem','max_connections'"

die() { echo "ERROR: $*" >&2; exit 1; }
sql() { docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -U "$role" -d "$database" "$@"; }
settings() {
  sql -c "SELECT name,setting,unit,source,pending_restart FROM pg_settings WHERE name IN ($params) ORDER BY name;"
}
wait_db() {
  for ((i=0;i<60;i++)); do
    if sql -Atqc 'SELECT 1' >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
wait_app() {
  for ((i=0;i<90;i++)); do
    if curl -4 -fsS --max-time 3 http://127.0.0.1:3000/api/health 2>/dev/null | grep -q '"database":"ok"'; then return 0; fi
    sleep 2
  done
  return 1
}
verify_volume() {
  local mount
  mount=$(docker inspect "$db" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}:{{.Name}}{{end}}{{end}}')
  [[ "$mount" == volume:setu_postgres_data ]] || die "Unexpected database volume: $mount"
}

[[ $EUID -eq 0 ]] || die "Run as root."
verify_volume
case "${1:-check}" in
  check)
    free -h
    docker stats --no-stream "$db" "$app"
    settings
    sql -c "SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;"
    sql -c "SELECT state,count(*) FROM pg_stat_activity WHERE datname=current_database() GROUP BY state;"
    sql -c "SELECT datname,blks_read,blks_hit,temp_files,pg_size_pretty(temp_bytes) AS temp_written,deadlocks FROM pg_stat_database WHERE datname=current_database();"
    sql -c "SELECT relname,n_live_tup,n_dead_tup,last_autoanalyze,last_autovacuum FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 15;"
    exit 0
    ;;
  apply|rollback) [[ "${2:-}" == --maintenance ]] || die "Requires --maintenance; application will restart." ;;
  *) die "Usage: $0 check | apply --maintenance | rollback --maintenance" ;;
esac

install -d -m 700 "$root"
[[ $(stat -c '%u:%a' "$root") == 0:700 ]] || die "Snapshot directory must be root-only."
exec 9>"$root/lock"
flock -n 9 || die "Another tuning operation is running."
image=$(docker inspect "$db" --format '{{.Image}}')
snapshot="$root/postgresql.auto.conf.before"

restore_config() {
  [[ -f "$snapshot" ]] || die "No rollback snapshot found."
  docker stop "$db" >/dev/null
  # Use the exact existing PostgreSQL image, without its server entrypoint.
  docker run --rm --network none --volumes-from "$db" \
    -v "$snapshot:/restore.conf:ro" --user 0 --entrypoint sh "$image" \
    -ec 'cp /restore.conf /var/lib/postgresql/data/postgresql.auto.conf; chown postgres:postgres /var/lib/postgresql/data/postgresql.auto.conf; chmod 600 /var/lib/postgresql/data/postgresql.auto.conf'
  docker start "$db" >/dev/null
  wait_db || die "Database did not come back after configuration rollback. Check docker logs."
}
if [[ $1 == rollback ]]; then
  [[ -f "$snapshot" ]] || die "No rollback snapshot found."
  docker stop "$app" >/dev/null
  restore_config
else
  [[ ! -e "$snapshot" ]] || die "A tuning snapshot already exists; use rollback or archive the snapshot after reviewing it."
  [[ $(sql -Atqc 'SHOW data_directory') == "$data" ]] || die "Unexpected PGDATA."
  [[ $(sql -Atqc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user") == t ]] || die "Database user is not a superuser."
  [[ $(sql -Atqc "SELECT count(*) FROM pg_settings WHERE name IN ($params) AND source NOT IN ('default','configuration file','override')") == 0 ]] || die "Existing command-line/session overrides detected; review settings first."
  [[ $(docker inspect "$db" --format '{{.HostConfig.Memory}}') == 0 ]] || die "Database memory limit exists; review sizing manually."
  [[ $(awk '/MemTotal:/ {print $2}' /proc/meminfo) -ge 7000000 ]] || die "Host RAM is below the expected 8 GB class."
  curl -4 -fsS --max-time 10 http://127.0.0.1:3000/api/health | grep -q '"database":"ok"' || die "Application is not healthy."
  settings > "$root/settings.before.txt"
  docker cp "$db:$data/postgresql.auto.conf" "$snapshot"
  chmod 600 "$snapshot"
  docker stop "$app" >/dev/null
  if sql -c "ALTER SYSTEM SET shared_buffers='512MB'" &&
     sql -c "ALTER SYSTEM SET effective_cache_size='4GB'" &&
     sql -c "ALTER SYSTEM SET work_mem='4MB'" &&
     sql -c "ALTER SYSTEM SET maintenance_work_mem='128MB'" &&
     sql -c "ALTER SYSTEM SET max_connections='100'" &&
     docker restart "$db" >/dev/null && wait_db &&
     [[ $(sql -Atqc "SELECT count(*) FROM pg_settings WHERE (name,setting) IN (('shared_buffers','65536'),('effective_cache_size','524288'),('work_mem','4096'),('maintenance_work_mem','131072'),('max_connections','100')) AND NOT pending_restart") == 5 ]]; then
    echo "PostgreSQL configuration verified."
  else
    echo "Tuning failed; restoring original configuration." >&2
    restore_config
    docker start "$app" >/dev/null
    wait_app || die "Application health check failed after rollback."
    die "Original configuration restored. Review logs before retrying."
  fi
fi
docker start "$app" >/dev/null
wait_app || die "Application health check failed. Check docker logs; configuration snapshot remains available."
settings
echo "Database and application are healthy. Existing database volume retained."
