# SETU Mobile Web Quality: Offline Delivery Plan

This plan applies only to `/m`. The current release adds online Quality workflows. The existing service worker caches a small shell; it does not persist evidence and mutations across a reload. An upload retry on the same screen is not an offline queue.

## Online Parity Boundary

- Card data, pending decisions, sign-off sessions, and PDFs use the existing authenticated Quality APIs. Card approvals use server-provided active-level action flags; the browser does not calculate the next approver. The RFI provisional tab displays existing provisional RFIs. It does not add the legacy direct-status action to the stage-driven approval screen, matching the current Flutter action bar.
- Snag suggestions currently come from units opened in the same session plus configured common points. Project-wide suggestions, including unsynced points, belong to the offline snapshot/draft index.
- Shared web photo and PDF annotation tools are reused; OCR runs on-device and always goes through manual review. Browser camera support depends on HTTPS and permission, with QR-image upload and token entry as fallbacks.

## 1. Make Offline Read-Only Useful

- Replace the existing root-scoped worker with a versioned service worker scoped to `/m/`. Remove the old registration and only its owned cache on upgrade; never delete unrelated origin caches. Precache the mobile shell, its route chunks, icons and CSS; keep deployment assets versioned during worker rollouts. Do not intercept desktop routes or indiscriminately cache authenticated API responses.
- After a successful online sign-in, let the user explicitly download assigned projects for field use. Cache only what Quality needs: project locations, units and rooms, snag stages and verifier snapshots, vendors, activity templates, and relevant inspections and attachment metadata. Display snapshot time, storage usage, and an offline indicator.
- Store project records in IndexedDB keyed by deployment, authenticated account, and project. Never store passwords or access tokens in the database. Do not expose another account's snapshots on shared devices. Start offline only from a previously verified local profile; validate identity and permissions again online before replaying any action. Define a retention policy and device data removal action.

## 2. Persist Drafts, Evidence and the Outbox

- Use stores for snapshots, drafts, evidence Blobs, outbox commands, and sync receipts. Keep original and annotated evidence separate; persist file type, byte size, checksum, capture time, and annotation metadata. Never use object URLs or file handles as durable references.
- Persist changes and evidence in one IndexedDB transaction before showing **Saved on this device**. Use storage estimates and request persistent storage when supported. On quota failure, preserve existing records and show a recovery/export action. Do not silently drop photos or overwrite unsent edits.
- Give each logical action a stable UUID on the first local save. Store actor/project, target entity, captured stage and verifier level, operation kind, payload, Blob references, dependency IDs, local timestamp, and sync state. Preserve the UUID when a request times out or the app restarts. A correction after a conflict is a new action, not a retry with mutated content.
- Start with snag point creation. Resolve existing unit and round IDs online before posting with the existing `operationId` and `expectedVerifierLevel` fields. Upload required evidence first and store each successful upload receipt before proceeding. Keep drafts separate from the server's confirmed point list, using explicit pending badges.

## 3. Sync Deliberately

1. Foreground retry is the baseline: run on app open, reconnect, focus, and **Sync now**. Treat background sync as optional. Use a single tab lease or a Web Lock to avoid simultaneous replay and a bounded retry/backoff strategy for network errors, 429, and transient 5xx responses.
2. Before replay, confirm account and project, refresh an expired session where supported, fetch the current target, and verify stage, level, permission, and version. Require login when renewal cannot complete. No offline route should grant server permission.
3. Replay dependencies in order: upload evidence, save each server receipt, then create or update the target. Keep the command and evidence until the server acknowledges it. After duplicate or response-loss recovery, reconcile with the server's canonical record instead of creating a second point.
4. Stop for human review on permission denial, a changed stage/checker, missing parent, validation failure, or version conflict. Never silently advance a level, submit to a different stage, remove evidence, or retry a permanent failure. Surface per-item failure reasons, retryable vs. blocked state, last attempt, and the latest server state.
5. Before adding other mutations, add server-side idempotency and expected-version checks for readiness, rectification, rejection/confirmation, attachment upload, RFI create/submit, and card updates. Progressively enable each flow once duplicate replay and stale-write tests pass. Keep signed approvals, delegation, reversal, destructive reset, and final closure online until there is explicit server support for stale-safe, auditable replay.

## 4. Recover Data and Roll Out

- Add a Sync Centre scoped to the signed-in account/project with draft, queued, uploading, blocked, and synced counts. Support one-item retry, review against the current version, and explicit discard. A logout, app update, or cache-clear action must not silently delete queued work.
- Provide an opt-in recovery export: versioned JSON manifest plus original/annotated files in a ZIP with checksums. Preserve operation IDs and dependencies on import, validate account/project and archive format, and require review before replay. Export contains site information; restrict access, and agree on encryption, retention and device policy before general release. A report PDF can be generated for reading but should not be the restore format.
- Pilot on one project: download data online, capture several snags in airplane mode, reload or kill the browser, reconnect with an expired session, then compare server records and photo checksums. Repeat with interrupted uploads, lost create responses, two tabs, storage eviction, duplicate import, logout/account switching, checker handoff, admin reset, and browser/storage upgrades.
- Release by feature flag: read-only snapshots first, snag point creation second, then evidence-heavy and multi-step flows. Track queue age, upload failures, duplicate acknowledgements, conflicts, and storage failures without logging payloads, signatures or photos.
