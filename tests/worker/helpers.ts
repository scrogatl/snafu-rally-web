// SPDX-License-Identifier: GPL-3.0-or-later
// Shared test data and request helpers for the Worker tests.
import { env, SELF } from 'cloudflare:test';
import { SignJWT, importJWK } from 'jose';

export const TOKEN1 = '11111111-1111-4111-8111-111111111111';
export const TOKEN2 = '22222222-2222-4222-8222-222222222222';
export const SCORER = 'scorer@example.com';
export const ADMIN = 'admin@example.com';
export const SCOUTER = 'scouter@example.com';
export const STRANGER = 'stranger@example.com';

// Riders 1 and 2, the sample bonuses and combo, a scorer, an admin and a scouter.
export async function seed(): Promise<void> {
  const db = env.DB;
  await db.batch([
    db.prepare(`insert into riders (rider_number, name, email, token) values
      (1, 'Rider One', 'one@example.com', ?), (2, 'Rider Two', 'two@example.com', ?)`).bind(TOKEN1, TOKEN2),
    db.prepare(`insert into bonuses (code, points, name, description, sort_order) values
      ('ABCD', 100, 'Old mill', 'Photo of the water wheel with your rally flag', 1),
      ('WXYZ', 50, 'Covered bridge', 'Photo of the bridge sign', 2),
      ('ABC1', 10, 'Gas stop', 'Receipt or pump photo', 3),
      ('ARSN', 25, 'Mill and bridge combo', 'Awarded when ABCD and WXYZ are both approved', 4),
      ('LAT1', -25, 'Late under 15 min', 'Penalty - 25 percent off', 5),
      ('LAT2', -50, 'Late under 30 min', 'Penalty - 50 percent off', 6),
      ('LAT3', -100, 'Late over 30 min', 'Penalty - score zeroed', 7)`),
    db.prepare(`insert into combo_members (combo_code, member_code) values ('ARSN', 'ABCD'), ('ARSN', 'WXYZ')`),
    db.prepare(`insert into scorers (email, is_admin) values (?, 0), (?, 1)`).bind(SCORER, ADMIN),
    db.prepare(`insert into scouters (email, name) values (?, 'Sam Scout')`).bind(SCOUTER),
  ]);
}

export async function riderId(token: string): Promise<number> {
  const row = await env.DB.prepare('select id from riders where token = ?').bind(token).first<{ id: number }>();
  return row!.id;
}

export function uuid(): string {
  return crypto.randomUUID();
}

// Inserts a claim directly (bypassing the Worker), for schema and scoring tests.
export async function addClaim(
  token: string,
  code: string,
  status: 'pending' | 'approved' | 'denied' = 'pending',
  extra: { by?: string; reason?: string; sha?: string } = {},
): Promise<string> {
  const id = uuid();
  const rid = await riderId(token);
  const num = (await env.DB.prepare('select rider_number from riders where id = ?').bind(rid).first<{ rider_number: number }>())!;
  const by = extra.by ?? `rider ${num.rider_number}`;
  await env.DB.prepare(
    `insert into claims (id, client_id, rider_id, bonus_code, status, reason, photo_sha256,
                         submitted_by, last_actor, decided_by, decided_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      uuid(),
      rid,
      code,
      status,
      extra.reason ?? null,
      extra.sha ?? null,
      by,
      by,
      status === 'pending' ? null : SCORER,
      status === 'pending' ? null : new Date().toISOString(),
    )
    .run();
  return id;
}

// ---- Requests ----------------------------------------------------------------------------------

export interface CallOpts {
  method?: string;
  body?: unknown;
  as?: string; // staff email through the dev sign-in header
  token?: string; // rider token
  headers?: Record<string, string>;
  host?: string; // default localhost
}

export async function call(path: string, opts: CallOpts = {}): Promise<Response> {
  const method = opts.method || (opts.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (method !== 'GET' && !('X-Rally' in headers)) headers['X-Rally'] = '1';
  if (opts.as) headers['X-Dev-Email'] = opts.as;
  if (opts.token) headers['X-Rider-Token'] = opts.token;
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] ??= 'application/json';
  }
  // Redirects are not followed, so tests see the Worker's own reply.
  return SELF.fetch(`http://${opts.host || 'localhost'}${path}`, { method, headers, body, redirect: 'manual' });
}

export async function callJson(path: string, opts: CallOpts = {}): Promise<{ status: number; data: any }> {
  const res = await call(path, opts);
  return { status: res.status, data: await res.json() };
}

// ---- Access tokens -----------------------------------------------------------------------------

export async function accessToken(
  email: string,
  opts: { aud?: string; iss?: string; expiresIn?: string | number } = {},
): Promise<string> {
  const key = await importJWK(JSON.parse(env.TEST_ACCESS_PRIVATE_JWK), 'RS256');
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(opts.iss ?? `https://${env.ACCESS_TEAM_DOMAIN}`)
    .setAudience(opts.aud ?? env.ACCESS_AUD)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(key);
}

// ---- Photos ------------------------------------------------------------------------------------

// Smallest bytes that pass the file check for each type.
export function photoBytes(type = 'image/jpeg', size = 64): Uint8Array {
  const b = new Uint8Array(size);
  const set = (arr: number[] | string, at = 0) =>
    (typeof arr === 'string' ? [...arr].map((c) => c.charCodeAt(0)) : arr).forEach((v, i) => (b[at + i] = v));
  if (type === 'image/jpeg') set([0xff, 0xd8, 0xff, 0xe0]);
  if (type === 'image/png') set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (type === 'image/webp') { set('RIFF'); set('WEBP', 8); }
  if (type === 'image/heic') { set([0, 0, 0, 24]); set('ftypheic', 4); }
  return b;
}

export async function upload(
  path: string,
  opts: { as?: string; token?: string; type?: string; bytes?: Uint8Array; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'X-Rally': '1', 'Content-Type': opts.type || 'image/jpeg', ...(opts.headers || {}) };
  if (opts.as) headers['X-Dev-Email'] = opts.as;
  if (opts.token) headers['X-Rider-Token'] = opts.token;
  return SELF.fetch(`http://localhost${path}`, { method: 'PUT', headers, body: opts.bytes ?? photoBytes(opts.type || 'image/jpeg') });
}

// Uploads a rider photo and returns its key.
export async function riderPhoto(token: string, clientId = uuid()): Promise<string> {
  const res = await upload(`/api/rider/photo/${clientId}.jpg`, { token });
  if (res.status !== 200) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { path: string }).path;
}

export const sha = (c: string) => c.repeat(64).slice(0, 64);

export async function setSettings(values: Record<string, number | string>): Promise<void> {
  const cols = Object.keys(values);
  await env.DB.prepare(`update settings set ${cols.map((c) => `${c} = ?`).join(', ')} where id = 1`)
    .bind(...cols.map((c) => values[c]))
    .run();
}
