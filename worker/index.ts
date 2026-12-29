// SPDX-License-Identifier: GPL-3.0-or-later
// Fetch handler (SPEC 5.1): staff page guard, write guard, router, role checks, error replies.
import type { Env } from './env';
import type { Ctx } from './context';
import { matchRoute, type Role } from './routes';
import { RuleError, errorJson, errorReply, json } from './errors';
import { MSG, devLoginAllowed, riderFromRequest, staffEmail, staffRoles, touchStaffSeen } from './auth';

// Same headers as web/_headers, added to the staff pages the Worker serves (SPEC 6.1).
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(self), geolocation=()',
};

const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

// Pages that do not exist, a staff page without a sign-in, and a page that failed on the server all
// send the browser to the landing page, which says what happened (SPEC 6.4). Only a fixed code goes
// in the address, never the path asked for (a mistyped rider link holds the rider's token).
export type SplashCode = 'not-found' | 'sign-in' | 'server';
function toSplash(code: SplashCode): Response {
  return new Response(null, { status: 302, headers: { Location: `/?error=${code}`, 'Cache-Control': 'no-store' } });
}
const isPageRead = (req: Request) => req.method === 'GET' || req.method === 'HEAD';

// An asset answer for a page request: a missing file goes to the landing page instead.
function pageOrSplash(req: Request, res: Response): Response {
  return res.status === 404 && isPageRead(req) ? toSplash('not-found') : res;
}
const STAFF_ROLES = new Set<Role>(['staff', 'scorer', 'admin', 'scouter', 'scouter_or_admin']);

function withHeaders(res: Response, headers: Record<string, string>): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(headers)) out.headers.set(k, v);
  return out;
}

// Writes need X-Rally: 1, and an Origin header (when sent) must be our own origin. This blocks
// cross-site form posts riding on the Access cookie. No CORS headers are ever sent.
function writeAllowed(req: Request, url: URL): boolean {
  if (!WRITE_METHODS.has(req.method)) return true;
  if (req.headers.get('X-Rally') !== '1') return false;
  const origin = req.headers.get('Origin');
  return origin === null || origin === url.origin;
}

async function staffPage(req: Request, env: Env, url: URL): Promise<Response> {
  try {
    await staffEmail(env, req, url);
  } catch {
    if (isPageRead(req)) return toSplash('sign-in');
    return new Response('Sign in required. Open this page again to sign in.', {
      status: 401,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...PAGE_HEADERS },
    });
  }
  // The bare staff address (where Access often sends people back to) shows the staff menu.
  const asset = url.pathname === '/staff' || url.pathname === '/staff/'
    ? new Request(new URL('/staff/index.html', url), req)
    : req;
  const res = pageOrSplash(req, await env.ASSETS.fetch(asset));
  return res.status === 302 ? res : withHeaders(res, { ...PAGE_HEADERS, 'Cache-Control': 'no-store' });
}

async function api(req: Request, env: Env, url: URL, ectx: ExecutionContext): Promise<Response> {
  const found = matchRoute(req.method, url.pathname);
  if (!found) return errorJson(404, 'Not found.');
  const { route, params } = found;

  // The dev route does not exist outside local development.
  if (route.role === 'dev' && !devLoginAllowed(env, url)) return errorJson(404, 'Not found.');
  if (!writeAllowed(req, url)) return errorJson(403, 'Request refused.');

  const ctx: Ctx = {
    req,
    env,
    url,
    params,
    rider: null,
    staff: null,
    waitUntil: (p) => ectx.waitUntil(p),
  };

  if (route.role === 'rider') ctx.rider = await riderFromRequest(env, req);

  if (STAFF_ROLES.has(route.role)) {
    const email = await staffEmail(env, req, url);
    const staff = await staffRoles(env, email);
    await touchStaffSeen(env, email);
    ctx.staff = staff;
    if (route.role === 'scorer' && !staff.isScorer) throw new RuleError(403, MSG.notScorer);
    if (route.role === 'admin' && !staff.isAdmin) throw new RuleError(403, MSG.notAdmin);
    if (route.role === 'scouter' && !staff.isScouter) throw new RuleError(403, MSG.notScouter);
    if (route.role === 'scouter_or_admin' && !staff.isScouter && !staff.isAdmin) {
      throw new RuleError(403, MSG.notScouter);
    }
  }

  const out = await route.handler(ctx);
  return out instanceof Response ? out : json(out ?? { ok: true });
}

export default {
  async fetch(req: Request, env: Env, ectx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const isApi = /^\/(api|photos)(\/|$)/.test(url.pathname);
    try {
      // The API and photos keep their JSON errors: the pages show those messages themselves.
      if (isApi) return await api(req, env, url, ectx);
      if (url.pathname === '/staff' || url.pathname.startsWith('/staff/')) {
        return await staffPage(req, env, url);
      }
      // html_handling is "none" (so rider links are never redirected), so the bare address needs this.
      if (url.pathname === '/') {
        return await env.ASSETS.fetch(new Request(new URL('/index.html', url), req));
      }
      // Any other path reaches the Worker only when no file in web/ matches it.
      return pageOrSplash(req, await env.ASSETS.fetch(req));
    } catch (err) {
      const reply = errorReply(err);
      return !isApi && isPageRead(req) && reply.status >= 500 ? toSplash('server') : reply;
    }
  },
} satisfies ExportedHandler<Env>;
