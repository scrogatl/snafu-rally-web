// SPDX-License-Identifier: GPL-3.0-or-later
// Scorer, activity and admin pages in the browser (SPEC 8.2 tests 9-17), against the real Worker.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  useServer, reset, newPage, api, rows, riderClaim, decide, navLinks,
  TOKEN1, TOKEN2, ADMIN, SCORER, STRANGER, PNG, PNG2,
} from './harness.mjs';

useServer();
beforeEach(reset);

const claim = (id) => rows(`select * from claims where id = '${id}'`)[0];
const isDecide = (r) => r.method === 'POST' && /\/api\/staff\/claims\/[^/]+\/decide$/.test(r.url);

test('smoke: scorer: pending claim with photo; deny needs a reason; approve calls the route; no Admin link', async () => {
  const id = await riderClaim(TOKEN1, 'ABCD', { note: 'sign was behind a tree' });
  const { page, errors, requests } = await newPage({ as: SCORER });
  await page.goto('/staff/scorer.html');
  await page.locator('.claim').waitFor();
  assert.match(await page.locator('.claim').textContent(), /Rider 1 - Ada Rider/);
  assert.equal(await page.textContent('#pending-count'), '(1)');
  assert.deepEqual(await navLinks(page), ['Review', 'Activity', 'Leader board'], 'no Admin link for a scorer');
  assert.ok(await page.getByText('Note: sign was behind a tree').isVisible());
  assert.match(await page.getAttribute('.claim img', 'src'), /^\/api\/staff\/photo\?path=claims%2Fr\d+%2F/);
  await page.waitForFunction(() => document.querySelector('.claim img').naturalWidth > 0);

  await page.getByRole('button', { name: 'Deny' }).click();
  await page.getByText('Enter a reason to deny.').waitFor();
  assert.equal(requests.filter(isDecide).length, 0);

  await page.getByRole('button', { name: 'Approve' }).click();
  await page.locator('#body').getByText('Nothing waiting. Nice.').waitFor();
  assert.equal(claim(id).status, 'approved');
  assert.equal(claim(id).decided_by, SCORER);
  assert.deepEqual(errors, []);
});

test('scorer: table view sortable, decides from the row, remembered', async () => {
  const c1 = await riderClaim(TOKEN1, 'ABCD');
  const c2 = await riderClaim(TOKEN2, 'LAKE');
  const c3 = await riderClaim(TOKEN1, 'BRDG', { note: 'blurry sign', png: PNG2 });
  const { page, errors } = await newPage({ as: SCORER });
  const ids = () => page.$$eval('#table-pending tbody [data-act="approved"]', (els) => els.map((e) => e.dataset.id));
  await page.goto('/staff/scorer.html');
  await page.locator('.claim').first().waitFor();
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await page.locator('#table-pending [data-act="approved"]').first().waitFor();
  assert.equal(await page.locator('.claim').count(), 0, 'cards are gone in table view');
  assert.deepEqual(await ids(), [c1, c2, c3], 'oldest first by default');
  assert.equal(await page.locator('#table-pending img.thumb').count(), 3);
  assert.ok(await page.getByRole('cell', { name: 'blurry sign' }).isVisible());

  await page.getByRole('button', { name: 'Points' }).click();   // first click: highest first
  assert.deepEqual(await ids(), [c2, c3, c1]);
  assert.equal(await page.getAttribute('th:has(button[data-sort="points"])', 'aria-sort'), 'descending');
  await page.getByRole('button', { name: 'Rider', exact: true }).click();
  assert.deepEqual(await ids(), [c1, c3, c2]);

  const row = page.locator('#table-pending tr', { has: page.locator(`[data-id="${c2}"]`) });
  await row.getByRole('button', { name: 'Deny' }).click();
  await page.getByText('Enter a reason to deny.').waitFor();
  await row.getByRole('textbox').fill('wrong lake');
  await row.getByRole('button', { name: 'Deny' }).click();
  await page.locator(`#table-pending [data-act="approved"][data-id="${c2}"]`).waitFor({ state: 'detached' });
  assert.equal(claim(c2).status, 'denied');
  assert.equal(claim(c2).reason, 'wrong lake');

  await page.reload();
  await page.locator('#table-pending [data-act="approved"]').first().waitFor();
  assert.deepEqual(await ids(), [c1, c3], 'view and sort are remembered');
  assert.deepEqual(errors, []);
});

test('scorer: claim dialog shows the submitted and reference photos and decides from there', async () => {
  await api('/api/staff/admin/bonuses/ABCD/photo', { as: ADMIN, method: 'PUT', raw: PNG });
  const c1 = await riderClaim(TOKEN1, 'ABCD');
  await riderClaim(TOKEN1, 'BRDG');
  const { page, errors } = await newPage({ as: SCORER });
  await page.goto('/staff/scorer.html');
  await page.locator('.claim').nth(1).waitFor();

  const dlg = page.locator('#claim-dlg');
  await page.locator('.claim', { hasText: 'BRDG' }).locator('img').click();
  await dlg.waitFor();
  assert.ok(await dlg.getByText('No reference photo for this bonus').isVisible());
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'hidden' });

  await page.locator('.claim', { hasText: 'ABCD' }).getByRole('button', { name: /ABCD/ }).click();
  assert.match(await dlg.getByRole('img', { name: 'Submitted photo for ABCD' }).getAttribute('src'), /^\/api\/staff\/photo\?path=/);
  assert.match(await dlg.getByRole('img', { name: 'Reference photo for ABCD' }).getAttribute('src'), /^\/photos\/ref\/bonus\/ABCD\//);
  await page.waitForFunction(() => [...document.querySelectorAll('#claim-dlg img')].every((i) => i.naturalWidth > 0));

  await dlg.getByRole('button', { name: 'Deny' }).click();
  await dlg.getByText('Enter a reason to deny.').waitFor();
  await dlg.getByRole('textbox').fill('not the mill');
  await dlg.getByRole('button', { name: 'Deny' }).click();
  await dlg.waitFor({ state: 'hidden' });
  assert.equal(claim(c1).status, 'denied');
  assert.equal(claim(c1).reason, 'not the mill');
  assert.deepEqual(errors, []);
});

test('scorer: printable rider summary (order sent, score, check boxes, combo row, print, remembered)', async () => {
  await decide(await riderClaim(TOKEN1, 'ABCD'), 'approved');
  await decide(await riderClaim(TOKEN1, 'BRDG'), 'denied', 'blurry');
  await decide(await riderClaim(TOKEN1, 'BRDG', { png: PNG2 }), 'approved');
  const { page, errors } = await newPage({ as: SCORER });
  await page.goto('/staff/scorer.html');
  await page.getByRole('button', { name: 'Rider summary' }).click();
  await page.getByText('Pick a rider to see').waitFor();
  assert.equal(await page.isDisabled('#sum-print'), true);
  await page.selectOption('#sum-rider', '1');
  await page.locator('.summary-sheet').getByText('Ada Rider').waitFor();

  const cells = await page.$$eval('table.summary tbody tr', (trs) => trs.map((tr) =>
    [...tr.cells].slice(1).map((td) => td.innerText.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(cells.map((r) => [r[0], r[2], r[3], r[4]]), [
    ['1', 'ABCD Old mill', '100', 'Approved'],
    ['2', 'BRDG Covered bridge', '150', 'Denied blurry'],
    ['3', 'BRDG Covered bridge', '150', 'Approved'],
    ['4', 'CMB1 Mill and bridge combo', '300', 'Counted (all parts approved)'],
  ]);
  assert.equal(await page.locator('table.summary tbody input[type="checkbox"]').count(), 4);
  assert.equal(await page.locator('.summary-score .score-total').textContent(), '550');
  assert.match(await page.locator('.summary-total').textContent(), /Approved points 550 = 550/);

  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.isVisible('nav.nav'), false);
  assert.equal(await page.isVisible('#sum-rider'), false);
  assert.equal(await page.isVisible('table.summary'), true);
  await page.emulateMedia({ media: 'screen' });

  await page.reload();
  await page.getByRole('button', { name: 'Rider summary' }).click();
  await page.locator('.summary-sheet').getByText('Ada Rider').waitFor();
  assert.deepEqual(errors, []);
});

test('activity: tiles, claim feed, riders never seen, staff last seen', async () => {
  await api('/api/staff/admin/riders', { as: ADMIN, body: { rider_number: 3, name: 'Cy Rider' } });
  await api('/api/rider/session', { token: TOKEN1 });   // rider 1 opened the link
  await decide(await riderClaim(TOKEN1, 'ABCD'), 'approved');
  await decide(await riderClaim(TOKEN2, 'BRDG'), 'denied', 'wrong bridge');
  await riderClaim(TOKEN1, 'LAKE');

  const { page, errors } = await newPage({ as: SCORER });
  await page.goto('/staff/activity.html');
  await page.locator('#feed table.data tbody tr').nth(4).waitFor();
  assert.equal(await page.textContent('#t-seen'), '1 / 3');
  assert.equal(await page.textContent('#t-claimed'), '2 / 3');
  assert.equal(await page.textContent('#t-pending'), '1');
  assert.equal(await page.textContent('#t-last'), 'just now');
  assert.equal(await page.locator('#feed tbody tr').count(), 5);
  assert.ok(await page.getByRole('cell', { name: 'Rider 1', exact: true }).first().isVisible());
  assert.ok(await page.getByRole('cell', { name: 'wrong bridge' }).isVisible());
  await page.fill('#feed-filter', '2');
  assert.equal(await page.locator('#feed tbody tr').count(), 2);

  await page.getByRole('button', { name: 'Riders', exact: true }).click();
  const nums = () => page.$$eval('#riders tbody tr td:first-child', (els) => els.map((e) => e.textContent));
  assert.deepEqual(await nums(), ['1', '2', '3']);
  assert.equal(await page.locator('#riders tr.attention').count(), 2, 'never-seen riders highlighted');
  await page.getByRole('button', { name: 'Last seen' }).click();   // newest first
  assert.equal((await nums())[0], '1');

  await page.getByRole('button', { name: 'Staff', exact: true }).click();
  assert.ok(await page.getByRole('cell', { name: SCORER }).isVisible());
  assert.ok(await page.getByRole('cell', { name: ADMIN }).isVisible());
  assert.deepEqual(errors, []);
});

test('smoke: staff pages: not-on-list messages; admin page refuses scorers; an expired sign-in stops auto-refresh', async () => {
  const stranger = await newPage({ as: STRANGER });
  await stranger.page.goto('/staff/scorer.html');
  await stranger.page.getByText(`${STRANGER} is not on the scorer list. Ask the organizer to add it.`).waitFor();
  await stranger.page.goto('/staff/activity.html');
  await stranger.page.getByText(`${STRANGER} is not on the scorer list.`).waitFor();
  await stranger.page.goto('/staff/admin.html');
  await stranger.page.getByText(`${STRANGER} is not on the scorer list.`).waitFor();

  const scorer = await newPage({ as: SCORER });
  await scorer.page.goto('/staff/admin.html');
  await scorer.page.getByText('The admin page is for rally admins only').waitFor();
  assert.deepEqual(await navLinks(scorer.page), ['Review', 'Activity', 'Leader board']);
  assert.equal(await scorer.page.locator('#settings').count(), 0);

  // Signed out of the staff pages entirely: the Worker sends the browser to the landing page
  const anon = await newPage();
  await anon.page.goto('/staff/scorer.html');
  await anon.page.locator('#error', { hasText: 'Please sign in to use the staff pages.' }).waitFor();
  assert.equal(new URL(anon.page.url()).pathname, '/');

  // Access answers an expired sign-in with a redirect: the page says so and stops refreshing
  await riderClaim(TOKEN1, 'ABCD');
  const { page, errors, requests } = await newPage({ as: SCORER });
  await page.clock.install();
  await page.goto('/staff/scorer.html');
  await page.locator('.claim').waitFor();
  await page.route('**/api/staff/**', (route) => route.fulfill({
    status: 302, headers: { Location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login' } }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByText('Your sign-in has expired. Reload the page to sign in again.').waitFor();
  const before = requests.filter((r) => r.url.includes('/api/staff/claims')).length;
  await page.clock.runFor(65_000);
  assert.equal(requests.filter((r) => r.url.includes('/api/staff/claims')).length, before, 'no auto-refresh after the sign-in expired');
  assert.deepEqual([...stranger.errors, ...scorer.errors, ...errors], []);
});

test('admin: CSV import validates, then upserts riders with the sheet column names; a bad file is refused whole', async () => {
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/admin.html');
  await page.locator('#riders tbody a').first().waitFor();
  assert.equal(await page.inputValue('#s-name'), 'SNAFU Rally');
  assert.equal(await page.getAttribute('#riders tbody a', 'href'), `http://localhost:8788/rider.html?t=${TOKEN1}`);
  assert.deepEqual(await navLinks(page), ['Review', 'Activity', 'Admin', 'Bonuses', 'Leader board']);

  const bad = 'Rider Number,Name,Email\n1,Ada,\nx,No number,\n';
  await page.setInputFiles('[data-kind="riders"]', { name: 'riders.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await page.getByText('Row 3: rider number "x" is not a whole number').waitFor();
  assert.equal(await page.isDisabled('[data-import="riders"]'), true);

  const csv = 'Rider Number,Name,Email\n1,Ada Q Rider,ADA@example.com\n7,Bob Jones,\n\n';
  await page.setInputFiles('[data-kind="riders"]', { name: 'riders.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByText('2 rows look good').waitFor();
  await page.click('[data-import="riders"]');
  await page.getByText('Imported 2 riders.').waitFor();
  const r = rows('select rider_number, name, email, token from riders order by rider_number');
  assert.deepEqual(r.map((x) => [x.rider_number, x.name, x.email]), [[1, 'Ada Q Rider', 'ada@example.com'], [2, 'Bo Rider', null], [7, 'Bob Jones', null]]);
  assert.equal(r[0].token, TOKEN1, 'the rider link stays the same');
  await page.locator('#riders tbody tr', { hasText: 'Bob Jones' }).waitFor();

  // Sent anyway (bypassing the page): the server checks every row and imports none
  const status = await page.evaluate(async () => (await fetch('/api/staff/admin/import/riders', {
    method: 'POST', headers: { 'X-Rally': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: [{ rider_number: 8, name: 'Good' }, { rider_number: 'x', name: '' }] }) })).status);
  assert.equal(status, 400);
  assert.equal(rows('select count(*) n from riders')[0].n, 3, 'nothing imported');
  assert.deepEqual(errors, []);
});

test('admin: edit riders and scouters, new link, delete all', async () => {
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/admin.html');
  await page.locator('#scouters tbody', { hasText: 'Sam Scout' }).waitFor();
  const edit = page.locator('#edit');

  // Rider: edit the name
  const ada = rows('select id from riders where rider_number = 1')[0].id;
  await page.click(`[data-edit-rider="${ada}"]`);
  await edit.locator('#f-name').fill('Ada Q Rider');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  await page.locator('#riders tbody', { hasText: 'Ada Q Rider' }).waitFor();
  assert.equal(rows('select name from riders where rider_number = 1')[0].name, 'Ada Q Rider');

  // New link: the old one stops working
  await page.click('[data-newlink="2"]');
  await page.getByText('Rider 2 has a new link.').waitFor();
  const token2 = rows('select token from riders where rider_number = 2')[0].token;
  assert.notEqual(token2, TOKEN2);
  await assert.rejects(api('/api/rider/session', { token: TOKEN2 }), /401/);

  // Scouters: list with "never"; add (lower-cased); duplicate explained; rename; remove
  assert.match(await page.locator('#scouters tbody tr').first().textContent(), /scout@example\.com.*never/s);
  await page.click('[data-add="scouter"]');
  await edit.locator('#f-email').fill('Scout@Example.com');
  await edit.locator('#f-name').fill('Sam Again');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('scout@example.com is already used.').waitFor();
  await edit.locator('#f-email').fill('Nia.New@Example.com');
  await edit.locator('#f-name').fill('Nia New');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.waitFor({ state: 'hidden' });
  await page.locator('#scouters tbody', { hasText: 'nia.new@example.com' }).waitFor();
  await page.click('[data-edit-scouter="nia.new@example.com"]');
  assert.equal(await edit.locator('#f-email').getAttribute('readonly'), '');
  await edit.locator('#f-name').fill('Nia Renamed');
  await edit.getByRole('button', { name: 'Save' }).click();
  await page.locator('#scouters tbody', { hasText: 'Nia Renamed' }).waitFor();
  await page.click('[data-del-scouter="scout@example.com"]');
  await page.getByText('Removed scouter scout@example.com.').waitFor();
  assert.deepEqual(rows('select email, name from scouters'), [{ email: 'nia.new@example.com', name: 'Nia Renamed' }]);

  // Delete all riders: needs the phrase
  await page.selectOption('#del-what', 'riders');
  assert.equal(await page.getAttribute('#del-confirm', 'placeholder'), 'Type DELETE ALL RIDERS');
  await page.fill('#del-confirm', 'delete all riders');
  await page.getByRole('button', { name: 'Delete all riders' }).click();
  await page.getByText('Type DELETE ALL RIDERS to confirm.').waitFor();
  await page.fill('#del-confirm', 'DELETE ALL RIDERS');
  await page.getByRole('button', { name: 'Delete all riders' }).click();
  await page.getByText('Deleted 2 riders.').waitFor();
  assert.equal(rows('select count(*) n from riders')[0].n, 0);
  await page.getByText('No riders yet. Import or add them.').waitFor();
  assert.deepEqual(errors, []);
});

test('admin: rider page flags load and save', async () => {
  await api('/api/staff/settings', { as: ADMIN, method: 'PUT', body: {
    event_name: 'Spring Rally', max_attempts: 4, claims_open: true, rider_sees_score: true, rider_sees_status: false } });
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/admin.html');
  await page.waitForFunction(() => document.querySelector('#s-name')?.value === 'Spring Rally');
  assert.equal(await page.inputValue('#s-max'), '4');
  assert.equal(await page.isChecked('#s-open'), true);
  assert.equal(await page.isChecked('#s-score'), true);
  assert.equal(await page.isChecked('#s-status'), false);
  assert.equal(await page.inputValue('#s-photos'), '5');
  assert.equal(await page.isChecked('#s-board'), true);
  await page.uncheck('#s-score');
  await page.fill('#s-photos', '8');
  await page.uncheck('#s-board');
  await page.check('#s-status');
  await page.uncheck('#s-open');
  await page.locator('#settings').getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();
  assert.deepEqual(rows('select claims_open, rider_sees_score, rider_sees_status, max_ref_photos, public_leaderboard from settings')[0],
    { claims_open: 0, rider_sees_score: 0, rider_sees_status: 1, max_ref_photos: 8, public_leaderboard: 0 });

  await page.fill('#s-max', '11');
  await page.locator('#settings').getByRole('button', { name: 'Save' }).click();
  assert.equal(await page.$eval('#s-max', (el) => el.validity.valid), false, 'the page checks the range too');
  await page.evaluate(() => { document.querySelector('#s-max').removeAttribute('max'); });
  await page.locator('#settings').getByRole('button', { name: 'Save' }).click();
  await page.getByText('Attempts allowed must be a whole number from 1 to 10.').waitFor();
  assert.deepEqual(errors, []);
});

test('admin: the riders and scouters lists fold away with a count, and stay folded after a reload', async () => {
  const { page, errors } = await newPage({ as: ADMIN });
  await page.goto('/staff/admin.html');
  const riders = page.locator('[data-fold="admin_fold_riders"]');
  await riders.locator('.fold-count', { hasText: '2 riders' }).waitFor();
  assert.equal(await page.textContent('[data-fold="admin_fold_scouters"] .fold-count'), '1 scouter');
  assert.equal(await page.isVisible('#riders table'), true, 'open the first time');

  await riders.locator('summary').click();
  assert.equal(await page.isVisible('#riders table'), false);
  assert.equal(await page.isVisible('[data-add="rider"]'), true, 'the buttons stay visible');
  await page.reload();
  await riders.locator('.fold-count', { hasText: '2 riders' }).waitFor();
  assert.equal(await riders.evaluate((d) => d.open), false, 'remembered');
  assert.equal(await page.isVisible('#scouters table'), true, 'each list on its own');

  // Adding a rider while folded updates the count
  await page.click('[data-add="rider"]');
  await page.locator('#edit #f-number').fill('3');
  await page.locator('#edit #f-name').fill('Cy Rider');
  await page.locator('#edit').getByRole('button', { name: 'Save' }).click();
  await riders.locator('.fold-count', { hasText: '3 riders' }).waitFor();
  await riders.locator('summary').click();
  await page.locator('#riders tbody tr', { hasText: 'Cy Rider' }).waitFor();
  assert.deepEqual(errors, []);
});

test('admin: scorers card adds, promotes and removes scorers; the last admin is kept; removing yourself signs you out of the pages', async () => {
  const { page, errors, dialogs } = await newPage({ as: ADMIN });
  await page.goto('/staff/admin.html');
  const fold = page.locator('[data-fold="admin_fold_scorers"]');
  await fold.locator('.fold-count', { hasText: '2 scorers' }).waitFor();
  const table = async () => page.$$eval('#scorers tbody tr', (trs) => trs.map((t) => [...t.cells].slice(0, 2).map((c) => c.textContent.trim())));
  assert.deepEqual(await table(), [[`${ADMIN} (you)`, 'Admin'], [SCORER, 'Scorer']]);

  // Add a scorer, then an admin
  const edit = page.locator('#edit');
  await page.click('[data-add="scorer"]');
  await edit.locator('#f-email').fill('Nia.New@Example.com');
  await edit.getByRole('button', { name: 'Save' }).click();
  await fold.locator('.fold-count', { hasText: '3 scorers' }).waitFor();
  await page.click('[data-add="scorer"]');
  await edit.locator('#f-email').fill('nia.new@example.com');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByText('nia.new@example.com is already on the scorer list.').waitFor();
  await edit.locator('#f-email').fill('boss@example.com');
  await edit.locator('#f-admin').check();
  await edit.getByRole('button', { name: 'Save' }).click();
  await fold.locator('.fold-count', { hasText: '4 scorers' }).waitFor();
  assert.deepEqual(rows('select email, is_admin from scorers order by email'), [
    { email: ADMIN, is_admin: 1 }, { email: 'boss@example.com', is_admin: 1 },
    { email: 'nia.new@example.com', is_admin: 0 }, { email: SCORER, is_admin: 0 }]);

  // Promote, demote, remove
  await page.click(`[data-role-scorer="${SCORER}"]`);
  await page.locator('#scorers-msg', { hasText: `${SCORER} is now an admin.` }).waitFor();
  assert.match(dialogs.at(-1), /Make scorer@example\.com an admin\?/);
  await page.click(`[data-role-scorer="${SCORER}"]`);
  await page.locator('#scorers-msg', { hasText: `${SCORER} is now a scorer only.` }).waitFor();
  await page.click('[data-del-scorer="nia.new@example.com"]');
  await page.locator('#scorers-msg', { hasText: 'Removed nia.new@example.com.' }).waitFor();

  // The other admin goes; then I am the last admin and the server refuses
  await page.click('[data-del-scorer="boss@example.com"]');
  await page.locator('#scorers-msg', { hasText: 'Removed boss@example.com.' }).waitFor();
  await page.click(`[data-del-scorer="${ADMIN}"]`);
  await page.locator('#scorers-msg', { hasText: 'You cannot remove the last admin. Make someone else an admin first.' }).waitFor();
  assert.match(dialogs.at(-1), /Remove yourself from the scorer list\?/);
  await page.click(`[data-role-scorer="${ADMIN}"]`);
  await page.locator('#scorers-msg', { hasText: 'You cannot take admin away from the last admin.' }).waitFor();

  // With another admin, I can make myself a scorer only: the page reloads without the admin tools
  await api('/api/staff/admin/scorers', { as: ADMIN, body: { email: 'boss@example.com', is_admin: true } });
  await page.reload();
  await page.locator(`[data-role-scorer="${ADMIN}"]`).click();
  await page.getByText('The admin page is for rally admins only').waitFor();
  assert.match(dialogs.at(-1), /Make yourself a scorer only\?/);
  assert.deepEqual(rows(`select is_admin from scorers where email = '${ADMIN}'`), [{ is_admin: 0 }]);
  assert.deepEqual(errors, []);
});
