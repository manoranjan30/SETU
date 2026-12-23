# Redis expansion and PostgreSQL tuning

[Pilot deployment](redis-pilot-deployment.md) | [Backup guide](automated-backup-guide.md) | [Rollout plan](redis-postgresql-rollout.md)

Target: the existing single SETU API on Purvankara-VM3 (approximately 8 GB RAM, PostgreSQL 15, database `setu_staging`, volume `setu_postgres_data`). No schema migrations, permission changes, frontend changes or Flutter changes are introduced here. New features default to off. Complete a fresh backup and off-server recovery validation before maintenance; a local backup alone is not disaster recovery.

## Scope

| Switch suffix | Cached read models | TTL |
| --- | --- | --- |
| DESIGN, CONCRETE_GRADES | Existing reference lists | Existing 60/30 s |
| DASHBOARD | Executive summaries after scope resolution, legacy portfolio metrics | 10–15 s |
| EPS | Project tree after existing access checks | 30 s |
| PLANNING | Stats, schedule-selection tree, gap analysis, Tower Lens | 15–30 s |
| PROGRESS | Approved burn rate and efficiency insights | 15 s |
| QUALITY, EHS | Overview summaries (not registers) | 10–15 s |
| SNAG | Project analytics (not unit or point workflow) | 15 s |
| TEMPLATES | WBS and work-order templates | 30 s |
| FINISHING | Schedule link options, only for full project access | 30 s |

All switches are prefixed with `REDIS_CACHE_`. Existing JWT/permission guards and scope checks run before cache access. Executive keys incorporate the resolved visible scope; project keys are isolated. Finishing mutations and reports use live queries. Operational tables, BOQ/WO quantities, mapping writes, approvals, admin, permissions, sessions, uploaded evidence, dated EHS registers and report downloads remain live. PostgreSQL remains authoritative.

Successful business writes in the API rotate the local cache revision after commit (or immediately for autocommitted writes). Audit and notification log inserts do not rotate it. Old entries expire automatically; an in-flight old read cannot populate the new revision. Redis failures fall back to SQL. Direct SQL or another API process cannot participate in this process-local invalidation; external writers require disabling caching during maintenance, or accepting bounded TTL freshness for these display-only models. Do not add API replicas while these flags are enabled. This policy favors correctness over hit rate during write-heavy use.

## 1. Preparation

After committing and pushing the changes, in PuTTY:

```bash
cd /opt/setu/app/SETU
git status
git pull origin master
bash scripts/setu-postgres-tune.sh check
docker image tag "$(docker inspect setu_app -f '{{.Image}}')" setu-app:pre-expansion
cp -p /root/setu-runtime/redis.env /root/setu-runtime/redis.env.pre-expansion
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml config --quiet
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml build app
```

Stop if Git reports conflicts or the build fails. Do not overwrite the server's base Compose file or use `down`. Keep the tagged image and backup settings. The build can consume CPU; schedule it outside peak use.

## 2. PostgreSQL maintenance

Notify users and stop other database writers, including integrations or scheduled jobs. The following script verifies the exact volume, configuration sources, privilege and memory class; saves the original `postgresql.auto.conf`; stops only SETU; applies settings using `ALTER SYSTEM` and restarts the same database container. It verifies effective settings and rolls back configuration if tuning fails. It starts SETU and waits for health. Run in a maintenance window, not during active data entry.

```bash
bash scripts/setu-postgres-tune.sh apply --maintenance
bash scripts/setu-postgres-tune.sh check
```

| Setting | Proposed |
| --- | --- |
| shared_buffers | 512 MB |
| effective_cache_size | 4 GB (planner estimate, not allocated RAM) |
| work_mem | 4 MB per operation |
| maintenance_work_mem | 128 MB |
| max_connections | 100 |
| application pool | 15, set in next step |

The settings survive container restarts within the existing volume. Do not also apply the Compose postgres-tuning override: it replaces the database command and can override these settings. [PostgreSQL ALTER SYSTEM](https://www.postgresql.org/docs/15/sql-altersystem.html) and [memory settings](https://www.postgresql.org/docs/15/runtime-config-resource.html) explain these settings. Autovacuum stays enabled as configured; no VACUUM FULL, reindex, connection termination or data deletion is performed.

## 3. Deploy application and activate gradually

First deploy with all new switches at their default off and pool 15:

```bash
sed -i '/^DATABASE_POOL_SIZE=/d' /root/setu-runtime/redis.env
printf 'DATABASE_POOL_SIZE=15\n' >> /root/setu-runtime/redis.env
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
curl -4 -fsS http://127.0.0.1:3000/api/health
```

Wait for readiness before checking. Confirm the pilot flags and connection are still enabled. Check normal operations, then enable the new switches using the existing password:

```bash
for feature in DASHBOARD EPS PLANNING PROGRESS QUALITY EHS SNAG TEMPLATES FINISHING; do
  sed -i "/^REDIS_CACHE_${feature}=/d" /root/setu-runtime/redis.env
  printf 'REDIS_CACHE_%s=true\n' "$feature" >> /root/setu-runtime/redis.env
done
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
curl -4 -fsS http://127.0.0.1:3000/api/health
```

For gradual validation, run the loop with only a few feature names first, then the full list. Each app replacement briefly interrupts service; schedule accordingly. Do not use `--remove-orphans` because the host still has a legacy PDF container.

## 4. Verification

Open the same dashboard and project trees repeatedly. Check data after updates, different projects and vendor roles, including a vendor without access to the project. Verify RFI, snag, pour card and EHS workflows, reports, file uploads and finishing edits. Test Redis outages on a separate environment. Check metrics:

```bash
curl -4 -fsS http://127.0.0.1:3000/api/health
docker stats --no-stream setu_app setu_postgres setu_redis_1
docker logs --since 10m setu_app
bash scripts/setu-postgres-tune.sh check
docker exec setu_redis_1 sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli info stats'
```

Expect database ok, cache connected, all chosen features true, increasing hits/misses/writes and zero recurring cache errors. Invalidations should increment on normal business writes. Compare hit rates, CPU, memory, request p95/p99, error rate, database temp files and connections under identical workloads before and after. Do not infer 500-user capacity from idle metrics. Large payloads over 1 MB are not cached. Investigate slow query plans and indexes using measured workload, rather than adding speculative indexes.

## 5. Rollback

Disable the cache without changing data:

```bash
sed -i 's/^REDIS_CACHE_ENABLED=.*/REDIS_CACHE_ENABLED=false/' /root/setu-runtime/redis.env
set -a
source /root/setu-runtime/redis.env
set +a
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
```

To roll back PostgreSQL settings, use the same maintenance process:

```bash
bash scripts/setu-postgres-tune.sh rollback --maintenance
```

The root-only snapshot is retained at `/root/setu-runtime/postgres-tuning/postgresql.auto.conf.before`. Rollback restores that exact file; review any later manual config changes before restoring it. The script never restores database contents. If application deployment fails, recover the previous compatible tagged image with the previous environment file (inspect migrations first). No need to delete Redis or the database volume.

For subsequent deploys, source the protected env and consistently use both compose files; a base-only deployment would remove Redis configuration.
