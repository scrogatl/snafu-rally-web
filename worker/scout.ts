// SPDX-License-Identifier: GPL-3.0-or-later
// Scouters and reference photo candidates (SPEC 12.1).
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, isUniqueOn } from './errors';
import { all, batch, first, run, now } from './db';
import { isUuid, looksLikeEmail } from './auth';
import { getSettings } from './settings';
import { CODE_RE, EXT_RE, copy, exists, extOf, putOnce, readPhoto, refUrl, remove, staffPhotoUrl } from './photos';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const orNull = (v: string) => (v === '' ? null : v);

// A bonus needs a reference photo when points >= 0, it is not a combo, and it has none.
const PHOTO_BONUS = 'b.points >= 0 and not exists (select 1 from combo_members m where m.combo_code = b.code)';

// ---- Scouter session ---------------------------------------------------------------------------

// Photos in a bonus's pool: waiting plus the approved one. The pool limit counts these.
export const IN_POOL = "status in ('pending', 'approved')";

// How a sender is named to other scouters (never their email). Admin uploads from someone who is
// not on the scouter list show as 'Rally admin'.
const SENDER_NAME = "coalesce((select s.name from scouters s where s.email = c.submitted_by), 'Rally admin')";

export async function scoutSession(ctx: Ctx) {
  const me = ctx.staff!;
  const db = ctx.env.DB;
  const [s, bonuses, photos] = await Promise.all([
    getSettings(ctx.env),
    all<{
      code: string; name: string | null; points: number; description: string | null;
      lat: number | null; lon: number | null; ref_photo_path: string | null;
    }>(
      db,
      `select b.code, b.name, b.points, b.description, b.lat, b.lon, b.ref_photo_path from bonuses b
        where ${PHOTO_BONUS} order by b.sort_order is null, b.sort_order, b.code`,
    ),
    // Everyone's photos in the pool, plus this scouter's own rejected or closed ones.
    all<{
      bonus_code: string; status: string; submitted_at: string; photo_path: string; reason: string | null;
      sender: string; mine: number;
    }>(
      db,
      `select c.bonus_code, c.status, c.submitted_at, c.photo_path, c.reason, ${SENDER_NAME} as sender,
              (c.submitted_by = ?1) as mine
         from ref_candidates c
        where c.${IN_POOL} or c.submitted_by = ?1
        order by c.status = 'approved' desc, c.submitted_at desc, c.id desc`,
      me.email,
    ),
  ]);
  return {
    event_name: s.event_name,
    me: { email: me.email, name: me.scouterName },
    max_photos: s.max_ref_photos,
    bonuses: bonuses.map((b) => {
      const list = photos.filter((c) => c.bonus_code === b.code);
      const inPool = list.filter((c) => c.status === 'pending' || c.status === 'approved').length;
      return {
        code: b.code,
        name: b.name,
        points: b.points,
        description: b.description,
        lat: b.lat,
        lon: b.lon,
        done: !!b.ref_photo_path,
        ref_photo: refUrl(b.ref_photo_path),
        waiting: list.filter((c) => c.status === 'pending').length,
        in_pool: inPool,
        full: inPool >= s.max_ref_photos,
        photos: list.map((c) => ({
          status: c.status,
          submitted_at: c.submitted_at,
          photo_url: staffPhotoUrl(c.photo_path),
          sender: c.sender,
          mine: c.mine === 1,
          reason: c.mine === 1 ? c.reason : null,
        })),
      };
    }),
  };
}

// ---- Upload and submit (scouters, and admins for the bulk upload on the Bonuses page) ------------

export async function scoutUpload(ctx: Ctx) {
  const { CODE, client_id, ext } = ctx.params;
  if (!CODE_RE.test(CODE) || !isUuid(client_id) || !EXT_RE.test(ext)) throw new RuleError(400, 'Bad request.');
  const photo = await readPhoto(ctx);
  const key = `scout/${CODE}/${client_id.toLowerCase()}.${ext}`;
  await putOnce(ctx.env, key, photo);
  return { path: key };
}

export const msgPoolFull = (code: string, max: number) =>
  `Bonus ${code} already has ${max} photo${max === 1 ? '' : 's'}, the most allowed. Thanks - pick another one.`;

export async function scoutSubmit(ctx: Ctx) {
  const email = ctx.staff!.email;
  const db = ctx.env.DB;
  const body = await readJson(ctx);
  const clientId = str(body.client_id).toLowerCase();
  if (!isUuid(clientId)) throw new RuleError(400, 'Bad request.');
  const code = str(body.bonus_code).toUpperCase();
  const photoPath = str(body.photo_path);
  const note = orNull(str(body.note));
  if (note && note.length > 500) throw new RuleError(400, 'Notes can be at most 500 characters.');
  const takenMs = typeof body.taken_at === 'string' ? Date.parse(body.taken_at) : NaN;
  const takenAt = Number.isFinite(takenMs) ? new Date(takenMs).toISOString() : null;

  const sameSend = async () => {
    const c = await first<{ id: string; status: string; submitted_by: string }>(
      db, 'select id, status, submitted_by from ref_candidates where client_id = ?', clientId);
    if (!c) return null;
    if (c.submitted_by !== email) throw new RuleError(400, 'Duplicate submission id.');
    return { candidate_id: c.id, status: c.status, duplicate: true };
  };
  const dup = await sameSend();
  if (dup) return dup;

  const refusal = async (): Promise<string | null> => {
    const b = await first<{ points: number; is_combo: number; in_pool: number; max: number }>(
      db,
      `select points, exists (select 1 from combo_members m where m.combo_code = b.code) as is_combo,
              (select count(*) from ref_candidates c where c.bonus_code = b.code and c.${IN_POOL}) as in_pool,
              (select max_ref_photos from settings where id = 1) as max
         from bonuses b where code = ?`,
      code,
    );
    if (!b) return `Unknown bonus code ${code}.`;
    if (b.points < 0 || b.is_combo === 1) return `Bonus ${code} does not need a reference photo.`;
    if (b.in_pool >= b.max) return msgPoolFull(code, b.max);
    const prefix = `scout/${code}/`;
    const rest = photoPath.startsWith(prefix) ? photoPath.slice(prefix.length) : '';
    if (!/^[0-9A-Za-z_-]+\.[0-9A-Za-z]{1,5}$/.test(rest) || !(await exists(ctx.env, photoPath))) {
      return `Photo is not in the folder for bonus ${code}.`;
    }
    return null;
  };

  const why = await refusal();
  if (why) throw new RuleError(400, why);

  const id = crypto.randomUUID();
  let changed = 0;
  try {
    // The pool limit is repeated here, so two sends at once cannot both take the last place.
    changed = await run(
      db,
      `insert into ref_candidates (id, client_id, bonus_code, photo_path, note, taken_at, submitted_by)
       select ?, ?, ?, ?, ?, ?, ?
        where (select count(*) from ref_candidates where bonus_code = ? and ${IN_POOL})
              < (select max_ref_photos from settings where id = 1)`,
      id, clientId, code, photoPath, note, takenAt, email, code,
    );
  } catch (err) {
    if (isUniqueOn(err, 'ref_candidates.client_id')) {
      const won = await sameSend();
      if (won) return won;
    }
    throw err;
  }
  if (!changed) throw new RuleError(400, (await refusal()) || 'Something changed meanwhile. Try again.');
  return { candidate_id: id, status: 'pending', duplicate: false };
}

// ---- Scouter board -----------------------------------------------------------------------------

export async function scoutLeaderboard(ctx: Ctx) {
  const rows = await all(
    ctx.env.DB,
    `select rank() over (order by approved desc) as finish, name, approved, sent from (
       select s.name,
              (select count(*) from ref_candidates c where c.submitted_by = s.email and c.ref_path is not null) as approved,
              (select count(*) from ref_candidates c where c.submitted_by = s.email) as sent
         from scouters s)
     order by finish, name`,
  );
  return { updated_at: now(), rows };
}

// ---- Admin: scouters ---------------------------------------------------------------------------

export async function listScouters(ctx: Ctx) {
  return all(
    ctx.env.DB,
    `select s.email, s.name, s.created_at, v.last_seen_at,
            (select count(*) from ref_candidates c where c.submitted_by = s.email) as sent,
            (select count(*) from ref_candidates c where c.submitted_by = s.email and c.ref_path is not null) as approved
       from scouters s left join staff_seen v on v.email = s.email
      order by s.name, s.email`,
  );
}

function scouterName(b: Record<string, unknown>): string {
  const name = str(b.name);
  if (!name) throw new RuleError(400, 'Enter a name.');
  if (name.length > 100) throw new RuleError(400, 'Names can be at most 100 characters.');
  return name;
}

export async function addScouter(ctx: Ctx) {
  const b = await readJson(ctx);
  const email = str(b.email).toLowerCase();
  if (!looksLikeEmail(email)) throw new RuleError(400, 'Enter an email address.');
  const name = scouterName(b);
  try {
    await run(ctx.env.DB, 'insert into scouters (email, name) values (?, ?)', email, name);
  } catch (err) {
    if (isUniqueOn(err, 'scouters.email')) throw new RuleError(400, `${email} is already used.`);
    throw err;
  }
  return { email, name };
}

export async function renameScouter(ctx: Ctx) {
  const email = ctx.params.email.trim().toLowerCase();
  const name = scouterName(await readJson(ctx));
  const changed = await run(ctx.env.DB, 'update scouters set name = ? where email = ?', name, email);
  if (!changed) throw new RuleError(404, 'Scouter not found.');
  return { email, name };
}

export async function removeScouter(ctx: Ctx) {
  const email = ctx.params.email.trim().toLowerCase();
  const changed = await run(ctx.env.DB, 'delete from scouters where email = ?', email);
  if (!changed) throw new RuleError(404, 'Scouter not found.');
  return { deleted: changed };
}

// ---- Admin: candidate review -------------------------------------------------------------------

export async function listCandidates(ctx: Ctx) {
  const db = ctx.env.DB;
  if (ctx.url.searchParams.get('view') === 'decided') {
    return all(
      db,
      `select c.id, c.decided_at, c.status, c.bonus_code, b.name as bonus_name, s.name as scouter_name,
              c.submitted_by as scouter_email, c.decided_by, c.reason
         from ref_candidates c join bonuses b on b.code = c.bonus_code
         left join scouters s on s.email = c.submitted_by
        where c.status <> 'pending' order by c.decided_at desc, c.id limit 100`,
    );
  }
  const rows = await all<Record<string, unknown> & { photo_path: string; current_ref: string | null }>(
    db,
    `select c.id, c.bonus_code, b.name as bonus_name, b.description, c.photo_path, b.ref_photo_path as current_ref,
            ${SENDER_NAME} as scouter_name, c.submitted_by as scouter_email, c.submitted_at, c.taken_at, c.note
       from ref_candidates c join bonuses b on b.code = c.bonus_code
      where c.status = 'pending' order by c.submitted_at, c.id`,
  );
  return rows.map(({ photo_path, current_ref, ...r }) => ({
    ...r,
    photo_url: staffPhotoUrl(photo_path),
    current_ref_url: refUrl(current_ref),
  }));
}

export async function decideCandidate(ctx: Ctx) {
  const email = ctx.staff!.email;
  const db = ctx.env.DB;
  const body = await readJson(ctx);
  const approve = body.approve === true;
  const reason = orNull(str(body.reason));
  if (reason && reason.length > 500) throw new RuleError(400, 'Reasons can be at most 500 characters.');
  const id = ctx.params.id;

  const load = async () => {
    const c = await first<{ status: string; bonus_code: string; photo_path: string }>(
      db, 'select status, bonus_code, photo_path from ref_candidates where id = ?', id);
    if (!c) throw new RuleError(404, 'Photo not found.');
    if (c.status !== 'pending') throw new RuleError(400, 'This photo was already decided.');
    return c;
  };
  const c = await load();

  if (!approve) {
    if (!reason) throw new RuleError(400, 'Enter a reason to reject.');
    const changed = await run(
      db,
      "update ref_candidates set status = 'rejected', reason = ?, decided_by = ?, decided_at = ? where id = ? and status = 'pending'",
      reason, email, now(), id,
    );
    if (!changed) await load();
    return { status: 'rejected', replaced: false };
  }

  const old = await first<{ ref_photo_path: string | null }>(db, 'select ref_photo_path from bonuses where code = ?', c.bonus_code);
  const refPath = `bonus/${c.bonus_code}/${crypto.randomUUID()}.${extOf(c.photo_path)}`;
  if (!(await copy(ctx.env, c.photo_path, refPath))) throw new RuleError(400, 'The photo file is missing. Reject it instead.');
  let ok = false;
  try {
    const t = now();
    const [cand] = await batch(db, [
      [
        `update ref_candidates set status = 'approved', ref_path = ?, reason = ?, decided_by = ?, decided_at = ?
          where id = ? and status = 'pending'`,
        refPath, reason, email, t, id,
      ],
      // Only point the bonus at the copy when the candidate update above changed a row.
      [
        `update bonuses set ref_photo_path = ?, updated_by = ?
          where code = ? and exists (select 1 from ref_candidates where id = ? and ref_path = ?)`,
        refPath, email, c.bonus_code, id, refPath,
      ],
    ]);
    ok = (cand.meta.changes ?? 0) > 0;
  } finally {
    if (!ok) await remove(ctx.env, refPath);
  }
  if (!ok) await load(); // explains: decided meanwhile
  if (!ok) throw new RuleError(400, 'This photo was already decided.');
  if (old?.ref_photo_path && old.ref_photo_path !== refPath) await remove(ctx.env, old.ref_photo_path);
  return { status: 'approved', replaced: !!old?.ref_photo_path };
}
