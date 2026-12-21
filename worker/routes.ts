// THE route table (SPEC 5.3). Every request that touches data goes through one of these, and the
// Worker checks the role before the handler runs. tests/worker/security.test.ts compares this
// table with the list in SPEC 5.3, so a new route fails the tests until it is added there too.
import type { Ctx } from './context';
import { readJson } from './context';
import { RuleError, json } from './errors';
import { DEV_COOKIE, looksLikeEmail } from './auth';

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

// Placeholder for routes built in later steps of the rebuild.
const notBuilt: Handler = async () => {
  throw new RuleError(501, 'Not built yet.');
};

// ---- The table ---------------------------------------------------------------------------------

export const ROUTES: Route[] = [
  { method: 'GET', path: '/api/public/leaderboard', role: 'public', handler: notBuilt },
  { method: 'GET', path: '/photos/ref/<key>', role: 'public', handler: notBuilt },

  { method: 'GET', path: '/api/rider/session', role: 'rider', handler: notBuilt },
  { method: 'PUT', path: '/api/rider/photo/<client_id>.<ext>', role: 'rider', handler: notBuilt },
  { method: 'POST', path: '/api/rider/submit', role: 'rider', handler: notBuilt },
  { method: 'GET', path: '/api/rider/photo', role: 'rider', handler: notBuilt },

  { method: 'GET', path: '/api/staff/me', role: 'staff', handler: me },
  { method: 'GET', path: '/api/staff/claims', role: 'scorer', handler: notBuilt },
  { method: 'POST', path: '/api/staff/claims/<id>/decide', role: 'scorer', handler: notBuilt },
  { method: 'POST', path: '/api/staff/claims', role: 'scorer', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/photo/<uuid>.<ext>', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/photo', role: 'staff', handler: notBuilt },
  { method: 'GET', path: '/api/staff/riders', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/bonuses', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/settings', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/summary/<rider_number>', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/activity', role: 'scorer', handler: notBuilt },
  { method: 'GET', path: '/api/staff/leaderboard', role: 'scorer', handler: notBuilt },

  { method: 'PUT', path: '/api/staff/settings', role: 'admin', handler: notBuilt },
  { method: 'GET', path: '/api/staff/admin/riders', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/riders', role: 'admin', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/admin/riders/<id>', role: 'admin', handler: notBuilt },
  { method: 'DELETE', path: '/api/staff/admin/riders/<id>', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/riders/<rider_number>/new-link', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/import/riders', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/bonuses', role: 'admin', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/admin/bonuses/<CODE>', role: 'admin', handler: notBuilt },
  { method: 'DELETE', path: '/api/staff/admin/bonuses/<CODE>', role: 'admin', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/admin/bonuses/<CODE>/photo', role: 'admin', handler: notBuilt },
  { method: 'DELETE', path: '/api/staff/admin/bonuses/<CODE>/photo', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/import/bonuses', role: 'admin', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/admin/combos/<CODE>', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/import/combos', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/delete-all', role: 'admin', handler: notBuilt },
  { method: 'GET', path: '/api/staff/admin/scouters', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/scouters', role: 'admin', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/admin/scouters/<email>', role: 'admin', handler: notBuilt },
  { method: 'DELETE', path: '/api/staff/admin/scouters/<email>', role: 'admin', handler: notBuilt },
  { method: 'GET', path: '/api/staff/admin/candidates', role: 'admin', handler: notBuilt },
  { method: 'POST', path: '/api/staff/admin/candidates/<id>/decide', role: 'admin', handler: notBuilt },

  { method: 'GET', path: '/api/staff/scout/session', role: 'scouter', handler: notBuilt },
  { method: 'PUT', path: '/api/staff/scout/photo/<CODE>/<client_id>.<ext>', role: 'scouter', handler: notBuilt },
  { method: 'POST', path: '/api/staff/scout/submit', role: 'scouter', handler: notBuilt },
  { method: 'GET', path: '/api/staff/scout/leaderboard', role: 'scouter_or_admin', handler: notBuilt },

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

