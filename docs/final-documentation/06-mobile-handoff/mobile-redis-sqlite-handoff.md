# Flutter handoff: Redis rollout and SQLite project-list error

[Mobile API contract](mobile-api-contract.md) | [Backend Redis rollout](../07-operations/redis-postgresql-expansion.md)

## Incident

Android SETU v1.0.8 (47) showed “No projects assigned” alongside `SqliteException(5): database is locked` on `PRAGMA user_version`. This is SQLite's `SQLITE_BUSY` on the device, during a schema-version read. It is not a Redis error and does not establish that permissions were revoked. The particular connection or transaction holding the lock is not yet known. Timing after the server rollout is not proof of causation. See [SQLite result codes](https://sqlite.org/rescode.html#busy).

## Backend changes already deployed

- Redis is a private, optional server-side read cache. Flutter still uses the same authenticated HTTP APIs; it must not connect to Redis, change tokens/headers for Redis, or replace its local SQLite store. PostgreSQL remains authoritative. Approval decisions and permission checks are not cached.
- The flat accessible project list, `GET /api/eps`, is **not** Redis-cached. The separate `GET /api/eps/:id/tree` is project-scoped, cached for up to 30 seconds when its flag is enabled, and retains its existing access checks. The profile endpoint is separate.
- Cacheable reads fall back to PostgreSQL when Redis is unavailable. Server-side writes invalidate read models after commit. Redis and the mobile offline cache have independent lifecycles. No Flutter SQLite migration or API contract change was required for the Redis rollout.
- `GET /api/health` exposes aggregate Redis and runtime counters for operators. Redis “connected” does not prove a user's project list loaded; mobile should not gate access or sync on these counters.

## Flutter investigation and implementation

1. **Separate server and local failures.** On the affected build, capture the resolved API origin, UTC timestamp, HTTP status, parsed EPS node count and PROJECT count for `GET /api/eps`, without logging tokens or response bodies. Compare with the same account against the same server, including vendor project scope. If HTTP returns an unexpected empty list, ask the backend team to correlate server logs: the current EPS controller catches service errors and can return `[]`. Do not interpret network, auth, parser or SQLite failures as no assignment.
2. **Fix the project-list state handling.** In `flutter/lib/features/projects/presentation/bloc/project_bloc.dart`, `_onLoadProjects` calls `_cacheProjects` before emitting `ProjectsLoaded`, inside the same error handler as the HTTP call. A successful API load can therefore appear to fail because an offline write failed. Display successful online results independently; handle local persistence errors separately and keep a retry path. In `projects_list_page.dart`, give `ProjectError` a recoverable error state, not the empty-project fallback. Keep last known projects only within the same signed-in account and allowed offline window; do not fall back on explicit access denial.
3. **Trace SQLite ownership and startup.** Current source creates one `AppDatabase` in `main.dart` and opens it lazily with `NativeDatabase.createInBackground`. The visible WorkManager callback signals via preferences; it does not itself open Drift. Verify the shipped APK has the same wiring, then trace cold start, migration, resume, auto-download, manual refresh, sync, and any native or secondary-engine paths. Add sanitized timing breadcrumbs around open/migrate and transaction start/end to identify the lock holder. Share the existing ready database, serialize initialization/migrations, coalesce overlapping refresh/sync triggers, and keep transactions short. Use bounded busy handling only for safe local operations; avoid blind retries of upload or approval requests. See [Drift isolate guidance](https://drift.simonbinder.eu/isolates/).
4. **Protect offline data.** Do not clear app storage, uninstall, recreate the database, or delete SQLite sidecar files as a fix. Preserve pending drafts, evidence and sync operations. No reset should be required to upgrade affected devices.

## Acceptance checks

- Upgrade from v1.0.8 (47) with queued offline work; data remains intact and syncs once after reconnect.
- With a valid non-empty API response and a simulated SQLite lock, assigned projects remain visible; with no usable data, show a retryable error. A confirmed successful empty result gets the empty state.
- Test cold start, reconnect/resume, rapid refresh and concurrent background download on the affected Android device, including vendor roles and account switching.
- Report the triggering code path, sanitized stack and HTTP outcome, and regression test results. No Redis configuration changes are needed in Flutter.
