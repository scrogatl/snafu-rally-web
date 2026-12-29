// SPDX-License-Identifier: GPL-3.0-or-later
// Shared by the admin pages (admin.html, bonuses.html): CSV import, the edit dialog, error wording.
import { $, esc, api, errorText, showMessage, SIGNED_OUT } from '../lib.js';
import { parseCoord } from './coords.js';
export { ago } from '../lib.js';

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
    cols: {
      code: ['bonus id', 'code', 'bonus code'], points: ['points'], name: ['name', 'bonus name'],
      description: ['description', 'details'], lat: ['latitude', 'lat'], lon: ['longitude', 'lon', 'lng', 'long'],
    },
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
      // Blank (or no column): the import keeps what the bonus already has.
      r.name = r.name || null; r.description = r.description || null;
      // Decimal degrees, or degrees and minutes like N31 59.409 (coords.js).
      const lat = parseCoord(r.lat, 'lat');
      const lon = parseCoord(r.lon, 'lon');
      if (lat !== null && !(lat >= -90 && lat <= 90)) errs.push(`Row ${i + 2}: latitude "${r.lat}" is not from -90 to 90, like 31.99015 or N31 59.409`);
      if (lon !== null && !(lon >= -180 && lon <= 180)) errs.push(`Row ${i + 2}: longitude "${r.lon}" is not from -180 to 180, like -81.0854 or W081 05.123`);
      if ((lat === null) !== (lon === null)) errs.push(`Row ${i + 2}: enter both latitude and longitude, or neither`);
      r.lat = lat; r.lon = lon;
    });
  } else {
    let data = [];
    try { data = await api('/api/staff/bonuses'); } catch (e) { errs.push(errorText(e)); }
    const known = new Set(data.map((b) => b.code));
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
  // The server checks every row again and imports all of them or none.
  let error = null;
  try {
    await api(`/api/staff/admin/import/${kind}`, { method: 'POST', body: { rows } });
  } catch (e) { error = e; }
  box.innerHTML = error ? `<div class="msg error">${esc(saveError(error)).replace(/\n/g, '<br>')}</div>`
    : `<div class="msg ok">Imported ${rows.length} ${kind}.</div>`;
  if (error) { btn.disabled = false; return; }
  parsed[kind] = null;
  onImported?.();
}

export function wireImport(root, onImported) {
  root.querySelectorAll('[data-kind]').forEach((inp) => inp.addEventListener('change', () => preview(root, inp.dataset.kind, inp.files[0])));
  root.querySelectorAll('[data-import]').forEach((b) => b.addEventListener('click', () => doImport(root, b.dataset.import, b, onImported)));
}

// The server already words its refusals for an organizer; an expired sign-in gets the usual line.
export function saveError(err) {
  return err?.signedOut ? SIGNED_OUT : errorText(err);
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

// ---- Bonus photos, many at once ----

// The bonus code a photo file is for: the first 4 characters of its name, in upper case
// ("abcd-2.jpg" -> "ABCD"). Null when they are not a bonus code.
export function bulkCode(name) {
  const code = String(name || '').slice(0, 4).toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

// ---- Downloading reference photos ----

// File name (without extension) for a bonus photo: the bonus code in lower case ("ABC1" -> "abc1").
// Codes are unique and only letters and digits, so names never clash and are always safe.
export const bonusFileName = (code) => String(code || '').toLowerCase();

// Extension of a stored photo path ("ABCD/x.JPG" -> "jpg"); jpg when there is none
export const photoExt = (path) => {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(path || '');
  return m ? m[1].toLowerCase() : 'jpg';
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Build a zip file from [{ name, data: Uint8Array }]. Files are stored without compression: photos
// are already compressed, and it keeps this small enough to need no library. Names must be ASCII.
export function makeZip(files, when = new Date()) {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);       // local file header
    local.setUint16(4, 20, true);               // version needed
    local.setUint16(8, 0, true);                // method: stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);         // central directory entry
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(cen.buffer, name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);           // end of central directory
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

// Save a blob as a file download with this name
export function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
