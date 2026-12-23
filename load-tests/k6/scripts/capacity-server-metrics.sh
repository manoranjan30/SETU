#!/usr/bin/env bash
# Read-only sampler. Run in a separate PuTTY session or through SSH.
set -u
export LC_ALL=C
interval=${1:-10}
[[ "$interval" =~ ^[0-9]+$ ]] && (( interval >= 5 )) || exit 2
trap 'exit 0' INT TERM HUP
if [[ ${CAPACITY_SKIP_HEADER:-0} != 1 ]]; then
  echo 'utc,host_cpu_pct,io_wait_pct,ram_used_pct,swap_used_mib,app_cpu_pct,app_ram_mib,db_cpu_pct,db_ram_mib,redis_cpu_pct,redis_ram_mib,db_connections,db_active,db_waiting,db_temp_bytes,db_deadlocks,cache_hits,cache_misses,cache_errors,cache_invalidations,app_restarts,event_loop_p95_ms,event_loop_p99_ms,event_loop_max_ms,event_loop_util_pct,pool_peak_waiting,pool_peak_busy,peak_requests_in_flight,cache_timeouts,cache_coalesced,cache_oversized'
fi
while true; do
  ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  vm=$(vmstat 1 2 | tail -1 | awk '{printf "%s,%s",100-$15,$16}')
  mem=$(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} /^SwapTotal:/ {s=$2} /^SwapFree:/ {f=$2} END {printf "%.2f,%.2f",(t-a)*100/t,(s-f)/1024}' /proc/meminfo)
  containers=$(timeout 8s docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' setu_app setu_postgres setu_redis_1 2>/dev/null | awk '
    function mib(x) {if(x~/GiB$/) return x+0>0?(x+0)*1024:0; if(x~/KiB$/) return (x+0)/1024; if(x~/MiB$/) return x+0; if(x~/B$/) return (x+0)/1048576; return ""}
    {gsub(/%/,"",$2); cpu[$1]=$2; ram[$1]=mib($3)}
    END {printf "%s,%s,%s,%s,%s,%s",cpu["setu_app"],ram["setu_app"],cpu["setu_postgres"],ram["setu_postgres"],cpu["setu_redis_1"],ram["setu_redis_1"]}')
  pg=$(timeout 8s docker exec setu_postgres psql -w -X -At -F, -U setu_admin -d setu_staging -c "SELECT count(*),count(*) FILTER (WHERE state='active'),count(*) FILTER (WHERE wait_event_type IN ('Lock','LWLock','IO')), (SELECT temp_bytes FROM pg_stat_database WHERE datname=current_database()),(SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()" 2>/dev/null) || pg=',,,,'
  health=$(curl -4 -fsS --max-time 3 http://127.0.0.1:3000/api/health 2>/dev/null || true)
  if [[ -n ${CAPACITY_HEALTH_FILE:-} ]]; then
    printf '%s\t%s\n' "$ts" "${health:-UNAVAILABLE}" >> "$CAPACITY_HEALTH_FILE"
  fi
  cache=$(printf '%s' "$health" | awk 'BEGIN{split("hits misses errors invalidations",k," ")} {for(i=1;i<=4;i++){p="\"" k[i] "\":[0-9]+"; if(match($0,p)){v=substr($0,RSTART,RLENGTH);sub(/.*:/,"",v);a[i]=v}}} END{printf "%s,%s,%s,%s",a[1],a[2],a[3],a[4]}')
  restarts=$(timeout 5s docker inspect setu_app --format '{{.RestartCount}}' 2>/dev/null || true)
  runtime=$(printf '%s' "$health" | awk 'BEGIN{split("eventLoopP95Ms eventLoopP99Ms eventLoopMaxMs eventLoopUtilizationPct poolPeakWaiting poolPeakBusy peakRequestsInFlight timeouts coalesced oversized",k," ")} {for(i=1;i<=10;i++){p="\"" k[i] "\":[0-9]+([.][0-9]+)?"; if(match($0,p)){v=substr($0,RSTART,RLENGTH);sub(/.*:/,"",v);a[i]=v}}} END{for(i=1;i<=10;i++)printf "%s%s",i==1?"":",",a[i]}')
  printf '%s,%s,%s,%s,%s,%s,%s,%s\n' "$ts" "$vm" "$mem" "$containers" "$pg" "$cache" "$restarts" "$runtime"
  [[ ${CAPACITY_SAMPLE_ONCE:-0} == 1 ]] && break
  sleep "$interval"
done
