# Backend Handoff — "Keep me logged in" (refresh tokens)

**From:** Flutter mobile team · **Date:** 14 Dec 2026 · **Priority:** High (users re-login daily)

## Problem

Mobile users have to log in again and again. Backend facts (read-only review):

- `auth.module.ts` signs JWTs with `expiresIn: '24h'` (temp/vendor users: `8h`, `auth.service.ts:241`).
- `POST /auth/login` returns only `access_token` + `user` — **no `refresh_token`, no `expires_in`**.
- There is **no `POST /auth/refresh`** endpoint.

So after at most 24 h, a mobile session cannot be renewed.

## What the mobile app does today (already shipped in the app, no backend change needed)

- Reads the real expiry from the JWT `exp` (was wrongly assuming 8 h).
- Opens straight into the app from a cached profile — offline/weak signal no longer logs users out.
- "Keep me logged in" checkbox (default on). As an **interim** measure the app keeps the password in Android Keystore-encrypted storage and silently re-logs in when the token expires.
- The moment the backend returns a `refresh_token`, the app **deletes the stored password** and uses the refresh token instead — no app update needed. Please ship the following so we can retire the interim measure.

## Requested changes

### 1. `POST /auth/login` (and `POST /auth/login/verify-otp`)

Accept an optional body field `rememberMe: boolean` (the app already sends `rememberMe: true` when the box is ticked; the login handler reads `req` via Passport Local, so the extra field is harmless today).

Add to the response:

```json
{
  "access_token": "<jwt>",
  "expires_in": 86400,
  "refresh_token": "<opaque random string>",
  "refresh_expires_in": 2592000,
  "user": { ... unchanged ... }
}
```

- `refresh_token`: opaque, cryptographically random (≥ 32 bytes), **stored hashed** server-side (e.g. `user_refresh_tokens`: id, user_id, token_hash, device_label, created_at, expires_at, revoked_at, last_used_at).
- Lifetime: `rememberMe=true` → 30 days (sliding); otherwise 24 h. Temp/vendor users: cap at their access window.

### 2. New `POST /auth/refresh` (public, no JWT guard)

Request: `{ "refresh_token": "<token>" }`

Response 200: same shape as login (`access_token`, `expires_in`, **rotated** `refresh_token`, `refresh_expires_in`, `user` with fresh permissions/project_ids).

- **Rotate** on every use: revoke the old token, issue a new one. If a revoked token is presented again → revoke all of that user's refresh tokens (reuse detection) and return 401.
- Return **401** when the token is unknown/expired/revoked, the user is inactive, or a temp user's access has expired. The app treats 401/400 as "log in again" and 5xx/no response as "offline, retry later".
- Re-compute permissions exactly like `login()` so role changes take effect at refresh.

### 3. Revocation

- On password change / admin reset / user deactivation: revoke all of the user's refresh tokens.
- Optional: `POST /auth/logout` `{ refresh_token }` → revoke it (the app will call it on explicit logout once it exists).

### 4. OTP accounts

Refresh must **not** require OTP (the OTP was satisfied at login). Without this, OTP-enabled users cannot stay logged in — the interim silent re-login cannot pass an OTP.

## Contract the app relies on

| Case | Status | App behaviour |
|---|---|---|
| refresh ok | 200 + body above | stores tokens, continues |
| bad/expired/revoked token | 401 (or 400) | goes to login screen |
| server down / gateway | 5xx / 502-504 | keeps session, retries later |
| endpoint not deployed | 404 | falls back to interim saved-password re-login |

No mobile release is needed once this ships — the app already calls `/auth/refresh` and sends `rememberMe`.
