// SPDX-License-Identifier: GPL-3.0-or-later
// Request handling (SPEC 5.1): routing, write guard, JSON limits, headers, staff pages.
import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { matchRoute } from '../../worker/routes';
import { errorReply } from '../../worker/errors';
import { ADMIN, SCORER, call, callJson, seed } from './helpers';

beforeEach(seed);

describe('routing', () => {
  it('answers unknown API paths and wrong methods with 404', async () => {
    expect(await callJson('/api/nope')).toEqual({ status: 404, data: { error: 'Not found.' } });
    expect(await callJson('/api/staff/me', { method: 'DELETE', as: ADMIN })).toEqual({ status: 404, data: { error: 'Not found.' } });
    expect((await call('/photos/other/x.jpg')).status).toBe(404);
  });

  it('splits params as the spec writes them', () => {
    expect(matchRoute('PUT', '/api/rider/photo/abc-123.jpg')?.params).toEqual({ client_id: 'abc-123', ext: 'jpg' });
    expect(matchRoute('GET', '/photos/ref/bonus/ABCD/x.jpg')?.params).toEqual({ key: 'bonus/ABCD/x.jpg' });
    expect(matchRoute('PUT', '/api/staff/admin/scouters/a.b%40example.com')?.params).toEqual({ email: 'a.b@example.com' });
    expect(matchRoute('PUT', '/api/staff/admin/bonuses/ABCD/photo')?.route.path).toBe('/api/staff/admin/bonuses/<CODE>/photo');
    expect(matchRoute('PUT', '/api/staff/admin/bonuses/ABCD')?.route.path).toBe('/api/staff/admin/bonuses/<CODE>');
    expect(matchRoute('PUT', '/api/staff/scout/photo/ABCD/abc.jpeg')?.params).toEqual({ CODE: 'ABCD', client_id: 'abc', ext: 'jpeg' });
    expect(matchRoute('POST', '/api/staff/claims')?.route.path).toBe('/api/staff/claims');
    expect(matchRoute('POST', '/api/staff/claims/x/decide')?.params).toEqual({ id: 'x' });
    expect(matchRoute('GET', '/api/staff/summary/%E0%A4%A')).toBeNull();
  });
});

describe('write guard', () => {
  const body = { email: ADMIN };

  it('refuses writes without X-Rally: 1', async () => {
    const res = await callJson('/api/dev/login', { body, headers: { 'X-Rally': '' } });
    expect(res).toEqual({ status: 403, data: { error: 'Request refused.' } });
  });

  it('refuses writes from another origin, allows our own', async () => {
    expect((await callJson('/api/dev/login', { body, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await callJson('/api/dev/login', { body, headers: { Origin: 'http://localhost' } })).status).toBe(200);
  });

  it('checks the guard before the role, so a refused write changes nothing', async () => {
    const res = await callJson('/api/staff/admin/riders', { body: { rider_number: 9, name: 'x' }, as: ADMIN, headers: { 'X-Rally': '0' } });
    expect(res.status).toBe(403);
  });
});

describe('JSON bodies', () => {
  it('wants application/json', async () => {
    const res = await callJson('/api/dev/login', { body: { email: ADMIN }, headers: { 'Content-Type': 'text/plain' } });
    expect(res).toEqual({ status: 400, data: { error: 'Bad request.' } });
  });

  it('refuses bad JSON and non-objects', async () => {
    for (const raw of ['{nope', '[1,2]', 'null', '"x"']) {
      const r = await SELF.fetch('http://localhost/api/dev/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Rally': '1' },
        body: raw,
      });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: 'Bad request.' });
    }
  });

  it('refuses bodies over 64 KB', async () => {
    const res = await callJson('/api/dev/login', { body: { email: ADMIN, pad: 'x'.repeat(70 * 1024) } });
    expect(res.status).toBe(413);
  });
});

describe('replies', () => {
  it('carry no-store and nosniff, and never CORS headers', async () => {
    for (const res of [await call('/api/staff/me', { as: SCORER }), await call('/api/nope'), await call('/api/staff/me')]) {
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
      for (const [k] of res.headers) expect(k.toLowerCase()).not.toMatch(/^access-control-/);
    }
    const pre = await call('/api/staff/me', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    for (const [k] of pre.headers) expect(k.toLowerCase()).not.toMatch(/^access-control-/);
  });

  it('turns unexpected errors into a plain 500 with no SQL or stack', async () => {
    const res = errorReply(new Error('D1_ERROR: no such table: secret_stuff at line 3'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Something went wrong on the server. Try again.' });
  });

  it('turns database constraint errors into plain messages', async () => {
    const msg = async (sql: string) => {
      try {
        await env.DB.prepare(sql).run();
      } catch (e) {
        const r = errorReply(e);
        return [r.status, ((await r.json()) as { error: string }).error];
      }
      return null;
    };
    expect(await msg("insert into scorers (email) values ('admin@example.com')")).toEqual([400, 'That is already used.']);
    expect(await msg("insert into combo_members values ('ARSN', 'NOPE')")).toEqual([400, 'That is still in use.']);
    expect(await msg("insert into bonuses (code, points) values ('bad', 1)")).toEqual([400, 'That value is not allowed.']);
    await env.DB.prepare(
      `insert into claims (id, rider_id, bonus_code, submitted_by, last_actor, status)
       values ('00000000-0000-4000-8000-000000000001', 1, 'ABCD', 'rider 1', 'rider 1', 'approved')`,
    ).run();
    expect(await msg("update claims set status = 'denied' where id = '00000000-0000-4000-8000-000000000001'")).toEqual([
      400, 'Cannot change a claim from this status. Revert it to pending first.',
    ]);
  });
});

const splash = (res: Response) => [res.status, res.headers.get('Location')];

describe('staff pages', () => {
  it('need a sign-in: a page read goes to the landing page, anything else is a plain 401', async () => {
    const res = await call('/staff/scorer.html', { host: 'app.snafurally.com' });
    expect(splash(res)).toEqual([302, '/?error=sign-in']);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const post = await call('/staff/scorer.html', { host: 'app.snafurally.com', method: 'POST' });
    expect(post.status).toBe(401);
    expect(await post.text()).toBe('Sign in required. Open this page again to sign in.');
  });

  it('are served with the security headers once signed in', async () => {
    const res = await call('/staff/scorer.html', { as: SCORER });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toMatch(/default-src 'self'/);
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('/staff, /staff/ and /staff/index.html show the staff menu, behind the sign-in', async () => {
    for (const path of ['/staff', '/staff/', '/staff/index.html']) {
      expect(splash(await call(path, { host: 'app.snafurally.com' })), path).toEqual([302, '/?error=sign-in']);
      const res = await call(path, { as: SCORER });
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Content-Security-Policy'), path).toMatch(/default-src 'self'/);
      expect(await res.text(), path).toContain('<a href="/staff/scorer.html">Scorer review</a>');
    }
  });

  it('a staff page that does not exist goes to the landing page', async () => {
    expect(splash(await call('/staff/no-such-page.html', { as: SCORER }))).toEqual([302, '/?error=not-found']);
  });
});

describe('landing page and missing pages', () => {
  it('/ serves the landing page', async () => {
    const res = await call('/');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<h1>SNAFU Rally</h1>');
  });

  it('a page that does not exist goes to the landing page, without the path or its query', async () => {
    for (const path of ['/no-such-page.html', '/rider?t=secret-token']) {
      const res = await call(path);
      expect(splash(res), path).toEqual([302, '/?error=not-found']);
    }
  });

  it('the API and photos keep their JSON 404', async () => {
    for (const path of ['/api/no-such-route', '/photos/nope', '/api', '/photos']) {
      const res = await call(path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found.' });
    }
  });
});
