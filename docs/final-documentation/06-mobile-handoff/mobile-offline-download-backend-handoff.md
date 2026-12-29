# Mobile offline download: backend handoff

**From:** mobile app (Flutter), version 1.0.11
**To:** backend / web team
**Status:** the mobile side is done. The items below are optional server changes that would cut the data used on site networks even further. The mobile app does not depend on any of them; it works with the backend as it is today.

## What the mobile app now does

- **Offline download**
  - Runs as an Android foreground service, so it keeps going when the user leaves the screen or the app.
  - Shows the percentage, "X MB of ~Y MB", the speed and the time left.
  - Has Pause, Resume, Stop and Restart.
- **"Only if changed"**
  - Every GET made by the offline download sends `If-None-Match` with the ETag from the previous run.
  - Express already creates weak ETags for `res.json` and answers `304 Not Modified` when they match. The app then reuses the copy it saved last time.
  - Unchanged lists therefore cost about 300 bytes instead of a full download.
  - **Please don't turn off Express ETags** (`app.set('etag', false)`), or this saving stops.
- **Photos**
  - Server photos are downloaded at full size, then re-compressed on the phone (1600 px, JPEG q72) to save storage.
  - Every photo upload is compressed on the phone before it is sent (1280 px; 2048 px for documents and certificates).
- **Slow network handling**
  - On a slow network the screens wait 10 seconds, then show the copy saved on the phone with a "showing offline data" notice. With no saved copy they keep waiting for the server.

## Optional backend improvements (not required)

### 1. Smaller photo variants: biggest saving
The phone currently downloads the original file and only then compresses it, so the mobile data is already used. If the server offered a resized copy, the app could download that instead:

- `GET /uploads/<path>?w=1600`, which returns a JPEG no wider or taller than 1600 px. Alternatively, create a `_1600.jpg` copy when the file is uploaded.
- Keep `ETag` / `Last-Modified` on these responses (`express.static` already sends both).

Once this exists, the mobile app would only need a one-line change to request `?w=1600` in the offline download.

### 2. gzip/brotli compression of API responses
`main.ts` has no `compression()` middleware. JSON lists usually shrink 5–10× with gzip. Dio accepts gzip automatically, so the app needs no change.

- Suggested: `app.use(compression({ threshold: 1024 }))` before the routes.
- ETags keep working with compression: Express marks them weak.

### 3. Incremental lists (later)
For the largest lists (quality and EHS observations, inspections, snag units), an `updatedSince=<ISO time>` query parameter returning only changed rows would make even a changed list cheap. This is lower priority now that 304 responses are handled.

## No backend change needed for
- Pause, resume, stop and restart, progress and speed: all of this is on the phone.
- Conditional GETs: these already work with Express's default ETag behaviour.
