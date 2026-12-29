# SPEC - snafu-rally-web

Build specification. An AI coding agent given only this file (plus `LICENSE`) should be able to
rebuild the app with the same behavior, files and tool set. Where this spec gives exact names
(tables, columns, routes, messages, file paths), use them exactly.

Section 12 (Scouters and the Bonuses page) holds everything about scouters and `bonuses.html` in one
place; sections 3-11 point to it where it changes them. Section 13 is the rally-week checklist.

---

## 1. Purpose and context

Replace a Gmail + Apps Script + Google Sheets bonus-scoring process for a motorcycle rally
(the "SNAFU rally"). The old process relied on riders typing bonus codes into email subject lines
and on spreadsheet formulas. The new system must make scoring exact and hard to get wrong.

Event profile (drives every design choice):
- About 40 riders, 10-hour rally, aimed at beginners. The rider side must be dead simple.
- Riders often lose signal. They take the photo with no signal and submit it when they are back in
  coverage. A send that fails keeps the photo on the page; tapping Submit again is always safe:
  the server detects a double send and never counts it twice (5.4, 6.3).
- Used a few days a year, idle the rest. Nothing may pause, sleep or need re-setup between rallies.
- One event per deployment (one Worker, one D1 database, one R2 bucket).

Principles:
- **Rules live on the server**, never only in the page. The Worker's rule code gives the exact
  messages; database constraints and triggers are the last line behind it. Pages only give
  friendlier hints.
- **One way in.** Every request that touches data goes through one route table in the Worker, and
  every route declares who may call it. Nothing in the browser talks to the database or the bucket.
- Riders never log in. A secret token in their personal link identifies them.
- Staff (scorers, admins, scouters) sign in through **Cloudflare Access** in front of the staff
  pages. Their roles live in the database (`scorers`, `scouters`), not in Access.
- Plain HTML + ES modules, **no build step** for the pages. No third-party scripts at runtime.
- Plain English in code, comments and messages. ASCII only in code.
- Config separate from code (`wrangler.jsonc` vars; no config in the pages).

This replaces an earlier Supabase + Netlify build. Nothing is migrated: a new deployment starts
empty and is loaded from the same CSV files.

---

## 2. Tool set (use exactly these)

| Area | Tool | Version / note |
|---|---|---|
| Server | Cloudflare Workers, one Worker serving the pages (static assets) and the API | TypeScript, bundled by Wrangler |
| Database | Cloudflare D1 (SQLite) | binding `DB`, database `snafu-rally`, schema in `migrations/` |
| Photo storage | Cloudflare R2 | binding `PHOTOS`, bucket `snafu-rally-photos` |
| Staff sign-in | Cloudflare Access (Zero Trust free plan, up to 50 users) | One-time PIN by email, plus Google if wanted |
| Access token check | `jose` | current major, bundled into the Worker |
| CLI / local server | `wrangler` | current 4.x; `wrangler dev` runs Worker, D1 and R2 locally |
| CSV parsing | PapaParse **5.4.1** | vendored at `web/vendor/papaparse.min.js` (admin pages only, classic script, `window.Papa`) |
| Worker tests | `vitest` + `@cloudflare/vitest-plugin` | the vitest version the plugin supports (`@cloudflare/vitest-pool-workers` was renamed to this) |
| Browser tests | `playwright` ^1.63.0 (Chromium) + Node built-in `node:test` | Node 20+ |
| Types | `typescript`, `@cloudflare/workers-types` | |
| Deploy | Workers Builds (Cloudflare dashboard, connected to the GitHub repo) runs `npm run deploy` | or `npm run deploy` by hand |

Pin exact versions in `package-lock.json`. No supabase-js, no Netlify, no CDN scripts.

`package.json` scripts:
```json
{
  "dev": "wrangler d1 migrations apply snafu-rally --local --env dev && wrangler dev --env dev --port 8787",
  "test:setup": "playwright install chromium",
  "test": "npm run test:worker && npm run test:files && npm run test:web",
  "test:quick": "npm run test:worker && npm run test:files && node --test --test-concurrency=1 --test-name-pattern=\"^smoke: \" tests/web/pages.test.mjs tests/web/rider.test.mjs tests/web/staff.test.mjs",
  "test:worker": "vitest run",
  "test:files": "node --test tests/files.test.mjs",
  "test:web": "node --test --test-concurrency=1 tests/web/*.test.mjs",
  "check": "node scripts/deploy-config.mjs && node scripts/check-config.mjs wrangler.deploy.jsonc",
  "deploy": "npm run check && wrangler d1 migrations apply snafu-rally --remote -c wrangler.deploy.jsonc --env= && node scripts/deploy.mjs",
  "export": "npm run check && node scripts/export.mjs"
}
```
`"type": "module"`, `"private": true`, `"license": "GPL-3.0-or-later"`. Description:
`SNAFU rally bonus claims and scoring: Cloudflare Worker + D1 + R2`.

License: GPL-3.0-or-later (same as the original `snafu-rally-scoring` repo).

---

## 3. File layout

```
.gitignore                 node_modules/, .wrangler/, tmp/, backups/, test-results/, .dev.vars, .DS_Store,
                           deploy.env, wrangler.deploy.jsonc
CLAUDE.md                  short agent notes (context, decisions, commands)
LICENSE                    GPL v3
README.md                  setup guide (Cloudflare account, domain, D1, R2, Access, deploy)
docs/admin-guide.md        how to run a rally (for admins: setup, scouters, rally day, results)
SPEC.md                    this file
package.json
tsconfig.json
vitest.config.ts           vitest-plugin config (env.dev); test key pair for Access tokens (8.1)
wrangler.jsonc             Worker, assets, D1, R2, vars, env.dev (section 7.1); placeholders for the ids
deploy.env                 not committed: the production ids for deploy-config.mjs (section 7.4)
migrations/0001_initial.sql  the whole database (section 4); later changes are new numbered files
migrations/0002_photo_pool_location_board.sql  photo pool, bonus location, public board switch (4.4)
worker/index.ts            fetch handler: security checks, staff page guard, router, error replies
worker/env.ts              the Env type (bindings and vars)
worker/context.ts          what a handler gets (Ctx) and readJson() (type and 64 KB checks)
worker/settings.ts         getSettings() and the settings reply
worker/routes.ts           THE route table: method, path pattern, role, handler (section 5.3)
worker/auth.ts             rider token lookup, Access token check, dev sign-in guard, staff role
worker/errors.ts           RuleError(status, message) and the JSON error reply
worker/db.ts               small helpers: first(), all(), run(), batch(), now()
worker/photos.ts           R2 keys, upload checks (size, type, file sniff), serving, copy, delete
worker/rider.ts            rider session, photo upload, submit, own photo view
worker/public.ts           leader board
worker/scorer.ts           claims list/decide/add, rider summary, activity, staff leader board
worker/admin.ts            settings, riders, bonuses, combos, imports, deletes, bonus photos
worker/scout.ts            scouter session/submit/leader board, candidate review (section 12)
worker/coords.ts           latitude / longitude reader: decimal degrees or degrees and minutes (5.7)
scripts/deploy-config.mjs  fills the placeholders from deploy.env or build variables (section 7.4)
scripts/deploy.mjs         wrangler deploy labelled with the git commit (section 7.4)
scripts/check-config.mjs   refuses to deploy with placeholders or dev sign-in on (section 7.4)
scripts/export.mjs         D1 export to backups/ after a rally (section 7.6)
samples/rider-master.csv   Rider Number,Name,Email
samples/bonus-master.csv   Bonus ID,POINTS,Name,Description
samples/combo-master.csv   Combo ID,Member Bonus ID
web/_headers               security headers for every page (section 6.1)
web/vendor/papaparse.min.js
web/lib.js                 shared helpers (ES module)
web/styles.css
web/index.html             landing
web/rider.html             riders (public; token in the link)
web/leaderboard.html       public leader board
web/staff/index.html       staff menu (also served at /staff and /staff/): the picture and links to the staff pages
web/staff/scorer.html      claim review (cards / table, claim dialog with reference photo)
web/staff/activity.html    claim feed, riders last seen, staff last seen
web/staff/admin.html       admins: settings, rider import, riders, scouters, deletes
web/staff/bonuses.html     admins: scouter photos to review, bonuses, combos, bonus/combo import (12.4)
web/staff/scout.html       scouters: bonuses that need a reference photo, send one (12.3)
web/staff/coords.js        the same coordinate reader for the import preview (5.7)
web/staff/setup.js         shared by admin.html and bonuses.html: CSV checks, edit dialog, error wording,
                           photo file names (bonus code) and the zip maker
tests/seed.sql             test data for the browser tests
tests/worker/setup.ts      before every test: reset() D1 and R2, apply the migrations
tests/worker/helpers.ts    seed(), call(), accessToken() and other test helpers
tests/worker/*.test.ts     database, routes and security tests (section 8)
tests/web/harness.mjs      starts wrangler dev (env dev, own local state in tmp/), seeds, opens Chromium
tests/web/*.test.mjs       browser tests (section 8)
tests/files.test.mjs       file checks with no server (section 8.2 test 19)
tests/shared/coords-cases.json  coordinate examples both readers must agree on (coords.test.ts, files.test.mjs)
```

Everything under `web/staff/` and `/api/staff/` is behind Cloudflare Access. Everything else is public.

---

## 4. Database (`migrations/`, D1 / SQLite)

Applied with `wrangler d1 migrations apply` (locally, in tests and on deploy). Changes after the first
release go in new numbered files (`0002_...sql`); never edit an applied migration.

SQLite rules used throughout:
- Ids and tokens are UUID text made by the Worker (`crypto.randomUUID()`), `check (length(x) = 36)`.
- Times are UTC ISO text: default `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`; the Worker writes the
  same format (`new Date().toISOString()`).
- Booleans are `integer not null check (x in (0, 1))`.
- Status columns are text with `check (status in (...))` (no enums).
- Foreign keys are enforced (D1 enforces them; never turn them off). `on update cascade` where noted.
- Who did something is a plain text column the Worker fills: `'rider <number>'`, a staff email, or `'system'`.

### 4.1 Tables

**settings** (single row)
- `id integer primary key check (id = 1)`
- `event_name text not null default 'SNAFU Rally' check (length(trim(event_name)) > 0)`
- `max_attempts integer not null default 3 check (max_attempts between 1 and 10)`
- `claims_open` boolean, default 1
- `rider_sees_score` boolean, default 1 (riders see their own score)
- `rider_sees_status` boolean, default 1 (off: riders see every submission as "received")
- `max_ref_photos integer not null default 5 check (max_ref_photos between 1 and 20)` (0002): the
  most photos one bonus's photo pool holds, waiting plus approved (12.1)
- `public_leaderboard` boolean, default 1 (0002): off, the public leader board refuses (5.5);
  separate from `rider_sees_score`
- Seed: `insert into settings (id) values (1);`

**scorers**
- `email text primary key check (email = lower(email) and length(email) > 3)`
- `is_admin` boolean, default 0
- Admins change it on the admin page (5.7, Scorers card in 6.8). Nobody is promoted automatically:
  the first admin is added by hand with SQL (README), which also stays the way back in if the list is
  ever wrong. (The comment in `0001_initial.sql` still says "only with SQL"; applied migrations are
  never edited.) The last admin is guarded in the Worker's SQL, not by a trigger, so a reset or a
  hand-run SQL fix can still change any row. Staff changes keep no history (only claims do).

**staff_seen** (when each staff email last used the staff API)
- `email text primary key`, `last_seen_at text not null`
- The Worker upserts it on a staff request when the stored time is older than 1 minute. It replaces
  "last sign-in" (Access does not tell the Worker about sign-ins).

**riders**
- `id integer primary key autoincrement`
- `rider_number integer not null unique check (rider_number > 0)`
- `name text not null check (length(trim(name)) > 0)`
- `email text check (email is null or email = lower(email))`
- `token text not null unique check (length(token) = 36)`
- `created_at` time, default now
- `last_seen_at text` (rider last opened their page; null = link never opened)

**bonuses**
- `code text primary key check (code glob '[A-Z][A-Z][A-Z][A-Z]' or code glob '[A-Z][A-Z][A-Z][0-9]')`
  (4 letters, or 3 letters + 1 digit)
- `name text`, `points integer not null` (negative = percent penalty), `description text`,
  `sort_order integer`, `created_at` time
- `lat real check (lat is null or (lat between -90 and 90))`, `lon real check (lon is null or (lon
  between -180 and 180))` (0002): the bonus location in decimal degrees. The Worker allows both or
  neither (`'Enter both latitude and longitude, or neither.'`).
- `ref_photo_path text` (R2 key of the reference photo, `bonus/<CODE>/<uuid>.<ext>`, or null)
- `updated_by text` (who made the latest change; used by the trigger in 12.1)

**combo_members**
- `combo_code text not null references bonuses(code) on update cascade on delete cascade`
- `member_code text not null references bonuses(code) on update cascade on delete cascade`
- `primary key (combo_code, member_code)`, `check (combo_code <> member_code)`

**claims** (one row per submission attempt)
- `id text primary key` (UUID)
- `client_id text unique` (made by the phone; makes retries idempotent)
- `rider_id integer not null references riders(id) on delete cascade`
- `bonus_code text not null references bonuses(code) on update cascade` (no delete cascade:
  deleting a bonus that has claims is blocked on purpose)
- `photo_path text` (R2 key, see 5.8)
- `note text check (note is null or length(note) <= 500)`
- `photo_sha256 text check (photo_sha256 is null or (length(photo_sha256) = 64 and photo_sha256 = lower(photo_sha256)))`
  (fingerprint of the original photo file, made by the phone; used to detect a double send, 5.4)
- `taken_at text` (photo file time reported by the phone)
- `submitted_at` time, default now
- `submitted_by text not null` (`'rider <number>'` or a staff email)
- `status text not null default 'pending' check (status in ('pending', 'approved', 'denied'))`
- `decided_by text`, `decided_at text`
- `reason text check (reason is null or length(reason) <= 500)`
- `last_actor text not null` (who made the latest insert or change; the Worker sets it on every write;
  the audit triggers copy it)
- Indexes: unique partial `claims_one_approved on claims (rider_id, bonus_code) where status = 'approved'`;
  unique partial `claims_same_photo on claims (rider_id, bonus_code, photo_sha256) where photo_sha256 is not null`
  (the same photo cannot make two claims for one bonus);
  `claims_status_idx (status, submitted_at)`; `claims_rider_idx (rider_id, bonus_code)`.

**claim_events** (audit log, written only by trigger)
- `id integer primary key autoincrement`
- `claim_id text not null references claims(id) on delete cascade`
- `action text not null check (action in ('submitted', 'approved', 'denied', 'reverted'))`
- `from_status text`, `to_status text not null`
- `actor text not null`, `reason text`, `at` time, default now
- Index `claim_events_claim_idx (claim_id, at)`

Scouter tables (`scouters`, `ref_candidates`) are in section 12.1.

### 4.2 Triggers (the last line behind the Worker's checks)

SQLite triggers cannot change `NEW`, so the Worker sets `decided_by`, `decided_at` and `last_actor`
itself; the triggers check and record.
- `claims_status_rule` (BEFORE UPDATE OF status): when the status changes and the change is not
  `pending -> approved|denied` or `approved|denied -> pending`:
  `RAISE(ABORT, 'Cannot change a claim from this status. Revert it to pending first.')`.
  (The Worker checks first and gives the exact message from 5.6.)
- `claims_evidence_locked` (BEFORE UPDATE): when `rider_id`, `bonus_code`, `photo_path` (`is not`)
  or `submitted_at` changes: `RAISE(ABORT, 'Claim evidence cannot be edited. Deny it and add a new claim instead.')`.
- `claims_log_insert` (AFTER INSERT): event `('submitted', null, new.status, new.submitted_by, new.reason)`.
- `claims_log_status` (AFTER UPDATE OF status, when `old.status is not new.status`): action
  `'reverted'` when the new status is pending, else the status; actor `new.last_actor`; reason `new.reason`.

### 4.3 Views

- `approved_direct`: distinct `(rider_id, bonus_code)` from claims where approved.
- `approved_effective(rider_id, bonus_code, via_combo)`: approved_direct with `via_combo = 0`,
  UNION each rider x each combo where every member is in approved_direct and the combo itself is
  not (so a combo never counts twice), `via_combo = 1`. One level only (no nested combos).
- `rider_scores`: per rider (left joins, so riders with nothing still appear):
  `rider_id, rider_number, name, base_points` (sum of positive points, default 0),
  `worst_penalty` (min of negative points, null if none), `bonuses_counted` (count with points >= 0),
  `score = round(base_points * (1 + coalesce(worst_penalty, 0) / 100.0), 2)`.
- `claims_detail`: claims columns + `rider_number`, `rider_name`, `bonus_name`, `points`,
  `bonus_is_combo` (exists in combo_members as combo_code), `bonus_ref_photo` (the bonus `ref_photo_path`).
- `claim_activity`: one row per `claim_events` row joined to claims, riders, bonuses:
  `id, at, action, actor, from_status, to_status, reason, claim_id, rider_number, rider_name,
  bonus_code, bonus_name, points`.
- `rider_activity`: one row per rider: `rider_number, name, last_seen_at, claims` (count),
  `pending, approved, denied` (counts by status), `last_claim_at` (max submitted_at),
  `score` (from `rider_scores`, default 0).

Scoring rule (matches the old sheet): sum of approved positive bonuses, then multiplied by
`(1 + worst approved penalty / 100)`. Example: 160 pts with LAT1 (-25) = 120.

Views hold no access rules (SQLite has none). Who may read what is decided by the route table (5.3).

### 4.4 `0002_photo_pool_location_board.sql`

- `settings.max_ref_photos` and `settings.public_leaderboard` (4.1).
- `bonuses.lat` and `bonuses.lon` (4.1).
- Drops `ref_candidates_one_pending`: a scouter may have several waiting photos for one bonus.
- Replaces trigger `bonuses_ref_photo_changed` with the photo pool rule (12.1).
- Puts candidates that the old trigger had `closed` back to `pending` (into the pool).

---

## 5. Worker (`worker/`)

### 5.1 Request handling (`index.ts`)

- `wrangler.jsonc` sends `/`, `/api/*`, `/photos/*` and `/staff/*` to the Worker first; everything else is
  a static file from `web/` (7.1). `/` serves `index.html` (with `html_handling: "none"` the asset
  server would answer 404).
- `/staff/*` (pages): the Worker checks the Access token (5.2) and then serves the file from the
  `ASSETS` binding; `/staff` and `/staff/` serve `staff/index.html` (the staff menu, so the bare
  address Access sends people back to is not a missing page). No token: a GET or HEAD is redirected (302) to `/?error=sign-in`; any other method
  gets the 401 text `Sign in required. Open this page again to sign in.`
- **Missing pages and page errors** go to the landing page (6.4): a GET or HEAD for a page path
  (anything but `/api`, `/photos` and the paths under them) that has no file in `web/` is redirected (302, `no-store`)
  to `/?error=not-found`; one that fails with a 500 goes to `/?error=server`. Only the fixed code goes
  in the address, never the path or query asked for (a mistyped rider link holds the token). Other
  methods keep the plain 404. Unknown paths reach the Worker because the asset server hands it
  every request with no matching file. `/api/*` and `/photos/*` always keep their JSON errors.
- `/api/*`: look the route up in the route table (5.3). No match -> 404 `{ "error": "Not found." }`.
- **Writes** (POST, PUT, DELETE) must carry header `X-Rally: 1`, and when an `Origin` header is
  present it must equal the request's own origin. Otherwise 403 `{ "error": "Request refused." }`.
  (Blocks cross-site form posts riding on the Access cookie.) The API sends no CORS headers at all.
- JSON bodies must be `Content-Type: application/json`, at most 64 KB; photo uploads at most 10 MB
  (5.8). Bad JSON -> 400 `Bad request.`
- Replies: JSON with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Errors are
  `{ "error": "<message>" }`. A `RuleError(status, message)` thrown anywhere becomes that reply.
  Statuses: 400 rule refused (the message reaches the page as is), 401 rider link or sign-in problem,
  403 not allowed, 404 not found, 413 too large. Anything else is logged with `console.error` and
  answered 500 `Something went wrong on the server. Try again.` (no stack or SQL in the reply).
- A D1 constraint error the rule code did not foresee becomes 400 with a plain message:
  unique -> `That is already used.`; foreign key -> `That is still in use.`; check / trigger ->
  the trigger message if it has one, else `That value is not allowed.`

### 5.2 Who is calling (`auth.ts`)

**Riders**: header `X-Rider-Token: <uuid>`. Not UUID-shaped or no rider with it ->
401 `This rider link is not valid. Ask the rally staff for a new one.` The token is never put in a
URL by the pages (only the rider's own link has it, in `?t=`).

**Staff**: Cloudflare Access puts a signed token in header `Cf-Access-Jwt-Assertion` on every request
to a protected path. The Worker verifies it with `jose` (`createRemoteJWKSet` on
`https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, cached per isolate; `jwtVerify` with
`issuer: https://<ACCESS_TEAM_DOMAIN>` and `audience: ACCESS_AUD`) and takes the `email` claim,
lower case. Missing or bad token -> 401 `Sign in required. Reload the page to sign in.` This fails
closed: if Access were ever switched off for a path, staff routes stop working instead of opening up.

**Dev sign-in** (local only): when var `ALLOW_DEV_LOGIN` is `"true"` **and** the request host is
`localhost` or `127.0.0.1`, header `X-Dev-Email` (or cookie `rally_dev_email`, 7.5) is accepted
instead of the Access token. Only
`env.dev` sets that var (7.1); `check-config.mjs` refuses to deploy if the top level sets it.

**Test keys**: when var `ACCESS_JWKS` (a JSON key set) is present, the Worker checks Access tokens
against it instead of fetching Cloudflare's keys. Only the Worker tests set it (8.1);
`check-config.mjs` refuses it at the top level.

**Roles** (from the email, per request): `admin` (in `scorers` with `is_admin = 1`), `scorer` (in
`scorers`), `scouter` (in `scouters`, 12.1). Someone can be a scorer and a scouter. Refusals:
- not a scorer: 403 `Not authorized. Your email is not on the scorer list.`
- not an admin: 403 `Not authorized. Only rally admins can do this.`
- not a scouter: 403 `Not authorized. Your email is not on the scouter list.`

Every staff request also updates `staff_seen` (4.1) for that email, at most once a minute.

### 5.3 Route table (`routes.ts`)

Each entry: method, path pattern, role (`public`, `rider`, `staff` (any signed-in email), `scorer`,
`admin`, `scouter`, `scouter_or_admin`, `dev`), handler. The Worker checks the role before the handler runs.
`scorer` includes admins. The table below is the whole API; the security tests compare the table
with this list, so a new route fails them until it is added here on purpose.

| Method | Path | Role | What |
|---|---|---|---|
| GET | `/api/public/leaderboard` | public | leader board (5.5) |
| GET | `/photos/ref/<key>` | public | reference photo `bonus/...` (5.8) |
| GET | `/api/rider/session` | rider | rider session (5.4) |
| PUT | `/api/rider/photo/<client_id>.<ext>` | rider | upload a claim photo (5.4) |
| POST | `/api/rider/submit` | rider | send a claim (5.4) |
| GET | `/api/rider/photo?path=<key>` | rider | own claim photo (5.4) |
| GET | `/api/staff/me` | staff | `{ email, role, is_scouter, scouter_name }` (role null if not a scorer) |
| GET | `/api/staff/claims?view=pending\|decided&filter=` | scorer | claims list (5.6) |
| POST | `/api/staff/claims/<id>/decide` | scorer | approve / deny / revert (5.6) |
| POST | `/api/staff/claims` | scorer | add a claim for a rider (5.6) |
| PUT | `/api/staff/photo/<uuid>.<ext>` | scorer | upload a staff claim photo |
| GET | `/api/staff/photo?path=<key>` | staff | claim or scouter photo, if the caller may see it (5.8) |
| GET | `/api/staff/riders` | scorer | riders without tokens: id, rider_number, name, email |
| GET | `/api/staff/bonuses` | scorer | all bonuses incl. penalties, with `is_combo`, members, photo status |
| GET | `/api/staff/settings` | scorer | settings row |
| GET | `/api/staff/summary/<rider_number>` | scorer | rider summary (5.6) |
| GET | `/api/staff/activity` | scorer | tiles, feed, riders, staff (5.6) |
| GET | `/api/staff/leaderboard` | scorer | leader board even when hidden |
| PUT | `/api/staff/settings` | admin | save settings (5.7) |
| GET | `/api/staff/admin/riders` | admin | riders with tokens |
| POST | `/api/staff/admin/riders` | admin | add rider |
| PUT | `/api/staff/admin/riders/<id>` | admin | edit rider |
| DELETE | `/api/staff/admin/riders/<id>` | admin | delete rider (claims cascade) |
| POST | `/api/staff/admin/riders/<rider_number>/new-link` | admin | new token, old link dies |
| POST | `/api/staff/admin/import/riders` | admin | upsert riders on rider_number |
| POST | `/api/staff/admin/bonuses` | admin | add bonus |
| PUT | `/api/staff/admin/bonuses/<CODE>` | admin | edit bonus (not the code, not the photo) |
| DELETE | `/api/staff/admin/bonuses/<CODE>` | admin | delete bonus and its photo file |
| PUT | `/api/staff/admin/bonuses/<CODE>/photo` | admin | upload and set the reference photo |
| DELETE | `/api/staff/admin/bonuses/<CODE>/photo` | admin | remove the reference photo |
| POST | `/api/staff/admin/import/bonuses` | admin | upsert bonuses on code |
| PUT | `/api/staff/admin/combos/<CODE>` | admin | set a combo's members (empty = remove) |
| POST | `/api/staff/admin/import/combos` | admin | replace all combos |
| POST | `/api/staff/admin/delete-all` | admin | delete all claims / riders / bonuses / combos |
| GET | `/api/staff/admin/scorers` | admin | scorer list: email, is_admin, last_seen_at (5.7) |
| POST | `/api/staff/admin/scorers` | admin | add scorer `{ email, is_admin }` |
| PUT | `/api/staff/admin/scorers/<email>` | admin | make admin or scorer only `{ is_admin }`; never the last admin |
| DELETE | `/api/staff/admin/scorers/<email>` | admin | remove scorer (also yourself); never the last admin |
| GET | `/api/staff/admin/scouters` | admin | scouter list (12.1) |
| POST | `/api/staff/admin/scouters` | admin | add scouter |
| PUT | `/api/staff/admin/scouters/<email>` | admin | rename scouter |
| DELETE | `/api/staff/admin/scouters/<email>` | admin | remove scouter (photos stay) |
| GET | `/api/staff/admin/candidates?view=pending\|decided` | admin | scouter photos (12.1) |
| POST | `/api/staff/admin/candidates/<id>/decide` | admin | approve / reject (12.1) |
| GET | `/api/staff/scout/session` | scouter | scout session (12.1) |
| PUT | `/api/staff/scout/photo/<CODE>/<client_id>.<ext>` | scouter_or_admin | upload a candidate photo (admins: bulk upload, 12.4) |
| POST | `/api/staff/scout/submit` | scouter_or_admin | send a candidate (12.1) |
| GET | `/api/staff/scout/leaderboard` | scouter_or_admin | scouter board (12.1) |
| POST | `/api/dev/login` | dev | local dev sign-in cookie (7.5); 404 unless the dev guard (5.2) holds |

Writes that depend on a count or a state (attempts, claims open, already approved, already
decided, already has a photo) repeat the condition in the SQL statement itself (`insert ... select
... where`, `update ... where status = ?`) or run in one `db.batch()` (a D1 batch is one
transaction), so two requests at once cannot both pass. If a guarded statement changes no row, run
the checks again and reply with the first failing message.

### 5.4 Rider routes (`rider.ts`)

**`GET /api/rider/session`**: first sets `riders.last_seen_at = now` when it is null or older than
1 minute (keeps writes low), then returns:
```
{ event_name, claims_open, max_attempts,
  shows_score, shows_status,       // settings.rider_sees_score / rider_sees_status
  shows_leaderboard,               // settings.public_leaderboard
  rider: { number, name },
  score: { total, base_points, worst_penalty, bonuses_counted },   // from rider_scores, 0 defaults;
                                   // null when rider_sees_score is off
  bonuses: [ { code, name, points, description, lat, lon, is_combo,
               ref_photo,    // /photos/ref/<key> of the approved reference photo, or null
               counted,      // in approved_effective for this rider
               attempts,     // count of this rider's claims for the bonus
               status,       // 'approved' if any approved, else 'pending' if any pending,
                             // else 'denied' if any claims, else null
               history: [ { client_id, status, submitted_at, photo_path, reason, by_staff } ] } ],
                             // this rider's claims for the bonus, newest first;
                             // by_staff = submitted_by does not start with 'rider '
  server_time }              // so the page can show how old a saved copy is
```
When `rider_sees_status` is off the Worker hides the results: `status` is `'received'` for any bonus
with claims (null without), `counted` is always false, and each history item has status `'received'`
and reason null. No result words appear anywhere in the reply.
Bonuses: only `points >= 0` (penalties hidden from riders), ordered `sort_order` (nulls last), then `code`.
The reply never holds emails, other riders, tokens or penalties.

**`PUT /api/rider/photo/<client_id>.<ext>`** (body = the image bytes, `Content-Type` = its type):
`client_id` UUID-shaped, `ext` 1-5 letters/digits, upload checks from 5.8. Key
`claims/r<rider id>/<client_id>.<ext>`. If that key already exists, reply success without
overwriting (a retry). Reply `{ path }`. Photos are filed by rider id, not token, so a new link keeps
the rider's photos.

**`POST /api/rider/submit`** body `{ client_id, bonus_code, photo_path, photo_sha256, note, taken_at }`.
Double sends are answered as duplicates, not refused: the reply is
`{ claim_id, status, duplicate: true, same_photo }`, no claim is added and no attempt is used.
`status` is the existing claim's status (`'received'` when results are hidden). In order:
1. `client_id` must be UUID-shaped; `photo_sha256` null or 64 lower-case hex characters (`Bad request.`).
2. **Same send** (a retry of the same draft): if `client_id` already exists: another rider's ->
   `'Duplicate submission id.'`; own -> duplicate reply, `same_photo: false`.
3. **Same photo** (the rider picked the same photo again, for example after the page reloaded): code
   upper/trimmed; if this rider has a claim for that code with the same `photo_sha256` -> duplicate
   reply for that claim, `same_photo: true`.
4. If not `claims_open`: `'Claims are closed.'`
5. Code unknown or points < 0: `'Unknown bonus code <CODE>.'`
6. No photo and not a combo: `'A photo is required for bonus <CODE>.'`
7. Photo path not exactly `claims/r<own id>/<name>.<ext>` (name `[0-9A-Za-z_-]+`, ext 1-5
   letters/digits) or the file is not in R2: `'Photo does not belong to this rider.'`
8. Already approved: `'Bonus <CODE> is already approved for you.'`; when `rider_sees_status` is off the
   wording is `'Bonus <CODE> was already received. No need to send it again.'`
9. Attempts >= max: `'You have used all <n> attempts for bonus <CODE>. See rally staff.'`
10. Insert with `note` trimmed (empty -> null), `taken_at` if it parses as a time (else null),
    `photo_sha256`, `submitted_by = last_actor = 'rider <number>'`. Reply
    `{ claim_id, status: 'pending', duplicate: false, same_photo: false }` (`'received'` when results
    are hidden). Two sends at once: a unique-index conflict on `client_id` or `claims_same_photo` is
    answered with the duplicate reply for the claim that won, never with an error.

The photo check is best effort: a phone may re-encode a photo each time it is picked, giving a new
fingerprint. The client id is the guarantee for retries of one send. A new send with a different
photo (or a combo sent again, with or without a photo) is a new attempt on purpose: the rider may
be sending another or a corrected photo.

**`GET /api/rider/photo?path=<key>`**: the key must be the `photo_path` of one of this rider's claims
(including photos staff added for them), else 404 `Photo not found.` Streams the file (5.8). The page
fetches it with the token header and shows it as a blob link.

### 5.5 Public routes (`public.ts`)

**`GET /api/public/leaderboard`** -> `{ updated_at, rows: [ { finish, rider_number, name, score, bonuses_counted } ] }`,
`finish = rank() over (order by score desc)`, ordered by finish then rider_number. When
`public_leaderboard` is off: 403 `{ "error": "The leader board is hidden until the results are announced.", "hidden": true }`.
`rider_sees_score` does not affect it (riders may see their own score while the board is hidden).
`GET /api/staff/leaderboard` returns the same rows to scorers whatever the setting.

### 5.6 Scorer routes (`scorer.ts`)

**`GET /api/staff/claims?view=pending|decided&filter=<text>`**: `claims_detail` rows. Pending:
status pending, oldest first. Decided: not pending, `decided_at` newest first, limit 100. Filter:
digits = rider number exact, else bonus code prefix (case-insensitive). Each row gets `photo_url`
(`/api/staff/photo?path=...` or null) and `ref_photo_url` (`/photos/ref/...` or null).

**`POST /api/staff/claims/<id>/decide`** body `{ status, reason }` (`status` in approved, denied, pending):
- Not found: `'Claim not found.'`
- Deny with a blank reason: `'Enter a reason to deny.'`
- Not an allowed change (`pending -> approved|denied`, `approved|denied -> pending`):
  `'Cannot change a claim from <old> to <new>. Revert it to pending first.'`
- Update `status`, `reason` (trimmed, empty -> null), `last_actor = email`; to pending clears
  `decided_by/decided_at`, else sets them to the email and now. The update repeats
  `where status = <old>` so two scorers at once cannot both decide.
- Approving when the rider already has another approved claim for that bonus (unique index):
  `'This rider already has another approved claim for this bonus.'`
- Reply the updated `claims_detail` row.

**`POST /api/staff/claims`** body `{ rider_number, bonus_code, status, note, photo_path, reason }`
(`status` pending or approved, default pending): rider must exist (`'Rider <n> not found.'`), bonus
must exist, penalties included (`'Bonus <CODE> not found.'`), `photo_path` null or a key from
`PUT /api/staff/photo` (`claims/staff/<uuid>.<ext>`) that exists. `submitted_by = last_actor = email`;
when approved, `decided_by = email`, `decided_at = now`. No photo, attempt or open/closed checks
(staff override). Already approved: `'Rider <n> already has bonus <CODE> approved.'`

**`PUT /api/staff/photo/<uuid>.<ext>`**: upload checks (5.8), key `claims/staff/<uuid>.<ext>`, reply `{ path }`.

**`GET /api/staff/summary/<rider_number>`** -> `{ event_name, rider: { number, name }, score }`
(from `rider_scores`), `claims` (every `claims_detail` row for that rider, `submitted_at` ascending,
penalties included) and `combos` (bonuses in `approved_effective` with `via_combo = 1`:
code, name, points). Unknown rider: 404 `Rider <n> not found.`

**`GET /api/staff/activity`** -> `{ updated_at, tiles: { riders, seen, sent, pending, last_rider_claim_at },
feed` (newest 300 rows of `claim_activity`), `riders` (`rider_activity`), `staff` (every email in
`scorers` with `is_admin` and `last_seen_at` from `staff_seen`, ordered by email) `}`.

### 5.7 Admin routes (`admin.ts`)

- **Settings** `PUT /api/staff/settings` body `{ event_name, max_attempts, claims_open, rider_sees_score,
  rider_sees_status, max_ref_photos, public_leaderboard }`: blank name -> `'Enter an event name.'`;
  attempts not a whole number 1-10 -> `'Attempts allowed must be a whole number from 1 to 10.'`;
  photos per bonus not a whole number 1-20 -> `'Photos per bonus must be a whole number from 1 to 20.'`
  `max_ref_photos` and `public_leaderboard` left out keep their value. The reply (also
  `GET /api/staff/settings`) has every field, flags as booleans.
- **Riders**: number whole and > 0 (`'Rider number must be a whole number above 0.'`), name not blank
  (`'Enter a name.'`), email lower case or null. Duplicate number -> `'Rider number <n> is already used.'`
  A new rider gets a new token. `new-link` sets a new token and replies `{ token }`.
- **Import riders** body `{ rows: [ { rider_number, name, email } ] }`: re-checks every row with the
  same rules as the page (6.8) and refuses the whole import with the first 20 problems
  (`Row <n>: ...`, one per line) if any fail; otherwise upserts on `rider_number` in one batch
  (tokens stay the same; new riders get one). Reply `{ imported }`.
- **Bonuses**: code format (`'Bonus codes are 4 letters, or 3 letters and a digit, like ABCD or ABC1.'`),
  points whole, name / description / order optional. `lat` / `lon` optional, blank = none; JSON
  numbers, or text read by `parseCoord` (**Coordinates** below):
  `'Latitude must be from -90 to 90, like 31.99015 or N31 59.409.'`,
  `'Longitude must be from -180 to 180, like -81.0854 or W081 05.123.'`,
  `'Enter both latitude and longitude, or neither.'`
  Duplicate -> `'Bonus <CODE> is already used.'`
  Delete removes the row, then its reference photo file. A bonus with claims ->
  `'Bonus <CODE> has claims, so it cannot be deleted. Delete its claims first (Delete -> All claims).'`
- **Bonus photo** `PUT .../bonuses/<CODE>/photo` (image body): upload checks, key
  `bonus/<CODE>/<uuid>.<ext>`, set `ref_photo_path` (and `updated_by`), then delete the old file.
  `DELETE .../photo` clears `ref_photo_path`, then deletes the file. (Trigger effects: 12.1.)
- **Import bonuses** body `{ rows: [ { code, points, name, description, lat, lon } ] }`: same re-check
  (location problems as `Row <n>: latitude must be from -90 to 90, like 31.99015 or N31 59.409`, `Row <n>: enter both
  latitude and longitude, or neither`), upsert on `code`, `sort_order` = row order. A blank or missing
  `name`, `description` or location keeps what an existing bonus has (`coalesce`); new bonuses get null.
  Only the edit form clears them. **Import combos** body `{ rows: [ { combo_code, member_code } ] }`:
  re-check (both codes exist, combo not in its own list, no duplicate pair), then delete all
  `combo_members` and insert the rows in one batch.
- **Coordinates** (`worker/coords.ts` `parseCoord(value, 'lat' | 'lon')`; the same code without types
  is `web/staff/coords.js`, and `tests/shared/coords-cases.json` checks both). Accepted, with or
  without the degree sign and the minute (`'`) and second (`"`) marks, including the curly and
  prime forms GPS units and map sites paste: decimal degrees (`31.99015`, `-81.0854`, `+12.5`);
  degrees and decimal minutes (`N31 59.409`, `N31° 59.409'`, `31°59.409'N`, `81 5.123 W`);
  degrees, minutes and seconds (`N31 59 24.5`). A letter N / S (latitude) or E / W (longitude), any
  case, may come first or last; S and W are negative. Refused: the wrong letter for the axis, a letter
  and a sign together, two letters, minutes or seconds of 60 or more, decimals on any number but the
  last, more than 3 numbers, commas, exponents, other text. Stored as decimal degrees rounded to 6
  places; the range check (-90..90, -180..180) comes after.
- **Set combo** `PUT .../combos/<CODE>` body `{ members: [codes] }`: codes upper/trimmed, blanks and
  duplicates dropped. Combo bonus must exist (`'Bonus <CODE> not found. Add the combo as a bonus first.'`),
  not in its own list (`'A combo cannot include itself.'`), every member exists
  (`'Bonus not found: A, B.'`), not exactly one member (`'A combo needs at least 2 bonuses.'`).
  Replaces that combo's rows in one batch; an empty list removes the combo. Reply `{ members }` (count).
- **Scorers** (admins only). List: `email, is_admin, last_seen_at` (from `staff_seen`), admins first,
  then by email. Add `{ email, is_admin }`: email lower case and must look like one (`'Enter an email
  address.'`), `is_admin` a JSON boolean (else `'Bad request.'`); duplicate ->
  `'<email> is already on the scorer list.'` Role `PUT .../scorers/<email>` `{ is_admin }`; remove
  `DELETE .../scorers/<email>`; unknown email -> 404 `'Scorer not found.'`. An admin may demote or
  remove themself. The last admin cannot be removed (`'You cannot remove the last admin. Make someone
  else an admin first.'`) or demoted (`'You cannot take admin away from the last admin. Make someone
  else an admin first.'`): the update and delete repeat the admin count in their `where`
  (`is_admin = 0 or (select count(*) from scorers where is_admin = 1) > 1`), so two admins removing
  each other at once leave one. Changes take effect on the person's next request (roles are read per
  request, 5.2). No super admin.
- **Delete all** body `{ what, confirm }`: `what` in `claims`, `riders`, `bonuses`, `combos` (else
  `'Unknown list <what>.'`); `confirm` must be exactly `DELETE ALL <WHAT>` in upper case (else
  `'Type DELETE ALL <WHAT> to confirm.'`). Claims: delete all (events cascade). Riders: delete all
  (claims cascade). Bonuses: delete all claims, then all bonuses (combo members and candidates
  cascade). Combos: delete all `combo_members` (combo bonuses stay). Reply `{ deleted }` = rows deleted
  from the named table. Photo files stay in R2.

### 5.8 Photos (`photos.ts`, R2)

One private bucket, three key prefixes:

| Prefix | What | Who can read |
|---|---|---|
| `claims/r<rider id>/<client_id>.<ext>` | rider claim photos | that rider (5.4), scorers |
| `claims/staff/<uuid>.<ext>` | photos staff added | that rider if on their claim, scorers |
| `scout/<CODE>/<client_id>.<ext>` | scouter candidates (12.1) | admins; every scouter while it is in the pool (waiting or approved); the sender always |
| `bonus/<CODE>/<uuid>.<ext>` | reference photos | everyone, via `/photos/ref/<key>` |

- Upload checks: size 1 byte to 10 MB (`'Photos must be under 10 MB.'`, 413); `Content-Type` one of
  `image/jpeg`, `image/png`, `image/webp`, `image/heic`, `image/heif`; and the first bytes must match
  that type (JPEG `FF D8 FF`, PNG signature, `RIFF....WEBP`, `ftyp` box with `heic`/`heif`/`mif1`
  brand). Else `'That file is not a photo.'` The type is stored in the object's HTTP metadata.
- Nothing lists the bucket for anyone. Keys are only ever learned from rows the caller may read.
- Serving: stream the R2 body with its stored type, `X-Content-Type-Options: nosniff`,
  `Content-Disposition: inline`. Claim and scout photos `Cache-Control: private, max-age=3600`.
  Reference photos `Cache-Control: public, max-age=31536000, immutable` (names are random, a new
  photo gets a new name). `/photos/ref/<key>` only serves keys starting `bonus/` that are some
  bonus's current `ref_photo_path` or an approved candidate's `ref_path`, else 404.
- `GET /api/staff/photo?path=`: `claims/...` for scorers; `scout/...` for admins, for any scouter while
  that candidate is `pending` or `approved`, and for the scouter who sent it (any status); anything
  else 404 `Photo not found.`
- Copy (candidate approval, 12.1): read the scout object, write it to `bonus/<CODE>/<uuid>.<ext>`.
- Deletes happen only after the row change that stops using the file has succeeded.

### 5.9 Details settled while building

Small rules and messages the sections above leave open. Same status rules as 5.1.
- **Text lengths**: notes and reasons over 500 characters: `Notes can be at most 500 characters.` /
  `Reasons can be at most 500 characters.` Event name at most 100 (`The event name can be at most 100
  characters.`), rider and scouter names at most 100 (`Names can be at most 100 characters.`), bonus
  names 200, descriptions 2000.
- **Decide**: deciding a claim to the status it already has: `This claim is already <status>.` If the
  guarded update changes nothing and the checks then pass:
  `Someone else changed this claim a moment ago. Refresh and check it again.`
- **Add a claim**: a `photo_path` that is not a `claims/staff/` key from the upload route, or is missing:
  `Photo not found. Add it again.`
- **Staff photo view**: a `claims/...` key is served only when some claim's `photo_path` is that key.
- **`GET /api/staff/bonuses`** rows: `code, name, points, description, sort_order, ref_photo_path,
  ref_photo_url, is_combo, members` (member codes), `needs_photo` (12 rule), `waiting` (pending
  candidates). Ordered `sort_order` (nulls last), then `code`.
- **Riders**: an email that is not blank must look like one: `Enter an email address, or leave it
  blank.`; in an import `Row <n>: email "<x>" is not an email address`. Unknown rider id on edit or
  delete: 404 `Rider not found.`; delete replies `{ deleted: 1 }`. Add and edit reply the rider row
  with its token.
- **Bonuses**: `Points must be a whole number.`, `Order must be a whole number.`; unknown code on edit,
  delete or photo: 404 `Bonus <CODE> not found.` Add and edit reply the bonus row. Photo set replies
  `{ path, url }`; photo remove replies `{ removed }`. A stored reference photo gets the extension of
  its type (`jpg`, `png`, `webp`, `heic`, `heif`).
- **Imports**: no rows: `No rows to import.`; more than 2000: `Import at most 2000 rows at a time.`
  Row checks use the page's wording: `Row <n>: rider number "<x>" is not a whole number`,
  `Row <n>: name is blank`, `Row <n>: rider <n> appears twice`, `Row <n>: "<CODE>" is not 4 letters or
  3 letters + 1 digit`, `Row <n>: points "<x>" is not a whole number`, `Row <n>: <CODE> appears twice`,
  `Row <n>: combo <CODE> is not an imported bonus`, `Row <n>: member <CODE> is not an imported bonus`,
  `Row <n>: a combo cannot include itself`, `Row <n>: <COMBO>/<MEMBER> appears twice`. More than 20
  problems end with `...and <n> more`.
- **Delete all** counts the named table before deleting, in the same batch (D1's change count also
  counts rows removed by cascades and triggers, so it cannot be used for this).
- **Scouters**: unknown email on rename or remove: 404 `Scouter not found.` Add and rename reply
  `{ email, name }`.
- **Candidate approval**: the scout file is missing: `The photo file is missing. Reject it instead.`
- **Scout session** `mine[].photo_url` is the `/api/staff/photo?path=` link.

---

## 6. Web pages (`web/`)

### 6.1 Shared conventions
- Every page: `<meta name="viewport" content="width=device-width, initial-scale=1">`, `styles.css`,
  one `<script type="module" src="<page>.js">`: the page script sits next to the page (`rider.js`,
  `staff/scorer.js`, ...) because the CSP allows no inline scripts. It imports from `lib.js`
  (`../lib.js` under `staff/`). Same-origin only:
  the pages call `/api/...` on their own host, so no config file exists.
- Escape all data inserted as HTML with `esc()`. No inline `on...=` handlers.
- Mobile-first; touch targets at least 46px.
- `web/_headers` for `/*`:
  `Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Permissions-Policy: camera=(self), geolocation=()`.
  The Worker adds the same headers to the `/staff/*` pages it serves.

### 6.2 `lib.js` exports
- `$(sel, root)`, `esc(v)` (escapes `& < > " '`), `fmtTime(v)` (locale string, month short, day,
  hour, 2-digit minute; '' for empty), `ago(v)` (`never`, `just now`, `<n> min ago`,
  `<h> h <m> min ago` under 6 hours, else `fmtTime`).
- `api(path, { method = 'GET', body, token, raw })`: `fetch` with `redirect: 'manual'`,
  `X-Rally: 1` on writes, `X-Rider-Token` when `token` is given, JSON body unless `raw` (a Blob, sent
  with its own type). Returns the parsed JSON. Throws an `Error` whose message is the reply's `error`
  (and with `.status`, `.hidden` copied from the reply). A redirect or a non-JSON reply on a staff route
  throws `'Your sign-in has expired. Reload the page to sign in again.'` with `.signedOut = true`.
- `errorText(err)`: network errors (`Failed to fetch|NetworkError|Load failed|network`) become
  `'No signal or the server could not be reached. Try again when you have coverage.'`; otherwise the message.
- `showMessage(el, text, kind='info')`: sets class `msg <kind>`, text, hides when empty.
- `shrinkImage(file, maxEdge=1600, quality=0.8)`: `createImageBitmap(file, {imageOrientation:'from-image'})`,
  scale longest edge to <= 1600, canvas -> JPEG blob; returns `{blob, ext:'jpg', type:'image/jpeg', shrunk:true}`.
  On any failure (e.g. HEIC on Android) return the original file `{blob:file, ext, type, shrunk:false}`;
  `ext` is the file's own extension if it is 1-5 letters/digits, else `jpg`. Canvas re-encoding drops
  photo metadata (intended for now).
- `newId()`: `crypto.randomUUID` with a `getRandomValues` fallback.
- `mapsUrl(lat, lon)`: `https://www.google.com/maps/search/?api=1&query=<lat>,<lon>` (opens the map
  app on phones, or the map site). `locationHtml(lat, lon)`: `<a class="map-link" target="_blank"
  rel="noopener noreferrer">Open in Maps</a>` plus the two numbers, or `''` when the bonus has no
  location. Used on the rider, scout, scorer and Bonuses pages. A link is not a script, so the CSP is
  unchanged.
- `currentStaff()`: `api('/api/staff/me')` -> `{ email, role, isScorer, isAdmin, isScouter, scouterName }`.
  On a page outside `/staff/` a sign-in redirect just means `{ email: null }` (not signed in).
- `notOnList(container, email, list)`: the "not on the list" card (wording per page below).
- `remember(key, fallback)` / `keep(key, value)`: JSON in localStorage, never throws (private mode).
- `sortableTable(el, cols, opts)`: renders `<div class="table-wrap"><table class="data">` into `el`;
  returns `{ set(rows) }`. Column: `{ key, label, num, desc, value(row), cell(row), cls, nosort }`
  (`desc` = first click sorts high-to-low; `cell` returns HTML, default is the escaped value).
  Header buttons `.th-sort[data-sort]`; clicking the current column reverses it. Active header gets
  `aria-sort` (CSS draws the arrow). Blank values sort as smallest. Stable sort. Options:
  `sort {key, dir}` default, `store` (localStorage key remembering the sort), `empty` text, `rowClass(row)`.
- `navBar(active, who)`: Review (`/staff/scorer.html`) and Activity for scorers, Scout for scouters,
  Admin and Bonuses only for admins, Leader board for everyone except a scouter who is not a scorer;
  a `Sign out` link to `/cdn-cgi/access/logout`, aligned right, when signed in.

### 6.3 Sending with poor signal (rider page)

Dead simple on purpose: no outbox, no service worker, nothing sends by itself. The rider takes the
photo with no signal and taps Submit when back in coverage. (An offline outbox is listed for future
consideration in section 10.)
- The photo input (`accept="image/*"`) offers the camera or the photo library. The camera works with
  no signal, so a rider can pick a photo on the open page while offline, or take photos with the
  phone's camera app and pick them later from the library. `taken_at` (the file time) tells the
  scorer when the photo was taken.
- **Draft** (in memory, at most one per bonus, kept while the page is open):
  `{ clientId, bonusCode, file, sha256, shrunk, photoPath }`.
  Picking a photo starts a new draft: `clientId = newId()`, and `sha256` = SHA-256 of the original
  file bytes (`crypto.subtle.digest`, lower-case hex), or null if hashing fails.
- **Submit**: shrink once (kept on the draft); upload unless `photoPath` is set
  (`PUT /api/rider/photo/<clientId>.<ext>`); then `POST /api/rider/submit` with `client_id` and
  `photo_sha256`. A network failure keeps the draft and shows
  `No signal or the server could not be reached. Your photo is kept - tap Submit again when you have coverage.`
  Tapping Submit again reuses the same upload and the same client id, so the server sees a retry, not
  a new attempt.
- **Double sends are detected by the server** (5.4): the same client id (a retry of this draft), the
  same photo for the same bonus (the rider picked it again, for example after the page reloaded and
  the draft was lost). No claim is added and no attempt is used. A different photo is always a new
  attempt. The page shows, by the returned status:
  pending -> `Already received: <CODE>. No need to send it again.`;
  approved -> `Already approved: <CODE>. No need to send it again.`;
  denied -> `You already sent this photo for <CODE> and it was denied. Take a new photo to try again.`;
  received (results hidden) -> `Already received: <CODE>. No need to send it again.`
- If the page is closed or reloaded, the draft is gone: the rider picks the photo again from the
  library and submits; the photo check catches a repeat.
- `online` event while a draft is unsent: `Signal is back - you can submit now.`

### 6.4 `index.html` (landing page)
Title and heading "SNAFU Rally" (HTML text, not part of the picture), "Bonus claims and scoring",
over the picture `web/img/splash.jpg` (a CSS background; on wide screens the picture fills the left
side and the cards sit on the right). An error message (below) shows under the title. A Riders card (open the personal link
the staff sent; ask staff to send it again if lost) with a Leader board button (`#board-link`; hidden
when `GET /api/public/leaderboard` answers `hidden`, 5.5), and a Rally staff
card with links to scorer review, activity, admin, `Bonuses (admins)`, `Scouting (reference photos)`
(staff links go to `/staff/...`). Then the dev sign-in box (7.5).

`?error=<code>` shows an error message above the cards (5.1 sends missing pages and errors here):
`not-found` -> `That page does not exist. If it was your rider link, check that you opened the whole
link, or ask the rally staff to send it again.`; `sign-in` -> `Please sign in to use the staff pages.
Open the staff page again below.`; `server` -> `Something went wrong on the server. Try again in a
minute.`; any other value -> `Something went wrong. Try again, or start from this page.` The words
always come from this list, never from the address. The page then drops `?error=` from the address
(`history.replaceState`), so a reload does not show the message again.

### 6.5 `rider.html` (most important; beginners on phones)
- `<meta name="referrer" content="no-referrer">` (the address holds the token).
- Token from `?t=`, also saved to `localStorage.rally_token`; if absent, read from localStorage. The
  token stays in the address on purpose, so a bookmark or Home Screen shortcut keeps working (on
  iPhones a Home Screen shortcut has its own storage). Wrap storage in try/catch. No token:
  `'Open this page from your personal rider link.'`
- Loading: `GET /api/rider/session`. A failed first load shows
  `No signal. Open this page again when you have coverage.` A failed reload keeps the list on screen
  and shows `No signal - the list may be out of date.` (warn). A 401 shows its message and stops.
- Header: event name (also `document.title`) and `Rider <n> - <name>`.
- **Score card** at top: big total + `pts`; line joined with ` - `:
  `N bonus(es) approved`, `N waiting for review` (pending and not counted), `includes a X% penalty`.
  Below it a `Leader board` link to `leaderboard.html`, opened in a new tab (`target="_blank"`,
  `rel="noopener noreferrer"`: a Home Screen link may have no back button, and the address holds the
  token). The link is hidden when `shows_leaderboard` is false. The card, link included, is hidden if
  `session.score` is null (score hidden by the admin).
- If claims closed: warn message `'Claims are closed.'`
- **List view**: tabs `To get`, `Claimed`, `All`, each with a count. "Claimed" = counted, approved,
  pending or denied. "To get" = not claimed, or denied with
  attempts left (so that one is in both tabs; the badge says it can be sent again). Grouped `All`
  lists it once, under `To get`. On `All`, checkbox "Group claimed bonuses together" shows headings
  `To get (n)` / `Claimed (n)`. Filter and group choice are remembered in `localStorage.rally_list_prefs`
  (default `{filter:'all', group:true}`). Search box filters by code or name. Empty states:
  `No bonuses match.` / `Nothing left to get - every bonus is claimed.` / `No bonuses claimed yet.`
- Each bonus row: monospace code, name, `<points> pts` (+ ` - combo`), and a badge (first that applies):
  unsent draft `Photo picked - not sent yet` (`.badge.draft`); approved `Approved`; counted `Counted - all parts approved`;
  pending `Waiting for review`; denied `Denied - you can try again` or `Denied - no attempts left`;
  received `Received`.
- **Claim view** (tap a bonus): back link "<- All bonuses", code + name,
  `<pts> pts - X of N attempts used`,
  description, the location (`#c-loc`: `Open in Maps` link, new tab, and the numbers; hidden when the
  bonus has none), a **Show reference photo** button when the bonus has `ref_photo` (only an approved
  photo; loads it on tap into
  `#c-ref-img`; toggles to "Hide reference photo"; failure shows `The photo could not load. Try again when you have signal.`
  and resets), then **Your submissions** (`#c-history`, hidden when empty):
  - history entries, newest first: status badge (`Approved` / `Waiting for review` / `Denied` /
    `Received`), `sent <time>` plus ` by rally staff` when `by_staff`, `Reason: <reason>` for denied
    ones, and either `No photo` / `No photo (combo)` or a **Show photo** button. Tapping it fetches
    `GET /api/rider/photo?path=` with the token header (button shows "Loading photo..."), shows it as
    `.photo-preview` from a blob link kept for the visit; 404 shows `Photo not found.`; other errors go
    to `#c-history-msg` and the button comes back. No photo traffic until the rider taps.
  - Then the form: photo input `accept="image/*"` with label "(required)" or "(not needed for a combo)",
    preview image, optional note (max 500), big "Submit bonus" button.
  - Blocked (form hidden, warn shown): claims closed; already approved; combo already counted; out of
    attempts (`'You have used all attempts for this bonus. See rally staff.'`).
  - A draft stays with its bonus while the page is open: leaving the bonus view and coming back shows
    the picked photo and the Submit button again.
- **Hidden results** (admin flags): `score` null hides the score card. Status `'received'` counts as
  Claimed (not To get), and the bonus page shows
  `You sent this bonus already. Send it again only if rally staff ask you to.` with the form still
  available (the rider cannot tell a denied one).
- **Submit** (draft flow, 6.3): require a photo unless combo (`'Add a photo first.'`); disable the
  button; "Preparing photo..." -> shrink -> "Sending photo..." -> upload -> "Saving..." -> submit, with
  `taken_at` from `file.lastModified`. On success: clear the draft, reload the session, back to the
  list with `Received: <CODE>. It will show as approved once a scorer reviews it.` (or
  `Received: <CODE>.` when results are hidden). A duplicate reply clears the draft and shows its
  message from 6.3. A rule refusal shows its message and keeps the draft (the rider may need to pick
  another photo). A network failure keeps the draft (6.3). One message area (`#msg`) shows the latest.
- On `visibilitychange` to visible: reload the session when the list view is showing.

### 6.6 `staff/scorer.html`
- `currentStaff()`. Not a scorer -> nav + `<email> is not on the scorer list. Ask the organizer to add it.`
- Heading "Review claims"; tabs `Pending (count)`, `Decided`, `Add claim`, `Rider summary`; filter box
  (digits = rider number exact, else bonus code prefix), debounced 300 ms; Refresh button.
- Pending / Decided from `GET /api/staff/claims`. Photos are plain `<img src>` to `photo_url` (the Access
  cookie goes with them). Empty: `Nothing waiting. Nice.` / `No decisions yet.`
- Claim card: 140px thumbnail, or `Combo - no photo needed` / `No photo`; code, name, points, rider number
  and name, `Submitted <time> by <who>` plus `- photo file time <time>`, note, and for decided claims a
  status badge, decider, time and reason.
- **Claim dialog** (`<dialog id="claim-dlg">`): clicking a claim photo or its bonus title (cards and
  table) opens it: code, name, points, rider, submitted time and by, note, `Bonus location: <map link>`
  when the bonus has one, then **Submitted photo** and
  **Reference photo** side by side (stacked under 640px; each opens full size in a new tab), or
  `No reference photo for this bonus. An admin can add one.`, decided line, and the same actions as the
  card. Deny without reason warns inside the dialog. A decision closes the dialog and refreshes.
  Auto-refresh is skipped while the dialog is open.
- Pending actions: Approve (green), reason input (placeholder says the rider sees it), Deny (red). Deny
  without a reason focuses the input and warns `'Enter a reason to deny.'`. Decided: "Revert to pending".
  All via `POST /api/staff/claims/<id>/decide`; a refusal (for example decided by someone else a moment
  ago) shows its message on that card and refreshes.
- Auto-refresh every 20 s when the page is visible and on the Pending tab, skipped while any reason
  input has text or focus (a redraw would wipe a half-typed reason).
- **Cards / Table** switch (`#view-switch`, remembered as `review_view`). Table view (Pending and
  Decided) uses `sortableTable`, widens the page (`main.wide`), and keeps the same `data-act`,
  `data-reason`, `data-open` attributes so the same click handler decides and opens the dialog. The
  reason is read from the same card, row or dialog as the button.
  - Pending columns: Photo (44px thumb, or combo/none), Submitted, Rider, Name, Bonus, Points, By,
    Photo time, Note, Decide (Approve / reason input / Deny). Default sort Submitted ascending.
  - Decided columns: Photo, Decided, Status badge, Rider, Name, Bonus, Points, Decided by, Reason,
    Submitted, Revert. Default sort Decided descending. With 100 rows shows
    `Showing the latest 100 decisions. Use the filter to find older ones.`
  - Sorts remembered as `review_sort_pending` / `review_sort_decided`.
- Add claim tab: rider number, bonus select (all bonuses incl. penalties: `CODE - name (points)`, from
  `GET /api/staff/bonuses`), status select (Approve now / Add as pending), note, optional photo (shrunk,
  `PUT /api/staff/photo/<uuid>.jpg`), then `POST /api/staff/claims`. Help text: "For riders who could not
  submit themselves, penalties, or checkpoint entries."
- **Rider summary** tab, to print and hand to a rider: rider select (`<number> - <name>`, from
  `GET /api/staff/riders`, remembered as `summary_rider`) and a Print button (`window.print()`, disabled
  until a rider is picked; with none: `Pick a rider to see their claims and score.`). Data from
  `GET /api/staff/summary/<n>`. The sheet: `<event name> - rider summary`, rider, printed time, total
  score, then a table of every claim in the order sent, penalties included: Check (a check box), #, Sent,
  Bonus (code + name), Points, Result (`Approved` / `Denied` + reason / `Pending`). Combos that count only
  because all parts are approved follow as `Counted (all parts approved)`. With pending claims:
  `N claim(s) is/are still pending, so this score may change.` Footer:
  `Approved points <base> [with a <p>% penalty] = <score>` and signature lines.
  Print styles (`@media print`) hide the nav, tabs, picker and heading and print black on white.
- Any `signedOut` error shows `Your sign-in has expired. Reload the page to sign in again.` and stops
  auto-refresh (same on every staff page).

### 6.7 `staff/activity.html`
- Same not-a-scorer handling as scorer.html. `main.wide`. Heading "Activity", line
  `Updated <time> - refreshes every 30 seconds`, Refresh button; auto-refresh every 30 s when visible.
  Data from `GET /api/staff/activity`.
- Tiles: `<seen> / <riders>` riders opened their link; `<sent> / <riders>` riders have sent a claim;
  total pending (waiting for review); last rider claim (`ago()`).
- Tabs (remembered as `activity_tab`): **Claim activity**, **Riders**, **Staff**.
  - Claim activity: the feed; filter box (digits = rider number, else bonus code prefix or actor
    contains). Columns Time, Who (`rider 42` shown as `Rider 42`), Action badge, Rider, Name, Bonus,
    Points, Reason. Default sort Time descending.
  - Riders: columns #, Name, Last seen, Claims, Pending, Approved, Denied, Last claim, Score. Rows with
    no `last_seen_at` get class `attention`. Help text: highlighted riders have never opened their link.
    Default sort # ascending.
  - Staff: columns Email, Role (admin / scorer), Last seen.
- Times show `ago()` with the full time in the cell `title`. Sorts remembered as
  `activity_sort_feed|riders|staff`.
- Activity is recorded by the app only: claim events (triggers), rider visits (session route), staff
  requests (`staff_seen`).

### 6.8 `staff/admin.html`
Bonuses, Combos, their edit dialogs and the bonus/combo CSV import are on `bonuses.html` (12.4), and
admin.html has a Scouters card (12.5). The CSV checks and edit dialog code are shared in `staff/setup.js`.
- Loads `../vendor/papaparse.min.js`. `main.wide`. Scorer but not admin -> nav +
  `The admin page is for rally admins only. You can review claims on the Review page.` Not a scorer ->
  `<email> is not on the scorer list.` The Worker refuses the same calls (5.3).
- **Event** card: event name, attempts allowed (1-10), photos per bonus (`#s-photos`, 1-20, the pool
  size, 12.1), claims open checkbox, **Public leader board** checkbox (`#s-board`, `public_leaderboard`;
  off: only scorers and admins see it, on the staff pages), and "Rider page shows": **Score**
  (`rider_sees_score`, the rider's own score; it does not change the public board) and **Approved /
  denied and deny reasons** (`rider_sees_status`; off: every submission shows as "Received");
  Save -> `PUT /api/staff/settings`.
- **Import from CSV** card, one section per kind with file input, Import button (disabled until valid)
  and preview. Header matching is case-insensitive; first alias is the Google Sheets header:

  | Kind | Field: accepted headers | Required |
  |---|---|---|
  | riders | rider_number: `rider number`, `rider #`, `number`; name: `name`, `rider name`; email: `email` | rider_number, name |
  | bonuses | code: `bonus id`, `code`, `bonus code`; points: `points`; name: `name`, `bonus name`; description: `description`, `details`; lat: `latitude`, `lat`; lon: `longitude`, `lon`, `lng`, `long` | code, points |
  | combos | combo_code: `combo id`, `combo`, `combo code`; member_code: `member bonus id`, `member`, `member code` | combo_code, member_code |

  Missing column: `Missing column: <names>. Found: <headers>`. Skip blank rows. Validation messages
  use spreadsheet row numbers (`Row <i+2>: ...`): rider number not a whole number, blank name,
  duplicate rider; bonus code format, points not a whole number, duplicate code, latitude / longitude
  not readable or out of range (`Row <n>: latitude "<x>" is not from -90 to 90, like 31.99015 or
  N31 59.409`; longitude: `... is not from -180 to 180, like -81.0854 or W081 05.123`; read with
  `web/staff/coords.js`, the same rules as the Worker, 5.7) or only one of them (`Row <n>: enter both latitude and longitude, or neither`);
  blank name, description or location cells are allowed and keep the saved values (5.7); combo/member not an
  imported bonus (checked against `GET /api/staff/bonuses`), combo includes itself, duplicate pair.
  Show up to 20 errors (`...and N more`) or `<n> rows look good. Click Import.`, plus an 8-row preview
  table. Normalize: emails lower case, codes upper case. The import routes check everything again (5.7).
- Result: `Imported <n> <kind>.`, then lists reload. Help text: import bonuses before combos.
- Lists use `sortableTable` (sorts remembered as `admin_sort_riders|bonuses|combos|scouters`). Each list
  card has its own message box; an action's result is shown after the lists reload.
- Long lists fold away: each table sits in `<details class="fold" data-fold="<key>">` whose summary is
  the count (`2 riders`, `1 scouter`; on the Bonuses page `5 bonuses`, or `2 of 5 bonuses` while
  "Needs a photo only" is ticked, and `1 combo`). Closed adds ` - tap to show`. Open the first time;
  open or closed is remembered per list (`admin_fold_riders|scouters`, `bonuses_fold_bonuses|combos`,
  helper `foldList()` in `lib.js`). The card's buttons stay visible when folded.
- **Riders** card (`GET /api/staff/admin/riders`): "Add rider", "Download links as CSV" (PapaParse
  unparse -> `rider-links.csv` with `Rider Number, Name, Email, Link`). Columns #, Name, Email, Link
  (`open`, `rider.html?t=<token>` resolved against the site root), Edit / New link (confirm) / Delete
  (confirm `Delete rider <n> <name> and all of their claims?`).
- **Edit dialog** (`<dialog id="edit">`, one form): Save / Cancel; errors shown inside; on success it
  closes and the lists reload. Rider: number, name, email.
- **Scorers and admins** card (above Scouters; `GET /api/staff/admin/scorers`): "Add scorer" (edit dialog:
  email, and an `Admin` check box `#f-admin`). Columns Email (`(you)` after your own), Role (Admin /
  Scorer), Last seen, and `Make admin` / `Make scorer only` and `Remove`, each after a confirm
  (`Make <email> an admin? ...`, `Remove <email> from the scorer list?`; for yourself
  `Make yourself a scorer only? ...` / `Remove yourself from the scorer list? ...`). Results:
  `<email> is now an admin.` / `<email> is now a scorer only.` / `Removed <email>.`, or the server's
  refusal. After demoting or removing yourself the page reloads (and shows the not-admin message).
  Folds like the other lists (`admin_fold_scorers`); sort remembered as `admin_sort_scorers`.
- **Delete** card: select All claims / All riders / All bonuses / All combos with help text for each,
  input placeholder `Type DELETE ALL <KIND>`, red `Delete all <kind>` button ->
  `POST /api/staff/admin/delete-all`. Shows `Deleted <n> <kind>` (singular for 1).

### 6.9 `leaderboard.html`
Public. Title "Leader board". Calls `currentStaff()`; a signed-in scorer gets `navBar` (`#nav`) and
`GET /api/staff/leaderboard`; everyone else sees no staff links and `GET /api/public/leaderboard`.
Table: Finish, Rider, Name, Bonuses (right), Score (right, bold), large text.
Line `Updated <time> - refreshes every 30 seconds`; refresh every 30 s when visible. A `hidden` refusal
shows as an info message with the table (`#board`) hidden; other errors show as errors. Offline: keeps
the last table and adds `No signal - last updated <ago>.`

### 6.10 `styles.css`
CSS variables with light and `prefers-color-scheme: dark` palettes (bg, card, text, muted, line,
accent, ok/warn/err + backgrounds, info-bg, veil). Every page except the rider page has the rally
picture as a background: `web/img/bg.jpg` (400 px wide, at most 40 KB) on a fixed `body::before`
layer under a `--veil` colour, so text stays easy to read; none when printing. `rider.html` has
`<body class="no-picture">` (no layer and no background, so the picture is never downloaded): riders are often on poor
signal and the bonus list covers it. The
landing page also shows the full `web/img/splash.jpg` (6.4). `web/_headers` lets browsers keep
`/img/*` for a year (`immutable`): a changed picture gets a new file name. `[hidden] { display:none !important }`. System font 16px.
`main` max-width 860px. Classes: `.card`, `.stack`, `.row`, `.grow`, `.muted`, `.msg` (+ `.ok/.error/.warn`),
`.badge` (+ `.approved/.pending/.denied/.received/.draft`), `.list`, `.bonus-btn`,
`.bonus-code` (monospace bold), `.photo-preview`, `.claim` (140px grid, single column under 520px),
`.nav`, `.tabs` (active = filled accent), `.table-wrap`, `.num`, `.big-board`, `.big`, button variants
`.secondary/.danger/.ok/.link`, `.score-card`, `.score-total` (2rem), `.check`, `.group-head` (uppercase
muted heading), `table.data` (dense 0.9rem, sticky header, `td.wrap` for long text, `img.thumb` 44px,
`.row-actions`), `.th-sort` with `aria-sort` arrows, `tr.attention` (warn background), `.wide`
(max-width 1280px), `.tiles` / `.tile`, `.view-switch`, `h3`, `.history-item`,
`dialog.editor`, `dialog.compare` + `.compare-photos`, `button.open-claim`, `.bonus-btn.done` (scout
page, dimmed), `.review-group` / `.review-item` (bonuses page review queue).

---

## 7. Hosting, config and deploy

### 7.1 `wrangler.jsonc`
```jsonc
{
  "name": "snafu-rally",
  "main": "worker/index.ts",
  "compatibility_date": "<the date the build is made>",
  "observability": { "enabled": true },
  "workers_dev": false,                 // only the custom domain serves the app: the workers.dev
  "preview_urls": false,                // and preview addresses are not behind Access
  "assets": {
    "directory": "web",
    "binding": "ASSETS",
    "html_handling": "none",            // serve rider.html as is; never redirect away the ?t= token
    "run_worker_first": ["/", "/api/*", "/photos/*", "/staff/*"]
  },
  "d1_databases": [{ "binding": "DB", "database_name": "snafu-rally",
                     "database_id": "REPLACE-WITH-DATABASE-ID", "migrations_dir": "migrations" }],
  "r2_buckets": [{ "binding": "PHOTOS", "bucket_name": "snafu-rally-photos" }],
  "routes": [{ "pattern": "app.snafurally.com", "custom_domain": true }],
  "vars": { "ACCESS_TEAM_DOMAIN": "REPLACE-WITH-TEAM.cloudflareaccess.com",
            "ACCESS_AUD": "REPLACE-WITH-ACCESS-AUD" },
  "env": {
    "dev": {                            // local only: npm run dev and the tests
      "routes": [],                     // never take over the production host
      "d1_databases": [{ "binding": "DB", "database_name": "snafu-rally",
                         "database_id": "local-dev", "migrations_dir": "migrations" }],
      "r2_buckets": [{ "binding": "PHOTOS", "bucket_name": "snafu-rally-photos-dev" }],
      "vars": { "ACCESS_TEAM_DOMAIN": "dev.invalid", "ACCESS_AUD": "dev", "ALLOW_DEV_LOGIN": "true" }
    }
  }
}
```
None of these values are secrets (the database id, team domain and AUD tag only name things), but
the repo is public, so the committed file keeps the three `REPLACE-WITH` placeholders.
`scripts/deploy-config.mjs` fills them in at deploy time (7.4). There are no secrets in this app at
all: the Worker reaches D1 and
R2 through bindings, and Access tokens are checked against Cloudflare's public keys.

### 7.2 One-time setup (README walks through it)
1. Cloudflare account. A domain on Cloudflare (Cloudflare Registrar, or move the domain's DNS there);
   the rally uses a host name on it: `app.snafurally.com`. Path rules in Access need it.
2. `npx wrangler login`; `npx wrangler d1 create snafu-rally`;
   `npx wrangler r2 bucket create snafu-rally-photos` (answer No when Wrangler offers to add them to
   `wrangler.jsonc`: it adds a second entry with another binding name).
3. Zero Trust: pick a team name (gives `<team>.cloudflareaccess.com`). Integrations -> Identity
   providers: add **One-time PIN** (Cloudflare emails a code; no mail server of ours) and, if
   wanted, **Google**.
4. Access controls -> Policies: a reusable policy `SNAFU staff`, Allow, Include **Everyone** (anyone
   who signs in with an email). Access controls -> Applications -> Self-hosted and private
   application `SNAFU staff`, public hostname destinations `<host>/staff` and `<host>/api/staff`,
   session duration 1 week, that policy attached. The Worker decides roles from `scorers` and
   `scouters`, so adding a scouter on the admin page is all it takes. The free plan allows 50 users;
   a stranger who signs in uses a seat but gets nothing. To lock it down further, Include a list of
   emails instead (then each new staff email must be added there too).
5. Put the database id, the application's AUD tag (Edit -> Additional settings) and the team domain
   in `deploy.env` (7.4), not in `wrangler.jsonc`; set the route
   pattern to the host name.
6. `npm run deploy`. Then add the first admin:
   `npx wrangler d1 execute snafu-rally --remote -c wrangler.deploy.jsonc --command "insert into scorers (email, is_admin) values ('you@example.com', 1)"`.
   More scorers are added on the admin page (Scorers card), or the same way (`0` for review only).
7. Optional automatic deploys: Workers & Pages -> the Worker -> Settings -> Builds -> connect the GitHub
   repo, production branch `main`, deploy command `npm run deploy`. **Turn off builds for other
   branches**: a preview version would use the same production database and bucket.

### 7.3 Plans and cost
| When | Plan | Cost |
|---|---|---|
| Between rallies | Workers Free | $0. Nothing pauses. D1 restore window 7 days. |
| Rally month | Workers Paid | $5. No daily request or D1 row limits (a free account that hits them fails until midnight UTC), 30-day D1 restore. |
| Domain | Cloudflare Registrar | about $10 a year |
| Access | Zero Trust Free | $0 for up to 50 users |

R2 free storage (10 GB) holds many rallies of 1600 px photos; reading photos costs nothing.

### 7.4 `scripts/deploy-config.mjs` and `scripts/check-config.mjs` (no dependencies)
`npm run check` (and so `npm run deploy` and `npm run export`) first runs `deploy-config.mjs`. It stops
with a plain message on a Node older than 22.19 (Wrangler needs it; `.nvmrc` names Node 24 and
`package.json` has `engines`), reads `deploy.env` itself (variables already set, such as Workers Builds
variables, win), and replaces, as text so comments stay, the placeholders in
`wrangler.jsonc` with environment variables and writes `wrangler.deploy.jsonc`:
`REPLACE-WITH-DATABASE-ID` <- `RALLY_D1_DATABASE_ID` (a UUID), `REPLACE-WITH-TEAM.cloudflareaccess.com`
<- `RALLY_ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`), `REPLACE-WITH-ACCESS-AUD` <-
`RALLY_ACCESS_AUD` (64 hex characters). A missing or odd-looking value stops it with a message naming
the variable. Locally the values are in `deploy.env`; on Workers Builds they are build variables.
`deploy.env` and `wrangler.deploy.jsonc` are in `.gitignore`. Every remote Wrangler command uses
`-c wrangler.deploy.jsonc`; the deploy, migration and export commands also pass `--env=`, which names
the top level (production) since the file also has `env.dev`.

The last step, `scripts/deploy.mjs`, runs `wrangler deploy -c wrangler.deploy.jsonc --env=` with the git
commit as the version's `--tag` (short id, `-dirty` added when tracked files have uncommitted changes)
and `--message` (`<branch> <short id> <subject>`, plus ` (plus uncommitted changes)` when dirty; at
most 100 characters), so the dashboard's Deployments tab shows which commit is live. On Workers Builds
the branch comes from `WORKERS_CI_BRANCH`. Outside a git checkout it deploys with no label.

`check-config.mjs` then reads `wrangler.deploy.jsonc` (comments stripped). Exit 1 with a plain
message naming the field when:
any top-level value still contains `REPLACE-WITH`; there is no route, or the route pattern contains
`example.com`; the top-level `vars` has `ALLOW_DEV_LOGIN` or `ACCESS_JWKS` at all; `workers_dev` or
`preview_urls` is not `false`; `observability.redact_query_string` is `false` (a mistyped rider link
would log its token); `env.dev` uses the production bucket name. Usage
`node scripts/check-config.mjs [path]` (default `wrangler.jsonc`, which fails on purpose: it keeps the
placeholders), so tests can check other files. Prints
`Config looks ready to deploy.` otherwise.

### 7.5 Local development
`npm run dev` applies migrations to a local D1 and serves the app at `http://localhost:8787` (Worker,
D1 and R2 all local in `.wrangler/`). Staff pages need a dev sign-in: on `localhost` only, `index.html`
shows a `Dev sign-in` email box that calls `POST /api/dev/login`, which sets cookie `rally_dev_email`.
That route and the cookie work only under the same guard as `X-Dev-Email` (5.2) and are listed in the
route table with role `dev`; anywhere else the route answers 404. Load test data with
`npx wrangler d1 execute snafu-rally --local --env dev --file tests/seed.sql`.

### 7.6 Backups and after the rally
- D1 Time Travel restores the database to any minute in the window (7 days free, 30 paid):
  `npx wrangler d1 time-travel restore snafu-rally -c wrangler.deploy.jsonc --timestamp=<ISO time>`.
- `npm run export` runs `npm run check`, then `wrangler d1 export snafu-rally --remote -c wrangler.deploy.jsonc --output backups/snafu-rally-<date>.sql`.
- Photos stay in R2 until deleted. Reference photos can be downloaded as a zip (12.4).

---

## 8. Tests

All tests must pass with `npm test` before the work is called done. While working,
`npm run test:quick` runs the Worker tests, the file checks and the browser tests whose names start
with `smoke: ` (landing page, rider send, a failed send sent again, scorer approve, staff sign-in,
hostile text): about 1.5 minutes instead of 4.

### 8.1 Worker tests (`tests/worker/*.test.ts`, vitest + vitest-plugin)
`vitest.config.ts` uses the `env.dev` Worker config and reads `migrations/` with `readD1Migrations`.
Before every test, `tests/worker/setup.ts` wipes D1 and R2 with `reset()` and applies the migrations,
so each test starts empty. The config also makes an RS256 key pair per run: the public half goes to
the Worker as `ACCESS_JWKS`, the private half to the tests as `TEST_ACCESS_PRIVATE_JWK`, so tests sign
real Access tokens. Tests call the real Worker through `SELF.fetch`
on `http://localhost/...` (dev sign-in header for staff, `X-Rider-Token` for riders), or on
`http://app.snafurally.com/...` to check that the dev sign-in is ignored off localhost. `seed()`
creates riders 1 and 2, bonuses from the samples, a scorer, an admin and a scouter; a stranger email
is any other.
- `core.test.ts`: routing (unknown path or method 404, params split as written in 5.3), write guard,
  JSON type and size, reply headers and no CORS, plain messages for database errors and the 500,
  staff page guard and headers, missing pages and a missing sign-in redirected to `/?error=...` (the
  API and photos keep their JSON 404).
- `schema.test.ts`: migrations apply to an empty database; code format, lower-case emails, attempts
  1-10, note/reason length; foreign keys enforced (bonus with claims cannot be deleted); one approved
  claim per rider and bonus; status rule and evidence lock triggers; audit events with the actor;
  scoring views (combo auto-counts once, worst penalty scales the score, 175 for ABCD + WXYZ with ARSN).
- `auth.test.ts`: Access token check with the test key pair: good token, wrong audience, wrong
  issuer, expired, another key, junk, missing header; dev header and cookie ignored when `ALLOW_DEV_LOGIN`
  is off or the host is not localhost; roles from the tables; `staff_seen` written at most once a minute.
- `rider.test.ts`: session (penalties hidden, order, history newest first with staff flag and reason,
  `last_seen_at` not rewritten within a minute; hidden score and results: score null, every status
  `received`, no reasons, no `counted`, no result words anywhere in the JSON); upload (key by rider id,
  retry does not overwrite, size, type and file sniff); submit rules in order (unknown code, penalty
  code, photo required, photo of another rider or missing from R2, max attempts, already approved,
  closed); double sends: same client id, same photo fingerprint for the same bonus (new client id) -
  each answered `duplicate: true` with the existing status,
  no new claim, no attempt used, including after claims close and for a denied claim; the same photo
  for a different bonus is allowed; a bad fingerprint is `Bad request.`; two sends at once with the same
  client id or the same photo make one claim and both get a success reply; two different submits at
  once cannot pass the attempt limit; own photos only; new link: old token refused, photos still
  viewable with the new one.
- `scorer.test.ts`: decide rules and messages (deny needs a reason, no approved -> denied, revert,
  second approved claim refused, two scorers at once: one wins, the other gets a message); add claim
  (penalties, staff photo key must exist); rider summary (order, combos counted, pending note data);
  activity (feed, riders, staff last seen); staff leader board works while hidden.
- `admin.test.ts`: settings checks; rider add/edit/delete/new link; imports re-check everything and
  are all-or-nothing; bonus add/edit/delete (with claims refused, photo file deleted); bonus photo set
  and remove delete the old file; combo rules and normalizing; delete-all phrases and what each
  deletes or keeps.
- `scout.test.ts`: section 12.6.
- `security.test.ts`:
  - the route table equals the list in 5.3 (method, path, role);
  - every route called as anon, rider 1, rider 2, stranger, scouter, scorer and admin gets exactly
    the allowed answer (data-driven from the table; refused ones change nothing);
  - writes without `X-Rally: 1` or with another `Origin` refused; no CORS headers on any reply;
  - riders: nothing of another rider, no emails, no tokens, no penalties in any rider reply; other
    rider's photo, `..`, other prefixes, staff photos not on their claims all 404;
  - scorers never receive rider tokens (only the admin riders route has them); scorers cannot reach
    admin or scout routes; only the three admin scorer routes change `scorers`;
  - `/photos/ref/` serves only `bonus/` keys in use; nothing lists the bucket;
  - a forced database error answers the plain 500 message with no SQL or stack;
  - JSON over 64 KB and photos over 10 MB refused; an HTML file sent as `image/jpeg` refused;
  - API replies carry `Cache-Control: no-store` and `nosniff`; staff pages carry the CSP.

### 8.2 Browser tests (`tests/web/*.test.mjs`, Playwright Chromium + `node:test`)
`harness.mjs` starts `wrangler dev --env dev --port 8788 --persist-to tmp/test-state` (fresh state
each run), applies migrations, loads `tests/seed.sql`, and opens browser contexts: riders by link,
staff with `extraHTTPHeaders: { 'X-Dev-Email': ... }`. Each test starts with `reset()` (every table
back to the seed, settings to the defaults) and builds its data through the API, so tests do not
depend on each other. Test files run one at a time (they share the port). Dropped replies are made
with `page.route` (`route.fetch()` then `route.abort()`: the server got the request, the page did
not get the answer). Tests fail on page errors. Tests:
1. rider: submit with photo -> `Received`; one upload, one claim with the photo fingerprint.
2. rider poor signal: pick a photo, `context.setOffline(true)`, Submit -> the "photo is kept" message,
   the draft badge, no claim; back online -> `Signal is back - you can submit now.`; Submit -> one
   upload and one claim with the first client id (a dropped upload or a dropped submit reply is
   retried the same way and still gives one claim).
3. rider double send: after a successful send, reload the page and pick the same photo for the same
   bonus -> `Already received: <CODE>. No need to send it again.`, still one claim and one attempt used.
4. rider: combo without a photo; approved bonus blocked; bad link explains itself; no token in any
   request URL.
5. rider: score at the top; claimed bonuses grouped, filtered and remembered.
6. rider: past submissions with the reason, and the photo on tap (no photo traffic before the tap;
   missing photo says so; failure lets the rider retry).
7. rider: reference photo on tap; a failed load says so and can be tried again.
8. rider: admin hides the score and results; the page then says only "Received".
9. scorer: pending claim with photo; deny needs a reason; approve calls the route. Nav has no Admin
   link for a plain scorer.
10. scorer: table view sortable, decides from the row, remembered.
11. scorer: claim dialog shows the submitted and reference photos and decides from there.
12. scorer: printable rider summary (order sent, score, check boxes, auto-counted combo row, print
    media hides the controls, rider choice remembered).
13. activity: tiles, claim feed, riders never seen, staff last seen.
14. staff pages: not-on-list messages; admin page refuses scorers; expired sign-in (a staff call
    answered by a redirect) shows the reload message and stops auto-refresh.
15. admin: CSV import validates, then upserts riders with the sheet column names; a bad file sent
    anyway is refused whole by the server.
16. admin: edit riders and scouters, new link, delete all.
17. admin: rider page flags load and save.
18. leader board: public table; a scorer gets the nav; hidden -> info message and no table; offline
    keeps the last table. Landing page: a mistyped rider link and a missing staff page land on `/`
    with the right message and no token in the address; the code is dropped from the address; an
    unknown code shows the fixed generic text; the API keeps its JSON 404.
19. files (no browser, in `tests/files.test.mjs`): no secrets committed (no private keys, no API tokens, no `sb_secret_`); pages
    load only same-origin scripts; no inline `on...=` handlers; rider page has the no-referrer meta;
    `_headers` has the CSP; `wrangler.jsonc` top level has no `ALLOW_DEV_LOGIN`; `check-config.mjs`
    refuses placeholders and dev sign-in, accepts a filled-in config; the committed `wrangler.jsonc`
    keeps its placeholders, `deploy.env` and `wrangler.deploy.jsonc` are in `.gitignore`, and
    `deploy-config.mjs` fills the placeholders and refuses missing or odd-looking values.
20. hostile text (`"'><img src=x onerror=...><script>...`) as event name, names, notes, reasons,
    emails, actions and error messages renders as text on rider, review (cards, table, dialog, add
    form, rider summary), activity, admin, bonuses, scout and leader board pages; nothing runs.
Section 12.6 adds the scouter and bonuses page tests.

---

## 9. Sample data

`samples/rider-master.csv`
```
Rider Number,Name,Email
42,Jane Smith,jane@example.com
7,Bob Jones,bob@example.com
15,Ana Diaz,ana@example.com
```
`samples/bonus-master.csv`
```
Bonus ID,POINTS,Name,Description
ABCD,100,Old mill,Photo of the water wheel with your rally flag
WXYZ,50,Covered bridge,Photo of the bridge sign
ABC1,10,Gas stop,Receipt or pump photo
ARSN,25,Mill and bridge combo,Awarded when ABCD and WXYZ are both approved
LAT1,-25,Late under 15 min,Penalty - 25 percent off
LAT2,-50,Late under 30 min,Penalty - 50 percent off
LAT3,-100,Late over 30 min,Penalty - score zeroed
```
`samples/combo-master.csv`
```
Combo ID,Member Bonus ID
ARSN,ABCD
ARSN,WXYZ
```

---

## 10. Out of scope (do not build)

- Location check against bonus coordinates. (Planned approach when resumed: capture device GPS at
  photo time in the app, since EXIF GPS is unreliable from mobile browsers; compute distance on the
  server; flag for the scorer instead of auto-denying.)
- **For future consideration: an offline outbox.** Left out to keep the rider page dead simple. The
  idea, if it is ever wanted: a service worker keeps the page shell (so the page opens with no
  signal), unsent bonuses (shrunk photo, client id, fingerprint) wait in IndexedDB on the phone and
  send by themselves on `online`, on returning to the page, on a retry timer, and through Background
  Sync where the browser has it. The server side needs no change: the duplicate detection in 5.4
  already makes any number of resends safe. Watch-outs found when it was designed: an iPhone Home
  Screen app has storage separate from Safari's; entries still on a phone are refused once claims
  close; the scout page would want the same.
- Printable QR codes for rider packets.
- Bonus availability windows / time checks.
- Combos of combos (one level only).
- Live push updates; polling is enough.
- A zip of all claim photos.
- More than one event per deployment.

---

## 11. Done when

1. `npm install && npm run test:setup && npm test` passes every Worker and browser test.
2. On a fresh Cloudflare account, following README, `npm run deploy` works, and running it again is
   harmless (migrations already applied are skipped).
3. With the `samples/` CSVs, a rider can submit from a phone, a scorer can approve, and the leader
   board shows the score (ABCD + WXYZ approved = 175 with combo ARSN).
4. On a real iPhone and a real Android phone: open the rider page, turn on airplane mode, take a photo
   for a bonus and tap Submit (the page says the photo is kept); turn airplane mode off and tap Submit
   again: one claim. Then reload, pick the same photo for that bonus and submit: `Already received`,
   still one claim.

---

## 12. Scouters and the Bonuses page

Before the rally, volunteers called **scouters** visit each bonus location and take the reference
photo that riders and scorers compare against. Each bonus has a **photo pool**: scouters (and admins,
with the bulk upload on the Bonuses page) send photos into it, up to `settings.max_ref_photos`
(default 5). An admin approves the best one; it becomes the bonus reference photo
(`bonuses.ref_photo_path`), the only one riders see. The other photos stay in the pool, so the admin
can switch to one of them later. Bonus setup lives on the admins-only `staff/bonuses.html`, which
holds the review queue.

Decisions:
- Scouters sign in through Cloudflare Access like scorers. Admins add them on the admin page (no SQL).
- Only admins approve or reject candidates (only admins change bonuses).
- A bonus **takes photos** when `points >= 0` and it is not a combo. It **needs a reference photo**
  when it also has `ref_photo_path is null`, and is **done** once it has one. No separate "done" flag
  exists. If an admin removes a reference photo, the bonus is needed again.
- The **pool** of a bonus is its candidates with status `pending` (waiting) or `approved` (the
  reference photo). A full pool (`max_ref_photos` reached) takes no more photos; rejecting one makes
  room. A done bonus keeps taking photos until its pool is full (the admin may pick a better one).
- A scouter sees every photo in each bonus's pool, with the sender's name (never the email; an admin
  who is not a scouter shows as `Rally admin`), plus their own rejected photos with the reason.
- Photos stay private in R2 at `scout/<CODE>/<client_id>.<ext>` (admins, scouters while in the pool,
  the sender always). Approving **copies** the file to `bonus/<CODE>/<uuid>.<ext>` and points
  `bonuses.ref_photo_path` at the copy; the Worker does the copy and the row changes in one request.
  The private original stays, so the photo can be approved again later.
- Riders see only the approved reference photo, and nothing until one is approved.
- Scouter pages learn about other scouters' photos and approvals by polling every 30 s and on
  returning to the page. The server refuses a photo for a full pool, so a stale page cannot sneak one in.
- Someone can be a scorer and a scouter at the same time; the two lists are independent.

### 12.1 Database and routes

**scouters**
- `email text primary key check (email = lower(email) and length(email) > 3)`
- `name text not null check (length(trim(name)) > 0)`
- `created_at` time

**ref_candidates** (one row per scouter photo)
- `id text primary key` (UUID)
- `client_id text unique` (made by the phone; retry-safe like claims)
- `bonus_code text not null references bonuses(code) on update cascade on delete cascade`
- `photo_path text not null` (R2 key `scout/<CODE>/...`)
- `ref_path text` (the public copy `bonus/<CODE>/...`, set when approved)
- `note text check (note is null or length(note) <= 500)`
- `taken_at text`, `submitted_by text not null` (scouter email), `submitted_at` time
- `status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'closed'))`.
  `closed` is no longer set (0002 put every closed row back to `pending`); it used to mean another
  photo became the reference photo, or this approved photo was later replaced or removed.
- `decided_by text`, `decided_at text`, `reason text check (reason is null or length(reason) <= 500)`
- Index `ref_candidates_bonus_idx (bonus_code, status)`. The unique partial index
  `ref_candidates_one_pending` was dropped by 0002 (several waiting photos per scouter are fine).

**Trigger** `bonuses_ref_photo_changed` (0002; AFTER UPDATE OF `ref_photo_path` on bonuses, when
`old.ref_photo_path is not new.ref_photo_path`): approved candidates for that bonus whose
`ref_path is not new.ref_photo_path` go back to `pending` (`decided_by`, `decided_at`, `reason` set to
null). `ref_path` stays, so the scouter board still counts the photo as approved once. Waiting photos
are never changed. This one rule covers approving another pool photo, an admin uploading a photo on
the bonus edit form, and removing the photo: the photo it replaces goes back into the pool.

**`GET /api/staff/scout/session`**:
```
{ event_name,
  me: { email, name },
  max_photos,                 // settings.max_ref_photos
  bonuses: [ { code, name, points, description, lat, lon,
               done,          // ref_photo_path is not null
               ref_photo,     // /photos/ref/<key> when done, else null
               waiting,       // pending candidates for this bonus from anyone
               in_pool,       // pending + approved
               full,          // in_pool >= max_photos
               photos: [ { status, submitted_at, photo_url, sender, mine, reason } ] } ] }
```
Bonuses: only `points >= 0` and not combos, ordered `sort_order` (nulls last), then `code`. `photos`:
every pool photo (anyone's) plus this scouter's own rejected or closed ones; approved first, then
newest first. `sender` is the scouter's name, or `Rally admin` for someone not on the scouter list;
`mine` is true for this scouter's own; `reason` only on their own. Emails are never included.

Upload and submit are for scouters and admins (`scouter_or_admin`): the Bonuses page bulk upload uses
them (12.4), with `submitted_by` the admin's email.

**`PUT /api/staff/scout/photo/<CODE>/<client_id>.<ext>`**: code format, UUID, upload checks (5.8);
key `scout/<CODE>/<client_id>.<ext>`; an existing key is a retry (no overwrite). Reply `{ path }`.

**`POST /api/staff/scout/submit`** body `{ client_id, bonus_code, photo_path, note, taken_at }`. In order:
1. If `client_id` exists: another scouter's -> `'Duplicate submission id.'`; own -> reply
   `{ candidate_id, status, duplicate: true }`.
2. Code (upper/trim) unknown -> `'Unknown bonus code <CODE>.'`; penalty or combo ->
   `'Bonus <CODE> does not need a reference photo.'`
3. The pool is full (pending + approved >= `max_ref_photos`) ->
   `'Bonus <CODE> already has <n> photos, the most allowed. Thanks - pick another one.'`
   (`1 photo` when the limit is 1). A reference photo by itself does not refuse.
4. Path not exactly `scout/<CODE>/<name>.<ext>` for this code, or not in R2 ->
   `'Photo is not in the folder for bonus <CODE>.'`
5. Insert (`note` trimmed, empty -> null; `submitted_by` = email); reply
   `{ candidate_id, status: 'pending', duplicate: false }`. Rule 3 is repeated in the insert's
   `where` (5.3), so two sends at once cannot both take the last place.

**`GET /api/staff/admin/candidates?view=pending|decided`**: pending, oldest first, each with code, bonus
name, description, `photo_url`, `current_ref_url` (or null), scouter name (`Rally admin` when the
sender is not on the scouter list) and email, `submitted_at`, `taken_at`, note. The approved photo is
not in this list: it is the `current_ref_url`. Decided: latest 100 by `decided_at`: decided time, status, bonus, scouter, decided by, reason.

**`POST /api/staff/admin/candidates/<id>/decide`** body `{ approve, reason }`:
- Not found -> `'Photo not found.'`; not pending -> `'This photo was already decided.'`; reject with a
  blank reason -> `'Enter a reason to reject.'` (the scouter sees it). Reject: status `rejected`.
- Approve: copy the scout file to `bonus/<CODE>/<uuid>.<ext>`; then one batch: the candidate becomes
  `approved` with `ref_path` (guarded `where status = 'pending'`) and the bonus gets
  `ref_photo_path = ref_path`, `updated_by = email` (the trigger puts the photo it replaces back into
  the pool; the other waiting photos stay as they are). If the batch fails or
  the candidate was decided meanwhile, delete the copy and reply the message. After success delete the
  replaced reference file, if any. Reply `{ status, replaced }` (`replaced` true when a photo was replaced).

**`GET /api/staff/admin/scouters`**: every scouter with `last_seen_at` (from `staff_seen`), `sent`
and `approved` (photos with `ref_path` set, so one approved and later replaced still counts), ordered
by name. Add / rename / remove: email must look like an email (`'Enter an email address.'`), lower
case; name not blank (`'Enter a name.'`); duplicate -> `'<email> is already used.'` Removing a scouter
keeps their candidates.

**`GET /api/staff/scout/leaderboard`** (scouters or admins): every scouter, `approved` counted as
above, `sent`, `finish = rank() over (order by approved desc)`, ordered by finish then name. Names
only, no emails. This is the scouter board; it has nothing to do with the rider leader board.

The decided fields on the row are the audit for candidates (no events table). There is no revert
button: to switch, approve another photo from the pool; to undo an approval, remove the photo on the
bonus edit form (the bonus is needed again and the photo waits in the pool).

`delete-all` of bonuses and deleting one bonus remove its candidates (cascade); files stay in R2.

### 12.2 Shared page changes
- `currentStaff()` returns `isScouter` and `scouterName`.
- `navBar`: `Scout` for scouters; for admins `Admin` and `Bonuses`. Someone who is a scouter but not a
  scorer gets no rider `Leader board` link (their board is on the scout page).
- `index.html` links to the scout and bonuses pages.

### 12.3 `staff/scout.html` (scouters; phones)
- Not a scouter -> nav + `<email> is not on the scouter list. Ask a rally admin to add it.`
- Header: event name and `Scouting - <name>`. Progress line `<done> of <total> bonuses have a
  reference photo.`
- **List view**: tabs `Needed (n)` (default), `Done (n)` and `Leader board`, search by code or name, tab
  remembered as `scout_tab`. Each bonus row: code, name, points and a badge:
  - Needed: `Full - waiting for the admin` (pool full); `Your photo is waiting for review` (latest
    own is pending); `Rejected - send another` (latest own is rejected); `<n> photo(s) waiting` (from
    anyone, so the scouter can choose another bonus); otherwise no badge.
  - Done: `Done` (or `Done - full`) badge, row dimmed (`.bonus-btn.done`). Opening one shows the
    approved photo and `This bonus has a reference photo. You can still send a better one.` with the
    form, unless the pool is full.
  - Empty: `Every bonus has a reference photo. Thank you!` / `No bonuses are done yet.` /
    `No bonuses match.`
- **Leader board** tab (search box and bonus list hidden): `GET /api/staff/scout/leaderboard` loaded when
  the tab opens and on each reload while it is open (not before); table Place, Scouter, Approved (bold),
  Sent, the signed-in scouter's row highlighted (`tr.attention`, matched by name); help text says one
  point per approved photo and that this is not the rider leader board; empty `No scouters yet.`
- **Bonus view** (tap): back link, code, name, points, description, the location (`Open in Maps` link
  and the numbers, 6.2 `locationHtml`, only when the bonus has one), the approved photo when done,
  **Photos for this bonus** with `<in_pool> of <max> photos for this bonus so far.` and each photo
  (status badge `Approved - the reference photo` / `Waiting for review` / `Rejected`, `from <name>` or
  `from you`, sent time, `Reason: <reason>` on own rejected ones, the photo from `photo_url`), then the
  form: photo input `accept="image/*"` (required), optional note (max 500), big `Send photo` button.
  A scouter may send several photos for one bonus. The form is hidden only when the pool is full:
  `This bonus has <max> photo(s), the most allowed. Thanks - pick another one.`
- **Submit flow** (retry-safe draft, kept in memory): a draft with `clientId = newId()`; shrink with
  `shrinkImage`; `PUT /api/staff/scout/photo/<CODE>/<clientId>.<ext>` (remember the path);
  `POST /api/staff/scout/submit` with `taken_at` from `file.lastModified`. On error keep the draft and
  show `errorText` (tapping Send again reuses the upload and the client id). On success: reload, back to
  the list, `Sent: <CODE>. An admin will review it.` If the reply says the pool is full (`the most
  allowed`), show that message, reload, back to the list, and drop the draft.
- **Staying current**: reload the session every 30 s while visible and no photo is chosen but
  unsent (so a half-filled form is never disturbed), on `visibilitychange` to visible, and after each
  submit. A reload keeps the open bonus view (and any draft). A bonus that gets approved moves to Done
  within 30 s; one whose pool fills up loses its form.

### 12.4 `staff/bonuses.html` (admins only)
- Same not-admin handling as admin.html (with `Bonuses` in the messages). Loads PapaParse. `main.wide`.
- Tabs (remembered as `bonuses_tab`, `role="tab"`): **Photos to review (n)**, **Bonuses**, **Combos**,
  **Import**. Under the heading on every tab: `<done> of <total> bonuses have a reference photo.`
- **Photos to review**: the waiting photos of every pool, grouped by bonus. Bonuses with no reference
  photo come first (badge `Needed`), then those that have one (badge `Has a reference photo`), each by
  code; photos oldest first in a group. Help text: the pool size (from `GET /api/staff/settings`), that
  the approved photo is the one riders and scorers see, that the others stay in the pool so the admin
  can switch later, and that rejecting makes room. Each group: code, name, description, location
  link. Each card: **Photo in the pool** and **Current reference photo** side by side (the `compare`
  layout; `None yet` when there is none), scouter name and email, sent time, photo file time, note, then Approve (green), reason
  input (placeholder says the scouter sees it), Reject (red). A Refresh button reloads the queue.
  Results: `Approved the photo for <CODE>.` / `Rejected a photo for <CODE>.` Approving when a reference
  photo exists asks `Replace the current reference photo for <CODE>?`. Errors show on that card. Reject
  without a reason focuses the input and warns. Approving another photo puts the replaced one back
  into the group. Checkbox
  `Show decided photos (latest 100)` shows a table: Decided, Status (`Approved` / `Rejected` / `Closed`),
  Bonus, Scouter, Decided by, Reason. Auto-refresh every 30 s while visible, skipped while a reason
  input has text or focus. Empty: `No scouter photos waiting.`
- **Bonuses**: "Add bonus". Columns Photo (thumb linking to the full photo, or `none`), Code, Name,
  Points, Order, Description, **Location** (`Open in Maps` link and the numbers, or `none`),
  **Photo status** (`Approved` with thumb and `<n> more waiting` / `<n> waiting` / `Needed` /
  `not needed` for combos and penalties), Edit / Delete (confirm). A `Needs a photo only` checkbox
  filter. **Edit dialog** (`<dialog id="edit">`): code (read-only when editing: renaming is delete +
  add), name, points (whole), order, description, latitude and longitude (optional, decimal degrees,
  `inputmode="decimal"`; the Worker checks them, 5.7), reference photo file (shrunk with `shrinkImage`, then
  `PUT .../bonuses/<CODE>/photo` after the fields save), current photo with "Remove the reference
  photo" checkbox (`DELETE .../photo`).
- **Downloading reference photos** (Bonuses tab): `Download all reference photos (.zip)` button, and a
  `Download` link next to each approved photo in the Photo status column. Help text:
  `Downloaded photos are named by bonus code, in lower case (ABCD -> abcd.jpg).`
  - Names (`bonusFileName` in setup.js): the bonus code in lower case. Extension from the stored key
    (`jpg` if none).
  - Files come from `/photos/ref/<key>`. One photo is saved at once. The zip (`reference-photos.zip`)
    is built in the page by `makeZip` (setup.js): stored, not compressed (photos are already
    compressed), so no zip library is needed. It holds every bonus that has a photo, plus
    `not-included.txt` listing photo-needing bonuses with no photo yet and any that failed to download
    (CRLF lines). Progress `Downloading photo <i> of <n>...`; result `Zipped <n> photo(s).` plus
    `<m> bonus(es) has/have no photo yet (listed in not-included.txt).` and `Could not download: <codes>.`
    (warn) when any failed. None with a photo: `No bonus has a reference photo yet.`
- **Combos**: "Add combo". Columns Combo, Name, Points, Bonuses in it, Edit / Delete (confirm; sets an
  empty list; the combo bonus stays). Edit: combo code (read-only when editing; datalist of bonus
  codes), members as codes separated by commas or spaces.
- **Import**: the bonus and combo CSV sections (6.8), and **Bonus photos, many at once**: a file input
  (`accept="image/*" multiple`). Each file's bonus code is the first 4 characters of its name, upper
  case (`bulkCode` in setup.js; `abcd-2.jpg`, `ABCD 2.png`, `ABC1.jpg`). On choosing, the list shows
  each file with its code, or `Skipped` and why: `the name does not start with a bonus code`,
  `there is no bonus <CODE>`, `bonus <CODE> does not need a reference photo`; message
  `<n> of <m> photo(s) match a bonus. Click Send to the pool.` **Send to the pool** sends each match
  in turn like a scouter photo (shrink, `PUT /api/staff/scout/photo/...`, `POST /api/staff/scout/submit`
  with note `File <name>`), progress `Sending photo <i> of <n>...`, then
  `Sent <n> photo(s) to the pool.` plus `<k> could not be sent (listed below).` with each file and the
  server message (for example a full pool). None is approved by itself.
- Sorts remembered as `admin_sort_bonuses|combos` plus `bonuses_sort_decided`.

### 12.5 `staff/admin.html` Scouters card
"Add scouter" (email, lower case; name) through the edit dialog. Columns Email, Name, Last seen
(`ago()`, `never`), Photos sent, Approved, Edit (name only; the email is read-only) / Delete (confirm
`Remove scouter <email>? Their photos stay.`). Sort remembered as `admin_sort_scouters`. Help text:
scouters sign in on the phone they will use (Cloudflare emails them a code, or they use Google) and
see only the scout page. A line under the heading links to the Bonuses page.

### 12.6 Tests
- Worker (`scout.test.ts`): (a) session lists only photo-taking bonuses with `done`, `waiting`,
  `in_pool`, `full`, location and the pool (other scouters' waiting photos by name, own rejected with
  the reason, never another's rejected photo or anyone's email); submit rules in order (retry by client
  id, unknown / penalty / combo, wrong folder or missing file, several photos per scouter, also once
  done, the pool limit and its message, a rejected photo makes room); two sends at once cannot both take
  the last place; admins may send (shown as `Rally admin`); non-scouters, scorers and anon refused.
  (b) review: only admins decide; reject needs a reason; approve copies the file, sets
  `ref_photo_path` to the copy, keeps the other photos in the pool and deletes the replaced file;
  approving another pool photo swaps them (the old one waits again, its copy is gone, it can be chosen
  again); a candidate decided meanwhile leaves no copy behind; an admin upload on the bonus leaves the
  pool alone; removing the photo reopens the bonus and puts the approved candidate back in the pool;
  every scouter sees a pool photo, only the sender a rejected one; the scouter board counts approved
  photos (also replaced ones), names only, refused for scorers and anon; deleting a bonus removes its
  candidates.
- Worker (`schema.test.ts`, `admin.test.ts`, `rider.test.ts`): settings defaults and checks for
  `max_ref_photos` and `public_leaderboard`; location range checks and the both-or-neither rule on add,
  edit and import; an import with blank name, description or location keeps the values; the public
  board follows `public_leaderboard`, not `rider_sees_score`.
- Worker (`coords.test.ts`) and files (`files.test.mjs`): every example in
  `tests/shared/coords-cases.json` gives the same result from both coordinate readers, and the two
  files hold the same code apart from the TypeScript types; add and import accept degrees and minutes.
- Browser: (a) scout: needed / done tabs and badges, the pool with names and own reason, a done bonus
  still takes photos, send with retry after a dropped connection (one upload, same client id); (b) a send
  refused because the pool is full returns to the list and the form stays hidden; the 30 s check moves
  a bonus approved elsewhere to Done; (c) leader board loads only when opened, ranks by approved,
  highlights me, tab remembered; (d) not-a-scouter message, Bonuses page refuses scorers; (e) bonuses
  page: review card shows both photos and the scouter, needed bonuses first, decided list, reject needs
  a reason, approve confirms the replace; switching the approved photo puts the old one back in the
  pool; (f) edit / combos / photo status column and filter, bonus CSV import; location in the table,
  the edit dialog and the import (blank cells keep values); bulk upload matches files by code, skips
  the rest with the reason, sends into the pool without approving, and lists files refused by a full
  pool; (g) download names are the code in lower case, extension from the key;
  (h) the zip holds every photo under its bonus code with correct checksums plus not-included.txt, and
  a single download has the same name; (i) a failed photo is listed and the rest still zip; (j) admin
  scouters card add (duplicate explained) / list / delete; nav shows Scout / Bonuses only to the right
  people, and no rider leader board link for a scouter-only person; (k) map links on the scout and
  rider pages; riders see only an approved photo.
- Security: a scouter gets nothing from scorer, admin or rider routes; uploads only under
  `scout/<CODE>/`; reads scouter photos only while they are in a pool or their own (never rider photos);
  cannot overwrite a file; anon and scorers cannot read `scout/` photos; the scouter board has only
  finish, name, approved, sent; hostile text as scouter name, note and reason renders as text.

### 12.7 Not built
- Capturing device GPS with the scouter photo. This fits the tabled location check well (section 10):
  the approved photo could set the bonus coordinates. Plan it separately.
- Scouters taking photos for combos or penalties.

---

## 13. Rally-week checklist (also in `docs/admin-guide.md`)

- **Rally month:** switch the Cloudflare account to Workers Paid; switch back afterwards.
- **Week before:** final deploy; bonuses, combos, riders and reference photos loaded; send rider links.
- **Day before:** every scorer and admin opens `/staff/scorer.html` on the device they will use and
  signs in (the session lasts a week).
- **Riders' meeting:** each rider opens their link with signal; the Activity page shows who has
  opened it. Tell riders: with no signal, take the photo anyway
  (in the page or the camera app) and submit when you have coverage; tapping Submit twice is fine.
- **During the rally:** scorers keep Review open.
- **At the finish:** keep claims open until every rider is in and has sent everything. Late arrivals
  are handled with penalties, not by closing claims early.
- **After:** close claims; finish reviewing; `npm run export`;
  download the reference photo zip; turn score and results on for riders when announcing.

