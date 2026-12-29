// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for admin.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, api, errorText, showMessage, currentStaff, notOnList, navBar, wireSignOut,
         sortableTable, foldList } from '../lib.js';
import { importHtml, wireImport, saveError, openEditor, ago } from './setup.js';
const app = $('#app');

async function start() {
  let who;
  try { who = await currentStaff(); } catch (e) { app.innerHTML = `<div class="msg error">${esc(errorText(e))}</div>`; return; }
  if (!who.isAdmin) {
    app.innerHTML = navBar('admin.html', who);
    notOnList(app, who.isScorer
      ? 'The admin page is for rally admins only. You can review claims on the Review page.'
      : `${who.email} is not on the scorer list.`);
    wireSignOut();
    return;
  }

  me = who.email;
  app.innerHTML = `${navBar('admin.html', who)}
    <h1>Admin</h1>
    <p class="muted">Bonuses, combos, their import and scouter photos are on the <a href="bonuses.html">Bonuses</a> page.</p>
    <div class="card"><h2>Event</h2>
      <form id="settings" class="stack">
        <label class="stack"><span>Event name</span><input type="text" id="s-name" required></label>
        <label class="stack"><span>Attempts allowed per bonus</span><input type="number" id="s-max" min="1" max="10" required></label>
        <label class="stack"><span>Photos per bonus (scouter photo pool)</span><input type="number" id="s-photos" min="1" max="20" required>
          <span class="muted">The most photos one bonus can hold for you to choose from: waiting plus the approved one. Rejected photos do not count.</span></label>
        <label class="row"><input type="checkbox" id="s-open" style="min-height:0;width:auto"> <span>Claims open</span></label>
        <label class="row"><input type="checkbox" id="s-board" style="min-height:0;width:auto">
          <span>Public leader board (off: only scorers and admins see it, on the staff pages)</span></label>
        <fieldset class="stack plain"><legend>Rider page shows</legend>
          <label class="row"><input type="checkbox" id="s-score" style="min-height:0;width:auto"> <span>Score (the rider's own score)</span></label>
          <label class="row"><input type="checkbox" id="s-status" style="min-height:0;width:auto">
            <span>Approved / denied and deny reasons (off: every submission shows as "Received")</span></label>
        </fieldset>
        <button type="submit">Save</button>
      </form><div id="s-msg" class="msg" hidden></div></div>

    <div class="card" id="import"><h2>Import riders from CSV</h2>
      <p class="muted">Export the Google Sheets tab with File &gt; Download &gt; CSV. Riders are added or updated
        (rider links stay the same).</p>
      ${importHtml(['riders'])}
    </div>

    <div class="card"><h2>Riders</h2>
      <p class="muted">Each rider opens their own link. Send it by text or email, or print it as a QR code in the rider packet.
        "New link" makes the old one stop working.</p>
      <div class="row"><button type="button" data-add="rider">Add rider</button>
        <button type="button" id="dl-links" class="secondary">Download links as CSV</button></div>
      <div id="riders-msg" class="msg" hidden></div>
      <details class="fold" data-fold="admin_fold_riders"><summary><span class="fold-count"></span></summary>
        <div id="riders"></div>
      </details>
    </div>

    <div class="card"><h2>Scorers and admins</h2>
      <p class="muted">Scorers review claims. Admins can also use the Admin and Bonuses pages. They sign in with a
        one-time code sent to their email. The last admin cannot be removed or made a scorer only.</p>
      <div class="row"><button type="button" data-add="scorer">Add scorer</button></div>
      <div id="scorers-msg" class="msg" hidden></div>
      <details class="fold" data-fold="admin_fold_scorers"><summary><span class="fold-count"></span></summary>
        <div id="scorers"></div>
      </details>
    </div>

    <div class="card"><h2>Scouters</h2>
      <p class="muted">Scouters visit the bonus locations before the rally and send reference photos for you to approve
        on the Bonuses page. They sign in with a one-time code sent to their email on the phone they will use, and see only the Scout page.</p>
      <div class="row"><button type="button" data-add="scouter">Add scouter</button></div>
      <div id="scouters-msg" class="msg" hidden></div>
      <details class="fold" data-fold="admin_fold_scouters"><summary><span class="fold-count"></span></summary>
        <div id="scouters"></div>
      </details>
    </div>

    <div class="card"><h2>Delete</h2>
      <p class="muted">For testing, or to start a new event. This cannot be undone. Photo files stay in storage.</p>
      <div class="row">
        <select id="del-what" class="grow">
          ${Object.entries(DELETES).map(([k, d]) => `<option value="${k}">${esc(d.label)}</option>`).join('')}
        </select>
      </div>
      <p class="muted" id="del-help"></p>
      <div class="row"><input type="text" id="del-confirm" class="grow">
        <button type="button" class="danger" id="del-btn">Delete</button></div>
      <div id="del-msg" class="msg" hidden></div>
    </div>`;
  wireSignOut();
  makeTables();
  // Handlers go on before the first load: a tap while the page loads must not be lost.
  $('#settings').addEventListener('submit', saveSettings);
  wireImport($('#import'), loadAll);
  $('#dl-links').addEventListener('click', downloadLinks);
  app.addEventListener('click', onListClick);
  $('#del-what').addEventListener('change', showDeleteHelp);
  $('#del-btn').addEventListener('click', deleteAll);
  showDeleteHelp();
  await loadSettings();
  await loadAll();
}

let settingsLoaded = false;   // never save the empty form over the real settings

async function loadSettings() {
  let data;
  try { data = await api('/api/staff/settings'); } catch (e) { showMessage($('#s-msg'), saveError(e), 'error'); return; }
  $('#s-name').value = data.event_name; $('#s-max').value = data.max_attempts; $('#s-open').checked = data.claims_open;
  $('#s-score').checked = data.rider_sees_score !== false; $('#s-status').checked = data.rider_sees_status !== false;
  $('#s-photos').value = data.max_ref_photos; $('#s-board').checked = data.public_leaderboard !== false;
  settingsLoaded = true;
}

async function saveSettings(ev) {
  ev.preventDefault();
  if (!settingsLoaded) return;
  try {
    await api('/api/staff/settings', {
      method: 'PUT',
      body: {
        event_name: $('#s-name').value.trim(), max_attempts: Number($('#s-max').value), claims_open: $('#s-open').checked,
        rider_sees_score: $('#s-score').checked, rider_sees_status: $('#s-status').checked,
        max_ref_photos: Number($('#s-photos').value), public_leaderboard: $('#s-board').checked,
      },
    });
    showMessage($('#s-msg'), 'Saved.', 'ok');
  } catch (e) { showMessage($('#s-msg'), saveError(e), 'error'); }
}

// ---- Riders and scouters: lists ----
let riders = [];
let scouters = [];
let scorers = [];
let me = '';
const tables = {};
const linkFor = (t) => new URL(`/rider.html?t=${t}`, location.origin).href;

const folds = {};
function makeTables() {
  folds.riders = foldList($('[data-fold="admin_fold_riders"]'));
  folds.scouters = foldList($('[data-fold="admin_fold_scouters"]'));
  folds.scorers = foldList($('[data-fold="admin_fold_scorers"]'));
  const btn = (attrs, label, cls = 'link') => `<button type="button" class="${cls}" ${attrs}>${label}</button>`;
  tables.riders = sortableTable($('#riders'), [
    { key: 'rider_number', label: '#', num: true },
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email' },
    { key: 'link', label: 'Link', nosort: true, cell: (r) => `<a href="${esc(linkFor(r.token))}" target="_blank" rel="noopener">open</a>` },
    { key: 'actions', label: '', nosort: true, cell: (r) => `<div class="row-actions">
        ${btn(`data-edit-rider="${esc(r.id)}"`, 'Edit')}${btn(`data-newlink="${esc(r.rider_number)}"`, 'New link')}
        ${btn(`data-del-rider="${esc(r.id)}"`, 'Delete')}</div>` },
  ], { sort: { key: 'rider_number', dir: 'asc' }, store: 'admin_sort_riders', empty: 'No riders yet. Import or add them.' });

  tables.scouters = sortableTable($('#scouters'), [
    { key: 'email', label: 'Email' },
    { key: 'name', label: 'Name' },
    { key: 'last_seen_at', label: 'Last seen', desc: true, value: (s) => (s.last_seen_at ? new Date(s.last_seen_at).getTime() : null),
      cell: (s) => esc(ago(s.last_seen_at)) },
    { key: 'sent', label: 'Photos sent', num: true, desc: true, value: (s) => Number(s.sent) },
    { key: 'approved', label: 'Approved', num: true, desc: true, value: (s) => Number(s.approved) },
    { key: 'actions', label: '', nosort: true, cell: (s) => `<div class="row-actions">
        ${btn(`data-edit-scouter="${esc(s.email)}"`, 'Edit')}${btn(`data-del-scouter="${esc(s.email)}"`, 'Delete')}</div>` },
  ], { sort: { key: 'name', dir: 'asc' }, store: 'admin_sort_scouters', empty: 'No scouters yet.' });

  tables.scorers = sortableTable($('#scorers'), [
    { key: 'email', label: 'Email', cell: (s) => `${esc(s.email)}${s.email === me ? ' <span class="muted">(you)</span>' : ''}` },
    { key: 'is_admin', label: 'Role', value: (s) => (s.is_admin ? 'Admin' : 'Scorer') },
    { key: 'last_seen_at', label: 'Last seen', desc: true, value: (s) => (s.last_seen_at ? new Date(s.last_seen_at).getTime() : null),
      cell: (s) => esc(ago(s.last_seen_at)) },
    { key: 'actions', label: '', nosort: true, cell: (s) => `<div class="row-actions">
        ${btn(`data-role-scorer="${esc(s.email)}"`, s.is_admin ? 'Make scorer only' : 'Make admin')}
        ${btn(`data-del-scorer="${esc(s.email)}"`, 'Remove')}</div>` },
  ], { sort: { key: 'is_admin', dir: 'asc' }, store: 'admin_sort_scorers', empty: 'No scorers yet.' });
}

async function loadAll() {
  const [r, s, sc] = await Promise.allSettled([api('/api/staff/admin/riders'), api('/api/staff/admin/scouters'),
    api('/api/staff/admin/scorers')]);
  for (const [res, el] of [[r, '#riders-msg'], [s, '#scouters-msg'], [sc, '#scorers-msg']]) {
    showMessage($(el), res.status === 'rejected' ? saveError(res.reason) : '', 'error');
  }
  if (r.status === 'fulfilled') riders = r.value;
  if (s.status === 'fulfilled') scouters = s.value;
  if (sc.status === 'fulfilled') scorers = sc.value;
  tables.riders.set(riders);
  tables.scouters.set(scouters);
  folds.riders.count(riders.length, riders.length, 'rider', 'riders');
  folds.scouters.count(scouters.length, scouters.length, 'scouter', 'scouters');
  tables.scorers.set(scorers);
  folds.scorers.count(scorers.length, scorers.length, 'scorer', 'scorers');
}

function downloadLinks() {
  const csv = window.Papa.unparse(riders.map((r) => ({
    'Rider Number': r.rider_number, Name: r.name, Email: r.email || '', Link: linkFor(r.token) })));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'rider-links.csv';
  a.click();
}

async function onListClick(ev) {
  const t = ev.target.closest('button');
  if (!t || !app.contains(t)) return;
  const d = t.dataset;
  if (d.add === 'rider') return editRider(null);
  if (d.add === 'scouter') return editScouter(null);
  if (d.add === 'scorer') return addScorer();
  if (d.roleScorer) {
    const s = scorers.find((x) => x.email === d.roleScorer);
    const toAdmin = !s.is_admin;
    const ask = toAdmin ? `Make ${s.email} an admin? Admins can change everything on the Admin and Bonuses pages.`
      : s.email === me ? 'Make yourself a scorer only? You will no longer be able to open the Admin and Bonuses pages.'
        : `Make ${s.email} a scorer only?`;
    if (!confirm(ask)) return;
    let error = null;
    try {
      await api(`/api/staff/admin/scorers/${encodeURIComponent(s.email)}`, { method: 'PUT', body: { is_admin: toAdmin } });
    } catch (e) { error = e; }
    if (!error && !toAdmin && s.email === me) return location.reload();
    await loadAll();
    return showMessage($('#scorers-msg'), error ? saveError(error)
      : `${s.email} is now ${toAdmin ? 'an admin' : 'a scorer only'}.`, error ? 'error' : 'ok');
  }
  if (d.delScorer) {
    const ask = d.delScorer === me ? 'Remove yourself from the scorer list? You will no longer be able to use the staff pages.'
      : `Remove ${d.delScorer} from the scorer list?`;
    if (!confirm(ask)) return;
    let error = null;
    try { await api(`/api/staff/admin/scorers/${encodeURIComponent(d.delScorer)}`, { method: 'DELETE' }); } catch (e) { error = e; }
    if (!error && d.delScorer === me) return location.reload();
    await loadAll();
    return showMessage($('#scorers-msg'), error ? saveError(error) : `Removed ${d.delScorer}.`, error ? 'error' : 'ok');
  }
  if (d.editRider) return editRider(riders.find((r) => String(r.id) === d.editRider));
  if (d.editScouter) return editScouter(scouters.find((s) => s.email === d.editScouter));
  if (d.newlink) {
    if (!confirm(`Make a new link for rider ${d.newlink}? Their old link stops working.`)) return;
    t.disabled = true;
    try {
      await api(`/api/staff/admin/riders/${encodeURIComponent(d.newlink)}/new-link`, { method: 'POST', body: {} });
    } catch (e) { showMessage($('#riders-msg'), saveError(e), 'error'); t.disabled = false; return; }
    await loadAll();
    return showMessage($('#riders-msg'), `Rider ${d.newlink} has a new link.`, 'ok');
  }
  if (d.delRider) {
    const r = riders.find((x) => String(x.id) === d.delRider);
    if (!confirm(`Delete rider ${r.rider_number} ${r.name} and all of their claims?`)) return;
    let error = null;
    try { await api(`/api/staff/admin/riders/${r.id}`, { method: 'DELETE' }); } catch (e) { error = e; }
    await loadAll();
    return showMessage($('#riders-msg'), error ? saveError(error) : `Deleted rider ${r.rider_number}.`, error ? 'error' : 'ok');
  }
  if (d.delScouter) {
    if (!confirm(`Remove scouter ${d.delScouter}? Their photos stay.`)) return;
    let error = null;
    try { await api(`/api/staff/admin/scouters/${encodeURIComponent(d.delScouter)}`, { method: 'DELETE' }); } catch (e) { error = e; }
    await loadAll();
    return showMessage($('#scouters-msg'), error ? saveError(error) : `Removed scouter ${d.delScouter}.`, error ? 'error' : 'ok');
  }
}

function editRider(r) {
  openEditor(r ? `Rider ${r.rider_number}` : 'Add rider', [
    { id: 'number', label: 'Rider number', type: 'number', value: r?.rider_number ?? '', required: true, attrs: 'min="1"' },
    { id: 'name', label: 'Name', value: r?.name ?? '', required: true },
    { id: 'email', label: 'Email (optional)', type: 'email', value: r?.email ?? '' },
  ], async (v) => {
    const row = { rider_number: Number(v.number), name: v.name, email: v.email ? v.email.toLowerCase() : null };
    if (!Number.isInteger(row.rider_number) || row.rider_number <= 0) return 'Rider number must be a whole number above 0.';
    if (!row.name) return 'Enter a name.';
    try {
      await (r ? api(`/api/staff/admin/riders/${r.id}`, { method: 'PUT', body: row })
        : api('/api/staff/admin/riders', { method: 'POST', body: row }));
      return '';
    } catch (e) { return saveError(e); }
  }, '', loadAll);
}

function editScouter(s) {
  openEditor(s ? `Scouter ${s.email}` : 'Add scouter', [
    { id: 'email', label: 'Email', type: 'email', value: s?.email ?? '', required: true, readonly: !!s,
      help: s ? 'The email cannot be changed. Remove the scouter and add them again instead.' : 'They sign in with a one-time code sent to this address.' },
    { id: 'name', label: 'Name', value: s?.name ?? '', required: true },
  ], async (v) => {
    const row = { email: v.email.toLowerCase(), name: v.name };
    if (!row.email.includes('@')) return 'Enter an email address.';
    if (!row.name) return 'Enter a name.';
    try {
      await (s ? api(`/api/staff/admin/scouters/${encodeURIComponent(s.email)}`, { method: 'PUT', body: { name: row.name } })
        : api('/api/staff/admin/scouters', { method: 'POST', body: row }));
      return '';
    } catch (e) { return saveError(e); }
  }, '', loadAll);
}

function addScorer() {
  openEditor('Add scorer', [
    { id: 'email', label: 'Email', type: 'email', value: '', required: true,
      help: 'They sign in with a one-time code sent to this address.' },
  ], async (v) => {
    const email = v.email.toLowerCase();
    if (!email.includes('@')) return 'Enter an email address.';
    try {
      await api('/api/staff/admin/scorers', { method: 'POST', body: { email, is_admin: $('#f-admin').checked } });
      return '';
    } catch (e) { return saveError(e); }
  }, `<label class="check"><input type="checkbox" id="f-admin"> Admin (can also use the Admin and Bonuses pages)</label>`, loadAll);
}

// ---- Delete everything of one kind ----
const DELETES = {
  claims: { label: 'All claims', phrase: 'DELETE ALL CLAIMS', help: 'Deletes every claim and its history. Riders, bonuses and links are kept.' },
  riders: { label: 'All riders', phrase: 'DELETE ALL RIDERS', help: 'Deletes every rider, their links and all of their claims.' },
  bonuses: { label: 'All bonuses', phrase: 'DELETE ALL BONUSES', help: 'Deletes every bonus, every combo, every claim and every scouter photo record. Riders are kept.' },
  combos: { label: 'All combos', phrase: 'DELETE ALL COMBOS', help: 'Removes which bonuses make up each combo. The combo bonuses themselves stay.' },
};

function showDeleteHelp() {
  const d = DELETES[$('#del-what').value];
  $('#del-help').textContent = d.help;
  $('#del-confirm').placeholder = `Type ${d.phrase}`;
  $('#del-confirm').value = '';
  $('#del-btn').textContent = `Delete ${d.label.toLowerCase()}`;
  showMessage($('#del-msg'), '');
}

async function deleteAll() {
  const what = $('#del-what').value;
  const confirmText = $('#del-confirm').value.trim();
  let data = 0;
  let error = null;
  try {
    data = (await api('/api/staff/admin/delete-all', { method: 'POST', body: { what, confirm: confirmText } })).deleted;
  } catch (e) { error = e; }
  const [one, many] = { claims: ['claim', 'claims'], riders: ['rider', 'riders'], bonuses: ['bonus', 'bonuses'],
    combos: ['combo entry', 'combo entries'] }[what];
  showMessage($('#del-msg'), error ? saveError(error) : `Deleted ${data} ${data === 1 ? one : many}.`, error ? 'error' : 'ok');
  if (!error) { $('#del-confirm').value = ''; await loadAll(); }
}

start();
