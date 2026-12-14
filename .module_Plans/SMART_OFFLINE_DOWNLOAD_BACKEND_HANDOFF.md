# Backend Handoff — Smart offline download (only changed data)

**From:** Flutter mobile team · **Date:** 14 Dec 2026 · **Priority:** Medium

## Context

The mobile "Download offline data" job now skips unchanged data where the app can detect it on its own:

- Snag unit details, inspection details and checklist items are re-fetched only when their list summary changed.
- Photos already on the phone are never downloaded again.
- Unchanged data is not re-written to the device.

The app still has to call every **list** endpoint on each run, because it can't ask "what changed since X" for most modules. The gaps below need small backend additions. **No mobile release is needed for items 1–2.** The app already detects any change in these responses.

## 1. Snag unit summary — add a change marker (highest value)

`GET /quality/:projectId/snags/units` (`getSnagUnits`), per unit, add:

```json
{ "lastActivityAt": "2026-12-14T10:22:31.000Z", "openItemCount": 4, "totalItemCount": 12 }
```

- `lastActivityAt` = max(updatedAt) across the unit's snag list, rounds, items, photos and approvals.
- **Why:** today the summary only changes when a unit's status or round changes. A point raised or closed by another user doesn't change it, so the app falls back to re-downloading every started unit every 6 hours. With `lastActivityAt`, the app downloads only units that actually changed. Nothing changes on the app side, because it fingerprints the whole summary object.

## 2. HTTP conditional GET (ETag / 304) on list endpoints

Please make sure these return a stable `ETag`, and `304 Not Modified` for a matching `If-None-Match`:

- `/auth/projects` (my projects), `/quality/activity-lists`, `/quality/site-obs`, `/ehs/site-obs`, `/ehs/incidents`, `/quality/inspections`, BOQ items, tower progress, building coordinates, snag units/process steps.

Express adds weak ETags to `res.send` by default. Please confirm it isn't disabled (`app.set('etag', false)`), and that responses aren't streamed in a way that bypasses it. Once confirmed, the mobile team will send `If-None-Match` so unchanged lists cost a few bytes instead of the full payload.

## 3. Existing `/sync/*` delta endpoints — make them usable for the offline cache

`GET /sync/quality` and `GET /sync/ehs` exist but the app can't use them to replace full downloads yet:

1. **Shape mismatch:** they return raw entities without the relations and computed fields that the normal list endpoints return (photos, names, status labels). Please return the **same DTO shape** as the matching list endpoint.
2. **No deletions:** add `deletedIds: number[]` (soft-delete or a tombstone table), or a deleted/archived record stays on phones forever.
3. **Snag:** add `GET /sync/snag?projectId=&since=` returning changed snag lists, in the `GET /snags/lists/:id` detail shape, plus `deletedIds`.
4. **Clock:** `synced_at` should be taken **before** the queries run (it's currently `new Date()` after them), so changes committed during the query aren't skipped by the next `since`.

## 4. Unrelated bug found while reviewing (FYI)

None on the backend. The mobile app had a bug where the delta cursor was shared across projects; it's fixed in the app (cursors are now per project).
