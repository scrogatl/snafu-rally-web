# SPEC - snafu-rally-web

Build specification. An AI coding agent given only this file (plus `LICENSE`) should be able to
rebuild the app with the same behavior, files and tool set. Where this spec gives exact names
(tables, functions, columns, messages, file paths), use them exactly.

Section 11 (Scouters and the Bonuses page) holds everything about scouters and `bonuses.html` in one
place; sections 3-10 point to it where it changes them.

---

## 1. Purpose and context

Replace a Gmail + Apps Script + Google Sheets bonus-scoring process for a motorcycle rally
(the "SNAFU rally"). The old process relied on riders typing bonus codes into email subject lines
and on spreadsheet formulas. The new system must make scoring exact and hard to get wrong.

Event profile (drives every design choice):
- About 40 riders, 10-hour rally, aimed at beginners. The rider side must be dead simple.
- Riders often lose signal. Submitting later when back in coverage is acceptable.
- One event per Supabase project.

Principles:
- **Rules live in the database**, not only in the UI. The UI only gives friendlier messages.
- Riders never log in. A secret token in their personal link identifies them.
- Scorers log in with an emailed magic link; only emails in a `scorers` table have access.
  Scorers review claims; only scorers marked `is_admin` can use the admin page and change the event setup.
- Plain HTML + ES modules, **no build step** for the pages.
- Plain English in code, comments and messages. ASCII only in code.
- Config separate from code (`web/config.js`).

---

## 2. Tool set (use exactly these)

| Area | Tool | Version / note |
|---|---|---|
| Backend | Supabase (Postgres, Auth email OTP / magic link, Storage) | Free plan works |
| Client DB library | `@supabase/supabase-js` | **2.45.4**, loaded in the browser from `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm` |
| CSV parsing | PapaParse | **5.4.1**, from `https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js` (admin page only, classic script, `window.Papa`) |
| Hosting | Netlify, deployed from GitHub | `netlify.toml` |
| Local static server | `serve` via `npx --yes serve web -l 8080` | |
| Local Supabase | Supabase CLI (`npx supabase start`), Docker | project id `snafu-rally-web` |
| Tests runner | Node built-in `node:test` + `node:assert/strict` | Node 20+ |
| DB tests | `@electric-sql/pglite` ^0.5.16 | in-process Postgres |
| Browser tests | `playwright` ^1.63.0 (Chromium) | |
| Test bundling | `esbuild` ^0.28.2 | bundles supabase-js for offline tests |
| Dev deps also | `@supabase/supabase-js` 2.45.4, `papaparse` ^5.4.1 | served from node_modules in tests |

`package.json`:
```json
{
  "name": "snafu-rally-web",
  "version": "1.0.0",
  "description": "SNAFU rally bonus claims and scoring: static web app + Supabase",
  "scripts": {
    "test:setup": "playwright install chromium",
    "test": "node --test tests/schema.test.mjs tests/web.test.mjs tests/security.test.mjs",
    "test:db": "node --test tests/schema.test.mjs",
    "test:security": "node --test tests/security.test.mjs",
    "serve": "npx --yes serve web -l 8080"
  },
  "license": "GPL-3.0-or-later",
  "private": true,
  "type": "module",
  "devDependencies": {
    "@electric-sql/pglite": "^0.5.16",
    "@supabase/supabase-js": "2.45.4",
    "esbuild": "^0.28.2",
    "papaparse": "^5.4.1",
    "playwright": "^1.63.0"
  }
}
```

License: GPL-3.0-or-later (same as the original `snafu-rally-scoring` repo).

---

## 3. File layout

```
.gitignore                 node_modules/, tmp/, .DS_Store, supabase/snippets/
CLAUDE.md                  short agent notes (context, decisions, commands)
LICENSE                    GPL v3
README.md                  setup guide
docs/admin-guide.md        how to run a rally (for admins: setup, scouters, rally day, results)
SPEC.md                    this file
netlify.toml               publish web/, build = node scripts/write-config.mjs
package.json
samples/rider-master.csv   Rider Number,Name,Email
samples/bonus-master.csv   Bonus ID,POINTS,Name,Description
samples/combo-master.csv   Combo ID,Member Bonus ID
scripts/write-config.mjs   writes web/config.js from env vars (hosted build)
supabase/config.toml       Supabase CLI config (project_id snafu-rally-web)
supabase/.gitignore        .branches, .temp, .env.keys, .env.local, .env.*.local
supabase/schema.sql        the whole database (idempotent, paste into SQL Editor)
supabase/reset.sql         drops everything schema.sql creates
supabase/functions/rider-photo/index.ts  Edge Function: signed links to a rider's own photos
tests/supabase_stubs.sql   minimal auth/storage/roles stand-ins for PGlite
tests/schema.test.mjs      DB tests
tests/web.test.mjs         browser tests
tests/browser.mjs          shared browser harness (fake Supabase API, Chromium)
tests/security.test.mjs    security tests
web/config.js              SUPABASE_URL, SUPABASE_ANON_KEY (committed = local values)
web/serve.json             { "cleanUrls": false }
web/lib.js                 shared helpers
web/styles.css
web/index.html             landing
web/rider.html
web/scorer.html            claim review (cards / table, claim dialog with reference photo)
web/activity.html          scorer activity: claim feed, riders last seen, scorer sign-ins
web/setup.js               shared by admin.html and bonuses.html: CSV import, edit dialog, error wording,
                           photo file names (bonus code) and the zip maker
web/admin.html             admins only: settings, rider CSV import, riders, scouters, deletes
web/bonuses.html           admins only: scouter photos to review, bonuses, combos, bonus/combo import (11.4)
web/scout.html             scouters: bonuses that need a reference photo, send one (11.3)
web/leaderboard.html
```

---

## 4. Database (`supabase/schema.sql`)

Single idempotent file: `create ... if not exists`, `create or replace`, `drop policy if exists`
before `create policy`, enum created in a `do $$ ... exception when duplicate_object` block.
Starts with `create extension if not exists pgcrypto;`. Header comment says: paste into
Supabase SQL Editor and Run; safe to re-run; run reset.sql first to start over.

### 4.1 Tables

**settings** (single row)
- `id int primary key default 1 check (id = 1)`
- `event_name text not null default 'SNAFU Rally'`
- `max_attempts int not null default 3 check (max_attempts between 1 and 10)`
- `claims_open boolean not null default true`
- `rider_sees_score boolean not null default true` (added with `add column if not exists`)
- `rider_sees_status boolean not null default true` (off: riders see every submission as "received")
- Seed: `insert into settings (id) values (1) on conflict do nothing;`

**scorers**
- `email text primary key check (email = lower(email))`
- `is_admin boolean not null default false` (admin page access). Added in a `do` block only when the
  column is missing; at that moment every existing scorer is made an admin so nobody loses access.
  Later re-runs never promote anyone. Make someone an admin with
  `update scorers set is_admin = true where email = '...'`.

**riders**
- `id bigint generated always as identity primary key`
- `rider_number int not null unique check (rider_number > 0)`
- `name text not null check (length(trim(name)) > 0)`
- `email text`
- `token uuid not null unique default gen_random_uuid()`
- `created_at timestamptz not null default now()`
- `last_seen_at timestamptz` (when the rider last opened their page; null = link never opened).
  Added with `alter table riders add column if not exists last_seen_at timestamptz;` so re-runs upgrade
  an existing database.

**bonuses**
- `code text primary key check (code ~ '^([A-Z]{4}|[A-Z]{3}[0-9])$')` (4 letters, or 3 letters + 1 digit)
- `name text`, `points int not null` (negative = percent penalty), `description text`,
  `sort_order int`, `created_at timestamptz not null default now()`
- `ref_photo_path text`: reference photo, object path in the public `bonus-photos` bucket
  (`alter table ... add column if not exists`)

**combo_members**
- `combo_code text not null references bonuses(code) on update cascade on delete cascade`
- `member_code text not null references bonuses(code) on update cascade on delete cascade`
- `primary key (combo_code, member_code)`, `check (combo_code <> member_code)`

**claim_status** enum: `'pending', 'approved', 'denied'`

**claims** (one row per submission attempt)
- `id uuid primary key default gen_random_uuid()`
- `client_id uuid unique` (set by the phone; makes retries idempotent)
- `rider_id bigint not null references riders(id) on delete cascade`
- `bonus_code text not null references bonuses(code) on update cascade` (no delete cascade:
  deleting a bonus that has claims is blocked on purpose)
- `photo_path text` (object path in bucket `claims`)
- `note text check (length(note) <= 500)`
- `taken_at timestamptz` (photo file time reported by the phone)
- `submitted_at timestamptz not null default now()`
- `submitted_by text not null default 'rider'` (`'rider <number>'` or scorer email)
- `status claim_status not null default 'pending'`
- `decided_by text`, `decided_at timestamptz`
- `reason text check (length(reason) <= 500)`
- Indexes: unique partial `claims_one_approved on claims (rider_id, bonus_code) where status = 'approved'`;
  `claims_status_idx (status, submitted_at)`; `claims_rider_idx (rider_id, bonus_code)`.

**claim_events** (audit log, written only by trigger)
- `id bigint generated always as identity primary key`
- `claim_id uuid not null references claims(id) on delete cascade`
- `action text not null` (`submitted` / `approved` / `denied` / `reverted`)
- `from_status claim_status`, `to_status claim_status not null`
- `actor text not null`, `reason text`, `at timestamptz not null default now()`
- Index `claim_events_claim_idx (claim_id, at)`

### 4.2 Helper functions

| Function | Returns | Notes |
|---|---|---|
| `current_email()` | text | `lower(nullif(coalesce(auth.jwt() ->> 'email', ''), ''))`, sql stable |
| `is_scorer()` | boolean | security definer, `search_path = public`; email in `scorers` |
| `is_admin()` | boolean | security definer; email in `scorers` with `is_admin` |
| `staff_role()` | text | security definer; `'admin'`, `'scorer'` or null. Pages use it to choose what to show. |
| `rider_token_valid(p_token text)` | boolean | security definer; text matches `^[0-9a-fA-F-]{36}$` and a rider has that token. Used by the storage policy. |
| `rider_from_token(p_token uuid)` | riders | security definer; raises `'This rider link is not valid. Ask the rally staff for a new one.'` (errcode P0001) |
| `is_combo(p_code text)` | boolean | exists in `combo_members` as `combo_code` |
| `require_scorer()` | void | raises `'Not authorized. Your email is not on the scorer list.'` errcode `42501` |
| `require_admin()` | void | raises `'Not authorized. Only rally admins can do this.'` errcode `42501` |

All user-facing errors use `errcode = 'P0001'` unless noted, so the message reaches the page.

### 4.3 Triggers on `claims`

`claims_before_write` (BEFORE INSERT OR UPDATE, plpgsql, not security definer):
- Always `new.bonus_code := upper(trim(new.bonus_code))`.
- INSERT: if pending, clear `decided_by/decided_at`; else set
  `decided_by = coalesce(current_email(), new.submitted_by)`, `decided_at = now()`.
- UPDATE with status change: allowed only `pending -> approved|denied` or
  `approved|denied -> pending` (revert). Otherwise raise
  `'Cannot change a claim from % to %. Revert it to pending first.'`.
  To pending: clear decided fields. Else `decided_by = coalesce(current_email(), 'system')`, `decided_at = now()`.
- UPDATE: if `rider_id`, `bonus_code`, `photo_path` (is distinct from) or `submitted_at` changed, raise
  `'Claim evidence cannot be edited. Deny it and add a new claim instead.'`.

`claims_after_write` (AFTER INSERT OR UPDATE, security definer):
- INSERT: event `('submitted', null, new.status, new.submitted_by, new.reason)`.
- UPDATE with status change: action `'reverted'` if new status is pending, else the status text;
  actor `coalesce(current_email(), 'system')`; reason `new.reason`.

### 4.4 Scoring views (all `with (security_invoker = true)`)

- `approved_direct`: distinct `(rider_id, bonus_code)` from claims where approved.
- `approved_effective(rider_id, bonus_code, via_combo)`: approved_direct with `via_combo = false`,
  UNION each rider x each combo where every member is in approved_direct and the combo itself is
  not (so a combo never counts twice), `via_combo = true`. One level only (no nested combos).
- `rider_scores`: per rider (left joins, so riders with nothing still appear):
  `rider_id, rider_number, name, base_points` (sum of positive points, default 0),
  `worst_penalty` (min of negative points, null if none), `bonuses_counted` (count with points >= 0),
  `score = round(base_points * (1 + coalesce(worst_penalty, 0) / 100.0), 2)`.
- `claims_detail`: `claims.*` + `rider_number`, `rider_name`, `bonus_name`, `points`,
  `bonus_is_combo` (via `is_combo`), `bonus_ref_photo` (the bonus `ref_photo_path`).

**Activity views** (also `security_invoker = true`, so RLS limits them to scorers):
- `claim_activity`: one row per `claim_events` row joined to claims, riders, bonuses:
  `id, at, action, actor, from_status, to_status, reason, claim_id, rider_number, rider_name,
  bonus_code, bonus_name, points`.
- `rider_activity`: one row per rider: `rider_number, name, last_seen_at, claims` (count),
  `pending, approved, denied` (counts by status), `last_claim_at` (max submitted_at),
  `score` (from `rider_scores`, default 0).

Scoring rule (matches the old sheet): sum of approved positive bonuses, then multiplied by
`(1 + worst approved penalty / 100)`. Example: 160 pts with LAT1 (-25) = 120.

### 4.5 Rider functions (anon key + token, security definer)

**`rider_session(p_token uuid) returns json`** (volatile, because it records the visit): first sets
`riders.last_seen_at = now()` when it is null or older than 1 minute (keeps writes low), then returns:
```
{ event_name, claims_open, max_attempts,
  shows_score, shows_status,       // settings.rider_sees_score / rider_sees_status
  rider: { number, name },
  score: { total, base_points, worst_penalty, bonuses_counted },   // from rider_scores, 0 defaults;
                                   // null when rider_sees_score is off
  bonuses: [ { code, name, points, description, is_combo, ref_photo,   // ref_photo = ref_photo_path
               counted,      // in approved_effective for this rider
               attempts,     // count of this rider's claims for the bonus
               status,       // 'approved' if any approved, else 'pending' if any pending,
                             // else 'denied' if any claims, else null
               history: [ { status, submitted_at, photo_path, reason, by_staff } ] } ] }
                             // this rider's claims for the bonus, newest first;
                             // by_staff = submitted_by not like 'rider %'
```
When `rider_sees_status` is off the database hides the results: `status` is `'received'` for any bonus
with claims (null without), `counted` is always false, and each history item has status `'received'`
and reason null.
Bonuses: only `points >= 0` (penalties hidden from riders), ordered `sort_order nulls last, code`.

**`rider_photo_paths(p_token uuid) returns text[]`** (stable, security definer, **service_role only**):
resolves the rider (bad token raises the usual "not valid" message) and returns every non-null
`photo_path` of that rider's claims, oldest first (`'{}'` if none). Used only by the `rider-photo`
Edge Function to decide which photos it may sign.

**`rider_submit(p_token uuid, p_client_id uuid, p_bonus_code text, p_photo_path text default null,
p_note text default null, p_taken_at timestamptz default null) returns json`** (volatile). In order:
1. Resolve rider from token.
2. If `p_client_id` already exists: if it belongs to another rider raise `'Duplicate submission id.'`;
   otherwise return `{claim_id, status, duplicate: true}` (retry-safe, checked before other rules).
3. If not `claims_open`: `'Claims are closed.'`
4. Code (upper/trim) unknown or points < 0: `'Unknown bonus code %.'`
5. No photo and not a combo: `'A photo is required for bonus %.'`
6. Photo path not exactly `<token>/<name>.<ext>` (name `[0-9A-Za-z_-]+`, ext 1-5 letters/digits; so no
   other folder, sub folder or `..`): `'Photo does not belong to this rider.'`
7. Already approved: `'Bonus % is already approved for you.'`; when `rider_sees_status` is off the
   wording is `'Bonus % was already received. No need to send it again.'`
8. Attempts >= max: `'You have used all % attempts for bonus %. See rally staff.'`
9. Insert with `note = nullif(trim(p_note), '')`, `submitted_by = 'rider ' || rider_number`.
   Return `{claim_id, status: 'pending', duplicate: false}`.

### 4.6 Public function

**`leaderboard() returns table (finish bigint, rider_number int, name text, score numeric,
bonuses_counted bigint)`**: `rank() over (order by score desc)`, ordered by finish then rider_number.
Security definer (plpgsql), callable by anon. When `rider_sees_score` is off and the caller is not a
scorer it raises `'The leader board is hidden until the results are announced.'` (P0001); scorers and
admins still get the board.

### 4.7 Scorer and admin functions (security definer; `require_scorer()` first unless marked admin)

- `scorer_decide(p_claim_id uuid, p_status claim_status, p_reason text default null) returns claims`:
  update status and `reason = nullif(trim(p_reason), '')`. Not found: `'Claim not found.'`.
  On unique_violation: `'This rider already has another approved claim for this bonus.'`
- `scorer_add_claim(p_rider_number int, p_bonus_code text, p_status claim_status default 'pending',
  p_note text default null, p_photo_path text default null, p_reason text default null) returns claims`:
  rider must exist (`'Rider % not found.'`), bonus must exist incl. penalties (`'Bonus % not found.'`),
  `submitted_by = current_email()`. No photo, attempt or open/closed checks (staff override).
  On unique_violation: `'Rider % already has bonus % approved.'`
- **admin** `scorer_new_token(p_rider_number int) returns uuid`: sets a new random token (old link dies).
- `scorer_list() returns table (email text, is_admin boolean, last_sign_in_at timestamptz)`: every
  `scorers` email with its role and the latest `auth.users.last_sign_in_at` matched case-insensitively
  (null if never signed in), ordered by email. Dropped before create (its columns changed).
- **admin** `scorer_delete_all_claims(p_confirm text) returns int`: requires exactly `'DELETE ALL CLAIMS'`
  (else `'Type DELETE ALL CLAIMS to confirm.'`); deletes all claims (events cascade); returns count.
- **admin** `admin_delete_all(p_what text, p_confirm text) returns int`: `p_what` in `riders`, `bonuses`,
  `combos` (else `'Unknown list %.'`); `p_confirm` must be `'DELETE ALL <P_WHAT upper>'` (else
  `'Type DELETE ALL RIDERS to confirm.'` etc.). Riders: delete all (claims cascade). Bonuses: delete all
  claims, then all bonuses (combo members cascade). Combos: delete all `combo_members` (combo bonuses
  stay). Returns rows deleted from the named table. Photos stay in storage.
- **admin** `admin_set_combo(p_combo text, p_members text[]) returns int`: codes upper/trimmed, blanks
  and duplicates dropped. Checks: combo bonus exists (`'Bonus % not found. Add the combo as a bonus first.'`),
  not in its own list (`'A combo cannot include itself.'`), every member exists (`'Bonus not found: A, B.'`),
  not exactly one member (`'A combo needs at least 2 bonuses.'`). Replaces that combo's rows in one go;
  an empty list removes the combo. Returns the member count.

### 4.8 Row level security and grants

- Enable RLS on all seven tables (and the two scouter tables, section 11.1).
- Policies (to `authenticated`): on settings, riders, bonuses, combo_members: `scorer_read` FOR SELECT
  `is_scorer()` and `admin_all` FOR ALL using/with check `is_admin()` (old `scorer_all` dropped).
  `scorer_read` FOR SELECT `is_scorer()` on scorers, claims, claim_events.
  No write policies on claims: claims change only through functions.
- Grants (explicit so it works whether or not the project auto-exposes tables):
  - `grant usage on schema public to anon, authenticated, service_role`
  - `revoke all on all tables / sequences in schema public from anon, authenticated`
  - authenticated: select/insert/update/delete on settings, riders, bonuses, combo_members;
    select on scorers, claims, claim_events and the six views (four scoring + two activity); usage/select on `riders_id_seq`.
  - service_role: all on tables and sequences.
  - anon: **no table access at all**.
- Functions: `revoke execute on all functions in schema public from public, anon, authenticated`, then:
  - anon + authenticated: `rider_session`, `rider_submit`, `leaderboard`, `is_scorer`, `is_admin`,
    `staff_role`, `current_email`, `rider_token_valid`, `is_combo`
  - authenticated only: `scorer_decide`, `scorer_add_claim`, `scorer_new_token`,
    `scorer_delete_all_claims`, `scorer_list`, `require_scorer`, `require_admin`, `admin_delete_all`,
    `admin_set_combo`
  - service_role only: `rider_photo_paths`
  - Scouter functions and tables: section 11.1.

### 4.9 Storage

- Bucket: `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('claims', 'claims', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','image/heif'])
  on conflict (id) do nothing;`
- Policies on `storage.objects`:
  - `rider_upload` FOR INSERT to anon, authenticated: `bucket_id = 'claims'`, name matches
    `^[0-9a-fA-F-]{36}/[0-9A-Za-z_-]+\.[A-Za-z0-9]{1,5}$`, and `public.rider_token_valid(split_part(name, '/', 1))`
  - `scorer_upload` FOR INSERT to authenticated: bucket `claims` and `public.is_scorer()`
  - `scorer_read_photos` FOR SELECT to authenticated: bucket `claims` and `public.is_scorer()`
- Paths: riders `<token>/<client_id>.<ext>`; scorers `scorer/<uuid>.<ext>`.
- **No rider read policy, on purpose.** Riders have no login, so a read rule could only check that a
  folder belongs to *some* rider; anyone with the anon key could then list the bucket and read every
  folder name, which is a rider token. Riders see their photos through the Edge Function instead.
- Second bucket `bonus-photos` for reference photos: **public** (same size and type limits), so the
  rider page and anything else (a printed rally book) can show a photo by its link
  (`/storage/v1/object/public/bonus-photos/<path>`). Paths `<CODE>/<uuid>.<ext>` (random, not guessable).
  Policies `admin_ref_insert` / `admin_ref_read` / `admin_ref_delete` (to authenticated, bucket
  `bonus-photos` and `public.is_admin()`): only admins upload, list or delete. Nobody else can list it.

### 4.9a Edge Function `supabase/functions/rider-photo/index.ts` (Deno)
- `POST { token, paths? }` -> `{ photos: { "<path>": "/storage/v1/object/sign/claims/...?token=..." } }`.
  OPTIONS returns CORS headers (`*`; headers `authorization, x-client-info, apikey, content-type`).
- Token must look like a UUID, else 400 with the "rider link is not valid" message.
- Service-role client (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` env, provided by Supabase) calls
  `rpc('rider_photo_paths')`; "not valid" error -> 400 with that message. If `paths` given, keep only
  owned paths that were asked for. `createSignedUrls(wanted, 3600)`; files that no longer exist are left out.
- Returns signed links **without the host** (pathname + search): inside local Supabase the function
  sees an internal address, so the page prefixes its own `SUPABASE_URL`.
- Imports `npm:@supabase/supabase-js@2.45.4`. Deployed with JWT verification off
  (`npx supabase functions deploy rider-photo --no-verify-jwt`; `[functions.rider-photo] verify_jwt = false`
  in config.toml): the rider token is the check and the anon key is public anyway.

### 4.10 `supabase/reset.sql`

Drops the six storage policies (nine with the scouter ones, section 11.1), `rider_photo_paths(uuid)`, the admin functions, the views (`claim_activity, rider_activity, claims_detail, rider_scores,
approved_effective, approved_direct`), the tables, every function with its full signature, and the `claim_status`
type, all with `if exists ... cascade`. Comment notes photos in the bucket are not deleted.

---

## 5. Web pages (`web/`)

Shared conventions:
- Every page: `<meta name="viewport" content="width=device-width, initial-scale=1">`,
  `styles.css`, one `<script type="module">` importing from `./lib.js`, calls `setupBanner()`.
- Escape all data inserted as HTML with `esc()`.
- Mobile-first; touch targets at least 46px.

### 5.1 `config.js`
```js
export const SUPABASE_URL = 'http://127.0.0.1:54321';
export const SUPABASE_ANON_KEY = '<Supabase local demo anon key>';
```
with a comment: committed values are local Supabase; anon key is public by design; the Netlify
build overwrites this file. Use the standard Supabase CLI demo anon JWT (role `anon`,
iss `supabase-demo`).

### 5.2 `lib.js` exports
- `configured`: false if URL contains `YOUR-PROJECT-REF` or key starts with `YOUR-`.
- `sb = createClient(URL, KEY, { auth: { persistSession: true, detectSessionInUrl: true } })`
- `BUCKET = 'claims'`, `REF_BUCKET = 'bonus-photos'`, `refPhotoUrl(path)` (public link, '' for none),
  `$(sel, root)`, `esc(v)` (escapes `& < > " '`)
- `fmtTime(v)`: locale string, month short, day, hour, 2-digit minute; '' for empty.
- `errorText(err)`: network errors (`Failed to fetch|NetworkError|Load failed|network`) become
  `'No signal or the server could not be reached. Your entry is kept - try again when you have coverage.'`;
  otherwise the message.
- `showMessage(el, text, kind='info')`: sets class `msg <kind>`, text, hides when empty.
- `setupBanner()`: if not configured, prepend error banner
  `'Setup needed: open web/config.js and fill in SUPABASE_URL and SUPABASE_ANON_KEY.'`
- `shrinkImage(file, maxEdge=1600, quality=0.8)`: `createImageBitmap(file, {imageOrientation:'from-image'})`,
  scale longest edge to <= 1600, canvas -> JPEG blob; returns `{blob, ext:'jpg', type:'image/jpeg', shrunk:true}`.
  On any failure (e.g. HEIC on Android) return the original file `{blob:file, ext, type, shrunk:false}`;
  `ext` is the file's own extension if it is 1-5 letters/digits, else `jpg` (the database checks the path).
  Canvas re-encoding drops photo metadata (intended for now).
- `newId()`: `crypto.randomUUID` with a `getRandomValues` fallback (plain-http testing).
- `SCOUT_BUCKET = 'scout-photos'`.
- `currentScorer()`: `{session, role, isScorer, isAdmin, isScouter}` via `sb.auth.getSession()`, `rpc('staff_role')`
  and `rpc('is_scouter')` (in parallel). A failed `is_scouter` call only means `isScouter: false`, so the
  other pages keep working if the site is deployed before the database is updated.
- `renderLogin(container, onDone, title = 'Scorer sign in')`: card with that title, email field, "Email me a link" button;
  `signInWithOtp({ email (lower), options: { emailRedirectTo: current URL without hash } })`;
  success message `Check <email> for the sign-in link. Open it on this device.`; calls `onDone` on `SIGNED_IN`.
- `remember(key, fallback)` / `keep(key, value)`: JSON in localStorage, never throws (private mode).
- `sortableTable(el, cols, opts)`: renders `<div class="table-wrap"><table class="data">` into `el`;
  returns `{ set(rows) }`. Column: `{ key, label, num, desc, value(row), cell(row), cls, nosort }`
  (`desc` = first click sorts high-to-low; `cell` returns HTML, default is the escaped value).
  Header buttons `.th-sort[data-sort]`; clicking the current column reverses it. Active header gets
  `aria-sort` (CSS draws the arrow). Blank values sort as smallest. Stable sort. Options:
  `sort {key, dir}` default, `store` (localStorage key remembering the sort), `empty` text, `rowClass(row)`.
- `navBar(active, who)`: Review (scorer.html) and Activity (activity.html) for scorers, Scout (scout.html)
  for scouters, Admin (admin.html) and Bonuses (bonuses.html) only for admins, Leader board always; "Sign out" link-button `#sign-out` aligned right when signed in.
  `wireSignOut()` signs out and reloads.

### 5.3 `index.html`
Title "Rally Scoring". Card: "Riders: use the personal link the rally staff sent you." and links to
leader board, scorer review, activity, admin, `Bonuses (admins)`, `Scouting (reference photos)`.

### 5.4 `rider.html` (most important; beginners on phones)
- `<meta name="referrer" content="no-referrer">` (the address holds the token).
- Token from `?t=`; saved to `localStorage.rally_token`; if absent, read from localStorage
  (so a home-screen icon works). Wrap storage in try/catch. No token:
  `'Open this page from your personal rider link.'`
- Header: event name (also `document.title`) and `Rider <n> - <name>`.
- **Score card** at top: big total + `pts`; line joined with ` - `:
  `N bonus(es) approved`, `N waiting for review` (pending and not counted), `includes a X% penalty`.
  Hidden if `session.score` is missing.
- If claims closed: warn message `'Claims are closed.'`
- **List view**: tabs `To get`, `Claimed`, `All`, each with a count. "Claimed" = counted, approved,
  pending, or denied. "To get" = not claimed, or denied with attempts left (so that one is in both
  tabs; the badge says it can be sent again). Grouped `All` lists it once, under `To get`.
  On `All`, checkbox "Group claimed bonuses together" shows headings `To get (n)` / `Claimed (n)`.
  Filter and group choice are remembered in `localStorage.rally_list_prefs` (default
  `{filter:'all', group:true}`). Search box filters by code or name. Empty states:
  `No bonuses match.` / `Nothing left to get - every bonus is claimed.` / `No bonuses claimed yet.`
- Each bonus row: monospace code, name, `<points> pts` (+ ` - combo`), and a badge:
  approved `Approved`; counted `Counted - all parts approved`; pending `Waiting for review`;
  denied `Denied - you can try again` or `Denied - no attempts left`.
- **Claim view** (tap a bonus): back link "<- All bonuses", code + name, `<pts> pts - X of N attempts used`,
  description, a **Show reference photo** button when the bonus has `ref_photo` (loads the public link
  on tap into `#c-ref-img`; toggles to "Hide reference photo"; load failure shows a message and resets),
  then **Your submissions** (`#c-history`, hidden when the bonus has no history): one item
  per history entry, newest first: status badge (`Approved` / `Waiting for review` / `Denied`),
  `sent <time>` plus ` by rally staff` when `by_staff`, `Reason: <reason>` for denied ones, and either
  `No photo` / `No photo (combo)` or a **Show photo** button. Tapping it calls
  `sb.functions.invoke('rider-photo', { body: { token, paths } })` once for all of that bonus's photos not
  yet loaded (button shows "Loading photo..."), stores `SUPABASE_URL + link` per path for the visit, and
  shows each photo as `.photo-preview`; a path missing from the reply shows `Photo not found.`. Errors go to
  `#c-history-msg` (function message if any, network text for fetch errors) and the button comes back.
  If an image fails to load (link expired after an hour) it returns to the button. No photo traffic
  until the rider taps. Photo input `accept="image/*"` with label "(required)" or "(not needed for a combo)",
  preview image, optional note (max 500), big "Submit bonus" button.
  Blocked (form hidden, warn shown): claims closed; already approved; combo already counted;
  out of attempts (`'You have used all attempts for this bonus. See rally staff.'`).
- **Hidden results** (admin flags): `score` null hides the score card. Status `'received'` shows a
  `Received` badge (`.badge.received`), counts as Claimed (not To get), and the bonus page shows
  `You sent this bonus already. Send it again only if rally staff ask you to.` with the form still
  available (the rider cannot tell a denied one). The success message is just `Received: <CODE>.`
- **Submit flow (retry-safe)**: choosing a photo creates a `draft = {clientId: newId(), file, uploadedPath: null}`.
  On submit: require photo unless combo (`'Add a photo first.'`); disable button;
  (1) if not yet uploaded: "Preparing photo..." -> shrink -> "Uploading photo..." -> upload to
  `<token>/<clientId>.<ext>` with `upsert:false`, treating "already exists/Duplicate" as success, then remember
  `uploadedPath`; (2) "Submitting..." -> `rpc('rider_submit', {...})` with `p_taken_at` from
  `file.lastModified`. On error keep the draft and show `errorText` (so tapping Submit again does not
  re-upload and reuses the same client id). On success: reload session, return to list, show
  `Received: <CODE>. It will show as approved once a scorer reviews it.` (or `Received: <CODE>.` when
  results are hidden).
- `online` event: `'Signal is back - you can submit now.'`
- On `visibilitychange` to visible, reload session only when the list view is showing.

### 5.5 `scorer.html`
- Not signed in -> `renderLogin`. Signed in but not scorer -> nav + `<email> is not on the scorer list. Ask the organizer to add it.`
- Heading "Review claims"; tabs `Pending (count)`, `Decided`, `Add claim`, `Rider summary`; filter box
  (digits = rider number exact, else bonus code prefix via `ilike`), debounced 300 ms; Refresh button.
- Pending: `claims_detail` where pending, oldest first. Decided: not pending, `decided_at` desc, limit 100.
  Photos via `createSignedUrls(paths, 3600)`. Empty: `Nothing waiting. Nice.` / `No decisions yet.`
- Claim card: 140px thumbnail, or
  `Combo - no photo needed` / `No photo`; code, name, points, rider number and name,
  `Submitted <time> by <who>` plus `- photo file time <time>`, note, and for decided claims a status
  badge, decider, time and reason.
- **Claim dialog** (`<dialog id="claim-dlg">`): clicking a claim photo or its bonus title (cards and
  table) opens it: code, name, points, rider, submitted time and by, note, then **Submitted photo** and
  **Reference photo** side by side (stacked under 640px; each opens full size in a new tab), or
  `No reference photo for this bonus. An admin can add one.`, decided line, and the same actions as the
  card. Deny without reason warns inside the dialog. A decision closes the dialog and refreshes.
  Auto-refresh is skipped while the dialog is open.
- Pending actions: Approve (green), reason input (placeholder says the rider sees it), Deny (red). Deny without a reason focuses the input
  and warns `'Enter a reason to deny.'`. Decided: "Revert to pending". All via `rpc('scorer_decide')`.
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
- Add claim tab: rider number, bonus select (all bonuses incl. penalties: `CODE - name (points)`),
  status select (Approve now / Add as pending), note, optional photo (shrunk, uploaded to `scorer/<uuid>.<ext>`),
  `rpc('scorer_add_claim')`. Help text: "For riders who could not submit themselves, penalties, or checkpoint entries."
- **Rider summary** tab, to print and hand to a rider: rider select (`<number> - <name>`, remembered as
  `summary_rider`) and a Print button (`window.print()`, disabled until a rider is picked; with none:
  `Pick a rider to see their claims and score.`). The sheet: `<event name> - rider summary`, rider,
  printed time, total score (`rider_scores.score`), then a table of every claim from `claims_detail`
  for that rider in the order sent (`submitted_at` ascending), penalties included: Check (a check box),
  #, Sent, Bonus (code + name), Points, Result (`Approved` / `Denied` + reason / `Pending`). Combos that
  count only because all parts are approved (`approved_effective.via_combo`) follow as
  `Counted (all parts approved)`. With pending claims: `N claim(s) is/are still pending, so this score
  may change.` Footer: `Approved points <base> [with a <p>% penalty] = <score>` and signature lines.
  Print styles (`@media print`) hide the nav, tabs, picker and heading and print black on white.

### 5.5a `activity.html`
- Same sign-in / not-scorer handling as scorer.html. `main.wide`. Heading "Activity", line
  `Updated <time> - refreshes every 30 seconds`, Refresh button; auto-refresh every 30 s when visible.
- Tiles: `<seen> / <riders>` riders opened their link; `<n> / <riders>` riders have sent a claim;
  total pending (waiting for review); last rider claim (`ago()`).
- Tabs (remembered as `activity_tab`): **Claim activity**, **Riders**, **Scorers**.
  - Claim activity: newest 300 rows of `claim_activity`; filter box (digits = rider number, else
    bonus code prefix or actor contains). Columns Time, Who (`rider 42` shown as `Rider 42`), Action
    badge, Rider, Name, Bonus, Points, Reason. Default sort Time descending.
  - Riders: `rider_activity`. Columns #, Name, Last seen, Claims, Pending, Approved, Denied, Last claim,
    Score. Rows with no `last_seen_at` get class `attention` (highlighted). Help text: highlighted riders
    have never opened their link. Default sort # ascending.
  - Scorers: `rpc('scorer_list')`. Columns Email, Role (admin / scorer), Last sign-in.
- Times show `ago()`: `never`, `just now`, `<n> min ago`, `<h> h <m> min ago` under 6 hours, else `fmtTime`;
  full time in the cell `title`. Sorts remembered as `activity_sort_feed|riders|scorers`.
- Activity is recorded by the database only: claim events (trigger), rider visits (`rider_session`),
  scorer sign-ins (Supabase Auth). Supabase's own logs are not used.

### 5.6 `admin.html`
Since section 11, the Bonuses and Combos cards, their edit dialogs and the bonus/combo CSV import are on
`bonuses.html` (11.4), and admin.html has a Scouters card (11.5). The rules below still apply on
whichever page holds them. The CSV import and edit dialog code is shared in `web/setup.js`.
- Loads PapaParse. `main.wide`. Not signed in -> `renderLogin`. Scorer but not admin -> nav +
  `The admin page is for rally admins only. You can review claims on the Review page.` Not a scorer ->
  `<email> is not on the scorer list.` The database enforces the same (RLS and `require_admin`).
- **Event** card: event name, attempts allowed (1-10), claims open checkbox, and "Rider page shows":
  **Score** (`rider_sees_score`; off also hides the public leader board) and **Approved / denied and deny reasons** (`rider_sees_status`; off:
  every submission shows as "Received"); Save updates `settings` id 1.
- **Import from CSV** card, one section per kind with file input, Import button (disabled until valid)
  and preview. Header matching is case-insensitive; first alias is the Google Sheets header:

  | Kind | Field: accepted headers | Required |
  |---|---|---|
  | riders | rider_number: `rider number`, `rider #`, `number`; name: `name`, `rider name`; email: `email` | rider_number, name |
  | bonuses | code: `bonus id`, `code`, `bonus code`; points: `points`; name: `name`, `bonus name`; description: `description`, `details` | code, points |
  | combos | combo_code: `combo id`, `combo`, `combo code`; member_code: `member bonus id`, `member`, `member code` | combo_code, member_code |

  Missing column: `Missing column: <names>. Found: <headers>`. Skip blank rows. Validation messages
  use spreadsheet row numbers (`Row <i+2>: ...`): rider number not a whole number, blank name,
  duplicate rider; bonus code format, points not a whole number, duplicate code; combo/member not an
  imported bonus (checked against the DB), combo includes itself, duplicate pair. Show up to 20 errors
  (`...and N more`) or `<n> rows look good. Click Import.`, plus an 8-row preview table.
  Normalize: emails lower case, codes upper case, bonus `sort_order` = file row order.
- Import: riders `upsert` on `rider_number` (tokens stay the same); bonuses `upsert` on `code`;
  combos delete all then insert (replaced as a whole). Result: `Imported <n> <kind>.`, then lists reload.
  Help text: import bonuses before combos.
- Lists use `sortableTable` (sorts remembered as `admin_sort_riders|bonuses|combos`). Each list card
  has its own message box; an action's result is shown after the lists reload.
- **Riders** card: "Add rider", "Download links as CSV" (PapaParse unparse -> `rider-links.csv` with
  `Rider Number, Name, Email, Link`). Columns #, Name, Email, Link (`open`, `rider.html?t=<token>`
  resolved against the page URL), Edit / New link (confirm; `scorer_new_token`) / Delete (confirm
  `Delete rider <n> <name> and all of their claims?`).
- **Bonuses** card: "Add bonus". Columns Photo (thumb linking to the full photo, or `none`), Code, Name,
  Points, Order, Description, Edit / Delete. Delete (confirm) removes the row and its photo file; a
  bonus with claims fails (FK 23503) with `Bonus <CODE> has claims, so it cannot be deleted. Delete its
  claims first (Delete -> All claims).`
- **Combos** card: "Add combo". Columns Combo, Name, Points, Bonuses in it, Edit / Delete (confirm;
  `admin_set_combo(code, [])`; the combo bonus stays).
- **Edit dialog** (`<dialog id="edit">`, one form): Save / Cancel; errors shown inside; on success it
  closes and the lists reload. Duplicate key (23505) -> `<thing> is already used.`
  - Rider: number (whole, > 0), name, email (lower case). Insert, or update by `id`.
  - Bonus: code (read-only when editing: renaming is delete + add), name, points (whole), order,
    description, reference photo file (shrunk with `shrinkImage`, uploaded to `bonus-photos/<CODE>/<uuid>.<ext>`),
    current photo with "Remove the reference photo" checkbox. The old file is deleted after the row
    saves when replaced or removed.
  - Combo: combo code (read-only when editing; datalist of bonus codes), members as codes separated by
    commas or spaces -> `rpc('admin_set_combo')`.
- **Delete** card: select All claims / All riders / All bonuses / All combos with help text for each,
  input placeholder `Type DELETE ALL <KIND>`, red `Delete all <kind>` button. Claims ->
  `scorer_delete_all_claims`, others -> `admin_delete_all`. Shows `Deleted <n> <kind>` (singular for 1).

### 5.7 `leaderboard.html`
Public. Title "Leader board". A signed-in scorer or admin also gets `navBar` (`#nav`); everyone else sees
no staff links. Table: Finish, Rider, Name, Bonuses (right), Score (right, bold), large text.
`rpc('leaderboard')`; line `Updated <time> - refreshes every 30 seconds`; refresh every 30 s when visible.
A P0001 error (board hidden) shows as an info message with the table (`#board`) hidden; other errors
show as errors.

### 5.8 `styles.css`
CSS variables with light and `prefers-color-scheme: dark` palettes (bg, card, text, muted, line,
accent, ok/warn/err + backgrounds, info-bg). `[hidden] { display:none !important }`. System font 16px.
`main` max-width 860px. Classes: `.card`, `.stack`, `.row`, `.grow`, `.muted`, `.msg` (+ `.ok/.error/.warn`),
`.badge` (+ `.approved/.pending/.denied`), `.list`, `.bonus-btn`, `.bonus-code` (monospace bold),
`.photo-preview`, `.claim` (140px grid, single column under 520px), `.nav`, `.tabs` (active = filled accent),
`.table-wrap`, `.num`, `.big-board`, `.big`, button variants `.secondary/.danger/.ok/.link`,
`.score-card`, `.score-total` (2rem), `.check`, `.group-head` (uppercase muted heading),
`table.data` (dense 0.9rem, sticky header, `td.wrap` for long text, `img.thumb` 44px, `.row-actions`),
`.th-sort` with `aria-sort` arrows, `tr.attention` (warn background), `.wide` (max-width 1280px),
`.tiles` / `.tile` (activity counters), `.view-switch`, `h3`, `.history-item` (rider submissions),
`dialog.editor` (admin edit form), `dialog.compare` + `.compare-photos` (scorer claim dialog, also the
bonuses page review cards), `button.open-claim`, `.bonus-btn.done` (scout page, dimmed), `.review-group` /
`.review-item` (bonuses page review queue).

---

## 6. Hosting and config

**`netlify.toml`**
```toml
[build]
  publish = "web"
  command = "node scripts/write-config.mjs"

[build.environment]
  SECRETS_SCAN_OMIT_KEYS = "SUPABASE_URL,SUPABASE_ANON_KEY"
```
with comments: set the two env vars in Netlify; both are public by design.

**`scripts/write-config.mjs`** (no dependencies):
- Read and trim `SUPABASE_URL`, `SUPABASE_ANON_KEY`. Missing -> exit 1 naming them.
- URL must parse with protocol http/https; else exit 1 **without echoing the value** (a pasted
  `postgresql://` string would leak the DB password). Hostname ending `supabase.com` -> exit 1
  ("dashboard address, not the project API").
- Keep only `origin` (strip pasted `/rest/v1/` etc.), warn if trimmed.
- Key containing whitespace, quotes or backslash -> exit 1. Key starting `sb_secret_`, or a JWT whose
  role is not `anon` (e.g. `service_role`) -> exit 1 (this file is public). Never echoes the URL or key;
  the trim note shows only the trimmed origin. `CONFIG_OUT` env overrides the output path (tests only).
- Write `web/config.js` with a "Generated ... Do not edit here." header. Each error includes the hint
  `Use the Project URL from Supabase -> Project Settings -> API, like https://abcd1234.supabase.co`.

**`web/serve.json`**: `{ "cleanUrls": false }` - otherwise `serve` redirects `rider.html?t=...`
to `/rider` and drops the token.

**Edge Function deploy (hosted)**: `npx supabase login`, then
`npx supabase functions deploy rider-photo --no-verify-jwt --project-ref <ref>`. Local `supabase start`
serves it at `http://127.0.0.1:54321/functions/v1/rider-photo`. Netlify is not involved.

**`supabase/config.toml`**: Supabase CLI defaults with `project_id = "snafu-rally-web"`,
`[auth] site_url = "http://localhost:8080"`, `additional_redirect_urls = ["http://localhost:8080/**", "http://127.0.0.1:8080/**"]`,
email sign-in enabled, `[functions.rider-photo] verify_jwt = false`. Local ports: API 54321, Studio 54323, Mailpit 54324.

---

## 7. Tests

### 7.1 `tests/supabase_stubs.sql`
Creates roles `anon`, `authenticated` (nologin) and `service_role` (bypassrls); schema `auth` with
`auth.jwt()` reading `current_setting('request.jwt.claims', true)` as jsonb (default `{}`); schema
`storage` with `buckets` and `objects` (RLS enabled), `storage.foldername(name)`;
`auth.users (id, email, last_sign_in_at)` for `scorer_list`; grants mirroring
Supabase defaults: schema usage, select/insert on storage.objects, default execute on functions for
anon/authenticated, **no default table grants** (schema.sql must grant itself).

### 7.2 `tests/schema.test.mjs` (PGlite)
Load stubs then the real `supabase/schema.sql`. Helpers switch role with `set role` and set
`request.jwt.claims` for admin / scorer / non-scorer emails. Note: use `select * from fn()`, not
`select (fn()).*` (the latter calls fn once per column). Tests:
1. bonus code format is enforced
2. anon key alone cannot read tables
3. table grants: admins can do what the admin page does; non-scorers see nothing
4. rider session lists bonuses but hides penalties
5. rider submit rules (unknown code, penalty code, photo required, wrong photo folder, retries by
   client id, max attempts, already approved)
6. photo uploads only into a real rider folder
7. only scorers can decide; status rules and audit (no approved->denied, revert, evidence locked,
   events logged)
8. scoring: combos auto-count and penalties scale the score
9. activity: rider last seen (updated when stale, not rewritten within a minute), claim feed, rider
   summary, scorer sign-ins (case-insensitive match; non-scorer and anon refused)
10. closing claims and scorer reset
11. rider sees own submission history; photo lookup is for the Edge Function only (history newest
    first with staff flag and reason; `rider_photo_paths` only this rider's paths, refused for anon and
    scorers; anon cannot list storage)
12. admin can hide the score and the results from riders; the database does the hiding (score null,
    every status `received`, no reasons, no `counted`, no result words anywhere in the JSON; the
    already-approved refusal does not say approved; scorers cannot change the flags; the leader board
    is refused for anon and non-scorers while scores are hidden, still works for scorers, and comes
    back when only results are hidden)
13. scorers review; only admins change the event setup (`staff_role`; scorers read setup but writes
    are refused or touch no rows; admin functions refused; scorers still add and decide claims)
14. admin: edit a combo, reference photos, delete everything (`admin_set_combo` checks and
    normalizing; `ref_photo` in rider_session and `bonus_ref_photo` in claims_detail; only admins upload
    to or list `bonus-photos`; `admin_delete_all` phrases and what each deletes or keeps)
15. existing scorers become admins when the admin column is first added (and a re-run does not promote
    later scorers)
16. reset.sql removes everything, both enums included (then schema.sql reloads cleanly)
17-18. scouters (section 11.6)

### 7.3 `tests/web.test.mjs` (Playwright Chromium)
- If `tmp/supabase.esm.js` is missing, bundle it:
  `npx esbuild node_modules/@supabase/supabase-js/dist/module/index.js --bundle --format=esm --platform=browser --outfile=tmp/supabase.esm.js`.
- Route `https://cdn.jsdelivr.net/**` to that bundle and `https://cdnjs.cloudflare.com/**` to
  `node_modules/papaparse/papaparse.min.js`. Serve `web/` at `http://app.test/` with a fake `config.js`
  pointing at `https://test.supabase.co`. Fake API by routing `https://test.supabase.co/**` with
  "METHOD /path" prefix handlers (longest match wins), CORS headers incl. `content-range`, and a
  recorded call list. Fail the test on page errors.
- Tests:
  1. rider: submit with photo, survives a dropped connection without re-uploading
  2. rider: combo can be sent without a photo; approved bonus is blocked; bad link explains itself
  3. rider: score at the top; claimed bonuses grouped, filtered and remembered
  4. rider: sees past submissions with the reason, and their photo on tap (one function call, missing
     photo says so, no photo traffic before the tap)
  5. rider: photo viewer explains a failure and lets the rider retry
  6. scorer: sees pending claim with photo, deny needs a reason, approve calls the API
  7. scorer: table view is sortable, decides from the row, and is remembered
  8. activity: tiles, claim feed, riders never seen, scorer sign-ins
  9. scorer: signed-out user gets the email login; non-scorer is told so
  10. admin: CSV import validates, then upserts riders with the sheet column names (riders on admin.html;
      bonus import validates and upserts on bonuses.html)
  11. leader board renders scores (no staff links for the public; a signed-in scorer gets them; when
      hidden, an info message and no table)
  12. rider: reference photo shows on tap
  13. scorer: claim dialog shows the submitted and reference photos and decides from there
  14. admin page is for admins only
  15. admin: edit riders and scouters; delete all (bonus and combo editing: section 11.6)
  16. rider: admin can hide the score and results; then the page says only "Received"
  17. admin: rider page flags load and save
  18. scorer: printable rider summary lists claims in the order sent, with the score (check boxes,
      auto-counted combo row, print media hides the controls, rider choice remembered)
  Scorer tests also check the nav has no Admin link for a plain scorer.

Section 11.6 lists the scouter and bonuses page tests (28 browser tests in all).

### 7.4 `tests/security.test.mjs`
Own PGlite database (stubs + schema) with roles anon, stranger (signed in, not a scorer), scorer, admin;
riders 1 and 2. Browser parts use `tests/browser.mjs`. Tests:
- Catalog: functions callable by anon / authenticated equal fixed allowlists (extension functions
  skipped); every security definer function sets `search_path`; every table has RLS; every view has
  `security_invoker=true`; table privileges equal a fixed map for authenticated and nothing for anon (no
  TRUNCATE anywhere; a new table or view fails until listed); public policies only to authenticated;
  storage policies and bucket privacy exactly as expected.
- anon: no read/write on any table or view; no scorer/admin/internal function, even with an admin email
  in the JWT claims.
- stranger: zero rows everywhere, writes refused or touch nothing, scorer and admin functions refused.
- scorer: cannot change `scorers` (no self-promotion; admins cannot either from the pages), cannot change
  the event setup or call admin functions.
- scorer and admin: no direct insert/update/delete/truncate on claims or claim_events; decisions are
  logged with the signed-in email.
- riders: other rider's photo, `..` paths, sub folders, `scorer/` refused; reused submission id refused
  without revealing the claim; rider_session holds nothing of another rider, no emails, no penalties;
  leaderboard columns fixed; bad / old tokens refused, new link kills the old; SQL-like codes are just
  unknown codes; penalties not claimable; note and reason length limits.
- storage: rider uploads only `<own token>/<name>.<ext>`; reference photos only by admins; anon,
  strangers and scorers cannot list rider folders (tokens) or reference photos.
- files: no committed JWT other than role anon, no `sb_secret_`, no database password; pages load only
  the two pinned CDN scripts; no inline `on...=` handlers; rider page has the no-referrer meta.
- config script: refuses service_role and `sb_secret_` keys without echoing them; never prints a password
  from a URL; accepts anon and publishable keys.
- pages: a hostile string (`"'><img src=x onerror=...><script>...`) as event name, names, notes, reasons,
  emails, actions and error messages renders as text on rider, review (cards, table, dialog, add form, rider summary),
  activity, admin (lists, scouters and edit fields), bonuses (review cards, decided list, bonus edit),
  scout (history, leader board, error messages) and leader board pages; nothing runs.

All tests must pass with `npm test` before the work is called done.

---

## 8. Sample data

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

## 9. Out of scope (do not build)

- Location check against bonus coordinates. (Planned approach when resumed: capture device GPS at
  photo time in the app, since EXIF GPS is unreliable from mobile browsers; compute distance in the
  DB; flag for the scorer instead of auto-denying.)
- Offline queue that sends automatically later (today the entry stays on screen; tap Submit again).
- Printable QR codes for rider packets.
- Bonus availability windows / time checks.
- Combos of combos (one level only).
- Migrations (schema.sql is the source of truth; if migrations are added, point the DB tests at them).

---

## 10. Done when

1. `npm install && npm run test:setup && npm test` passes all 68 tests (18 schema, 28 browser, 22 security).
2. Pasting `schema.sql` into a fresh Supabase project runs without errors, and running it twice is harmless.
3. Following README setup with the `samples/` CSVs, a rider can submit from a phone, a scorer can
   approve, and the leader board shows the score (ABCD + WXYZ approved = 175 with combo ARSN).

---

## 11. Scouters and the Bonuses page

Before the rally, volunteers called **scouters** visit each bonus location and take the reference
photo that riders and scorers compare against. A scouter's photo is only a **candidate** until an
admin approves it. On approval it becomes the bonus reference photo (`bonuses.ref_photo_path`), and
the bonus closes on every scouter's page. Bonus setup also moves off `admin.html` to a new admins-only
`bonuses.html`, which holds the review queue for scouter photos.

Decisions:
- Scouters sign in with the same emailed link as scorers. Admins add them on the admin page (no SQL).
- Only admins approve or reject candidates (only admins change bonuses today).
- A bonus **needs a reference photo** exactly when `points >= 0`, it is not a combo, and
  `ref_photo_path is null`. No separate "done" flag exists. If an admin removes a reference photo, the
  bonus opens for scouting again.
- Unapproved photos stay private: scouters upload to a **private** bucket `scout-photos` at
  `<CODE>/<uuid>.<ext>`. Only admins and the scouter who sent a photo can read it (signed links).
  Approving **copies** the file into the public `bonus-photos` bucket (`<CODE>/<uuid>.<ext>`, as an
  admin upload would) and points `bonuses.ref_photo_path` at the copy. The page does the copy (download,
  then upload) because SQL cannot copy files; the database checks the copy exists before it saves.
  The private original stays as the record of what the scouter sent.
- Scouter pages learn about other scouters' approvals by polling every 30 s and on returning to the
  page. Supabase Realtime is not used (it needs extra setup, and polling is fine for a handful of
  scouters). The database refuses a photo for a bonus that is already done, so a stale page cannot
  sneak one in.
- Someone can be a scorer and a scouter at the same time; the two lists are independent.

### 11.1 Database additions (`schema.sql`)

**scouters**
- `email text primary key check (email = lower(email))`
- `name text not null check (length(trim(name)) > 0)`
- `created_at timestamptz not null default now()`

**ref_status** enum: `'pending', 'approved', 'rejected', 'closed'` (created in a `do` block like
`claim_status`). `closed` = no longer needed: another photo became the reference photo, or this
approved photo was later replaced or removed.

**ref_candidates** (one row per scouter photo)
- `id uuid primary key default gen_random_uuid()`
- `client_id uuid unique` (set by the phone; retry-safe like claims)
- `bonus_code text not null references bonuses(code) on update cascade on delete cascade`
- `photo_path text not null` (object path in the private `scout-photos` bucket)
- `ref_path text` (the public copy in `bonus-photos`, set when approved)
- `note text check (length(note) <= 500)`
- `taken_at timestamptz` (photo file time reported by the phone)
- `submitted_by text not null` (scouter email), `submitted_at timestamptz not null default now()`
- `status ref_status not null default 'pending'`
- `decided_by text`, `decided_at timestamptz`, `reason text check (length(reason) <= 500)`
- Indexes: `ref_candidates_bonus_idx (bonus_code, status)`; unique partial
  `ref_candidates_one_pending on ref_candidates (bonus_code, submitted_by) where status = 'pending'`
  (one waiting photo per scouter per bonus).

**Helpers**: `is_scouter()` (security definer, `search_path = public`; email in `scouters`) and
`require_scouter()` (raises `'Not authorized. Your email is not on the scouter list.'`, errcode
`42501`). `staff_role()` does not change.

**Trigger** `bonuses_ref_photo_changed` (AFTER UPDATE OF `ref_photo_path` on bonuses, security
definer), when the path actually changed:
- Approved candidates for that bonus whose `ref_path` is distinct from the new path become `closed`.
- When the new path is not null, pending candidates for that bonus become `closed` with reason
  `'Another photo was chosen as the reference photo.'`.
- `decided_by = coalesce(current_email(), 'system')`, `decided_at = now()` on rows it closes.
This one rule covers both an approved scouter photo and an admin uploading a photo on the bonus edit
form. Removing a photo leaves pending candidates pending (they are wanted again).

**Scouter functions** (security definer, `require_scouter()` first, authenticated only):

`scout_session() returns json`:
```
{ event_name,
  me: { email, name },
  bonuses: [ { code, name, points, description,
               done,          // ref_photo_path is not null
               ref_photo,     // ref_photo_path when done, else null
               waiting,       // pending candidates for this bonus from anyone
               mine: [ { status, submitted_at, photo_path, reason } ] } ] }   // this scouter's, newest first
```
Bonuses: only `points >= 0` and not combos, ordered `sort_order nulls last, code`. Other scouters'
photos and emails are never included, only the `waiting` count.

`scout_submit(p_client_id uuid, p_bonus_code text, p_photo_path text, p_note text default null,
p_taken_at timestamptz default null) returns json`. In order:
1. If `p_client_id` exists: another scouter's -> `'Duplicate submission id.'`; own -> return
   `{candidate_id, status, duplicate: true}`.
2. Code (upper/trim) unknown -> `'Unknown bonus code %.'`; penalty or combo ->
   `'Bonus % does not need a reference photo.'`
3. Bonus already has a reference photo ->
   `'Bonus % already has an approved reference photo. Thanks - pick another one.'`
4. Path not exactly `<CODE>/<name>.<ext>` for this code (name `[0-9A-Za-z_-]+`, ext 1-5
   letters/digits) -> `'Photo is not in the folder for bonus %.'`
5. This scouter already has a pending photo for it ->
   `'Your photo for % is already waiting for review.'`
6. Insert (`note = nullif(trim(p_note), '')`, `submitted_by = current_email()`); return
   `{candidate_id, status: 'pending', duplicate: false}`.

**Admin and shared functions** (security definer; `require_admin()` first unless noted):
- `admin_decide_ref(p_candidate_id uuid, p_approve boolean, p_reason text default null,
  p_ref_path text default null) returns json`.
  Not found -> `'Photo not found.'`; not pending -> `'This photo was already decided.'`; reject with
  a blank reason -> `'Enter a reason to reject.'` (the scouter sees it). Reject: status `rejected`.
  Approve: `p_ref_path` must be `<CODE>/<name>.<ext>` for the candidate's bonus and exist in
  `bonus-photos` (`storage.objects`), else `'Copy the photo to the reference photos first.'`. Then the
  candidate becomes `approved` with `ref_path = p_ref_path`, and `bonuses.ref_photo_path = p_ref_path`
  (the trigger closes the rest). Returns `{status, old_path}`, where `old_path` is the replaced
  reference photo (null if none), so the page can delete that file.
- `scout_owns_photo(p_path text) returns boolean` (no admin check; helper for the storage read rule):
  a candidate with that `photo_path` was sent by `current_email()`.
- `admin_scouter_list() returns table (email text, name text, last_sign_in_at timestamptz, sent
  bigint, approved bigint)`: every scouter with the latest `auth.users.last_sign_in_at` (matched
  case-insensitively) and candidate counts (`approved` = photos with `ref_path` set, so one approved and
  later replaced still counts), ordered by name.
- `scout_leaderboard() returns table (finish bigint, name text, approved bigint, sent bigint)` (scouters
  **or** admins; others get the scouter-list refusal): every scouter, `approved` counted as above,
  `finish = rank() over (order by approved desc)`, ordered by finish then name. Names only, no emails.
  This is the scouter board; it has nothing to do with the rider `leaderboard()`.

The decided fields on the row are the audit for candidates (no events table). There is no revert: to
undo an approval, remove or replace the photo on the bonus edit form, and the bonus reopens or changes.

**RLS and grants**
- RLS on both new tables. `scouters`: `admin_all` (FOR ALL, `is_admin()`). `ref_candidates`:
  `admin_read` (FOR SELECT, `is_admin()`); no write policies (changes only through functions).
  Scouters get no table access at all; everything they see comes through `scout_session`.
- authenticated: select/insert/update/delete on `scouters`; select on `ref_candidates`.
- Functions: anon + authenticated: `is_scouter`, `scout_owns_photo`. Authenticated only:
  `require_scouter`, `scout_session`, `scout_submit`, `scout_leaderboard`, `admin_decide_ref`,
  `admin_scouter_list`.

**Storage**: private bucket `scout-photos` (same size and type limits as `claims`). Policies on
`storage.objects`:
- `scouter_upload` FOR INSERT to authenticated: bucket `scout-photos`, name matches
  `^([A-Z]{4}|[A-Z]{3}[0-9])/[0-9A-Za-z_-]+\.[A-Za-z0-9]{1,5}$`, and `public.is_scouter()`.
- `scouter_read_own` FOR SELECT to authenticated: bucket `scout-photos` and
  `public.scout_owns_photo(name)` (a scouter sees only files they sent, so listing shows nothing else).
- `admin_scout_read` FOR SELECT to authenticated: bucket `scout-photos` and `public.is_admin()`.
No update or delete rule, so nobody overwrites a scouter's file. The `bonus-photos` policies stay
as they are (admins upload the approved copy).

**reset.sql** also drops the three new storage policies, the trigger, the new functions,
`ref_candidates`, `scouters` and `ref_status`. `admin_delete_all('bonuses', ...)` and deleting one bonus remove its
candidates (cascade); the files stay in storage as before.

### 11.2 Shared page changes
- `lib.js`: `currentScorer()` also calls `rpc('is_scouter')` (in parallel with `staff_role`) and adds
  `isScouter`. `renderLogin(container, onDone, title = 'Scorer sign in')` takes the card title.
- `navBar`: `Scout` (scout.html) for scouters; for admins `Admin` and a new `Bonuses` (bonuses.html).
  Someone who is a scouter but not a scorer gets no rider `Leader board` link (their board is on the
  scout page).
- `index.html`: add links to scout and bonuses pages.

### 11.3 `scout.html` (scouters; phones)
- Not signed in -> `renderLogin(..., 'Scouter sign in')`. Signed in but not a scouter -> nav +
  `<email> is not on the scouter list. Ask a rally admin to add it.`
- Header: event name and `Scouting - <name>`. Progress line `<done> of <total> bonuses have a
  reference photo.`
- **List view**: tabs `Needed (n)` (default), `Done (n)` and `Leader board`, search by code or name, tab
  remembered as `scout_tab`. Each bonus row: code, name, points and a badge:
  - Needed: `Your photo is waiting for review` (own pending); `Rejected - send another` (latest own
    is rejected); `<n> photo(s) from other scouters waiting` (waiting from others only, so the scouter
    can choose another bonus); otherwise no badge.
  - Done: `Done` badge, row dimmed (`.bonus-btn.done`). Opening one shows the approved photo and
    the done message, with no form.
  - Empty: `Every bonus has a reference photo. Thank you!` / `No bonuses are done yet.` /
    `No bonuses match.`
- **Leader board** tab (search box and bonus list hidden): `rpc('scout_leaderboard')` loaded when the
  tab opens and on each reload while it is open (not before); table Place, Scouter, Approved (bold),
  Sent, the signed-in scouter's row highlighted (`tr.attention`, matched by name); help text says one
  point per approved photo and that this is not the rider leader board; empty `No scouters yet.`
- **Bonus view** (tap): back link, code, name, points, description, the approved photo when done,
  **Your photos** (own history: status badge, sent time, `Reason: <reason>` for rejected/closed, the
  photo via `createSignedUrls` from `scout-photos`, 1 hour), then the form: photo input `accept="image/*"` (required), optional
  note (max 500), big `Send photo` button. The form is hidden with a message when the bonus is done
  (`This bonus already has a reference photo.`) or own photo is pending (`Your photo is waiting for review.`).
- **Submit flow**: same retry-safe pattern as the rider page: a draft with `clientId = newId()`;
  shrink with `shrinkImage`; upload to `scout-photos` at `<CODE>/<clientId>.<ext>` with
  `upsert:false` (already exists = success); `rpc('scout_submit', ...)` with `p_taken_at` from
  `file.lastModified`. On error keep the draft and show `errorText`. On success: reload, back to the
  list, `Sent: <CODE>. An admin will review it.` If the reply says the bonus already has a photo,
  show that message, reload, and drop the draft.
- **Staying current**: reload `scout_session` every 30 s while visible and no photo is chosen but
  unsent (so a half-filled form is never disturbed), on `visibilitychange` to visible, and after each
  submit. A reload keeps the open bonus view (and any draft). A bonus another scouter got approved moves
  to Done within 30 s; if it is open in the bonus view, the form is replaced by the done message.
  Own photo links are signed once per visit.

### 11.4 `bonuses.html` (admins only)
- Same sign-in / not-admin handling as admin.html (with `Bonuses` in the messages). Loads PapaParse.
  `main.wide`.
- Tabs (remembered as `bonuses_tab`, `role="tab"`): **Photos to review (n)**, **Bonuses**, **Combos**,
  **Import**. Under the heading on every tab: `<done> of <total> bonuses have a reference photo.`
- **Photos to review**: pending `ref_candidates` joined to bonuses and scouters, oldest first. Each
  card: code, name, description, **Scouter photo** and **Current reference photo** side by side (the
  `compare` layout; `None yet` when there is none), scouter name and email, sent time, photo file time,
  note, then Approve (green), reason input (placeholder says the scouter sees it), Reject (red). A
  Refresh button reloads the queue. Results: `Approved the photo for <CODE>.` / `Rejected a photo for <CODE>.`
  Scouter photos load as signed links (`scout-photos`, 1 hour).
  Approving when a reference photo exists asks `Replace the current reference photo for <CODE>?`.
  Approve = download the scouter file, upload it to `bonus-photos/<CODE>/<uuid>.<ext>`, then
  `admin_decide_ref(id, true, null, <that path>)`; if the call fails, the copy is deleted again and the
  error shows on that photo. After
  approve the page deletes `old_path` from `bonus-photos`. Reject without a reason focuses the input
  and warns. Several photos for one bonus are grouped under that bonus, so the admin picks the best
  one and the others close themselves. Checkbox `Show decided photos (latest 100)` shows a table:
  Decided, Status (`Approved` / `Rejected` / `Closed`), Bonus, Scouter, Decided by, Reason. Auto-refresh every 30 s while visible, skipped while a reason
  input has text or focus. Empty: `No scouter photos waiting.`
- **Bonuses**: the Bonuses card moved from admin.html, plus a **Photo status** column (`Approved` with
  thumb / `<n> waiting` / `Needed` / `not needed` for combos and penalties), a `Needs a photo only`
  checkbox filter. Edit dialog unchanged (direct admin upload still
  works and closes pending candidates through the trigger).
- **Downloading reference photos** (Bonuses tab): `Download all reference photos (.zip)` button, and a
  `Download` link next to each approved photo in the Photo status column. Help text:
  `Downloaded photos are named by bonus code, in lower case (ABCD -> abcd.jpg).`
  - Names (`bonusFileName` in setup.js): the bonus code in lower case (codes are unique letters and
    digits, so names never clash). Extension from the stored path (`jpg` if none).
  - Files come from `sb.storage.from('bonus-photos').download(path)`. One photo is saved at once. The
    zip (`reference-photos.zip`) is built in the page by `makeZip` (setup.js): stored, not compressed
    (photos are already compressed), so no zip library is needed. It holds every bonus that has a photo,
    plus `not-included.txt` listing photo-needing bonuses with no photo yet and any that failed to
    download (CRLF lines). Progress `Downloading photo <i> of <n>...`; result
    `Zipped <n> photo(s).` plus `<m> bonus(es) has/have no photo yet (listed in not-included.txt).` and
    `Could not download: <codes>.` (warn) when any failed. None with a photo:
    `No bonus has a reference photo yet.`
- **Combos**: the Combos card moved from admin.html, unchanged.
- **Import**: the bonus and combo CSV sections moved from admin.html, unchanged.
- Sorts remembered as before (`admin_sort_bonuses|combos`) plus `bonuses_sort_decided`.

### 11.5 `admin.html` changes
- Keeps Event, rider CSV import, Riders, and Delete. Bonuses, Combos and the bonus/combo import move
  to bonuses.html; a line under the heading links there.
- New **Scouters** card: "Add scouter" (email, lower case; name) through the edit dialog. Columns
  Email, Name, Last sign-in (`ago()` style, `never`), Photos sent, Approved, Edit (name only; the email
  is read-only) / Delete (confirm `Remove scouter <email>? Their photos stay.`). Data from
  `rpc('admin_scouter_list')`; sort remembered as `admin_sort_scouters`. Duplicate email
  -> `<email> is already used.` Help text: scouters sign in with an emailed link on the phone they
  will use, and see only the scout page.

### 11.6 Tests
- Schema (PGlite): (a) scouters: `scout_session` lists only photo-needing bonuses with `done`, `waiting`
  and own history, never other scouters' emails or photos; `scout_submit` rules in order (retry by
  client id, unknown / penalty / combo, already done, wrong folder, one pending each); non-scouters,
  scorers and anon refused. (b) review: only admins decide; reject needs a reason; approve sets
  `ref_photo_path` to the copy (refused when the copy is missing or in another bonus folder), returns
  `old_path`, and closes other pending candidates; an admin upload on the
  bonus closes pending ones; removing the photo reopens the bonus and closes the approved candidate but
  not pending ones; the scouter leader board counts approved photos (also replaced ones), names only,
  refused for scorers and anon; deleting a bonus removes its candidates; reset.sql drops everything new.
- Web (Playwright): (a) scout: needed / done tabs and badges, own history with reason and signed photo,
  send with retry after a dropped connection (one upload, same client id); (b) scout: a send refused
  because the bonus is done returns to the list; the 30 s check moves a bonus approved elsewhere to
  Done; (c) scout: leader board loads only when opened, ranks by approved, highlights me, tab
  remembered; (d) scout: sign-in title, not-a-scouter message, Bonuses page refuses scorers; (e) bonuses page:
  review card shows both photos and the scouter, decided list, reject needs a reason, approve confirms
  the replace, downloads the private photo, uploads the copy, decides with its path and deletes the old
  file; (f) a failed approval deletes the copy; (g) bonuses page edit / combos / photo status column and
  filter, bonus CSV import; (h) download file names are the code in lower case, extension from the
  path; (i) zip holds every photo under its bonus code with correct
  checksums plus not-included.txt, and a single download has the same name; (j) a failed photo is listed
  and the rest still zip; (k) admin: scouters card add (duplicate explained) / list / delete, moved
  cards gone from admin.html; nav shows Scout / Bonuses only to the right people, and no rider leader board
  link for a scouter-only person.
- Security: allowlists gain the new functions and tables; a scouter has zero rows in every table
  and view, cannot call scorer or admin functions, cannot upload outside `scout-photos/<CODE>/`, reads
  only their own scouter photos (not another scouter's, not rider photos), cannot list `bonus-photos`,
  and cannot overwrite or delete a file; anon and scorers cannot read `scout-photos`; a scorer who is not a scouter cannot use
  `scout_*`; the scouter leader board has only finish, name, approved, sent (no emails); hostile text as
  scouter name, note and reason renders as text on scout, bonuses and admin pages.

### 11.7 Not built
- Capturing device GPS with the scouter photo. This fits the tabled location check well (section 9):
  the approved photo could set the bonus coordinates. Plan it separately.
- Scouters taking photos for combos or penalties.
- Live push updates (Realtime); polling is enough.
