// SPDX-License-Identifier: GPL-3.0-or-later
// Admin routes (SPEC 5.7).
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, SCORER, TOKEN1, addClaim, call, callJson, photoBytes, seed, upload } from './helpers';

beforeEach(seed);

const admin = (path: string, body?: unknown, method?: string) => callJson(path, { as: ADMIN, body, method });
const count = async (table: string) => (await env.DB.prepare(`select count(*) as n from ${table}`).first<{ n: number }>())!.n;

describe('settings', () => {
  it('saves and checks the settings', async () => {
    const save = (b: any) => admin('/api/staff/settings', b, 'PUT');
    const ok = { event_name: ' Spring Run ', max_attempts: '5', claims_open: false, rider_sees_score: true, rider_sees_status: false };
    expect((await save(ok)).data).toEqual({
      event_name: 'Spring Run', max_attempts: 5, claims_open: false, rider_sees_score: true, rider_sees_status: false,
      max_ref_photos: 5, public_leaderboard: true,
    });
    // The photo limit and the public board are saved apart from the rider score.
    expect((await save({ ...ok, max_ref_photos: '8', public_leaderboard: false })).data).toMatchObject({
      rider_sees_score: true, max_ref_photos: 8, public_leaderboard: false,
    });
    // Left out: kept as they are.
    expect((await save(ok)).data).toMatchObject({ max_ref_photos: 8, public_leaderboard: false });
    for (const bad of [0, 21, 1.5, 'x']) {
      expect((await save({ ...ok, max_ref_photos: bad })).data.error).toBe('Photos per bonus must be a whole number from 1 to 20.');
    }
    expect((await save({ ...ok, event_name: ' ' })).data.error).toBe('Enter an event name.');
    for (const bad of [0, 11, 2.5, 'x']) {
      expect((await save({ ...ok, max_attempts: bad })).data.error).toBe('Attempts allowed must be a whole number from 1 to 10.');
    }
    expect((await callJson('/api/staff/settings', { as: SCORER, body: ok, method: 'PUT' })).status).toBe(403);
  });
});

describe('riders', () => {
  it('adds, edits and deletes riders, with plain messages', async () => {
    const a = await admin('/api/staff/admin/riders', { rider_number: 7, name: ' Bob ', email: 'Bob@Example.com' });
    expect(a.data).toMatchObject({ rider_number: 7, name: 'Bob', email: 'bob@example.com' });
    expect(a.data.token).toMatch(/^[0-9a-f-]{36}$/);
    expect((await admin('/api/staff/admin/riders', { rider_number: 7, name: 'x' })).data.error).toBe('Rider number 7 is already used.');
    expect((await admin('/api/staff/admin/riders', { rider_number: 0, name: 'x' })).data.error).toBe('Rider number must be a whole number above 0.');
    expect((await admin('/api/staff/admin/riders', { rider_number: 8, name: ' ' })).data.error).toBe('Enter a name.');
    const e = await admin(`/api/staff/admin/riders/${a.data.id}`, { rider_number: 9, name: 'Robert', email: '' }, 'PUT');
    expect(e.data).toMatchObject({ rider_number: 9, name: 'Robert', email: null, token: a.data.token });
    expect((await admin(`/api/staff/admin/riders/${a.data.id}`, { rider_number: 1, name: 'x' }, 'PUT')).data.error).toBe('Rider number 1 is already used.');
    expect((await admin('/api/staff/admin/riders/9999', { rider_number: 50, name: 'x' }, 'PUT')).status).toBe(404);
    const list = (await admin('/api/staff/admin/riders')).data;
    expect(list.map((r: any) => r.rider_number)).toEqual([1, 2, 9]);
    expect(list[0].token).toBe(TOKEN1);
    await addClaim(TOKEN1, 'ABCD');
    const one = list[0].id;
    expect((await admin(`/api/staff/admin/riders/${one}`, undefined, 'DELETE')).data).toEqual({ deleted: 1 });
    expect(await count('claims')).toBe(0);
  });

  it('new link replaces the token', async () => {
    const { data } = await admin('/api/staff/admin/riders/1/new-link', {});
    expect(data.token).not.toBe(TOKEN1);
    expect((await admin('/api/staff/admin/riders/99/new-link', {})).data.error).toBe('Rider 99 not found.');
  });

  it('imports riders all or nothing, keeping tokens', async () => {
    const bad = await admin('/api/staff/admin/import/riders', { rows: [
      { rider_number: '5', name: 'Five' },
      { rider_number: 'x', name: '' },
      { rider_number: '5', name: 'Again' },
    ] });
    expect(bad.data.error).toBe('Row 3: rider number "x" is not a whole number\nRow 3: name is blank\nRow 4: rider 5 appears twice');
    expect(await count('riders')).toBe(2);
    const ok = await admin('/api/staff/admin/import/riders', { rows: [
      { rider_number: 1, name: 'Renamed', email: 'NEW@example.com' },
      { rider_number: '15', name: 'Ana Diaz', email: '' },
    ] });
    expect(ok.data).toEqual({ imported: 2 });
    const one = await env.DB.prepare('select name, email, token from riders where rider_number = 1').first<any>();
    expect(one).toEqual({ name: 'Renamed', email: 'new@example.com', token: TOKEN1 });
    expect(await count('riders')).toBe(3);
  });

  it('shows at most 20 problems', async () => {
    const rows = Array.from({ length: 25 }, () => ({ rider_number: 'x', name: 'n' }));
    const msg = (await admin('/api/staff/admin/import/riders', { rows })).data.error.split('\n');
    expect(msg).toHaveLength(21);
    expect(msg[20]).toBe('...and 5 more');
  });
});

describe('bonuses', () => {
  it('adds, edits and deletes bonuses', async () => {
    expect((await admin('/api/staff/admin/bonuses', { code: 'ab', points: 1 })).data.error).toBe(
      'Bonus codes are 4 letters, or 3 letters and a digit, like ABCD or ABC1.',
    );
    expect((await admin('/api/staff/admin/bonuses', { code: 'ABCD', points: 1 })).data.error).toBe('Bonus ABCD is already used.');
    expect((await admin('/api/staff/admin/bonuses', { code: 'QRST', points: 'x' })).data.error).toBe('Points must be a whole number.');
    const a = await admin('/api/staff/admin/bonuses', { code: 'qrst', points: '40', name: 'Tower', description: '', sort_order: '' });
    expect(a.data).toMatchObject({ code: 'QRST', points: 40, name: 'Tower', description: null, sort_order: null });
    const e = await admin('/api/staff/admin/bonuses/QRST', { points: -10, name: 'Late', sort_order: 9 }, 'PUT');
    expect(e.data).toMatchObject({ code: 'QRST', points: -10, sort_order: 9 });
    expect((await admin('/api/staff/admin/bonuses/NOPE', { points: 1 }, 'PUT')).status).toBe(404);
    expect((await admin('/api/staff/admin/bonuses/QRST', undefined, 'DELETE')).data).toEqual({ deleted: 1 });
    await addClaim(TOKEN1, 'ABCD');
    expect((await admin('/api/staff/admin/bonuses/ABCD', undefined, 'DELETE')).data.error).toBe(
      'Bonus ABCD has claims, so it cannot be deleted. Delete its claims first (Delete -> All claims).',
    );
  });

  it('sets, replaces and removes the reference photo, deleting old files', async () => {
    const first = (await (await upload('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN })).json()) as any;
    expect(first.path).toMatch(/^bonus\/ABCD\/[0-9a-f-]{36}\.jpg$/);
    const second = (await (await upload('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN, type: 'image/png' })).json()) as any;
    expect(second.path).toMatch(/\.png$/);
    expect(await env.PHOTOS.head(first.path)).toBeNull();
    expect(await env.PHOTOS.head(second.path)).not.toBeNull();
    expect((await admin('/api/staff/admin/bonuses/ABCD/photo', undefined, 'DELETE')).data).toEqual({ removed: true });
    expect(await env.PHOTOS.head(second.path)).toBeNull();
    const b = await env.DB.prepare("select ref_photo_path, updated_by from bonuses where code = 'ABCD'").first<any>();
    expect(b).toEqual({ ref_photo_path: null, updated_by: ADMIN });
    expect((await upload('/api/staff/admin/bonuses/NOPE/photo', { as: ADMIN })).status).toBe(404);
    expect((await upload('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN, bytes: new TextEncoder().encode('<svg>') })).status).toBe(400);
  });

  it('deleting a bonus deletes its photo file', async () => {
    const up = (await (await upload('/api/staff/admin/bonuses/ABC1/photo', { as: ADMIN })).json()) as any;
    await admin('/api/staff/admin/bonuses/ABC1', undefined, 'DELETE');
    expect(await env.PHOTOS.head(up.path)).toBeNull();
  });

  it('imports bonuses in row order, all or nothing', async () => {
    const bad = await admin('/api/staff/admin/import/bonuses', { rows: [{ code: 'ab', points: '1' }, { code: 'QRST', points: '1.5' }] });
    expect(bad.data.error).toBe('Row 2: "AB" is not 4 letters or 3 letters + 1 digit\nRow 3: points "1.5" is not a whole number');
    const ok = await admin('/api/staff/admin/import/bonuses', { rows: [
      { code: 'qrst', points: '5', name: 'New' }, { code: 'ABCD', points: '120', name: 'Old mill' },
    ] });
    expect(ok.data).toEqual({ imported: 2 });
    const rows = (await env.DB.prepare("select code, points, sort_order from bonuses where code in ('QRST', 'ABCD') order by sort_order").all()).results;
    expect(rows).toEqual([{ code: 'QRST', points: 5, sort_order: 1 }, { code: 'ABCD', points: 120, sort_order: 2 }]);
  });

  it('keeps a location as a checked pair on add and edit', async () => {
    const add = (b: any) => admin('/api/staff/admin/bonuses', { code: 'QRST', points: 5, ...b });
    const LAT = 'Latitude must be from -90 to 90, like 31.99015 or N31 59.409.';
    expect((await add({ lat: '91', lon: '0' })).data.error).toBe(LAT);
    expect((await add({ lat: '45', lon: '-181' })).data.error).toBe('Longitude must be from -180 to 180, like -81.0854 or W081 05.123.');
    expect((await add({ lat: 'north', lon: '1' })).data.error).toBe(LAT);
    expect((await add({ lat: 'E31 59.409', lon: '1' })).data.error).toBe(LAT);
    expect((await add({ lat: '45', lon: '' })).data.error).toBe('Enter both latitude and longitude, or neither.');
    expect((await add({ lat: ' 44.2601 ', lon: -72.5754 })).data).toMatchObject({ lat: 44.2601, lon: -72.5754 });
    // Degrees and minutes, as GPS units and rally books write them
    const dm = await admin('/api/staff/admin/bonuses/QRST', { points: 5, lat: "N31\u00b0 59.409'", lon: "W081\u00b0 05.123'" }, 'PUT');
    expect(dm.data).toMatchObject({ lat: 31.99015, lon: -81.085383 });
    const e = await admin('/api/staff/admin/bonuses/QRST', { points: 5, lat: '', lon: '' }, 'PUT');
    expect(e.data).toMatchObject({ lat: null, lon: null });
  });

  it('imports a location; blank name, description or location keep what the bonus has', async () => {
    await env.DB.prepare("update bonuses set lat = 1.5, lon = 2.5 where code = 'ABCD'").run();
    const bad = await admin('/api/staff/admin/import/bonuses', { rows: [
      { code: 'QRST', points: '1', lat: '99', lon: '1' }, { code: 'QRSU', points: '1', lat: '', lon: '7' },
    ] });
    expect(bad.data.error).toBe(
      'Row 2: latitude must be from -90 to 90, like 31.99015 or N31 59.409\nRow 3: enter both latitude and longitude, or neither',
    );
    const ok = await admin('/api/staff/admin/import/bonuses', { rows: [
      { code: 'ABCD', points: '100', name: '', description: null, lat: '', lon: '' },
      { code: 'WXYZ', points: '50', name: 'Bridge', lat: "N44\u00b0 06'", lon: "W072\u00b0 12'" },
      { code: 'QRST', points: '5' },
    ] });
    expect(ok.data).toEqual({ imported: 3 });
    const row = (code: string) => env.DB.prepare('select name, description, lat, lon from bonuses where code = ?').bind(code).first<any>();
    expect(await row('ABCD')).toEqual({ name: 'Old mill', description: 'Photo of the water wheel with your rally flag', lat: 1.5, lon: 2.5 });
    expect(await row('WXYZ')).toMatchObject({ name: 'Bridge', lat: 44.1, lon: -72.2 });
    expect(await row('QRST')).toEqual({ name: null, description: null, lat: null, lon: null });
  });
});

describe('combos', () => {
  it('sets a combo with plain rules', async () => {
    const set = (code: string, members: unknown) => admin(`/api/staff/admin/combos/${code}`, { members }, 'PUT');
    expect((await set('ABC1', [' abcd', 'WXYZ', 'WXYZ', ''])).data).toEqual({ members: 2 });
    expect((await set('QRST', ['ABCD', 'WXYZ'])).data.error).toBe('Bonus QRST not found. Add the combo as a bonus first.');
    expect((await set('ABC1', ['ABC1', 'ABCD'])).data.error).toBe('A combo cannot include itself.');
    expect((await set('ABC1', ['NOPE', 'ABCD', 'ZZZ9'])).data.error).toBe('Bonus not found: NOPE, ZZZ9.');
    expect((await set('ABC1', ['ABCD'])).data.error).toBe('A combo needs at least 2 bonuses.');
    expect((await set('ABC1', [])).data).toEqual({ members: 0 });
    expect(await count('combo_members')).toBe(2); // ARSN's two stay
  });

  it('imports combos, replacing all, after checking every row', async () => {
    const bad = await admin('/api/staff/admin/import/combos', { rows: [
      { combo_code: 'ABC1', member_code: 'ABCD' }, { combo_code: 'NOPE', member_code: 'ABC1' }, { combo_code: 'ABC1', member_code: 'ABC1' },
      { combo_code: 'abc1', member_code: 'abcd' },
    ] });
    expect(bad.data.error).toBe([
      'Row 3: combo NOPE is not an imported bonus', 'Row 4: a combo cannot include itself', 'Row 5: ABC1/ABCD appears twice',
    ].join('\n'));
    expect(await count('combo_members')).toBe(2);
    const ok = await admin('/api/staff/admin/import/combos', { rows: [{ combo_code: 'ABC1', member_code: 'ABCD' }, { combo_code: 'ABC1', member_code: 'WXYZ' }] });
    expect(ok.data).toEqual({ imported: 2 });
    const rows = (await env.DB.prepare('select combo_code from combo_members group by combo_code').all()).results;
    expect(rows).toEqual([{ combo_code: 'ABC1' }]);
  });
});

describe('delete all', () => {
  const del = (what: string, confirm: string) => admin('/api/staff/admin/delete-all', { what, confirm });

  it('needs the exact phrase', async () => {
    expect((await del('stuff', 'x')).data.error).toBe('Unknown list stuff.');
    expect((await del('claims', 'delete all claims')).data.error).toBe('Type DELETE ALL CLAIMS to confirm.');
  });

  it('deletes what each choice says and keeps the rest', async () => {
    await addClaim(TOKEN1, 'ABCD');
    expect((await del('claims', 'DELETE ALL CLAIMS')).data).toEqual({ deleted: 1 });
    expect(await count('claim_events')).toBe(0);
    expect((await del('combos', 'DELETE ALL COMBOS')).data).toEqual({ deleted: 2 });
    expect(await count('bonuses')).toBe(7);
    await addClaim(TOKEN1, 'ABCD');
    expect((await del('bonuses', 'DELETE ALL BONUSES')).data).toEqual({ deleted: 7 });
    expect(await count('claims')).toBe(0);
    expect((await del('riders', 'DELETE ALL RIDERS')).data).toEqual({ deleted: 2 });
    expect(await count('scorers')).toBe(2);
  });

  it('keeps photo files', async () => {
    await env.PHOTOS.put('claims/r1/keep.jpg', photoBytes());
    await del('riders', 'DELETE ALL RIDERS');
    expect(await env.PHOTOS.head('claims/r1/keep.jpg')).not.toBeNull();
  });

  it('is for admins only', async () => {
    expect((await callJson('/api/staff/admin/delete-all', { as: SCORER, body: { what: 'claims', confirm: 'DELETE ALL CLAIMS' } })).status).toBe(403);
    expect((await call('/api/staff/admin/riders', { as: SCORER })).status).toBe(403);
  });
});

describe('scorers', () => {
  const at = (email: string) => `/api/staff/admin/scorers/${encodeURIComponent(email)}`;
  const role = (email: string, is_admin: unknown, as = ADMIN) => callJson(at(email), { as, method: 'PUT', body: { is_admin } });
  const remove = (email: string, as = ADMIN) => callJson(at(email), { as, method: 'DELETE' });
  const rows = async () => (await env.DB.prepare('select email, is_admin from scorers order by email').all()).results;

  it('admins list, add, promote, demote and remove scorers, with plain messages', async () => {
    const list = (await admin('/api/staff/admin/scorers')).data;
    expect(list.map((s: any) => [s.email, s.is_admin])).toEqual([[ADMIN, 1], [SCORER, 0]]);
    expect(list[0]).toHaveProperty('last_seen_at');

    expect((await admin('/api/staff/admin/scorers', { email: ' New@Example.com ', is_admin: false })).data)
      .toEqual({ email: 'new@example.com', is_admin: 0 });
    expect((await admin('/api/staff/admin/scorers', { email: 'new@example.com', is_admin: true })).data.error)
      .toBe('new@example.com is already on the scorer list.');
    expect((await admin('/api/staff/admin/scorers', { email: 'nope', is_admin: false })).data.error).toBe('Enter an email address.');
    expect((await admin('/api/staff/admin/scorers', { email: 'x@example.com', is_admin: 'yes' })).status).toBe(400);
    expect((await admin('/api/staff/admin/scorers', { email: 'x@example.com' })).status).toBe(400);

    expect((await role('new@example.com', true)).data).toEqual({ email: 'new@example.com', is_admin: 1 });
    expect((await role('new@example.com', false)).data).toEqual({ email: 'new@example.com', is_admin: 0 });
    expect((await role('ghost@example.com', true)).status).toBe(404);
    expect((await remove('new@example.com')).data).toEqual({ deleted: 1 });
    expect((await remove('new@example.com')).data.error).toBe('Scorer not found.');
    expect(await rows()).toEqual([{ email: ADMIN, is_admin: 1 }, { email: SCORER, is_admin: 0 }]);
  });

  it('only admins can change the list; a new scorer or admin can sign in at once', async () => {
    expect((await callJson('/api/staff/admin/scorers', { as: SCORER, body: { email: 'x@example.com', is_admin: true } })).status).toBe(403);
    expect((await role(SCORER, true, SCORER)).status).toBe(403);
    expect((await callJson('/api/staff/admin/scorers', { as: SCORER })).status).toBe(403);
    await admin('/api/staff/admin/scorers', { email: 'boss@example.com', is_admin: true });
    expect((await callJson('/api/staff/me', { as: 'boss@example.com' })).data.role).toBe('admin');
    await remove('boss@example.com');
    expect((await callJson('/api/staff/me', { as: 'boss@example.com' })).data.role).toBe(null);
  });

  it('the last admin cannot be removed or demoted; with two, an admin can remove themself', async () => {
    expect((await remove(ADMIN)).data.error).toBe('You cannot remove the last admin. Make someone else an admin first.');
    expect((await role(ADMIN, false)).data.error).toBe('You cannot take admin away from the last admin. Make someone else an admin first.');
    expect((await role(ADMIN, true)).status).toBe(200);   // staying admin is fine

    await role(SCORER, true);
    expect((await remove(ADMIN)).data).toEqual({ deleted: 1 });
    expect((await callJson('/api/staff/admin/scorers', { as: ADMIN })).status).toBe(403);
    expect((await remove(SCORER, SCORER)).data.error).toBe('You cannot remove the last admin. Make someone else an admin first.');
    expect(await rows()).toEqual([{ email: SCORER, is_admin: 1 }]);
  });

  it('two admins removing each other at once leave one admin', async () => {
    await role(SCORER, true);
    const [a, b] = await Promise.all([remove(SCORER, ADMIN), remove(ADMIN, SCORER)]);
    // One wins. The other is refused: as the last admin (400), or, if it ran second, because the
    // caller is no longer on the list (403). Either way one admin is left.
    expect([a.status, b.status].filter((x) => x === 200)).toHaveLength(1);
    expect([a.status, b.status].filter((x) => x !== 200)[0]).toBeOneOf([400, 403]);
    expect((await rows()).filter((r: any) => r.is_admin === 1)).toHaveLength(1);
  });
});
