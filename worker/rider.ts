// SPDX-License-Identifier: GPL-3.0-or-later
// Rider routes (SPEC 5.4): session, photo upload, submit, own photo view.
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, isUniqueOn } from './errors';
import { all, first, run, now } from './db';
import { isUuid } from './auth';
import { getSettings, type Settings } from './settings';
import { EXT_RE, MSG_PHOTO_NOT_FOUND, exists, putOnce, readPhoto, refUrl, serve } from './photos';

const SHA_RE = /^[0-9a-f]{64}$/;

interface ClaimRow {
  id: string;
  client_id: string | null;
  bonus_code: string;
  status: 'pending' | 'approved' | 'denied';
  submitted_at: string;
  photo_path: string | null;
  reason: string | null;
  submitted_by: string;
}

// ---- Session -----------------------------------------------------------------------------------

export async function session(ctx: Ctx) {
  const { env } = ctx;
  const rider = ctx.rider!;
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  await run(
    env.DB,
    'update riders set last_seen_at = ? where id = ? and (last_seen_at is null or last_seen_at < ?)',
    now(),
    rider.id,
    cutoff,
  );

  const s = await getSettings(env);
  const showScore = s.rider_sees_score === 1;
  const showStatus = s.rider_sees_status === 1;

  const [score, bonuses, counted, claims] = await Promise.all([
    first<{ score: number; base_points: number; worst_penalty: number | null; bonuses_counted: number }>(
      env.DB,
      'select score, base_points, worst_penalty, bonuses_counted from rider_scores where rider_id = ?',
      rider.id,
    ),
    all<{ code: string; name: string | null; points: number; description: string | null; lat: number | null; lon: number | null;
      ref_photo_path: string | null; is_combo: number }>(
      env.DB,
      `select b.code, b.name, b.points, b.description, b.lat, b.lon, b.ref_photo_path,
              exists (select 1 from combo_members m where m.combo_code = b.code) as is_combo
         from bonuses b
        where b.points >= 0
        order by b.sort_order is null, b.sort_order, b.code`,
    ),
    all<{ bonus_code: string }>(env.DB, 'select bonus_code from approved_effective where rider_id = ?', rider.id),
    all<ClaimRow>(
      env.DB,
      `select id, client_id, bonus_code, status, submitted_at, photo_path, reason, submitted_by
         from claims where rider_id = ? order by submitted_at desc, id desc`,
      rider.id,
    ),
  ]);

  const countedSet = new Set(counted.map((c) => c.bonus_code));
  const byBonus = new Map<string, ClaimRow[]>();
  for (const c of claims) {
    if (!byBonus.has(c.bonus_code)) byBonus.set(c.bonus_code, []);
    byBonus.get(c.bonus_code)!.push(c);
  }

  return {
    event_name: s.event_name,
    claims_open: s.claims_open === 1,
    max_attempts: s.max_attempts,
    shows_score: showScore,
    shows_status: showStatus,
    shows_leaderboard: s.public_leaderboard === 1,
    rider: { number: rider.rider_number, name: rider.name },
    score: showScore
      ? {
          total: score?.score ?? 0,
          base_points: score?.base_points ?? 0,
          worst_penalty: score?.worst_penalty ?? null,
          bonuses_counted: score?.bonuses_counted ?? 0,
        }
      : null,
    bonuses: bonuses.map((b) => {
      const mine = byBonus.get(b.code) || [];
      let status: string | null = null;
      if (mine.some((c) => c.status === 'approved')) status = 'approved';
      else if (mine.some((c) => c.status === 'pending')) status = 'pending';
      else if (mine.length) status = 'denied';
      if (!showStatus && mine.length) status = 'received';
      return {
        code: b.code,
        name: b.name,
        points: b.points,
        description: b.description,
        lat: b.lat,
        lon: b.lon,
        is_combo: b.is_combo === 1,
        ref_photo: refUrl(b.ref_photo_path),
        counted: showStatus ? countedSet.has(b.code) : false,
        attempts: mine.length,
        status,
        history: mine.map((c) => ({
          client_id: c.client_id,
          status: showStatus ? c.status : 'received',
          submitted_at: c.submitted_at,
          photo_path: c.photo_path,
          reason: showStatus ? c.reason : null,
          by_staff: !c.submitted_by.startsWith('rider '),
        })),
      };
    }),
    server_time: now(),
  };
}

// ---- Photo upload ------------------------------------------------------------------------------

export async function uploadPhoto(ctx: Ctx) {
  const { client_id, ext } = ctx.params;
  if (!isUuid(client_id) || !EXT_RE.test(ext)) throw new RuleError(400, 'Bad request.');
  const photo = await readPhoto(ctx);
  const key = `claims/r${ctx.rider!.id}/${client_id.toLowerCase()}.${ext}`;
  await putOnce(ctx.env, key, photo);
  return { path: key };
}

// ---- Submit ------------------------------------------------------------------------------------

function shownStatus(status: string, s: Settings): string {
  return s.rider_sees_status === 1 ? status : 'received';
}

function duplicateReply(claim: { id: string; status: string }, s: Settings, samePhoto: boolean) {
  return { claim_id: claim.id, status: shownStatus(claim.status, s), duplicate: true, same_photo: samePhoto };
}

export async function submit(ctx: Ctx) {
  const { env } = ctx;
  const rider = ctx.rider!;
  const body = await readJson<Record<string, unknown>>(ctx);
  const clientId = typeof body.client_id === 'string' ? body.client_id.toLowerCase() : '';
  const sha = body.photo_sha256 === null || body.photo_sha256 === undefined ? null : body.photo_sha256;
  if (!isUuid(clientId)) throw new RuleError(400, 'Bad request.');
  if (sha !== null && (typeof sha !== 'string' || !SHA_RE.test(sha))) throw new RuleError(400, 'Bad request.');
  const code = typeof body.bonus_code === 'string' ? body.bonus_code.trim().toUpperCase() : '';
  const photoPath = typeof body.photo_path === 'string' && body.photo_path !== '' ? body.photo_path : null;
  const noteRaw = typeof body.note === 'string' ? body.note.trim() : '';
  const note = noteRaw === '' ? null : noteRaw;
  if (note && note.length > 500) throw new RuleError(400, 'Notes can be at most 500 characters.');
  const takenMs = typeof body.taken_at === 'string' ? Date.parse(body.taken_at) : NaN;
  const takenAt = Number.isFinite(takenMs) ? new Date(takenMs).toISOString() : null;

  const s = await getSettings(env);

  // Double sends are answered as duplicates before any other rule (so they still succeed after
  // claims close, and use no attempt).
  const sameSend = async () => {
    const c = await first<{ id: string; rider_id: number; status: string }>(
      env.DB,
      'select id, rider_id, status from claims where client_id = ?',
      clientId,
    );
    if (!c) return null;
    if (c.rider_id !== rider.id) throw new RuleError(400, 'Duplicate submission id.');
    return duplicateReply(c, s, false);
  };
  const samePhoto = async () => {
    if (!sha || !code) return null;
    const c = await first<{ id: string; status: string }>(
      env.DB,
      'select id, status from claims where rider_id = ? and bonus_code = ? and photo_sha256 = ?',
      rider.id,
      code,
      sha,
    );
    return c ? duplicateReply(c, s, true) : null;
  };

  const dup = (await sameSend()) || (await samePhoto());
  if (dup) return dup;

  // The rules, in order. Returns the first refusal, or null when the claim may be added.
  const refusal = async (): Promise<string | null> => {
    const cur = await getSettings(env);
    if (cur.claims_open !== 1) return 'Claims are closed.';
    const bonus = await first<{ points: number; is_combo: number }>(
      env.DB,
      `select points, exists (select 1 from combo_members m where m.combo_code = b.code) as is_combo
         from bonuses b where code = ?`,
      code,
    );
    if (!bonus || bonus.points < 0) return `Unknown bonus code ${code}.`;
    if (!photoPath && bonus.is_combo !== 1) return `A photo is required for bonus ${code}.`;
    if (photoPath) {
      const prefix = `claims/r${rider.id}/`;
      const rest = photoPath.startsWith(prefix) ? photoPath.slice(prefix.length) : '';
      if (!/^[0-9A-Za-z_-]+\.[0-9A-Za-z]{1,5}$/.test(rest) || !(await exists(env, photoPath))) {
        return 'Photo does not belong to this rider.';
      }
    }
    const counts = await first<{ approved: number; attempts: number }>(
      env.DB,
      `select count(case when status = 'approved' then 1 end) as approved, count(*) as attempts
         from claims where rider_id = ? and bonus_code = ?`,
      rider.id,
      code,
    );
    if (counts!.approved > 0) {
      return cur.rider_sees_status === 1
        ? `Bonus ${code} is already approved for you.`
        : `Bonus ${code} was already received. No need to send it again.`;
    }
    if (counts!.attempts >= cur.max_attempts) {
      return `You have used all ${cur.max_attempts} attempts for bonus ${code}. See rally staff.`;
    }
    return null;
  };

  const first1 = await refusal();
  if (first1) throw new RuleError(400, first1);

  const id = crypto.randomUUID();
  const actor = `rider ${rider.rider_number}`;
  let changed = 0;
  try {
    // The open, approved and attempt rules are repeated in the statement, so two sends at once
    // cannot both pass them.
    changed = await run(
      env.DB,
      `insert into claims (id, client_id, rider_id, bonus_code, photo_path, note, photo_sha256, taken_at,
                           submitted_by, last_actor)
       select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        where (select claims_open from settings where id = 1) = 1
          and not exists (select 1 from claims where rider_id = ? and bonus_code = ? and status = 'approved')
          and (select count(*) from claims where rider_id = ? and bonus_code = ?)
              < (select max_attempts from settings where id = 1)`,
      id, clientId, rider.id, code, photoPath, note, sha, takenAt, actor, actor,
      rider.id, code, rider.id, code,
    );
  } catch (err) {
    // Two sends of the same thing at once: answer as a duplicate of the one that won.
    if (isUniqueOn(err, 'claims.client_id') || isUniqueOn(err, 'photo_sha256')) {
      const won = (await sameSend()) || (await samePhoto());
      if (won) return won;
    }
    throw err;
  }
  if (changed === 0) {
    const why = await refusal();
    throw new RuleError(400, why || 'Something changed meanwhile. Try again.');
  }
  return { claim_id: id, status: shownStatus('pending', s), duplicate: false, same_photo: false };
}

// ---- Own photo ---------------------------------------------------------------------------------

export async function ownPhoto(ctx: Ctx) {
  const path = ctx.url.searchParams.get('path') || '';
  const mine = path
    ? await first(ctx.env.DB, 'select 1 as ok from claims where rider_id = ? and photo_path = ?', ctx.rider!.id, path)
    : null;
  if (!mine) throw new RuleError(404, MSG_PHOTO_NOT_FOUND);
  return serve(ctx.env, path, 'private');
}

