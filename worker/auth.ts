// SPDX-License-Identifier: GPL-3.0-or-later
// Who is calling (SPEC 5.2): rider token, Cloudflare Access token, local dev sign-in, staff roles.
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './env';
import { RuleError } from './errors';
import { first, run, batch, now } from './db';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

export const MSG = {
  badRiderLink: 'This rider link is not valid. Ask the rally staff for a new one.',
  signIn: 'Sign in required. Reload the page to sign in.',
  notScorer: 'Not authorized. Your email is not on the scorer list.',
  notAdmin: 'Not authorized. Only rally admins can do this.',
  notScouter: 'Not authorized. Your email is not on the scouter list.',
};

// ---- Riders ------------------------------------------------------------------------------------

export interface Rider {
  id: number;
  rider_number: number;
  name: string;
  last_seen_at: string | null;
}

export async function riderFromRequest(env: Env, req: Request): Promise<Rider> {
  const token = req.headers.get('X-Rider-Token') || '';
  if (!isUuid(token)) throw new RuleError(401, MSG.badRiderLink);
  const rider = await first<Rider>(
    env.DB,
    'select id, rider_number, name, last_seen_at from riders where token = ?',
    token.toLowerCase(),
  );
  if (!rider) throw new RuleError(401, MSG.badRiderLink);
  return rider;
}

// ---- Dev sign-in (local only) ------------------------------------------------------------------

// Both must hold: the var is on (env.dev only) and the request is to localhost.
export function devLoginAllowed(env: Pick<Env, 'ALLOW_DEV_LOGIN'>, url: URL): boolean {
  return env.ALLOW_DEV_LOGIN === 'true' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

export const DEV_COOKIE = 'rally_dev_email';

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export const looksLikeEmail = (v: string) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v) && v.length <= 254;

// ---- Cloudflare Access -------------------------------------------------------------------------

let jwksCache: { key: string; jwks: JWTVerifyGetKey } | null = null;

function accessKeys(env: Env): JWTVerifyGetKey {
  const key = env.ACCESS_JWKS ? `local:${env.ACCESS_JWKS}` : `remote:${env.ACCESS_TEAM_DOMAIN}`;
  if (jwksCache?.key !== key) {
    const jwks = env.ACCESS_JWKS
      ? createLocalJWKSet(JSON.parse(env.ACCESS_JWKS))
      : createRemoteJWKSet(new URL(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
    jwksCache = { key, jwks };
  }
  return jwksCache.jwks;
}

async function accessEmail(env: Env, req: Request): Promise<string | null> {
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, accessKeys(env), {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
    });
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    return email && looksLikeEmail(email) ? email : null;
  } catch {
    return null;
  }
}

// The signed-in staff email, or a 401. Fails closed: no valid Access token, no email.
export async function staffEmail(env: Env, req: Request, url: URL): Promise<string> {
  if (devLoginAllowed(env, url)) {
    const dev = (req.headers.get('X-Dev-Email') || cookieValue(req, DEV_COOKIE) || '').trim().toLowerCase();
    if (dev && looksLikeEmail(dev)) return dev;
  }
  const email = await accessEmail(env, req);
  if (!email) throw new RuleError(401, MSG.signIn);
  return email;
}

// ---- Staff roles -------------------------------------------------------------------------------

export interface Staff {
  email: string;
  isScorer: boolean;
  isAdmin: boolean;
  isScouter: boolean;
  scouterName: string | null;
}

export async function staffRoles(env: Env, email: string): Promise<Staff> {
  const [sc, so] = await batch(env.DB, [
    ['select is_admin from scorers where email = ?', email],
    ['select name from scouters where email = ?', email],
  ]);
  const scorer = (sc.results[0] as { is_admin: number } | undefined) ?? null;
  const scouter = (so.results[0] as { name: string } | undefined) ?? null;
  return {
    email,
    isScorer: !!scorer,
    isAdmin: scorer?.is_admin === 1,
    isScouter: !!scouter,
    scouterName: scouter?.name ?? null,
  };
}

// Records when a staff email last used the staff API, at most once a minute.
export async function touchStaffSeen(env: Env, email: string): Promise<void> {
  const t = now();
  const cutoff = new Date(Date.now() - 60_000).toISOString();
  await run(
    env.DB,
    `insert into staff_seen (email, last_seen_at) values (?, ?)
     on conflict (email) do update set last_seen_at = excluded.last_seen_at
     where staff_seen.last_seen_at < ?`,
    email,
    t,
    cutoff,
  );
}
