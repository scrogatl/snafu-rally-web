// SPDX-License-Identifier: GPL-3.0-or-later
// Scout page and Bonuses page in the browser (SPEC 12.6 browser tests a-j), against the real Worker.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import {
  useServer, reset, newPage, api, rows, sql, scoutClaim, riderClaim, navLinks, photo,
  TOKEN1, ADMIN, SCORER, SCOUTER, PNG, PNG2,
} from './harness.mjs';

useServer();
beforeEach(reset);

const OLIVE = 'olive@example.com';
const addOlive = () => api('/api/staff/admin/scouters', { as: ADMIN, body: { email: OLIVE, name: 'Olive Other' } });
const setRef = (code, png = PNG) => api(`/api/staff/admin/bonuses/${code}/photo`, { as: ADMIN, method: 'PUT', raw: png });
const decideCand = (id, approve, reason = null) =>
  api(`/api/staff/admin/candidates/${id}/decide`, { as: ADMIN, body: { approve, reason } });
const badge = async (page, code) => ((await page.locator(`#bonus-list [data-code="${code}"] .badge`).count())
  ? page.textContent(`#bonus-list [data-code="${code}"] .badge`) : '');

test('scout: needed / done tabs and badges, the photo pool with own reason, send survives a dropped reply', async () => {
  await addOlive();
  await api('/api/staff/admin/bonuses', { as: ADMIN, body: { code: 'GASS', points: 10, name: 'Gas stop', sort_order: 6 } });
  await setRef('BRDG');
  await scoutClaim('LAKE', { as: OLIVE });
  await decideCand(await scoutClaim('ABCD'), false, 'Too dark');
  await scoutClaim('GASS');

  const { page, errors, requests } = await newPage({ as: SCOUTER });
  await page.goto('/staff/scout.html');
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();
  assert.deepEqual(await navLinks(page), ['Scout'], 'a scouter-only person gets no rider leader board link');
  assert.equal(await page.textContent('#scout-line'), 'Scouting - Sam Scout');
  assert.equal(await page.textContent('#progress'), '1 of 4 bonuses have a reference photo.');
  assert.equal(await page.textContent('#n-needed'), '3');
  assert.equal(await page.locator('[data-code="CMB1"], [data-code="LATE"]').count(), 0, 'no combos or penalties');
  assert.equal(await badge(page, 'ABCD'), 'Rejected - send another');
  assert.equal(await badge(page, 'LAKE'), '1 photo waiting');
  assert.equal(await badge(page, 'GASS'), 'Your photo is waiting for review');

  await page.getByRole('tab', { name: /Done/ }).click();
  assert.equal(await page.locator('#bonus-list [data-code]').count(), 1);
  assert.equal(await badge(page, 'BRDG'), 'Done');
  // A done bonus still takes photos (the admin may pick a better one) until its pool is full
  await page.click('[data-code="BRDG"]');
  await page.getByText('This bonus has a reference photo. You can still send a better one.').waitFor();
  assert.equal(await page.isVisible('#photo-form'), true);
  await page.waitForFunction(() => document.querySelector('#b-ref').naturalWidth > 0);
  await page.click('#back');
  await page.getByRole('tab', { name: /Needed/ }).click();

  // Another scouter's waiting photo shows with their name; the scouter's own waiting photo does not block another
  await page.click('[data-code="LAKE"]');
  await page.locator('#b-history-list img').waitFor();
  assert.match(await page.textContent('#b-history-list'), /Waiting for review[\s\S]*from Olive Other/);
  assert.equal(await page.textContent('#b-pool-line'), '1 of 5 photos for this bonus so far.');
  await page.waitForFunction(() => document.querySelector('#b-history-list img').naturalWidth > 0);
  assert.doesNotMatch(await page.textContent('#bonus-view'), /olive@example\.com/);
  await page.click('#back');
  await page.click('[data-code="GASS"]');
  await page.locator('#b-history-list', { hasText: 'from you' }).waitFor();
  assert.equal(await page.isVisible('#photo-form'), true);
  await page.click('#back');

  // Own history: the reason and the private photo
  await page.click('[data-code="ABCD"]');
  await page.locator('#b-history-list img').waitFor();
  assert.match(await page.textContent('#b-history-list'), /Rejected[\s\S]*Reason: Too dark/);
  await page.waitForFunction(() => document.querySelector('#b-history-list img').naturalWidth > 0);

  // Send: photo required; the first reply is lost; Send again reuses the upload and the client id
  let drop = true;
  await page.route('**/api/staff/scout/submit', async (route) => {
    if (!drop) return route.continue();
    drop = false;
    await route.fetch();
    await route.abort('internetdisconnected');
  });
  await page.click('#send-btn');
  await page.getByText('Add a photo first.').waitFor();
  await page.setInputFiles('#photo', photo('p.png', PNG2));
  await page.fill('#note', 'North side');
  await page.click('#send-btn');
  await page.getByText(/Your photo is kept - tap Send again/).waitFor();
  await page.click('#send-btn');
  await page.getByText('Sent: ABCD. An admin will review it.').waitFor();

  const ups = requests.filter((r) => r.method === 'PUT' && r.url.includes('/api/staff/scout/photo/'));
  assert.equal(ups.length, 1, 'uploaded once');
  assert.match(ups[0].url, /\/scout\/photo\/ABCD\/[0-9a-f-]{36}\.jpg$/);
  const subs = requests.filter((r) => r.url.endsWith('/api/staff/scout/submit')).map((r) => JSON.parse(r.body.toString()));
  assert.equal(subs.length, 2);
  assert.equal(subs[0].client_id, subs[1].client_id);
  const pend = rows("select * from ref_candidates where bonus_code = 'ABCD' and status = 'pending'");
  assert.equal(pend.length, 1);
  assert.equal(pend[0].client_id, subs[0].client_id);
  assert.equal(pend[0].note, 'North side');
  assert.equal(await badge(page, 'ABCD'), 'Your photo is waiting for review');
  assert.deepEqual(errors, []);
});

test('scout: a send refused because the pool is full returns to the list; the 30 s check moves approvals to Done', async () => {
  await addOlive();
  sql('update settings set max_ref_photos = 1');
  const { page, errors } = await newPage({ as: SCOUTER });
  await page.clock.install();
  await page.goto('/staff/scout.html');
  await page.locator('#bonus-list [data-code="ABCD"]').waitFor();

  await page.click('[data-code="ABCD"]');
  await page.setInputFiles('#photo', photo());
  await scoutClaim('ABCD', { as: OLIVE });   // another scouter took the last place meanwhile
  await page.click('#send-btn');
  await page.getByText('Bonus ABCD already has 1 photo, the most allowed. Thanks - pick another one.').waitFor();
  assert.equal(await page.isVisible('#list-view'), true);
  assert.equal(await badge(page, 'ABCD'), 'Full - waiting for the admin');
  await page.click('[data-code="ABCD"]');
  await page.getByText('This bonus has 1 photo, the most allowed. Thanks - pick another one.').waitFor();
  assert.equal(await page.isHidden('#photo-form'), true);
  await page.click('#back');

  await setRef('LAKE');
  assert.equal(await page.locator('#bonus-list [data-code="LAKE"]').count(), 1);
  await page.clock.runFor(31_000);
  await page.locator('#bonus-list [data-code="LAKE"]').waitFor({ state: 'detached' });
  assert.equal(await page.textContent('#n-done'), '1');
  assert.deepEqual(errors, []);
});

test('scout: a bonus with a location shows a map link', async () => {
  const { page, errors } = await newPage({ as: SCOUTER });
  await page.goto('/staff/scout.html');
  await page.click('[data-code="ABCD"]');
  const link = page.locator('#b-loc a');
  await link.waitFor();
  assert.equal(await link.textContent(), 'Open in Maps');
  assert.equal(await link.getAttribute('href'), 'https://www.google.com/maps/search/?api=1&query=44.2601,-72.5754');
  assert.match(await page.textContent('#b-loc'), /44\.2601, -72\.5754/);
  await page.click('#back');
  await page.click('[data-code="LAKE"]');
  assert.equal(await page.isHidden('#b-loc'), true);
  assert.deepEqual(errors, []);
});

test('scout: leader board loads only when opened, ranks by approved, highlights me, tab remembered', async () => {
  await addOlive();
  await decideCand(await scoutClaim('LAKE', { as: OLIVE }), true);
  await decideCand(await scoutClaim('ABCD', { as: OLIVE }), true);
  await decideCand(await scoutClaim('BRDG'), true);
  const { page, errors, requests } = await newPage({ as: SCOUTER });
  const boardCalls = () => requests.filter((r) => r.url.includes('/api/staff/scout/leaderboard'));
  await page.goto('/staff/scout.html');
  await page.locator('#bonus-list li').first().waitFor();
  assert.equal(boardCalls().length, 0, 'loaded only when opened');
  await page.getByRole('tab', { name: 'Leader board' }).click();
  await page.locator('#board tr').nth(1).waitFor();
  const table = await page.$$eval('#board tr', (trs) => trs.map((t) => [...t.cells].map((c) => c.textContent)));
  assert.deepEqual(table, [['1', 'Olive Other', '2', '2'], ['2', 'Sam Scout', '1', '1']]);
  assert.match(await page.locator('#board tr.attention').textContent(), /Sam Scout/);
  assert.equal(await page.isHidden('#search'), true);
  assert.doesNotMatch(await page.textContent('#board'), /@/, 'names only, no emails');
  await page.reload();
  await page.locator('#board tr').nth(1).waitFor();
  assert.equal(await page.isVisible('#board-pane'), true, 'tab remembered');
  assert.deepEqual(errors, []);
});

test('scout and bonuses pages: not a scouter; Bonuses page refuses scorers; nav shows Scout and Bonuses to the right people', async () => {
  const scorer = await newPage({ as: SCORER });
  await scorer.page.goto('/staff/scout.html');
  await scorer.page.getByText(`${SCORER} is not on the scouter list. Ask a rally admin to add it.`).waitFor();
  assert.deepEqual(await navLinks(scorer.page), ['Review', 'Activity', 'Leader board']);
  await scorer.page.goto('/staff/bonuses.html');
  await scorer.page.getByText('The Bonuses page is for rally admins only').waitFor();

  const scout = await newPage({ as: SCOUTER });
  await scout.page.goto('/staff/bonuses.html');
  await scout.page.getByText(`${SCOUTER} is not on the scorer list.`).waitFor();
  assert.deepEqual(await navLinks(scout.page), ['Scout']);

  const admin = await newPage({ as: ADMIN });
  await admin.page.goto('/staff/bonuses.html');
  await admin.page.locator('#progress').getByText(/bonuses have a reference photo/).waitFor();
  assert.deepEqual(await navLinks(admin.page), ['Review', 'Activity', 'Admin', 'Bonuses', 'Leader board'], 'no Scout for a non-scouter');

  // A scorer who is also a scouter gets both
  await api('/api/staff/admin/scouters', { as: ADMIN, body: { email: SCORER, name: 'Sid Scorer' } });
  await scorer.page.goto('/staff/scout.html');
  await scorer.page.getByText('Scouting - Sid Scorer').waitFor();
  assert.deepEqual(await navLinks(scorer.page), ['Review', 'Activity', 'Scout', 'Leader board']);
  assert.deepEqual([...scorer.errors, ...scout.errors, ...admin.errors], []);
});

test('bonuses page: review cards show both photos and the scouter; decided list; reject needs a reason; approve confirms the replace', async () => {
  await addOlive();
  const k1 = await scoutClaim('ABCD', { note: 'From the bridge' });
  const k2 = await scoutClaim('BRDG', { as: OLIVE });
  await decideCand(await scoutClaim('LAKE'), false, 'Too dark');
  // BRDG gets a reference photo while Olive's stays waiting in the pool
  await setRef('BRDG');

  const { page, errors, dialogs } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.locator(`[data-candidate="${k1}"]`).waitFor();
  assert.match(await page.textContent('#tabs'), /Photos to review \(2\)/);
  const c1 = page.locator(`[data-candidate="${k1}"]`);
  assert.match(await c1.textContent(), /By Sam Scout \(scout@example\.com\)/);
  // Bonuses that still need a reference photo come first
  assert.deepEqual(await page.$$eval('#review .review-group h3 .bonus-code', (els) => els.map((e) => e.textContent)), ['ABCD', 'BRDG']);
  assert.match(await c1.textContent(), /Note: From the bridge/);
  assert.match(await c1.textContent(), /None yet/);
  const c2 = page.locator(`[data-candidate="${k2}"]`);
  assert.equal(await c2.locator('img[alt^="Current reference photo"]').count(), 1);
  await page.waitForFunction(() => [...document.querySelectorAll('#review img')].every((i) => i.naturalWidth > 0));

  await page.check('#show-decided');
  assert.match(await page.textContent('#decided'), /Too dark/);

  await c1.getByRole('button', { name: 'Reject' }).click();
  await c1.getByText('Enter a reason to reject.').waitFor();
  await c1.locator('[data-reason]').fill('Wrong building');
  await c1.getByRole('button', { name: 'Reject' }).click();
  await page.getByText('Rejected a photo for ABCD.').waitFor();
  assert.equal(rows(`select status, reason from ref_candidates where id = '${k1}'`)[0].reason, 'Wrong building');

  const oldRef = rows("select ref_photo_path p from bonuses where code = 'BRDG'")[0].p;
  await page.locator(`[data-candidate="${k2}"]`).getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved the photo for BRDG.').waitFor();
  assert.match(dialogs.join('\n'), /Replace the current reference photo for BRDG\?/);
  const after = rows(`select b.ref_photo_path p, c.ref_path, c.status from bonuses b, ref_candidates c where b.code = 'BRDG' and c.id = '${k2}'`)[0];
  assert.equal(after.status, 'approved');
  assert.equal(after.p, after.ref_path);
  assert.notEqual(after.p, oldRef);
  await page.getByText('No scouter photos waiting.').waitFor();
  assert.deepEqual(errors, []);
});

test('bonuses page: edit, combos, photo status column and filter, bonus CSV import', async () => {
  await scoutClaim('ABCD');
  await setRef('BRDG');
  await riderClaim(TOKEN1, 'LAKE');
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  const rowOf = (code) => page.locator('#bonuses tbody tr', { has: page.locator(`[data-edit-bonus="${code}"]`) });
  await rowOf('BRDG').waitFor();
  const edit = page.locator('#edit');

  const status = (code) => rowOf(code).locator('td').first().textContent();
  assert.match(await status('ABCD'), /1 waiting/);
  assert.match(await status('BRDG'), /Approved/);
  assert.match(await status('LAKE'), /Needed/);
  assert.match(await status('CMB1'), /not needed/);
  assert.match(await status('LATE'), /not needed/);
  assert.equal(await page.textContent('#progress'), '1 of 3 bonuses have a reference photo.');
  await page.check('#needs-only');
  assert.equal(await page.locator('#bonuses tbody tr').count(), 2);
  await page.uncheck('#needs-only');

  // Replace a reference photo
  const oldRef = rows("select ref_photo_path p from bonuses where code = 'BRDG'")[0].p;
  await page.click('[data-edit-bonus="BRDG"]');
  assert.equal(await edit.locator('#f-code').getAttribute('readonly'), '');
  await edit.locator('#f-photo').setInputFiles(photo('ref.png', PNG2));
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  const newRef = rows("select ref_photo_path p from bonuses where code = 'BRDG'")[0].p;
  assert.notEqual(newRef, oldRef);
  assert.match(newRef, /^bonus\/BRDG\/[0-9a-f-]{36}\.jpg$/);

  // Add one; the code is checked first
  await page.click('[data-add="bonus"]');
  await edit.locator('#f-code').fill('ab12');
  await edit.locator('#f-points').fill('5');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('"AB12" is not 4 letters').waitFor();
  await edit.locator('#f-code').fill('new1');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(rows("select code, points, name from bonuses where code = 'NEW1'"), [{ code: 'NEW1', points: 5, name: null }]);

  // A bonus with claims cannot be deleted; the message says why
  await page.click('[data-del-bonus="LAKE"]');
  await page.locator('#bonuses-msg', { hasText: 'Bonus LAKE has claims, so it cannot be deleted.' }).waitFor();

  // Combo: members typed in any case, commas or spaces
  await page.getByRole('tab', { name: 'Combos', exact: true }).click();
  await page.locator('#combos tbody', { hasText: 'ABCD, BRDG' }).waitFor();
  await page.click('[data-edit-combo="CMB1"]');
  await edit.locator('#f-members').fill('abcd brdg, lake');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(rows("select member_code from combo_members where combo_code = 'CMB1' order by member_code").map((r) => r.member_code),
    ['ABCD', 'BRDG', 'LAKE']);

  // Bonus CSV import
  await page.getByRole('tab', { name: 'Import', exact: true }).click();
  const bad = 'Bonus ID,POINTS\nABCD,100\nAB12,50\nLAKE,lots\n';
  await page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await page.getByText(/"AB12" is not 4 letters/).waitFor();
  assert.ok(await page.getByText(/points "lots"/).isVisible());
  assert.equal(await page.isDisabled('[data-import="bonuses"]'), true);
  const good = 'Bonus ID,POINTS,Name\nABCD,120,Old mill (new)\nNEWB,15,New bonus\n';
  await page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(good) });
  await page.getByText('2 rows look good').waitFor();
  await page.click('[data-import="bonuses"]');
  await page.getByText('Imported 2 bonuses.').waitFor();
  assert.deepEqual(rows("select code, points, name from bonuses where code in ('ABCD', 'NEWB') order by code"),
    [{ code: 'ABCD', points: 120, name: 'Old mill (new)' }, { code: 'NEWB', points: 15, name: 'New bonus' }]);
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
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    out.push({ name, data, crcOk: crc32(data) === crc });
    p += 46 + nlen;
  }
  return out;
}

test('bonuses page: downloads are named by bonus code; the zip holds every photo plus not-included.txt', async () => {
  await setRef('ABCD', PNG);
  await setRef('BRDG', PNG2);
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await page.locator('[data-dl="BRDG"]').waitFor();

  const [zip] = await Promise.all([page.waitForEvent('download'), page.click('#dl-zip')]);
  assert.equal(zip.suggestedFilename(), 'reference-photos.zip');
  const files = readZip(readFileSync(await zip.path()));
  assert.deepEqual(files.map((f) => f.name), ['abcd.png', 'brdg.png', 'not-included.txt']);
  assert.ok(files.every((f) => f.crcOk), 'checksums match');
  assert.ok(files[0].data.equals(PNG));
  assert.ok(files[1].data.equals(PNG2));
  assert.match(files[2].data.toString(), /No reference photo yet:\r\nLAKE Lake view/);
  assert.doesNotMatch(files[2].data.toString(), /CMB1|LATE/, 'combos and penalties need no photo');
  await page.getByText('Zipped 2 photos. 1 bonus has no photo yet (listed in not-included.txt).').waitFor();

  const [one] = await Promise.all([page.waitForEvent('download'), page.click('[data-dl="BRDG"]')]);
  assert.equal(one.suggestedFilename(), 'brdg.png');
  assert.ok(readFileSync(await one.path()).equals(PNG2));
  assert.equal(await page.locator('[data-dl="LAKE"]').count(), 0, 'no download without a photo');
  assert.deepEqual(errors, []);
});

test('bonuses page: a photo that fails to download is listed, the rest are still zipped', async () => {
  await setRef('ABCD', PNG);
  await setRef('BRDG', PNG2);
  const { page, errors } = await newPage({ as: ADMIN });
  await page.route('**/photos/ref/bonus/BRDG/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Photo not found."}' }));
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await page.locator('[data-dl="BRDG"]').waitFor();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.click('#dl-zip')]);
  const files = readZip(readFileSync(await zip.path()));
  assert.deepEqual(files.map((f) => f.name), ['abcd.png', 'not-included.txt']);
  assert.match(files[1].data.toString(), /Could not download:\r\nBRDG/);
  await page.locator('#bonuses-msg', { hasText: 'Could not download: BRDG.' }).waitFor();
  assert.deepEqual(errors, []);
});

test('bonuses page: the bonuses and combos lists fold away; the count follows the photo filter', async () => {
  await setRef('BRDG');
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  const fold = page.locator('[data-fold="bonuses_fold_bonuses"]');
  await fold.locator('.fold-count', { hasText: '5 bonuses' }).waitFor();
  await page.check('#needs-only');
  assert.equal(await fold.locator('.fold-count').textContent(), '2 of 5 bonuses');
  await page.uncheck('#needs-only');

  await fold.locator('summary').click();
  assert.equal(await page.isVisible('#bonuses table'), false);
  await page.getByRole('tab', { name: 'Combos', exact: true }).click();
  assert.equal(await page.textContent('[data-fold="bonuses_fold_combos"] .fold-count'), '1 combo');
  assert.equal(await page.isVisible('#combos table'), true);
  await page.reload();
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  await fold.locator('.fold-count', { hasText: '5 bonuses' }).waitFor();
  assert.equal(await fold.evaluate((d) => d.open), false, 'remembered');
  await fold.locator('summary').click();
  assert.equal(await page.isVisible('#bonuses table'), true);
  assert.deepEqual(errors, []);
});

test('bonuses page: switching the approved photo puts the old one back in the pool', async () => {
  await addOlive();
  const a = await scoutClaim('ABCD');
  const b = await scoutClaim('ABCD', { as: OLIVE, png: PNG2 });
  await decideCand(a, true);
  const { page, errors, dialogs } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.locator(`[data-candidate="${b}"]`).waitFor();
  assert.equal(await page.locator(`[data-candidate="${a}"]`).count(), 0, 'the approved photo is the current reference photo');
  assert.match(await page.textContent('#review .review-group'), /Has a reference photo/);
  await page.locator(`[data-candidate="${b}"]`).getByRole('button', { name: 'Approve' }).click();
  await page.getByText('Approved the photo for ABCD.').waitFor();
  assert.match(dialogs.join('\n'), /Replace the current reference photo for ABCD\?/);
  await page.locator(`[data-candidate="${a}"]`).waitFor();
  assert.deepEqual(rows(`select id, status from ref_candidates order by status, id`).map((r) => [r.id === a ? 'a' : 'b', r.status]),
    [['b', 'approved'], ['a', 'pending']]);
  assert.match(await page.textContent('#tabs'), /Photos to review \(1\)/);
  assert.deepEqual(errors, []);
});

test('bonuses page: bulk upload matches files by bonus code and puts them in the pool, none approved', async () => {
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Import', exact: true }).click();
  await page.setInputFiles('#bulk-files', [
    photo('abcd-1.png'), photo('ABCD 2.png', PNG2), photo('LAKE.png'), photo('late.png'), photo('NOPE.png'), photo('x.png'),
  ]);
  await page.getByText('3 of 6 photos match a bonus. Click Send to the pool.').waitFor();
  const list = await page.textContent('#bulk-list');
  assert.match(list, /late\.png -> Skipped bonus LATE does not need a reference photo/);
  assert.match(list, /NOPE\.png -> Skipped there is no bonus NOPE/);
  assert.match(list, /x\.png -> Skipped the name does not start with a bonus code/);
  await page.click('#bulk-send');
  await page.getByText('Sent 3 photos to the pool.').waitFor();
  const cands = rows('select bonus_code, status, submitted_by, note from ref_candidates order by note');
  assert.deepEqual(cands, [
    { bonus_code: 'ABCD', status: 'pending', submitted_by: ADMIN, note: 'File ABCD 2.png' },
    { bonus_code: 'LAKE', status: 'pending', submitted_by: ADMIN, note: 'File LAKE.png' },
    { bonus_code: 'ABCD', status: 'pending', submitted_by: ADMIN, note: 'File abcd-1.png' },
  ]);
  assert.equal(rows('select count(*) n from bonuses where ref_photo_path is not null')[0].n, 0, 'none approved by itself');
  assert.match(await page.textContent('#tabs'), /Photos to review \(3\)/);

  // A full pool refuses the rest, and says so per file
  sql('update settings set max_ref_photos = 2');
  await page.setInputFiles('#bulk-files', [photo('ABCD-3.png')]);
  await page.click('#bulk-send');
  await page.getByText('Sent 0 photos to the pool. 1 could not be sent (listed below).').waitFor();
  assert.match(await page.textContent('#bulk-list'), /ABCD-3\.png: Bonus ABCD already has 2 photos, the most allowed/);
  assert.deepEqual(errors, []);
});

test('bonuses page: location in the table, the edit dialog and the CSV import (blank cells keep values)', async () => {
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/bonuses.html');
  await page.getByRole('tab', { name: 'Bonuses', exact: true }).click();
  const rowOf = (code) => page.locator('#bonuses tbody tr', { has: page.locator(`[data-edit-bonus="${code}"]`) });
  await rowOf('ABCD').waitFor();
  assert.match(await rowOf('ABCD').textContent(), /Open in Maps 44\.2601, -72\.5754/);
  assert.match(await rowOf('LAKE').textContent(), /none/);

  const edit = page.locator('#edit');
  await page.click('[data-edit-bonus="LAKE"]');
  await edit.locator('#f-lat').fill('44.5');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('Enter both latitude and longitude, or neither.').waitFor();
  await edit.locator('#f-lon').fill('-72.1');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual(rows("select lat, lon from bonuses where code = 'LAKE'"), [{ lat: 44.5, lon: -72.1 }]);

  await page.getByRole('tab', { name: 'Import', exact: true }).click();
  assert.match(await page.textContent('#import'), /Columns: bonus id, points, name, description, latitude, longitude/);
  const bad = 'Bonus ID,POINTS,Name,Description,Latitude,Longitude\nABCD,100,,,95,1\nBRDG,150,,,44,\n';
  await page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await page.getByText('Row 2: latitude "95" is not from -90 to 90, like 31.99015 or N31 59.409').waitFor();
  assert.ok(await page.getByText(/Row 3: enter both latitude and longitude, or neither/).isVisible());
  // Degrees and minutes as a GPS unit writes them (N44 18.000 = 44.3, W072 42.000 = -72.7)
  const good = 'Bonus ID,POINTS,Name,Description,Latitude,Longitude\nABCD,110,,,,\n'
    + 'BRDG,150,Bridge,,N44\u00b0 18.000\',W072\u00b0 42.000\'\n';
  await page.setInputFiles('[data-kind="bonuses"]', { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from(good) });
  await page.getByText('2 rows look good').waitFor();
  await page.click('[data-import="bonuses"]');
  await page.getByText('Imported 2 bonuses.').waitFor();
  assert.deepEqual(rows("select code, points, name, description, lat, lon from bonuses where code in ('ABCD', 'BRDG') order by code"), [
    { code: 'ABCD', points: 110, name: 'Old mill', description: 'Photo of the mill wheel with your flag.', lat: 44.2601, lon: -72.5754 },
    { code: 'BRDG', points: 150, name: 'Bridge', description: 'Bridge sign in the photo.', lat: 44.3, lon: -72.7 },
  ]);
  assert.deepEqual(errors, []);
});
