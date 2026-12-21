# Finishing Tracker

## Where to open

- Desktop: Active Project > Planning & Schedule > Finishing Tracker (`/dashboard/projects/:projectId/planning?view=finishing`). Previous desktop project links redirect to the Planning view. Finishing-only users can enter the module without gaining access to Master Schedule.
- Mobile web: `/m/projects/:projectId/finishing`.
- Quality floor and unit structures supply the unit and room IDs. EPS supplies the floors, including floors without a quality structure.

## Operating flow

1. Configure activities with floor, unit or room scope. Use the optional standard starter templates or enter custom activity names.
2. Set weightage, display order, room applicability, vendor, engineer, planned dates and optional predecessor.
3. The progress matrix automatically includes applicable locations. No separate manual creation of thousands of work items is needed.
4. Open a cell and record status, percentage and remarks. Each save records the account name and server timestamp in an append-only history.
5. If verification is required, a verifier marks the completed item Verified. Completed physical work contributes 100% to the weighted percentage but is not considered closed until verified.

Location-specific predecessors are evaluated at the same floor, unit, or room. A parent-level activity depending on a child-level activity requires the applicable child items to be closed (or explicitly marked not applicable). Dependencies are checked when posting positive progress; circular links are rejected.

The matrix is one sheet with flat unit rows and separate floor rows where floor work applies. Room-based activities contain individual room entries within their unit/activity cell, using abbreviated room labels with full names in tooltips. Only configured applicable rooms appear. Each room retains its own progress and history. Non-applicable intersections are blank. Overall location completion remains in the Overall column. Analysis includes rollups across activities, towers, floors, units (including rooms), vendors and mapped schedule activities. Weighted progress is calculated across applicable activity/location pairs; not-applicable items are excluded. CSV export contains the filtered location and vendor scope.

## Room applicability and workspace requirements

- During room-level activity creation or editing, select one or more room names from the project's existing Quality Floor and Unit Structure. Select all is an explicit action, not the default. Blank selection cannot be saved.
- Matching uses case-insensitive room names across units; rooms of the same type but different names can be selected independently. Unit and floor activities do not require room selection.
- API adds `roomNames: string[] | null` on activity configuration via migration `1782200000000-AddFinishingRoomNames`. A non-null list is authoritative over legacy `roomTypes`. Existing records with null retain their previous applicability until explicitly edited. Changing applicability must not exclude an already recorded location; the backend checks this before saving.
- The progress sheet occupies the remaining desktop workspace height with sticky headers, a pinned location column, compact filters, controls and summary. The full-screen sheet option hides the surrounding navigation without losing drafts. Mobile web keeps horizontal grid scrolling contained within the sheet.

Each activity has a progress entry mode: PERCENTAGE (existing default, 0-100) or STATUS (Not started = 0, WIP = 50, Completed = 100). Status cells offer direct dropdowns, clipboard entry and a selection-wide status action. Changing mode preserves historical percentages; an explicit new WIP update in STATUS mode must be 50. Hold, verification and N/A continue to use the detailed entry workflow. Migration: `1782100000000-AddFinishingEntryMode`.

## Desktop progress sheet

Select a cell or room entry and type a whole percentage (0-100), then Enter or Tab. Drag across cells or use Shift plus arrow keys to select a range. Copy and paste Excel tab-separated percentages, use Fill down/right, or enter one percentage and Apply it to the range. A scalar applied to an entire room activity cell targets its applicable rooms. Copying a grouped room cell preserves room names and values, and filling/pasting the group matches room names at the destination. Clipboard rectangles start at the top-left selected cell and stay within the displayed page. Empty pasted cells are ignored; invalid, protected or non-applicable cells are skipped with a notice.

Double-click or use Details to open the normal status, remarks and history dialog. Verified, on-hold and explicitly N/A entries cannot be overwritten by sheet edits. Save changes submits edited cells individually in predecessor order using their original revisions, without bypassing existing backend permissions. Partial failures remain unsaved and can be reviewed or discarded. The sheet does not provide an atomic bulk endpoint or offline persistence.

## Access and data protection

Permissions: `EXECUTION.FINISHING.READ`, `EXECUTION.FINISHING.MANAGE`, `EXECUTION.FINISHING.UPDATE`, `EXECUTION.FINISHING.VERIFY`. Admin receives them at startup. Assign them to other roles deliberately. Vendor access templates can grant read/update; vendors see only activities assigned to their vendor in that project. Configuration and verification are not vendor actions.

The backend checks current project assignment and restricted EPS scope. Progress writes use a transaction, project-scoped lock and revision check to prevent lost updates. A stale submission must be refreshed. Location foreign keys prevent deleting a floor, unit or room referenced by progress; do not replace a populated Quality structure without a migration of its progress records. Archive activities to retain their history.

Configuration managers with full project access may instead permanently delete a master finishing activity using `DELETE /api/finishing/:projectId/activities/:activityId`. This removes all associated location progress and history in one transaction and records the deletion in the existing application audit log. Any activity referencing the master as a predecessor must be unlinked first. The response contains `id`, `status: "DELETED"`, `deletedProgress` and `deletedHistory`. Other activities, schedules and Quality structures are unaffected.

Migration: `1782000000000-AddFinishingTracker`. New tables: `finishing_activity`, `finishing_progress`, `finishing_progress_history`.

## Integration boundaries

### Progress-driven finishing schedule (current behaviour)

- The dashboard is the default tab. Both sheets have a full-screen view, activity filter, tree-level selection, clipboard operations and Ctrl+Enter range entry. Floor ordering is natural numeric order within towers. Unsaved sheet changes prompt before tab changes, navigation or browser exit.
- Schedule is target-date only. NS/WIP entries are writable; completed, verified, held and N/A entries cannot be rescheduled. Parent writes affect only applicable NS/WIP descendants. Completion records preserve the target date at completion and derive achieved dates from the progress save (or linked Planning actual finish). Reopening clears the achieved date. Historical manually entered achieved dates remain in storage/history but are no longer authoritative.
- Permissions: `EXECUTION.FINISHING.UPDATE` for progress, `EXECUTION.FINISHING.SCHEDULE` for dates, `EXECUTION.FINISHING.MANAGE` for master configuration and sequence, `EXECUTION.FINISHING.LINK` for Planning mappings, `EXECUTION.FINISHING.PUSH` for explicit synchronization and `EXECUTION.FINISHING.VERIFY` for verification. Linking and push require full project access. Vendor templates may grant schedule updates within assigned vendor scope.
- Planning links tab assigns a source Planning activity per applicable finishing location. Linked progress cannot be overwritten manually (verification remains available). The migration `1782500000000-FinishingProgressCompletionAndLinks` installs a database trigger on Planning activity percentage/actual finish updates to synchronize mapped records and append progress history. Automatic actions use the system actor; explicit push uses the authenticated user. The original Progress menu provides Push to Finishing to reconcile all saved mapped activity progress. Only explicitly mapped locations are affected. Unlink before returning to manual updates. Existing informational master `scheduleActivityId` links do not automatically activate location mappings.
- PDF uses a wider A3 layout, variable column widths, repeated headers, wrapped rows, and the progress-derived achieved dates. Excel retains all report columns.

## Dashboard and finishing schedule

- Dashboard shows weighted completion, completed task-units (physical completion, including verified), WIP, holds and fully completed activities. Activity status mix, tower bars and floor-by-tower heatmap use the same applicable pairs and exclude N/A. Filter by tower, floor, vendor, category or tracking level; selecting an activity changes the charts. Category is optional metadata on each master activity.
- Full-screen entry defaults to NS / WIP / Completed quick mode (0 / 50 / 100), including percentage-based activities. Existing values are not changed until explicitly edited; Configured entry retains normal percentage entry. Copy, paste, fill and undo remain available.
- Schedule has master planned start and finish dates and individual location completion dates. Location planned completion inherits the master date if no override exists. Achieved completion is entered explicitly; future achieved dates are rejected. Variance is achieved minus planned in calendar days. Schedule dates do not change progress or Planning Schedule. Managers edit plans, progress updaters enter achieved dates. Dates are revision-protected and audited.
- `GET /api/finishing/:projectId` adds `targetSchedule[]` and activity `category`. `PUT /api/finishing/:projectId/activities/:activityId/targets/:targetId/schedule` accepts `revision`, optional `plannedFinish`, optional `achievedFinish` (ISO date or null). Omitted fields remain unchanged; null clears the override or achieved date. Migration `1782300000000-AddFinishingTargetSchedule` adds the category and schedule table. Activity deletion cascades to its schedule dates.
- `GET /api/finishing/:projectId/reports/pdf` or `/reports/xlsx` exports the permission-scoped saved progress and schedule snapshot, with optional `tower`, `floor`, `vendor`, `category`, `scope` filters. Timestamps use IST and displayed dates DD-MM-YYYY.

### Hierarchical schedule sheet

- Floor, unit and room rows expand/collapse independently. Each activity has Planned and Achieved completion columns. Parent cells show a common date or Mixed dates and the number of applicable targets. Changing a parent applies to all applicable descendants for that activity, including collapsed rows, without creating fake parent progress records. N/A targets are excluded. Achieved dates still do not change progress.
- Select cells using the date-selection button, Shift+arrows or drag across cells. Copy/paste supports tab-separated DD-MM-YYYY, DD/MM/YYYY and ISO dates; blank pasted cells are ignored. Fill down/right, Apply date, Clear dates and Undo work on the selected range. Save submits each changed target with its original revision. Failed saves remain pending.
- Migration `1782400000000-AddFinishingScheduleHistory` records changed baseline and location schedule dates transactionally, with before/after values, authenticated actor and server timestamp. History is appended only on a change; prior values from before this migration are not retroactively reconstructed. `GET /api/finishing/:projectId/activities/:activityId/targets/:targetId/schedule/history` returns authorized date history; target 0 is the master baseline. A location's inherited baseline revisions can be reviewed in baseline history. Activity deletion removes its schedule history with the master.


Schedule mapping is informational and provides a separate weighted rollup; it does not mutate schedule dates, execution quantities, BOQ values, RFI status or snag workflow. Engineer assignment is for responsibility tracking, not an additional authorization grant. Flutter, offline synchronization, automated Quality readiness gates, and reusable custom template libraries are follow-on work. No automatic change to snag readiness or schedule actuals should occur based solely on finishing progress.
