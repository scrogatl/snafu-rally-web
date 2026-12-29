// SPDX-License-Identifier: GPL-3.0-or-later
// Rider routes (SPEC 5.4) and the public leader board / reference photos (5.5, 5.8).
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN, SCORER, TOKEN1, TOKEN2, addClaim, call, callJson, photoBytes, riderId, riderPhoto, seed, setSettings, sha,
  upload, uuid,
} from './helpers';

beforeEach(seed);

const session = async (token = TOKEN1) => (await callJson('/api/rider/session', { token })).data;
const submit = (body: Record<string, unknown>, token = TOKEN1) => callJson('/api/rider/submit', { token, body });
const claimCount = async () => (await env.DB.prepare('select count(*) as n from claims').first<{ n: number }>())!.n;
const bonus = (s: any, code: string) => s.bonuses.find((b: any) => b.code === code);

async function send(code: string, opts: { token?: string; clientId?: string; photo?: boolean; sha?: string | null } = {}) {
  const token = opts.token ?? TOKEN1;
  const clientId = opts.clientId ?? uuid();
  const photo_path = opts.photo === false ? null : await riderPhoto(token, clientId);
  return submit({ client_id: clientId, bonus_code: code, photo_path, photo_sha256: opts.sha ?? null, note: '', taken_at: null }, token);
}

describe('session', () => {
  it('shows the rider, settings and bonuses without penalties, in order', async () => {
    await env.DB.prepare("update bonuses set sort_order = null where code = 'ABC1'").run();
    const s = await session();
    expect(s).toMatchObject({
      event_name: 'SNAFU Rally', claims_open: true, max_attempts: 3, shows_score: true, shows_status: true,
      shows_leaderboard: true,
      rider: { number: 1, name: 'Rider One' },
      score: { total: 0, base_points: 0, worst_penalty: null, bonuses_counted: 0 },
    });
    expect(s.bonuses.map((b: any) => b.code)).toEqual(['ABCD', 'WXYZ', 'ARSN', 'ABC1']);
    expect(bonus(s, 'ARSN')).toMatchObject({ is_combo: true, attempts: 0, status: null, counted: false, history: [] });
    expect(bonus(s, 'ABCD')).toMatchObject({ lat: null, lon: null, ref_photo: null });
    expect(JSON.stringify(s)).not.toMatch(/LAT1|@example\.com|22222222/);
    expect(s.server_time).toMatch(/^\d{4}-/);
  });

  it('shows history newest first, with the staff flag and reasons', async () => {
    await addClaim(TOKEN1, 'ABCD', 'denied', { reason: 'Blurry' });
    await new Promise((r) => setTimeout(r, 5));
    await addClaim(TOKEN1, 'ABCD', 'pending', { by: SCORER });
    await addClaim(TOKEN1, 'LAT1', 'approved', { by: SCORER });
    const b = bonus(await session(), 'ABCD');
    expect(b.attempts).toBe(2);
    expect(b.status).toBe('pending');
    expect(b.history.map((h: any) => [h.status, h.by_staff, h.reason])).toEqual([
      ['pending', true, null],
      ['denied', false, 'Blurry'],
    ]);
  });

  it('scores with combos and penalties', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    await addClaim(TOKEN1, 'LAT1', 'approved', { by: SCORER });
    const s = await session();
    expect(s.score).toEqual({ total: 131.25, base_points: 175, worst_penalty: -25, bonuses_counted: 3 });
    expect(bonus(s, 'ARSN')).toMatchObject({ counted: true, status: null });
  });

  it('records the visit, but not again within a minute', async () => {
    const seen = async () => (await env.DB.prepare('select last_seen_at from riders where token = ?').bind(TOKEN1).first<any>())!.last_seen_at;
    expect(await seen()).toBeNull();
    await session();
    const first = await seen();
    expect(first).toBeTruthy();
    await session();
    expect(await seen()).toBe(first);
  });

  it('hides the score and results when the admin says so', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    await addClaim(TOKEN1, 'ABC1', 'denied', { reason: 'Wrong pump' });
    await setSettings({ rider_sees_score: 0, rider_sees_status: 0 });
    const s = await session();
    expect(s.score).toBeNull();
    expect(s.shows_score).toBe(false);
    expect(s.shows_status).toBe(false);
    for (const b of s.bonuses) {
      expect(b.counted).toBe(false);
      expect([null, 'received']).toContain(b.status);
      for (const h of b.history) expect(h).toMatchObject({ status: 'received', reason: null });
    }
    // Descriptions are the admin's own text (one says "approved"); everything else must not tell.
    const text = JSON.stringify({ ...s, shows_status: null, bonuses: s.bonuses.map((b: any) => ({ ...b, description: null })) });
    expect(text).not.toMatch(/approved|denied|pending|Wrong pump|"counted":true/);
  });
});

describe('photo upload', () => {
  it('files photos by rider id and never overwrites on a retry', async () => {
    const id = uuid();
    const res = await upload(`/api/rider/photo/${id}.jpg`, { token: TOKEN1 });
    expect(await res.json()).toEqual({ path: `claims/r${await riderId(TOKEN1)}/${id}.jpg` });
    const again = await upload(`/api/rider/photo/${id}.jpg`, { token: TOKEN1, bytes: photoBytes('image/jpeg', 99) });
    expect(again.status).toBe(200);
    const obj = await env.PHOTOS.get(`claims/r${await riderId(TOKEN1)}/${id}.jpg`);
    expect(obj!.size).toBe(64);
    expect(obj!.httpMetadata!.contentType).toBe('image/jpeg');
  });

  it('checks size, type and the first bytes', async () => {
    const path = () => `/api/rider/photo/${uuid()}.jpg`;
    const notPhoto = { error: 'That file is not a photo.' };
    expect(await (await upload(path(), { token: TOKEN1, type: 'text/html', bytes: new TextEncoder().encode('<html>') })).json()).toEqual(notPhoto);
    expect(await (await upload(path(), { token: TOKEN1, bytes: new TextEncoder().encode('<html><script>') })).json()).toEqual(notPhoto);
    expect((await upload(path(), { token: TOKEN1, bytes: new Uint8Array(0) })).status).toBe(400);
    const big = await upload(path(), { token: TOKEN1, bytes: photoBytes('image/jpeg', 10 * 1024 * 1024 + 1) });
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'Photos must be under 10 MB.' });
    for (const type of ['image/png', 'image/webp', 'image/heic']) {
      expect((await upload(path(), { token: TOKEN1, type })).status).toBe(200);
    }
    expect((await upload(path(), { token: TOKEN1, type: 'image/png' , bytes: photoBytes('image/jpeg') })).status).toBe(400);
  });

  it('wants a uuid and a plain extension', async () => {
    expect((await upload('/api/rider/photo/nope.jpg', { token: TOKEN1 })).status).toBe(400);
    expect((await upload(`/api/rider/photo/${uuid()}.toolong`, { token: TOKEN1 })).status).toBe(400);
  });
});

describe('submit', () => {
  it('adds a pending claim with the photo, note, time and fingerprint', async () => {
    const id = uuid();
    const path = await riderPhoto(TOKEN1, id);
    const r = await submit({ client_id: id, bonus_code: ' abcd ', photo_path: path, photo_sha256: sha('a'), note: '  hi  ', taken_at: '2026-05-01T12:00:00Z' });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ status: 'pending', duplicate: false, same_photo: false });
    const c = await env.DB.prepare('select * from claims where id = ?').bind(r.data.claim_id).first<any>();
    expect(c).toMatchObject({ bonus_code: 'ABCD', photo_path: path, note: 'hi', photo_sha256: sha('a'), taken_at: '2026-05-01T12:00:00.000Z', submitted_by: 'rider 1', last_actor: 'rider 1' });
  });

  it('applies the rules in order with the exact messages', async () => {
    const err = (r: any) => [r.status, r.data.error];
    expect(err(await submit({ client_id: 'x', bonus_code: 'ABCD' }))).toEqual([400, 'Bad request.']);
    expect(err(await submit({ client_id: uuid(), bonus_code: 'ABCD', photo_sha256: 'XYZ' }))).toEqual([400, 'Bad request.']);
    expect(err(await send('NOPE'))).toEqual([400, 'Unknown bonus code NOPE.']);
    expect(err(await send('LAT1'))).toEqual([400, 'Unknown bonus code LAT1.']);
    expect(err(await send('ABCD', { photo: false }))).toEqual([400, 'A photo is required for bonus ABCD.']);
    expect((await send('ARSN', { photo: false })).status).toBe(200); // a combo needs no photo
    const other = await riderPhoto(TOKEN2);
    expect(err(await submit({ client_id: uuid(), bonus_code: 'ABCD', photo_path: other }))).toEqual([400, 'Photo does not belong to this rider.']);
    const missing = `claims/r${await riderId(TOKEN1)}/${uuid()}.jpg`;
    expect(err(await submit({ client_id: uuid(), bonus_code: 'ABCD', photo_path: missing }))).toEqual([400, 'Photo does not belong to this rider.']);
    const sneaky = `claims/r${await riderId(TOKEN1)}/../r2/x.jpg`;
    expect(err(await submit({ client_id: uuid(), bonus_code: 'ABCD', photo_path: sneaky }))).toEqual([400, 'Photo does not belong to this rider.']);
  });

  it('limits attempts and refuses an approved bonus', async () => {
    for (let i = 0; i < 3; i++) expect((await send('WXYZ')).status).toBe(200);
    expect((await send('WXYZ')).data.error).toBe('You have used all 3 attempts for bonus WXYZ. See rally staff.');
    await addClaim(TOKEN1, 'ABCD', 'approved');
    expect((await send('ABCD')).data.error).toBe('Bonus ABCD is already approved for you.');
    await setSettings({ rider_sees_status: 0 });
    expect((await send('ABCD')).data.error).toBe('Bonus ABCD was already received. No need to send it again.');
  });

  it('refuses when claims are closed', async () => {
    await setSettings({ claims_open: 0 });
    expect((await send('ABCD')).data.error).toBe('Claims are closed.');
  });

  it('answers a retry of the same send as a duplicate, using no attempt, even after claims close', async () => {
    const id = uuid();
    const path = await riderPhoto(TOKEN1, id);
    const body = { client_id: id, bonus_code: 'ABCD', photo_path: path };
    const first = await submit(body);
    await setSettings({ claims_open: 0 });
    const again = await submit(body);
    expect(again.data).toEqual({ claim_id: first.data.claim_id, status: 'pending', duplicate: true, same_photo: false });
    expect(await claimCount()).toBe(1);
    await setSettings({ rider_sees_status: 0 });
    expect((await submit(body)).data.status).toBe('received');
  });

  it('refuses another rider reusing a client id', async () => {
    const id = uuid();
    await send('ABCD', { clientId: id });
    const path = await riderPhoto(TOKEN2);
    expect((await submit({ client_id: id, bonus_code: 'ABCD', photo_path: path }, TOKEN2)).data.error).toBe('Duplicate submission id.');
  });

  it('answers the same photo for the same bonus as a duplicate, also for a denied claim', async () => {
    const first = await send('ABCD', { sha: sha('c') });
    await env.DB.prepare("update claims set status = 'denied', reason = 'x', last_actor = ? where id = ?").bind(SCORER, first.data.claim_id).run();
    const again = await send('ABCD', { sha: sha('c') });
    expect(again.data).toEqual({ claim_id: first.data.claim_id, status: 'denied', duplicate: true, same_photo: true });
    expect(await claimCount()).toBe(1);
    // The same photo for another bonus is a new claim.
    expect((await send('WXYZ', { sha: sha('c') })).data.duplicate).toBe(false);
    // A different photo is a new attempt.
    expect((await send('ABCD', { sha: sha('d') })).data.duplicate).toBe(false);
  });

  it('a combo sent again is a new attempt', async () => {
    await send('ARSN', { photo: false });
    const again = await send('ARSN', { photo: false });
    expect(again.data.duplicate).toBe(false);
    expect(await claimCount()).toBe(2);
  });

  it('two sends at once with the same client id or photo make one claim, and both succeed', async () => {
    const id = uuid();
    const path = await riderPhoto(TOKEN1, id);
    const body = { client_id: id, bonus_code: 'ABCD', photo_path: path };
    const both = await Promise.all([submit(body), submit(body)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(new Set(both.map((r) => r.data.claim_id)).size).toBe(1);
    const p1 = await riderPhoto(TOKEN1);
    const p2 = await riderPhoto(TOKEN1);
    const two = await Promise.all([
      submit({ client_id: uuid(), bonus_code: 'WXYZ', photo_path: p1, photo_sha256: sha('e') }),
      submit({ client_id: uuid(), bonus_code: 'WXYZ', photo_path: p2, photo_sha256: sha('e') }),
    ]);
    expect(two.map((r) => r.status)).toEqual([200, 200]);
    expect(await claimCount()).toBe(2);
  });

  it('different sends at once cannot pass the attempt limit', async () => {
    await setSettings({ max_attempts: 2 });
    const paths = await Promise.all([1, 2, 3, 4].map(() => riderPhoto(TOKEN1)));
    const res = await Promise.all(paths.map((p) => submit({ client_id: uuid(), bonus_code: 'ABCD', photo_path: p })));
    expect(res.filter((r) => r.status === 200).length).toBe(2);
    expect(await claimCount()).toBe(2);
  });
});

describe('own photos', () => {
  it('shows the rider their own photos, including ones staff added', async () => {
    const r = await send('ABCD');
    const path = (await env.DB.prepare('select photo_path from claims where id = ?').bind(r.data.claim_id).first<any>())!.photo_path;
    const res = await call(`/api/rider/photo?path=${encodeURIComponent(path)}`, { token: TOKEN1 });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect((await call(`/api/rider/photo?path=${encodeURIComponent(path)}`, { token: TOKEN2 })).status).toBe(404);
    const staff = await upload(`/api/staff/photo/${uuid()}.jpg`, { as: SCORER });
    const staffPath = ((await staff.json()) as any).path;
    expect((await call(`/api/rider/photo?path=${encodeURIComponent(staffPath)}`, { token: TOKEN1 })).status).toBe(404);
    await callJson('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'WXYZ', photo_path: staffPath } });
    expect((await call(`/api/rider/photo?path=${encodeURIComponent(staffPath)}`, { token: TOKEN1 })).status).toBe(200);
    expect(await callJson('/api/rider/photo?path=', { token: TOKEN1 })).toEqual({ status: 404, data: { error: 'Photo not found.' } });
  });

  it('a new link refuses the old token, and keeps the photos', async () => {
    const r = await send('ABCD');
    const path = (await env.DB.prepare('select photo_path from claims where id = ?').bind(r.data.claim_id).first<any>())!.photo_path;
    const { data } = await callJson('/api/staff/admin/riders/1/new-link', { as: ADMIN, body: {} });
    expect((await call('/api/rider/session', { token: TOKEN1 })).status).toBe(401);
    expect((await call(`/api/rider/photo?path=${encodeURIComponent(path)}`, { token: data.token })).status).toBe(200);
  });
});

describe('public', () => {
  it('ranks the leader board, ties share a place', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await addClaim(TOKEN2, 'ABCD', 'approved');
    await env.DB.prepare("insert into riders (rider_number, name, token) values (3, 'Three', ?)").bind(uuid()).run();
    const { data } = await callJson('/api/public/leaderboard');
    expect(data.rows).toEqual([
      { finish: 1, rider_number: 1, name: 'Rider One', score: 100, bonuses_counted: 1 },
      { finish: 1, rider_number: 2, name: 'Rider Two', score: 100, bonuses_counted: 1 },
      { finish: 3, rider_number: 3, name: 'Three', score: 0, bonuses_counted: 0 },
    ]);
  });

  it('hides the public leader board when it is switched off, but not from scorers', async () => {
    await setSettings({ public_leaderboard: 0 });
    expect(await callJson('/api/public/leaderboard')).toEqual({
      status: 403, data: { error: 'The leader board is hidden until the results are announced.', hidden: true },
    });
    expect((await callJson('/api/staff/leaderboard', { as: SCORER })).data.rows).toHaveLength(2);
    // Riders still see their own score: the two settings are separate.
    expect(await session()).toMatchObject({ shows_score: true, shows_leaderboard: false });
  });

  it('hiding the rider score leaves the public leader board as it is', async () => {
    await setSettings({ rider_sees_score: 0 });
    expect((await callJson('/api/public/leaderboard')).status).toBe(200);
  });

  it('serves only reference photos in use', async () => {
    const res = await upload('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN });
    const { path } = (await res.json()) as any;
    const ok = await call(`/photos/ref/${path}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    await env.PHOTOS.put('bonus/WXYZ/unused.jpg', photoBytes());
    expect((await call('/photos/ref/bonus/WXYZ/unused.jpg')).status).toBe(404);
    const riderKey = await riderPhoto(TOKEN1);
    expect((await call(`/photos/ref/${riderKey}`)).status).toBe(404);
    expect((await call(`/photos/ref/bonus/../${riderKey}`)).status).toBe(404);
  });
});
