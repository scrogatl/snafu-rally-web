# snafu-rally-web

Bonus claims and scoring for the SNAFU rally. Riders send photos from a personal link on their
phone, scorers approve or deny them in a browser, and the server enforces the rules and works out
the leader board. It runs on Cloudflare: one Worker, a D1 database, an R2 photo bucket, and
Cloudflare Access for staff sign-in.

- Running a rally (for admins): [docs/admin-guide.md](docs/admin-guide.md)
- Full design and rules: [SPEC.md](SPEC.md)
- Notes for later: [TODO.md](TODO.md)

| Page | Who | What |
|---|---|---|
| `/` | Anyone | Landing page: what riders do, the leader board, links to the staff pages. A missing page or a page error comes back here with a message. |
| `rider.html?t=<token>` | Rider | Bonus list (with a map link when a bonus has a location), score, send a photo. No sign-in; the link is the key. |
| `staff/` | Staff | Staff menu: the rally picture and links to the staff pages (Access often brings you back here after sign-in). |
| `staff/scorer.html` | Scorer | Approve or deny claims (cards or a sortable table), compare with the reference photo, add claims and penalties, print a rider summary. |
| `staff/activity.html` | Scorer | Claim feed, which riders have opened their link, staff last seen. |
| `staff/admin.html` | Admin | Event settings, rider CSV import, riders and their links, scouters, delete all. |
| `staff/bonuses.html` | Admin | Pick each bonus's reference photo from its photo pool; bonuses (with an optional location), combos and reference photos; bonus and combo import; upload many bonus photos at once (named by bonus code); download reference photos (one, or all as a zip). |
| `staff/scout.html` | Scouter | Before the rally: send photos of each bonus into its photo pool (up to a set number per bonus), see the pool, map link; scouter leader board. |
| `leaderboard.html` | Anyone | Live ranking (the admin can make it staff only; separate from riders seeing their own score). |

There are no secrets in this app. The Worker reaches the database and bucket through bindings, and
staff sign-in tokens are checked against Cloudflare's public keys. The production database id,
Access team domain and AUD tag only name things, but they are still kept out of this public repo:
`wrangler.jsonc` holds `REPLACE-WITH` placeholders, and the real values live in `deploy.env` on your
computer (or in Workers Builds variables), which is never committed.

## Setup (once, about 30 minutes)

You need a Cloudflare account, a domain on Cloudflare (bought through Cloudflare Registrar, or with
its DNS moved to Cloudflare), Node 22.19 or later (Wrangler needs it; `.nvmrc` says 24, so with nvm run `nvm use`), and this repository on your computer. The examples
use the host name `app.snafurally.com`; use your own.

**1. Install and sign in**
```bash
npm install
```
```bash
npx wrangler login
```

**2. Database and photo bucket**
```bash
npx wrangler d1 create snafu-rally
```
```bash
npx wrangler r2 bucket create snafu-rally-photos
```
If Wrangler asks whether to add the new database or bucket to `wrangler.jsonc`, answer **No**: it
would add a second entry with the wrong binding name. Keep the database id that the first command
prints for step 4.

**3. Staff sign-in (Cloudflare Access)**

In the Cloudflare dashboard, open **Zero Trust** (the free plan covers up to 50 people).
1. Pick a team name when Zero Trust first asks. Your team domain is then
   `<team>.cloudflareaccess.com`. To see it later: Settings -> Team name and domain.
2. Integrations -> Identity providers -> Add new identity provider -> **One-time PIN** (Cloudflare
   emails a code; no mail server of ours). New accounts no longer get One-time PIN by default, so
   add it. Add **Google** the same way if you like; it first needs an OAuth client in Google Cloud
   with redirect URI `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`.
3. Access controls -> Policies -> Add a policy. Name `SNAFU staff`, Action **Allow**, rule Include
   **Everyone**. Anyone can then sign in with their email, but the app gives them nothing unless
   they are on the scorer or scouter list, so adding a scouter on the admin page is all it takes.
   (Cloudflare warns about Allow + Everyone; here it is on purpose. To lock it down further, Include
   **Emails** with a list instead; then every new staff email must be added there as well.)
4. Access controls -> Applications -> Create new application -> **Self-hosted and private** -> Add
   public hostname. Name `SNAFU staff`, two destinations: pick the domain and type the path after
   it, `app.snafurally.com/staff` and `app.snafurally.com/api/staff`. Session Duration 1 week. Under
   Access policies pick the `SNAFU staff` policy from step 3. Create.
5. Access controls -> Applications -> Edit on `SNAFU staff` -> Additional settings: copy the
   **Application Audience (AUD) Tag**.

**4. Fill in `deploy.env`.** Create a file named `deploy.env` in the repository folder (it is in
`.gitignore`, so it is never committed) with your three values:
```
RALLY_D1_DATABASE_ID=<the database id from step 2>
RALLY_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com
RALLY_ACCESS_AUD=<the AUD tag from step 3>
```
`wrangler.jsonc` itself keeps its `REPLACE-WITH` placeholders; do not put the values there. The host
name is in `wrangler.jsonc` (`routes[0].pattern`, for example `app.snafurally.com`); change it there
if yours is different.

Check it:
```bash
npm run check
```
It fills the placeholders from `deploy.env` into `wrangler.deploy.jsonc` (also never committed) and
says `Config looks ready to deploy.`, or names the value that is missing or looks wrong.

**5. Deploy**
```bash
npm run deploy
```
This runs the check, applies any new database migrations and deploys the Worker, all with
`wrangler.deploy.jsonc`. Each deploy is labelled with the git commit (branch, short id and subject,
and "plus uncommitted changes" if you had any), so the Worker's **Deployments** tab in the Cloudflare
dashboard shows which commit is live. Commit before deploying to keep that label exact. Running it again is harmless: migrations already applied are skipped.

**6. Add the first admin.** The first admin is added with SQL (nobody can make themselves a scorer
from the pages). After that, admins add more scorers and admins on the admin page. Use a lower case
email; `1` makes an admin:
```bash
npx wrangler d1 execute snafu-rally --remote -c wrangler.deploy.jsonc --command "insert into scorers (email, is_admin) values ('you@example.com', 1)"
```
Every Wrangler command on the real database needs `-c wrangler.deploy.jsonc` (run `npm run check`
first if the file is missing): `wrangler.jsonc` only has the placeholder id.
The D1 console in the Cloudflare dashboard works too. The same command is the way back in if every
admin is ever lost (the app refuses to remove the last admin, but SQL can still change anything).

**Deploying from GitHub instead (Workers Builds).** In the Cloudflare dashboard, connect the Worker
to the GitHub repo, set the deploy command to `npm run deploy`, and add the three `RALLY_...` values
as build variables in the Worker's build settings. Build only from `main`: preview
builds would share the production database and bucket.

**7. Try it.** Open `https://app.snafurally.com/staff/admin.html`, sign in with your email, and follow
the [admin guide](docs/admin-guide.md): import the files in `samples/`, open a rider link on your phone,
send a bonus, approve it on the Review page and look at the leader board.

**Optional: deploy from GitHub.** Workers & Pages -> the `snafu-rally` Worker -> Settings -> Builds ->
connect this repository, production branch `main`, deploy command `npm run deploy`. **Turn off builds
for other branches**: a preview build would use the production database and bucket.

## Cost

| When | Plan | Cost |
|---|---|---|
| Between rallies | Workers Free | $0. Nothing pauses or needs setting up again. |
| Rally month | Workers Paid | $5 for the month. No daily limits (a free account that hits one stops working until midnight UTC), and a 30-day database restore window instead of 7. |
| Domain | Cloudflare Registrar | about $10 a year |
| Staff sign-in | Zero Trust Free | $0 for up to 50 people |

Switch plans under Workers & Pages -> Plans. R2's free storage (10 GB) holds many rallies of photos.

## Backups

- **Restore to a past minute:** D1 keeps 7 days of history (30 on Workers Paid):
  `npx wrangler d1 time-travel restore snafu-rally -c wrangler.deploy.jsonc --timestamp=<ISO time>`
- **Keep a copy after a rally:** `npm run export` saves the whole database as
  `backups/snafu-rally-<date and time>.sql` (the `backups/` folder is not committed).
- Photos stay in the R2 bucket until someone deletes them. The Bonuses page downloads all reference
  photos as a zip.

## Changing the database

The schema is in `migrations/`. Never edit a migration that has been applied; add the next numbered
file (`0002_...sql`) instead. `npm run deploy` applies new ones to production, and `npm run dev`
applies them locally.

## Development

```bash
npm install
```
```bash
npm run test:setup
```
```bash
npm run dev
```
`npm run test:setup` installs Chromium for the browser tests (once). `npm run dev` serves the app at
http://localhost:8787 with a local database and bucket in `.wrangler/`. Load test data (an admin
`admin@example.com`, a scorer, a scouter, two riders and a few bonuses):
```bash
npx wrangler d1 execute snafu-rally --local --env dev --file tests/seed.sql
```
Staff pages need a sign-in: on `localhost` the home page shows a **Dev sign-in** box. Type a staff
email from the seed (for example `admin@example.com`). Dev sign-in works only on `localhost` and only
with the `env.dev` config; `npm run check` refuses to deploy with it turned on.

Rider links from the seed: `http://localhost:8787/rider.html?t=11111111-1111-4111-8111-111111111111`
(rider 1) and the same with `2222...` (rider 2).

Tests:
```bash
npm run test:quick
```
```bash
npm test
```
- `npm run test:quick` (about 1.5 minutes): the Worker tests, the file checks and the six browser
  tests named `smoke: ...` (landing page, rider send, a failed send sent again, scorer approve, staff
  sign-in, hostile text). Use it while working.
- `npm test` (about 4 minutes): everything below. Run it before a commit or a deploy.
- `npm run test:worker`: database, routes and security tests against the real Worker (seconds).
  The security tests compare the route table with SPEC 5.3 and call every route as every kind of
  caller.
- `npm run test:files`: file checks with no server (under a second): no secrets, licence lines,
  same-origin scripts only, the CSP, the config placeholders.
- `npm run test:web`: browser tests in Chromium against `wrangler dev` on port 8788, with their own
  local state in `tmp/` (a few minutes). They include poor signal (sending offline, lost replies),
  double sends, every staff page and hostile text on every page.

A new route goes in `worker/routes.ts` and in the table in SPEC 5.3; the security tests fail until
both match.

## License

GNU General Public License v3.0 or later. See [LICENSE](LICENSE). Every source file starts with
`SPDX-License-Identifier: GPL-3.0-or-later`. PapaParse in `web/vendor/` keeps its own MIT license.
