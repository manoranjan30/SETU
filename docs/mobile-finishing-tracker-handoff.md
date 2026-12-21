# Flutter development handoff: Finishing Activity Tracker

## 1. Objective and scope

Implement the dedicated Finishing Tracker in SETU Flutter, using the already implemented backend. This is not the existing quantity-based Progress module and is not a new snag workflow. The same activity configuration and progress recorded on desktop or mobile web must appear in Flutter, and vice versa.

Desktop and mobile web currently support floor-, unit-, and room-level tracking, activity configuration, vendor/engineer assignment, optional dependencies, optional verification, timestamped update history, weighted analytics and CSV export.

Keep the existing Flutter authentication, project selection, role permissions, networking, theme and architectural conventions. Do not introduce a separate set of finishing activities or a separate unit/room hierarchy on the device. Configuration remains primarily a desktop responsibility; a permission-gated native configuration view can be added for parity, but field execution and analysis come first.

This handoff describes the current implemented contract, not a proposed API. The backend migration must be deployed before integrating with a live server. No Flutter files were edited to produce this handoff.

## 2. Source of truth

- [Backend controller](../backend/src/finishing/finishing.controller.ts): routes and guards.
- [Backend service](../backend/src/finishing/finishing.service.ts): project scope, activity applicability, dependency and update checks.
- [DTO validators](../backend/src/finishing/finishing.dto.ts): exact accepted write payloads.
- [Entities](../backend/src/finishing/finishing.entity.ts): persistent activity, progress and history shapes.
- [Workflow rules](../backend/src/finishing/finishing.logic.ts).
- [Web model and calculations](../frontend/src/pages/execution/finishing-model.ts).
- [Web reference screen](../frontend/src/pages/execution/FinishingTracker.tsx).
- [Operating notes](finishing-tracker.md).

Migration: `1782000000000-AddFinishingTracker`. Backend tables: `finishing_activity`, `finishing_progress`, `finishing_progress_history`.

## 3. Navigation and field UX

Add **Finishing Tracker** to the selected project's module dashboard, visible only with the finishing read permission. It can also be reached from the Progress hub as a separate feature. Do not replace Progress Reporting or navigate to a desktop WebView.

Recommended native layout:

- Top app bar: project name, Finishing Tracker, refresh and report export.
- Progress / Analysis tabs; Configuration only for a full-project configuration manager if native configuration is implemented.
- Compact summary: weighted physical completion, closed/total items, awaiting verification, overdue and on hold.
- Unified sheet with one row per unit and separate floor-work rows. Room entries appear within the relevant activity cell, with abbreviated labels and full room names accessible. Native phone layout may use a unit/activity list with the same embedded room entries. Permit updates only at the configured activity scope.
- Tower/block, floor and vendor filters; location search.
- Phone-friendly hierarchical list: select a tower, floor and optionally unit/room, then show applicable activities and status/percentage. Avoid squeezing all matrix columns into a narrow phone viewport. A landscape/tablet matrix is appropriate.
- Tapping an activity opens a bottom sheet or focused detail screen with location path, description, status, exact percentage, remarks, assigned vendor/engineer (if available), planned dates and history.
- Use distinct semantic colours with text status: neutral not started, blue in progress, amber on hold, green completed, deeper green verified, grey N/A. Ensure accessible contrast for light and dark themes.
- Provide real loading, empty, denied, offline, refresh, submission and failure states. Disable repeated submission while a write is in flight. Preserve form input on errors.

Illustrative flow:

```mermaid
flowchart TD
    P[Selected project] --> F[Finishing Tracker]
    F --> L[Floor / Unit / Room]
    L --> H[Choose location]
    H --> A[Applicable finishing activities]
    A --> D[Activity details and history]
    D --> U[Update progress]
    U --> C[Completed 100 percent]
    C --> V{Verification required?}
    V -->|No| X[Closed]
    V -->|Yes| Q[Awaiting verification]
    Q -->|Authorized verifier| X
```

## 4. Permission contract

| Permission | Action |
| --- | --- |
| `EXECUTION.FINISHING.READ` | Open tracker, view board and history |
| `EXECUTION.FINISHING.UPDATE` | Record or amend progress at allowed locations |
| `EXECUTION.FINISHING.MANAGE` | Create/edit/archive/delete activities, mark N/A together with UPDATE; full project scope required |
| `EXECUTION.FINISHING.VERIFY` | Verify completed activity; reopening verified progress also requires UPDATE |

Admin bypass follows the existing backend role convention. Other roles need the appropriate permissions and a current project assignment, including EPS location restrictions. For vendor accounts use the selected project's `projectPermissions[projectId]`, never the union of permissions from all projects. Vendor access templates can assign READ and UPDATE only; vendor users see activities assigned to their vendor, and cannot verify or configure.

The board's `fullAccess` property means full project location visibility, not permission to configure. Show configuration only when MANAGE and fullAccess are both true and the account is not a vendor. Backend is the final authority for every write. Engineer assignment is responsibility metadata, not an authorization grant. Do not infer permissions from vendor name or designation.

## 5. API contract

Use the app's existing authenticated API client, with the configured server URL and bearer access token. API paths below are relative to the existing `/api` prefix. Avoid adding the prefix twice. All IDs in path segments are positive integers.

| Method | Relative endpoint | Result |
| --- | --- | --- |
| GET | `/finishing/:projectId` | Board object |
| GET | `/finishing/:projectId/activities/:activityId/targets/:targetId/history` | History array, newest first |
| PUT | `/finishing/:projectId/activities/:activityId/targets/:targetId` | Saved progress object |
| POST | `/finishing/:projectId/activities` | Created activity |
| PUT | `/finishing/:projectId/activities/:activityId` | Updated activity |
| DELETE | `/finishing/:projectId/activities/:activityId` | Permanently delete activity, progress and history; returns id, status DELETED, deletedProgress and deletedHistory |

No separate endpoint is needed to initialize all location/activity pairs. There are no finishing bulk-write, evidence-upload, PDF-report, native notification, offline operation-ID or release-strategy endpoints currently.

### 5.1 Board response example

```json
{
  "project": { "id": 7, "name": "Equinox" },
  "locations": [
    {
      "id": 50, "name": "Floor 1", "scope": "FLOOR",
      "floorId": 50, "path": "Block A / Tower H / Floor 1",
      "tower": "Block A / Tower H"
    },
    {
      "id": 71, "name": "101", "scope": "UNIT",
      "floorId": 50, "unitId": 71,
      "path": "Block A / Tower H / Floor 1 / 101",
      "tower": "Block A / Tower H"
    },
    {
      "id": 81, "name": "Bedroom", "scope": "ROOM",
      "floorId": 50, "unitId": 71, "roomType": "Bedroom",
      "path": "Block A / Tower H / Floor 1 / 101 / Bedroom",
      "tower": "Block A / Tower H"
    }
  ],
  "activities": [
    {
      "id": 3, "projectId": 7, "name": "Wall painting",
      "description": "Complete final coat and touch-ups",
      "scope": "ROOM", "entryMode": "PERCENTAGE", "roomTypes": ["Bedroom"], "weight": 2,
      "sequence": 0, "predecessorId": null, "vendorId": 12,
      "engineerId": 25, "scheduleActivityId": null,
      "plannedStart": "2026-12-19", "plannedFinish": "2026-12-24",
      "verificationRequired": true, "active": true
    }
  ],
  "progress": [
    {
      "id": 190, "projectId": 7, "activityId": 3, "targetId": 81,
      "floorTargetId": null, "unitTargetId": null, "roomTargetId": 81,
      "percent": 60, "status": "IN_PROGRESS", "remarks": "Final coat pending",
      "updatedById": 25, "updatedByName": "Site Engineer",
      "revision": 1, "updatedAt": "2026-12-19T10:00:00.000Z"
    }
  ],
  "vendors": [{ "id": 12, "name": "Painting contractor" }],
  "engineers": [{ "id": 25, "name": "Site Engineer" }],
  "schedule": [{ "id": 500, "activityName": "Finishes", "activityCode": "FIN-01" }],
  "fullAccess": true
}
```

Example IDs and names are illustrative only. Never hardcode them. Activity and progress rows can include additional timestamps/fields; parse extra fields tolerantly. Engineer and schedule options can be empty for scoped or vendor users. Nullable IDs, dates and room types must be accepted.

### 5.2 Location matching and state

- FLOOR targetId is an EPS floor ID. Floor tracking works even when no Quality units are configured.
- UNIT targetId is a QualityUnit ID, not an EPS UNIT ID.
- ROOM targetId is a QualityRoom ID, not an EPS ROOM ID.
- Numeric IDs may overlap across scopes. Use `scope:id` for location identity and `projectId:activityId:targetId` for progress identity. Determine scope from activity, not targetId alone.
- Activity applies only when scope equals location.scope. For ROOM, a non-null `roomNames` list takes precedence and matches the actual room name case-insensitively. Omit non-applicable activity controls and rooms without applicable active activities. Legacy activities without roomNames retain the old roomTypes matching (empty means all rooms) until explicitly configured.
- Ignore inactive activities in current progress and analytics. Retain archived configuration as read-only where appropriate.
- For an applicable pair missing from progress, display virtual NOT_STARTED, 0%, revision 0. Do not POST an initialization row.
- The board already respects project and EPS access; do not fetch a parallel unrestricted layout.

### 5.3 Progress update

```http
PUT /api/finishing/7/activities/3/targets/81
Authorization: Bearer <access-token>
Content-Type: application/json
```

```json
{
  "status": "IN_PROGRESS",
  "percent": 75,
  "remarks": "Final coat completed on three walls",
  "revision": 1
}
```

Only these four fields are accepted. Status, percent and revision are required; remarks is optional, maximum 4000 characters. Do not send actor name, userId, timestamps, activityId, targetId, projectId, clientOperationId, or other fields. Unknown fields are rejected. Successful response is the current saved progress object, with revision incremented (2 in this example) and server-generated timestamp/actor. Replace the matching cached row with the response, then recompute summaries.

| Status | Accepted/effective percentage | Rules |
| --- | --- | --- |
| NOT_STARTED | 0 | Backend normalizes to zero |
| IN_PROGRESS | 1–99 | Integer only |
| ON_HOLD | 0–99 | Nonblank reason required |
| COMPLETED | 100 | Backend normalizes to 100 |
| VERIFIED | 100 | Only verifier, and prior state must be COMPLETED |
| NOT_APPLICABLE | 0, excluded from analytics | UPDATE and full-project MANAGE required; reason required |

Treat physical completion and closure separately. If verificationRequired is false, COMPLETED is considered closed. If true, COMPLETED is awaiting verification and only VERIFIED is closed. VERIFIED is not the same as RFI approval or snag release.

Use a segmented status control or dropdown and integer slider/stepper. Automatically set 0 or 100 for terminal statuses. For VERIFIED, prohibit re-verifying an already verified record; allow correction only to a user with UPDATE and VERIFY. Do not label a save successful until the backend confirms it.

### 5.4 Dependencies

The optional predecessorId refers to another active finishing activity in the same project. Before positive progress is accepted, the backend checks the applicable predecessor locations:

- Floor predecessor: same floor.
- Unit predecessor: same unit for room/unit targets; applicable units of the floor for a floor target.
- Room predecessor: same room for room targets; applicable rooms in the unit for a unit target; applicable rooms in the floor for a floor target.

Predecessor must be VERIFIED, or COMPLETED when verification is not required, or explicitly NOT_APPLICABLE. No applicable predecessor locations also blocks positive progress in the current implementation. The server checks circular dependencies at configuration time. A vendor may not see another contractor's predecessor in its filtered board; show the backend's error rather than guessing that the dependency is satisfied.

### 5.5 History response

```json
[
  {
    "id": 201, "projectId": 7, "activityId": 3, "targetId": 81,
    "percent": 75, "status": "IN_PROGRESS",
    "remarks": "Final coat completed on three walls",
    "actorId": 25, "actorName": "Site Engineer", "revision": 2,
    "createdAt": "2026-12-19T11:00:00.000Z"
  }
]
```

Show actor, timestamp, percentage, status and remarks. History is append-only and server-ordered newest first. There is no delete or edit history endpoint. Render date-only values DD-MM-YYYY and timestamps DD-MM-YYYY HH:mm in IST; maintain ISO values for transport. Timestamps currently reflect server receipt, not the time a draft was entered offline.

### 5.6 Configuration (optional native parity)

POST to activities or PUT to activities/:activityId with a complete writable payload:

```json
{
  "name": "Bathroom fittings",
  "description": "Install and test fittings",
  "scope": "ROOM",
  "roomNames": ["Bathroom"],
  "entryMode": "STATUS",
  "roomTypes": ["Bathroom"],
  "weight": 2,
  "sequence": 10,
  "predecessorId": null,
  "vendorId": 12,
  "engineerId": 25,
  "scheduleActivityId": null,
  "plannedStart": "2026-12-19",
  "plannedFinish": "2026-12-24",
  "verificationRequired": true,
  "active": true
}
```

Required: nonblank name (max 160), scope enum and integer weight 1–10000. Description max 4000; roomTypes strings max 80 each. Sequence is nonnegative integer. Optional association IDs are positive integers or null. Use the board's lists for selections. Dates may be null; finish cannot precede start. Send date-only YYYY-MM-DD. Scope and room applicability cannot change after any progress is recorded. Archive using active:false, retaining the complete configuration; the server rejects archiving an active predecessor still in use. Permanent deletion requires explicit confirmation and removes every progress and history row for the activity. Unlink any predecessor references before deletion; refresh the board on success and invalidate cached rows/drafts for the deleted activity. Do not send response-only fields on PUT.

Entry mode added by migration `1782100000000-AddFinishingEntryMode`: `PERCENTAGE` (default, existing behavior) or `STATUS`. For STATUS mode, use Not started / WIP / Completed mapped to NOT_STARTED 0, IN_PROGRESS 50, COMPLETED 100. The backend rejects other IN_PROGRESS percentages in STATUS mode. Existing historical values are not changed by toggling mode; show them accurately until the next explicit edit. Preserve detailed ON_HOLD, VERIFIED and NOT_APPLICABLE actions and the unchanged revision-based progress payload.

Migration `1782200000000-AddFinishingRoomNames` adds explicit room-name selection. For ROOM configuration send at least one selected name from the project board locations in roomNames; use roomTypes:[] for explicit names. For FLOOR/UNIT send roomNames:null. Existing legacy type-based activities remain readable. The server rejects scope changes or applicability changes excluding existing progress. Display unit and floor activities only at their respective rows; no entry controls or activity rollup cells on mismatched rows. Keep overall location rollups separately.

## 6. Analytics and reports

Use the full set of applicable active activity/location pairs in the authorized board/filter scope, including virtual zero-progress entries.

```text
weighted completion = round(sum(percent * activity.weight) / sum(activity.weight))
```

Exclude NOT_APPLICABLE and nonmatching scopes/room types from both numerator and denominator. Return zero for an empty denominator with an explicit no-work-items state. Each applicable location contributes independently; do not average percentages across already aggregated rows. Count closed items separately from weighted percentage:

- Closed: VERIFIED or COMPLETED without verificationRequired.
- Awaiting verification: COMPLETED with verificationRequired.
- Overdue: not closed and plannedFinish before current IST date.
- On hold: ON_HOLD.

Provide activity, tower/block, floor, unit (including room activities), vendor and optional mapped schedule activity breakdowns. Clearly distinguish finishing physical completion from handover/quality readiness; the current backend does not calculate automatic RFI/snags gates. Use local aggregation and searchable ranked horizontal bars rather than one API request per cell.

CSV export can be built locally from the authorized filtered board, including location, level, activity, vendor, planned finish, progress, status, updated by, date/time and remarks. Escape quotes/commas/newlines and spreadsheet formula-leading values. No separate finishing PDF/Excel endpoint exists. Don't claim a server-generated PDF report is available.

## 7. Error handling, refresh, and offline

- 400: invalid transition, field validation, dependency, invalid configuration. Display API message (string or array).
- 401: use the existing authenticated session renewal flow; do not silently discard drafts.
- 403: permission or project/location not allowed. Disable action and refresh access when appropriate.
- 404: missing project/activity/location or unauthorized vendor item; also possible on an old backend without the module.
- 409: stale revision. Preserve draft, reload board and show the current conflicting value. Require explicit review before resubmitting with the new revision.
- Network timeout/5xx: preserve input, show retry/refresh. A request may have committed even when its response was lost.

Finishing is currently an online-write contract with optimistic concurrency. There is no stable operation ID acceptance and no client action timestamp. Do not attach fields from the snag sync API to finishing writes, and do not claim guaranteed offline synchronization.

Native offline support can safely begin with a cached read-only board and durable local drafts, using the app's existing Drift/queue design isolated by server/account/project. Save draft inputs and base revision, label them pending and export recovery JSON if needed. Never show a local draft as server-confirmed. On reconnect, refresh and reconcile the base revision; if stale, ask the user to resolve. If the prior request timed out, read current board and history before replaying; an edited or ambiguous record requires reconciliation. Do not silently replace a fresh server revision and retry. Guaranteed idempotent replay, device event time and ordered offline multi-step mutations require a separate backend contract extension.

## 8. Implementation sequence

1. Extend existing permission service and project module menu.
2. Add typed finishing DTO/models, use the existing API client and repository pattern, and integrate with the existing dependency injection and state management.
3. Implement board refresh, per-level navigation, location filters and status cards.
4. Implement progress editor, history, revision checks and verifier actions.
5. Implement weighted analysis, search and local CSV export; optionally add permission-gated configuration.
6. Integrate durable drafts with explicit online/pending/conflict state as described above; do not change unrelated sync behavior.
7. Test against a migrated development backend before APK release.

## 9. Acceptance tests

- Same project activity, status and remarks appear consistently in desktop, mobile web and Flutter.
- Floor works without unit structure; unit/room tracking uses Quality IDs. Duplicate numeric IDs across scopes cannot change the wrong record.
- Room type filtering, inactive activities, empty board and unconfigured structure show correct states.
- Partial progress, completion, hold reason, N/A reason and verification are validated. Vendor cannot verify or mark N/A. Verified records require appropriate permission to reopen.
- Cross-project and unauthorized target requests fail. Vendor sees only its own assigned activities; restricted users see only allowed floors.
- Same-room, same-unit and parent-child dependencies behave correctly, including blocking unverified prerequisites.
- Two clients editing revision 1: first save succeeds at revision 2, second returns 409. Draft survives.
- History displays actual server actor and timestamp for each successful save.
- Weighted analytics include untouched applicable items as zero and exclude N/A. Completed-but-unverified contributes 100% physical progress but is not closed.
- Offline drafts, reconnect, lost response, account switch and logout are tested without duplicate blind replay.
- Layout verified on small phones, tablets, light/dark theme and long location/activity names.

Backend builds and targeted logic/vendor access tests passed. Desktop/mobile web browser workflow tests passed using mocks. Live migration and full integration with a real database remain to be verified. Flutter implementation and APK build are for the mobile development LLM.
