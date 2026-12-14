# Mobile Handoff: Offline Snag Creation and Session Renewal

## Offline snag creation

Keep using `POST /api/snag/:projectId/lists/:listId/rounds/:roundNumber/items`.
Include these fields alongside the existing point fields:

```json
{
  "operationId": "cdb072ec-0cc4-429a-ac03-cc032df9ff6d",
  "expectedVerifierLevel": 1,
  "defectTitle": "Cracked tile"
}
```

- Generate one UUID v4 for each point, before the first network attempt. Save
  it with the queued operation and in the recovery journal. Reuse it even if
  the online attempt times out and gets moved into the offline queue.
- Save the verifier level order captured when the user raises the point.
  Never replace it with the current server level during an automatic retry.
- Persist resolved photo URLs before posting the item and reuse those URLs
  and the same payload on retries. Uploading the files again may change the
  URLs, which the API treats as different data for the same operation.
- Both creation and a matching replay return the usual list detail,
  plus `createdSnagItemId` and `replayed`. Acknowledge either as success.
  Use the returned ID for dependent actions, not a guessed ID.
- A reused ID with changed data, a deleted/reset point with a retained
  operation record, or a new operation targeting a different verifier level
  returns HTTP 409. Keep the operation and its evidence for manual review.
  A removed list/round returns 404; don't silently retarget it.
- Old clients still work without these fields, but creation is not
  duplicate-safe without an operation ID. Already queued ambiguous
  requests from older app versions must be reconciled before automatic replay.
- Sync point creation/evidence before queuing or submitting level closure.
  Keep local backups and pending entries until acknowledged; the server
  cannot recover records that never reached it.

## Keep me logged in

- Send `rememberMe: true` on password login when selected. The setting is
  carried through the OTP challenge, if enabled. No new OTP provider is needed.
- A completed login and `POST /api/auth/refresh` both return `access_token`,
  `expires_in`, `refresh_token`, `refresh_expires_in`, and `user`.
  Refresh uses `{"refresh_token":"..."}` and requires neither a JWT nor OTP.
- Refresh windows slide on renewal: 30 days when remembered, 24 hours
  otherwise. Access JWTs remain capped at 24 hours (8 hours for temporary
  users); both tokens respect temporary user and work-order expiry.
- Securely replace both tokens as soon as refresh succeeds and remove any
  stored password. Serialize refresh calls in one place. A rotated token
  presented again while still within its original validity window revokes
  all of the user's refresh sessions and returns 401, including if a
  successful rotation response was lost. Require interactive login then;
  preserve the snag queue through reauthentication.
- Explicit logout can POST the current refresh token to `/api/auth/logout`
  (204). Password changes/resets and account deactivation invalidate renewal
  tokens. Already issued access JWTs are not revoked by these changes.
