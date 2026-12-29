// SPDX-License-Identifier: GPL-3.0-or-later
// THE route table (SPEC 5.3). Every request that touches data goes through one of these, and the
// Worker checks the role before the handler runs. tests/worker/security.test.ts compares this
// table with the list in SPEC 5.3, so a new route fails the tests until it is added there too.
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, json } from './errors';
import { DEV_COOKIE, looksLikeEmail } from './auth';
import * as pub from './public';
import * as rider from './rider';
import * as scorer from './scorer';
import * as admin from './admin';
import * as scout from './scout';

export type Role =
  | 'public'
  | 'rider'
  | 'staff' // any signed-in email
  | 'scorer' // includes admins
  | 'admin'
  | 'scouter'
  | 'scouter_or_admin'
  | 'dev'; // local dev sign-in only; 404 anywhere else

export type Handler = (ctx: Ctx) => Promise<Response | unknown>;

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string; // pattern, params in <angle brackets>
  role: Role;
  handler: Handler;
}

// ---- Handlers that belong to the core ----------------------------------------------------------

const me: Handler = async ({ staff }) => ({
  email: staff!.email,
  role: staff!.isAdmin ? 'admin' : staff!.isScorer ? 'scorer' : null,
  is_scouter: staff!.isScouter,
  scouter_name: staff!.scouterName,
});

// Local dev sign-in: sets cookie rally_dev_email. An empty email signs out.
const devLogin: Handler = async (ctx) => {
  const body = await readJson<{ email?: unknown }>(ctx);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email && !looksLikeEmail(email)) throw new RuleError(400, 'Enter an email address.');
  const cookie = email
    ? `${DEV_COOKIE}=${encodeURIComponent(email)}; Path=/; HttpOnly; SameSite=Strict`
    : `${DEV_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  return json({ email: email || null }, 200, { 'Set-Cookie': cookie });
};

// ---- The table ---------------------------------------------------------------------------------

export const ROUTES: Route[] = [
  { method: 'GET', path: '/api/public/leaderboard', role: 'public', handler: pub.publicLeaderboard },
  { method: 'GET', path: '/photos/ref/<key>', role: 'public', handler: pub.refPhoto },

  { method: 'GET', path: '/api/rider/session', role: 'rider', handler: rider.session },
  { method: 'PUT', path: '/api/rider/photo/<client_id>.<ext>', role: 'rider', handler: rider.uploadPhoto },
  { method: 'POST', path: '/api/rider/submit', role: 'rider', handler: rider.submit },
  { method: 'GET', path: '/api/rider/photo', role: 'rider', handler: rider.ownPhoto },

  { method: 'GET', path: '/api/staff/me', role: 'staff', handler: me },
  { method: 'GET', path: '/api/staff/claims', role: 'scorer', handler: scorer.listClaims },
  { method: 'POST', path: '/api/staff/claims/<id>/decide', role: 'scorer', handler: scorer.decide },
  { method: 'POST', path: '/api/staff/claims', role: 'scorer', handler: scorer.addClaim },
  { method: 'PUT', path: '/api/staff/photo/<uuid>.<ext>', role: 'scorer', handler: scorer.uploadStaffPhoto },
  { method: 'GET', path: '/api/staff/photo', role: 'staff', handler: scorer.staffPhoto },
  { method: 'GET', path: '/api/staff/riders', role: 'scorer', handler: scorer.riders },
  { method: 'GET', path: '/api/staff/bonuses', role: 'scorer', handler: scorer.bonuses },
  { method: 'GET', path: '/api/staff/settings', role: 'scorer', handler: scorer.settings },
  { method: 'GET', path: '/api/staff/summary/<rider_number>', role: 'scorer', handler: scorer.summary },
  { method: 'GET', path: '/api/staff/activity', role: 'scorer', handler: scorer.activity },
  { method: 'GET', path: '/api/staff/leaderboard', role: 'scorer', handler: scorer.staffLeaderboard },

  { method: 'PUT', path: '/api/staff/settings', role: 'admin', handler: admin.saveSettings },
  { method: 'GET', path: '/api/staff/admin/riders', role: 'admin', handler: admin.adminRiders },
  { method: 'POST', path: '/api/staff/admin/riders', role: 'admin', handler: admin.addRider },
  { method: 'PUT', path: '/api/staff/admin/riders/<id>', role: 'admin', handler: admin.editRider },
  { method: 'DELETE', path: '/api/staff/admin/riders/<id>', role: 'admin', handler: admin.deleteRider },
  { method: 'POST', path: '/api/staff/admin/riders/<rider_number>/new-link', role: 'admin', handler: admin.newLink },
  { method: 'POST', path: '/api/staff/admin/import/riders', role: 'admin', handler: admin.importRiders },
  { method: 'POST', path: '/api/staff/admin/bonuses', role: 'admin', handler: admin.addBonus },
  { method: 'PUT', path: '/api/staff/admin/bonuses/<CODE>', role: 'admin', handler: admin.editBonus },
  { method: 'DELETE', path: '/api/staff/admin/bonuses/<CODE>', role: 'admin', handler: admin.deleteBonus },
  { method: 'PUT', path: '/api/staff/admin/bonuses/<CODE>/photo', role: 'admin', handler: admin.setBonusPhoto },
  { method: 'DELETE', path: '/api/staff/admin/bonuses/<CODE>/photo', role: 'admin', handler: admin.removeBonusPhoto },
  { method: 'POST', path: '/api/staff/admin/import/bonuses', role: 'admin', handler: admin.importBonuses },
  { method: 'PUT', path: '/api/staff/admin/combos/<CODE>', role: 'admin', handler: admin.setCombo },
  { method: 'POST', path: '/api/staff/admin/import/combos', role: 'admin', handler: admin.importCombos },
  { method: 'POST', path: '/api/staff/admin/delete-all', role: 'admin', handler: admin.deleteAll },
  { method: 'GET', path: '/api/staff/admin/scorers', role: 'admin', handler: admin.listScorers },
  { method: 'POST', path: '/api/staff/admin/scorers', role: 'admin', handler: admin.addScorer },
  { method: 'PUT', path: '/api/staff/admin/scorers/<email>', role: 'admin', handler: admin.setScorerRole },
  { method: 'DELETE', path: '/api/staff/admin/scorers/<email>', role: 'admin', handler: admin.removeScorer },
  { method: 'GET', path: '/api/staff/admin/scouters', role: 'admin', handler: scout.listScouters },
  { method: 'POST', path: '/api/staff/admin/scouters', role: 'admin', handler: scout.addScouter },
  { method: 'PUT', path: '/api/staff/admin/scouters/<email>', role: 'admin', handler: scout.renameScouter },
  { method: 'DELETE', path: '/api/staff/admin/scouters/<email>', role: 'admin', handler: scout.removeScouter },
  { method: 'GET', path: '/api/staff/admin/candidates', role: 'admin', handler: scout.listCandidates },
  { method: 'POST', path: '/api/staff/admin/candidates/<id>/decide', role: 'admin', handler: scout.decideCandidate },

  { method: 'GET', path: '/api/staff/scout/session', role: 'scouter', handler: scout.scoutSession },
  { method: 'PUT', path: '/api/staff/scout/photo/<CODE>/<client_id>.<ext>', role: 'scouter_or_admin', handler: scout.scoutUpload },
  { method: 'POST', path: '/api/staff/scout/submit', role: 'scouter_or_admin', handler: scout.scoutSubmit },
  { method: 'GET', path: '/api/staff/scout/leaderboard', role: 'scouter_or_admin', handler: scout.scoutLeaderboard },

  { method: 'POST', path: '/api/dev/login', role: 'dev', handler: devLogin },
];

// ---- Matching ----------------------------------------------------------------------------------

// <key> may hold slashes (an R2 key); every other param is one path segment. Params are matched
// shortest first, so '<client_id>.<ext>' splits at the last dot.
function compile(path: string): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const src = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/<([A-Za-z_]+)>/g, (_m, name: string) => {
    names.push(name);
    return name === 'key' ? '(.+)' : '([^/]+?)';
  });
  return { re: new RegExp(`^${src}$`), names };
}

const COMPILED = ROUTES.map((r) => ({ route: r, ...compile(r.path) }));

export function matchRoute(
  method: string,
  pathname: string,
): { route: Route; params: Record<string, string> } | null {
  for (const c of COMPILED) {
    if (c.route.method !== method) continue;
    const m = c.re.exec(pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    try {
      c.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
    } catch {
      return null; // bad percent-encoding
    }
    return { route: c.route, params };
  }
  return null;
}

