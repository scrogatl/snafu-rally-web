// SPDX-License-Identifier: GPL-3.0-or-later
// Scorer routes (SPEC 5.6): claims list / decide / add, staff photos, lists, summary, activity.
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, isUniqueOn } from './errors';
import { all, first, run, now, type Row } from './db';
import { isUuid } from './auth';
import { getSettings, settingsReply } from './settings';
import { leaderboardRows } from './public';
import { EXT_RE, MSG_PHOTO_NOT_FOUND, exists, putOnce, readPhoto, refUrl, serve, staffPhotoUrl } from './photos';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const orNull = (v: string) => (v === '' ? null : v);

// A claims_detail row as the pages get it: booleans and photo links added.
export function claimOut(r: Row) {
  return {
    ...r,
    bonus_is_combo: r.bonus_is_combo === 1,
    photo_url: staffPhotoUrl(r.photo_path as string | null),
    ref_photo_url: refUrl(r.bonus_ref_photo as string | null),
  };
}

async function claimDetail(ctx: Ctx, id: string) {
  const row = await first<Row>(ctx.env.DB, 'select * from claims_detail where id = ?', id);
  return row ? claimOut(row) : null;
}

// ---- Claims list -------------------------------------------------------------------------------

export async function listClaims(ctx: Ctx) {
  const view = ctx.url.searchParams.get('view') === 'decided' ? 'decided' : 'pending';
  const filter = (ctx.url.searchParams.get('filter') || '').trim();
  const where: string[] = [view === 'pending' ? "status = 'pending'" : "status <> 'pending'"];
  const args: unknown[] = [];
  if (/^\d+$/.test(filter)) {
    where.push('rider_number = ?');
    args.push(Number(filter));
  } else if (filter) {
    where.push("bonus_code like ? escape '\\'");
    args.push(filter.toUpperCase().replace(/[\\%_]/g, '\\$&') + '%');
  }
  const order = view === 'pending' ? 'submitted_at asc, id' : 'decided_at desc, id limit 100';
  const rows = await all<Row>(ctx.env.DB, `select * from claims_detail where ${where.join(' and ')} order by ${order}`, ...args);
  return rows.map(claimOut);
}

// ---- Decide ------------------------------------------------------------------------------------

const ALLOWED: Record<string, string[]> = { pending: ['approved', 'denied'], approved: ['pending'], denied: ['pending'] };

export async function decide(ctx: Ctx) {
  const email = ctx.staff!.email;
  const body = await readJson(ctx);
  const status = str(body.status);
  if (!['approved', 'denied', 'pending'].includes(status)) throw new RuleError(400, 'Bad request.');
  const reason = orNull(str(body.reason));
  if (reason && reason.length > 500) throw new RuleError(400, 'Reasons can be at most 500 characters.');
  const id = ctx.params.id;

  const check = async () => {
    const claim = await first<{ status: string }>(ctx.env.DB, 'select status from claims where id = ?', id);
    if (!claim) throw new RuleError(404, 'Claim not found.');
    if (status === 'denied' && !reason) throw new RuleError(400, 'Enter a reason to deny.');
    if (claim.status === status) throw new RuleError(400, `This claim is already ${status}.`);
    if (!ALLOWED[claim.status].includes(status)) {
      throw new RuleError(400, `Cannot change a claim from ${claim.status} to ${status}. Revert it to pending first.`);
    }
    return claim.status;
  };

  const old = await check();
  const t = now();
  let changed: number;
  try {
    changed = await run(
      ctx.env.DB,
      `update claims set status = ?, reason = ?, last_actor = ?, decided_by = ?, decided_at = ?
        where id = ? and status = ?`,
      status, reason, email, status === 'pending' ? null : email, status === 'pending' ? null : t, id, old,
    );
  } catch (err) {
    if (isUniqueOn(err, 'claims.rider_id, claims.bonus_code') && !isUniqueOn(err, 'photo_sha256')) {
      throw new RuleError(400, 'This rider already has another approved claim for this bonus.');
    }
    throw err;
  }
  if (changed === 0) {
    // Someone else changed it a moment ago: explain with the current state.
    await check();
    throw new RuleError(400, 'Someone else changed this claim a moment ago. Refresh and check it again.');
  }
  return claimDetail(ctx, id);
}

// ---- Add a claim for a rider -------------------------------------------------------------------

const STAFF_PHOTO_RE = /^claims\/staff\/[0-9a-f-]{36}\.[0-9A-Za-z]{1,5}$/;

export async function addClaim(ctx: Ctx) {
  const email = ctx.staff!.email;
  const body = await readJson(ctx);
  const n = Number(body.rider_number);
  const code = str(body.bonus_code).toUpperCase();
  const status = str(body.status) || 'pending';
  if (!['pending', 'approved'].includes(status)) throw new RuleError(400, 'Bad request.');
  const note = orNull(str(body.note));
  const reason = orNull(str(body.reason));
  if (note && note.length > 500) throw new RuleError(400, 'Notes can be at most 500 characters.');
  if (reason && reason.length > 500) throw new RuleError(400, 'Reasons can be at most 500 characters.');
  const photoPath = orNull(str(body.photo_path));

  const rider = Number.isInteger(n) && n > 0
    ? await first<{ id: number }>(ctx.env.DB, 'select id from riders where rider_number = ?', n)
    : null;
  if (!rider) throw new RuleError(400, `Rider ${str(String(body.rider_number ?? ''))} not found.`);
  const bonus = code ? await first(ctx.env.DB, 'select 1 as ok from bonuses where code = ?', code) : null;
  if (!bonus) throw new RuleError(400, `Bonus ${code} not found.`);
  if (photoPath && (!STAFF_PHOTO_RE.test(photoPath) || !(await exists(ctx.env, photoPath)))) {
    throw new RuleError(400, 'Photo not found. Add it again.');
  }
  const already = `Rider ${n} already has bonus ${code} approved.`;
  if (status === 'approved') {
    const a = await first(ctx.env.DB, "select 1 as ok from claims where rider_id = ? and bonus_code = ? and status = 'approved'", rider.id, code);
    if (a) throw new RuleError(400, already);
  }
  const id = crypto.randomUUID();
  const approved = status === 'approved';
  try {
    await run(
      ctx.env.DB,
      `insert into claims (id, rider_id, bonus_code, photo_path, note, status, reason, submitted_by, last_actor,
                           decided_by, decided_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, rider.id, code, photoPath, note, status, reason, email, email,
      approved ? email : null, approved ? now() : null,
    );
  } catch (err) {
    if (isUniqueOn(err, 'claims.rider_id, claims.bonus_code')) throw new RuleError(400, already);
    throw err;
  }
  return claimDetail(ctx, id);
}

// ---- Staff photos ------------------------------------------------------------------------------

export async function uploadStaffPhoto(ctx: Ctx) {
  const { uuid, ext } = ctx.params;
  if (!isUuid(uuid) || !EXT_RE.test(ext)) throw new RuleError(400, 'Bad request.');
  const photo = await readPhoto(ctx);
  const key = `claims/staff/${uuid.toLowerCase()}.${ext}`;
  await putOnce(ctx.env, key, photo);
  return { path: key };
}

// claims/... for scorers; scout/... for admins and the scouter who sent it. Only keys in use.
export async function staffPhoto(ctx: Ctx) {
  const path = ctx.url.searchParams.get('path') || '';
  const staff = ctx.staff!;
  let ok = false;
  if (path.startsWith('claims/') && staff.isScorer) {
    ok = !!(await first(ctx.env.DB, 'select 1 as ok from claims where photo_path = ?', path));
  } else if (path.startsWith('scout/')) {
    // Scouters see every photo in a bonus's pool (waiting or approved), and their own of any status.
    const c = await first<{ submitted_by: string; status: string }>(
      ctx.env.DB, 'select submitted_by, status from ref_candidates where photo_path = ?', path);
    const inPool = !!c && (c.status === 'pending' || c.status === 'approved');
    ok = !!c && (staff.isAdmin || (staff.isScouter && (inPool || c.submitted_by === staff.email)));
  }
  if (!ok) throw new RuleError(404, MSG_PHOTO_NOT_FOUND);
  return serve(ctx.env, path, 'private');
}

// ---- Lists -------------------------------------------------------------------------------------

export async function riders(ctx: Ctx) {
  return all(ctx.env.DB, 'select id, rider_number, name, email from riders order by rider_number');
}

export async function bonuses(ctx: Ctx) {
  const [rows, members, waiting] = await Promise.all([
    all<Row & { code: string; points: number; ref_photo_path: string | null }>(
      ctx.env.DB,
      `select code, name, points, description, lat, lon, sort_order, ref_photo_path
         from bonuses order by sort_order is null, sort_order, code`,
    ),
    all<{ combo_code: string; member_code: string }>(ctx.env.DB, 'select combo_code, member_code from combo_members order by member_code'),
    all<{ bonus_code: string; n: number }>(
      ctx.env.DB,
      "select bonus_code, count(*) as n from ref_candidates where status = 'pending' group by bonus_code",
    ),
  ]);
  const byCombo = new Map<string, string[]>();
  for (const m of members) {
    if (!byCombo.has(m.combo_code)) byCombo.set(m.combo_code, []);
    byCombo.get(m.combo_code)!.push(m.member_code);
  }
  const waitingBy = new Map(waiting.map((w) => [w.bonus_code, w.n]));
  return rows.map((b) => {
    const isCombo = byCombo.has(b.code);
    return {
      ...b,
      ref_photo_url: refUrl(b.ref_photo_path),
      is_combo: isCombo,
      members: byCombo.get(b.code) || [],
      needs_photo: b.points >= 0 && !isCombo && !b.ref_photo_path,
      waiting: waitingBy.get(b.code) || 0,
    };
  });
}

export async function settings(ctx: Ctx) {
  return settingsReply(await getSettings(ctx.env));
}

// ---- Rider summary -----------------------------------------------------------------------------

export async function summary(ctx: Ctx) {
  const raw = ctx.params.rider_number;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const rider = Number.isInteger(n)
    ? await first<{ id: number; rider_number: number; name: string }>(
        ctx.env.DB, 'select id, rider_number, name from riders where rider_number = ?', n)
    : null;
  if (!rider) throw new RuleError(404, `Rider ${raw} not found.`);
  const [s, score, claims, combos] = await Promise.all([
    getSettings(ctx.env),
    first(ctx.env.DB, 'select score, base_points, worst_penalty, bonuses_counted from rider_scores where rider_id = ?', rider.id),
    all<Row>(ctx.env.DB, 'select * from claims_detail where rider_id = ? order by submitted_at, id', rider.id),
    all(
      ctx.env.DB,
      `select b.code, b.name, b.points from approved_effective e join bonuses b on b.code = e.bonus_code
        where e.rider_id = ? and e.via_combo = 1 order by b.code`,
      rider.id,
    ),
  ]);
  return {
    event_name: s.event_name,
    rider: { number: rider.rider_number, name: rider.name },
    score,
    claims: claims.map(claimOut),
    combos,
  };
}

// ---- Activity ----------------------------------------------------------------------------------

export async function activity(ctx: Ctx) {
  const db = ctx.env.DB;
  const [tiles, feed, riderRows, staff] = await Promise.all([
    first(
      db,
      `select (select count(*) from riders) as riders,
              (select count(*) from riders where last_seen_at is not null) as seen,
              (select count(distinct rider_id) from claims where submitted_by like 'rider %') as sent,
              (select count(*) from claims where status = 'pending') as pending,
              (select max(submitted_at) from claims where submitted_by like 'rider %') as last_rider_claim_at`,
    ),
    all(db, 'select * from claim_activity order by at desc, id desc limit 300'),
    all(db, 'select * from rider_activity order by rider_number'),
    all(
      db,
      `select s.email, s.is_admin = 1 as is_admin, v.last_seen_at
         from scorers s left join staff_seen v on v.email = s.email order by s.email`,
    ),
  ]);
  return {
    updated_at: now(),
    tiles,
    feed,
    riders: riderRows,
    staff: staff.map((r) => ({ ...r, is_admin: r.is_admin === 1 })),
  };
}

export async function staffLeaderboard(ctx: Ctx) {
  return { updated_at: now(), rows: await leaderboardRows(ctx.env) };
}
