# Backend Handoff — Close a Snag Level Without Snag Points

**From:** Flutter mobile · **Date:** 12 Dec 2026 · **Module:** Quality → Snag / De-snag (`backend/src/snag`)

## Why

A checker must be able to close a snag stage (or one verifier level of it) when no snag points were raised at that level — e.g. a single-level release strategy where the unit has nothing to snag. Today the backend blocks this:

- `snag.service.ts → closeVerifierLevel()` throws **400 "At least one snag point is required before level closure"** when the active level has zero items.
- `serializeRound()` returns `canCloseLevel: false` and `canFinalCloseStage: false` for a level with zero items (`activeLevelAllClosed` requires `activeLevelHasItems`).

The existing `POST .../rounds/:roundId/skip` is **not** a substitute: it bypasses the release-strategy checker (no `canUserActOnStep` check, no signature, no level-closure record) and closes every remaining level at once.

## What mobile now sends (already shipped in the APK)

`POST /snag/:projectId/rounds/:roundId/levels/:levelOrder/close`

```json
{
  "remarks": "Closed without snag points",
  "signatureData": "data:image/png;base64,...",
  "closeWithoutPoints": true
}
```

`closeWithoutPoints` is sent **only** after the checker confirms the warning *"Are you sure you want to close the snag without points?"* and signs. For normal closures the field is absent. The request may also arrive later from the offline sync queue, possibly hours after it was signed.

## Requested changes

1. **DTO** — add to `FinalClosureSnagRoundDto`:
   ```ts
   @IsOptional() @IsBoolean() closeWithoutPoints?: boolean;
   ```
2. **`closeVerifierLevel()`** — replace the zero-items guard:
   ```ts
   if (!levelItems.length && !dto.closeWithoutPoints) {
     throw new BadRequestException('At least one snag point is required before level closure');
   }
   ```
   Everything else stays the same. In particular, keep the `canUserActOnStep` release-strategy check, the `levelClosureRepo.upsert`, the next-level hand-off, and the final branch (`RELEASED` / `HANDOVER_READY`). The `unresolved` check is naturally satisfied when there are no items.
3. **Audit** — record that the level was closed with zero points: e.g. `remarks` default `"Closed without snag points"` when empty, and `closedWithoutPoints: true` in the `logAdminSnagOverride` details for `CLOSE_LEVEL` / `FINAL_CLOSE_STAGE`.
4. **Optional, not required by mobile:** expose `canCloseWithoutPoints` in `serializeRound()` (true when not skipped, not finally closed, snag phase `open`, and the active level has zero items). Mobile currently derives this from `items` + `activeVerifierLevel`, and will switch to the flag if you add it.
5. **Idempotency for offline replay:** if the same level arrives again after it has already been closed (a retry after a lost response), return the current list detail rather than a 400. Today the second call would hit a closed or next level. Suggestion: if `levelOrder` is already present in `snag_round_level_closure` for this round, return `getListDetail()` unchanged.

## Expected outcomes

| Scenario | Result |
|---|---|
| Single-level strategy, 0 points, `closeWithoutPoints: true` | Round final-closed, list → `RELEASED` (or `HANDOVER_READY` on last cycle) |
| Multi-level, L1 has 0 points, `closeWithoutPoints: true` | L1 closure recorded, L2 becomes active (`READY_FOR_SNAG`) |
| 0 points, flag absent | Unchanged — 400 as today |
| User is not the active checker | Unchanged — 400 "Only the active checker for … can close this level" |

## Mobile behaviour until this ships

The mobile button and warning are live. Until the backend accepts the flag, an online attempt shows *"The server does not yet allow closing a level without snag points. The backend update for 'close without points' is pending."* An offline attempt stays in the Sync Queue with that error and in the on-device backup file. It can be retried from the Sync Queue screen once this is deployed, so nothing is lost.

## Related mobile-side fixes in the same release (FYI, no backend action)

- Snag errors were all shown as a generic "An error occurred" because the bloc didn't unwrap `DioException`. The backend's own messages now show.
- Offline-queued snag actions were silently deleted by the generic sync processor before they could be sent. This is fixed; they now sync.
