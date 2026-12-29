// SPDX-License-Identifier: GPL-3.0-or-later
// Database rules (SPEC 4 and 12.1): constraints, triggers, audit and scoring views.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, SCORER, TOKEN1, TOKEN2, addClaim, riderId, seed, uuid } from './helpers';

const db = () => env.DB;
const one = <T = any>(sql: string, ...args: unknown[]) => db().prepare(sql).bind(...args).first<T>();
const exec = (sql: string, ...args: unknown[]) => db().prepare(sql).bind(...args).run();
const score = async (token: string) =>
  (await one<any>('select * from rider_scores where rider_id = ?', await riderId(token)))!;

beforeEach(seed);

describe('tables', () => {
  it('starts with one settings row with the defaults', async () => {
    const s = await one('select * from settings');
    expect(s).toEqual({
      id: 1, event_name: 'SNAFU Rally', max_attempts: 3, claims_open: 1, rider_sees_score: 1, rider_sees_status: 1,
      max_ref_photos: 5, public_leaderboard: 1,
    });
    await expect(exec('update settings set max_ref_photos = 0')).rejects.toThrow(/CHECK/);
    await expect(exec('update settings set max_ref_photos = 21')).rejects.toThrow(/CHECK/);
    await expect(exec('update settings set public_leaderboard = 2')).rejects.toThrow(/CHECK/);
    await expect(exec('insert into settings (id) values (2)')).rejects.toThrow(/CHECK/);
  });

  it('checks settings values', async () => {
    await expect(exec('update settings set max_attempts = 0')).rejects.toThrow(/CHECK/);
    await expect(exec('update settings set max_attempts = 11')).rejects.toThrow(/CHECK/);
    await exec('update settings set max_attempts = 10');
    await expect(exec("update settings set event_name = '  '")).rejects.toThrow(/CHECK/);
    await expect(exec('update settings set claims_open = 2')).rejects.toThrow(/CHECK/);
  });

  it('accepts only 4 letters or 3 letters and a digit as bonus codes', async () => {
    for (const bad of ['abcd', 'ABC', 'ABCDE', 'AB12', '1ABC', 'AB-C']) {
      await expect(exec('insert into bonuses (code, points) values (?, 1)', bad)).rejects.toThrow(/CHECK/);
    }
    await exec("insert into bonuses (code, points) values ('QRST', 1), ('QRS9', 1)");
  });

  it('wants lower-case emails', async () => {
    await expect(exec("insert into scorers (email) values ('Big@Example.com')")).rejects.toThrow(/CHECK/);
    await expect(exec("insert into scouters (email, name) values ('Big@Example.com', 'x')")).rejects.toThrow(/CHECK/);
    await expect(
      exec("insert into riders (rider_number, name, email, token) values (9, 'x', 'A@b.com', ?)", uuid()),
    ).rejects.toThrow(/CHECK/);
  });

  it('checks rider number, name and token', async () => {
    await expect(exec("insert into riders (rider_number, name, token) values (0, 'x', ?)", uuid())).rejects.toThrow(/CHECK/);
    await expect(exec("insert into riders (rider_number, name, token) values (9, ' ', ?)", uuid())).rejects.toThrow(/CHECK/);
    await expect(exec("insert into riders (rider_number, name, token) values (9, 'x', 'short')")).rejects.toThrow(/CHECK/);
    await expect(exec("insert into riders (rider_number, name, token) values (1, 'x', ?)", uuid())).rejects.toThrow(/UNIQUE/);
  });

  it('limits note and reason to 500 characters', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    await expect(exec('update claims set note = ? where id = ?', 'x'.repeat(501), id)).rejects.toThrow(/CHECK/);
    await exec('update claims set note = ? where id = ?', 'x'.repeat(500), id);
    await expect(
      exec("update claims set status = 'denied', reason = ?, last_actor = ? where id = ?", 'x'.repeat(501), SCORER, id),
    ).rejects.toThrow(/CHECK/);
  });

  it('checks the photo fingerprint shape', async () => {
    await expect(addClaim(TOKEN1, 'ABCD', 'pending', { sha: 'ABC' })).rejects.toThrow(/CHECK/);
    await expect(addClaim(TOKEN1, 'ABCD', 'pending', { sha: 'A'.repeat(64) })).rejects.toThrow(/CHECK/);
    await addClaim(TOKEN1, 'ABCD', 'pending', { sha: 'a'.repeat(64) });
  });

  it('blocks deleting a bonus that has claims, and cascades rider deletes', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    await expect(exec("delete from bonuses where code = 'ABCD'")).rejects.toThrow(/FOREIGN KEY/);
    await exec('delete from riders where token = ?', TOKEN1);
    expect(await one('select count(*) as n from claims where id = ?', id)).toEqual({ n: 0 });
    expect(await one('select count(*) as n from claim_events where claim_id = ?', id)).toEqual({ n: 0 });
    await exec("delete from bonuses where code = 'ABCD'"); // no claims left
    expect(await one("select count(*) as n from combo_members where member_code = 'ABCD'")).toEqual({ n: 0 });
  });

  it('keeps combo members off their own combo', async () => {
    await expect(exec("insert into combo_members values ('ARSN', 'ARSN')")).rejects.toThrow(/CHECK/);
    await expect(exec("insert into combo_members values ('ARSN', 'NOPE')")).rejects.toThrow(/FOREIGN KEY/);
  });

  it('allows one approved claim per rider and bonus', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await expect(addClaim(TOKEN1, 'ABCD', 'approved')).rejects.toThrow(/UNIQUE/);
    await addClaim(TOKEN1, 'ABCD', 'denied');
    await addClaim(TOKEN2, 'ABCD', 'approved');
  });

  it('lets one photo make only one claim per rider and bonus', async () => {
    const sha = 'b'.repeat(64);
    await addClaim(TOKEN1, 'ABCD', 'pending', { sha });
    await expect(addClaim(TOKEN1, 'ABCD', 'pending', { sha })).rejects.toThrow(/UNIQUE/);
    await addClaim(TOKEN1, 'WXYZ', 'pending', { sha }); // another bonus is fine
    await addClaim(TOKEN2, 'ABCD', 'pending', { sha }); // another rider is fine
  });

  it('allows several waiting scouter photos per scouter and bonus', async () => {
    const ins = () =>
      exec(
        `insert into ref_candidates (id, client_id, bonus_code, photo_path, submitted_by)
         values (?, ?, 'ABCD', 'scout/ABCD/x.jpg', 'scouter@example.com')`,
        uuid(),
        uuid(),
      );
    await ins();
    await ins();
    expect((await one<any>('select count(*) as n from ref_candidates'))!.n).toBe(2);
  });

  it('checks a bonus location', async () => {
    await exec("update bonuses set lat = 44.25, lon = -72.5 where code = 'ABCD'");
    await expect(exec("update bonuses set lat = 91 where code = 'ABCD'")).rejects.toThrow(/CHECK/);
    await expect(exec("update bonuses set lon = -180.5 where code = 'ABCD'")).rejects.toThrow(/CHECK/);
  });
});

describe('claim triggers', () => {
  it('allows only pending -> decided and decided -> pending', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    await exec("update claims set status = 'approved', last_actor = ? where id = ?", SCORER, id);
    await expect(exec("update claims set status = 'denied', last_actor = ? where id = ?", SCORER, id)).rejects.toThrow(
      'Cannot change a claim from this status. Revert it to pending first.',
    );
    await exec("update claims set status = 'pending', last_actor = ? where id = ?", SCORER, id);
    await exec("update claims set status = 'denied', reason = 'Blurry', last_actor = ? where id = ?", SCORER, id);
    await expect(exec("update claims set status = 'nope' where id = ?", id)).rejects.toThrow();
  });

  it('locks the evidence', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    const msg = 'Claim evidence cannot be edited. Deny it and add a new claim instead.';
    await expect(exec("update claims set bonus_code = 'WXYZ' where id = ?", id)).rejects.toThrow(msg);
    await expect(exec('update claims set rider_id = ? where id = ?', await riderId(TOKEN2), id)).rejects.toThrow(msg);
    await expect(exec("update claims set photo_path = 'claims/r1/x.jpg' where id = ?", id)).rejects.toThrow(msg);
    await expect(exec("update claims set submitted_at = '2020-01-01T00:00:00.000Z' where id = ?", id)).rejects.toThrow(msg);
    await exec("update claims set note = 'fine to change' where id = ?", id);
  });

  it('writes the audit log with the actor', async () => {
    const id = await addClaim(TOKEN1, 'ABCD');
    await exec("update claims set status = 'denied', reason = 'Wrong sign', last_actor = ? where id = ?", SCORER, id);
    await exec("update claims set status = 'pending', reason = null, last_actor = ? where id = ?", ADMIN, id);
    await exec("update claims set note = 'no status change', last_actor = 'x' where id = ?", id);
    const { results } = await db()
      .prepare('select action, from_status, to_status, actor, reason from claim_events where claim_id = ? order by id')
      .bind(id)
      .all();
    expect(results).toEqual([
      { action: 'submitted', from_status: null, to_status: 'pending', actor: 'rider 1', reason: null },
      { action: 'denied', from_status: 'pending', to_status: 'denied', actor: SCORER, reason: 'Wrong sign' },
      { action: 'reverted', from_status: 'denied', to_status: 'pending', actor: ADMIN, reason: null },
    ]);
  });
});

describe('scoring views', () => {
  it('lists riders with nothing approved at 0', async () => {
    expect(await score(TOKEN1)).toMatchObject({ base_points: 0, worst_penalty: null, bonuses_counted: 0, score: 0 });
  });

  it('auto-counts a combo once all members are approved: ABCD + WXYZ = 175 with ARSN', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    expect((await score(TOKEN1)).score).toBe(100);
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    expect(await score(TOKEN1)).toMatchObject({ base_points: 175, bonuses_counted: 3, score: 175 });
    const eff = await db()
      .prepare('select bonus_code, via_combo from approved_effective where rider_id = ? order by bonus_code')
      .bind(await riderId(TOKEN1))
      .all();
    expect(eff.results).toEqual([
      { bonus_code: 'ABCD', via_combo: 0 },
      { bonus_code: 'ARSN', via_combo: 1 },
      { bonus_code: 'WXYZ', via_combo: 0 },
    ]);
  });

  it('never counts a combo twice', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    await addClaim(TOKEN1, 'ARSN', 'approved', { by: SCORER });
    expect((await score(TOKEN1)).score).toBe(175);
  });

  it('ignores pending and denied claims, and other riders', async () => {
    await addClaim(TOKEN1, 'ABCD', 'pending');
    await addClaim(TOKEN1, 'WXYZ', 'denied');
    await addClaim(TOKEN2, 'ABCD', 'approved');
    expect((await score(TOKEN1)).score).toBe(0);
    expect((await score(TOKEN2)).score).toBe(100);
  });

  it('scales by the worst penalty only: 160 with LAT1 = 120', async () => {
    await addClaim(TOKEN1, 'ABCD', 'approved');
    await addClaim(TOKEN1, 'WXYZ', 'approved');
    await addClaim(TOKEN1, 'ABC1', 'approved');
    await exec("delete from combo_members where combo_code = 'ARSN'");
    await addClaim(TOKEN1, 'LAT1', 'approved', { by: SCORER });
    expect(await score(TOKEN1)).toMatchObject({ base_points: 160, worst_penalty: -25, score: 120 });
    await addClaim(TOKEN1, 'LAT2', 'approved', { by: SCORER });
    expect(await score(TOKEN1)).toMatchObject({ worst_penalty: -50, score: 80, bonuses_counted: 3 });
    await addClaim(TOKEN1, 'LAT3', 'approved', { by: SCORER });
    expect((await score(TOKEN1)).score).toBe(0);
  });

  it('fills claims_detail, claim_activity and rider_activity', async () => {
    const id = await addClaim(TOKEN1, 'ARSN');
    await exec("update bonuses set ref_photo_path = 'bonus/ABCD/x.jpg' where code = 'ABCD'");
    await addClaim(TOKEN1, 'ABCD', 'approved');
    const d = await one<any>('select * from claims_detail where id = ?', id);
    expect(d).toMatchObject({ rider_number: 1, rider_name: 'Rider One', bonus_name: 'Mill and bridge combo', points: 25, bonus_is_combo: 1 });
    const a = await one<any>('select * from claim_activity where claim_id = ?', id);
    expect(a).toMatchObject({ action: 'submitted', actor: 'rider 1', rider_number: 1, bonus_code: 'ARSN', points: 25 });
    const r = await one<any>('select * from rider_activity where rider_number = 1');
    expect(r).toMatchObject({ claims: 2, pending: 1, approved: 1, denied: 0, score: 100, last_seen_at: null });
    const r2 = await one<any>('select * from rider_activity where rider_number = 2');
    expect(r2).toMatchObject({ claims: 0, pending: 0, score: 0, last_claim_at: null });
  });
});

describe('reference photo trigger', () => {
  const cand = async (status: string, by: string, refPath: string | null = null) => {
    const id = uuid();
    await exec(
      `insert into ref_candidates (id, client_id, bonus_code, photo_path, ref_path, submitted_by, status)
       values (?, ?, 'ABCD', 'scout/ABCD/x.jpg', ?, ?, ?)`,
      id, uuid(), refPath, by, status,
    );
    return id;
  };
  const status = async (id: string) => (await one<any>('select status, reason, decided_by from ref_candidates where id = ?', id))!;

  it('a new photo puts the old approved candidate back in the pool and leaves the rest alone', async () => {
    const old = await cand('approved', 'a@example.com', 'bonus/ABCD/old.jpg');
    await exec("update bonuses set ref_photo_path = 'bonus/ABCD/old.jpg' where code = 'ABCD'");
    const p1 = await cand('pending', 'b@example.com');
    const rejected = await cand('rejected', 'd@example.com');
    await exec("update bonuses set ref_photo_path = 'bonus/ABCD/new.jpg', updated_by = ? where code = 'ABCD'", ADMIN);
    expect(await status(old)).toMatchObject({ status: 'pending', reason: null, decided_by: null });
    expect(await status(p1)).toMatchObject({ status: 'pending', reason: null });
    expect((await status(rejected)).status).toBe('rejected');
  });

  it('keeps the approved candidate that is the new photo', async () => {
    const won = await cand('approved', 'a@example.com', 'bonus/ABCD/won.jpg');
    await exec("update bonuses set ref_photo_path = 'bonus/ABCD/won.jpg' where code = 'ABCD'");
    expect(await status(won)).toMatchObject({ status: 'approved' });
  });

  it('removing the photo puts the approved candidate back in the pool and leaves pending ones pending', async () => {
    const won = await cand('approved', 'a@example.com', 'bonus/ABCD/won.jpg');
    await exec("update bonuses set ref_photo_path = 'bonus/ABCD/won.jpg' where code = 'ABCD'");
    const p = await cand('pending', 'b@example.com');
    await exec("update bonuses set ref_photo_path = null where code = 'ABCD'");
    expect(await status(won)).toMatchObject({ status: 'pending', decided_by: null });
    expect((await status(p)).status).toBe('pending');
  });

  it('deleting a bonus removes its candidates', async () => {
    const p = await cand('pending', 'b@example.com');
    await exec("delete from bonuses where code = 'ABCD'");
    expect(await one('select count(*) as n from ref_candidates where id = ?', p)).toEqual({ n: 0 });
  });
});
