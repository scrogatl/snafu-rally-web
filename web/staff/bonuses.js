// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for bonuses.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, api, fmtTime, errorText, showMessage, currentStaff, notOnList, navBar, wireSignOut,
         sortableTable, shrinkImage, remember, keep, foldList, newId, locationHtml } from '../lib.js';
import { importHtml, wireImport, saveError, openEditor, CODE_RE, bonusFileName, photoExt, makeZip, saveBlob, bulkCode } from './setup.js';
const app = $('#app');

const TABS = [['review', 'Photos to review'], ['bonuses', 'Bonuses'], ['combos', 'Combos'], ['import', 'Import']];
let tab = remember('bonuses_tab', 'review');
if (!TABS.some(([k]) => k === tab)) tab = 'review';

async function start() {
  let who;
  try { who = await currentStaff(); } catch (e) { app.innerHTML = `<div class="msg error">${esc(errorText(e))}</div>`; return; }
  if (!who.isAdmin) {
    app.innerHTML = navBar('bonuses.html', who);
    notOnList(app, who.isScorer
      ? 'The Bonuses page is for rally admins only. You can review claims on the Review page.'
      : `${who.email} is not on the scorer list.`);
    wireSignOut();
    return;
  }

  app.innerHTML = `${navBar('bonuses.html', who)}
    <h1>Bonuses</h1>
    <p id="progress"></p>
    <div class="tabs" id="tabs" role="tablist">
      ${TABS.map(([k, label]) => `<button type="button" data-tab="${k}" role="tab">${label}${k === 'review' ? ' <span class="count" id="n-review"></span>' : ''}</button>`).join('')}
    </div>

    <section data-panel="review">
      <div class="card">
        <div class="row"><h2 class="grow">Scouter photos waiting for review</h2>
          <button type="button" class="secondary" id="refresh">Refresh</button></div>
        <p class="muted">Each bonus keeps a pool of up to <span id="max-photos">5</span> photos (set on the Admin page).
          Approve the best one: it becomes the reference photo riders and scorers see. The other photos stay in the
          pool, so you can switch to one of them later; the one it replaces goes back into the pool. Reject a photo
          to take it out of the pool and make room for another. Bonuses with no reference photo yet come first.</p>
        <div id="review-msg" class="msg" hidden></div>
        <div id="review"></div>
      </div>
      <div class="card">
        <label class="check"><input type="checkbox" id="show-decided"> Show decided photos (latest 100)</label>
        <div id="decided" hidden></div>
      </div>
    </section>

    <section data-panel="bonuses">
      <div class="card"><h2>Bonuses</h2>
        <p class="muted">Penalties are bonuses with negative points. A reference photo shows riders and scorers what
          the bonus looks like; scouters send them, or you can add one here.</p>
        <div class="row"><button type="button" data-add="bonus">Add bonus</button>
          <button type="button" class="secondary" id="dl-zip">Download all reference photos (.zip)</button>
          <label class="check"><input type="checkbox" id="needs-only"> Needs a photo only</label></div>
        <p class="muted">Downloaded photos are named by bonus code, in lower case (ABCD -&gt; abcd.jpg).</p>
        <div id="bonuses-msg" class="msg" hidden></div>
        <details class="fold" data-fold="bonuses_fold_bonuses"><summary><span class="fold-count"></span></summary>
        <div id="bonuses"></div>
      </details>
      </div>
    </section>

    <section data-panel="combos">
      <div class="card"><h2>Combos</h2>
        <p class="muted">A combo is a bonus that also counts when every bonus in it is approved. Add the combo
          as a bonus first, then list its bonuses here.</p>
        <div class="row"><button type="button" data-add="combo">Add combo</button></div>
        <div id="combos-msg" class="msg" hidden></div>
        <details class="fold" data-fold="bonuses_fold_combos"><summary><span class="fold-count"></span></summary>
        <div id="combos"></div>
      </details>
      </div>
    </section>

    <section data-panel="import">
      <div class="card" id="import"><h2>Import from CSV</h2>
        <p class="muted">Export each Google Sheets tab with File &gt; Download &gt; CSV. Import bonuses before combos.
          Bonuses are added or updated. Combos are replaced as a whole.
          Only the bonus code and points are required. A blank Name, Description or Latitude / Longitude cell
          (or a missing column) keeps what the bonus already has.</p>
        ${importHtml(['bonuses', 'combos'])}
      </div>
      <div class="card stack" id="bulk"><h2>Bonus photos, many at once</h2>
        <p class="muted">Pick many photos at once. Each file name must start with its bonus code, for example
          <code>ABCD.jpg</code>, <code>abcd-2.jpg</code> or <code>ABC1 front.jpg</code>. The photos go into each
          bonus's photo pool, like scouter photos; none is approved by itself. Approve them under Photos to review.</p>
        <div class="row"><input type="file" id="bulk-files" accept="image/*" multiple class="grow">
          <button type="button" id="bulk-send" disabled>Send to the pool</button></div>
        <div id="bulk-msg" class="msg" hidden></div>
        <ul class="list" id="bulk-list"></ul>
      </div>
    </section>`;
  wireSignOut();
  makeTables();
  showTab();
  // Handlers go on before the first load: a tap while the lists load must not be lost.
  $('#tabs').addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab]');
    if (!t) return;
    tab = t.dataset.tab; keep('bonuses_tab', tab); showTab();
  });
  $('#refresh').addEventListener('click', loadAll);
  $('#show-decided').addEventListener('change', () => { $('#decided').hidden = !$('#show-decided').checked; });
  $('#needs-only').addEventListener('change', drawBonuses);
  $('#dl-zip').addEventListener('click', downloadZip);
  $('#bulk-files').addEventListener('change', planBulk);
  $('#bulk-send').addEventListener('click', sendBulk);
  wireImport($('#import'), loadAll);
  app.addEventListener('click', onClick);
  await loadAll();
  // New scouter photos arrive while the page is open. Skip while a reason is being typed.
  setInterval(() => {
    if (document.visibilityState !== 'visible' || tab !== 'review') return;
    const typing = [...app.querySelectorAll('[data-reason]')].some((i) => i.value.trim() || i === document.activeElement);
    if (!typing) loadAll();
  }, 30000);
}

function showTab() {
  for (const t of app.querySelectorAll('#tabs [data-tab]')) {
    const on = t.dataset.tab === tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
  }
  for (const p of app.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== tab;
}

// ---- Data ----
let bonuses = [];
let combos = [];       // [{ combo_code, name, points, members }]
let pending = [];      // ref_candidates waiting
let decided = [];      // latest decided ref_candidates
let maxPhotos = 5;     // photo pool size per bonus (settings)
const tables = {};
const needsPhoto = (b) => b.points >= 0 && !b.is_combo;

async function loadAll() {
  const [b, p, d, s] = await Promise.allSettled([
    api('/api/staff/bonuses'),
    api('/api/staff/admin/candidates'),
    api('/api/staff/admin/candidates?view=decided'),
    api('/api/staff/settings'),
  ]);
  if (s.status === 'fulfilled') { maxPhotos = s.value.max_ref_photos; $('#max-photos').textContent = maxPhotos; }
  const err = (r) => (r.status === 'rejected' ? saveError(r.reason) : '');
  showMessage($('#bonuses-msg'), err(b), 'error');
  showMessage($('#combos-msg'), err(b), 'error');
  const reviewErr = err(p) || err(d);
  if (reviewErr) showMessage($('#review-msg'), reviewErr, 'error');
  if (b.status === 'fulfilled') bonuses = b.value;
  combos = bonuses.filter((x) => x.is_combo).map((x) => ({ combo_code: x.code, name: x.name, points: x.points, members: x.members }));
  if (p.status === 'fulfilled') pending = p.value;
  if (d.status === 'fulfilled') decided = d.value;

  const photoBonuses = bonuses.filter(needsPhoto);
  const done = photoBonuses.filter((x) => x.ref_photo_path).length;
  $('#progress').textContent = `${done} of ${photoBonuses.length} bonuses have a reference photo.`;
  $('#n-review').textContent = `(${pending.length})`;
  drawReview();
  tables.decided.set(decided);
  drawBonuses();
  tables.combos.set(combos);
  folds.combos.count(combos.length, combos.length, 'combo', 'combos');
}

// ---- Photos to review ----
const scouterName = (c) => (c.scouter_name ? `${c.scouter_name} (${c.scouter_email})` : c.scouter_email);

function drawReview() {
  const byBonus = {};
  for (const c of pending) (byBonus[c.bonus_code] ||= []).push(c);
  // Bonuses that still need their first reference photo come first, then by code.
  const hasRef = (code) => (bonuses.find((x) => x.code === code)?.ref_photo_path ? 1 : 0);
  const groups = Object.entries(byBonus).sort(([a], [b]) => hasRef(a) - hasRef(b) || a.localeCompare(b));
  $('#review').innerHTML = groups.map(([code, list]) => {
    const b = bonuses.find((x) => x.code === code) || { code };
    const current = b.ref_photo_url
      ? `<a href="${esc(b.ref_photo_url)}" target="_blank" rel="noopener"><img src="${esc(b.ref_photo_url)}" alt="Current reference photo for ${esc(code)}"></a>`
      : '<div class="nophoto">None yet</div>';
    return `<div class="review-group">
      <h3><span class="bonus-code">${esc(code)}</span> ${esc(b.name || '')}
        <span class="muted">${list.length > 1 ? `- ${list.length} photos, pick one` : ''}</span>
        ${b.ref_photo_path ? '<span class="badge approved">Has a reference photo</span>' : '<span class="badge denied">Needed</span>'}</h3>
      ${b.description ? `<p class="muted">${esc(b.description)}</p>` : ''}
      ${b.lat !== null && b.lat !== undefined ? `<p>${locationHtml(b.lat, b.lon)}</p>` : ''}
      ${list.map((c) => `<div class="review-item" data-candidate="${esc(c.id)}">
        <div class="compare-photos">
          <figure><figcaption>Photo in the pool</figcaption>
            <a href="${esc(c.photo_url)}" target="_blank" rel="noopener"><img src="${esc(c.photo_url)}" alt="Scouter photo for ${esc(code)}"></a></figure>
          <figure><figcaption>Current reference photo</figcaption>${current}</figure>
        </div>
        <div>By ${esc(scouterName(c))} - sent ${esc(fmtTime(c.submitted_at))}${c.taken_at ? ` - photo file time ${esc(fmtTime(c.taken_at))}` : ''}</div>
        ${c.note ? `<div>Note: ${esc(c.note)}</div>` : ''}
        <div class="row">
          <button type="button" class="ok" data-approve="${esc(c.id)}">Approve</button>
          <input type="text" class="grow" data-reason="${esc(c.id)}" maxlength="500" placeholder="Reason to reject (the scouter sees it)">
          <button type="button" class="danger" data-reject="${esc(c.id)}">Reject</button>
        </div>
        <div class="msg" data-msg="${esc(c.id)}" hidden></div>
      </div>`).join('')}
    </div>`;
  }).join('') || '<p class="muted">No scouter photos waiting.</p>';
}

async function approve(c, btn) {
  const b = bonuses.find((x) => x.code === c.bonus_code);
  if (b?.ref_photo_path && !confirm(`Replace the current reference photo for ${c.bonus_code}?`)) return;
  const msg = app.querySelector(`[data-msg="${CSS.escape(c.id)}"]`);
  btn.disabled = true;
  try {
    // The server copies the scouter photo to the reference photos and updates the bonus in one step.
    showMessage(msg, 'Saving...');
    await api(`/api/staff/admin/candidates/${encodeURIComponent(c.id)}/decide`, { method: 'POST', body: { approve: true } });
    await loadAll();
    showMessage($('#review-msg'), `Approved the photo for ${c.bonus_code}.`, 'ok');
  } catch (e) {
    showMessage(msg, saveError(e), 'error');
    btn.disabled = false;
  }
}

async function reject(c, btn) {
  const input = app.querySelector(`[data-reason="${CSS.escape(c.id)}"]`);
  const msg = app.querySelector(`[data-msg="${CSS.escape(c.id)}"]`);
  if (!input.value.trim()) { input.focus(); showMessage(msg, 'Enter a reason to reject.', 'warn'); return; }
  btn.disabled = true;
  try {
    await api(`/api/staff/admin/candidates/${encodeURIComponent(c.id)}/decide`, {
      method: 'POST', body: { approve: false, reason: input.value.trim() } });
  } catch (e) { showMessage(msg, saveError(e), 'error'); btn.disabled = false; return; }
  await loadAll();
  showMessage($('#review-msg'), `Rejected a photo for ${c.bonus_code}.`, 'ok');
}

// ---- Tables ----
const STATUS = { approved: 'Approved', rejected: 'Rejected', closed: 'Closed' };
const STATUS_CLASS = { approved: 'approved', rejected: 'denied', closed: 'received' };

function photoStatus(b) {
  if (!needsPhoto(b)) return { sort: 0, html: '<span class="muted">not needed</span>' };
  if (b.ref_photo_path) {
    const url = esc(b.ref_photo_url);
    return { sort: 3, html: `<a href="${url}" target="_blank" rel="noopener"><img class="thumb" src="${url}" alt="Reference photo for ${esc(b.code)}"></a> Approved
      ${b.waiting ? `<span class="badge pending">${esc(b.waiting)} more waiting</span>` : ''}
      <button type="button" class="link" data-dl="${esc(b.code)}">Download</button>` };
  }
  const n = b.waiting;
  return n ? { sort: 2, html: `<span class="badge pending">${n} waiting</span>` } : { sort: 1, html: '<span class="badge denied">Needed</span>' };
}

const folds = {};
function makeTables() {
  folds.bonuses = foldList($('[data-fold="bonuses_fold_bonuses"]'));
  folds.combos = foldList($('[data-fold="bonuses_fold_combos"]'));
  const btn = (attrs, label) => `<button type="button" class="link" ${attrs}>${label}</button>`;
  tables.bonuses = sortableTable($('#bonuses'), [
    { key: 'photo', label: 'Photo status', value: (b) => photoStatus(b).sort, cell: (b) => photoStatus(b).html },
    { key: 'code', label: 'Code', cell: (b) => `<span class="bonus-code">${esc(b.code)}</span>` },
    { key: 'name', label: 'Name' },
    { key: 'points', label: 'Points', num: true, desc: true },
    { key: 'sort_order', label: 'Order', num: true },
    { key: 'description', label: 'Description', cls: 'wrap' },
    { key: 'lat', label: 'Location', value: (b) => (b.lat === null ? null : b.lat), cell: (b) => locationHtml(b.lat, b.lon) || '<span class="muted">none</span>' },
    { key: 'actions', label: '', nosort: true, cell: (b) => `<div class="row-actions">
        ${btn(`data-edit-bonus="${esc(b.code)}"`, 'Edit')}${btn(`data-del-bonus="${esc(b.code)}"`, 'Delete')}</div>` },
  ], { sort: { key: 'sort_order', dir: 'asc' }, store: 'admin_sort_bonuses', empty: 'No bonuses yet. Import or add them.' });

  tables.combos = sortableTable($('#combos'), [
    { key: 'combo_code', label: 'Combo', cell: (c) => `<span class="bonus-code">${esc(c.combo_code)}</span>` },
    { key: 'name', label: 'Name' },
    { key: 'points', label: 'Points', num: true, desc: true },
    { key: 'members', label: 'Bonuses in it', value: (c) => c.members.join(', '), cls: 'wrap' },
    { key: 'actions', label: '', nosort: true, cell: (c) => `<div class="row-actions">
        ${btn(`data-edit-combo="${esc(c.combo_code)}"`, 'Edit')}${btn(`data-del-combo="${esc(c.combo_code)}"`, 'Delete')}</div>` },
  ], { sort: { key: 'combo_code', dir: 'asc' }, store: 'admin_sort_combos', empty: 'No combos yet.' });

  tables.decided = sortableTable($('#decided'), [
    { key: 'decided_at', label: 'Decided', desc: true, value: (c) => (c.decided_at ? new Date(c.decided_at).getTime() : null),
      cell: (c) => esc(fmtTime(c.decided_at)) },
    { key: 'status', label: 'Status', cell: (c) => `<span class="badge ${STATUS_CLASS[c.status] || ''}">${esc(STATUS[c.status] || c.status)}</span>` },
    { key: 'bonus_code', label: 'Bonus', cell: (c) => `<span class="bonus-code">${esc(c.bonus_code)}</span>` },
    { key: 'scouter_email', label: 'Scouter', value: (c) => scouterName(c) },
    { key: 'decided_by', label: 'Decided by' },
    { key: 'reason', label: 'Reason', cls: 'wrap' },
  ], { sort: { key: 'decided_at', dir: 'desc' }, store: 'bonuses_sort_decided', empty: 'No decisions yet.' });
}

function drawBonuses() {
  const shown = $('#needs-only').checked ? bonuses.filter((b) => needsPhoto(b) && !b.ref_photo_path) : bonuses;
  tables.bonuses.set(shown);
  folds.bonuses.count(shown.length, bonuses.length, 'bonus', 'bonuses');
}

async function onClick(ev) {
  const t = ev.target.closest('button');
  if (!t || !app.contains(t)) return;
  const d = t.dataset;
  if (d.dl) return downloadOne(bonuses.find((b) => b.code === d.dl), t);
  if (d.approve) return approve(pending.find((c) => c.id === d.approve), t);
  if (d.reject) return reject(pending.find((c) => c.id === d.reject), t);
  if (d.add === 'bonus') return editBonus(null);
  if (d.add === 'combo') return editCombo(null);
  if (d.editBonus) return editBonus(bonuses.find((b) => b.code === d.editBonus));
  if (d.editCombo) return editCombo(combos.find((c) => c.combo_code === d.editCombo));
  if (d.delBonus) {
    const b = bonuses.find((x) => x.code === d.delBonus);
    if (!confirm(`Delete bonus ${b.code}?${combos.some((c) => c.members.includes(b.code) || c.combo_code === b.code) ? ' It is also removed from its combos.' : ''}`)) return;
    let error = null;
    try { await api(`/api/staff/admin/bonuses/${encodeURIComponent(b.code)}`, { method: 'DELETE' }); } catch (e) { error = e; }
    await loadAll();
    return showMessage($('#bonuses-msg'), error ? saveError(error) : `Deleted bonus ${b.code}.`, error ? 'error' : 'ok');
  }
  if (d.delCombo) {
    if (!confirm(`Remove combo ${d.delCombo}? The bonus ${d.delCombo} itself stays.`)) return;
    let error = null;
    try { await api(`/api/staff/admin/combos/${encodeURIComponent(d.delCombo)}`, { method: 'PUT', body: { members: [] } }); } catch (e) { error = e; }
    await loadAll();
    return showMessage($('#combos-msg'), error ? saveError(error) : `Removed combo ${d.delCombo}.`, error ? 'error' : 'ok');
  }
}

// ---- Download reference photos, named by bonus code ----
const fileName = (b) => `${bonusFileName(b.code)}.${photoExt(b.ref_photo_path)}`;

// Reference photos are public links; fetch one as a file.
async function fetchPhoto(b) {
  const res = await fetch(b.ref_photo_url);
  if (!res.ok) throw new Error(res.status === 404 ? 'Photo not found.' : `Something went wrong (${res.status}).`);
  return res.blob();
}

async function downloadOne(b, btn) {
  btn.disabled = true;
  try {
    saveBlob(await fetchPhoto(b), fileName(b));
  } catch (e) {
    showMessage($('#bonuses-msg'), `Could not download the photo for ${b.code}: ${errorText(e)}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function downloadZip() {
  const btn = $('#dl-zip');
  const msg = $('#bonuses-msg');
  const withPhoto = bonuses.filter((b) => b.ref_photo_path);
  if (!withPhoto.length) { showMessage(msg, 'No bonus has a reference photo yet.', 'warn'); return; }
  btn.disabled = true;
  const files = [];
  const failed = [];
  try {
    for (const [i, b] of withPhoto.entries()) {
      showMessage(msg, `Downloading photo ${i + 1} of ${withPhoto.length}...`);
      let data;
      try { data = await fetchPhoto(b); } catch (e) { failed.push(b.code); continue; }
      files.push({ name: fileName(b), data: new Uint8Array(await data.arrayBuffer()) });
    }
    // A list of what is not in the zip, so nothing is silently missing
    const missing = bonuses.filter((b) => needsPhoto(b) && !b.ref_photo_path);
    const lines = [
      ...(missing.length ? ['No reference photo yet:', ...missing.map((b) => `${b.code} ${b.name || ''}`.trim()), ''] : []),
      ...(failed.length ? ['Could not download:', ...failed, ''] : []),
    ];
    if (lines.length) files.push({ name: 'not-included.txt', data: new TextEncoder().encode(lines.join('\r\n')) });
    saveBlob(makeZip(files), 'reference-photos.zip');
    const n = files.length - (lines.length ? 1 : 0);
    showMessage(msg, `Zipped ${n} photo${n === 1 ? '' : 's'}.` +
      (missing.length ? ` ${missing.length} bonus${missing.length === 1 ? ' has' : 'es have'} no photo yet (listed in not-included.txt).` : '') +
      (failed.length ? ` Could not download: ${failed.join(', ')}.` : ''), failed.length ? 'warn' : 'ok');
  } catch (e) {
    showMessage(msg, errorText(e), 'error');
  } finally {
    btn.disabled = false;
  }
}

function editBonus(b) {
  const photo = b?.ref_photo_path
    ? `<img class="photo-preview" src="${esc(b.ref_photo_url)}" alt="Current reference photo">
       <label class="check"><input type="checkbox" id="f-photo-remove"> Remove the reference photo</label>`
    : '';
  openEditor(b ? `Bonus ${b.code}` : 'Add bonus', [
    { id: 'code', label: 'Code', value: b?.code ?? '', required: true, readonly: !!b, attrs: 'maxlength="4" autocapitalize="characters"',
      help: b ? 'The code cannot be changed. Delete the bonus and add it again instead.' : '4 letters, or 3 letters and a digit.' },
    { id: 'name', label: 'Name', value: b?.name ?? '' },
    { id: 'points', label: 'Points', type: 'number', value: b?.points ?? '', required: true, help: 'Negative = percent penalty, e.g. -25.' },
    { id: 'sort_order', label: 'Order in the rider list (optional)', type: 'number', value: b?.sort_order ?? '' },
    { id: 'description', label: 'Description', type: 'textarea', value: b?.description ?? '' },
    { id: 'lat', label: 'Latitude (optional)', value: b?.lat ?? '', attrs: 'inputmode="decimal" autocomplete="off"',
      help: 'Decimal degrees (31.99015) or degrees and minutes (N31 59.409). Riders, scouters and scorers get a map link.' },
    { id: 'lon', label: 'Longitude (optional)', value: b?.lon ?? '', attrs: 'inputmode="decimal" autocomplete="off"',
      help: 'Decimal degrees (-81.0854, west is negative) or degrees and minutes (W081 05.123). Enter both or neither.' },
  ], async (v) => {
    const code = v.code.toUpperCase();
    if (!CODE_RE.test(code)) return `"${code}" is not 4 letters or 3 letters + 1 digit.`;
    if (!/^-?\d+$/.test(v.points)) return 'Points must be a whole number.';
    if (v.sort_order && !/^-?\d+$/.test(v.sort_order)) return 'Order must be a whole number.';
    const row = { name: v.name || null, points: Number(v.points), description: v.description || null,
      sort_order: v.sort_order === '' ? null : Number(v.sort_order), lat: v.lat.trim(), lon: v.lon.trim() };
    try {
      await (b ? api(`/api/staff/admin/bonuses/${encodeURIComponent(code)}`, { method: 'PUT', body: row })
        : api('/api/staff/admin/bonuses', { method: 'POST', body: { code, ...row } }));
      const file = $('#f-photo').files[0];
      if (file) {
        showMessage($('#edit-msg'), 'Sending photo...');
        const img = await shrinkImage(file);
        await api(`/api/staff/admin/bonuses/${encodeURIComponent(code)}/photo`, { method: 'PUT', raw: img.blob });
      } else if ($('#f-photo-remove')?.checked) {
        await api(`/api/staff/admin/bonuses/${encodeURIComponent(code)}/photo`, { method: 'DELETE' });
      }
      return '';
    } catch (e) { return saveError(e); }
  }, `<label class="stack"><span>Reference photo${b?.ref_photo_path ? ' (choose a file to replace it)' : ' (optional)'}</span>
      <input type="file" id="f-photo" accept="image/*"></label>${photo}`, loadAll);
}

// ---- Bonus photos, many at once (into the photo pool, like scouter photos) ----
let bulk = [];   // [{ file, code, why }] why = reason it is skipped, or ''

function planBulk() {
  const files = [...$('#bulk-files').files];
  bulk = files.map((file) => {
    const code = bulkCode(file.name);
    const b = code && bonuses.find((x) => x.code === code);
    let why = '';
    if (!code) why = 'the name does not start with a bonus code';
    else if (!b) why = `there is no bonus ${code}`;
    else if (!needsPhoto(b)) why = `bonus ${code} does not need a reference photo`;
    return { file, code, why };
  });
  const ok = bulk.filter((x) => !x.why).length;
  $('#bulk-send').disabled = !ok;
  $('#bulk-list').innerHTML = bulk.map((x) => `<li>${esc(x.file.name)} -&gt; ${x.why
    ? `<span class="badge denied">Skipped</span> ${esc(x.why)}`
    : `<span class="bonus-code">${esc(x.code)}</span>`}</li>`).join('');
  showMessage($('#bulk-msg'), files.length
    ? `${ok} of ${files.length} photo${files.length === 1 ? '' : 's'} match a bonus. Click Send to the pool.` : '', ok ? 'info' : 'warn');
}

async function sendBulk() {
  const btn = $('#bulk-send');
  const msg = $('#bulk-msg');
  const todo = bulk.filter((x) => !x.why);
  btn.disabled = true;
  $('#bulk-files').disabled = true;
  let sent = 0;
  const failed = [];
  for (const [i, x] of todo.entries()) {
    showMessage(msg, `Sending photo ${i + 1} of ${todo.length}...`);
    try {
      const img = await shrinkImage(x.file);
      const id = newId();
      const up = await api(`/api/staff/scout/photo/${x.code}/${id}.${img.ext}`, { method: 'PUT', raw: img.blob });
      await api('/api/staff/scout/submit', { method: 'POST', body: {
        client_id: id, bonus_code: x.code, photo_path: up.path, note: `File ${x.file.name}`,
        taken_at: x.file.lastModified ? new Date(x.file.lastModified).toISOString() : null,
      } });
      sent += 1;
    } catch (e) {
      failed.push(`${x.file.name}: ${saveError(e)}`);
    }
  }
  $('#bulk-files').disabled = false;
  $('#bulk-files').value = '';
  $('#bulk-list').innerHTML = failed.map((f) => `<li class="msg error">${esc(f)}</li>`).join('');
  bulk = [];
  await loadAll();
  showMessage(msg, `Sent ${sent} photo${sent === 1 ? '' : 's'} to the pool.`
    + (failed.length ? ` ${failed.length} could not be sent (listed below).` : ''), failed.length ? 'warn' : 'ok');
}

function editCombo(c) {
  const options = bonuses.filter((b) => b.points >= 0).map((b) => b.code);
  openEditor(c ? `Combo ${c.combo_code}` : 'Add combo', [
    { id: 'combo', label: 'Combo bonus code', value: c?.combo_code ?? '', required: true, readonly: !!c,
      attrs: 'maxlength="4" autocapitalize="characters" list="bonus-codes"', help: 'The combo must already be a bonus (it has its own points).' },
    { id: 'members', label: 'Bonuses in the combo', value: c ? c.members.join(', ') : '', required: true,
      attrs: 'autocapitalize="characters"', help: 'Bonus codes separated by commas or spaces, e.g. ABCD, WXYZ.' },
  ], async (v) => {
    const members = v.members.toUpperCase().split(/[\s,;]+/).filter(Boolean);
    try {
      await api(`/api/staff/admin/combos/${encodeURIComponent(v.combo.toUpperCase())}`, { method: 'PUT', body: { members } });
      return '';
    } catch (e) { return saveError(e); }
  }, `<datalist id="bonus-codes">${options.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`, loadAll);
}

start();
