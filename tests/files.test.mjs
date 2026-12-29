// SPDX-License-Identifier: GPL-3.0-or-later
// File checks (SPEC 8.2 test 19): plain Node, no server, no browser, no database. Run by
// npm run test:files (part of npm test and npm run test:quick).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseJsonc, checkConfig } from '../scripts/check-config.mjs';
import { fillConfig, parseEnvFile, nodeTooOld } from '../scripts/deploy-config.mjs';
import { versionLabel } from '../scripts/deploy.mjs';
import { parseCoord } from '../web/staff/coords.js';

const root = new URL('..', import.meta.url);
const text = (path) => readFileSync(new URL(path, root), 'utf8');

const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root }).toString().split('\n').filter(Boolean);
const isText = (f) => /\.(m?js|ts|jsonc?|html|css|sql|md|toml|txt|csv|yml|yaml)$|(^|\/)(_headers|\.gitignore|LICENSE)$/.test(f);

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

  const logs = structuredClone(filled);
  logs.observability = { ...logs.observability, redact_query_string: false };
  assert.match(checkConfig(logs).join('\n'), /redact_query_string must not be false/);
  assert.equal(config.observability.redact_query_string, true, 'the committed config redacts query strings');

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

test('files: pictures stay small for riders on poor signal, and phones keep them', () => {
  const size = (f) => statSync(new URL(f, root)).size;
  assert.ok(size('web/img/bg.jpg') <= 40_000, `web/img/bg.jpg is ${size('web/img/bg.jpg')} bytes: every page loads it`);
  assert.ok(size('web/img/splash.jpg') <= 150_000, 'web/img/splash.jpg (landing page only) under 150 KB');
  assert.match(text('web/styles.css'), /url\("img\/bg\.jpg"\)/, 'staff and public pages use the small picture');
  assert.match(text('web/rider.html'), /<body class="no-picture">/, 'the rider page goes without it');
  assert.match(text('web/_headers'), /^\/img\/\*\n\s+Cache-Control: public, max-age=31536000, immutable$/m);
});

test('files: a deploy is labelled with its git commit, and says when there were uncommitted changes', () => {
  assert.deepEqual(versionLabel({ branch: 'main', sha: '828888a', subject: 'Rider page: a leader board link', dirty: false }),
    { tag: '828888a', message: 'main 828888a Rider page: a leader board link' });
  const dirty = versionLabel({ branch: 'main', sha: '828888a', subject: 'x', dirty: true });
  assert.deepEqual(dirty, { tag: '828888a-dirty', message: 'main 828888a x (plus uncommitted changes)' });
  const long = versionLabel({ branch: 'main', sha: '828888a', subject: 'word '.repeat(40), dirty: true });
  assert.ok(long.message.length <= 100, `message is ${long.message.length} characters`);
  assert.match(long.message, /\.\.\. \(plus uncommitted changes\)$/);
  assert.match(text('package.json'), /"deploy": "[^"]*node scripts\/deploy\.mjs"/);
});

test('files: deploy.env is read without Node flags; an old Node gets a plain message', () => {
  assert.deepEqual(parseEnvFile('# comment\r\n\r\nRALLY_A=1\nexport RALLY_B = "two words"\nRALLY_C=\'x\'\nnot a line\n'),
    { RALLY_A: '1', RALLY_B: 'two words', RALLY_C: 'x' });
  assert.equal(nodeTooOld('18.19.1'), true);
  assert.equal(nodeTooOld('22.18.0'), true);
  assert.equal(nodeTooOld('22.19.0'), false);
  assert.equal(nodeTooOld('24.16.0'), false);
  assert.doesNotMatch(text('package.json'), /--env-file/, 'no Node flag that old versions reject');
  assert.match(text('package.json'), /"engines": \{ "node": ">=22\.19" \}/);
  assert.equal(text('.nvmrc').trim(), '24');
});

test('files: the page coordinate parser agrees with the Worker one (same examples)', () => {
  const { cases } = JSON.parse(text('tests/shared/coords-cases.json'));
  for (const [axis, input, want] of cases) {
    const got = parseCoord(input, axis);
    if (want === 'bad') assert.ok(Number.isNaN(got), `${axis} ${JSON.stringify(input)} should be refused, got ${got}`);
    else assert.equal(got, want, `${axis} ${JSON.stringify(input)}`);
  }
  // The two copies keep the same rules: same lines once the TypeScript types are taken out.
  const body = (f) => text(f).split('\n').filter((l) => !l.startsWith('//') && !/^export type /.test(l))
    .join('\n').replace(/\(v: unknown, axis: Axis\): number \| null/, '(v, axis)').trim();
  assert.equal(body('web/staff/coords.js'), body('worker/coords.ts'));
});
