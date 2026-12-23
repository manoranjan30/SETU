#!/usr/bin/env bash
# SETU load-test diagnostics. Read-only probes; no service or configuration changes.
set -u
umask 077
export LC_ALL=C TZ=UTC

interval=${1:-10}
max_minutes=${2:-240}
if [[ ! $interval =~ ^[0-9]+$ || ! $max_minutes =~ ^[0-9]+$ ]] ||
   (( 10#$interval < 5 || 10#$interval > 60 || 10#$max_minutes < 1 || 10#$max_minutes > 720 )); then
  echo "Usage: bash collect-server-performance.sh [sample seconds: 5-60] [maximum minutes: 1-720]" >&2
  exit 2
fi
interval=$((10#$interval))
max_minutes=$((10#$max_minutes))
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
sampler="$script_dir/capacity-server-metrics.sh"
for cmd in docker curl timeout vmstat awk tar mktemp date; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done
[[ -f "$sampler" ]] || { echo "Missing sampler: $sampler" >&2; exit 1; }
report_root="${CAPACITY_REPORT_ROOT:-$HOME/setu-load-test-reports}"
mkdir -p -- "$report_root" || exit 1
report_root=$(cd -- "$report_root" && pwd) || exit 1
out=$(mktemp -d "$report_root/setu-performance-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX") || exit 1
chmod 700 "$out"
start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
deadline=$((SECONDS + max_minutes * 60))
cursor=$start
stopping=0
samples=0

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
note() { printf '[%s] %s\n' "$(stamp)" "$*" | tee -a "$out/collector.log"; }
pg() {
  timeout 10s docker exec -e PGOPTIONS='-c statement_timeout=5000 -c default_transaction_read_only=on' \
    setu_postgres psql -w -X -v ON_ERROR_STOP=1 -U setu_admin -d setu_staging "$@"
}
snapshot() {
  local label=$1
  {
    printf 'UTC=%s\n' "$(stamp)"
    uname -srmo
    command -v lscpu >/dev/null && lscpu
    free -h
    df -h /
    uptime
    timeout 8s docker ps --format '{{.Names}} {{.Status}}'
    timeout 8s docker inspect setu_app setu_postgres setu_redis_1 --format '{{.Name}} image={{.Image}} started={{.State.StartedAt}} status={{.State.Status}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} memory={{.HostConfig.Memory}} nano_cpus={{.HostConfig.NanoCpus}}'
    git -C "$script_dir/../../.." rev-parse HEAD 2>/dev/null || true
  } > "$out/host-$label.txt" 2>> "$out/collector-errors.log"
  pg -c "SELECT name,setting,unit,source,pending_restart FROM pg_settings WHERE name IN ('shared_buffers','effective_cache_size','work_mem','maintenance_work_mem','max_connections','autovacuum','max_parallel_workers','max_worker_processes') ORDER BY name;" \
     -c "SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;" \
     -c "SELECT relname,seq_scan,idx_scan,n_live_tup,n_dead_tup,last_autoanalyze,last_autovacuum FROM pg_stat_user_tables ORDER BY seq_scan DESC NULLS LAST LIMIT 30;" \
    > "$out/postgres-$label.txt" 2>> "$out/collector-errors.log" || note "PostgreSQL $label snapshot unavailable"
  # Optional extension: collect aggregate timings, never SQL text or parameters.
  if [[ $(pg -Atqc "SELECT count(*) FROM pg_extension WHERE extname='pg_stat_statements';" 2>/dev/null) == 1 ]]; then
    pg -c "SELECT queryid,calls,total_exec_time,mean_exec_time,max_exec_time,rows,shared_blks_hit,shared_blks_read,temp_blks_read,temp_blks_written FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) ORDER BY total_exec_time DESC LIMIT 50;" \
      > "$out/postgres-statements-$label.txt" 2>> "$out/collector-errors.log" || note "pg_stat_statements unavailable"
  fi
}

host_counters() {
  {
    printf '\n=== %s ===\n' "$(stamp)"
    cat /proc/loadavg /proc/net/dev /proc/diskstats
    awk '/^(pgmajfault|pswpin|pswpout|oom_kill) /' /proc/vmstat
    for f in /proc/pressure/cpu /proc/pressure/memory /proc/pressure/io; do
      if [[ -r $f ]]; then printf '%s\n' "$f"; cat "$f"; fi
    done
  } >> "$out/host-counters.txt" 2>> "$out/collector-errors.log"
}

redis_sample() {
  {
    printf '\n=== %s ===\n' "$(stamp)"
    # Authentication remains inside the Redis container. No keys, command arguments,
    # CONFIG GET, CLIENT LIST or raw SLOWLOG entries are exported.
    timeout 10s docker exec setu_redis_1 sh -ec '
      export REDISCLI_AUTH="$REDIS_PASSWORD"
      test -n "$REDISCLI_AUTH"
      redis-cli --raw INFO stats memory cpu clients commandstats latencystats keyspace
      printf "slowlog_length:"
      redis-cli --raw SLOWLOG LEN
      redis-cli --raw LATENCY LATEST
    '
  } >> "$out/redis-performance.txt" 2>> "$out/collector-errors.log" || note "Redis statistics unavailable"
}

postgres_sample() {
  {
    printf '\n=== %s ===\n' "$(stamp)"
    pg -c "SELECT state,wait_event_type,wait_event,count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY 1,2,3 ORDER BY count(*) DESC;" \
       -c "SELECT xact_commit,xact_rollback,blks_read,blks_hit,temp_files,temp_bytes,deadlocks,tup_returned,tup_fetched,tup_inserted,tup_updated,tup_deleted,blk_read_time,blk_write_time,stats_reset FROM pg_stat_database WHERE datname=current_database();" \
       -c "SELECT count(*) FILTER (WHERE cardinality(pg_blocking_pids(pid))>0) AS blocked_sessions, max(EXTRACT(EPOCH FROM clock_timestamp()-query_start)) FILTER (WHERE state='active') AS longest_active_seconds FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid();"
  } >> "$out/postgres-performance.txt" 2>> "$out/collector-errors.log" || note "Detailed PostgreSQL statistics unavailable"
}

backend_logs() {
  local until
  until=$(stamp)
  # Only copy the structured performance logger and a count of error/warning
  # lines. Ordinary application logs can contain private business data.
  if (
    set -o pipefail
    timeout 15s docker logs --timestamps --since "$cursor" --until "$until" setu_app 2>&1 |
      awk -v start="$cursor" -v finish="$until" -v counts="$out/backend-log-counts.csv" '
        /\[RuntimePerformanceService\]/ && /"eventLoopP95Ms":/ && /"slowRoutes":/ {print}
        / ERROR / {errors++}
        / WARN / {warnings++}
        END {printf "%s,%s,%d,%d\n",start,finish,errors,warnings >> counts}'
  ) >> "$out/backend-monitoring.log"; then
    cursor=$until
  else
    note "Backend log interval unavailable (will retry)"
  fi
}

finish() {
  trap '' INT TERM HUP
  note "Stopping collection; gathering final snapshots."
  backend_logs
  host_counters
  redis_sample
  postgres_sample
  snapshot final
  printf 'start_utc=%s\nend_utc=%s\nsamples=%s\ninterval_seconds=%s\n' "$start" "$(stamp)" "$samples" "$interval" > "$out/run-info.txt"
  local archive="$out.tar.gz"
  if tar -czf "$archive" -C "$report_root" "$(basename "$out")"; then
    chmod 600 "$archive"
    echo
    echo "Collection complete. Download this single archive:"
    echo "$archive"
    echo "Review internally before sharing. Include the Windows k6 results.json and endpoints.csv for correlation."
  else
    echo "Archive creation failed. Metrics remain in: $out" >&2
  fi
}

trap 'stopping=1' INT TERM HUP
trap finish EXIT
printf 'start_utc,end_utc,error_lines,warning_lines\n' > "$out/backend-log-counts.csv"
note "SETU performance collector started. Output: $out"
snapshot initial
note "Initial snapshot complete. Start the Windows load test now. Press Ctrl+C here when it finishes."
next_detail=0
while (( !stopping && SECONDS < deadline )); do
  sample_start=$SECONDS
  skip_header=0
  [[ -s "$out/server-metrics.csv" ]] && skip_header=1
  CAPACITY_SAMPLE_ONCE=1 CAPACITY_SKIP_HEADER=$skip_header CAPACITY_HEALTH_FILE="$out/health-snapshots.tsv" \
    bash "$sampler" "$interval" >> "$out/server-metrics.csv" 2>> "$out/collector-errors.log"
  if (( stopping )); then break; fi
  samples=$((samples+1))
  if (( SECONDS >= next_detail )); then
    host_counters
    redis_sample
    postgres_sample
    backend_logs
    next_detail=$((SECONDS+30))
    note "Samples: $samples; collecting host, database, Redis and backend data."
  fi
  wait_seconds=$((interval - (SECONDS - sample_start)))
  if (( wait_seconds > 0 && !stopping )); then sleep "$wait_seconds"; fi
done
exit 0
