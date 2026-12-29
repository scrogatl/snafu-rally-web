// SPDX-License-Identifier: GPL-3.0-or-later
// Browser test harness (SPEC 8.2): the real Worker under `wrangler dev` on port 8788 with fresh local
// D1 and R2 state, the real pages in Playwright Chromium.
//
//   useServer()          call once at the top of a test file: starts the server and the browser
//   reset()              back to tests/seed.sql (run it at the start of each test)
//   newPage({ as })      a page signed in as a staff email (dev sign-in header), or none for riders
//   api(path, opts)      a call from Node, for setting up data
//
// Test files run one at a time (package.json passes --test-concurrency=1): they share the port.
import { before, after } from 'node:test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');

export const root = new URL('../..', import.meta.url);
export const PORT = 8788;
export const BASE = `http://localhost:${PORT}`;
const STATE = 'tmp/test-state';
const WRANGLER = new URL('node_modules/.bin/wrangler', root).pathname;

export const TOKEN1 = '11111111-1111-4111-8111-111111111111';
export const TOKEN2 = '22222222-2222-4222-8222-222222222222';
export const ADMIN = 'admin@example.com';
export const SCORER = 'scorer@example.com';
export const SCOUTER = 'scout@example.com';
export const STRANGER = 'stranger@example.com';

// A 1x1 PNG, and a tiny PNG of another color (a different file, so a different fingerprint)
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
export const PNG2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8DwnwGMgRQAH+4D/dJQfRoAAAAASUVORK5CYII=', 'base64');
export const photo = (name = 'IMG_0001.png', buffer = PNG) => ({ name, mimeType: 'image/png', buffer });

const env = { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false', CI: '1' };
const wrangler = (...args) => execFileSync(WRANGLER, args, { cwd: root, env, stdio: 'pipe' }).toString();
const d1 = (...args) => wrangler('d1', ...args, 'snafu-rally', '--local', '--env', 'dev', '--persist-to', STATE);

let server;
let browser;
const contexts = [];

async function waitForServer() {
  for (let i = 0; i < 300; i++) {
    try {
      const res = await fetch(`${BASE}/api/public/leaderboard`);
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`wrangler dev did not start on port ${PORT}`);
}

export function useServer() {
  before(async () => {
    rmSync(new URL(`${STATE}/`, root), { recursive: true, force: true });
    mkdirSync(new URL('tmp/', root), { recursive: true });
    d1('migrations', 'apply');
    server = spawn(WRANGLER, ['dev', '--env', 'dev', '--port', String(PORT), '--persist-to', STATE, '--ip', '127.0.0.1',
      '--show-interactive-dev-session=false', '--log-level', 'warn'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    server.stdout.on('data', (b) => { log += b; if (process.env.DEBUG) process.stdout.write(b); });
    server.stderr.on('data', (b) => { log += b; if (process.env.DEBUG) process.stderr.write(b); });
    server.on('exit', (code) => { if (code && !server.stopping) console.error(`wrangler dev exited ${code}\n${log}`); });
    await waitForServer();
    await reset();
    browser = await chromium.launch();
  }, { timeout: 120_000 });
  after(async () => {
    await browser?.close();
    if (server) { server.stopping = true; server.kill('SIGTERM'); }
  });
}

// Back to the seed data: everything deleted, settings back to the defaults, tests/seed.sql loaded.
// Photo files in R2 stay (nothing points at them any more).
const RESET_SQL = `
delete from ref_candidates; delete from claims; delete from combo_members; delete from bonuses;
delete from riders; delete from scouters; delete from scorers; delete from staff_seen;
update settings set event_name = 'SNAFU Rally', max_attempts = 3, claims_open = 1, rider_sees_score = 1, rider_sees_status = 1,
  max_ref_photos = 5, public_leaderboard = 1;
`;
export async function reset() {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  const file = new URL('tmp/test-reset.sql', root);
  writeFileSync(file, RESET_SQL + readFileSync(new URL('tests/seed.sql', root), 'utf8'));
  d1('execute', '--file', file.pathname);
}

// Runs SQL against the test database (for states the API cannot reach, like an old last_seen_at).
export function sql(command) {
  return d1('execute', '--command', command);
}

// A page; `as` signs it in as that staff email. Collects page errors and every request.
export async function newPage({ as = null, offline = false } = {}) {
  const ctx = await browser.newContext({
    baseURL: BASE,
    extraHTTPHeaders: as ? { 'X-Dev-Email': as } : {},
    acceptDownloads: true,
  });
  contexts.push(ctx);
  if (offline) await ctx.setOffline(true);
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  const dialogs = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (process.env.DEBUG) console.log('CONSOLE', m.type(), m.text()); });
  page.on('request', (r) => requests.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postDataBuffer() }));
  page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });   // "Are you sure?" prompts
  return { page, ctx, errors, requests, dialogs };
}

export const riderUrl = (token = TOKEN1) => `/rider.html?t=${token}`;

// Node's fetch reuses kept-alive connections. After a quiet spell between tests, wrangler dev may
// already have closed the one it picks; Node retries that only for GET. The request never reached
// the server, so sending it once more on a fresh connection is safe for any method.
async function fetchRetry(url, init) {
  try {
    return await fetch(url, init);
  } catch (e) {
    if (e?.cause?.code !== 'UND_ERR_SOCKET') throw e;
    return fetch(url, init);
  }
}

// A call from Node (no browser), for setting up data. Writes get X-Rally; staff calls the dev header.
export async function api(path, { as, token, body, method, raw, type } = {}) {
  const m = method || (body !== undefined || raw ? 'POST' : 'GET');
  const headers = {};
  if (m !== 'GET') headers['X-Rally'] = '1';
  if (as) headers['X-Dev-Email'] = as;
  if (token) headers['X-Rider-Token'] = token;
  let payload;
  if (raw) { payload = raw; headers['Content-Type'] = type || 'image/png'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const res = await fetchRetry(`${BASE}${path}`, { method: m, headers, body: payload });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.arrayBuffer();
  if (!res.ok) throw new Error(`${m} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

// Rider sends a claim from Node (photo upload, then submit). Returns the claim id.
export async function riderClaim(token, code, { png = PNG, note = '' } = {}) {
  const id = crypto.randomUUID();
  const { path } = await api(`/api/rider/photo/${id}.png`, { token, method: 'PUT', raw: png });
  return (await api('/api/rider/submit', { token, body: { client_id: id, bonus_code: code, photo_path: path, note } })).claim_id;
}

export const decide = (id, status, reason = null, as = SCORER) =>
  api(`/api/staff/claims/${id}/decide`, { as, body: { status, reason } });

// Scouter sends a candidate from Node. Returns its id.
export async function scoutClaim(code, { as = SCOUTER, note = '', png = PNG } = {}) {
  const id = crypto.randomUUID();
  const { path } = await api(`/api/staff/scout/photo/${code}/${id}.png`, { as, method: 'PUT', raw: png });
  return (await api('/api/staff/scout/submit', { as, body: { client_id: id, bonus_code: code, photo_path: path, note } })).candidate_id;
}

// Database rows, read through the dev database (JSON output of wrangler d1 execute).
export function rows(query) {
  const out = d1('execute', '--json', '--command', query);
  return JSON.parse(out)[0].results;
}

export const navLinks = (page) => page.$$eval('nav.nav a', (els) => els.map((e) => e.textContent));

// A big, real JPEG made by the browser itself (to check the photo is shrunk before upload)
export async function bigJpeg() {
  const p = await browser.newPage();
  const b64 = await p.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const g = c.getContext('2d');
    for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${i % 360},70%,${30 + (i % 40)}%)`; g.fillRect((i * 37) % 4000, (i * 53) % 3000, 120, 90); }
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  await p.close();
  return Buffer.from(b64, 'base64');
}
