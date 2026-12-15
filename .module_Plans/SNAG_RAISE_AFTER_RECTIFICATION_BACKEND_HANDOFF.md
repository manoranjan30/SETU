# Snag — Raise After Rectification + Who/When Audit (Backend Handoff)

**Date:** 15 Dec 2026
**From:** Flutter mobile (backend not modified)

## Product rule
A checker must be able to raise **new** snag points at the active level at any time until that
stage's **final closure** — including after earlier points were rectified / the snag phase was
submitted. Every point keeps: raised by + when, rectified by + when, de-snag confirmed by + when.

## What the backend already does (verified, read-only)
- `snag.service.ts:addItem` already accepts new points after submission:
  `canReopenRoundBeforeFinalClosure(round)` (line ~3225) → `reopenRoundForAdditionalSnags`.
- Item columns are already stored: `raisedById/raisedAt`, `rectifiedById/rectifiedAt`,
  `closedById/closedAt` (`snag-item.entity.ts`).

## Mobile (done)
- Raise Snag button now shows while: not skipped, not finally closed, and either
  `canRaiseSnag` is true **or** (snag phase ≠ open and de-snag phase ≠ locked) — the same
  rule as `addItem`. (`SnagRound.canRaiseSnagNow`)
- Each point's "View" sheet shows a history: Raised / Rectified / De-snag confirmed with
  date-time and user. Offline actions show the phone time and "You · waiting to sync".

## Backend changes requested
1. **Fix the `canRaiseSnag` flag** in `serializeRound` (line ~3077). It currently is
   `!isSkipped && !finalClosureSignedAt && snagPhaseStatus === OPEN`, which hides Raise on web and
   older apps after submission even though `addItem` allows it. Make it:
   ```ts
   canRaiseSnag: !round.isSkipped && !round.finalClosureSignedAt &&
     (round.snagPhaseStatus === SnagRoundSnagPhaseStatus.OPEN ||
      this.canReopenRoundBeforeFinalClosure(round)),
   ```
   Apply the same on the **web** Raise button.
2. **Send user names in list detail.** `getListDetail` (line ~1022) does not load
   `rounds.items.raisedBy / rectifiedBy / closedBy` (the PDF path at ~2359 does). Add those
   relations, but **do not spread the User entity** into the response (it would leak password hash /
   tokens via `...item` in `serializeItem`). Instead add flat fields in `serializeItem`:
   `raisedByName`, `rectifiedByName`, `closedByName` (use `getUserDisplayName`), and strip
   the `raisedBy/rectifiedBy/closedBy` objects. Mobile already reads these names.
3. **True time for offline actions.** Raise / rectify / close done offline currently get the
   server time when the phone syncs (e.g. raised 10:00 on site, synced 18:00 → stored 18:00).
   Accept an optional ISO `clientActionAt` on add-item, rectify, bulk-rectify, close, bulk-close;
   store it as `raisedAt/rectifiedAt/closedAt` when present and not in the future
   (clamp to `now`), and keep the server receive time in a new `syncedAt` column if needed for audit.
   Tell mobile when it is live — mobile will then send `clientActionAt` (not sent today, so the
   current DTO validation is unaffected).
4. Ensure `rejectRectification` keeps history: today it nulls `rectifiedAt/rectifiedById`
   (line ~1522). If the rejected rectification must stay auditable, record it in an item
   history/event table (who rectified, when, who rejected, remarks) before clearing.
5. Status report PDF: add Raised by/at, Rectified by/at, Closed by/at columns per point.
