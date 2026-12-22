// SPDX-License-Identifier: GPL-3.0-or-later
// Security tests (SPEC 8.1): the route table against SPEC 5.3, every route as every kind of caller,
// the write guard, rider privacy, scorer limits, photos, errors and headers.
//
// The role matrix is data-driven from ROUTES: a new route fails here until it is in SPEC 5.3 and
// has a request in REQ below. Requests are ones that would succeed for an allowed caller, so a
// missing role check would show up as a change in the database or the bucket.
import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROUTES, type Role } from '../../worker/routes';
import { MSG } from '../../worker/auth';
import { PAGE_HEADERS } from '../../worker/index';
import {
  ADMIN, SCORER, SCOUTER, STRANGER, TOKEN1, TOKEN2, addClaim, call, photoBytes, riderId, riderPhoto,
  seed, upload, uuid,
} from './helpers';

// ---- Callers -----------------------------------------------------------------------------------

type CallerName = 'anon' | 'rider1' | 'rider2' | 'stranger' | 'scouter' | 'scorer' | 'admin';
interface Caller { name: CallerName; email?: string; token?: string }

const CALLERS: Caller[] = [
  { name: 'anon' },
  { name: 'rider1', token: TOKEN1 },
  { name: 'rider2', token: TOKEN2 },
  { name: 'stranger', email: STRANGER },
  { name: 'scouter', email: SCOUTER },
  { name: 'scorer', email: SCORER },
  { name: 'admin', email: ADMIN },
];
const caller = (n: CallerName) => CALLERS.find((c) => c.name === n)!;

// The refusal a caller must get for a role, or null when the caller is allowed.
function refusal(role: Role, c: CallerName): [number, string] | null {
  if (role === 'public' || role === 'dev') return null;
  if (role === 'rider') return c === 'rider1' || c === 'rider2' ? null : [401, MSG.badRiderLink];
  if (c === 'anon' || c === 'rider1' || c === 'rider2') return [401, MSG.signIn];
  const allowed: Record<string, CallerName[]> = {
    staff: ['stranger', 'scouter', 'scorer', 'admin'],
    scorer: ['scorer', 'admin'],
    admin: ['admin'],
    scouter: ['scouter'],
    scouter_or_admin: ['scouter', 'admin'],
  };
  const msg: Record<string, string> = {
    scorer: MSG.notScorer,
    admin: MSG.notAdmin,
    scouter: MSG.notScouter,
    scouter_or_admin: MSG.notScouter,
  };
  return allowed[role].includes(c) ? null : [403, msg[role]];
}

// The strongest allowed caller for a role (used for the write guard and size checks).
function bestCaller(role: Role): Caller {
  const order: CallerName[] = ['admin', 'scouter', 'rider1', 'anon'];
  return caller(order.find((c) => refusal(role, c) === null)!);
}

const AUTH_REFUSALS = new Set([
  `401 ${MSG.badRiderLink}`, `401 ${MSG.signIn}`, `403 ${MSG.notScorer}`, `403 ${MSG.notAdmin}`, `403 ${MSG.notScouter}`,
]);

// ---- Test data ---------------------------------------------------------------------------------

interface Fx {
  r1: number; // rider ids
  r2: number;
  claim1: string; // rider 1's pending claim on ABCD
  r1Path: string; // its photo
  r2Path: string; // rider 2's claim photo (WXYZ)
  staffPath: string; // a staff photo on rider 1's claim for ABC1
  orphanStaffPath: string; // a staff photo on no claim
  freshR1Path: string; // rider 1 upload not used yet
  cand: string; // scouter candidate for ABCD
  scoutPath: string;
  freshScoutPath: string; // scouter upload for ABC1 not sent yet
  refKey: string; // WXYZ reference photo
  unusedRefKey: string; // a bonus/ file no bonus uses
}

async function ok(res: Response | Promise<Response>): Promise<any> {
  const r = await res;
  if (r.status !== 200) throw new Error(`setup call failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function fixture(): Promise<Fx> {
  await seed();
  const r1 = await riderId(TOKEN1);
  const r2 = await riderId(TOKEN2);

  const r1Path = await riderPhoto(TOKEN1);
  const claim1 = (await ok(call('/api/rider/submit', { token: TOKEN1, body: { client_id: uuid(), bonus_code: 'ABCD', photo_path: r1Path } }))).claim_id;
  const r2Path = await riderPhoto(TOKEN2);
  await ok(call('/api/rider/submit', { token: TOKEN2, body: { client_id: uuid(), bonus_code: 'WXYZ', photo_path: r2Path } }));
  const freshR1Path = await riderPhoto(TOKEN1);

  const staffPath = (await ok(upload(`/api/staff/photo/${uuid()}.jpg`, { as: SCORER }))).path;
  await ok(call('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'ABC1', status: 'approved', photo_path: staffPath } }));
  const orphanStaffPath = (await ok(upload(`/api/staff/photo/${uuid()}.jpg`, { as: SCORER }))).path;
  await addClaim(TOKEN1, 'LAT1', 'approved', { by: SCORER });

  const scoutId = uuid();
  const scoutPath = (await ok(upload(`/api/staff/scout/photo/ABCD/${scoutId}.jpg`, { as: SCOUTER }))).path;
  await ok(call('/api/staff/scout/submit', { as: SCOUTER, body: { client_id: scoutId, bonus_code: 'ABCD', photo_path: scoutPath } }));
  const cand = (await env.DB.prepare('select id from ref_candidates where client_id = ?').bind(scoutId).first<{ id: string }>())!.id;
  const freshScoutPath = (await ok(upload(`/api/staff/scout/photo/ABC1/${uuid()}.jpg`, { as: SCOUTER }))).path;

  await ok(upload('/api/staff/admin/bonuses/WXYZ/photo', { as: ADMIN }));
  const refKey = (await env.DB.prepare("select ref_photo_path p from bonuses where code = 'WXYZ'").first<{ p: string }>())!.p;
  const unusedRefKey = 'bonus/ABCD/00000000-0000-4000-8000-00000000dead.jpg';
  await env.PHOTOS.put(unusedRefKey, photoBytes(), { httpMetadata: { contentType: 'image/jpeg' } });

  return { r1, r2, claim1, r1Path, r2Path, staffPath, orphanStaffPath, freshR1Path, cand, scoutPath, freshScoutPath, refKey, unusedRefKey };
}

// Everything a request could change: every table (but staff_seen, which records refused staff too)
// and every key in the bucket.
async function fingerprint(): Promise<string> {
  const tables = await env.DB.prepare(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' and name not in ('staff_seen', 'd1_migrations') order by name",
  ).all<{ name: string }>();
  const out: Record<string, unknown> = {};
  for (const { name } of tables.results) {
    out[name] = (await env.DB.prepare(`select * from "${name}" order by 1`).all()).results;
  }
  out.bucket = (await env.PHOTOS.list()).objects.map((o) => o.key).sort();
  return JSON.stringify(out);
}

const SCORER_ROUTES = new Set(['POST /api/staff/admin/scorers', 'PUT /api/staff/admin/scorers/<email>', 'DELETE /api/staff/admin/scorers/<email>']);
const scorersRows = async () => JSON.stringify((await env.DB.prepare('select * from scorers order by email').all()).results);

// ---- One request per route ---------------------------------------------------------------------

interface Req { path: string; body?: unknown; photo?: boolean }

const REQ: Record<string, (f: Fx) => Req> = {
  'GET /api/public/leaderboard': () => ({ path: '/api/public/leaderboard' }),
  'GET /photos/ref/<key>': (f) => ({ path: `/photos/ref/${f.refKey}` }),

  'GET /api/rider/session': () => ({ path: '/api/rider/session' }),
  'PUT /api/rider/photo/<client_id>.<ext>': () => ({ path: `/api/rider/photo/${uuid()}.jpg`, photo: true }),
  'POST /api/rider/submit': (f) => ({ path: '/api/rider/submit', body: { client_id: uuid(), bonus_code: 'WXYZ', photo_path: f.freshR1Path } }),
  'GET /api/rider/photo': (f) => ({ path: `/api/rider/photo?path=${encodeURIComponent(f.r1Path)}` }),

  'GET /api/staff/me': () => ({ path: '/api/staff/me' }),
  'GET /api/staff/claims': () => ({ path: '/api/staff/claims?view=pending' }),
  'POST /api/staff/claims/<id>/decide': (f) => ({ path: `/api/staff/claims/${f.claim1}/decide`, body: { status: 'approved' } }),
  'POST /api/staff/claims': () => ({ path: '/api/staff/claims', body: { rider_number: 2, bonus_code: 'LAT2', status: 'approved' } }),
  'PUT /api/staff/photo/<uuid>.<ext>': () => ({ path: `/api/staff/photo/${uuid()}.jpg`, photo: true }),
  'GET /api/staff/photo': (f) => ({ path: `/api/staff/photo?path=${encodeURIComponent(f.r1Path)}` }),
  'GET /api/staff/riders': () => ({ path: '/api/staff/riders' }),
  'GET /api/staff/bonuses': () => ({ path: '/api/staff/bonuses' }),
  'GET /api/staff/settings': () => ({ path: '/api/staff/settings' }),
  'GET /api/staff/summary/<rider_number>': () => ({ path: '/api/staff/summary/1' }),
  'GET /api/staff/activity': () => ({ path: '/api/staff/activity' }),
  'GET /api/staff/leaderboard': () => ({ path: '/api/staff/leaderboard' }),

  'PUT /api/staff/settings': () => ({
    path: '/api/staff/settings',
    body: { event_name: 'Changed', max_attempts: 5, claims_open: false, rider_sees_score: false, rider_sees_status: false },
  }),
  'GET /api/staff/admin/riders': () => ({ path: '/api/staff/admin/riders' }),
  'POST /api/staff/admin/riders': () => ({ path: '/api/staff/admin/riders', body: { rider_number: 9, name: 'New Rider' } }),
  'PUT /api/staff/admin/riders/<id>': (f) => ({ path: `/api/staff/admin/riders/${f.r1}`, body: { rider_number: 1, name: 'Renamed' } }),
  'DELETE /api/staff/admin/riders/<id>': (f) => ({ path: `/api/staff/admin/riders/${f.r2}` }),
  'POST /api/staff/admin/riders/<rider_number>/new-link': () => ({ path: '/api/staff/admin/riders/1/new-link' }),
  'POST /api/staff/admin/import/riders': () => ({ path: '/api/staff/admin/import/riders', body: { rows: [{ rider_number: 9, name: 'Imported' }] } }),
  'POST /api/staff/admin/bonuses': () => ({ path: '/api/staff/admin/bonuses', body: { code: 'NEWB', points: 5, name: 'New' } }),
  'PUT /api/staff/admin/bonuses/<CODE>': () => ({ path: '/api/staff/admin/bonuses/ABC1', body: { points: 20, name: 'Changed' } }),
  'DELETE /api/staff/admin/bonuses/<CODE>': () => ({ path: '/api/staff/admin/bonuses/LAT3' }),
  'PUT /api/staff/admin/bonuses/<CODE>/photo': () => ({ path: '/api/staff/admin/bonuses/ABC1/photo', photo: true }),
  'DELETE /api/staff/admin/bonuses/<CODE>/photo': () => ({ path: '/api/staff/admin/bonuses/WXYZ/photo' }),
  'POST /api/staff/admin/import/bonuses': () => ({ path: '/api/staff/admin/import/bonuses', body: { rows: [{ code: 'IMPB', points: 3 }] } }),
  'PUT /api/staff/admin/combos/<CODE>': () => ({ path: '/api/staff/admin/combos/ARSN', body: { members: ['ABCD', 'ABC1'] } }),
  'POST /api/staff/admin/import/combos': () => ({
    path: '/api/staff/admin/import/combos',
    body: { rows: [{ combo_code: 'ARSN', member_code: 'ABCD' }, { combo_code: 'ARSN', member_code: 'ABC1' }] },
  }),
  'POST /api/staff/admin/delete-all': () => ({ path: '/api/staff/admin/delete-all', body: { what: 'claims', confirm: 'DELETE ALL CLAIMS' } }),
  'GET /api/staff/admin/scorers': () => ({ path: '/api/staff/admin/scorers' }),
  'POST /api/staff/admin/scorers': () => ({ path: '/api/staff/admin/scorers', body: { email: 'new.scorer@example.com', is_admin: false } }),
  'PUT /api/staff/admin/scorers/<email>': () => ({ path: `/api/staff/admin/scorers/${encodeURIComponent(SCORER)}`, body: { is_admin: true } }),
  'DELETE /api/staff/admin/scorers/<email>': () => ({ path: `/api/staff/admin/scorers/${encodeURIComponent(SCORER)}` }),
  'GET /api/staff/admin/scouters': () => ({ path: '/api/staff/admin/scouters' }),
  'POST /api/staff/admin/scouters': () => ({ path: '/api/staff/admin/scouters', body: { email: 'new.scout@example.com', name: 'New Scout' } }),
  'PUT /api/staff/admin/scouters/<email>': () => ({ path: `/api/staff/admin/scouters/${encodeURIComponent(SCOUTER)}`, body: { name: 'Renamed' } }),
  'DELETE /api/staff/admin/scouters/<email>': () => ({ path: `/api/staff/admin/scouters/${encodeURIComponent(SCOUTER)}` }),
  'GET /api/staff/admin/candidates': () => ({ path: '/api/staff/admin/candidates' }),
  'POST /api/staff/admin/candidates/<id>/decide': (f) => ({ path: `/api/staff/admin/candidates/${f.cand}/decide`, body: { approve: true } }),

  'GET /api/staff/scout/session': () => ({ path: '/api/staff/scout/session' }),
  'PUT /api/staff/scout/photo/<CODE>/<client_id>.<ext>': () => ({ path: `/api/staff/scout/photo/ABC1/${uuid()}.jpg`, photo: true }),
  'POST /api/staff/scout/submit': (f) => ({
    path: '/api/staff/scout/submit',
    body: { client_id: f.freshScoutPath.split('/')[2].split('.')[0], bonus_code: 'ABC1', photo_path: f.freshScoutPath },
  }),
  'GET /api/staff/scout/leaderboard': () => ({ path: '/api/staff/scout/leaderboard' }),

  'POST /api/dev/login': () => ({ path: '/api/dev/login', body: { email: 'someone@example.com' } }),
};

const keyOf = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
const methodOf = (key: string) => key.split(' ')[0];

interface SendOpts { headers?: Record<string, string>; noRally?: boolean; rawBody?: BodyInit; type?: string; host?: string }

async function send(method: string, req: Req, c: Caller, o: SendOpts = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (method !== 'GET' && !o.noRally) headers['X-Rally'] = '1';
  if (c.email) headers['X-Dev-Email'] = c.email;
  if (c.token) headers['X-Rider-Token'] = c.token;
  let body: BodyInit | undefined;
  if (o.rawBody !== undefined) {
    body = o.rawBody;
    headers['Content-Type'] = o.type || 'application/json';
  } else if (req.photo) {
    body = photoBytes();
    headers['Content-Type'] = 'image/jpeg';
  } else if (req.body !== undefined) {
    body = JSON.stringify(req.body);
    headers['Content-Type'] = 'application/json';
  }
  Object.assign(headers, o.headers || {});
  return SELF.fetch(`http://${o.host || 'localhost'}${req.path}`, { method, headers, body });
}

async function errorOf(res: Response): Promise<string | null> {
  if (!(res.headers.get('Content-Type') || '').startsWith('application/json')) return null;
  const data: any = await res.clone().json();
  return typeof data?.error === 'string' ? data.error : null;
}

function checkHeaders(res: Response, what: string) {
  for (const [k] of res.headers) expect(k.toLowerCase(), what).not.toMatch(/^access-control-/);
  expect(res.headers.get('X-Content-Type-Options'), what).toBe('nosniff');
  const type = res.headers.get('Content-Type') || '';
  if (type.startsWith('application/json')) expect(res.headers.get('Cache-Control'), what).toBe('no-store');
}

// ---- The route table ---------------------------------------------------------------------------

// Rows of the table in SPEC 5.3 as 'METHOD path role' (query strings dropped).
function specRoutes(): string[] {
  const spec = env.TEST_SPEC;
  const start = spec.indexOf('### 5.3 Route table');
  const end = spec.indexOf('### 5.4', start);
  expect(start, 'SPEC 5.3 not found').toBeGreaterThan(-1);
  const rows: string[] = [];
  for (const line of spec.slice(start, end).split('\n')) {
    const cells = line.replace(/\\\|/g, '/').split('|').map((c) => c.trim());
    if (!/^(GET|POST|PUT|DELETE)$/.test(cells[1] || '')) continue;
    const path = cells[2].replace(/`/g, '').split('?')[0];
    rows.push(`${cells[1]} ${path} ${cells[3]}`);
  }
  return rows.sort();
}

describe('route table', () => {
  it('equals the list in SPEC 5.3 (method, path, role)', () => {
    const table = ROUTES.map((r) => `${r.method} ${r.path} ${r.role}`).sort();
    expect(table).toEqual(specRoutes());
  });

  it('has a test request for every route, and none for routes that do not exist', () => {
    expect(Object.keys(REQ).sort()).toEqual(ROUTES.map(keyOf).sort());
  });
});

// ---- Every route as every caller ---------------------------------------------------------------

describe('every route as every caller', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  it.each(ROUTES.map((r) => [keyOf(r), r.role] as const))('%s (%s)', async (key, role) => {
    const method = methodOf(key);
    const scorersBefore = await scorersRows();
    const refused = CALLERS.filter((c) => refusal(role, c.name) !== null);
    const allowed = CALLERS.filter((c) => refusal(role, c.name) === null);

    // Refused callers first: exact answer, and nothing changes.
    for (const c of refused) {
      const before = await fingerprint();
      const res = await send(method, REQ[key](f), c);
      const [status, msg] = refusal(role, c.name)!;
      expect([res.status, await errorOf(res)], `${c.name}`).toEqual([status, msg]);
      checkHeaders(res, `${key} as ${c.name}`);
      expect(await fingerprint(), `${c.name} changed something`).toBe(before);
    }

    // Allowed callers get past the role check.
    for (const c of allowed) {
      const res = await send(method, REQ[key](f), c);
      const err = await errorOf(res);
      expect(AUTH_REFUSALS.has(`${res.status} ${err}`), `${c.name} was refused: ${res.status} ${err}`).toBe(false);
      expect(res.status, `${c.name}: ${err}`).toBeLessThan(500);
      checkHeaders(res, `${key} as ${c.name}`);
    }

    // Only the admin scorer routes can change the scorer list.
    if (!SCORER_ROUTES.has(key)) expect(await scorersRows()).toBe(scorersBefore);
  });

  // The test requests really work for an allowed caller, so the refusals above mean something.
  it.each(ROUTES.map((r) => [keyOf(r), r.role] as const))('%s works for an allowed caller', async (key, role) => {
    const res = await send(methodOf(key), REQ[key](f), bestCaller(role));
    expect(res.status, `${await errorOf(res)}`).toBe(200);
  });
});

// ---- Write guard -------------------------------------------------------------------------------

describe('write guard', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  const writes = ROUTES.filter((r) => r.method !== 'GET');

  it.each(writes.map((r) => [keyOf(r), r.role] as const))('%s refuses without X-Rally or from another origin', async (key, role) => {
    const method = methodOf(key);
    const c = bestCaller(role);
    const before = await fingerprint();
    for (const o of <SendOpts[]>[
      { noRally: true },
      { headers: { 'X-Rally': '0' } },
      { headers: { Origin: 'https://evil.example' } },
      { headers: { Origin: 'null' } },
    ]) {
      const res = await send(method, REQ[key](f), c, o);
      expect([res.status, await errorOf(res)], JSON.stringify(o)).toEqual([403, 'Request refused.']);
      checkHeaders(res, key);
    }
    expect(await fingerprint()).toBe(before);
  });

  it('answers a CORS preflight with no CORS headers', async () => {
    const res = await SELF.fetch('http://localhost/api/staff/admin/riders', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(res.status).toBe(404);
    for (const [k] of res.headers) expect(k.toLowerCase()).not.toMatch(/^access-control-/);
  });
});

// ---- Sizes and file checks ---------------------------------------------------------------------

describe('sizes and file checks', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  // Which routes take JSON or a photo (the shape of each request, without real ids).
  const shape = new Proxy({}, { get: () => 'scout/ABC1/x.jpg' }) as Fx;
  const jsonRoutes = ROUTES.filter((r) => r.method !== 'GET' && REQ[keyOf(r)](shape).body !== undefined);
  const photoRoutes = ROUTES.filter((r) => REQ[keyOf(r)](shape).photo);

  it.each(jsonRoutes.map((r) => [keyOf(r), r.role] as const))('%s refuses JSON over 64 KB', async (key, role) => {
    const before = await fingerprint();
    const big = JSON.stringify({ pad: 'x'.repeat(65 * 1024) });
    const res = await send(methodOf(key), REQ[key](f), bestCaller(role), { rawBody: big });
    expect([res.status, await errorOf(res)]).toEqual([413, 'Request too large.']);
    expect(await fingerprint()).toBe(before);
  });

  it.each(photoRoutes.map((r) => [keyOf(r), r.role] as const))('%s refuses big photos and HTML sent as a JPEG', async (key, role) => {
    const before = await fingerprint();
    const c = bestCaller(role);
    const big = photoBytes('image/jpeg', 10 * 1024 * 1024 + 1);
    let res = await send('PUT', REQ[key](f), c, { rawBody: big, type: 'image/jpeg' });
    expect([res.status, await errorOf(res)]).toEqual([413, 'Photos must be under 10 MB.']);
    const html = new TextEncoder().encode('<!DOCTYPE html><html><script>alert(1)</script></html>');
    res = await send('PUT', REQ[key](f), c, { rawBody: html, type: 'image/jpeg' });
    expect([res.status, await errorOf(res)]).toEqual([400, 'That file is not a photo.']);
    res = await send('PUT', REQ[key](f), c, { rawBody: html, type: 'text/html' });
    expect([res.status, await errorOf(res)]).toEqual([400, 'That file is not a photo.']);
    expect(await fingerprint()).toBe(before);
  });
});

// ---- Riders ------------------------------------------------------------------------------------

describe('riders', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  it('see nothing of another rider, no emails, no tokens and no penalties in any reply', async () => {
    const replies: string[] = [];
    for (const r of ROUTES.filter((x) => x.role === 'rider')) {
      const res = await send(r.method, REQ[keyOf(r)](f), caller('rider1'));
      if ((res.headers.get('Content-Type') || '').startsWith('application/json')) replies.push(await res.text());
    }
    replies.push(await (await call('/api/rider/session', { token: TOKEN1 })).text());
    const all = replies.join('\n');
    expect(all).toContain('Rider One'); // the session is really there
    for (const bad of ['Rider Two', '@', TOKEN1, TOKEN2, f.r2Path, `claims/r${f.r2}/`, 'scout/', 'LAT1', 'LAT2', 'LAT3', 'Penalty']) {
      expect(all, `rider reply holds ${bad}`).not.toContain(bad);
    }
  });

  it('cannot open photos that are not on their own claims', async () => {
    const photo = (path: string) => call(`/api/rider/photo?path=${encodeURIComponent(path)}`, { token: TOKEN1 });
    expect((await photo(f.r1Path)).status).toBe(200);
    expect((await photo(f.staffPath)).status).toBe(200); // staff photo on their own claim
    for (const path of [
      f.r2Path,
      `claims/r${f.r1}/../r${f.r2}/${f.r2Path.split('/').pop()}`,
      `claims/r${f.r1}/`,
      f.freshR1Path, // uploaded but not on a claim yet
      f.orphanStaffPath,
      f.scoutPath,
      f.refKey,
      'claims/',
      '',
    ]) {
      const res = await photo(path);
      expect([res.status, await errorOf(res)], path).toEqual([404, 'Photo not found.']);
    }
  });

  it('only send the token in the header, never in the address', async () => {
    expect((await call(`/api/rider/session?t=${TOKEN1}`)).status).toBe(401);
    expect((await call(`/api/rider/session?token=${TOKEN1}`)).status).toBe(401);
    expect((await call('/api/rider/session', { token: TOKEN1.toUpperCase() })).status).toBe(200);
    expect((await call('/api/rider/session', { headers: { Cookie: `t=${TOKEN1}` } })).status).toBe(401);
  });
});

// ---- Staff -------------------------------------------------------------------------------------

describe('staff', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  it('scorers never receive rider tokens; only the admin riders route has them', async () => {
    for (const r of ROUTES.filter((x) => x.method === 'GET' && (x.role === 'scorer' || x.role === 'staff'))) {
      const text = await (await send('GET', REQ[keyOf(r)](f), caller('scorer'))).text();
      expect(text, keyOf(r)).not.toContain(TOKEN1);
      expect(text, keyOf(r)).not.toContain(TOKEN2);
    }
    const admin = await (await call('/api/staff/admin/riders', { as: ADMIN })).text();
    expect(admin).toContain(TOKEN1);
    // No other GET route returns tokens, even to an admin.
    for (const r of ROUTES.filter((x) => x.method === 'GET' && x.path !== '/api/staff/admin/riders')) {
      const c = refusal(r.role, 'admin') === null ? caller('admin') : bestCaller(r.role);
      const text = await (await send('GET', REQ[keyOf(r)](f), c)).text();
      expect(text, keyOf(r)).not.toContain(TOKEN2);
    }
  });

  it('open only the photos their role allows', async () => {
    const photo = (path: string, as: string) => call(`/api/staff/photo?path=${encodeURIComponent(path)}`, { as });
    expect((await photo(f.r1Path, SCORER)).status).toBe(200);
    expect((await photo(f.staffPath, SCORER)).status).toBe(200);
    expect((await photo(f.scoutPath, ADMIN)).status).toBe(200);
    expect((await photo(f.scoutPath, SCOUTER)).status).toBe(200); // their own
    for (const [path, as] of [
      [f.scoutPath, SCORER], // scorers do not see scouter photos
      [f.r1Path, SCOUTER], // scouters do not see claim photos
      [f.r1Path, STRANGER],
      [f.orphanStaffPath, SCORER], // not on a claim
      [f.freshR1Path, SCORER],
      [f.freshScoutPath, ADMIN], // not sent
      [f.refKey, SCORER],
      [`claims/r${f.r1}/../../scout/x.jpg`, ADMIN],
      ['', ADMIN],
    ]) {
      const res = await photo(path, as);
      expect([res.status, await errorOf(res)], `${path} as ${as}`).toEqual([404, 'Photo not found.']);
    }
  });

  it('private photos are never cached as public', async () => {
    for (const res of [
      await call(`/api/rider/photo?path=${encodeURIComponent(f.r1Path)}`, { token: TOKEN1 }),
      await call(`/api/staff/photo?path=${encodeURIComponent(f.r1Path)}`, { as: SCORER }),
      await call(`/api/staff/photo?path=${encodeURIComponent(f.scoutPath)}`, { as: ADMIN }),
    ]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toMatch(/^private/);
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
  });

  it('staff pages need a sign-in and carry the CSP; the CSP matches web/_headers', async () => {
    const pages = ['activity', 'admin', 'bonuses', 'scorer', 'scout'];
    for (const p of pages) {
      const anon = await call(`/staff/${p}.html`, { host: 'app.snafurally.com' });
      expect(anon.status, p).toBe(401);
      expect(anon.headers.get('Content-Security-Policy')).toBe(PAGE_HEADERS['Content-Security-Policy']);
      const res = await call(`/staff/${p}.html`, { as: STRANGER });
      expect(res.status, p).toBe(200);
      for (const [k, v] of Object.entries(PAGE_HEADERS)) expect(res.headers.get(k), `${p} ${k}`).toBe(v);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    for (const [k, v] of Object.entries(PAGE_HEADERS)) expect(env.TEST_WEB_HEADERS).toContain(`${k}: ${v}`);
  });
});

// ---- Reference photos and the bucket -----------------------------------------------------------

describe('reference photos', () => {
  let f: Fx;
  beforeEach(async () => {
    f = await fixture();
  });

  it('/photos/ref/ serves only bonus/ keys in use', async () => {
    const ref = await SELF.fetch(`http://localhost/photos/ref/${f.refKey}`);
    expect(ref.status).toBe(200);
    for (const key of [
      f.unusedRefKey,
      f.r1Path,
      f.scoutPath,
      f.staffPath,
      `bonus/../${f.r1Path}`,
      `bonus/WXYZ/../../${f.r1Path}`,
      'bonus/',
      'bonus/WXYZ/',
    ]) {
      const res = await SELF.fetch(`http://localhost/photos/ref/${key}`);
      expect(res.status, key).toBe(404);
    }
    for (const path of ['/photos/ref/', '/photos/ref', '/photos/', '/photos', `/photos/${f.r1Path}`]) {
      expect((await SELF.fetch(`http://localhost${path}`)).status, path).toBe(404);
    }
  });

  it('nothing lists the bucket', () => {
    expect(env.TEST_WORKER_SOURCE).toContain('// photos.ts');
    expect(env.TEST_WORKER_SOURCE).not.toMatch(/PHOTOS\s*\.\s*list\s*\(/);
    expect(env.TEST_WORKER_SOURCE).not.toMatch(/\.list\s*\(/);
  });
});

// ---- Errors ------------------------------------------------------------------------------------

describe('errors', () => {
  beforeEach(async () => {
    await fixture();
  });

  it('a forced database error answers the plain 500 message with no SQL or stack', async () => {
    await env.DB.prepare('drop view rider_scores').run();
    for (const res of [
      await call('/api/public/leaderboard'),
      await call('/api/rider/session', { token: TOKEN1 }),
      await call('/api/staff/leaderboard', { as: SCORER }),
    ]) {
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: 'Something went wrong on the server. Try again.' });
      expect(text).not.toMatch(/rider_scores|SQL|D1_|at \w/i);
      checkHeaders(res, 'forced error');
    }
  });
});
