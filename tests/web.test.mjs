// Browser tests: loads the real pages in Chromium with a fake Supabase backend.
// Run: npm test   (needs Playwright's Chromium; CDN libraries are served from node_modules)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { APP, API, TOKEN, newPage, useBrowser, getBrowser } from './browser.mjs';

useBrowser();

// A 1x1 PNG, served for photo links
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const servePng = (_c, r) => { r.fulfill({ contentType: 'image/png', body: PNG, headers: { 'access-control-allow-origin': '*' } }); return 'handled'; };
const navLinks = (page) => page.$$eval('nav.nav a', (els) => els.map((e) => e.textContent));

// Wait until the page has made a matching API call
async function callMade(page, calls, pred) {
  for (let i = 0; i < 100; i++) {
    const c = calls.find(pred);
    if (c) return c;
    await page.waitForTimeout(50);
  }
  throw new Error('expected API call was not made');
}

// A big, real JPEG made by the browser itself
async function bigJpeg() {
  const p = await getBrowser().newPage();
  const b64 = await p.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const g = c.getContext('2d');
    for (let i = 0; i < 4000; i++) { g.fillStyle = `hsl(${i % 360},70%,${30 + (i % 40)}%)`; g.fillRect((i * 37) % 4000, (i * 53) % 3000, 120, 90); }
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  await p.close();
  return Buffer.from(b64, 'base64');
}

const session = () => ({
  event_name: 'SNAFU Test Rally', claims_open: true, max_attempts: 3,
  rider: { number: 42, name: 'Jane Smith' },
  score: { total: 50, base_points: 50, worst_penalty: null, bonuses_counted: 1 },
  bonuses: [
    { code: 'ABCD', name: 'Old mill', points: 100, description: 'Photo of the wheel', is_combo: false, attempts: 0, status: null, counted: false, ref_photo: 'ABCD/ref.jpg' },
    { code: 'WXYZ', name: 'Covered bridge', points: 50, is_combo: false, attempts: 1, status: 'approved', counted: true },
    { code: 'ARSN', name: 'Mill + bridge', points: 25, is_combo: true, attempts: 0, status: null, counted: false },
  ],
});

// One bonus in every state, for the score / grouping / filter test
const busySession = () => ({
  ...session(),
  score: { total: 1234.5, base_points: 1371.67, worst_penalty: -10, bonuses_counted: 2 },
  bonuses: [
    { code: 'ABCD', name: 'Old mill', points: 100, is_combo: false, attempts: 0, status: null, counted: false },
    { code: 'WXYZ', name: 'Covered bridge', points: 50, is_combo: false, attempts: 1, status: 'approved', counted: true },
    { code: 'ARSN', name: 'Mill + bridge', points: 25, is_combo: true, attempts: 0, status: null, counted: true },
    { code: 'PEND', name: 'Waiting one', points: 10, is_combo: false, attempts: 1, status: 'pending', counted: false },
    { code: 'DENY', name: 'Denied once', points: 20, is_combo: false, attempts: 1, status: 'denied', counted: false },
    { code: 'DEAD', name: 'Out of tries', points: 30, is_combo: false, attempts: 3, status: 'denied', counted: false },
  ],
});

test('rider: submit with photo, survives a dropped connection without re-uploading', async () => {
  let submitTries = 0;
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: session() }),
    'POST /storage/v1/object/claims/': () => ({ json: { Key: 'claims/x' } }),
    'POST /rest/v1/rpc/rider_submit': (_c, r) => {
      submitTries++;
      if (submitTries === 1) { r.abort('internetdisconnected'); return 'handled'; }
      return { json: { claim_id: 'c1', status: 'pending', duplicate: false } };
    },
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByText('Rider 42 - Jane Smith').waitFor();
  assert.ok(await page.locator('.badge.approved', { hasText: 'Approved' }).isVisible());

  if (process.env.SHOTS) { await page.setViewportSize({ width: 390, height: 760 }); await page.screenshot({ path: 'tmp/rider-list.png' }); }
  await page.getByRole('button', { name: /ABCD/ }).click();
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText('Add a photo first.').waitFor();

  const jpeg = await bigJpeg();
  await page.setInputFiles('#photo', { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/No signal/).waitFor();

  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/Received: ABCD/).waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: 'tmp/rider-done.png' });

  const uploads = calls.filter((c) => c.key.startsWith('POST /storage/v1/object/claims/'));
  assert.equal(uploads.length, 1, 'photo uploaded exactly once');
  assert.match(uploads[0].key, new RegExp(`/claims/${TOKEN}/[0-9a-f-]{36}\\.jpg$`));
  assert.ok(uploads[0].body.length < jpeg.length / 3, `shrunk ${jpeg.length} -> ${uploads[0].body.length}`);

  const submits = calls.filter((c) => c.key === 'POST /rest/v1/rpc/rider_submit');
  assert.equal(submits.length, 2);
  assert.equal(submits[0].json.p_client_id, submits[1].json.p_client_id, 'retry reuses the same client id');
  assert.equal(submits[1].json.p_bonus_code, 'ABCD');
  assert.ok(submits[1].json.p_photo_path.startsWith(`${TOKEN}/`));
  assert.deepEqual(errors, []);
});

test('rider: combo can be sent without a photo; approved bonus is blocked; bad link explains itself', async () => {
  const { page, calls } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: session() }),
    'POST /rest/v1/rpc/rider_submit': () => ({ json: { claim_id: 'c2', status: 'pending' } }),
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByRole('button', { name: /WXYZ/ }).click();
  await page.getByText('already approved for you').waitFor();
  assert.equal(await page.isVisible('#claim-form'), false);

  await page.getByRole('button', { name: /All bonuses/ }).click();
  await page.getByRole('button', { name: /ARSN/ }).click();
  await page.getByText('not needed for a combo').waitFor();
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/Received: ARSN/).waitFor();
  assert.equal(calls.find((c) => c.key === 'POST /rest/v1/rpc/rider_submit').json.p_photo_path, null);

  const bad = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ status: 400, json: { code: 'P0001', message: 'This rider link is not valid. Ask the rally staff for a new one.' } }),
  });
  await bad.page.goto(`${APP}rider.html?t=${TOKEN}`);
  await bad.page.getByText('This rider link is not valid').waitFor();
});

test('rider: score at the top; claimed bonuses grouped, filtered and remembered', async () => {
  const { page, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: busySession() }),
  });
  const codes = () => page.$$eval('#bonus-list [data-code]', (els) => els.map((e) => e.dataset.code));
  const heads = () => page.$$eval('#bonus-list .group-head', (els) => els.map((e) => e.textContent));

  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByText('Rider 42 - Jane Smith').waitFor();
  assert.equal(await page.textContent('#score-total'), (1234.5).toLocaleString('en-US'));
  assert.equal(await page.textContent('#score-line'),
    '2 bonuses approved - 1 waiting for review - includes a -10% penalty');

  // Default: all, grouped. Denied with tries left is in both tabs, but listed once here (to get).
  assert.deepEqual(await heads(), ['To get (2)', 'Claimed (4)']);
  assert.deepEqual(await codes(), ['ABCD', 'DENY', 'WXYZ', 'ARSN', 'PEND', 'DEAD']);
  assert.equal(await page.textContent('#n-todo'), '2');
  assert.equal(await page.textContent('#n-claimed'), '5');
  assert.ok(await page.getByText('Counted - all parts approved').isVisible());
  assert.ok(await page.getByText('Denied - no attempts left').isVisible());
  if (process.env.SHOTS) { await page.setViewportSize({ width: 390, height: 860 }); await page.screenshot({ path: 'tmp/rider-grouped.png' }); }

  // Ungrouped keeps the event's own order
  await page.getByLabel('Group claimed bonuses together').uncheck();
  assert.deepEqual(await heads(), []);
  assert.deepEqual(await codes(), ['ABCD', 'WXYZ', 'ARSN', 'PEND', 'DENY', 'DEAD']);

  // "To get" skips everything already claimed; search works inside it
  await page.getByRole('tab', { name: /To get/ }).click();
  assert.deepEqual(await codes(), ['ABCD', 'DENY']);
  assert.equal(await page.isVisible('#group-wrap'), false);
  await page.fill('#search', 'mill');
  assert.deepEqual(await codes(), ['ABCD']);
  await page.fill('#search', '');

  await page.getByRole('tab', { name: /Claimed/ }).click();
  assert.deepEqual(await codes(), ['WXYZ', 'ARSN', 'PEND', 'DENY', 'DEAD']);

  // Choice is remembered on the phone
  await page.reload();
  await page.getByText('Rider 42 - Jane Smith').waitFor();
  assert.equal(await page.getAttribute('#filter-tabs [data-filter="claimed"]', 'aria-selected'), 'true');
  assert.deepEqual(await codes(), ['WXYZ', 'ARSN', 'PEND', 'DENY', 'DEAD']);

  // A combo that already counts cannot be sent again
  await page.getByRole('button', { name: /ARSN/ }).click();
  await page.getByText('This combo already counts').waitFor();
  assert.equal(await page.isVisible('#claim-form'), false);
  assert.deepEqual(errors, []);
});

test('rider: sees past submissions with the reason, and their photo on tap', async () => {
  const sess = session();
  sess.bonuses[0] = { ...sess.bonuses[0], attempts: 2, status: 'denied', history: [
    { status: 'denied', submitted_at: new Date().toISOString(), photo_path: `${TOKEN}/b.jpg`, reason: 'flag not visible', by_staff: false },
    { status: 'denied', submitted_at: new Date(Date.now() - 3600e3).toISOString(), photo_path: `${TOKEN}/a.jpg`, reason: 'too dark', by_staff: false },
  ] };
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: sess }),
    // a.jpg was deleted from storage, so only b.jpg comes back
    'POST /functions/v1/rider-photo': () => ({ json: { photos: { [`${TOKEN}/b.jpg`]: `/storage/v1/object/sign/claims/${TOKEN}/b.jpg?token=x` } } }),
    'GET /storage/v1/object/sign/claims/': (_c, r) => { r.fulfill({ contentType: 'image/png', body: PNG }); return 'handled'; },
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByRole('button', { name: /ABCD/ }).click();
  await page.getByText('Your submissions').waitFor();
  assert.ok(await page.getByText('Reason: flag not visible').isVisible());
  assert.ok(await page.getByText('Reason: too dark').isVisible());
  assert.equal(await page.locator('[data-photo]').count(), 2);
  assert.equal(calls.filter((c) => c.key.includes('rider-photo')).length, 0, 'no photo traffic until asked');

  await page.locator('[data-photo]').first().click();
  await page.locator('img[data-path]').waitFor();
  const fn = calls.filter((c) => c.key === 'POST /functions/v1/rider-photo');
  assert.equal(fn.length, 1, 'one call fetches every photo for the bonus');
  assert.deepEqual(fn[0].json, { token: TOKEN, paths: [`${TOKEN}/b.jpg`, `${TOKEN}/a.jpg`] });
  assert.equal(await page.getAttribute('img[data-path]', 'src'), `${API}/storage/v1/object/sign/claims/${TOKEN}/b.jpg?token=x`);
  assert.ok(await page.getByText('Photo not found.').isVisible());
  assert.ok(await page.locator('#claim-form').isVisible(), 'can still try again (2 of 3 attempts)');
  if (process.env.SHOTS) { await page.setViewportSize({ width: 390, height: 900 }); await page.screenshot({ path: 'tmp/rider-history.png', fullPage: true }); }

  // A bonus with no submissions shows no history section
  await page.getByRole('button', { name: /All bonuses/ }).click();
  await page.getByRole('button', { name: /ARSN/ }).click();
  assert.equal(await page.isVisible('#c-history'), false);
  assert.deepEqual(errors, []);
});

test('rider: photo viewer explains a failure and lets the rider retry', async () => {
  const sess = session();
  sess.bonuses[1] = { ...sess.bonuses[1], history: [
    { status: 'approved', submitted_at: new Date().toISOString(), photo_path: `${TOKEN}/w.jpg`, reason: null, by_staff: false }] };
  const { page, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: sess }),
    'POST /functions/v1/rider-photo': () => ({ status: 400, json: { message: 'This rider link is not valid. Ask the rally staff for a new one.' } }),
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByRole('button', { name: /WXYZ/ }).click();
  await page.getByRole('button', { name: 'Show photo' }).click();
  await page.locator('#c-history-msg', { hasText: 'rider link is not valid' }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Show photo' }).isEnabled(), 'button is back for a retry');
  assert.deepEqual(errors, []);
});

test('scorer: sees pending claim with photo, deny needs a reason, approve calls the API', async () => {
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }),
    'GET /rest/v1/bonuses': () => ({ json: [{ code: 'ABCD', name: 'Old mill', points: 100 }] }),
    'HEAD /rest/v1/claims': () => ({ headers: { 'content-range': '0-0/1' } }),
    'GET /rest/v1/claims_detail': () => ({ json: [{
      id: 'c1', status: 'pending', bonus_code: 'ABCD', bonus_name: 'Old mill', points: 100, bonus_is_combo: false,
      rider_number: 42, rider_name: 'Jane Smith', submitted_at: new Date().toISOString(), submitted_by: 'rider 42',
      photo_path: `${TOKEN}/p.jpg`, note: 'sign was behind a tree' }] }),
    'POST /storage/v1/object/sign/claims': (c) => ({ json: c.json.paths.map((p) => ({ path: p, signedURL: `/object/sign/claims/${p}?token=t`, error: null })) }),
    'POST /rest/v1/rpc/scorer_decide': () => ({ json: { id: 'c1', status: 'approved' } }),
  }, { session: true });
  await page.goto(`${APP}scorer.html`);
  await page.locator('.claim').getByText('Rider 42 - Jane Smith').waitFor();
  assert.ok(await page.getByText('Pending (1)').isVisible());
  assert.deepEqual(await navLinks(page), ['Review', 'Activity', 'Leader board'], 'no Admin link for a scorer');
  assert.ok(await page.getByText('sign was behind a tree').isVisible());
  assert.match(await page.getAttribute('.claim img', 'src'), /object\/sign\/claims\/.*p\.jpg/);

  if (process.env.SHOTS) { await page.setViewportSize({ width: 900, height: 700 }); await page.screenshot({ path: 'tmp/scorer.png' }); }
  await page.getByRole('button', { name: 'Deny' }).click();
  await page.getByText('Enter a reason to deny.').waitFor();
  assert.equal(calls.filter((c) => c.key.includes('scorer_decide')).length, 0);

  await page.getByRole('button', { name: 'Approve' }).click();
  await page.waitForResponse((r) => r.url().includes('scorer_decide'));
  const d = calls.find((c) => c.key.includes('scorer_decide')).json;
  assert.deepEqual(d, { p_claim_id: 'c1', p_status: 'approved', p_reason: null });
  assert.deepEqual(errors, []);
});

test('scorer: table view is sortable, decides from the row, and is remembered', async () => {
  const now = Date.now();
  const claim = (id, rider, code, points, minsAgo, extra = {}) => ({
    id, status: 'pending', bonus_code: code, bonus_name: `Bonus ${code}`, points, bonus_is_combo: false,
    rider_number: rider, rider_name: `Rider ${rider}`, submitted_at: new Date(now - minsAgo * 60000).toISOString(),
    submitted_by: `rider ${rider}`, photo_path: `${TOKEN}/${id}.jpg`, ...extra });
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }),
    'GET /rest/v1/bonuses': () => ({ json: [] }),
    'HEAD /rest/v1/claims': () => ({ headers: { 'content-range': '0-2/3' } }),
    'GET /rest/v1/claims_detail': () => ({ json: [
      claim('c1', 42, 'ABCD', 100, 30), claim('c2', 7, 'WXYZ', 50, 10), claim('c3', 15, 'ABC1', 10, 20, { note: 'blurry sign' }),
    ] }),
    'POST /storage/v1/object/sign/claims': (c) => ({ json: c.json.paths.map((p) => ({ path: p, signedURL: `/object/sign/claims/${p}?token=t`, error: null })) }),
    'POST /rest/v1/rpc/scorer_decide': () => ({ json: { id: 'c2', status: 'denied' } }),
  }, { session: true });
  const ids = () => page.$$eval('#table-pending tbody [data-act="approved"]', (els) => els.map((e) => e.dataset.id));

  await page.goto(`${APP}scorer.html`);
  await page.locator('.claim').first().waitFor();
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await page.locator('#table-pending [data-act="approved"]').first().waitFor();
  assert.equal(await page.locator('.claim').count(), 0, 'cards are gone in table view');
  assert.deepEqual(await ids(), ['c1', 'c3', 'c2'], 'oldest first by default');
  assert.equal(await page.locator('#table-pending img.thumb').count(), 3);
  assert.ok(await page.getByRole('cell', { name: 'blurry sign' }).isVisible());

  await page.getByRole('button', { name: 'Points' }).click();     // first click: highest first
  assert.deepEqual(await ids(), ['c1', 'c2', 'c3']);
  assert.equal(await page.getAttribute('th:has(button[data-sort="points"])', 'aria-sort'), 'descending');
  await page.getByRole('button', { name: 'Rider', exact: true }).click();
  assert.deepEqual(await ids(), ['c2', 'c3', 'c1']);              // 7, 15, 42
  if (process.env.SHOTS) { await page.setViewportSize({ width: 1200, height: 520 }); await page.screenshot({ path: 'tmp/scorer-table.png' }); }

  // Deny from the row needs that row's reason
  const row = page.locator('#table-pending tr', { has: page.locator('[data-id="c2"]') });
  await row.getByRole('button', { name: 'Deny' }).click();
  await page.getByText('Enter a reason to deny.').waitFor();
  await row.getByRole('textbox').fill('wrong bridge');
  await row.getByRole('button', { name: 'Deny' }).click();
  await page.waitForResponse((r) => r.url().includes('scorer_decide'));
  assert.deepEqual(calls.find((c) => c.key.includes('scorer_decide')).json,
    { p_claim_id: 'c2', p_status: 'denied', p_reason: 'wrong bridge' });

  // View and sort are remembered
  await page.reload();
  await page.locator('#table-pending [data-act="approved"]').first().waitFor();
  assert.deepEqual(await ids(), ['c2', 'c3', 'c1']);
  assert.deepEqual(errors, []);
});

test('activity: tiles, claim feed, riders never seen, scorer sign-ins', async () => {
  const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
  const { page, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'admin' }),
    'GET /rest/v1/claim_activity': () => ({ json: [
      { id: 3, at: ago(2), action: 'approved', actor: 'scorer@example.com', rider_number: 42, rider_name: 'Jane Smith', bonus_code: 'ABCD', bonus_name: 'Old mill', points: 100 },
      { id: 2, at: ago(5), action: 'denied', actor: 'scorer@example.com', rider_number: 7, rider_name: 'Bob Jones', bonus_code: 'WXYZ', bonus_name: 'Covered bridge', points: 50, reason: 'wrong bridge' },
      { id: 1, at: ago(9), action: 'submitted', actor: 'rider 42', rider_number: 42, rider_name: 'Jane Smith', bonus_code: 'ABCD', bonus_name: 'Old mill', points: 100 },
    ] }),
    'GET /rest/v1/rider_activity': () => ({ json: [
      { rider_number: 42, name: 'Jane Smith', last_seen_at: ago(3), claims: 2, pending: 1, approved: 1, denied: 0, last_claim_at: ago(9), score: 100 },
      { rider_number: 7, name: 'Bob Jones', last_seen_at: ago(30), claims: 1, pending: 0, approved: 0, denied: 1, last_claim_at: ago(40), score: 0 },
      { rider_number: 15, name: 'Ana Diaz', last_seen_at: null, claims: 0, pending: 0, approved: 0, denied: 0, last_claim_at: null, score: 0 },
    ] }),
    'POST /rest/v1/rpc/scorer_list': () => ({ json: [{ email: 'scorer@example.com', last_sign_in_at: ago(60 * 24) }] }),
  }, { session: true });

  await page.goto(`${APP}activity.html`);
  await page.locator('#feed table.data').waitFor();
  assert.equal(await page.textContent('#t-seen'), '2 / 3');
  assert.equal(await page.textContent('#t-claimed'), '2 / 3');
  assert.equal(await page.textContent('#t-pending'), '1');
  assert.equal(await page.textContent('#t-last'), '9 min ago');
  assert.equal(await page.locator('#feed tbody tr').count(), 3);
  assert.ok(await page.getByRole('cell', { name: 'Rider 42' }).isVisible());
  assert.ok(await page.getByRole('cell', { name: 'wrong bridge' }).isVisible());
  await page.fill('#feed-filter', '7');
  assert.equal(await page.locator('#feed tbody tr').count(), 1);
  if (process.env.SHOTS) { await page.setViewportSize({ width: 1200, height: 700 }); await page.fill('#feed-filter', ''); await page.screenshot({ path: 'tmp/activity-feed.png' }); }

  await page.getByRole('button', { name: 'Riders', exact: true }).click();
  const nums = () => page.$$eval('#riders tbody tr td:first-child', (els) => els.map((e) => e.textContent));
  assert.deepEqual(await nums(), ['7', '15', '42']);
  assert.equal(await page.locator('#riders tr.attention').count(), 1, 'never-seen rider highlighted');
  await page.getByRole('button', { name: 'Last seen' }).click();   // newest first
  await page.getByRole('button', { name: 'Last seen' }).click();   // oldest first: never seen on top
  assert.deepEqual(await nums(), ['15', '7', '42']);
  if (process.env.SHOTS) await page.screenshot({ path: 'tmp/activity-riders.png' });

  await page.getByRole('button', { name: 'Scorers', exact: true }).click();
  assert.ok(await page.getByRole('cell', { name: 'scorer@example.com' }).isVisible());
  assert.deepEqual(errors, []);
});

test('scorer: signed-out user gets the email login; non-scorer is told so', async () => {
  const { page } = await newPage({});
  await page.goto(`${APP}scorer.html`);
  await page.getByText('Scorer sign in').waitFor();

  const other = await newPage({ 'POST /rest/v1/rpc/staff_role': () => ({ json: null }) }, { session: true });
  await other.page.goto(`${APP}scorer.html`);
  await other.page.getByText('is not on the scorer list').waitFor();
});

// Fake backend for bonuses.html: three bonuses (ARSN a combo), two scouter photos waiting for ABCD
const BONUS_PAGE = (extra = {}) => ({
  'POST /rest/v1/rpc/staff_role': () => ({ json: 'admin' }),
  'GET /rest/v1/bonuses': () => ({ json: [
    { code: 'ABCD', name: 'Old mill', points: 100, sort_order: 1, description: 'The wheel', ref_photo_path: null },
    { code: 'WXYZ', name: 'Covered bridge', points: 50, sort_order: 2, description: null, ref_photo_path: 'WXYZ/old.jpg' },
    { code: 'ARSN', name: 'Mill + bridge', points: 25, sort_order: 3, description: null, ref_photo_path: null },
    { code: 'LAT1', name: 'Late', points: -25, sort_order: 4, description: null, ref_photo_path: null }] }),
  'GET /rest/v1/combo_members': () => ({ json: [{ combo_code: 'ARSN', member_code: 'ABCD' }, { combo_code: 'ARSN', member_code: 'WXYZ' }] }),
  'GET /rest/v1/ref_candidates': (c) => ({ json: c.url.searchParams.get('status') === 'eq.pending' ? [
    { id: 'k1', bonus_code: 'ABCD', photo_path: 'ABCD/a.jpg', submitted_by: 'scout@example.com', submitted_at: new Date().toISOString(),
      taken_at: null, note: 'From the bridge', status: 'pending' },
    { id: 'k2', bonus_code: 'WXYZ', photo_path: 'WXYZ/b.jpg', submitted_by: 'other@example.com', submitted_at: new Date().toISOString(),
      taken_at: null, note: null, status: 'pending' }] : [
    { id: 'k0', bonus_code: 'ABCD', photo_path: 'ABCD/z.jpg', submitted_by: 'scout@example.com', status: 'rejected',
      decided_by: 'admin@example.com', decided_at: new Date().toISOString(), reason: 'Too dark' }] }),
  'GET /rest/v1/scouters': () => ({ json: [{ email: 'scout@example.com', name: 'Sam Scout' }] }),
  'POST /storage/v1/object/sign/scout-photos': (c) => ({ json: c.json.paths.map((p) => ({ path: p, signedURL: `/object/sign/scout-photos/${p}?token=t`, error: null })) }),
  'GET /storage/v1/object/sign/scout-photos/': servePng,
  'GET /storage/v1/object/public/bonus-photos/': servePng,
  'POST /rest/v1/bonuses': () => ({ status: 201, json: [] }),
  ...extra,
});

test('admin: CSV import validates, then upserts riders with the sheet column names', async () => {
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'admin' }),
    'GET /rest/v1/settings': () => ({ json: { id: 1, event_name: 'SNAFU Test Rally', max_attempts: 3, claims_open: true } }),
    'GET /rest/v1/riders': () => ({ json: [{ rider_number: 42, name: 'Jane Smith', email: 'jane@example.com', token: TOKEN }] }),
    'POST /rest/v1/riders': () => ({ status: 201, json: [] }),
    'POST /rest/v1/bonuses': () => ({ status: 201, json: [] }),
  }, { session: true });
  await page.goto(`${APP}admin.html`);
  await page.locator('#riders tbody a').waitFor();
  assert.equal(await page.inputValue('#s-name'), 'SNAFU Test Rally');
  assert.match(await page.getAttribute('#riders tbody a', 'href'), new RegExp(`rider\\.html\\?t=${TOKEN}$`));
  assert.deepEqual(await navLinks(page), ['Review', 'Activity', 'Admin', 'Bonuses', 'Leader board']);
  assert.equal(await page.locator('[data-kind="bonuses"]').count(), 0, 'bonus import moved to the Bonuses page');

  const csv = 'Rider Number,Name,Email\n42,Jane Smith,JANE@example.com\n7,Bob Jones,\n\n';
  await page.setInputFiles('[data-kind="riders"]', { name: 'riders.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByText('2 rows look good').waitFor();
  await page.click('[data-import="riders"]');
  await page.getByText('Imported 2 riders.').waitFor();
  const up = calls.find((c) => c.key === 'POST /rest/v1/riders');
  assert.equal(up.url.searchParams.get('on_conflict'), 'rider_number');
  assert.deepEqual(up.json, [
    { rider_number: 42, name: 'Jane Smith', email: 'jane@example.com' },
    { rider_number: 7, name: 'Bob Jones', email: null },
  ]);

  assert.deepEqual(errors, []);

  // Bonus and combo import live on the Bonuses page
  const b = await newPage({ ...BONUS_PAGE() }, { session: true });
  await b.page.goto(`${APP}bonuses.html`);
  await b.page.getByRole('tab', { name: 'Import', exact: true }).click();
  const bad = 'Bonus ID,POINTS\nABCD,100\nAB12,50\nWXYZ,lots\n';
  await b.page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await b.page.getByText(/"AB12" is not 4 letters/).waitFor();
  assert.ok(await b.page.getByText(/points "lots"/).isVisible());
  assert.equal(await b.page.isDisabled('[data-import="bonuses"]'), true);
  const good = 'Bonus ID,POINTS,Name\nABCD,100,Old mill\n';
  await b.page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(good) });
  await b.page.getByText('1 rows look good').waitFor();
  await b.page.click('[data-import="bonuses"]');
  await b.page.getByText('Imported 1 bonuses.').waitFor();
  assert.equal(b.calls.find((c) => c.key === 'POST /rest/v1/bonuses').url.searchParams.get('on_conflict'), 'code');
  assert.deepEqual(b.errors, []);
});

test('leader board renders scores', async () => {
  const { page, errors } = await newPage({
    'POST /rest/v1/rpc/leaderboard': () => ({ json: [
      { finish: 1, rider_number: 42, name: 'Jane Smith', score: 131.25, bonuses_counted: 3 },
      { finish: 2, rider_number: 7, name: 'Bob Jones', score: 0, bonuses_counted: 0 }] }),
  });
  await page.goto(`${APP}leaderboard.html`);
  await page.getByText('131.25').waitFor();
  assert.ok(await page.getByText('Bob Jones').isVisible());
  assert.deepEqual(await navLinks(page), [], 'the public sees no staff links');
  assert.deepEqual(errors, []);

  // A signed-in scorer gets links back to their pages
  const signedIn = await newPage({
    'POST /rest/v1/rpc/leaderboard': () => ({ json: [] }),
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }),
  }, { session: true });
  await signedIn.page.goto(`${APP}leaderboard.html`);
  await signedIn.page.locator('nav.nav').waitFor();
  assert.deepEqual(await navLinks(signedIn.page), ['Review', 'Activity', 'Leader board']);

  // Scores hidden by the admin: the public gets a plain message, no empty table
  const hidden = await newPage({
    'POST /rest/v1/rpc/leaderboard': () => ({ status: 400,
      json: { code: 'P0001', message: 'The leader board is hidden until the results are announced.' } }),
  });
  await hidden.page.goto(`${APP}leaderboard.html`);
  await hidden.page.getByText('hidden until the results are announced').waitFor();
  assert.equal(await hidden.page.isVisible('#board'), false);
  assert.equal(await hidden.page.getAttribute('#msg', 'class'), 'msg info');
});

test('rider: reference photo shows on tap', async () => {
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: session() }),
    'GET /storage/v1/object/public/bonus-photos/': servePng,
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.getByRole('button', { name: /WXYZ/ }).click();
  assert.equal(await page.isVisible('#c-ref'), false, 'no button when the bonus has no reference photo');
  await page.getByRole('button', { name: /All bonuses/ }).click();
  await page.getByRole('button', { name: /ABCD/ }).click();
  assert.equal(calls.filter((c) => c.key.includes('bonus-photos')).length, 0, 'nothing downloaded before the tap');
  await page.getByRole('button', { name: 'Show reference photo' }).click();
  await page.waitForFunction(() => document.querySelector('#c-ref-img').naturalWidth > 0);
  assert.equal(await page.getAttribute('#c-ref-img', 'src'), `${API}/storage/v1/object/public/bonus-photos/ABCD/ref.jpg`);
  await page.getByRole('button', { name: 'Hide reference photo' }).click();
  assert.equal(await page.isVisible('#c-ref-img'), false);
  assert.deepEqual(errors, []);
});

test('scorer: claim dialog shows the submitted and reference photos and decides from there', async () => {
  const claim = (id, code, ref) => ({
    id, status: 'pending', bonus_code: code, bonus_name: `Bonus ${code}`, points: 10, bonus_is_combo: false,
    rider_number: 42, rider_name: 'Jane Smith', submitted_at: new Date().toISOString(), submitted_by: 'rider 42',
    photo_path: `${TOKEN}/${id}.jpg`, bonus_ref_photo: ref });
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }),
    'GET /rest/v1/bonuses': () => ({ json: [] }),
    'HEAD /rest/v1/claims': () => ({ headers: { 'content-range': '0-1/2' } }),
    'GET /rest/v1/claims_detail': () => ({ json: [claim('c1', 'ABCD', 'ABCD/ref.jpg'), claim('c2', 'WXYZ', null)] }),
    'POST /storage/v1/object/sign/claims': (c) => ({ json: c.json.paths.map((p) => ({ path: p, signedURL: `/object/sign/claims/${p}?token=t`, error: null })) }),
    'GET /storage/v1/object/': servePng,
    'POST /rest/v1/rpc/scorer_decide': () => ({ json: { id: 'c1', status: 'denied' } }),
  }, { session: true });
  await page.goto(`${APP}scorer.html`);
  await page.locator('.claim').first().waitFor();

  await page.locator('.claim', { hasText: 'WXYZ' }).locator('img').click();
  const dlg = page.locator('#claim-dlg');
  await dlg.waitFor();
  assert.ok(await dlg.getByText('No reference photo for this bonus').isVisible());
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'hidden' });

  await page.locator('.claim', { hasText: 'ABCD' }).getByRole('button', { name: /ABCD/ }).click();
  assert.match(await dlg.getByRole('img', { name: 'Submitted photo for ABCD' }).getAttribute('src'), /object\/sign\/claims\/.*c1\.jpg/);
  assert.equal(await dlg.getByRole('img', { name: 'Reference photo for ABCD' }).getAttribute('src'),
    `${API}/storage/v1/object/public/bonus-photos/ABCD/ref.jpg`);
  if (process.env.SHOTS) { await page.setViewportSize({ width: 1100, height: 760 }); await page.screenshot({ path: 'tmp/scorer-dialog.png' }); }

  await dlg.getByRole('button', { name: 'Deny' }).click();
  await dlg.getByText('Enter a reason to deny.').waitFor();
  await dlg.getByRole('textbox').fill('not the mill');
  await dlg.getByRole('button', { name: 'Deny' }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.find((c) => c.key.includes('scorer_decide')).json,
    { p_claim_id: 'c1', p_status: 'denied', p_reason: 'not the mill' });
  assert.deepEqual(errors, []);
});

test('admin page is for admins only', async () => {
  const { page } = await newPage({ 'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }) }, { session: true });
  await page.goto(`${APP}admin.html`);
  await page.getByText('for rally admins only').waitFor();
  assert.deepEqual(await navLinks(page), ['Review', 'Activity', 'Leader board']);
  assert.equal(await page.locator('#settings').count(), 0);
});

test('admin: edit riders and scouters; delete all', async () => {
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'admin' }),
    'GET /rest/v1/settings': () => ({ json: { id: 1, event_name: 'SNAFU Test Rally', max_attempts: 3, claims_open: true } }),
    'GET /rest/v1/riders': () => ({ json: [{ id: 1, rider_number: 42, name: 'Jane Smith', email: 'jane@example.com', token: TOKEN }] }),
    'POST /rest/v1/rpc/admin_scouter_list': () => ({ json: [
      { email: 'scout@example.com', name: 'Sam Scout', last_sign_in_at: null, sent: 3, approved: 1 }] }),
    'POST /rest/v1/scouters': () => ({ status: 409, json: { code: '23505', message: 'duplicate key value violates unique constraint' } }),
    'DELETE /rest/v1/scouters': () => ({ status: 204 }),
    'PATCH /rest/v1/riders': () => ({ status: 204 }),
    'POST /rest/v1/rpc/admin_delete_all': () => ({ json: 1 }),
  }, { session: true });
  page.on('dialog', (d) => d.accept());   // "Are you sure?" prompts
  await page.goto(`${APP}admin.html`);
  await page.locator('#scouters tbody', { hasText: 'Sam Scout' }).waitFor();
  assert.equal(await page.locator('#bonuses, #combos').count(), 0, 'bonuses and combos moved to the Bonuses page');
  const edit = page.locator('#edit');

  // Rider: edit the name
  await page.click('[data-edit-rider="1"]');
  await edit.locator('#f-name').fill('Jane Q Smith');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  const pr = calls.find((c) => c.key === 'PATCH /rest/v1/riders');
  assert.equal(pr.url.searchParams.get('id'), 'eq.1');
  assert.deepEqual(pr.json, { rider_number: 42, name: 'Jane Q Smith', email: 'jane@example.com' });

  // Scouters: list shows counts and "never"; add (lower-cased email); duplicate explained; remove
  const row = await page.locator('#scouters tbody tr').first().textContent();
  assert.match(row, /scout@example\.com/);
  assert.match(row, /never/);
  await page.click('[data-add="scouter"]');
  await edit.locator('#f-email').fill('Scout@Example.com');
  await edit.locator('#f-name').fill('Sam Again');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('scout@example.com is already used.').waitFor();
  assert.deepEqual(calls.find((c) => c.key === 'POST /rest/v1/scouters').json, { email: 'scout@example.com', name: 'Sam Again' });
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await page.click('[data-del-scouter="scout@example.com"]');
  await page.getByText('Removed scouter scout@example.com.').waitFor();
  assert.equal(calls.find((c) => c.key === 'DELETE /rest/v1/scouters').url.searchParams.get('email'), 'eq.scout@example.com');

  // Delete all riders
  await page.selectOption('#del-what', 'riders');
  assert.equal(await page.getAttribute('#del-confirm', 'placeholder'), 'Type DELETE ALL RIDERS');
  await page.fill('#del-confirm', 'DELETE ALL RIDERS');
  await page.getByRole('button', { name: 'Delete all riders' }).click();
  await page.getByText('Deleted 1 rider.').waitFor();
  assert.deepEqual(calls.find((c) => c.key === 'POST /rest/v1/rpc/admin_delete_all').json,
    { p_what: 'riders', p_confirm: 'DELETE ALL RIDERS' });
  assert.deepEqual(errors, []);
});

test('bonuses page: edit bonuses with a reference photo, combos; photo status column', async () => {
  const { page, calls, errors } = await newPage({
    ...BONUS_PAGE(),
    'GET /rest/v1/bonuses': () => ({ json: [
      { code: 'ABCD', name: 'Old mill', points: 100, sort_order: 1, description: null, ref_photo_path: null },
      { code: 'WXYZ', name: 'Covered bridge', points: 50, sort_order: 2, description: null, ref_photo_path: 'WXYZ/old.jpg' },
      { code: 'ARSN', name: 'Mill + bridge', points: 25, sort_order: 3, description: null, ref_photo_path: null }] }),
    'GET /rest/v1/combo_members': () => ({ json: [{ combo_code: 'ARSN', member_code: 'ABCD' }, { combo_code: 'ARSN', member_code: 'WXYZ' }] }),
    'GET /storage/v1/object/public/bonus-photos/': servePng,
    'PATCH /rest/v1/riders': () => ({ status: 204 }),
    'PATCH /rest/v1/bonuses': () => ({ status: 204 }),
    'POST /rest/v1/bonuses': () => ({ status: 201 }),
    'DELETE /rest/v1/bonuses': () => ({ status: 409, json: { code: '23503', message: 'update or delete on table "bonuses" violates foreign key constraint' } }),
    'POST /storage/v1/object/bonus-photos/': () => ({ json: { Key: 'bonus-photos/x' } }),
    'DELETE /storage/v1/object/bonus-photos': () => ({ json: [] }),
    'POST /rest/v1/rpc/admin_set_combo': () => ({ json: 3 }),
  }, { session: true });
  page.on('dialog', (d) => d.accept());   // "Are you sure?" prompts
  await page.goto(`${APP}bonuses.html`);
  await page.getByRole('tab', { name: 'Combos', exact: true }).click();
  await page.locator('#combos tbody', { hasText: 'ABCD, WXYZ' }).waitFor();
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  const edit = page.locator('#edit');

  // Photo status: needed / waiting / approved / not needed for combos and penalties
  const status = async (code) => page.locator('#bonuses tbody tr', { hasText: code }).locator('td').first().textContent();
  assert.match(await status('ABCD'), /1 waiting/);
  assert.match(await status('WXYZ'), /Approved/);
  assert.match(await status('ARSN'), /not needed/);
  assert.equal(await page.textContent('#progress'), '1 of 2 bonuses have a reference photo.');
  await page.check('#needs-only');
  assert.equal(await page.locator('#bonuses tbody tr').count(), 1);
  await page.uncheck('#needs-only');

  // Bonus: replace the reference photo (shrunk, uploaded, old file removed)
  await page.click('[data-edit-bonus="WXYZ"]');
  assert.equal(await edit.locator('#f-code').getAttribute('readonly'), '');
  await edit.locator('#f-photo').setInputFiles({ name: 'ref.png', mimeType: 'image/png', buffer: PNG });
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  const up = calls.find((c) => c.key.startsWith('POST /storage/v1/object/bonus-photos/'));
  assert.match(up.key, /bonus-photos\/WXYZ\/[0-9a-f-]{36}\.jpg$/);
  const pb = calls.find((c) => c.key === 'PATCH /rest/v1/bonuses');
  assert.equal(pb.url.searchParams.get('code'), 'eq.WXYZ');
  assert.equal(pb.json.ref_photo_path, up.key.replace('POST /storage/v1/object/bonus-photos/', ''));
  assert.deepEqual((await callMade(page, calls, (c) => c.key === 'DELETE /storage/v1/object/bonus-photos')).json, { prefixes: ['WXYZ/old.jpg'] });

  // Bonus: add one; the code is checked first
  await page.click('[data-add="bonus"]');
  await edit.locator('#f-code').fill('ab12');
  await edit.locator('#f-points').fill('5');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('"AB12" is not 4 letters').waitFor();
  await edit.locator('#f-code').fill('new1');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.find((c) => c.key === 'POST /rest/v1/bonuses').json,
    { code: 'NEW1', name: null, points: 5, description: null, sort_order: null });

  // Bonus with claims cannot be deleted; the message says why
  await page.click('[data-del-bonus="ABCD"]');
  await page.locator('#bonuses-msg', { hasText: 'Bonus ABCD has claims' }).waitFor();

  // Combo: members typed in any case, commas or spaces
  await page.getByRole('tab', { name: 'Combos', exact: true }).click();
  await page.click('[data-edit-combo="ARSN"]');
  await edit.locator('#f-members').fill('abcd wxyz, abc1');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(calls.find((c) => c.key === 'POST /rest/v1/rpc/admin_set_combo').json,
    { p_combo: 'ARSN', p_members: ['ABCD', 'WXYZ', 'ABC1'] });
  if (process.env.SHOTS) { await page.setViewportSize({ width: 1200, height: 900 }); await page.screenshot({ path: 'tmp/bonuses.png', fullPage: true }); }
  assert.deepEqual(errors, []);
});

test('bonuses page: review scouter photos; reject needs a reason; approve copies the photo, then deletes the replaced one', async () => {
  const { page, calls, errors } = await newPage(BONUS_PAGE({
    'GET /storage/v1/object/scout-photos/': servePng,                      // download of the private photo
    'POST /storage/v1/object/bonus-photos/': () => ({ json: { Key: 'bonus-photos/x' } }),
    'DELETE /storage/v1/object/bonus-photos': () => ({ json: [] }),
    'POST /rest/v1/rpc/admin_decide_ref': (c) => ({ json: c.json.p_approve ? { status: 'approved', old_path: 'WXYZ/old.jpg' } : { status: 'rejected', old_path: null } }),
  }), { session: true });
  const confirms = [];
  page.on('dialog', (d) => { confirms.push(d.message()); d.accept(); });
  await page.goto(`${APP}bonuses.html`);
  await page.locator('[data-candidate="k1"]').waitFor();
  assert.match(await page.textContent('#tabs'), /Photos to review \(2\)/);
  const k1 = page.locator('[data-candidate="k1"]');
  assert.match(await k1.textContent(), /Sam Scout \(scout@example\.com\)/);
  assert.match(await k1.textContent(), /Note: From the bridge/);
  assert.equal(await k1.locator('img[alt^="Scouter photo"]').count(), 1);
  assert.match(await k1.textContent(), /None yet/);
  const k2 = page.locator('[data-candidate="k2"]');
  assert.equal(await k2.locator('img[alt^="Current reference photo"]').count(), 1);
  // Decided list
  await page.check('#show-decided');
  assert.match(await page.textContent('#decided'), /Too dark/);

  // Reject without a reason: warned, nothing sent
  await k1.getByRole('button', { name: 'Reject' }).click();
  await k1.getByText('Enter a reason to reject.').waitFor();
  assert.equal(calls.filter((c) => c.key === 'POST /rest/v1/rpc/admin_decide_ref').length, 0);
  await k1.locator('[data-reason]').fill('Wrong building');
  await k1.getByRole('button', { name: 'Reject' }).click();
  await page.getByText('Rejected a photo for ABCD.').waitFor();
  assert.deepEqual(calls.find((c) => c.key === 'POST /rest/v1/rpc/admin_decide_ref').json,
    { p_candidate_id: 'k1', p_approve: false, p_reason: 'Wrong building' });

  // Approve over an existing photo: confirm, copy into bonus-photos, decide with that path, delete the old file
  await page.locator('[data-candidate="k2"]').getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved the photo for WXYZ.').waitFor();
  assert.match(confirms.join('\n'), /Replace the current reference photo for WXYZ\?/);
  assert.ok(calls.some((c) => c.key === 'GET /storage/v1/object/scout-photos/WXYZ/b.jpg'), 'downloads the private photo');
  const up = calls.find((c) => c.key.startsWith('POST /storage/v1/object/bonus-photos/'));
  assert.match(up.key, /bonus-photos\/WXYZ\/[0-9a-f-]{36}\.jpg$/);
  const dec = calls.filter((c) => c.key === 'POST /rest/v1/rpc/admin_decide_ref').at(-1).json;
  assert.deepEqual(dec, { p_candidate_id: 'k2', p_approve: true, p_reason: null, p_ref_path: up.key.replace('POST /storage/v1/object/bonus-photos/', '') });
  assert.deepEqual((await callMade(page, calls, (c) => c.key === 'DELETE /storage/v1/object/bonus-photos')).json, { prefixes: ['WXYZ/old.jpg'] });
  assert.deepEqual(errors, []);
});

test('bonuses page: a failed approval removes the copy again', async () => {
  const { page, calls, errors } = await newPage(BONUS_PAGE({
    'GET /storage/v1/object/scout-photos/': servePng,
    'POST /storage/v1/object/bonus-photos/': () => ({ json: { Key: 'bonus-photos/x' } }),
    'DELETE /storage/v1/object/bonus-photos': () => ({ json: [] }),
    'POST /rest/v1/rpc/admin_decide_ref': () => ({ status: 400, json: { code: 'P0001', message: 'This photo was already decided.' } }),
  }), { session: true });
  await page.goto(`${APP}bonuses.html`);
  const k1 = page.locator('[data-candidate="k1"]');
  await k1.getByRole('button', { name: 'Approve' }).click();
  await k1.getByText('This photo was already decided.').waitFor();
  const up = calls.find((c) => c.key.startsWith('POST /storage/v1/object/bonus-photos/'));
  const del = await callMade(page, calls, (c) => c.key === 'DELETE /storage/v1/object/bonus-photos');
  assert.deepEqual(del.json, { prefixes: [up.key.replace('POST /storage/v1/object/bonus-photos/', '')] });
  assert.equal(await k1.getByRole('button', { name: 'Approve' }).isDisabled(), false);
  assert.deepEqual(errors, []);
});

// Read a stored (uncompressed) zip: [{ name, data, crcOk }] from its central directory
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'zip has an end record');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString();
    assert.equal(buf.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    out.push({ name, data, crcOk: crc32(data) === crc });
    p += 46 + nlen;
  }
  return out;
}

test('bonuses page: reference photo file names are the bonus code in lower case', async () => {
  const { page, errors } = await newPage(BONUS_PAGE(), { session: true });
  await page.goto(`${APP}bonuses.html`);
  await page.locator('[data-candidate="k1"]').waitFor();
  const r = await page.evaluate(async () => {
    const { bonusFileName, photoExt } = await import('./setup.js');
    return { names: ['ABCD', 'ABC1'].map(bonusFileName), ext: [photoExt('A/x.JPG'), photoExt('A/x'), photoExt('A/x.webp')] };
  });
  assert.deepEqual(r.names, ['abcd', 'abc1']);
  assert.deepEqual(r.ext, ['jpg', 'jpg', 'webp']);
  assert.deepEqual(errors, []);
});

test('bonuses page: download all reference photos as a zip, or one at a time, named by bonus code', async () => {
  const photo = (p) => Buffer.from(`photo bytes for ${p}`);
  const { page, calls, errors } = await newPage(BONUS_PAGE({
    'GET /rest/v1/bonuses': () => ({ json: [
      { code: 'ABCD', name: 'Old Mill', points: 100, sort_order: 1, ref_photo_path: 'ABCD/a.jpg' },
      { code: 'WXYZ', name: 'Covered bridge', points: 50, sort_order: 2, ref_photo_path: 'WXYZ/b.png' },
      { code: 'ABC1', name: 'Old mill', points: 10, sort_order: 3, ref_photo_path: 'ABC1/c.jpg' },
      { code: 'ABC2', name: 'Gas stop', points: 10, sort_order: 4, ref_photo_path: null },
      { code: 'ARSN', name: 'Mill + bridge', points: 25, sort_order: 5, ref_photo_path: null }] }),
    'GET /storage/v1/object/bonus-photos/': (c, r) => {
      r.fulfill({ contentType: 'image/jpeg', body: photo(c.url.pathname.split('/bonus-photos/')[1]),
        headers: { 'access-control-allow-origin': '*' } });
      return 'handled';
    },
  }), { session: true });
  await page.goto(`${APP}bonuses.html`);
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await page.locator('[data-dl="WXYZ"]').waitFor();

  // The zip: every photo, named by its bonus code, plus what is missing
  const [zip] = await Promise.all([page.waitForEvent('download'), page.click('#dl-zip')]);
  assert.equal(zip.suggestedFilename(), 'reference-photos.zip');
  const files = readZip(readFileSync(await zip.path()));
  assert.deepEqual(files.map((f) => f.name), ['abcd.jpg', 'wxyz.png', 'abc1.jpg', 'not-included.txt']);
  assert.ok(files.every((f) => f.crcOk), 'checksums match');
  assert.equal(files[1].data.toString(), 'photo bytes for WXYZ/b.png');
  assert.match(files[3].data.toString(), /No reference photo yet:\r\nABC2 Gas stop/);
  assert.doesNotMatch(files[3].data.toString(), /ARSN/, 'combos need no photo');
  await page.getByText('Zipped 3 photos. 1 bonus has no photo yet (listed in not-included.txt).').waitFor();

  // One photo: same name as in the zip
  const [one] = await Promise.all([page.waitForEvent('download'), page.click('[data-dl="ABC1"]')]);
  assert.equal(one.suggestedFilename(), 'abc1.jpg');
  assert.equal(readFileSync(await one.path()).toString(), 'photo bytes for ABC1/c.jpg');
  assert.ok(calls.some((c) => c.key === 'GET /storage/v1/object/bonus-photos/ABC1/c.jpg'));
  assert.equal(await page.locator('[data-dl="ABC2"]').count(), 0, 'no download without a photo');
  assert.deepEqual(errors, []);
});

test('bonuses page: a photo that fails to download is listed, the rest are still zipped', async () => {
  const { page, errors } = await newPage(BONUS_PAGE({
    'GET /storage/v1/object/bonus-photos/WXYZ': () => ({ status: 404, json: { statusCode: '404', error: 'not_found', message: 'Object not found' } }),
    'GET /storage/v1/object/bonus-photos/': servePng,
  }), { session: true });
  await page.goto(`${APP}bonuses.html`);
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await page.locator('[data-dl="WXYZ"]').waitFor();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.click('#dl-zip')]);
  const files = readZip(readFileSync(await zip.path()));
  assert.deepEqual(files.map((f) => f.name), ['not-included.txt']);
  assert.match(files[0].data.toString(), /Could not download:\r\nWXYZ/);
  await page.locator('#bonuses-msg', { hasText: 'Could not download: WXYZ.' }).waitFor();
  assert.deepEqual(errors, []);
});

// ---- Scout page ----
const scoutSession = (over = {}) => ({
  event_name: 'SNAFU Test Rally', me: { email: 'scout@example.com', name: 'Sam Scout' },
  bonuses: [
    { code: 'ABCD', name: 'Old mill', points: 100, description: 'The wheel', done: false, ref_photo: null, waiting: 0, mine: [] },
    { code: 'WXYZ', name: 'Covered bridge', points: 50, description: null, done: true, ref_photo: 'WXYZ/ref.jpg', waiting: 0, mine: [] },
    { code: 'ABC1', name: 'Gas stop', points: 10, description: null, done: false, ref_photo: null, waiting: 1, mine: [] },
    { code: 'DENY', name: 'Tried once', points: 20, description: null, done: false, ref_photo: null, waiting: 0,
      mine: [{ status: 'rejected', submitted_at: new Date().toISOString(), photo_path: 'DENY/a.jpg', reason: 'Too dark' }] },
    { code: 'PEND', name: 'Mine waiting', points: 30, description: null, done: false, ref_photo: null, waiting: 1,
      mine: [{ status: 'pending', submitted_at: new Date().toISOString(), photo_path: 'PEND/a.jpg', reason: null }] },
  ],
  ...over,
});
const SCOUT_API = (extra = {}) => ({
  'POST /rest/v1/rpc/staff_role': () => ({ json: null }),
  'POST /rest/v1/rpc/is_scouter': () => ({ json: true }),
  'POST /rest/v1/rpc/scout_session': () => ({ json: scoutSession() }),
  'POST /storage/v1/object/sign/scout-photos': (c) => ({ json: c.json.paths.map((p) => ({ path: p, signedURL: `/object/sign/scout-photos/${p}?token=t`, error: null })) }),
  'GET /storage/v1/object/sign/scout-photos/': servePng,
  'GET /storage/v1/object/public/bonus-photos/': servePng,
  ...extra,
});

test('scout: needed and done tabs, badges, own photo history; send survives a dropped connection without re-uploading', async () => {
  let rpcTries = 0;
  const { page, calls, errors } = await newPage(SCOUT_API({
    'POST /storage/v1/object/scout-photos/': () => ({ json: { Key: 'scout-photos/x' } }),
    'POST /rest/v1/rpc/scout_submit': async (_c, r) => {
      rpcTries += 1;
      if (rpcTries === 1) { await r.abort('internetdisconnected'); return 'handled'; }
      return { json: { candidate_id: 'k9', status: 'pending', duplicate: false } };
    },
  }), { session: true });
  await page.goto(`${APP}scout.html`);
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  assert.deepEqual(await navLinks(page), ['Scout'], 'a scouter-only person gets no rider leader board link');
  assert.equal(await page.textContent('#scout-line'), 'Scouting - Sam Scout');
  assert.equal(await page.textContent('#progress'), '1 of 5 bonuses have a reference photo.');
  assert.equal(await page.textContent('#n-needed'), '4');
  const badge = async (code) => (await page.locator(`[data-code="${code}"] .badge`).count())
    ? page.textContent(`[data-code="${code}"] .badge`) : '';
  assert.equal(await badge('ABCD'), '');
  assert.equal(await badge('ABC1'), '1 photo from other scouters waiting');
  assert.equal(await badge('DENY'), 'Rejected - send another');
  assert.equal(await badge('PEND'), 'Your photo is waiting for review');
  await page.getByRole('tab', { name: /Done/ }).click();
  assert.equal(await page.locator('#bonus-list [data-code]').count(), 1);
  assert.equal(await badge('WXYZ'), 'Done');
  await page.click('[data-code="WXYZ"]');
  await page.getByText('This bonus already has a reference photo.').waitFor();
  assert.equal(await page.isHidden('#photo-form'), true);
  assert.equal(await page.isVisible('#b-ref'), true);
  await page.click('#back');
  await page.getByRole('tab', { name: /Needed/ }).click();

  // Own history shows the reason and the private photo (signed link)
  await page.click('[data-code="DENY"]');
  await page.locator('#b-history-list img').waitFor();
  assert.match(await page.textContent('#b-history-list'), /Rejected[\s\S]*Reason: Too dark/);
  await page.click('#back');
  await page.click('[data-code="PEND"]');
  await page.getByText('Your photo is waiting for review.', { exact: true }).waitFor();
  assert.equal(await page.isHidden('#photo-form'), true);
  await page.click('#back');

  // Send: photo required; upload once; a retry after a dropped connection reuses the upload and id
  await page.click('[data-code="ABCD"]');
  await page.click('#send-btn');
  await page.getByText('Add a photo first.').waitFor();
  await page.setInputFiles('#photo', { name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await page.fill('#note', 'North side');
  await page.click('#send-btn');
  await page.getByText(/No signal/).waitFor();
  await page.click('#send-btn');
  await page.getByText('Sent: ABCD. An admin will review it.').waitFor();
  const ups = calls.filter((c) => c.key.startsWith('POST /storage/v1/object/scout-photos/'));
  assert.equal(ups.length, 1, 'uploaded once');
  assert.match(ups[0].key, /scout-photos\/ABCD\/[0-9a-f-]{36}\.jpg$/);
  const subs = calls.filter((c) => c.key === 'POST /rest/v1/rpc/scout_submit');
  assert.equal(subs.length, 2);
  assert.equal(subs[0].json.p_client_id, subs[1].json.p_client_id);
  assert.equal(subs[1].json.p_photo_path, ups[0].key.replace('POST /storage/v1/object/scout-photos/', ''));
  assert.equal(subs[1].json.p_note, 'North side');
  assert.equal(subs[1].json.p_bonus_code, 'ABCD');
  assert.deepEqual(errors, []);
});

test('scout: a bonus approved elsewhere moves to Done; sending one anyway is refused and explained', async () => {
  let done = false;
  const { page, errors } = await newPage(SCOUT_API({
    'POST /rest/v1/rpc/scout_session': () => ({ json: scoutSession(done ? { bonuses: scoutSession().bonuses.map((b) => (b.code === 'ABCD' ? { ...b, done: true, ref_photo: 'ABCD/r.jpg' } : b)) } : {}) }),
    'POST /storage/v1/object/scout-photos/': () => ({ json: { Key: 'scout-photos/x' } }),
    'POST /rest/v1/rpc/scout_submit': () => ({ status: 400, json: { code: 'P0001', message: 'Bonus ABCD already has an approved reference photo. Thanks - pick another one.' } }),
  }), { session: true });
  await page.clock.install();
  await page.goto(`${APP}scout.html`);
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();

  // Refused at send time: back to the list with the message, now under Done
  await page.click('[data-code="ABCD"]');
  await page.setInputFiles('#photo', { name: 'p.png', mimeType: 'image/png', buffer: PNG });
  done = true;
  await page.click('#send-btn');
  await page.getByText(/already has an approved reference photo/).waitFor();
  assert.equal(await page.isVisible('#list-view'), true);
  assert.equal(await page.locator('#bonus-list [data-code="ABCD"]').count(), 0);

  // The 30 second check picks up approvals made elsewhere
  done = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  done = true;
  await page.clock.runFor(31000);
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor({ state: 'detached' });
  assert.equal(await page.textContent('#n-done'), '2');
  assert.deepEqual(errors, []);
});

test('scout: leader board ranks scouters by approved photos, highlights me, and is remembered', async () => {
  const { page, calls, errors } = await newPage(SCOUT_API({
    'POST /rest/v1/rpc/scout_leaderboard': () => ({ json: [
      { finish: 1, name: 'Pat Path', approved: 4, sent: 5 }, { finish: 2, name: 'Sam Scout', approved: 2, sent: 6 }] }),
  }), { session: true });
  await page.goto(`${APP}scout.html`);
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  assert.equal(calls.filter((c) => c.key === 'POST /rest/v1/rpc/scout_leaderboard').length, 0, 'loaded only when opened');
  await page.getByRole('tab', { name: 'Leader board' }).click();
  await page.locator('#board tr').nth(1).waitFor();
  const rows = await page.$$eval('#board tr', (trs) => trs.map((t) => [...t.cells].map((c) => c.textContent)));
  assert.deepEqual(rows, [['1', 'Pat Path', '4', '5'], ['2', 'Sam Scout', '2', '6']]);
  assert.equal(await page.locator('#board tr.attention').textContent().then((t) => t.includes('Sam Scout')), true);
  assert.equal(await page.isHidden('#search'), true);
  await page.reload();
  await page.locator('#board tr').nth(1).waitFor();   // tab remembered
  assert.equal(await page.isVisible('#board-pane'), true);
  assert.deepEqual(errors, []);
});

test('scout: sign in says Scouter; someone not on the list is told so', async () => {
  const out = await newPage({});
  await out.page.goto(`${APP}scout.html`);
  await out.page.getByText('Scouter sign in').waitFor();
  const other = await newPage({ 'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }), 'POST /rest/v1/rpc/is_scouter': () => ({ json: false }) }, { session: true });
  await other.page.goto(`${APP}scout.html`);
  await other.page.getByText('scorer@example.com is not on the scouter list. Ask a rally admin to add it.').waitFor();
  assert.deepEqual(await navLinks(other.page), ['Review', 'Activity', 'Leader board']);
  const notAdmin = await newPage({ 'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }) }, { session: true });
  await notAdmin.page.goto(`${APP}bonuses.html`);
  await notAdmin.page.getByText('The Bonuses page is for rally admins only').waitFor();
});

test('rider: admin can hide the score and results; then the page says only "Received"', async () => {
  const hidden = () => ({
    ...session(), shows_score: false, shows_status: false, score: null,
    bonuses: [
      { code: 'ABCD', name: 'Old mill', points: 100, is_combo: false, attempts: 0, status: null, counted: false },
      { code: 'WXYZ', name: 'Covered bridge', points: 50, is_combo: false, attempts: 1, status: 'received', counted: false,
        history: [{ status: 'received', submitted_at: new Date().toISOString(), photo_path: null, reason: null, by_staff: false }] },
    ],
  });
  const { page, errors } = await newPage({
    'POST /rest/v1/rpc/rider_session': () => ({ json: hidden() }),
    'POST /rest/v1/rpc/rider_submit': () => ({ json: { claim_id: 'c3', status: 'pending' } }),
    'POST /storage/v1/object/claims/': () => ({ json: { Key: 'claims/x' } }),
  });
  await page.goto(`${APP}rider.html?t=${TOKEN}`);
  await page.locator('#bonus-list .badge', { hasText: 'Received' }).waitFor();
  assert.equal(await page.isVisible('#score-card'), false, 'no score');
  await page.locator('[data-filter="claimed"]').click();
  assert.deepEqual(await page.$$eval('#bonus-list [data-code]', (els) => els.map((e) => e.dataset.code)), ['WXYZ']);

  // A received bonus can be sent again (the rider cannot know if it was denied), with a hint
  await page.getByRole('button', { name: /WXYZ/ }).click();
  await page.getByText('You sent this bonus already').waitFor();
  assert.equal(await page.isVisible('#claim-form'), true);
  assert.equal(await page.locator('#c-history-list .badge').textContent(), 'Received');
  await page.setInputFiles('#photo', { name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  const msg = page.locator('#page-msg');
  await msg.getByText('Received: WXYZ.').waitFor();
  assert.ok(!/approved/i.test(await msg.textContent()));
  assert.deepEqual(errors, []);
});

test('admin: rider page flags load and save', async () => {
  const { page, calls } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'admin' }),
    'GET /rest/v1/settings': () => ({ json: { id: 1, event_name: 'SNAFU Test Rally', max_attempts: 3, claims_open: true,
      rider_sees_score: true, rider_sees_status: false } }),
    'GET /rest/v1/riders': () => ({ json: [] }),
    'GET /rest/v1/bonuses': () => ({ json: [] }),
    'GET /rest/v1/combo_members': () => ({ json: [] }),
    'PATCH /rest/v1/settings': () => ({ status: 204 }),
  }, { session: true });
  await page.goto(`${APP}admin.html`);
  await page.waitForFunction(() => document.querySelector('#s-name')?.value === 'SNAFU Test Rally');
  assert.equal(await page.isChecked('#s-score'), true);
  assert.equal(await page.isChecked('#s-status'), false);
  await page.uncheck('#s-score');
  await page.check('#s-status');
  await page.locator('#settings').getByRole('button', { name: 'Save' }).click();
  const c = await callMade(page, calls, (x) => x.key === 'PATCH /rest/v1/settings');
  assert.equal(c.json.rider_sees_score, false);
  assert.equal(c.json.rider_sees_status, true);
});

test('scorer: printable rider summary lists claims in the order sent, with the score', async () => {
  const t = (m) => new Date(Date.UTC(2026, 5, 1, 9, m)).toISOString();
  const { page, calls, errors } = await newPage({
    'POST /rest/v1/rpc/staff_role': () => ({ json: 'scorer' }),
    'GET /rest/v1/bonuses': () => ({ json: [{ code: 'ABCD', name: 'Old mill', points: 100 }, { code: 'WXYZ', name: 'Covered bridge', points: 50 },
      { code: 'ARSN', name: 'Mill + bridge', points: 25 }] }),
    'HEAD /rest/v1/claims': () => ({ headers: { 'content-range': '0-0/0' } }),
    'GET /rest/v1/claims_detail': (c) => ({ json: c.url.searchParams.get('rider_id') === 'eq.5' ? [
      { id: 'a', rider_id: 5, status: 'approved', bonus_code: 'ABCD', bonus_name: 'Old mill', points: 100, submitted_at: t(1) },
      { id: 'b', rider_id: 5, status: 'denied', bonus_code: 'WXYZ', bonus_name: 'Covered bridge', points: 50, submitted_at: t(2), reason: 'blurry' },
      { id: 'c', rider_id: 5, status: 'approved', bonus_code: 'WXYZ', bonus_name: 'Covered bridge', points: 50, submitted_at: t(3) },
    ] : [] }),
    'GET /rest/v1/riders': () => ({ json: [{ id: 5, rider_number: 42, name: 'Jane Smith' }, { id: 6, rider_number: 7, name: 'Bob Jones' }] }),
    'GET /rest/v1/rider_scores': () => ({ json: { rider_id: 5, score: 175, base_points: 175, worst_penalty: null } }),
    'GET /rest/v1/approved_effective': () => ({ json: [{ bonus_code: 'ARSN' }] }),
    'GET /rest/v1/settings': () => ({ json: { event_name: 'SNAFU Test Rally' } }),
  }, { session: true });
  await page.goto(`${APP}scorer.html`);
  await page.getByRole('button', { name: 'Rider summary' }).click();
  await page.getByText('Pick a rider to see').waitFor();
  assert.equal(await page.isDisabled('#sum-print'), true);
  await page.selectOption('#sum-rider', '42');
  await page.locator('.summary-sheet').getByText('Rider 42').waitFor();

  const rows = await page.$$eval('table.summary tbody tr', (trs) => trs.map((tr) =>
    [...tr.cells].slice(1).map((td) => td.innerText.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(rows.map((r) => [r[0], r[2], r[3], r[4]]), [
    ['1', 'ABCD Old mill', '100', 'Approved'],
    ['2', 'WXYZ Covered bridge', '50', 'Denied blurry'],
    ['3', 'WXYZ Covered bridge', '50', 'Approved'],
    ['4', 'ARSN Mill + bridge', '25', 'Counted (all parts approved)'],
  ]);
  assert.equal(await page.locator('table.summary tbody input[type="checkbox"]').count(), 4);
  assert.equal(await page.locator('.summary-score .score-total').textContent(), '175');
  assert.match(await page.locator('.summary-total').textContent(), /Approved points 175 = 175/);
  assert.ok(calls.some((c) => c.key === 'GET /rest/v1/claims_detail' && c.url.searchParams.get('order') === 'submitted_at.asc'));

  if (process.env.SHOTS) {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.screenshot({ path: 'tmp/summary.png', fullPage: true });
    await page.pdf({ path: 'tmp/summary.pdf', format: 'Letter' });
  }
  // Printing hides the page controls and keeps the sheet
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.isVisible('nav.nav'), false);
  assert.equal(await page.isVisible('#sum-rider'), false);
  assert.equal(await page.isVisible('table.summary'), true);
  await page.emulateMedia({ media: 'screen' });

  // The choice is remembered on this device
  await page.reload();
  await page.getByRole('button', { name: 'Rider summary' }).click();
  await page.locator('.summary-sheet').getByText('Rider 42').waitFor();
  assert.deepEqual(errors, []);
});
