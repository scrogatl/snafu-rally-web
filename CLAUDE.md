# CLAUDE.md - snafu-rally-web

Replacement for the Gmail + Apps Script + Google Sheets scoring in `scrogatl/snafu-rally-scoring`.
Goal: make bonus scoring exact and hard to get wrong, instead of relying on email subject lines,
labels and sheet formulas.

Full build spec (schema, functions, pages, tests, exact messages): `SPEC.md`. Keep it in step with
the code when behavior changes. Setup steps for people: `README.md`.

## Event profile (drives design choices)
- About 40 riders, 10-hour rally, aimed at beginners. Keep the rider side dead simple.
- Riders often lose signal; submitting later when back in coverage is acceptable.
- LD Rally App was considered and rejected: too advanced for beginners.

## Architecture
- Static pages in `web/` (plain HTML + ES modules, no build step). supabase-js 2.45.4 from jsdelivr,
  PapaParse 5.4.1 from cdnjs.
- Supabase: Postgres for rules, scoring and audit; Storage bucket `claims` (private) for photos;
  Auth email links for scorers only.
- Riders never log in. Each rider has a secret `token` in their link (`rider.html?t=...`). All rider
  actions go through SECURITY DEFINER functions that take the token (`rider_session`, `rider_submit`).
- Rider photo paths must be exactly `<token>/<name>.<ext>` (rider_submit and the upload rule both check).
- Riders have NO storage read rule (a rule could not tell riders apart, and listing would leak tokens).
  They view their own photos via Edge Function `supabase/functions/rider-photo` (service role,
  `rider_photo_paths(token)`), deployed with `--no-verify-jwt`.
- Scorers = emails in the `scorers` table. RLS gives them full read; claim changes only through
  `scorer_decide` / `scorer_add_claim` so the status rules and audit always apply.
- Admins = scorers with `is_admin`. Only they change settings, riders, bonuses, combos, scouters (RLS `admin_all`)
  or call `require_admin` functions (new link, delete all, `admin_set_combo`). Pages ask `staff_role()`.
- Bonus reference photos live in the PUBLIC bucket `bonus-photos` (`bonuses.ref_photo_path`, random file
  names, only admins upload/list/delete), so the rider page can show them without a login.
- Scoring mirrors the old sheet: sum of approved positive points x (1 + worst approved penalty / 100).
  Combos auto-count when all members are approved (one level only). Penalties are negative-point bonuses
  that only scorers add.

## Decisions
- Bonus codes: 4 letters, or 3 letters + 1 digit, upper case (DB check constraint).
- Max attempts per bonus: setting, default 3.
- Admin flags `rider_sees_score` / `rider_sees_status` hide the score or the results (all "received")
  from riders. `rider_session` does the hiding, not the page. Hiding the score also makes `leaderboard()`
  refuse anyone who is not a scorer.
- Photos are shrunk on the phone (~1600 px JPEG) before upload; metadata is not kept for now.
- TABLED: location check against bonus coordinates. Plan when resumed: capture device GPS at photo time
  in the app (EXIF GPS is unreliable from mobile browsers), compute distance in the DB, flag for the
  scorer rather than auto-deny.
- Not built yet: offline auto-send queue, QR codes for rider packets, bonus time windows, nested combos.
- Scouters (SPEC section 11): volunteers on the `scouters` list (email-link sign in, added on the admin page)
  send reference photo candidates from `scout.html`. Candidates stay private (bucket `scout-photos`,
  table `ref_candidates`) until an admin approves one on `bonuses.html`; the page copies the file into
  `bonus-photos` (SQL cannot copy files) and `admin_decide_ref` checks the copy exists. A bonus needs a photo
  when `points >= 0`, not a combo, and `ref_photo_path` is null. Trigger `bonuses_ref_photo_changed` closes
  candidates that are no longer needed. Scouters get no table access; everything goes through `scout_session`.

## Working style
- Plain English in code and messages; ASCII only in code (no special characters).
- Keep config separate from code (`web/config.js`).
- Rules belong in the database, not only in the UI.
- Small, reviewed, iterative changes; run tests before calling something done.

## Commands
```
npm install
npm run test:setup   # one time, Chromium for browser tests
npm test             # all tests
npm run test:db      # schema tests only (PGlite, no Docker, seconds)
npm run test:security  # security tests (catalog rules, each role, rider isolation, secrets, XSS)
npm run serve        # pages at http://localhost:8080
```
Local Supabase: `supabase/config.toml` exists (redirects to localhost:8080). No migrations yet; load the
schema with `docker exec -i supabase_db_snafu-rally-web psql -U postgres -q < supabase/schema.sql`
and insert scorer emails by hand with `is_admin` set for at least one
(`insert into scorers (email, is_admin) values ('you@example.com', true)`); on a fresh database nobody is
promoted automatically, so without it nobody can open the admin page. Mail viewer (Mailpit) at :54324, Studio at :54323.
If migrations become the source of truth, point `tests/schema.test.mjs` at them.

## Config and hosting
- Committed `web/config.js` = local Supabase values (public demo anon key). Do not commit hosted values.
- Netlify deploys from GitHub: `netlify.toml` publishes `web/` and runs `scripts/write-config.mjs`,
  which overwrites `web/config.js` from env vars `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
- `web/serve.json` sets `cleanUrls: false`; without it `npm run serve` redirects `rider.html?t=...`
  to `/rider` and drops the token.

## Tests
- `tests/schema.test.mjs`: runs the real schema in PGlite with stub auth/storage
  (`tests/supabase_stubs.sql`) and switches roles (anon, non-scorer, scorer).
  Gotcha: `select (fn()).*` calls fn once per column; use `select * from fn()`.
- `tests/web.test.mjs`: Playwright loads the real pages against a fake Supabase API. CDN scripts are
  served from node_modules (supabase-js bundled with esbuild into `tmp/`). Harness in `tests/browser.mjs`.
- `tests/security.test.mjs`: checks the DB catalog against allowlists (functions each role may call, table
  commands, RLS on, security_invoker views, pinned search_path, storage policies), tries attacks as anon /
  stranger / scorer / admin, scans committed files for secret keys, checks the config script, and loads
  every page with hostile text. A new table, view or function fails it until it is added to the lists on
  purpose.
