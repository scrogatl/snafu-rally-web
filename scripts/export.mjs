// SPDX-License-Identifier: GPL-3.0-or-later
// npm run export: save the whole production database as SQL in backups/ (SPEC 7.6).
// npm run export first writes wrangler.deploy.jsonc (npm run check), which has the database id.
// Photos stay in R2; the reference photos can be downloaded as a zip on the Bonuses page.
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
const out = `backups/snafu-rally-${stamp}.sql`;
mkdirSync('backups', { recursive: true });
const r = spawnSync('npx', ['wrangler', 'd1', 'export', 'snafu-rally', '--remote', '-c', 'wrangler.deploy.jsonc', '--env=', '--output', out], { stdio: 'inherit' });
if (r.status !== 0) {
  console.error('The export did not finish. Is wrangler signed in (npx wrangler login)?');
  process.exit(r.status || 1);
}
console.log(`Saved ${out}`);
