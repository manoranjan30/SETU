#!/usr/bin/env bash
# Local mock: never invokes real Docker, Redis or PostgreSQL.
set -eu
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
export CAPACITY_REPORT_ROOT="temp/collector-smoke"
docker() {
  case "$1" in
    stats) printf '%s\n' 'setu_app 12.5% 200MiB / 8GiB' 'setu_postgres 4% 100MiB / 8GiB' 'setu_redis_1 1% 8MiB / 512MiB';;
    inspect) printf '0\n';;
    ps) printf 'setu_app Up\n';;
    logs) printf '%s\n' '2026-12-23T17:00:00Z [Nest] LOG [RuntimePerformanceService] {"eventLoopP95Ms":20,"slowRoutes":[]}' ' ERROR private example';;
    exec)
      if [[ "$*" == *setu_redis_1* ]]; then printf 'used_memory:1234\nkeyspace_hits:50\n'
      elif [[ "$*" == *pg_stat_activity* && "$*" == *' -At '* ]]; then printf '15,1,0,0,0\n'
      elif [[ "$*" == *pg_extension* ]]; then printf '0\n'
      else printf 'mock postgres snapshot\n'; fi;;
  esac
}
timeout() { shift; "$@"; }
curl() { printf '%s' '{"status":"ok","checks":{"database":"ok"},"cache":{"hits":12,"misses":3,"errors":0,"invalidations":4,"timeouts":0,"coalesced":2,"oversized":0},"performance":{"lastWindow":{"eventLoopP95Ms":20,"eventLoopP99Ms":30,"eventLoopMaxMs":40,"eventLoopUtilizationPct":15,"poolPeakWaiting":2,"poolPeakBusy":15,"peakRequestsInFlight":4}}}'; }
vmstat() { echo '0 0 0 0 0 0 0 0 0 0 0 0 0 10 90 0 0'; }
export -f docker timeout curl vmstat
bash load-tests/k6/scripts/collect-server-performance.sh 5 1 &
pid=$!
sleep 8
kill -TERM "$pid" 2>/dev/null || true
wait "$pid"
archive=$(find "$CAPACITY_REPORT_ROOT" -name '*.tar.gz' | sort | tail -1)
test -n "$archive"
tar -tzf "$archive"
dir="${archive%.tar.gz}"
awk -F, 'NF!=31{exit 1} END{if(NR<2)exit 1}' "$dir/server-metrics.csv"
grep -q 'used_memory:1234' "$dir/redis-performance.txt"
grep -q 'RuntimePerformanceService' "$dir/backend-monitoring.log"
if grep -q 'private example' "$dir/backend-monitoring.log"; then exit 1; fi
echo 'Mock archive and CSV verification passed.'
