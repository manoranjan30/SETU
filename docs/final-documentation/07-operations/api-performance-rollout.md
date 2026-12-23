# API performance and runtime monitoring rollout

[Redis expansion](redis-postgresql-expansion.md) | [Backup guide](automated-backup-guide.md)

Baseline from 23 December 2026: 55 VUs passed, 60 VUs exceeded p95/p99 targets; 14,049 requests, zero HTTP failures. At 60 VUs, host CPU peaked at 53%, RAM at 26.83%, connections at 15, and cache errors increased by 14. These samples identify candidates for investigation, not proof of database or Redis saturation.

## Changes

- Schedule: reuse activity fields for relationship endpoints, preserving complete nested activity objects, including legacy cross-project references and null links. No visual or scheduling calculation changes.
- BOQ and work orders: batch child collections without multiplying parent columns in joins. Planning matrix: batch distinct related records. Read-only queries use repeatable-read snapshots; no schema changes.
- RFI list and approval dashboard: share the live approval directory only within one request, including legacy role repair; avoid fetching full card bodies and unnecessary lookup columns. No approval result or authorization is retained in Redis. Existing repair and signature logic remains.
- Redis: coalesce duplicate in-flight lookups, distinguish timeout/read/write errors, avoid rotating display caches on token-only changes. All business writes still invalidate after commit. The adjustable timeout defaults to 350 ms, bounded to 150–1000 ms. No retries added. Existing 1 MiB value cap retained.
- Optional coalescing of concurrent schedule, BOQ, WO and matrix HTTP reads after the existing guards. No data retained after completion, and a committed write separates old and new reads. Single API process only. Disable during external database writes or when running multiple replicas.
- Optional monitoring: sampled pg pool queue depth and busy clients, Node event-loop delay/utilization, request concurrency, memory and bounded route timing aggregates in logs. No query parameters, bodies or user identifiers logged by this monitor.

## 1. Prepare and build

Commit/push the changes first. Use a maintenance window and a fresh backup. The existing database and Redis containers stay running.

```bash
cd /opt/setu/app/SETU
git status
git pull origin master
umask 077
docker image tag "$(docker inspect setu_app -f '{{.Image}}')" setu-app:pre-api-tuning
cp -p /root/setu-runtime/redis.env /root/setu-runtime/redis.env.pre-api-tuning
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml config --quiet
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml build app
```

Stop if pull, config or build fails. Do not replace the server's Compose base file.

## 2. Activate and verify

```bash
sed -i '/^SETU_COALESCE_READS=/d; /^SETU_PERFORMANCE_MONITOR=/d; /^REDIS_COMMAND_TIMEOUT_MS=/d; /^DATABASE_POOL_SIZE=/d' /root/setu-runtime/redis.env
printf 'SETU_COALESCE_READS=true\nSETU_PERFORMANCE_MONITOR=true\nREDIS_COMMAND_TIMEOUT_MS=350\nDATABASE_POOL_SIZE=15\n' >> /root/setu-runtime/redis.env
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
curl -4 -fsS http://127.0.0.1:3000/api/health
```

Wait for startup readiness; repeat the health check if needed. Expect database ok, cache connected, performance.enabled true, performance.pool.max 15, and a populated lastWindow after approximately 10 seconds. Check that project schedule fields/relationships, BOQ hierarchy/totals, WO items, RFI list and approvals behave identically. Test authorized and unauthorized vendor access, changes followed by fresh reads, and existing reports. Do not use the load test to submit actual progress or approvals.

## 3. Repeat benchmark (pool 15)

In one PuTTY session:

```bash
cd /opt/setu/app/SETU
umask 077
bash load-tests/k6/scripts/capacity-server-metrics.sh 10 | tee /root/setu-capacity-api-tuning-pool15.csv
```

Run the Windows concurrent capacity launcher with the same project/account/profile, starting 25 VUs, ending 100 VUs, step 5, duration 180 seconds. Stop sampling after the test. The extended CSV includes event-loop p95/p99/max delay, utilization, sampled pool peak waiting/busy, request concurrency and cache timeout/coalescing/oversize counters. Old CSVs can still be merged.

Collect runtime logs for the same period (choose duration to cover the full run):

```bash
docker logs --since 2h setu_app 2>&1 | grep 'RuntimePerformanceService' > /root/setu-runtime/performance-pool15.log
curl -4 -fsS http://127.0.0.1:3000/api/health
```

Interpretation: high pool waiting with idle CPU suggests testing a larger pool; high event-loop delay/utilization and low pool waiting suggest CPU/serialization or synchronous processing. Compare per-route server times with client k6 latency to identify network effects. Redis timeouts rising with event-loop delay are not proof Redis itself is overloaded. References: [Node performance hooks](https://nodejs.org/api/perf_hooks.html), [pg pool counters](https://node-postgres.com/apis/pool).

## 4. Optional controlled pool experiment

Only after reviewing the pool-15 results, test 20, then 25 if justified by measured queue depth. Keep a single backend process. Do not change Postgres max_connections=100 or restart PostgreSQL.

```bash
sed -i 's/^DATABASE_POOL_SIZE=.*/DATABASE_POOL_SIZE=20/' /root/setu-runtime/redis.env
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
```

Verify health and repeat the identical benchmark; name the metrics CSV/logs with the pool size. Substitute 25 only for the next approved experiment. Return to 15 if latency or resource use worsens. No assumption that more connections increase throughput. Do not scale replicas until shared invalidation and resource budgets are designed and verified.

## 5. Rollback

For operational coalescing or monitor issues, disable those flags and recreate only app. To restore the previous code and previous cache settings:

```bash
cp -p /root/setu-runtime/redis.env.pre-api-tuning /root/setu-runtime/redis.env
unset SETU_COALESCE_READS SETU_PERFORMANCE_MONITOR REDIS_COMMAND_TIMEOUT_MS DATABASE_POOL_SIZE
set -a
source /root/setu-runtime/redis.env
set +a
docker image tag setu-app:pre-api-tuning setu_app:latest
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps --no-build --force-recreate app
```

Check readiness afterward. This release adds no migrations, but inspect any unrelated pulled migrations before restoring an older image. Never use down -v or remove orphans on this server.
