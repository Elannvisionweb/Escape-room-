# Competition Backend Setup (Cloudflare Pages + D1)

This folder now includes a complete **Cloudflare Pages Functions + D1** backend for competition timing, live player tracking, anti-cheat flagging, and an organizer dashboard (`/admin/`).

> **Important:** Until you bind D1 and set secrets in Cloudflare, the site stays safely playable in normal static mode with zero errors.

---

## 1. Create the Cloudflare D1 database

Run from `e:\ESCAPE ROOM\deploy` (requires Node.js + Wrangler):

```powershell
npx wrangler login
npx wrangler d1 create blackwood-competition
npx wrangler d1 execute blackwood-competition --remote --file=./db/schema.sql
```

*(Or create `blackwood-competition` in Cloudflare Dashboard -> **Storage & Databases** -> **D1**, then paste the contents of `db/schema.sql` into the D1 Console.)*

---

## 2. Configure Cloudflare Pages Bindings & Secrets

In Cloudflare Dashboard -> **Workers & Pages** -> **escape-room** -> **Settings**:

1. **Bindings** -> **Add** -> **D1 database**:
   - Variable name: `DB`
   - D1 database: `blackwood-competition`
2. **Environment variables** (encrypt secrets):
   - `SESSION_SECRET`: any long random string (generate with: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
   - `ADMIN_KEY`: a strong secret password you will use to open `/admin/`
   - *(Optional)* `GAME_DURATION_MINUTES`: `60` (default)
   - *(Optional)* `REQUIRE_LOGIN`: `true` — strictly blocks direct visits to `/3d/` and `/classic/` unless the player checked in first.
   - *(Optional)* `REQUIRE_INVITE_CODE`: `true` — restricts play to pre-seeded invite/Unstop codes only.
   - *(Optional)* `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` — enables Cloudflare Turnstile bot protection on check-in.

Redeploy after adding bindings/variables so Cloudflare Pages picks them up.

---

## 3. Running the Competition (`/admin/`)

Open `https://YOUR-SITE.pages.dev/admin/` and enter your `ADMIN_KEY`.

From `/admin/` you can:
- See **currently active players** (heartbeat within last 90 seconds), registered count, completions, expired runs, average/fastest times, and flagged runs.
- Filter by mode (`classic` / `3d`), status, or flagged runs.
- Inspect **per-room split times** (`foyer`, `library`, `cellar`, `gallery`, `study`), wrong answers, hints used, tab switches, and anti-cheat flags:
  - `too_fast_total` — completed in under 2 minutes
  - `too_fast_room:<room>` — room solved in under 15 seconds
  - `skipped_room:<room>` — final win reached without recording that room solved
  - `out_of_order:<room>` — room solved out of expected order
  - `expired_submit` — completion arrived after server deadline
  - `client_tamper_clock` — player PC clock differed from server clock by > 5 minutes
  - `ip_changed` / `multi_device` — IP or browser changed mid-run
  - `duplicate_ip` — another participant shares the same hashed IP (review carefully on shared campus Wi-Fi!)
  - `high_tab_switches` — 15+ tab switches during the run
  - `restarted_local_save` — player tried to clear/restart the game mid-run
- Bulk-import **invite/team codes** (e.g. from Unstop).
- Mark runs reviewed, clear flags, add notes, reset a crashed player's attempt, or **export CSV**.

---

## 4. Unity 3D Integration (for exact 3D finish time)

`3d/index.html` already loads `tracker.js` to track check-in, load time, live active heartbeats, tab switches, and exposes `window.BlackwoodTracker`.

To record the exact in-game **Start**, **Room Solved**, and **Finish** moments from Unity C#, add `Assets/Plugins/WebGL/BlackwoodTracker.jslib` in your **Unity project**:

```javascript
mergeInto(LibraryManager.library, {
  BW_Start: function () {
    if (window.BlackwoodTracker) window.BlackwoodTracker.start();
  },
  BW_RoomSolved: function (roomPtr) {
    if (window.BlackwoodTracker) window.BlackwoodTracker.roomSolved(UTF8ToString(roomPtr));
  },
  BW_WrongAnswer: function (roomPtr) {
    if (window.BlackwoodTracker) window.BlackwoodTracker.wrongAnswer(UTF8ToString(roomPtr));
  },
  BW_HintUsed: function (roomPtr) {
    if (window.BlackwoodTracker) window.BlackwoodTracker.hintUsed(UTF8ToString(roomPtr));
  },
  BW_Complete: function () {
    if (window.BlackwoodTracker) window.BlackwoodTracker.complete();
  }
});
```

Call them from C# (guarded with `#if UNITY_WEBGL && !UNITY_EDITOR`) when the player clicks Start, solves a room, and finishes the vault/escape, then rebuild WebGL.

---

## 5. Upgrading Classic to Full Server-Side Answer Verification

`tracker.js` automatically detects Classic events and sends them to the server with server-authoritative timestamps and tamper flagging. Because the compiled Classic bundle still checks answers client-side, a determined user inspecting the minified JS could read puzzle answers.

For **maximum** anti-cheat integrity, move puzzle answer checking out of your **React source project** into a `POST /api/room/submit` Pages Function so answers are never sent to the browser.

---

## 6. Don't Wipe Backend Files When Rebuilding

Your previous `deploy/` rebuilds deleted `.git`, `404.html`, and `_headers`. Keep backups of these files (or exclude them from your build clean step):
- `functions/`
- `admin/`
- `db/`
- `tracker.js`
- `404.html`
- `_headers`
- `BACKEND_SETUP.md`
- `wrangler.toml.example`
