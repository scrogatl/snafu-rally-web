// SPDX-License-Identifier: GPL-3.0-or-later
// Rider page in the browser (SPEC 8.2 tests 1-8), against the real Worker.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  useServer, reset, newPage, api, rows, riderUrl, riderClaim, decide, photo, bigJpeg, scoutClaim,
  TOKEN1, TOKEN2, ADMIN, SCORER, PNG, PNG2,
} from './harness.mjs';

useServer();
beforeEach(reset);

const codes = (page) => page.$$eval('#bonus-list [data-code]', (els) => els.map((e) => e.dataset.code));
const heads = (page) => page.$$eval('#bonus-list .group-head', (els) => els.map((e) => e.textContent));
const claimsOf = (rider, code) => rows(
  `select c.* from claims c join riders r on r.id = c.rider_id where r.rider_number = ${rider} and c.bonus_code = '${code}' order by c.submitted_at`);
const isUpload = (r) => r.method === 'PUT' && r.url.includes('/api/rider/photo/');
const isSubmit = (r) => r.method === 'POST' && r.url.endsWith('/api/rider/submit');
const bodyOf = (r) => JSON.parse(r.body.toString());

async function openBonus(page, code) {
  await page.locator(`#bonus-list [data-code="${code}"]`).click();
  await page.locator('#claim-view').waitFor();
}

test('smoke: rider: submit with photo -> Received; one upload, one claim with the photo fingerprint', async () => {
  const { page, errors, requests } = await newPage();
  await page.goto(riderUrl());
  await page.getByText('Rider 1 - Ada Rider').waitFor();
  await openBonus(page, 'ABCD');
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText('Add a photo first.').waitFor();

  const jpeg = await bigJpeg();
  await page.setInputFiles('#photo', { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText('Received: ABCD. It will show as approved once a scorer reviews it.').waitFor();

  assert.equal(requests.filter(isUpload).length, 1, 'photo uploaded once');
  const claims = claimsOf(1, 'ABCD');
  assert.equal(claims.length, 1);
  const stored = await api(`/api/staff/photo?path=${encodeURIComponent(claims[0].photo_path)}`, { as: SCORER });
  assert.ok(stored.byteLength < jpeg.length / 3, `shrunk ${jpeg.length} -> ${stored.byteLength}`);
  assert.match(claims[0].photo_path, /\.jpg$/);
  assert.match(claims[0].photo_sha256, /^[0-9a-f]{64}$/);
  assert.equal(claims[0].client_id, bodyOf(requests.find(isSubmit)).client_id);
  assert.ok(await page.locator('[data-code="ABCD"] .badge', { hasText: 'Waiting for review' }).isVisible());
  assert.deepEqual(requests.filter((r) => r.url.includes('/img/')).map((r) => r.url), [], 'no background picture on the rider page');
  assert.deepEqual(errors, []);
});

test('smoke: rider poor signal: the draft survives a failed send; Submit again gives one upload and one claim', async () => {
  const { page, ctx, errors, requests } = await newPage();
  await page.goto(riderUrl());
  await openBonus(page, 'ABCD');
  await page.setInputFiles('#photo', photo());
  await page.fill('#note', 'by the wheel');

  await ctx.setOffline(true);
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/Your photo is kept - tap Submit again when you have coverage/).waitFor();
  assert.equal(claimsOf(1, 'ABCD').length, 0, 'nothing reached the server');
  await page.click('#back');
  await page.locator('[data-code="ABCD"] .badge', { hasText: 'Photo picked - not sent yet' }).waitFor();

  await ctx.setOffline(false);
  await page.getByText('Signal is back - you can submit now.').waitFor();
  await openBonus(page, 'ABCD');
  assert.equal(await page.inputValue('#note'), 'by the wheel', 'the note is kept with the draft');
  assert.equal(await page.isVisible('#preview'), true, 'the photo is kept');
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/^Received: ABCD\./).waitFor();

  const subs = requests.filter(isSubmit);
  assert.equal(requests.filter(isUpload).length, 2, 'one try offline, one that went up');
  assert.ok(subs.length >= 1);
  const claims = claimsOf(1, 'ABCD');
  assert.equal(claims.length, 1);
  assert.equal(claims[0].client_id, bodyOf(subs.at(-1)).client_id);
  assert.equal(claims[0].note, 'by the wheel');
  assert.deepEqual(errors, []);
});

test('rider poor signal: a dropped upload reply and a dropped submit reply are retried the same way', async () => {
  const { page, errors, requests } = await newPage();
  // The server gets the upload, but the reply is lost
  let dropUpload = true;
  await page.route('**/api/rider/photo/*', async (route) => {
    if (route.request().method() !== 'PUT' || !dropUpload) return route.continue();
    dropUpload = false;
    await route.fetch();
    await route.abort('internetdisconnected');
  });
  await page.goto(riderUrl());
  await openBonus(page, 'BRDG');
  await page.setInputFiles('#photo', photo());
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/Your photo is kept/).waitFor();

  // Now the server records the claim, but that reply is lost too
  let dropSubmit = true;
  await page.route('**/api/rider/submit', async (route) => {
    if (!dropSubmit) return route.continue();
    dropSubmit = false;
    await route.fetch();
    await route.abort('internetdisconnected');
  });
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/Your photo is kept/).waitFor();
  assert.equal(claimsOf(1, 'BRDG').length, 1, 'the claim is in');

  // The third tap is answered as a duplicate of the same send
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText('Already received: BRDG. No need to send it again.').waitFor();

  const ups = requests.filter(isUpload);
  assert.equal(ups.length, 2, 'the upload was sent again once, to the same key');
  assert.equal(ups[0].url, ups[1].url);
  const ids = new Set(requests.filter(isSubmit).map((r) => bodyOf(r).client_id));
  assert.equal(ids.size, 1, 'every submit used the same client id');
  assert.equal(claimsOf(1, 'BRDG').length, 1);
  assert.equal(claimsOf(1, 'BRDG')[0].client_id, [...ids][0]);
  assert.deepEqual(errors, []);
});

test('rider double send: the same photo again after a reload is "Already received", one attempt used', async () => {
  const { page, errors } = await newPage();
  await page.goto(riderUrl());
  await openBonus(page, 'LAKE');
  await page.setInputFiles('#photo', photo('lake.png'));
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/^Received: LAKE\./).waitFor();

  await page.reload();
  await openBonus(page, 'LAKE');
  assert.match(await page.textContent('#c-meta'), /1 of 3 attempts used/);
  await page.setInputFiles('#photo', photo('lake.png'));
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText('Already received: LAKE. No need to send it again.').waitFor();
  assert.equal(claimsOf(1, 'LAKE').length, 1);
  await openBonus(page, 'LAKE');
  assert.match(await page.textContent('#c-meta'), /1 of 3 attempts used/);

  // A different photo is a new attempt on purpose
  await page.setInputFiles('#photo', photo('other.png', PNG2));
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/^Received: LAKE\./).waitFor();
  assert.equal(claimsOf(1, 'LAKE').length, 2);
  assert.deepEqual(errors, []);
});

test('rider: combo without a photo; approved bonus blocked; bad link explains itself; no token in any request URL', async () => {
  const id = await riderClaim(TOKEN1, 'ABCD');
  await decide(id, 'approved');
  const { page, errors, requests } = await newPage();
  await page.goto(riderUrl());
  await openBonus(page, 'ABCD');
  await page.getByText('This bonus is already approved for you.').waitFor();
  assert.equal(await page.isVisible('#claim-form'), false);
  await page.click('#back');

  await openBonus(page, 'CMB1');
  await page.getByText('(not needed for a combo)').waitFor();
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  await page.getByText(/^Received: CMB1\./).waitFor();
  const combo = claimsOf(1, 'CMB1');
  assert.equal(combo.length, 1);
  assert.equal(combo[0].photo_path, null);

  for (const r of requests) {
    if (r.url.includes('/rider.html')) continue;
    assert.ok(!r.url.includes(TOKEN1), `token in a request URL: ${r.url}`);
  }
  assert.ok(requests.filter((r) => r.url.includes('/api/rider/')).every((r) => r.headers['x-rider-token'] === TOKEN1));
  const html = requests.find((r) => r.url.includes('/rider.html'));
  assert.equal(html.headers.referer, undefined);

  const bad = await newPage();
  await bad.page.goto(riderUrl('99999999-9999-4999-8999-999999999999'));
  await bad.page.getByText('This rider link is not valid. Ask the rally staff for a new one.').waitFor();
  assert.equal(await bad.page.isVisible('#list-view'), false);
  assert.deepEqual([...errors, ...bad.errors], []);
});

test('rider: score at the top; claimed bonuses grouped, filtered and remembered', async () => {
  await api('/api/staff/admin/bonuses', { as: ADMIN, body: { code: 'GASS', points: 10, name: 'Gas stop', sort_order: 6 } });
  await api('/api/staff/admin/bonuses', { as: ADMIN, body: { code: 'FREE', points: 20, name: 'Free one', sort_order: 7 } });
  await decide(await riderClaim(TOKEN1, 'ABCD'), 'approved');
  await decide(await riderClaim(TOKEN1, 'BRDG', { png: PNG2 }), 'approved');
  await decide(await riderClaim(TOKEN1, 'LAKE'), 'denied', 'too dark');
  await riderClaim(TOKEN1, 'GASS');
  await api('/api/staff/claims', { as: SCORER, body: { rider_number: 1, bonus_code: 'LATE', status: 'approved' } });

  const { page, errors } = await newPage();
  await page.goto(riderUrl());
  await page.getByText('Rider 1 - Ada Rider').waitFor();
  assert.equal(await page.textContent('#score-total'), '495');
  const board = page.getByRole('link', { name: 'Leader board' });
  assert.equal(await board.isVisible(), true, 'leader board link with the score');
  assert.deepEqual(await board.evaluate((a) => [a.getAttribute('href'), a.target, a.rel]),
    ['leaderboard.html', '_blank', 'noopener noreferrer']);
  assert.equal(await page.textContent('#score-line'), '3 bonuses approved - 1 waiting for review - includes a 10% penalty');
  assert.equal(await page.locator('[data-code="LATE"]').count(), 0, 'penalties are not listed');

  assert.deepEqual(await heads(page), ['To get (2)', 'Claimed (4)']);
  assert.deepEqual(await codes(page), ['LAKE', 'FREE', 'ABCD', 'BRDG', 'CMB1', 'GASS']);
  assert.equal(await page.textContent('#n-todo'), '2');
  assert.equal(await page.textContent('#n-claimed'), '5');
  assert.ok(await page.locator('[data-code="CMB1"] .badge', { hasText: 'Counted - all parts approved' }).isVisible());
  assert.ok(await page.locator('[data-code="LAKE"] .badge', { hasText: 'Denied - you can try again' }).isVisible());

  await page.getByLabel('Group claimed bonuses together').uncheck();
  assert.deepEqual(await heads(page), []);
  assert.deepEqual(await codes(page), ['ABCD', 'BRDG', 'LAKE', 'CMB1', 'GASS', 'FREE']);

  await page.getByRole('tab', { name: /To get/ }).click();
  assert.deepEqual(await codes(page), ['LAKE', 'FREE']);
  assert.equal(await page.isVisible('#group-wrap'), false);
  await page.fill('#search', 'lake');
  assert.deepEqual(await codes(page), ['LAKE']);
  await page.fill('#search', '');
  await page.getByRole('tab', { name: /Claimed/ }).click();
  assert.deepEqual(await codes(page), ['ABCD', 'BRDG', 'LAKE', 'CMB1', 'GASS']);

  await page.reload();
  await page.getByText('Rider 1 - Ada Rider').waitFor();
  assert.equal(await page.getAttribute('#filter-tabs [data-filter="claimed"]', 'aria-selected'), 'true');
  assert.deepEqual(await codes(page), ['ABCD', 'BRDG', 'LAKE', 'CMB1', 'GASS']);

  await openBonus(page, 'CMB1');
  await page.getByText('This combo already counts').waitFor();
  assert.equal(await page.isVisible('#claim-form'), false);
  assert.deepEqual(errors, []);
});

test('rider: past submissions with the reason; the photo only on tap; missing and failed photos', async () => {
  await decide(await riderClaim(TOKEN1, 'LAKE'), 'denied', 'too dark');
  await decide(await riderClaim(TOKEN1, 'LAKE', { png: PNG2 }), 'denied', 'flag not visible');
  const { page, errors, requests } = await newPage();
  const photoCalls = () => requests.filter((r) => r.url.includes('/api/rider/photo?'));
  await page.goto(riderUrl());
  await openBonus(page, 'LAKE');
  await page.getByText('Your submissions').waitFor();
  assert.ok(await page.getByText('Reason: flag not visible').isVisible());
  assert.ok(await page.getByText('Reason: too dark').isVisible());
  assert.equal(await page.locator('[data-photo]').count(), 2);
  assert.equal(photoCalls().length, 0, 'no photo traffic until asked');
  assert.ok(await page.locator('#claim-form').isVisible(), 'can still try again (2 of 3 attempts)');

  // Newest first: tap it and it shows
  await page.locator('[data-photo]').first().click();
  await page.locator('#c-history-list img').first().waitFor();
  assert.equal(photoCalls().length, 1);
  assert.match(photoCalls()[0].url, /path=claims%2Fr\d+%2F/);
  assert.equal(photoCalls()[0].headers['x-rider-token'], TOKEN1);

  // A failed load says so and the button comes back; then the file is gone: "Photo not found."
  let fail = true;
  await page.route('**/api/rider/photo?*', (route) => (fail ? (fail = false, route.fulfill({
    status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Something went wrong on the server. Try again.' }) }))
    : route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Photo not found.' }) })));
  await page.locator('[data-photo]').click();
  await page.locator('#c-history-msg', { hasText: 'Something went wrong on the server' }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Show photo' }).isEnabled(), 'button is back for a retry');
  await page.getByRole('button', { name: 'Show photo' }).click();
  await page.getByText('Photo not found.').waitFor();

  await page.click('#back');
  await openBonus(page, 'ABCD');
  assert.equal(await page.isVisible('#c-history'), false, 'a bonus with no submissions shows no history');
  assert.deepEqual(errors, []);
});

test('rider: reference photo on tap; a failed load says so and can be tried again', async () => {
  await api('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN, method: 'PUT', raw: PNG });
  const { page, errors, requests } = await newPage();
  const refCalls = () => requests.filter((r) => r.url.includes('/photos/ref/'));
  await page.goto(riderUrl());
  await openBonus(page, 'BRDG');
  assert.equal(await page.isVisible('#c-ref'), false, 'no button when the bonus has no reference photo');
  await page.click('#back');
  await openBonus(page, 'ABCD');
  assert.equal(refCalls().length, 0, 'nothing downloaded before the tap');

  await page.route('**/photos/ref/**', (route) => route.abort('internetdisconnected'));
  await page.getByRole('button', { name: 'Show reference photo' }).click();
  await page.getByText('The photo could not load. Try again when you have signal.').waitFor();
  await page.unroute('**/photos/ref/**');

  await page.getByRole('button', { name: 'Show reference photo' }).click();
  await page.waitForFunction(() => document.querySelector('#c-ref-img').naturalWidth > 0);
  assert.match(await page.getAttribute('#c-ref-img', 'src'), /^\/photos\/ref\/bonus\/ABCD\//);
  assert.equal(await page.isVisible('#c-ref-msg'), false);
  await page.getByRole('button', { name: 'Hide reference photo' }).click();
  assert.equal(await page.isVisible('#c-ref-img'), false);
  assert.deepEqual(errors, []);
});

test('rider: a map link for a bonus with a location; only an approved photo shows, never a waiting one', async () => {
  const waiting = await scoutClaim('BRDG');
  const { page, errors } = await newPage();
  await page.goto(riderUrl());
  await openBonus(page, 'ABCD');
  const link = page.locator('#c-loc a');
  assert.equal(await link.textContent(), 'Open in Maps');
  assert.equal(await link.getAttribute('href'), 'https://www.google.com/maps/search/?api=1&query=44.2601,-72.5754');
  assert.equal(await link.getAttribute('target'), '_blank');
  await page.click('#back');
  await openBonus(page, 'BRDG');
  assert.equal(await page.isVisible('#c-loc'), false, 'no location, no link');
  assert.equal(await page.isVisible('#c-ref'), false, 'a waiting scouter photo is not a reference photo');
  await api(`/api/staff/admin/candidates/${waiting}/decide`, { as: ADMIN, body: { approve: true } });
  await page.reload();
  await openBonus(page, 'BRDG');
  await page.getByRole('button', { name: 'Show reference photo' }).click();
  await page.waitForFunction(() => document.querySelector('#c-ref-img').naturalWidth > 0);
  assert.deepEqual(errors, []);
});

test('rider: admin hides the score and results; the page then says only "Received"', async () => {
  await decide(await riderClaim(TOKEN1, 'BRDG'), 'denied', 'wrong bridge');
  await api('/api/staff/settings', { as: ADMIN, method: 'PUT', body: {
    event_name: 'SNAFU Rally', max_attempts: 3, claims_open: true, rider_sees_score: false, rider_sees_status: false } });
  const { page, errors } = await newPage();
  await page.goto(riderUrl());
  await page.locator('#bonus-list .badge', { hasText: 'Received' }).waitFor();
  assert.equal(await page.isVisible('#score-card'), false, 'no score');
  assert.equal(await page.getByRole('link', { name: 'Leader board' }).isVisible(), false, 'no leader board link either');
  await page.locator('[data-filter="claimed"]').click();
  assert.deepEqual(await codes(page), ['BRDG']);

  await openBonus(page, 'BRDG');
  await page.getByText('You sent this bonus already').waitFor();
  assert.equal(await page.isVisible('#claim-form'), true);
  assert.equal(await page.locator('#c-history-list .badge').textContent(), 'Received');
  assert.equal(await page.getByText('wrong bridge').count(), 0, 'no deny reason');
  await page.setInputFiles('#photo', photo('again.png', PNG2));
  await page.getByRole('button', { name: 'Submit bonus' }).click();
  const msg = page.locator('#msg');
  await msg.getByText('Received: BRDG.').waitFor();
  assert.ok(!/approved/i.test(await msg.textContent()));
  assert.deepEqual(errors, []);

  // The second rider sees nothing of the first
  const other = await newPage();
  await other.page.goto(riderUrl(TOKEN2));
  await other.page.getByText('Rider 2 - Bo Rider').waitFor();
  assert.equal(await other.page.locator('#bonus-list .badge').count(), 0);
});
