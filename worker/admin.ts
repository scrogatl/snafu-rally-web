// SPDX-License-Identifier: GPL-3.0-or-later
// Admin routes (SPEC 5.7): settings, riders, bonuses, combos, imports, deletes, bonus photos.
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, isUniqueOn } from './errors';
import { all, batch, first, run } from './db';
import { looksLikeEmail } from './auth';
import { getSettings, settingsReply } from './settings';
import { CODE_RE, put, readPhoto, remove } from './photos';
import { parseCoord } from './coords';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const orNull = (v: string) => (v === '' ? null : v);
const MAX_ROWS = 2000;

const MSG_CODE = 'Bonus codes are 4 letters, or 3 letters and a digit, like ABCD or ABC1.';

// Whole numbers from JSON numbers or digit strings.
function whole(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\s*-?\d+\s*$/.test(v)) return Number(v);
  return null;
}

export const MSG_LAT = 'Latitude must be from -90 to 90, like 31.99015 or N31 59.409.';
export const MSG_LON = 'Longitude must be from -180 to 180, like -81.0854 or W081 05.123.';
export const MSG_LATLON_PAIR = 'Enter both latitude and longitude, or neither.';

// Checks a bonus location (decimal degrees, or degrees and minutes: coords.ts).
// Returns the problems (empty when fine) and the clean pair.
function location(latIn: unknown, lonIn: unknown): { errs: string[]; lat: number | null; lon: number | null } {
  const lat = parseCoord(latIn, 'lat');
  const lon = parseCoord(lonIn, 'lon');
  const errs: string[] = [];
  if (lat !== null && !(lat >= -90 && lat <= 90)) errs.push(MSG_LAT);
  if (lon !== null && !(lon >= -180 && lon <= 180)) errs.push(MSG_LON);
  if (!errs.length && (lat === null) !== (lon === null)) errs.push(MSG_LATLON_PAIR);
  return { errs, lat, lon };
}

// ---- Settings ----------------------------------------------------------------------------------

export async function saveSettings(ctx: Ctx) {
  const b = await readJson(ctx);
  const name = str(b.event_name);
  if (!name) throw new RuleError(400, 'Enter an event name.');
  if (name.length > 100) throw new RuleError(400, 'The event name can be at most 100 characters.');
  const attempts = whole(b.max_attempts);
  if (attempts === null || attempts < 1 || attempts > 10) {
    throw new RuleError(400, 'Attempts allowed must be a whole number from 1 to 10.');
  }
  const flag = (v: unknown) => (v === true || v === 1 ? 1 : 0);
  // Settings added later keep their value when a request leaves them out.
  const cur = await getSettings(ctx.env);
  const photos = b.max_ref_photos === undefined ? cur.max_ref_photos : whole(b.max_ref_photos);
  if (photos === null || photos < 1 || photos > 20) {
    throw new RuleError(400, 'Photos per bonus must be a whole number from 1 to 20.');
  }
  const board = b.public_leaderboard === undefined ? cur.public_leaderboard : flag(b.public_leaderboard);
  await run(
    ctx.env.DB,
    `update settings set event_name = ?, max_attempts = ?, claims_open = ?, rider_sees_score = ?, rider_sees_status = ?,
            max_ref_photos = ?, public_leaderboard = ?
      where id = 1`,
    name, attempts, flag(b.claims_open), flag(b.rider_sees_score), flag(b.rider_sees_status), photos, board,
  );
  return settingsReply(await getSettings(ctx.env));
}

// ---- Scorers (only admins; the last admin cannot be removed or demoted) --------------------------

const LAST_ADMIN_REMOVE = 'You cannot remove the last admin. Make someone else an admin first.';
const LAST_ADMIN_DEMOTE = 'You cannot take admin away from the last admin. Make someone else an admin first.';

function adminFlag(v: unknown): number {
  if (typeof v !== 'boolean') throw new RuleError(400, 'Bad request.');
  return v ? 1 : 0;
}

export async function listScorers(ctx: Ctx) {
  return all(
    ctx.env.DB,
    `select s.email, s.is_admin, v.last_seen_at
       from scorers s left join staff_seen v on v.email = s.email
      order by s.is_admin desc, s.email`,
  );
}

export async function addScorer(ctx: Ctx) {
  const b = await readJson(ctx);
  const email = str(b.email).toLowerCase();
  if (!looksLikeEmail(email)) throw new RuleError(400, 'Enter an email address.');
  const isAdmin = adminFlag(b.is_admin);
  try {
    await run(ctx.env.DB, 'insert into scorers (email, is_admin) values (?, ?)', email, isAdmin);
  } catch (err) {
    if (isUniqueOn(err, 'scorers.email')) throw new RuleError(400, `${email} is already on the scorer list.`);
    throw err;
  }
  return { email, is_admin: isAdmin };
}

// The count of admins is checked in the same statement, so two admins demoting or removing
// each other at once cannot leave no admin.
export async function setScorerRole(ctx: Ctx) {
  const email = ctx.params.email.trim().toLowerCase();
  const isAdmin = adminFlag((await readJson(ctx)).is_admin);
  const changed = await run(
    ctx.env.DB,
    `update scorers set is_admin = ?1 where email = ?2
        and (?1 = 1 or is_admin = 0 or (select count(*) from scorers where is_admin = 1) > 1)`,
    isAdmin, email,
  );
  if (!changed) {
    const found = await first(ctx.env.DB, 'select 1 as ok from scorers where email = ?', email);
    throw found ? new RuleError(400, LAST_ADMIN_DEMOTE) : new RuleError(404, 'Scorer not found.');
  }
  return { email, is_admin: isAdmin };
}

export async function removeScorer(ctx: Ctx) {
  const email = ctx.params.email.trim().toLowerCase();
  const changed = await run(
    ctx.env.DB,
    `delete from scorers where email = ?
        and (is_admin = 0 or (select count(*) from scorers where is_admin = 1) > 1)`,
    email,
  );
  if (!changed) {
    const found = await first(ctx.env.DB, 'select 1 as ok from scorers where email = ?', email);
    throw found ? new RuleError(400, LAST_ADMIN_REMOVE) : new RuleError(404, 'Scorer not found.');
  }
  return { deleted: changed };
}

// ---- Riders ------------------------------------------------------------------------------------

interface RiderIn { rider_number: number; name: string; email: string | null }

function riderFields(b: Record<string, unknown>): RiderIn {
  const n = whole(b.rider_number);
  if (n === null || n <= 0) throw new RuleError(400, 'Rider number must be a whole number above 0.');
  const name = str(b.name);
  if (!name) throw new RuleError(400, 'Enter a name.');
  if (name.length > 100) throw new RuleError(400, 'Names can be at most 100 characters.');
  const email = orNull(str(b.email).toLowerCase());
  if (email && !looksLikeEmail(email)) throw new RuleError(400, 'Enter an email address, or leave it blank.');
  return { rider_number: n, name, email };
}

export async function adminRiders(ctx: Ctx) {
  return all(
    ctx.env.DB,
    'select id, rider_number, name, email, token, created_at, last_seen_at from riders order by rider_number',
  );
}

export async function addRider(ctx: Ctx) {
  const r = riderFields(await readJson(ctx));
  try {
    await run(
      ctx.env.DB,
      'insert into riders (rider_number, name, email, token) values (?, ?, ?, ?)',
      r.rider_number, r.name, r.email, crypto.randomUUID(),
    );
  } catch (err) {
    if (isUniqueOn(err, 'riders.rider_number')) throw new RuleError(400, `Rider number ${r.rider_number} is already used.`);
    throw err;
  }
  return first(ctx.env.DB, 'select id, rider_number, name, email, token from riders where rider_number = ?', r.rider_number);
}

function riderId(ctx: Ctx): number {
  const id = /^\d+$/.test(ctx.params.id) ? Number(ctx.params.id) : NaN;
  if (!Number.isSafeInteger(id)) throw new RuleError(404, 'Rider not found.');
  return id;
}

export async function editRider(ctx: Ctx) {
  const id = riderId(ctx);
  const r = riderFields(await readJson(ctx));
  let changed: number;
  try {
    changed = await run(
      ctx.env.DB,
      'update riders set rider_number = ?, name = ?, email = ? where id = ?',
      r.rider_number, r.name, r.email, id,
    );
  } catch (err) {
    if (isUniqueOn(err, 'riders.rider_number')) throw new RuleError(400, `Rider number ${r.rider_number} is already used.`);
    throw err;
  }
  if (!changed) throw new RuleError(404, 'Rider not found.');
  return first(ctx.env.DB, 'select id, rider_number, name, email, token from riders where id = ?', id);
}

export async function deleteRider(ctx: Ctx) {
  const id = riderId(ctx);
  // D1 counts cascaded rows in its change count, so check the rider first.
  if (!(await first(ctx.env.DB, 'select 1 as ok from riders where id = ?', id))) throw new RuleError(404, 'Rider not found.');
  await run(ctx.env.DB, 'delete from riders where id = ?', id);
  return { deleted: 1 };
}

export async function newLink(ctx: Ctx) {
  const raw = ctx.params.rider_number;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const token = crypto.randomUUID();
  const changed = Number.isSafeInteger(n)
    ? await run(ctx.env.DB, 'update riders set token = ? where rider_number = ?', token, n)
    : 0;
  if (!changed) throw new RuleError(404, `Rider ${raw} not found.`);
  return { token };
}

// ---- Imports -----------------------------------------------------------------------------------

function importRows(b: Record<string, unknown>): Record<string, unknown>[] {
  const rows = b.rows;
  if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw new RuleError(400, 'Bad request.');
  }
  if (rows.length === 0) throw new RuleError(400, 'No rows to import.');
  if (rows.length > MAX_ROWS) throw new RuleError(400, `Import at most ${MAX_ROWS} rows at a time.`);
  return rows as Record<string, unknown>[];
}

// Refuses the whole import with the first 20 problems, one per line.
function refuseIf(errs: string[]) {
  if (!errs.length) return;
  const shown = errs.slice(0, 20);
  if (errs.length > 20) shown.push(`...and ${errs.length - 20} more`);
  throw new RuleError(400, shown.join('\n'));
}

// Row numbers match the spreadsheet: data starts on row 2.
const rowNo = (i: number) => `Row ${i + 2}`;

export async function importRiders(ctx: Ctx) {
  const rows = importRows(await readJson(ctx));
  const errs: string[] = [];
  const seen = new Set<number>();
  const clean: RiderIn[] = [];
  rows.forEach((r, i) => {
    const n = whole(r.rider_number);
    const name = str(r.name);
    const email = orNull(str(r.email).toLowerCase());
    if (n === null || n <= 0) errs.push(`${rowNo(i)}: rider number "${str(r.rider_number)}" is not a whole number`);
    if (!name) errs.push(`${rowNo(i)}: name is blank`);
    else if (name.length > 100) errs.push(`${rowNo(i)}: name is longer than 100 characters`);
    if (email && !looksLikeEmail(email)) errs.push(`${rowNo(i)}: email "${email}" is not an email address`);
    if (n !== null && seen.has(n)) errs.push(`${rowNo(i)}: rider ${n} appears twice`);
    if (n !== null) seen.add(n);
    clean.push({ rider_number: n as number, name, email });
  });
  refuseIf(errs);
  await batch(
    ctx.env.DB,
    clean.map((r) => [
      `insert into riders (rider_number, name, email, token) values (?, ?, ?, ?)
       on conflict (rider_number) do update set name = excluded.name, email = excluded.email`,
      r.rider_number, r.name, r.email, crypto.randomUUID(),
    ]),
  );
  return { imported: clean.length };
}

export async function importBonuses(ctx: Ctx) {
  const rows = importRows(await readJson(ctx));
  const email = ctx.staff!.email;
  const errs: string[] = [];
  const seen = new Set<string>();
  const clean: Array<{
    code: string; points: number; name: string | null; description: string | null; lat: number | null; lon: number | null;
  }> = [];
  rows.forEach((r, i) => {
    const code = str(r.code).toUpperCase();
    const points = whole(r.points);
    if (!CODE_RE.test(code)) errs.push(`${rowNo(i)}: "${code}" is not 4 letters or 3 letters + 1 digit`);
    if (points === null) errs.push(`${rowNo(i)}: points "${str(r.points)}" is not a whole number`);
    if (seen.has(code)) errs.push(`${rowNo(i)}: ${code} appears twice`);
    seen.add(code);
    const where = location(r.lat, r.lon);
    for (const e of where.errs) errs.push(`${rowNo(i)}: ${e.charAt(0).toLowerCase()}${e.slice(1, -1)}`);
    clean.push({
      code, points: points as number, name: orNull(str(r.name)), description: orNull(str(r.description)),
      lat: where.lat, lon: where.lon,
    });
  });
  refuseIf(errs);
  await batch(
    ctx.env.DB,
    clean.map((b, i) => [
      // A blank (or missing) name, description or location keeps what the bonus already has.
      `insert into bonuses (code, points, name, description, lat, lon, sort_order, updated_by)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (code) do update set points = excluded.points,
         name = coalesce(excluded.name, bonuses.name),
         description = coalesce(excluded.description, bonuses.description),
         lat = case when excluded.lat is null then bonuses.lat else excluded.lat end,
         lon = case when excluded.lat is null then bonuses.lon else excluded.lon end,
         sort_order = excluded.sort_order, updated_by = excluded.updated_by`,
      b.code, b.points, b.name, b.description, b.lat, b.lon, i + 1, email,
    ]),
  );
  return { imported: clean.length };
}

export async function importCombos(ctx: Ctx) {
  const rows = importRows(await readJson(ctx));
  const known = new Set((await all<{ code: string }>(ctx.env.DB, 'select code from bonuses')).map((b) => b.code));
  const errs: string[] = [];
  const seen = new Set<string>();
  const clean: Array<[string, string]> = [];
  rows.forEach((r, i) => {
    const combo = str(r.combo_code).toUpperCase();
    const member = str(r.member_code).toUpperCase();
    if (!known.has(combo)) errs.push(`${rowNo(i)}: combo ${combo} is not an imported bonus`);
    if (!known.has(member)) errs.push(`${rowNo(i)}: member ${member} is not an imported bonus`);
    if (combo === member) errs.push(`${rowNo(i)}: a combo cannot include itself`);
    const key = `${combo}/${member}`;
    if (seen.has(key)) errs.push(`${rowNo(i)}: ${key} appears twice`);
    seen.add(key);
    clean.push([combo, member]);
  });
  refuseIf(errs);
  await batch(ctx.env.DB, [
    ['delete from combo_members'],
    ...clean.map(([c, m]) => ['insert into combo_members (combo_code, member_code) values (?, ?)', c, m] as [string, ...unknown[]]),
  ]);
  return { imported: clean.length };
}

// ---- Bonuses -----------------------------------------------------------------------------------

function bonusFields(b: Record<string, unknown>) {
  const points = whole(b.points);
  if (points === null) throw new RuleError(400, 'Points must be a whole number.');
  const sortRaw = str(b.sort_order);
  const sort = sortRaw === '' ? null : whole(sortRaw);
  if (sortRaw !== '' && sort === null) throw new RuleError(400, 'Order must be a whole number.');
  const name = orNull(str(b.name));
  const description = orNull(str(b.description));
  if (name && name.length > 200) throw new RuleError(400, 'Names can be at most 200 characters.');
  if (description && description.length > 2000) throw new RuleError(400, 'Descriptions can be at most 2000 characters.');
  const where = location(b.lat, b.lon);
  if (where.errs.length) throw new RuleError(400, where.errs[0]);
  return { points, sort, name, description, lat: where.lat, lon: where.lon };
}

function codeParam(ctx: Ctx): string {
  const code = ctx.params.CODE.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new RuleError(404, `Bonus ${code} not found.`);
  return code;
}

const bonusRow = (ctx: Ctx, code: string) =>
  first(ctx.env.DB, 'select code, name, points, description, lat, lon, sort_order, ref_photo_path from bonuses where code = ?', code);

export async function addBonus(ctx: Ctx) {
  const b = await readJson(ctx);
  const code = str(b.code).toUpperCase();
  if (!CODE_RE.test(code)) throw new RuleError(400, MSG_CODE);
  const f = bonusFields(b);
  try {
    await run(
      ctx.env.DB,
      'insert into bonuses (code, name, points, description, lat, lon, sort_order, updated_by) values (?, ?, ?, ?, ?, ?, ?, ?)',
      code, f.name, f.points, f.description, f.lat, f.lon, f.sort, ctx.staff!.email,
    );
  } catch (err) {
    if (isUniqueOn(err, 'bonuses.code')) throw new RuleError(400, `Bonus ${code} is already used.`);
    throw err;
  }
  return bonusRow(ctx, code);
}

export async function editBonus(ctx: Ctx) {
  const code = codeParam(ctx);
  const f = bonusFields(await readJson(ctx));
  const changed = await run(
    ctx.env.DB,
    'update bonuses set name = ?, points = ?, description = ?, lat = ?, lon = ?, sort_order = ?, updated_by = ? where code = ?',
    f.name, f.points, f.description, f.lat, f.lon, f.sort, ctx.staff!.email, code,
  );
  if (!changed) throw new RuleError(404, `Bonus ${code} not found.`);
  return bonusRow(ctx, code);
}

export async function deleteBonus(ctx: Ctx) {
  const code = codeParam(ctx);
  const b = await first<{ ref_photo_path: string | null }>(ctx.env.DB, 'select ref_photo_path from bonuses where code = ?', code);
  if (!b) throw new RuleError(404, `Bonus ${code} not found.`);
  const claims = await first(ctx.env.DB, 'select 1 as ok from claims where bonus_code = ? limit 1', code);
  const refusal = `Bonus ${code} has claims, so it cannot be deleted. Delete its claims first (Delete -> All claims).`;
  if (claims) throw new RuleError(400, refusal);
  try {
    await run(ctx.env.DB, 'delete from bonuses where code = ?', code);
  } catch (err) {
    if (/FOREIGN KEY/i.test(String(err))) throw new RuleError(400, refusal);
    throw err;
  }
  await remove(ctx.env, b.ref_photo_path);
  return { deleted: 1 };
}

const TYPE_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
};

export async function setBonusPhoto(ctx: Ctx) {
  const code = codeParam(ctx);
  const b = await first<{ ref_photo_path: string | null }>(ctx.env.DB, 'select ref_photo_path from bonuses where code = ?', code);
  if (!b) throw new RuleError(404, `Bonus ${code} not found.`);
  const photo = await readPhoto(ctx);
  const key = `bonus/${code}/${crypto.randomUUID()}.${TYPE_EXT[photo.type]}`;
  await put(ctx.env, key, photo);
  let changed = 0;
  try {
    changed = await run(
      ctx.env.DB,
      'update bonuses set ref_photo_path = ?, updated_by = ? where code = ?',
      key, ctx.staff!.email, code,
    );
  } finally {
    if (!changed) await remove(ctx.env, key);
  }
  if (!changed) throw new RuleError(404, `Bonus ${code} not found.`);
  await remove(ctx.env, b.ref_photo_path);
  return { path: key, url: `/photos/ref/${key}` };
}

export async function removeBonusPhoto(ctx: Ctx) {
  const code = codeParam(ctx);
  const b = await first<{ ref_photo_path: string | null }>(ctx.env.DB, 'select ref_photo_path from bonuses where code = ?', code);
  if (!b) throw new RuleError(404, `Bonus ${code} not found.`);
  if (b.ref_photo_path) {
    await run(ctx.env.DB, 'update bonuses set ref_photo_path = null, updated_by = ? where code = ?', ctx.staff!.email, code);
    await remove(ctx.env, b.ref_photo_path);
  }
  return { removed: !!b.ref_photo_path };
}

// ---- Combos ------------------------------------------------------------------------------------

export async function setCombo(ctx: Ctx) {
  const code = codeParam(ctx);
  const body = await readJson(ctx);
  if (!Array.isArray(body.members)) throw new RuleError(400, 'Bad request.');
  const members = [...new Set(body.members.map((m) => str(m).toUpperCase()).filter((m) => m !== ''))];
  const known = new Set(
    (await all<{ code: string }>(ctx.env.DB, 'select code from bonuses')).map((b) => b.code),
  );
  if (!known.has(code)) throw new RuleError(400, `Bonus ${code} not found. Add the combo as a bonus first.`);
  if (members.includes(code)) throw new RuleError(400, 'A combo cannot include itself.');
  const missing = members.filter((m) => !known.has(m));
  if (missing.length) throw new RuleError(400, `Bonus not found: ${missing.join(', ')}.`);
  if (members.length === 1) throw new RuleError(400, 'A combo needs at least 2 bonuses.');
  await batch(ctx.env.DB, [
    ['delete from combo_members where combo_code = ?', code],
    ...members.map((m) => ['insert into combo_members (combo_code, member_code) values (?, ?)', code, m] as [string, ...unknown[]]),
  ]);
  return { members: members.length };
}

// ---- Delete all --------------------------------------------------------------------------------

export async function deleteAll(ctx: Ctx) {
  const body = await readJson(ctx);
  const what = str(body.what).toLowerCase();
  if (!['claims', 'riders', 'bonuses', 'combos'].includes(what)) throw new RuleError(400, `Unknown list ${str(body.what)}.`);
  const phrase = `DELETE ALL ${what.toUpperCase()}`;
  if (str(body.confirm) !== phrase) throw new RuleError(400, `Type ${phrase} to confirm.`);
  const db = ctx.env.DB;
  // The count is read in the same transaction (D1's change count includes cascaded rows).
  const table = what === 'combos' ? 'combo_members' : what;
  const steps: Array<[string, ...unknown[]]> = [[`select count(*) as n from ${table}`]];
  if (what === 'bonuses') steps.push(['delete from claims']);
  steps.push([`delete from ${table}`]);
  const res = await batch(db, steps);
  return { deleted: (res[0].results[0] as { n: number }).n };
}
