// SPDX-License-Identifier: GPL-3.0-or-later
// Public routes (SPEC 5.5, 5.8): leader board and reference photos.
import type { Ctx } from './context';
import type { Env } from './env';
import { RuleError } from './errors';
import { all, first, now } from './db';
import { getSettings } from './settings';
import { MSG_PHOTO_NOT_FOUND, serve } from './photos';

export async function leaderboardRows(env: Env) {
  return all<{ finish: number; rider_number: number; name: string; score: number; bonuses_counted: number }>(
    env.DB,
    `select rank() over (order by score desc) as finish, rider_number, name, score, bonuses_counted
       from rider_scores
      order by finish, rider_number`,
  );
}

export async function publicLeaderboard(ctx: Ctx) {
  const s = await getSettings(ctx.env);
  if (s.public_leaderboard !== 1) {
    throw new RuleError(403, 'The leader board is hidden until the results are announced.', { hidden: true });
  }
  return { updated_at: now(), rows: await leaderboardRows(ctx.env) };
}

// Only keys in use: some bonus's current reference photo, or an approved candidate's copy.
export async function refPhoto(ctx: Ctx) {
  const key = ctx.params.key;
  if (!key.startsWith('bonus/') || key.includes('..')) throw new RuleError(404, MSG_PHOTO_NOT_FOUND);
  const used = await first(
    ctx.env.DB,
    `select 1 as ok where exists (select 1 from bonuses where ref_photo_path = ?)
        or exists (select 1 from ref_candidates where ref_path = ? and status = 'approved')`,
    key,
    key,
  );
  if (!used) throw new RuleError(404, MSG_PHOTO_NOT_FOUND);
  return serve(ctx.env, key, 'public');
}
