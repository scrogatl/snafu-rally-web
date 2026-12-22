// SPDX-License-Identifier: GPL-3.0-or-later
// Who is calling (SPEC 5.2): Access tokens, dev sign-in guard, roles, staff_seen.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { devLoginAllowed } from '../../worker/auth';
import { ADMIN, SCORER, SCOUTER, STRANGER, TOKEN1, accessToken, call, callJson, seed } from './helpers';

beforeEach(seed);

const SIGN_IN = 'Sign in required. Reload the page to sign in.';
const withJwt = (jwt: string, host?: string) => callJson('/api/staff/me', { headers: { 'Cf-Access-Jwt-Assertion': jwt }, host });

describe('Cloudflare Access token', () => {
  it('accepts a good token and lower-cases the email', async () => {
    const { status, data } = await withJwt(await accessToken('Scorer@Example.com'));
    expect(status).toBe(200);
    expect(data).toEqual({ email: SCORER, role: 'scorer', is_scouter: false, scouter_name: null });
  });

  it('works on a host that is not localhost (production path)', async () => {
    const { status, data } = await withJwt(await accessToken(ADMIN), 'app.snafurally.com');
    expect(status).toBe(200);
    expect(data.role).toBe('admin');
  });

  it('refuses a wrong audience, a wrong issuer, an expired token, junk and a missing header', async () => {
    const bad = [
      await accessToken(SCORER, { aud: 'someone-else' }),
      await accessToken(SCORER, { iss: 'https://evil.cloudflareaccess.com' }),
      await accessToken(SCORER, { expiresIn: Math.floor(Date.now() / 1000) - 60 }),
      'not.a.token',
    ];
    for (const jwt of bad) {
      expect(await withJwt(jwt, 'app.snafurally.com')).toEqual({ status: 401, data: { error: SIGN_IN } });
    }
    expect(await callJson('/api/staff/me', { host: 'app.snafurally.com' })).toEqual({ status: 401, data: { error: SIGN_IN } });
    expect(await callJson('/api/staff/me')).toEqual({ status: 401, data: { error: SIGN_IN } });
  });

  it('refuses a token signed by another key', async () => {
    const { SignJWT, generateKeyPair } = await import('jose');
    const { privateKey } = await generateKeyPair('RS256');
    const jwt = await new SignJWT({ email: SCORER })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(`https://${env.ACCESS_TEAM_DOMAIN}`)
      .setAudience(env.ACCESS_AUD)
      .setExpirationTime('1h')
      .sign(privateKey);
    expect((await withJwt(jwt)).status).toBe(401);
  });
});

describe('dev sign-in', () => {
  it('needs both the var and a localhost request', () => {
    const local = new URL('http://localhost/api/staff/me');
    expect(devLoginAllowed({ ALLOW_DEV_LOGIN: 'true' }, local)).toBe(true);
    expect(devLoginAllowed({ ALLOW_DEV_LOGIN: 'true' }, new URL('http://127.0.0.1/x'))).toBe(true);
    expect(devLoginAllowed({ ALLOW_DEV_LOGIN: 'false' }, local)).toBe(false);
    expect(devLoginAllowed({}, local)).toBe(false);
    expect(devLoginAllowed({ ALLOW_DEV_LOGIN: 'true' }, new URL('https://app.snafurally.com/x'))).toBe(false);
    expect(devLoginAllowed({ ALLOW_DEV_LOGIN: 'true' }, new URL('http://localhost.evil.com/x'))).toBe(false);
  });

  it('accepts the header and the cookie on localhost', async () => {
    expect((await callJson('/api/staff/me', { as: SCORER })).data.email).toBe(SCORER);
    const { data } = await callJson('/api/staff/me', { headers: { Cookie: `rally_dev_email=${encodeURIComponent(ADMIN)}` } });
    expect(data.role).toBe('admin');
  });

  it('ignores the header and the cookie on another host', async () => {
    const host = 'app.snafurally.com';
    expect((await callJson('/api/staff/me', { as: ADMIN, host })).status).toBe(401);
    expect((await callJson('/api/staff/me', { headers: { Cookie: `rally_dev_email=${ADMIN}` }, host })).status).toBe(401);
  });

  it('sets and clears the cookie through /api/dev/login on localhost only', async () => {
    const res = await call('/api/dev/login', { body: { email: 'Admin@Example.com' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Set-Cookie')).toMatch(/^rally_dev_email=admin%40example\.com; Path=\/; HttpOnly; SameSite=Strict/);
    const out = await call('/api/dev/login', { body: { email: '' } });
    expect(out.headers.get('Set-Cookie')).toMatch(/Max-Age=0/);
    expect(await callJson('/api/dev/login', { body: { email: 'nope' } })).toEqual({
      status: 400, data: { error: 'Enter an email address.' },
    });
    expect(await callJson('/api/dev/login', { body: { email: ADMIN }, host: 'app.snafurally.com' })).toEqual({
      status: 404, data: { error: 'Not found.' },
    });
  });
});

describe('roles', () => {
  it('reads roles from the scorers and scouters tables', async () => {
    expect((await callJson('/api/staff/me', { as: ADMIN })).data).toEqual({ email: ADMIN, role: 'admin', is_scouter: false, scouter_name: null });
    expect((await callJson('/api/staff/me', { as: SCOUTER })).data).toEqual({ email: SCOUTER, role: null, is_scouter: true, scouter_name: 'Sam Scout' });
    expect((await callJson('/api/staff/me', { as: STRANGER })).data).toEqual({ email: STRANGER, role: null, is_scouter: false, scouter_name: null });
    await env.DB.prepare("insert into scouters (email, name) values (?, 'Scoring Scout')").bind(SCORER).run();
    expect((await callJson('/api/staff/me', { as: SCORER })).data).toMatchObject({ role: 'scorer', is_scouter: true });
  });

  it('refuses each staff role with its message', async () => {
    const scorerOnly = '/api/staff/riders';
    const adminOnly = '/api/staff/admin/riders';
    const scouterOnly = '/api/staff/scout/session';
    const scoutBoard = '/api/staff/scout/leaderboard';
    const notScorer = { error: 'Not authorized. Your email is not on the scorer list.' };
    const notAdmin = { error: 'Not authorized. Only rally admins can do this.' };
    const notScouter = { error: 'Not authorized. Your email is not on the scouter list.' };
    expect(await callJson(scorerOnly, { as: STRANGER })).toEqual({ status: 403, data: notScorer });
    expect(await callJson(scorerOnly, { as: SCOUTER })).toEqual({ status: 403, data: notScorer });
    expect(await callJson(adminOnly, { as: SCORER })).toEqual({ status: 403, data: notAdmin });
    expect(await callJson(scouterOnly, { as: ADMIN })).toEqual({ status: 403, data: notScouter });
    expect(await callJson(scoutBoard, { as: SCORER })).toEqual({ status: 403, data: notScouter });
    // Allowed callers get past the role check.
    expect((await call(scorerOnly, { as: SCORER })).status).toBe(200);
    expect((await call(scorerOnly, { as: ADMIN })).status).toBe(200);
    expect((await call(adminOnly, { as: ADMIN })).status).toBe(200);
    expect((await call(scoutBoard, { as: ADMIN })).status).toBe(200);
    expect((await call(scoutBoard, { as: SCOUTER })).status).toBe(200);
  });

  it('checks the rider token', async () => {
    const bad = { error: 'This rider link is not valid. Ask the rally staff for a new one.' };
    expect(await callJson('/api/rider/session')).toEqual({ status: 401, data: bad });
    expect(await callJson('/api/rider/session', { token: 'not-a-uuid' })).toEqual({ status: 401, data: bad });
    expect(await callJson('/api/rider/session', { token: crypto.randomUUID() })).toEqual({ status: 401, data: bad });
    expect((await call('/api/rider/session', { token: TOKEN1 })).status).toBe(200);
    // A staff sign-in is not a rider token.
    expect((await call('/api/rider/session', { as: ADMIN })).status).toBe(401);
  });
});

describe('staff_seen', () => {
  const seen = async (email: string) =>
    (await env.DB.prepare('select last_seen_at from staff_seen where email = ?').bind(email).first<{ last_seen_at: string }>())?.last_seen_at;

  it('records a staff request, at most once a minute', async () => {
    expect(await seen(SCORER)).toBeUndefined();
    await call('/api/staff/me', { as: SCORER });
    const first = await seen(SCORER);
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT/);
    await call('/api/staff/me', { as: SCORER });
    expect(await seen(SCORER)).toBe(first);
    const old = new Date(Date.now() - 120_000).toISOString();
    await env.DB.prepare('update staff_seen set last_seen_at = ? where email = ?').bind(old, SCORER).run();
    await call('/api/staff/me', { as: SCORER });
    expect(await seen(SCORER)).not.toBe(old);
  });

  it('records strangers too (the Activity page lists only scorers)', async () => {
    await call('/api/staff/me', { as: STRANGER });
    expect(await seen(STRANGER)).toBeTruthy();
  });
});
