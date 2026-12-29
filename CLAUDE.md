# CLAUDE.md - snafu-rally-web

Replacement for the Gmail + Apps Script + Google Sheets scoring in `scrogatl/snafu-rally-scoring`.
Goal: make bonus scoring exact and hard to get wrong, instead of relying on email subject lines,
labels and sheet formulas.

Full build spec (schema, routes, pages, tests, exact messages): `SPEC.md`. Keep it in step with
the code when behavior changes. Setup steps for people: `README.md`.

**Status on this branch:** the rebuild on Cloudflare (Workers + D1 + R2 + Access) is built, in six
steps, all done: step 1 (project files, `migrations/0001_initial.sql`, Worker core:
route table, auth, errors, write guard, `check-config.mjs`), step 2 (every route in SPEC 5.3, with
Worker tests per module; details the spec left open are in SPEC 5.9) and step 3 (pages in `web/` on
the new API; each page's script is a same-origin `<page>.js` file because the CSP allows no inline
scripts; `tests/seed.sql` holds local test data) and step 4 (`security.test.ts`; `vitest.config.ts` hands it SPEC.md,
`web/_headers` and the Worker source as `TEST_*` bindings, since the tests run with no file system).
Step 5: `tests/web/` (rider, staff, scout and pages test files against the real Worker). Step 6: README
(Cloudflare setup), `docs/admin-guide.md`, `scripts/export.mjs`, and the Supabase build removed.
Not yet done: SPEC 11 items 2-4 (a real deploy and real phones). Notes for later are in `TODO.md`.

## Event profile (drives design choices)
- About 40 riders, 10-hour rally, aimed at beginners. Keep the rider side dead simple.
- Riders often lose signal. They take the photo with no signal and submit when back in coverage.
  Keep it dead simple: no outbox, no service worker. Tapping Submit again must always be safe.
- Used a few days a year. Nothing may pause or need re-setup between rallies.
- LD Rally App was considered and rejected: too advanced for beginners.

## Architecture
- One Cloudflare Worker (`worker/`, TypeScript) serves the static pages in `web/` and the API.
  `wrangler.jsonc` runs the Worker first for `/` (serves `index.html`), `/api/*`, `/photos/*` and `/staff/*`.
- D1 (SQLite) holds rules, scoring and audit; schema in `migrations/` (never edit an applied one).
  R2 bucket `snafu-rally-photos` holds all photos, private; the Worker decides who reads what.
- **One way in:** `worker/routes.ts` is the whole API. Every route declares a role (`public`, `rider`,
  `staff`, `scorer`, `admin`, `scouter`, `scouter_or_admin`, `dev`) checked before the handler runs.
  Pages never talk to D1 or R2 directly.
- Riders never log in. Their link `rider.html?t=<token>`; the page sends the token as header
  `X-Rider-Token`, never in an API URL. The token stays in the page address on purpose (iPhone Home
  Screen apps have their own storage, so the saved address must hold it).
- Staff (scorers, admins, scouters) sign in through Cloudflare Access in front of `/staff/*` and
  `/api/staff/*` (one-time PIN email from Cloudflare, or Google). The Worker verifies the
  `Cf-Access-Jwt-Assertion` token with `jose` and fails closed. Roles come from the `scorers`
  (`is_admin`) and `scouters` tables, not from Access.
- Rider photos are keyed by rider id (`claims/r<id>/<client_id>.<ext>`), so a new link keeps them.
  Reference photos (`bonus/...`) are public through `/photos/ref/<key>`; scouter photos (`scout/...`)
  only for the sender and admins.
- Poor signal (SPEC 6.3): the rider page keeps an in-memory draft per bonus (client id, original-file
  SHA-256, shrunk photo, uploaded path). A failed send keeps the draft; Submit again reuses the same
  upload and client id.
- Double sends (SPEC 5.4): the submit route answers `duplicate: true` with the existing claim (no new
  claim, no attempt used) for the same `client_id` or the same `photo_sha256` for the same rider and
  bonus. Unique indexes back both, and a conflict from two sends at once is answered as a duplicate,
  never an error. A different photo, or a combo sent again, is a new attempt on purpose (another or a
  corrected photo).
- Scoring mirrors the old sheet: sum of approved positive points x (1 + worst approved penalty / 100).
  Combos auto-count when all members are approved (one level only). Penalties are negative-point bonuses
  that only scorers add.
- No third-party scripts at runtime. PapaParse 5.4.1 is vendored in `web/vendor/`. Strict CSP in `web/_headers`.

## Decisions
- Bonus codes: 4 letters, or 3 letters + 1 digit, upper case (DB check constraint).
- Max attempts per bonus: setting, default 3.
- Admin flags `rider_sees_score` / `rider_sees_status` hide the score or the results (all "received")
  from riders. The rider session route does the hiding, not the page. A separate flag
  `public_leaderboard` makes the public leader board refuse (riders may still see their own score);
  scorers use the staff leader board route.
- Bonuses may have a location (`lat`, `lon`, both or neither); riders, scouters and scorers get an
  "Open in Maps" link (Google Maps URL). Coordinates may be decimal degrees or degrees and minutes
  (`N31 59.409`, with or without the marks); `worker/coords.ts` reads them, `web/staff/coords.js` is
  the same code for the import preview, and `tests/shared/coords-cases.json` checks both. Stored as
  decimal degrees. A bonus import keeps saved name, description and location when a cell is blank.
- Writes that depend on a count or state repeat the condition in the SQL statement or run in one
  `db.batch()`, so two requests at once cannot both pass.
- Staff writes need header `X-Rally: 1` and a same-origin `Origin` (CSRF guard). No CORS.
- Admins add, promote, demote and remove scorers on the admin page; the first admin is added with SQL.
  An admin may remove themself, but the Worker refuses to remove or demote the last admin (the admin
  count is in the same SQL statement). No super admin; staff changes keep no history.
  Scouters are added on the admin page.
- Scorers never receive rider tokens; only the admin riders route returns them.
- Photos are shrunk on the phone (~1600 px JPEG) before upload; the Worker also checks size (10 MB),
  type and the file's first bytes.
- Claims close only after every rider is in and has sent everything; late arrivals get penalties.
- The photo fingerprint is best effort (a phone may re-encode a photo each time it is picked); the
  client id is the guarantee for retries of one send.
- TABLED: location check against bonus coordinates. Plan when resumed: capture device GPS at photo time
  in the app (EXIF GPS is unreliable from mobile browsers), compute distance on the server, flag for the
  scorer rather than auto-deny.
- Not built: QR codes for rider packets, bonus time windows, nested combos, a zip of all claim photos.
- For future consideration: an offline outbox (service worker + IndexedDB, sends by itself). Design
  notes in SPEC section 10; the server needs no change for it.
- Alternative kept in reserve ("option A"): stay on Supabase without a Worker in the middle, use Clerk
  or WorkOS through Supabase third-party auth for staff sign-in, Supabase Pro in rally months, pages on
  Cloudflare Pages. Less rewrite, but Free projects pause after a quiet week (restorable for 90 days)
  and two providers must be up on rally day. Not chosen for this branch.
- Scouters (SPEC section 12): volunteers on the `scouters` list send reference photo candidates from
  `staff/scout.html` into each bonus's **photo pool** (waiting + approved, at most setting
  `max_ref_photos`, default 5; rejected ones leave it). Admins can bulk upload into the pools too (file
  names start with the bonus code). Candidates stay private (`scout/...`, table `ref_candidates`; every
  scouter sees pool photos by sender name) until an admin approves one on `staff/bonuses.html`; the
  Worker copies the file to `bonus/...` and updates the rows in one request. Riders see only that one.
  A bonus takes photos when `points >= 0` and not a combo, and needs one while `ref_photo_path` is
  null. Trigger `bonuses_ref_photo_changed` (0002) puts a replaced approved photo back in the pool, so
  the admin can switch; nothing closes waiting photos.

## Working style
- Plain English in code and messages; ASCII only in code (no special characters).
- Keep config separate from code (`wrangler.jsonc` vars). This app has no secrets; keep it that way.
- Rules belong on the server (Worker rule code first, database constraints and triggers behind it),
  never only in the page.
- A new route must be added to the route table and to the list in SPEC 5.3; the security tests fail
  until both match.
- Small, reviewed, iterative changes. Run `npm run test:quick` while working; run the full `npm test`
  before a commit or a deploy.

## Commands
```
npm install
npm run test:setup   # one time, Chromium for browser tests
npm run test:quick   # ~1.5 min: Worker tests + file checks + the browser tests named "smoke: ..."
npm test             # ~4 min, before a commit or deploy: Worker + file checks + all browser tests
npm run test:worker  # database, routes, security (vitest, no browser)
npm run test:files   # file checks, plain Node, no server (tests/files.test.mjs)
npm run test:web     # all browser tests against wrangler dev on port 8788
npm run dev          # local app at http://localhost:8787 (local D1 and R2 in .wrangler/)
npm run check        # fill deploy.env values into wrangler.deploy.jsonc; ready to deploy?
npm run deploy       # check, apply migrations to the remote D1, deploy labelled with the git commit
npm run export       # D1 export to backups/ after a rally
```
Local staff sign-in: on `localhost`, `index.html` shows a Dev sign-in box (cookie `rally_dev_email`);
tests send header `X-Dev-Email`. Both work only when `ALLOW_DEV_LOGIN` is `"true"` (set in `env.dev`
only) and the host is localhost. Add a local admin with
`npx wrangler d1 execute snafu-rally --local --env dev --command "insert into scorers (email, is_admin) values ('you@example.com', 1)"`
or load `tests/seed.sql`.

## Config and hosting
- `wrangler.jsonc`: top level = production (custom domain route, D1 id, R2 bucket, Access team domain
  and AUD tag); `env.dev` = local and tests. None of these values are secrets, but the repo is public,
  so the committed file keeps `REPLACE-WITH` placeholders for the D1 id, team domain and AUD tag.
  `scripts/deploy-config.mjs` fills them from `deploy.env` (local, gitignored) or Workers Builds
  variables (`RALLY_D1_DATABASE_ID`, `RALLY_ACCESS_TEAM_DOMAIN`, `RALLY_ACCESS_AUD`) into
  `wrangler.deploy.jsonc` (gitignored); every remote Wrangler command uses `-c wrangler.deploy.jsonc`.
  Never commit the real values. `scripts/check-config.mjs` then refuses to deploy with placeholders
  left or with `ALLOW_DEV_LOGIN` at the top level.
- `assets.html_handling` is `"none"` so `rider.html?t=...` is never redirected (which would drop the token).
- Deploys: `npm run deploy`, or Workers Builds from GitHub `main`. Keep non-main branch builds off:
  previews would share the production database and bucket.
- Plans: Workers Free between rallies (nothing pauses), Workers Paid ($5) for the rally month.

## Tests
- `tests/worker/*.test.ts` (vitest + `@cloudflare/vitest-plugin`, the renamed pool-workers): real Worker
  via `SELF.fetch`; before every test `setup.ts` runs `reset()` and applies the migrations. Access
  tokens are signed with a per-run test key (`ACCESS_JWKS`, test only). `security.test.ts` compares the route table with SPEC 5.3
  and calls every route as anon, rider 1, rider 2, stranger, scouter, scorer and admin.
- `tests/web/*.test.mjs` (Playwright + `node:test`): `harness.mjs` starts `wrangler dev --env dev`
  on port 8788 with fresh local state in `tmp/test-state`, applies migrations, loads `tests/seed.sql`;
  each test calls `reset()` (back to the seed with one `wrangler d1 execute`) and sets up its data
  through the API. The files run one at a time (`--test-concurrency=1`): they share the port. Poor-signal tests use
  `context.setOffline(true)`: the draft survives a failed send, Submit again gives one claim, and
  re-picking the same photo is answered `Already received`. Also the hostile-text test on every page.
  Tests whose names start with `smoke: ` also run in `npm run test:quick` (it passes only the files
  that have one, since each file starts its own server); keep that set small.
- `tests/files.test.mjs` (plain `node:test`, no server): no secrets, same-origin scripts only, CSP,
  dev sign-in off in production config, licence lines, config placeholders.
