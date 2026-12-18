// Shared by the admin pages (admin.html, bonuses.html): CSV import, the edit dialog, error wording.
import { sb, $, esc, errorText, showMessage, fmtTime } from './lib.js';

// Column headers accepted for each import (lower case). The first name is what the
// current Google Sheets use, so a tab exported with File > Download > CSV works as is.
export const KINDS = {
  riders: {
    title: 'Riders (Rider Master)',
    cols: { rider_number: ['rider number', 'rider #', 'number'], name: ['name', 'rider name'], email: ['email'] },
    required: ['rider_number', 'name'],
  },
  bonuses: {
    title: 'Bonuses (Bonus Master)',
    cols: { code: ['bonus id', 'code', 'bonus code'], points: ['points'], name: ['name', 'bonus name'], description: ['description', 'details'] },
    required: ['code', 'points'],
  },
  combos: {
    title: 'Combos (Combo Master)',
    cols: { combo_code: ['combo id', 'combo', 'combo code'], member_code: ['member bonus id', 'member', 'member code'] },
    required: ['combo_code', 'member_code'],
  },
};
export const CODE_RE = /^([A-Z]{4}|[A-Z]{3}[0-9])$/;

// HTML for the import sections of these kinds (wire them with wireImport)
export function importHtml(kinds) {
  return kinds.map((k) => {
    const v = KINDS[k];
    return `
      <div class="stack" style="margin-top:12px">
        <strong>${v.title}</strong>
        <span class="muted">Columns: ${Object.values(v.cols).map((c) => c[0]).join(', ')}</span>
        <div class="row"><input type="file" accept=".csv,text/csv" data-kind="${k}" class="grow">
          <button type="button" data-import="${k}" disabled>Import</button></div>
        <div id="p-${k}"></div>
      </div>`;
  }).join('');
}

const parsed = {};

function mapRows(kind, rows, headers) {
  const spec = KINDS[kind];
  const lower = headers.map((h) => String(h || '').trim().toLowerCase());
  const idx = {};
  for (const [field, names] of Object.entries(spec.cols)) idx[field] = lower.findIndex((h) => names.includes(h));
  const missing = spec.required.filter((f) => idx[f] === -1);
  if (missing.length) return { error: `Missing column: ${missing.map((f) => spec.cols[f][0]).join(', ')}. Found: ${headers.join(', ')}` };
  const out = [];
  rows.forEach((r) => {
    if (r.every((c) => String(c || '').trim() === '')) return;
    const o = {};
    for (const [field, i] of Object.entries(idx)) o[field] = i === -1 ? null : String(r[i] ?? '').trim();
    out.push(o);
  });
  return { rows: out };
}

async function validate(kind, rows) {
  const errs = [];
  const seen = new Set();
  if (kind === 'riders') {
    rows.forEach((r, i) => {
      const n = Number(r.rider_number);
      if (!Number.isInteger(n) || n <= 0) errs.push(`Row ${i + 2}: rider number "${r.rider_number}" is not a whole number`);
      if (!r.name) errs.push(`Row ${i + 2}: name is blank`);
      if (seen.has(n)) errs.push(`Row ${i + 2}: rider ${n} appears twice`);
      seen.add(n);
      r.rider_number = n; r.email = r.email ? r.email.toLowerCase() : null;
    });
  } else if (kind === 'bonuses') {
    rows.forEach((r, i) => {
      r.code = (r.code || '').toUpperCase();
      if (!CODE_RE.test(r.code)) errs.push(`Row ${i + 2}: "${r.code}" is not 4 letters or 3 letters + 1 digit`);
      if (!/^-?\d+$/.test(r.points || '')) errs.push(`Row ${i + 2}: points "${r.points}" is not a whole number`);
      if (seen.has(r.code)) errs.push(`Row ${i + 2}: ${r.code} appears twice`);
      seen.add(r.code);
      r.points = Number(r.points); r.sort_order = i + 1;
      r.name = r.name || null; r.description = r.description || null;
    });
  } else {
    const { data } = await sb.from('bonuses').select('code');
    const known = new Set((data || []).map((b) => b.code));
    rows.forEach((r, i) => {
      r.combo_code = (r.combo_code || '').toUpperCase(); r.member_code = (r.member_code || '').toUpperCase();
      if (!known.has(r.combo_code)) errs.push(`Row ${i + 2}: combo ${r.combo_code} is not an imported bonus`);
      if (!known.has(r.member_code)) errs.push(`Row ${i + 2}: member ${r.member_code} is not an imported bonus`);
      if (r.combo_code === r.member_code) errs.push(`Row ${i + 2}: a combo cannot include itself`);
      const key = r.combo_code + '/' + r.member_code;
      if (seen.has(key)) errs.push(`Row ${i + 2}: ${key} appears twice`);
      seen.add(key);
    });
  }
  return errs;
}

function preview(root, kind, file) {
  const box = $(`#p-${kind}`, root);
  const btn = root.querySelector(`[data-import="${kind}"]`);
  btn.disabled = true; parsed[kind] = null; box.innerHTML = '';
  if (!file) return;
  window.Papa.parse(file, {
    skipEmptyLines: true,
    complete: async (res) => {
      const [headers, ...rows] = res.data;
      const m = mapRows(kind, rows, headers || []);
      if (m.error) { box.innerHTML = `<div class="msg error">${esc(m.error)}</div>`; return; }
      const errs = await validate(kind, m.rows);
      const fields = Object.keys(KINDS[kind].cols);
      box.innerHTML = `
        ${errs.length ? `<div class="msg error">${errs.slice(0, 20).map(esc).join('<br>')}${errs.length > 20 ? `<br>...and ${errs.length - 20} more` : ''}</div>`
          : `<div class="msg ok">${m.rows.length} rows look good. Click Import.</div>`}
        <div class="table-wrap"><table><thead><tr>${fields.map((f) => `<th>${esc(f)}</th>`).join('')}</tr></thead>
        <tbody>${m.rows.slice(0, 8).map((r) => `<tr>${fields.map((f) => `<td>${esc(r[f])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        ${m.rows.length > 8 ? `<p class="muted">Showing 8 of ${m.rows.length}</p>` : ''}`;
      if (!errs.length) { parsed[kind] = m.rows; btn.disabled = false; }
    },
  });
}

async function doImport(root, kind, btn, onImported) {
  const rows = parsed[kind];
  const box = $(`#p-${kind}`, root);
  if (!rows) return;
  btn.disabled = true;
  let error;
  if (kind === 'riders') {
    ({ error } = await sb.from('riders').upsert(rows, { onConflict: 'rider_number' }));
  } else if (kind === 'bonuses') {
    ({ error } = await sb.from('bonuses').upsert(rows, { onConflict: 'code' }));
  } else {
    ({ error } = await sb.from('combo_members').delete().neq('combo_code', ''));
    if (!error) ({ error } = await sb.from('combo_members').insert(rows));
  }
  box.innerHTML = error ? `<div class="msg error">${esc(errorText(error))}</div>`
    : `<div class="msg ok">Imported ${rows.length} ${kind}.</div>`;
  parsed[kind] = null;
  if (!error) onImported?.();
}

export function wireImport(root, onImported) {
  root.querySelectorAll('[data-kind]').forEach((inp) => inp.addEventListener('change', () => preview(root, inp.dataset.kind, inp.files[0])));
  root.querySelectorAll('[data-import]').forEach((b) => b.addEventListener('click', () => doImport(root, b.dataset.import, b, onImported)));
}

// Postgres errors in words an organizer can act on
export function saveError(err, what) {
  if (err?.code === '23505') return `${what} is already used.`;
  if (err?.code === '23503') return `${what} has claims, so it cannot be deleted. Delete its claims first (Delete -> All claims).`;
  return errorText(err);
}

// Edit dialog (<dialog id="edit">), one form at a time.
// fields: [{ id, label, type, value, required, readonly, attrs, help }]; onSave(values) -> error text or ''.
// onSaved runs after a successful save (the page reloads its lists).
export function openEditor(title, fields, onSave, extra = '', onSaved = null) {
  const dlg = $('#edit');
  dlg.innerHTML = `<form class="stack" id="edit-form">
      <h2>${esc(title)}</h2>
      ${fields.map((f) => `<label class="stack"><span>${esc(f.label)}</span>
        ${f.type === 'textarea'
          ? `<textarea id="f-${f.id}" ${f.attrs || ''}>${esc(f.value)}</textarea>`
          : `<input type="${f.type || 'text'}" id="f-${f.id}" value="${esc(f.value)}" ${f.required ? 'required' : ''} ${f.readonly ? 'readonly' : ''} ${f.attrs || ''}>`}
        ${f.help ? `<span class="muted">${esc(f.help)}</span>` : ''}</label>`).join('')}
      ${extra}
      <div id="edit-msg" class="msg" hidden></div>
      <div class="row"><button type="submit">Save</button>
        <button type="button" class="secondary" id="edit-cancel">Cancel</button></div>
    </form>`;
  $('#edit-cancel').addEventListener('click', () => dlg.close());
  $('#edit-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const values = Object.fromEntries(fields.map((f) => [f.id, $(`#f-${f.id}`).value.trim()]));
    const btn = ev.submitter || $('#edit-form button[type="submit"]');
    btn.disabled = true;
    showMessage($('#edit-msg'), 'Saving...');
    let err;
    try { err = await onSave(values); } catch (e) { err = errorText(e); }
    btn.disabled = false;
    if (err) { showMessage($('#edit-msg'), err, 'error'); return; }
    dlg.close();
    await onSaved?.();
  });
  dlg.showModal();
}

// "5 min ago" style time (same wording as the activity page); empty -> never
export function ago(v) {
  if (!v) return 'never';
  const min = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 360) return `${Math.floor(min / 60)} h ${min % 60} min ago`;
  return fmtTime(v);
}
