# Handoff: one-call "work packages for a project" endpoint (mobile offline download)

**From:** SETU Flutter mobile · **To:** Web / backend team · **Date:** 30-12-2026
**Mobile version waiting on this:** 1.0.13+ (works without it, just slowly)

## 1. The problem

When the mobile app downloads data for offline use, it fetches the **work packages** (execution-ready activities) **once for every leaf EPS node** (each floor or zone) of every project:

```
GET /planning/:projectId/execution-ready?wbsNodeId=<leafNodeId>
```

A tower project has hundreds of leaf nodes, so one offline download sends hundreds of these requests. On site networks this step:

- took most of a **9-minute** first download, at around 16 KB/s, and
- still took **~9 minutes on a refresh where nothing had changed**, because every request is a full round trip even when the answer is a 304.

The server also does the expensive work again on every request. `PlanningService.findActivitiesWithBoq` (`backend/src/planning/planning.service.ts` ~L3135) does all of this per call:

1. `getWoProjectTree(...)`: loads the **whole project tree**,
2. works out descendants and ancestors in memory,
3. runs the large activity ⋈ plan ⋈ boq ⋈ measurement query,
4. runs the execution-entry quantity query.

For N leaf nodes that is N full tree loads and 2N heavy queries. The mobile app now runs 6 of these in parallel (1.0.13) to cut the wait, so the load arrives in bursts.

## 2. What we need

A **single request per project** that returns the same data as calling `execution-ready?wbsNodeId=X` for every leaf node X, grouped by node.

### Proposed endpoint

```
GET /planning/:projectId/execution-ready/by-node
Permission: PLANNING.MATRIX.READ   (same as execution-ready)
```

Optional query parameter: `nodeIds=12,13,14` (comma-separated). It limits the response to those nodes. When it is left out, the endpoint returns **every leaf node of the project tree that has at least one activity**.

### Response shape

```jsonc
{
  "projectId": 42,
  "generatedAt": "2026-12-30T10:15:00.000Z",
  "nodes": [
    {
      "epsNodeId": 1201,                // the leaf node id (what wbsNodeId was)
      "activities": [ /* EXACTLY the array execution-ready?wbsNodeId=1201 returns today */ ]
    },
    { "epsNodeId": 1202, "activities": [ ... ] }
    // nodes with no activities may be omitted
  ]
}
```

Each activity object must keep the **current shape unchanged**: `id`, `activityName`, `activityCode`, `status`, `percentComplete`, `startDateActual`, `finishDateActual`, `wbsPath`, `parentWbs`, `epsNodeId`, `sequence`, `plans[]`. The mobile parser is shared with the existing endpoint.

### Required behaviour (acceptance criteria)

1. **Same result as the existing endpoint.** For every leaf node `L` returned: `nodes[L].activities` must deep-equal the response of `GET /planning/:projectId/execution-ready?wbsNodeId=L`, comparing activities sorted by `id` and `plans` sorted by plan `id`. Add an automated test that checks this on a seeded project with distributed (master/copy) activities, WO-linked plans, BOQ-only and measurement-linked items.
2. **The project tree is loaded once per request.** Compute descendants and ancestors per leaf in memory from that single `getWoProjectTree` result.
3. **Set-based queries, not one per node.** Run the activity query once with `IN (:...allLeafIds)`, then assign each row to its leaf in code using the **same membership rule** as today: a row belongs to leaf `L` if `activity.projectId = L` or `plan.execution_eps_node_id = L` or `boqItem.epsNodeId = L` or `meas.epsNodeId = L`. Also keep the per-leaf **ancestor** condition used in the master-plan join (`... IN (:...ancestors, activity.projectId)`). That condition differs per leaf, so it must be evaluated per leaf in code, or the leaf id must be carried into the query (for example via a `VALUES`/`unnest` list of leaf ids joined to their ancestors). Run the execution-entry quantity query once for all `planIds`.
4. **The same activity can appear under several nodes.** If an activity qualifies for more than one leaf, it must appear in each of those nodes' `activities` with that node's `epsNodeId`. Do not de-duplicate it across nodes.
5. **ETag / 304.** Send an `ETag` and answer `If-None-Match` with **304 Not Modified** when nothing changed. Express's default weak ETag is fine. The mobile offline download already sends `If-None-Match` and reuses its saved copy on a 304.
6. **Caching (optional, recommended).** Wrap it in the existing `this.cache?.read('planning', ...)` helper, as `schedule-tree` does. Invalidate it on the same events that should change execution-ready data: activity edits, WO distribution, plan/BOQ changes and execution-entry approval.
7. **Size.** Expected payloads are roughly 1–10 MB for a large project. gzip compression must stay on for this route.
8. **Do not change or remove** `GET /planning/:projectId/execution-ready`. Older app versions and the web app still use it.

## 3. Pre-existing issue to know about (no backend change required)

`findActivitiesWithBoq` groups rows by `activity.id` and takes `epsNodeId` from the **first row**. On the phone, activities are stored with the **activity id as the primary key**. So if the same activity really belongs to several floors, the copy for the last floor downloaded overwrites the others offline. Criterion 4 above gives the mobile team what it needs to fix this on its side, by storing activities per (activity, node). Please don't "fix" it by changing the existing endpoint's output.

## 4. What mobile will do once this ships

- Call `/execution-ready/by-node` **once per project** instead of once per leaf node.
- If the server answers **404** (an older backend), fall back automatically to the current one-request-per-leaf loop, so the app and backend can be released in either order.
- Expected effect: the work-package step goes from **hundreds of requests** to **one per project**, and a refresh with no changes becomes a single 304 per project.

## 5. Contact points in code

| Side | Location |
|---|---|
| Backend controller | `backend/src/planning/planning.controller.ts` → `@Get(':projectId/execution-ready')` (~L537) |
| Backend service | `backend/src/planning/planning.service.ts` → `findActivitiesWithBoq` (~L3135) |
| Tree loader | `backend/src/planning/wo-project-tree.ts` → `getWoProjectTree` |
| Mobile caller (current) | `flutter/lib/core/sync/background_download_service.dart` → `_downloadEpsNodeActivities` |
| Mobile API client | `flutter/lib/core/api/setu_api_client.dart` → `getExecutionReadyActivities` |

Please reply with the final route and response shape once it's merged; the mobile switch-over is small.
