# Redis and PostgreSQL Performance Rollout

[Back to Index](../README.md) | [Backup and Disaster Recovery](database-backup.md) | [Server Deployment](server-deployment.md)

Status: optional Redis pilot, expanded display-only caching and PostgreSQL tuning script implemented locally; see [pilot deployment](redis-pilot-deployment.md) and [expansion deployment](redis-postgresql-expansion.md). Production activation and capacity verification remain separate operator steps.

## 1. Scope and constraints

The staging VM currently has 4 vCPUs, 7.8 GiB RAM, 4 GiB swap and a 1 TB virtual disk. Its reported database size is 140 MB. The prior mixed-read k6 run measured 18.8 requests/sec with p95 latency of 14.49 seconds and about 10% failures. It actually ramped to 300 VUs rather than the requested 25, and ran from the server. It is not a valid acceptance baseline for the new rollout. Idle VM measurements do not establish capacity.

Source review: `docker-compose.yml` defines app and db services, a named PostgreSQL volume, and a bind-mounted upload directory. `backend/src/app.module.ts` uses PostgreSQL/TypeORM without an explicit application connection pool budget or Redis module. The AI block runner in `backend/src/planning/wo-ai-mapping.service.ts` keeps its active run state in process memory. The startup script runs database migrations under a PostgreSQL advisory lock. Existing server-specific configuration differs from the checked-in defaults.

Non-negotiable constraints:

- PostgreSQL stays the durable source of truth. Redis contains reconstructable cache data initially.
- No renaming or replacing the database, existing volume, upload mount, public endpoint, JWT settings or project IDs.
- Do not synchronize/recreate schema, clear tables, reset approval history, alter vendor assignments or change the Planning Schedule UI.
- All existing permission and Release Strategy checks execute before cached data is returned. Never use cached allow/deny results as the authority for an approval.
- Do not change Flutter or desktop/mobile-web API contracts. No new required client configuration.
- Each phase is independently deployable and reversible. Do not combine Redis, database tuning, operating system upgrades, and application changes into one release.

## 2. Target architecture

```mermaid
flowchart TB
    U[Web and mobile clients] --> N[Nginx: existing endpoint]
    N --> A[SETU API: existing port]
    A --> P[Live authorization and project checks]
    P --> Q[Authoritative queries / writes]
    P --> C[Optional cache-aside service]
    C --> R[(Private Redis cache)]
    C -->|Miss or unavailable| Q
    Q --> D[(Existing PostgreSQL)]
    Q -->|After commit| I[Invalidate affected cache]
    I --> R
    A --> F[(Existing upload storage)]
    A -. Later phase .-> J[Durable job records]
    J -. Later phase .-> W[Bounded background workers]
    W --> D
    W --> F
```

Redis cache failure must not become an application outage. Later job coordination requires different retention and durability properties from an evictable cache; do not place critical jobs in an eviction-prone cache.

## 3. Phase-by-phase delivery

| Phase | Implementation | Release gate |
| --- | --- | --- |
| 0 | Backup, isolated restore, record exact deployed image and previous settings | Recovery drill signed off |
| 1 | Instrument application, database and VM; correct representative k6 workload | Establish reproducible baseline |
| 2 | Optional Redis service, cache adapter, diagnostics and bypass switch | App works with Redis disabled, enabled, and unavailable |
| 3 | Pilot caching of low-risk shared master/reference data | Freshness, tenant boundaries and workflow regression tests |
| 4 | PostgreSQL connection budget, query/index optimization and measured memory tuning | Equal correctness; reduced query work; no resource exhaustion |
| 5 | Expand caching to read-only aggregates and expensive listing data | Equivalent live results; successful invalidation on writes |
| 6 | Durable background jobs for AI and reports, with bounded concurrency | Restart/resume and duplicate prevention tests |
| 7 | Comparative load test; decide scaling and rollout | Agreed service-level objectives and headroom sustained |

### Phase 0: backup and recovery

Follow the [recovery runbook](database-backup.md). Protect the database, attachments, deployed image, server-specific Compose, Nginx, credentials and host settings. Confirm remote encrypted backup and perform a full restore on separate infrastructure. Record migration history and reference counts for project, snag, RFI, card, vendor and quantity mapping data. No application change is deployed before this gate.

### Phase 1: measure the actual workload

Add structured API timing, route-level p50/p95/p99, error status counts, process CPU/RSS/heap, Node event-loop delay, database pool wait, query duration, workload throughput, disk I/O and swap monitoring. Do not log tokens, credentials, photos, signatures or documents. Baseline database activity from `pg_stat_activity`, `pg_stat_database`, table/index statistics and, if supported, `pg_stat_statements`. Enabling the latter may require restarting PostgreSQL with a preload setting; perform only in a separately approved window. Capture query plans for expensive read queries on a restored copy and verify candidate indexes.

Use the existing load-tests/k6 scripts as an operations verification tool. Fix incorrect endpoints and ensure the selected VU/duration options really control all scenarios. Use distinct representative internal/vendor accounts, realistic think times and a mix of read and write workflows. Use the isolated restored environment for writes, PDF generation and test records; never stress live staging approvals with synthetic mutations. Run the load generator from a different machine.

### Phase 2: optional Redis infrastructure

Add a separate Compose override (for example, `docker-compose.redis.yml`) rather than replacing the server's Compose file. Use a maintained, pinned Redis image after compatibility/security review. Attach only to the required private Compose network, with no published port 6379. Configure authentication using protected server-side secrets, health checks, bounded retry/timeouts, memory limits and a cache-only eviction policy. Use short-lived namespaced keys and a fresh namespace on enabling/disabling or schema revision.

Proposed initial budget on this 8 GiB shared VM: Redis `maxmemory 256mb`, an approximately 512 MiB container budget with housekeeping headroom; evaluate measured RSS before increasing to 512 MB of cache data. Treat these as a trial budget, not the final configuration. Cache-only Redis does not require a durable copy of its contents.

Implement a shared NestJS cache service with a feature switch (proposed `REDIS_CACHE_ENABLED=false` by default), authenticated connection, short timeout, bounded reconnect policy, metrics and fallback. Redis unreachable: bypass cache and serve PostgreSQL, with concurrency controls to protect the DB. Cache failures log a bounded warning, never block startup, never invalidate authoritative data. No generic response-cache interceptor over all API responses.

After deploying with the switch off and verifying existing flows, enable only the pilot. Test the rollback switch and Redis restart without changing application URLs or touching persistent volumes.

### Phase 3: read-only pilot and security

Start with project-scoped EPS/reference structure and snag process configuration, checklist template metadata or similar low-volatility datasets. Validate live permission checks before accessing cache keys. Configuration edits invalidate their exact project namespace after successful commit; no write result is returned as successful solely because a cache write succeeded. TTL initially 30-120 seconds with staggered expiration, plus invalidation. Make TTL configurable; prevent stale refill after invalidation using version/generation checks and deduplicate simultaneous fills. Use safe expiry or namespace rotation when invalidation fails. A cache miss obtains fresh authorized results from PostgreSQL.

Keys include environment, module, project, response version and all query filters. For scope-dependent data include the actual authorized scope or bypass caching. Never share a cached response between vendor users from different projects or full/limited assignments. Do not cache raw user profiles, credentials, JWTs, signature payloads, restricted drawings, pending approval decisions, permissions, per-user action flags, or mutable financial allocations in this phase.

Tests: user A warms cache, user B without access cannot read; vendor granted access to one project cannot retrieve another; permission revocation effective immediately; config save/delete invalidates; negative and missing results handled correctly; concurrent cold-cache requests bounded; Redis failure and recovery give equivalent authorized output.

### Phase 4: PostgreSQL optimization

Do not increase max_connections simply because 500 users may be logged in. A request uses a database connection temporarily; connected users and connections are different measurements. Establish a bounded TypeORM pool per backend instance (initial trial 10-15 connections) and total connection budget across API/workers/admin/migrations. Measure queue wait before increasing. Consider PgBouncer only after connection pressure is measured; transaction-pool compatibility, prepared statements and advisory/session locks must be validated. Use direct PostgreSQL for migrations if external pooling is later added.

Reported parameters and proposed trial values:

| Parameter | Current | Trial starting value |
| --- | --- | --- |
| shared_buffers | 128 MB | 512 MB; consider 1 GB after measurement |
| effective_cache_size | 4 GB | 4 GB initially (planner estimate, not allocated memory) |
| work_mem | 4 MB | Keep 4 MB; tune per proven query |
| maintenance_work_mem | 64 MB | 128 MB if maintenance headroom is adequate |
| max_connections | 100 | Keep 100 with bounded app pool |
| Application pool | Not explicitly configured | 10-15 per instance, measured |
| Container /dev/shm | Reported default 64 MB | Review before parallel queries; explicit sizing only if required |

These are candidates for isolated measurement, not commands to execute immediately. The current database is only 140 MB; raising shared_buffers alone is unlikely to solve the observed latency. Prioritize expensive query plans, excessive result payloads, N+1 reads, missing indexes, aggregation work and application event-loop delays. PostgreSQL work_mem applies per sorting/hashing operation, so raising it globally could increase memory pressure.

Back up active DB configuration, inspect parameter source and restart requirements. Apply settings via documented Compose override or managed PostgreSQL configuration while preserving the exact named volume and credentials. Restart only in an approved window when necessary, then verify effective settings and table/data invariants. Measure connection saturation, locks, temporary-file spill, buffer/cache counters, autovacuum and query duration. Add only justified indexes, use a versioned migration, and consider concurrent index creation with correct nontransactional migration settings after validating existing migration tooling. Failed concurrent builds can leave invalid indexes; check explicitly. No destructive migrations or data updates as performance tuning.

Rollback: revert parameter overrides and restart/reload according to parameter requirements. Disable any new query path if result equivalence fails. Do not restore an old dump for a normal tuning rollback.

### Phase 5: broader caching

Gradually enable dashboard/portfolio summaries, finishing tracker aggregates, read-only EHS and quality summaries, and selected planning metadata after measuring their read frequency and payload sizes. Keep time-sensitive expiry computations aware of date boundaries. Use project and filter scope, short TTL, after-commit invalidation and a defined freshness contract. Latest approval states, individual snag point actions, offline sync acknowledgements and quantity confirmation continue reading live state. Compare cache-on and cache-off results on the same data, including project/vendor isolation and date transitions. Only cache outputs proven safe.

### Phase 6: background work (separate change)

Move long-running AI mapping and report generation away from interactive request handling. Store durable job intent/status, checkpoints, ownership and user-selected scope in PostgreSQL. Use a durable job queue/worker mechanism with separate Redis instance or equivalent transport when needed; a queue requires non-evictable coordination state, separate memory limits and tested restart recovery. Preserve existing public API response shapes and introduce optional job/status endpoints only; do not force old mobile clients into a new protocol.

Initially limit to one resource-intensive worker plus controlled per-project jobs, CPU/memory budgets and database pool allocation. For AI, preserve explicit pause/resume, provider cost accounting, no silent paid retries, and human mapping confirmation. Never repeat a committed approval or offline operation after restart. PDF/Excel and upload-heavy workloads must be throttled and isolated from interactive users; preserve current report format, paths and permission checks. Workers revalidate authorization at execution time, use idempotent operation IDs, and recover safely after failure. A cache eviction must never delete a durable job record.

### Phase 7: validation and scaling

Compare on identical data/workload, with Redis off, Redis on, PostgreSQL tuned, and then background workers. Run 5, 10, 15 ... 100 VUs with a warm-up and at least 5 minutes measured steady-state per step, stopping early if thresholds deteriorate. Repeat key steps and sustain the highest accepted step 30-60 minutes. Larger steps up to 200 and 500 only after the lower target is stable; no destructive or unapproved load traffic on staging.

Proposed acceptance criteria (validate/agree before rollout):

| Metric | Gate |
| --- | --- |
| Interactive API p95 | <= 2 seconds |
| Interactive API p99 | <= 5 seconds |
| Unexpected request failures | < 1%; zero data-corruption/permission violations |
| CPU | Sustained < 70-75% with burst headroom |
| Memory | No OOM, sustained swap-in/out or progressive heap growth; retain ~1-1.5 GiB available on 8 GiB VM |
| PostgreSQL | No persistent pool saturation, long lock queues or excessive temp spill |
| Redis | Bounded memory, stable latency; measure hit ratio by cacheable route |
| Business correctness | All permission/workflow and before/after data checks pass |

Report min/optimal/max tested VU capacity by workload (not logged-in users alone), request rate, payload throughput, response latency, cost and resource utilization. Do not declare 500-user capacity based on hardware or cache hit ratio alone. If CPU saturates, consider 8-16 vCPUs/16-32 GiB RAM as a separate scaling trial, then multiple API replicas only after sharing transient state, ensuring upload access, coordinating schedulers and distributing job ownership. Preserve existing URL via Nginx. Existing VM is not sized for unbounded replicas and worker processes.

## 4. Release safety and rollback checklist

- [ ] Verified coordinated backup and remote encrypted copy.
- [ ] Restore drill passed on isolated environment.
- [ ] Baseline performance report and application version captured.
- [ ] Server-specific secrets, mounted volumes and project ID preserved.
- [ ] Build/test pipeline passes; no unrelated module or Flutter change.
- [ ] Authorization, release strategy, offline sync, RFI/card/snag, EHS, progress, planning, reports and attachments validated with cache on and off.
- [ ] Test outage and cold-cache recovery without data loss.
- [ ] Review active query plans and Postgres settings before tuning.
- [ ] Deploy one phase at a time with a captured previous image/configuration.
- [ ] Observe logs, metrics and user-facing health; revert phase if gate fails.

Normal rollback disables cache, restores prior configuration/application image, and preserves PostgreSQL and uploads. Restore a backup only for an actual data recovery incident with explicit approval of the recovery point and loss of subsequent changes.

References: [Redis cache-aside](https://redis.io/docs/latest/develop/use-cases/cache-aside/), [Redis eviction](https://redis.io/docs/latest/reference/eviction/), [Redis security](https://redis.io/docs/latest/manual/security/), [PostgreSQL 15 resource consumption](https://www.postgresql.org/docs/15/runtime-config-resource.html).
