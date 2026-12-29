// SPDX-License-Identifier: GPL-3.0-or-later
// Scorer routes (SPEC 5.6).
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, SCORER, TOKEN1, TOKEN2, addClaim, call, callJson, riderPhoto, seed, setSettings, upload, uuid } from './helpers';

beforeEach(seed);

const decide = (id: string, status: string, reason: string | null = null, as = SCORER) =>
  callJson(`/api/staff/claims/${id}/decide`, { as, body: { status, reason } });
const list = (q: string) => callJson(`/api/staff/claims?${q}`, { as: SCORER });

describe('claims list', () => {
  it('lists pending oldest first and decided newest first, with photo links', async () => {
    const a = await addClaim(TOKEN1, 'ABCD');
    await new Promise((r) => setTimeout(r, 5));
    const b = await addClaim(TOKEN2, 'WXYZ');
    const pending = (await list('view=pending')).data;
    expect(pending.map((c: any) => c.id)).toEqual([a, b]);
    expect(pending[0]).toMatchObject({ rider_number: 1, rider_name: 'Rider One', bonus_name: 'Old mill', points: 100, bonus_is_combo: false, photo_url: null, ref_photo_url: null });
    await decide(a, 'approved');
    await new Promise((r) => setTimeout(r, 5));
    await decide(b, 'denied', 'Wrong bridge');
    expect((await list('view=decided')).data.map((c: any) => c.id)).toEqual([b, a]);
    expect((await list('')).data).toEqual([]);
  });

  it('filters by rider number or bonus code prefix', async () => {
    await addClaim(TOKEN1, 'ABCD');
    await addClaim(TOKEN1, 'ABC1');
    await addClaim(TOKEN2, 'WXYZ');
    expect((await list('filter=2')).data.map((c: any) => c.bonus_code)).toEqual(['WXYZ']);
    expect((await list('filter=abc')).data.map((c: any) => c.bonus_code).sort()).toEqual(['ABC1', 'ABCD']);
    expect((await list('filter=%25')).data).toEqual([]);
  });

  it('gives photo links that scorers can open', async () => {
    const path = await riderPhoto(TOKEN1);
    const s = await callJson('/api/rider/submit', { token: TOKEN1, body: { client_id: uuid(), bonus_code: 'ABCD', photo_path: path } });
    expect(s.status).toBe(200);
    const [row] = (await list('view=pending')).data;
    expect(row.photo_url).toBe(`/api/staff/photo?path=${encodeURIComponent(path)}`);
    expect((await call(row.photo_url, { as: SCORER })).status).toBe(200);
    expect((await call(row.photo_url, { as: 'stranger@example.com' })).status).toBe(404);
    expect((await call('/api/staff/photo?path=claims/r1/nothing.jpg', { as: SCORER })).status).toBe(404);
  });
});

describe('decide', () => {
  it('approves, denies with a reason, and reverts', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    expect((await decide(id, 'denied', '  ')).data).toEqual({ error: 'Enter a reason to deny.' });
    const d = await decide(id, 'denied', ' Blurry ');
    expect(d.data).toMatchObject({ status: 'denied', reason: 'Blurry', decided_by: SCORER, last_actor: SCORER });
    expect(d.data.decided_at).toBeTruthy();
    expect((await decide(id, 'approved')).data.error).toBe('Cannot change a claim from denied to approved. Revert it to pending first.');
    const r = await decide(id, 'pending', null, ADMIN);
    expect(r.data).toMatchObject({ status: 'pending', decided_by: null, decided_at: null, last_actor: ADMIN });
    expect((await decide(id, 'approved')).data.status).toBe('approved');
    const events = await env.DB.prepare('select action, actor from claim_events where claim_id = ? order by id').bind(id).all();
    expect(events.results.map((e: any) => `${e.action}:${e.actor}`)).toEqual([
      'submitted:rider 1', `denied:${SCORER}`, `reverted:${ADMIN}`, `approved:${SCORER}`,
    ]);
  });

  it('explains unknown claims, bad statuses and repeats', async () => {
    expect(await decide(uuid(), 'approved')).toEqual({ status: 404, data: { error: 'Claim not found.' } });
    const id = await addClaim(TOKEN1, 'ABCD');
    expect((await decide(id, 'maybe')).data.error).toBe('Bad request.');
    await decide(id, 'approved');
    expect((await decide(id, 'approved')).data.error).toBe('This claim is already approved.');
  });

  it('refuses a second approved claim for the same rider and bonus', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    const id = await addClaim(TOKEN1, 'ABCD');
    expect((await decide(id, 'approved')).data.error).toBe('This rider already has another approved claim for this bonus.');
  });

  it('two scorers at once: one wins, the other gets a message', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    const res = await Promise.all([decide(id, 'approved'), decide(id, 'denied', 'No', ADMIN)]);
    const ok = res.filter((r) => r.status === 200);
    const refused = res.filter((r) => r.status === 400);
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].data.error).toMatch(/^Cannot change a claim from (approved|denied) to (approved|denied)/);
  });
});

describe('add a claim', () => {
  it('adds pending or approved claims, penalties included, with a staff photo', async () => {
    const up = await upload(`/api/staff/photo/${uuid()}.jpg`, { as: SCORER });
    const { path } = (await up.json()) as any;
    expect(path).toMatch(/^claims\/staff\/[0-9a-f-]{36}\.jpg$/);
    const a = await callJson('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'abcd', photo_path: path, note: 'Phone died' } });
    expect(a.data).toMatchObject({ status: 'pending', submitted_by: SCORER, photo_path: path, note: 'Phone died', decided_by: null });
    const p = await callJson('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'LAT1', status: 'approved' } });
    expect(p.data).toMatchObject({ status: 'approved', decided_by: SCORER, points: -25 });
    await setSettings({ claims_open: 0, max_attempts: 1 });
    expect((await callJson('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'ABCD' } })).status).toBe(200);
  });

  it('explains what is wrong', async () => {
    const add = (body: any) => callJson('/api/staff/claims', { as: SCORER, body });
    expect((await add({ rider_number: 99, bonus_code: 'ABCD' })).data.error).toBe('Rider 99 not found.');
    expect((await add({ rider_number: 1, bonus_code: 'NOPE' })).data.error).toBe('Bonus NOPE not found.');
    expect((await add({ rider_number: 1, bonus_code: 'ABCD', photo_path: 'claims/staff/x.jpg' })).data.error).toBe('Photo not found. Add it again.');
    const riderKey = await riderPhoto(TOKEN1);
    expect((await add({ rider_number: 1, bonus_code: 'ABCD', photo_path: riderKey })).data.error).toBe('Photo not found. Add it again.');
    await add({ rider_number: 1, bonus_code: 'ABCD', status: 'approved' });
    expect((await add({ rider_number: 1, bonus_code: 'ABCD', status: 'approved' })).data.error).toBe('Rider 1 already has bonus ABCD approved.');
  });
});

describe('lists, summary, activity', () => {
  it('lists riders without tokens and all bonuses with combo and photo info', async () => {
    const riders = (await callJson('/api/staff/riders', { as: SCORER })).data;
    expect(riders[0]).toEqual({ id: riders[0].id, rider_number: 1, name: 'Rider One', email: 'one@example.com' });
    expect(JSON.stringify(riders)).not.toMatch(/token|11111111/);
    const bonuses = (await callJson('/api/staff/bonuses', { as: SCORER })).data;
    expect(bonuses.map((b: any) => b.code)).toContain('LAT1');
    expect(bonuses.find((b: any) => b.code === 'ARSN')).toMatchObject({ is_combo: true, members: ['ABCD', 'WXYZ'], needs_photo: false });
    expect(bonuses.find((b: any) => b.code === 'ABCD')).toMatchObject({ is_combo: false, needs_photo: true, waiting: 0, ref_photo_url: null });
    expect((await callJson('/api/staff/settings', { as: SCORER })).data).toEqual({
      event_name: 'SNAFU Rally', max_attempts: 3, claims_open: true, rider_sees_score: true, rider_sees_status: true,
      max_ref_photos: 5, public_leaderboard: true,
    });
  });

  it('builds the rider summary', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await new Promise((r) => setTimeout(r, 5));
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    await new Promise((r) => setTimeout(r, 5));
    await addClaim(TOKEN1, 'LAT1', 'approved', { by: SCORER });
    await addClaim(TOKEN1, 'ABC1', 'pending');
    await addClaim(TOKEN2, 'ABC1', 'approved');
    const { data } = await callJson('/api/staff/summary/1', { as: SCORER });
    expect(data.rider).toEqual({ number: 1, name: 'Rider One' });
    expect(data.score).toMatchObject({ score: 131.25, base_points: 175, worst_penalty: -25 });
    expect(data.claims.map((c: any) => c.bonus_code)).toEqual(['ABCD', 'WXYZ', 'LAT1', 'ABC1']);
    expect(data.combos).toEqual([{ code: 'ARSN', name: 'Mill and bridge combo', points: 25 }]);
    expect(await callJson('/api/staff/summary/99', { as: SCORER })).toEqual({ status: 404, data: { error: 'Rider 99 not found.' } });
  });

  it('shows activity: tiles, feed, riders and staff last seen', async () => {
    await call('/api/rider/session', { token: TOKEN1 });
    await addClaim(TOKEN1, 'ABCD');
    await addClaim(TOKEN2, 'ABCD', 'pending', { by: SCORER });
    await call('/api/staff/me', { as: ADMIN });
    const { data } = await callJson('/api/staff/activity', { as: SCORER });
    expect(data.tiles).toMatchObject({ riders: 2, seen: 1, sent: 1, pending: 2 });
    expect(data.tiles.last_rider_claim_at).toBeTruthy();
    expect(data.feed).toHaveLength(2);
    expect(data.feed[0]).toMatchObject({ action: 'submitted' });
    expect(data.riders.map((r: any) => [r.rider_number, r.claims, r.last_seen_at !== null])).toEqual([[1, 1, true], [2, 1, false]]);
    expect(data.staff.map((s: any) => [s.email, s.is_admin, !!s.last_seen_at])).toEqual([[ADMIN, true, true], [SCORER, false, true]]);
  });

  it('the staff leader board works while the public one is hidden', async () => {
    await setSettings({ rider_sees_score: 0 });
    expect((await callJson('/api/staff/leaderboard', { as: SCORER })).data.rows.map((r: any) => r.rider_number)).toEqual([1, 2]);
  });
});
