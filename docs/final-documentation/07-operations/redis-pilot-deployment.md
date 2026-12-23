# Redis Pilot Deployment

[Rollout plan](redis-postgresql-rollout.md) | [Backup and recovery](automated-backup-guide.md)

For the next deployment after the pilot is active, use [Redis expansion and PostgreSQL tuning](redis-postgresql-expansion.md).

The optional Redis infrastructure and two reference-data caches are implemented locally. No staging server changes have been made. Complete the encrypted backup and isolated restore gate first.

## What is enabled

- Redis cache service is off by default; no additional service is required to start SETU normally.
- Drawing category lists and project-specific concrete grade lists have independent opt-in switches, 60/30-second TTLs, and application-side invalidation after their normal writes.
- Existing permission guards remain unchanged. Actual pour-card validation and approval logic, snag workflow/configuration, project permissions, user sessions and financial calculations remain live PostgreSQL reads.
- Optional database pool sizing and a separate PostgreSQL tuning override are available.
- Cache is scoped to a single API process in this pilot. Process restart creates new cache namespaces; do not scale API replicas with caching enabled until distributed invalidation is implemented. Cache outages fall back to PostgreSQL. The cache is not a durable queue.

## Recovery gate and preparation

Complete the full backup, verify its off-server encrypted copy and restore the database and files on an isolated environment. Baseline performance must be captured before claiming any capacity improvement. Confirm the actual database volume is `setu_postgres_data` on the reported VM, as well as the server's database connection settings and upload bind mount. Do not replace the server's base Compose file with repository development defaults.

After the code is committed and pushed, inspect `git status`; pull only if no conflicting server-specific changes. Use a maintenance window for app replacement. Preserve the previous app image by tagging it before rebuilding:

```bash
cd /opt/setu/app/SETU
docker image tag "$(docker inspect setu_app -f '{{.Image}}')" setu-app:pre-redis
```

Create a root-only Redis settings file outside the repository. Do this once; retain the password and do not echo it to chat.

```bash
umask 077
install -d -m 700 /root/setu-runtime
if [ ! -e /root/setu-runtime/redis.env ]; then
  (
    set -e
    set -C
    redis_password="$(openssl rand -hex 32)"
    test -n "$redis_password"
    printf 'REDIS_PASSWORD=%s\nREDIS_CACHE_ENABLED=false\nREDIS_CACHE_DESIGN=false\nREDIS_CACHE_CONCRETE_GRADES=false\n' "$redis_password" > /root/setu-runtime/redis.env
  )
fi
set -a
. /root/setu-runtime/redis.env
set +a
```

If the file exists, the command leaves it untouched. The initial override uses Redis 7.4.12 Alpine, 256 MB maximum cache memory, 512 MB container memory, private network and password. The image tag must be available and approved before deployment. There is no exposed Redis port or durable cache volume.

## Stage 1: Redis service only

```bash
cd /opt/setu/app/SETU
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml config --quiet
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps redis
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml ps
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'
docker inspect "$(docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml ps -q redis)" --format 'Memory={{.HostConfig.Memory}}'
```

Expect PONG and Memory=536870912. The override declares version 3.3 to match the existing Linux server's Compose 1.25/base file; compatibility mode applies the deploy memory limit outside Swarm. This only creates Redis; it does not recreate SETU or the database. Do not start the entire stack blindly. If the legacy Compose version rejects an override field or the memory limit is zero, stop and investigate instead of changing the base file.

## Stage 2: Deploy optional cache code, disabled

```bash
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml build app
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
curl -4 -fsS --max-time 15 http://127.0.0.1:3000/api/health
```

Wait for the existing startup migrations/readiness process. Verify app and database health, existing workflows and file access. Compare the live database volume name before and after. No new database migrations are introduced by the Redis pilot.

## Stage 3: Enable pilot only

After disabled-mode verification, edit the root-only settings file to enable `REDIS_CACHE_ENABLED=true`, `REDIS_CACHE_DESIGN=true` and `REDIS_CACHE_CONCRETE_GRADES=true`. Source it again using set -a / set +a, then:

```bash
docker-compose --compatibility -f docker-compose.yml -f docker-compose.redis.yml up -d --no-deps app
curl -4 -fsS --max-time 15 http://127.0.0.1:3000/api/health
```

The health response retains its existing fields and adds aggregate cache counters, connection status and pilot flags. Open drawing categories and concrete grades repeatedly with an authorized account and inspect the counters again. Verify edits reflect correctly and vendor access does not change. In the isolated staging copy test a Redis outage and restart; authorized reads must still succeed. No cache-hit improvement for other modules is claimed yet.

## Optional PostgreSQL tuning (separate maintenance)

The new `docker-compose.postgres-tuning.yml` specifies proposed settings from the rollout plan (512 MB shared buffers, 4 GB effective cache, 4 MB work_mem, 128 MB maintenance memory, 100 connections, and pool 15). Review existing database command, active settings, volume and available RAM first. Override replaces the database command; preserve any existing required flags before using it. It is **not applied automatically**. Applying it requires a database restart/recreation and is not part of the first Redis activation. Benchmark on isolated data first and review measured behavior before issuing a staging database restart.

## Rollback

Disable all three cache switches in the protected env file and recreate only the app with the same Redis override. PostgreSQL and files remain intact. Stop Redis using the same Compose file pair after the app operates with caching off. Do not use `down -v`. If app deployment itself fails, restore the previously tagged compatible app image and previous runtime settings, after checking pending migrations. Restore actual backup data only if a data recovery incident requires it.
