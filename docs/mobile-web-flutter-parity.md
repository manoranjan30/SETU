# SETU Mobile Web Parity

The mobile browser experience starts at `/m`. It uses the existing SETU APIs and the signed-in user's project permissions. The Flutter app, desktop workspaces, and Planning Schedule table are separate and unchanged by this update.

## Project menus

| Module | Available in `/m` | Remaining differences |
| --- | --- | --- |
| Projects | Project list, project module launcher, project search, profile, appearance settings, QR entry, notifications panel | No native server pairing, push registration, or sync diagnostics parity |
| Planning | Schedule versions and activities, work-order schedule links, look-ahead plans and activity logs, daily log entry, issues, tasks, follow-ups, journal, progress approvals | Advanced issue workflow and commitment actions not ported |
| Progress | Location-based quantity entry, master and micro quantities, approved history, pending approvals and rejection, labour attendance, tower/floor progress | Tower Lens uses a floor list rather than the native isometric view; no offline queue or native progress-photo parity |
| Design | Register, category/search, revision history, PDF preview and file download | No background drawing download/cache or guaranteed offline opening |
| Quality | Checklist progress, RFI raise/review, observations, NCR, concrete cube register, pour and clearance approvals, Snag / De-snag | Existing online workflows retained; offline drafts and retry behavior do not match Flutter |
| EHS | Observations, incidents, performance, manhours, inspections, training, legal, machinery, vehicles, competency | Creation for manhours, training, legal, machinery, vehicles and competency; remaining lifecycle actions and full dashboard parity not verified |

Menus and direct links for the new workspaces use the relevant read or action permission. Backend authorization remains authoritative. Date-only fields are displayed as `DD-MM-YYYY` when presented as text; date inputs use the browser's native picker and submit ISO dates.

## Offline follow-on

1. Cache the signed-in app shell and explicitly selected project data; isolate local data by account, server and project.
2. Persist drafts and attachments to IndexedDB before acknowledging a save. Give each queued write a stable operation ID and preserve dependencies between create, upload and submit.
3. Replay only after reconnect and authenticated user confirmation where required. Separate queued, syncing, synced and needs-attention states. Reuse server idempotency for snag creation; verify equivalent protection before replaying other mutations.
4. Provide a sync log, manual retry, and a recoverable JSON export with a manifest for attachments. Do not silently clear unsynced drafts on logout or storage pressure.
5. Test offline reload, duplicate retries, expired login, account switching, stale workflow state, large attachments, and iOS/Android browser limitations before enabling this for field use.
