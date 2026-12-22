// SPDX-License-Identifier: GPL-3.0-or-later
// Scouters and reference photo candidates (SPEC 12.1, 12.6).
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, SCORER, SCOUTER, STRANGER, call, callJson, seed, upload, uuid } from './helpers';

beforeEach(seed);

const OTHER = 'other.scout@example.com';

async function scoutPhoto(code: string, as = SCOUTER, clientId = uuid()) {
  const res = await upload(`/api/staff/scout/photo/${code}/${clientId}.jpg`, { as });
  if (res.status !== 200) throw new Error(`upload ${res.status}: ${await res.text()}`);
  return { clientId, path: ((await res.json()) as any).path as string };
}

async function send(code: string, as = SCOUTER) {
  const { clientId, path } = await scoutPhoto(code, as);
  return callJson('/api/staff/scout/submit', { as, body: { client_id: clientId, bonus_code: code, photo_path: path, note: ' ok ' } });
}

const session = async (as = SCOUTER) => (await callJson('/api/staff/scout/session', { as })).data;
const decide = (id: string, approve: boolean, reason: string | null = null, as = ADMIN) =>
  callJson(`/api/staff/admin/candidates/${id}/decide`, { as, body: { approve, reason } });
const cand = async (id: string) => env.DB.prepare('select * from ref_candidates where id = ?').bind(id).first<any>();

beforeEach(async () => {
  await env.DB.prepare("insert into scouters (email, name) values (?, 'Olive Other')").bind(OTHER).run();
});

describe('scouter session', () => {
  it('lists only bonuses that take a photo, with done, waiting and own history', async () => {
    await send('ABCD', OTHER);
    const mine = await send('WXYZ');
    await decide(mine.data.candidate_id, false, 'Too dark');
    const s = await session();
    expect(s.me).toEqual({ email: SCOUTER, name: 'Sam Scout' });
    expect(s.bonuses.map((b: any) => b.code)).toEqual(['ABCD', 'WXYZ', 'ABC1']);
    expect(s.bonuses[0]).toMatchObject({ done: false, waiting: 1, mine: [] });
    expect(s.bonuses[1].mine).toEqual([
      { status: 'rejected', submitted_at: expect.any(String), photo_url: expect.stringMatching(/^\/api\/staff\/photo\?path=scout%2FWXYZ%2F/), reason: 'Too dark' },
    ]);
    expect(JSON.stringify(s)).not.toContain(OTHER);
  });

  it('is for scouters only', async () => {
    for (const as of [SCORER, ADMIN, STRANGER]) expect((await call('/api/staff/scout/session', { as })).status).toBe(403);
    expect((await call('/api/staff/scout/session')).status).toBe(401);
  });
});

describe('scouter submit', () => {
  it('sends a candidate and answers a retry as a duplicate', async () => {
    const { clientId, path } = await scoutPhoto('ABCD');
    const body = { client_id: clientId, bonus_code: 'abcd', photo_path: path, note: ' at noon ', taken_at: '2026-04-01T10:00:00Z' };
    const first = await callJson('/api/staff/scout/submit', { as: SCOUTER, body });
    expect(first.data).toMatchObject({ status: 'pending', duplicate: false });
    const again = await callJson('/api/staff/scout/submit', { as: SCOUTER, body });
    expect(again.data).toEqual({ candidate_id: first.data.candidate_id, status: 'pending', duplicate: true });
    expect(await cand(first.data.candidate_id)).toMatchObject({ note: 'at noon', submitted_by: SCOUTER, taken_at: '2026-04-01T10:00:00.000Z' });
    expect((await callJson('/api/staff/scout/submit', { as: OTHER, body })).data.error).toBe('Duplicate submission id.');
  });

  it('applies the rules in order', async () => {
    const err = async (code: string, path?: string) => {
      const p = path ?? (await scoutPhoto(/^[A-Z]{3}[A-Z0-9]$/.test(code) ? code : 'ABCD')).path;
      return (await callJson('/api/staff/scout/submit', { as: SCOUTER, body: { client_id: uuid(), bonus_code: code, photo_path: p } })).data.error;
    };
    expect(await err('NOPE')).toBe('Unknown bonus code NOPE.');
    expect(await err('LAT1')).toBe('Bonus LAT1 does not need a reference photo.');
    expect(await err('ARSN')).toBe('Bonus ARSN does not need a reference photo.');
    expect(await err('ABCD', (await scoutPhoto('WXYZ')).path)).toBe('Photo is not in the folder for bonus ABCD.');
    expect(await err('ABCD', `scout/ABCD/${uuid()}.jpg`)).toBe('Photo is not in the folder for bonus ABCD.');
    await send('ABCD');
    expect(await err('ABCD')).toBe('Your photo for ABCD is already waiting for review.');
    await upload('/api/staff/admin/bonuses/WXYZ/photo', { as: ADMIN });
    expect(await err('WXYZ')).toBe('Bonus WXYZ already has an approved reference photo. Thanks - pick another one.');
  });

  it('uploads only under scout/<CODE>/ and never overwrites', async () => {
    const id = uuid();
    await upload(`/api/staff/scout/photo/ABCD/${id}.jpg`, { as: SCOUTER });
    const big = new Uint8Array(200);
    big.set([0xff, 0xd8, 0xff]);
    await upload(`/api/staff/scout/photo/ABCD/${id}.jpg`, { as: SCOUTER, bytes: big });
    expect((await env.PHOTOS.head(`scout/ABCD/${id}.jpg`))!.size).toBe(64);
    expect((await upload(`/api/staff/scout/photo/abcd/${uuid()}.jpg`, { as: SCOUTER })).status).toBe(400);
    expect((await upload(`/api/staff/scout/photo/ABCD/${uuid()}.jpg`, { as: SCORER })).status).toBe(403);
  });
});

describe('review', () => {
  it('only admins decide; reject needs a reason', async () => {
    const s = await send('ABCD');
    const id = s.data.candidate_id;
    expect((await decide(id, true, null, SCORER)).status).toBe(403);
    expect((await decide(id, true, null, SCOUTER)).status).toBe(403);
    expect((await decide(id, false, ' ')).data.error).toBe('Enter a reason to reject.');
    expect((await decide(id, false, 'Blurry')).data).toEqual({ status: 'rejected', replaced: false });
    expect((await decide(id, true)).data.error).toBe('This photo was already decided.');
    expect(await decide(uuid(), true)).toEqual({ status: 404, data: { error: 'Photo not found.' } });
  });

  it('approving copies the file, sets the reference photo and closes the others', async () => {
    const a = await send('ABCD');
    const b = await send('ABCD', OTHER);
    expect((await decide(a.data.candidate_id, true)).data).toEqual({ status: 'approved', replaced: false });
    const won = await cand(a.data.candidate_id);
    expect(won.status).toBe('approved');
    expect(won.ref_path).toMatch(/^bonus\/ABCD\/[0-9a-f-]{36}\.jpg$/);
    expect(await env.PHOTOS.head(won.ref_path)).not.toBeNull();
    expect(await env.PHOTOS.head(won.photo_path)).not.toBeNull(); // the original stays
    const bonus = await env.DB.prepare("select ref_photo_path, updated_by from bonuses where code = 'ABCD'").first<any>();
    expect(bonus).toEqual({ ref_photo_path: won.ref_path, updated_by: ADMIN });
    expect(await cand(b.data.candidate_id)).toMatchObject({ status: 'closed', reason: 'Another photo was chosen as the reference photo.' });
    expect((await call(`/photos/ref/${won.ref_path}`)).status).toBe(200);
  });

  it('approving over an existing photo replaces it and deletes the old file', async () => {
    // Through the pages a new photo closes every pending one, so set this state up directly.
    const c = await send('ABCD');
    const old = 'bonus/ABCD/old.jpg';
    await env.PHOTOS.put(old, new Uint8Array([0xff, 0xd8, 0xff]));
    await env.DB.prepare("update bonuses set ref_photo_path = ? where code = 'ABCD'").bind(old).run();
    await env.DB.prepare("update ref_candidates set status = 'pending', reason = null where id = ?").bind(c.data.candidate_id).run();
    expect((await decide(c.data.candidate_id, true)).data).toEqual({ status: 'approved', replaced: true });
    expect(await env.PHOTOS.head(old)).toBeNull();
  });

  it('a candidate decided meanwhile leaves no copy behind', async () => {
    const c = await send('ABCD');
    const id = c.data.candidate_id;
    const res = await Promise.all([decide(id, true), decide(id, true)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 400]);
    const { objects } = await env.PHOTOS.list({ prefix: 'bonus/ABCD/' });
    expect(objects).toHaveLength(1);
  });

  it('an admin upload closes pending candidates; removing the photo reopens the bonus', async () => {
    const a = await send('ABCD');
    await decide(a.data.candidate_id, true);
    const p = await send('WXYZ');
    await upload('/api/staff/admin/bonuses/WXYZ/photo', { as: ADMIN });
    expect((await cand(p.data.candidate_id)).status).toBe('closed');
    await callJson('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN, method: 'DELETE' });
    expect((await cand(a.data.candidate_id)).status).toBe('closed');
    const s = await session();
    expect(s.bonuses.find((b: any) => b.code === 'ABCD').done).toBe(false);
  });

  it('lists pending and decided candidates for admins', async () => {
    const a = await send('ABCD');
    const pending = (await callJson('/api/staff/admin/candidates?view=pending', { as: ADMIN })).data;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ id: a.data.candidate_id, bonus_code: 'ABCD', bonus_name: 'Old mill', scouter_name: 'Sam Scout', scouter_email: SCOUTER, current_ref_url: null, note: 'ok' });
    expect((await call(pending[0].photo_url, { as: ADMIN })).status).toBe(200);
    expect((await call(pending[0].photo_url, { as: SCOUTER })).status).toBe(200);
    expect((await call(pending[0].photo_url, { as: OTHER })).status).toBe(404);
    expect((await call(pending[0].photo_url, { as: SCORER })).status).toBe(404);
    await decide(a.data.candidate_id, false, 'Dark');
    const decided = (await callJson('/api/staff/admin/candidates?view=decided', { as: ADMIN })).data;
    expect(decided[0]).toMatchObject({ status: 'rejected', bonus_code: 'ABCD', decided_by: ADMIN, reason: 'Dark' });
  });

  it('deleting a bonus removes its candidates', async () => {
    await send('ABC1');
    await callJson('/api/staff/admin/bonuses/ABC1', { as: ADMIN, method: 'DELETE' });
    expect((await env.DB.prepare('select count(*) as n from ref_candidates').first<any>()).n).toBe(0);
  });
});

describe('scouters list and board', () => {
  it('admins add, rename and remove scouters', async () => {
    const add = (b: any) => callJson('/api/staff/admin/scouters', { as: ADMIN, body: b });
    expect((await add({ email: 'nope', name: 'x' })).data.error).toBe('Enter an email address.');
    expect((await add({ email: 'New@Example.com', name: ' ' })).data.error).toBe('Enter a name.');
    expect((await add({ email: 'New@Example.com', name: 'Nia' })).data).toEqual({ email: 'new@example.com', name: 'Nia' });
    expect((await add({ email: 'new@example.com', name: 'Nia' })).data.error).toBe('new@example.com is already used.');
    expect((await callJson(`/api/staff/admin/scouters/${encodeURIComponent('new@example.com')}`, { as: ADMIN, method: 'PUT', body: { name: 'Nia N' } })).data.name).toBe('Nia N');
    await send('ABCD', OTHER);
    expect((await callJson(`/api/staff/admin/scouters/${encodeURIComponent(OTHER)}`, { as: ADMIN, method: 'DELETE' })).data).toEqual({ deleted: 1 });
    expect((await env.DB.prepare('select count(*) as n from ref_candidates').first<any>()).n).toBe(1);
    const list = (await callJson('/api/staff/admin/scouters', { as: ADMIN })).data;
    expect(list.map((s: any) => s.name)).toEqual(['Nia N', 'Sam Scout']);
  });

  it('the scouter board counts approved photos, also replaced ones, names only', async () => {
    const a = await send('ABCD');
    await decide(a.data.candidate_id, true);
    await send('WXYZ');
    await upload('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN }); // replaces Sam's photo
    const board = (await callJson('/api/staff/scout/leaderboard', { as: OTHER })).data.rows;
    expect(board).toEqual([
      { finish: 1, name: 'Sam Scout', approved: 1, sent: 2 },
      { finish: 2, name: 'Olive Other', approved: 0, sent: 0 },
    ]);
    expect((await call('/api/staff/scout/leaderboard', { as: ADMIN })).status).toBe(200);
    expect((await call('/api/staff/scout/leaderboard', { as: SCORER })).status).toBe(403);
    expect((await call('/api/staff/scout/leaderboard')).status).toBe(401);
  });
});
