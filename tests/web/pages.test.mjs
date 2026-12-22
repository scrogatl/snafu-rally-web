// SPDX-License-Identifier: GPL-3.0-or-later
// Leader board, file checks and hostile text (SPEC 8.2 tests 18-20; 12.6 hostile scouter text).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  useServer, reset, newPage, api, rows, riderClaim, decide, scoutClaim, navLinks, riderUrl, root,
  TOKEN1, ADMIN, SCORER, SCOUTER, PNG2,
} from './harness.mjs';
import { parseJsonc, checkConfig } from '../../scripts/check-config.mjs';
import { fillConfig } from '../../scripts/deploy-config.mjs';

useServer();
beforeEach(reset);

const text = (path) => readFileSync(new URL(path, root), 'utf8');

// ---- 18. Leader board ----------------------------------------------------------------------------

test('leader board: public table; a scorer gets the nav; hidden -> info and no table; offline keeps the last table', async () => {
  await decide(await riderClaim(TOKEN1, 'ABCD'), 'approved');
  const { page, ctx, errors } = await newPage();
  await page.clock.install();
  await page.goto('/leaderboard.html');
  await page.locator('#rows tr').nth(1).waitFor();
  const table = await page.$$eval('#rows tr', (trs) => trs.map((t) => [...t.cells].map((c) => c.textContent)));
  assert.deepEqual(table, [['1', '1', 'Ada Rider', '1', '100'], ['2', '2', 'Bo Rider', '0', '0']]);
  assert.deepEqual(await navLinks(page), [], 'the public sees no staff links');

  // No signal: the last table stays
  await ctx.setOffline(true);
  await page.clock.runFor(31_000);
  await page.getByText(/No signal - last updated/).waitFor();
  assert.equal(await page.isVisible('#board'), true);
  await ctx.setOffline(false);

  const scorer = await newPage({ as: SCORER });
  await scorer.page.goto('/leaderboard.html');
  await scorer.page.locator('nav.nav').waitFor();
  assert.deepEqual(await navLinks(scorer.page), ['Review', 'Activity', 'Leader board']);

  // Hidden by the admin: the public gets a plain message and no table; scorers still see it
  await api('/api/staff/settings', { as: ADMIN, method: 'PUT', body: {
    event_name: 'SNAFU Rally', max_attempts: 3, claims_open: true, rider_sees_score: false, rider_sees_status: true } });
  const hidden = await newPage();
  await hidden.page.goto('/leaderboard.html');
  await hidden.page.getByText('The leader board is hidden until the results are announced.').waitFor();
  assert.equal(await hidden.page.isVisible('#board'), false);
  assert.equal(await hidden.page.getAttribute('#msg', 'class'), 'msg info');
  await scorer.page.reload();
  await scorer.page.locator('#rows tr').nth(1).waitFor();
  assert.deepEqual([...errors, ...scorer.errors, ...hidden.errors], []);
});

// ---- 19. Files (no browser) ----------------------------------------------------------------------

const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root }).toString().split('\n').filter(Boolean);
const isText = (f) => /\.(m?js|ts|jsonc?|html|css|sql|md|toml|txt|csv|yml|yaml)$|(^|\/)(_headers|\.gitignore|LICENSE)$/.test(f);

test('landing page: missing pages land here with a message; the address is cleaned; odd codes show fixed text', async () => {
  const { page, errors } = await newPage();
  await page.goto('/');
  await page.getByRole('heading', { name: 'Snafu Rally' }).waitFor();
  assert.equal(await page.isVisible('#error'), false, 'no message on a plain visit');
  assert.equal(await page.isVisible('#dev'), true, 'dev sign-in on localhost');

  // A mistyped rider link: the token must not travel to the landing page address.
  await page.goto('/rider?t=11111111-1111-4111-8111-111111111111');
  await page.locator('#error', { hasText: 'That page does not exist.' }).waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/', 'code dropped from the address');
  await page.reload();
  assert.equal(await page.isVisible('#error'), false, 'a reload does not show it again');

  await page.goto('/staff/no-such-page.html');
  await page.locator('#error', { hasText: 'Please sign in' }).waitFor();

  await page.goto('/?error=%3Cimg%20src%3Dx%3E');
  await page.locator('#error', { hasText: 'Something went wrong. Try again, or start from this page.' }).waitFor();
  assert.equal(await page.locator('img[src="x"]').count(), 0);

  const res = await page.request.get('/api/no-such-route');
  assert.equal(res.status(), 404, 'the API keeps its JSON 404');
  assert.deepEqual(await res.json(), { error: 'Not found.' });
  assert.deepEqual(errors, []);
});

test('files: no secrets in the repository', () => {
  const bad = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'signed token'],
    [/\b(sk|rk)_live_[0-9A-Za-z]{10,}/, 'live API key'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
    [/\bgh[pousr]_[0-9A-Za-z]{30,}/, 'GitHub token'],
    [/CLOUDFLARE_API_TOKEN\s*[=:]\s*["']?[0-9A-Za-z_-]{20,}/, 'Cloudflare API token'],
  ];
  const found = [];
  for (const f of listed.filter(isText).filter((x) => x !== 'package-lock.json')) {
    let body;
    try { body = text(f); } catch { continue; }
    for (const [re, what] of bad) if (re.test(body)) found.push(`${f}: ${what}`);

  }
  assert.deepEqual(found, []);
  assert.ok(!listed.includes('.dev.vars'), '.dev.vars is never committed');
});

test('files: every source file has the license line', () => {
  // Vendored code keeps its own license.
  const skip = /^(web\/vendor\/|\.claude\/)/;
  const source = listed.filter((f) => !skip.test(f) && /\.(ts|mjs|js|css|html|sql|jsonc)$|(^|\/)_headers$/.test(f));
  assert.ok(source.length > 40, `found ${source.length} source files`);
  const missing = source.filter((f) => !text(f).split('\n').slice(0, 3).some((l) => l.includes('SPDX-License-Identifier: GPL-3.0-or-later')));
  assert.deepEqual(missing, []);
});

function webFiles(dir = 'web', out = []) {
  for (const name of readdirSync(new URL(`${dir}/`, root))) {
    const p = `${dir}/${name}`;
    if (statSync(new URL(p, root)).isDirectory()) { if (name !== 'vendor') webFiles(p, out); } else out.push(p);
  }
  return out;
}

test('files: pages load only same-origin scripts, with no inline scripts or on...= handlers', () => {
  const pages = webFiles().filter((f) => f.endsWith('.html'));
  assert.ok(pages.length >= 8, `found ${pages.length} pages`);
  for (const f of pages) {
    const html = text(f);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const src = /\bsrc="([^"]+)"/.exec(m[1])?.[1];
      assert.ok(src, `${f}: inline script`);
      assert.ok(!/^(https?:)?\/\//i.test(src), `${f}: script from another site: ${src}`);
      assert.equal(m[2].trim(), '', `${f}: script with a body`);
    }
    assert.doesNotMatch(html, /<link[^>]+href="(https?:)?\/\//i, `${f}: stylesheet from another site`);
  }
  for (const f of webFiles().filter((x) => /\.(html|js)$/.test(x))) {
    assert.doesNotMatch(text(f), /<[a-z][^>]*\son[a-z]+\s*=/i, `${f}: inline on...= handler`);
    assert.doesNotMatch(text(f), /\bjavascript:/i, `${f}: javascript: link`);
  }
});

test('files: rider page has no-referrer; _headers has the CSP; dev sign-in is off in the production config', () => {
  assert.match(text('web/rider.html'), /<meta name="referrer" content="no-referrer">/);
  const headers = text('web/_headers');
  assert.match(headers, /Content-Security-Policy: default-src 'self';[^\n]*script-src 'self';[^\n]*frame-ancestors 'none'/);
  assert.doesNotMatch(headers, /unsafe-eval/);
  assert.match(headers, /Referrer-Policy: no-referrer/);

  const config = parseJsonc(text('wrangler.jsonc'));
  assert.equal('ALLOW_DEV_LOGIN' in (config.vars || {}), false, 'no ALLOW_DEV_LOGIN at the top level');
  assert.equal(config.env.dev.vars.ALLOW_DEV_LOGIN, 'true');
  assert.equal(config.assets.html_handling, 'none', 'rider links are never redirected');
});

test('files: check-config refuses placeholders and dev sign-in, accepts a filled-in config', () => {
  const config = parseJsonc(text('wrangler.jsonc'));
  const filled = structuredClone(config);
  filled.d1_databases[0].database_id = '0c0ffee0-0000-4000-8000-000000000000';
  filled.vars.ACCESS_TEAM_DOMAIN = 'rally.cloudflareaccess.com';
  filled.vars.ACCESS_AUD = 'a'.repeat(64);
  assert.deepEqual(checkConfig(filled), []);

  const placeholder = structuredClone(filled);
  placeholder.vars.ACCESS_AUD = 'REPLACE-WITH-ACCESS-AUD';
  assert.match(checkConfig(placeholder).join('\n'), /vars\.ACCESS_AUD still has a placeholder/);

  const dev = structuredClone(filled);
  dev.vars.ALLOW_DEV_LOGIN = 'true';
  assert.match(checkConfig(dev).join('\n'), /ALLOW_DEV_LOGIN must not be set outside env.dev/);

  const jwks = structuredClone(filled);
  jwks.vars.ACCESS_JWKS = '{}';
  assert.match(checkConfig(jwks).join('\n'), /ACCESS_JWKS is for tests only/);
});

test('files: the committed wrangler.jsonc keeps placeholders; deploy-config fills them from variables', () => {
  const source = text('wrangler.jsonc');
  const config = parseJsonc(source);
  assert.equal(config.d1_databases[0].database_id, 'REPLACE-WITH-DATABASE-ID', 'no real database id in the repo');
  assert.equal(config.vars.ACCESS_TEAM_DOMAIN, 'REPLACE-WITH-TEAM.cloudflareaccess.com');
  assert.equal(config.vars.ACCESS_AUD, 'REPLACE-WITH-ACCESS-AUD');
  assert.match(text('.gitignore'), /^deploy\.env$/m);
  assert.match(text('.gitignore'), /^wrangler\.deploy\.jsonc$/m);

  const env = {
    RALLY_D1_DATABASE_ID: '0c0ffee0-0000-4000-8000-000000000000',
    RALLY_ACCESS_TEAM_DOMAIN: 'rally.cloudflareaccess.com',
    RALLY_ACCESS_AUD: 'a'.repeat(64),
  };
  const filled = fillConfig(source, env);
  assert.deepEqual(filled.problems, []);
  const out = parseJsonc(filled.text);
  assert.equal(out.d1_databases[0].database_id, env.RALLY_D1_DATABASE_ID);
  assert.equal(out.vars.ACCESS_AUD, env.RALLY_ACCESS_AUD);
  assert.equal(out.env.dev.d1_databases[0].database_id, 'local-dev', 'env.dev is left alone');
  assert.deepEqual(checkConfig(out), []);

  const missing = fillConfig(source, { ...env, RALLY_ACCESS_AUD: '' });
  assert.match(missing.problems.join('\n'), /RALLY_ACCESS_AUD is not set/);
  const bad = fillConfig(source, { ...env, RALLY_ACCESS_TEAM_DOMAIN: 'https://rally.cloudflareaccess.com' });
  assert.match(bad.problems.join('\n'), /RALLY_ACCESS_TEAM_DOMAIN does not look right/);
});

// ---- 20. Hostile text ----------------------------------------------------------------------------

const H = `"'><img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>&amp;`;
const OLIVE = 'olive@example.com';

async function hostileData() {
  await api('/api/staff/settings', { as: ADMIN, method: 'PUT', body: {
    event_name: H, max_attempts: 3, claims_open: true, rider_sees_score: true, rider_sees_status: true } });
  const ada = rows('select id from riders where rider_number = 1')[0].id;
  await api(`/api/staff/admin/riders/${ada}`, { as: ADMIN, method: 'PUT', body: { rider_number: 1, name: H } });
  await api('/api/staff/admin/bonuses/ABCD', { as: ADMIN, method: 'PUT', body: { points: 100, name: H, description: H, sort_order: 1 } });
  await api('/api/staff/admin/scouters', { as: ADMIN, body: { email: OLIVE, name: H } });
  await api(`/api/staff/admin/scouters/${encodeURIComponent(SCOUTER)}`, { as: ADMIN, method: 'PUT', body: { name: H } });

  await decide(await riderClaim(TOKEN1, 'ABCD', { note: H }), 'denied', H);
  await riderClaim(TOKEN1, 'BRDG', { note: H, png: PNG2 });
  await decide(await riderClaim(TOKEN1, 'LAKE'), 'approved');
  await scoutClaim('ABCD', { as: OLIVE, note: H });
  const k = await scoutClaim('BRDG', { note: H });
  await api(`/api/staff/admin/candidates/${k}/decide`, { as: ADMIN, body: { approve: false, reason: H } });
  await scoutClaim('LAKE', { note: H });
}

// Nothing ran, no element was made from the text, and the text shows as text.
async function checkSafe(page, where, { mustShow = true } = {}) {
  assert.equal(await page.evaluate(() => window.__pwned), undefined, `${where}: script ran`);
  assert.equal(await page.locator('img[src="x"], body script:not([src])').count(), 0, `${where}: markup became elements`);
  if (mustShow) assert.ok((await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('input, textarea, option')].map((e) => e.value || e.textContent).join(' ')))
    .includes('<script>window.__pwned=1</script>&amp;'), `${where}: the text is not shown as text`);
}

test('hostile text renders as text on every page; nothing runs', async () => {
  await hostileData();

  // Rider: list, bonus view with history and reason; and a server error message
  const r = await newPage();
  await r.page.goto(riderUrl());
  await r.page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  await checkSafe(r.page, 'rider list');
  assert.equal(await r.page.title(), H);
  await r.page.click('[data-code="ABCD"]');
  await r.page.getByText('Your submissions').waitFor();
  await checkSafe(r.page, 'rider bonus');
  await r.page.route('**/api/rider/submit', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: H }) }));
  await r.page.setInputFiles('#photo', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(PNG2) });
  await r.page.getByRole('button', { name: 'Submit bonus' }).click();
  await r.page.locator('#claim-msg.error').waitFor();
  await checkSafe(r.page, 'rider error message');

  // Review: cards, table, dialog, add form, rider summary
  const s = await newPage({ as: SCORER });
  await s.page.goto('/staff/scorer.html');
  await s.page.locator('.claim').first().waitFor();
  await checkSafe(s.page, 'review cards');
  await s.page.click('[data-tab="decided"]');
  await s.page.locator('.claim .badge.denied').waitFor();
  await checkSafe(s.page, 'review decided');
  await s.page.click('[data-tab="pending"]');
  await s.page.getByRole('button', { name: 'Table', exact: true }).click();
  await s.page.locator('#table-pending [data-act="approved"]').first().waitFor();
  await checkSafe(s.page, 'review table');
  await s.page.locator('#table-pending .open-claim').first().click();
  await s.page.locator('#claim-dlg').waitFor();
  await checkSafe(s.page, 'review dialog');
  await s.page.locator('#dlg-close').click();
  await s.page.click('[data-tab="add"]');
  await s.page.locator('#a-bonus').waitFor();
  await checkSafe(s.page, 'review add form');
  await s.page.click('[data-tab="summary"]');
  await s.page.selectOption('#sum-rider', '1');
  await s.page.locator('.summary-sheet').waitFor();
  await checkSafe(s.page, 'rider summary');

  // Activity: feed (reasons, actions), riders, staff
  await s.page.goto('/staff/activity.html');
  await s.page.locator('#feed tbody tr').nth(3).waitFor();
  await checkSafe(s.page, 'activity feed');
  await s.page.getByRole('button', { name: 'Riders', exact: true }).click();
  await checkSafe(s.page, 'activity riders');

  // Leader board, public and staff
  await s.page.goto('/leaderboard.html');
  await s.page.locator('#rows tr').first().waitFor();
  await checkSafe(s.page, 'leader board (staff)');
  const pub = await newPage();
  await pub.page.goto('/leaderboard.html');
  await pub.page.locator('#rows tr').first().waitFor();
  await checkSafe(pub.page, 'leader board (public)');

  // Admin: settings, riders, scouters
  const a = await newPage({ as: ADMIN });
  await a.page.goto('/staff/admin.html');
  await a.page.locator('#scouters tbody tr').nth(1).waitFor();
  await a.page.waitForFunction(() => document.querySelector('#s-name').value.length > 0);
  await checkSafe(a.page, 'admin');
  await a.page.click('[data-edit-scouter="olive@example.com"]');
  await a.page.locator('#edit #f-name').waitFor();
  await checkSafe(a.page, 'admin editor');
  await a.page.locator('#edit-cancel').click();

  // Bonuses: review cards (scouter name, note), decided (reason), bonuses, combos
  await a.page.goto('/staff/bonuses.html');
  await a.page.locator('[data-candidate]').first().waitFor();
  await checkSafe(a.page, 'bonuses review');
  await a.page.check('#show-decided');
  await checkSafe(a.page, 'bonuses decided');
  await a.page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await checkSafe(a.page, 'bonuses table');
  await a.page.click('[data-edit-bonus="ABCD"]');
  await a.page.locator('#edit #f-name').waitFor();
  await checkSafe(a.page, 'bonus editor');

  // Scout: event, bonus names, own history (reason, note)
  const sc = await newPage({ as: SCOUTER });
  await sc.page.goto('/staff/scout.html');
  await sc.page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  await checkSafe(sc.page, 'scout list');
  await sc.page.click('[data-code="BRDG"]');
  await sc.page.locator('#b-history-list li').waitFor();
  await checkSafe(sc.page, 'scout history');
  await sc.page.click('#back');
  await sc.page.getByRole('tab', { name: 'Leader board' }).click();
  await sc.page.locator('#board tr').first().waitFor();
  await checkSafe(sc.page, 'scout board');

  assert.deepEqual([...r.errors, ...s.errors, ...pub.errors, ...a.errors, ...sc.errors], []);
});
