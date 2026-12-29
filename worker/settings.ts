// SPDX-License-Identifier: GPL-3.0-or-later
// The single settings row.
import type { Env } from './env';
import { first } from './db';

export interface Settings {
  event_name: string;
  max_attempts: number;
  claims_open: number;
  rider_sees_score: number;
  rider_sees_status: number;
  max_ref_photos: number;
  public_leaderboard: number;
}

export async function getSettings(env: Env): Promise<Settings> {
  const s = await first<Settings>(
    env.DB,
    `select event_name, max_attempts, claims_open, rider_sees_score, rider_sees_status, max_ref_photos,
            public_leaderboard from settings where id = 1`,
  );
  if (!s) throw new Error('settings row is missing');
  return s;
}

// As the pages see it: booleans instead of 0 / 1.
export function settingsReply(s: Settings) {
  return {
    event_name: s.event_name,
    max_attempts: s.max_attempts,
    claims_open: s.claims_open === 1,
    rider_sees_score: s.rider_sees_score === 1,
    rider_sees_status: s.rider_sees_status === 1,
    max_ref_photos: s.max_ref_photos,
    public_leaderboard: s.public_leaderboard === 1,
  };
}
