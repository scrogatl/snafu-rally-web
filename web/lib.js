// SPDX-License-Identifier: GPL-3.0-or-later
// Shared helpers for every page (SPEC 6.2). Pages call /api/... on their own host only.

export const $ = (sel, root = document) => root.querySelector(sel);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtTime(v) {
  if (!v) return '';
  const d = new Date(v);
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// "never", "just now", "12 min ago", "2 h 5 min ago" (under 6 hours), else the time
export function ago(v) {
  if (!v) return 'never';
  const min = Math.floor((Date.now() - new Date(v).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 360) return `${Math.floor(min / 60)} h ${min % 60} min ago`;
  return fmtTime(v);
}

export const SIGNED_OUT = 'Your sign-in has expired. Reload the page to sign in again.';

// Calls the API. Writes carry X-Rally: 1 (the server refuses writes without it). Throws an Error
// whose message is the server's plain message, with .status and .hidden copied from the reply.
export async function api(path, { method = 'GET', body, token, raw } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Rally'] = '1';
  if (token) headers['X-Rider-Token'] = token;
  let payload;
  if (raw) {
    payload = raw;
    headers['Content-Type'] = raw.type || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const staffRoute = path.startsWith('/api/staff/');
  const res = await fetch(path, { method, headers, body: payload, redirect: 'manual', credentials: 'same-origin' });
  const signedOut = () => Object.assign(new Error(SIGNED_OUT), { signedOut: true, status: res.status });
  // Cloudflare Access answers an expired sign-in with a redirect to its sign-in page.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    if (staffRoute) throw signedOut();
    throw Object.assign(new Error('The server could not be reached. Try again.'), { status: res.status });
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    if (staffRoute) throw signedOut();
    throw Object.assign(new Error(res.ok ? 'The server sent an odd reply. Try again.' : `Something went wrong (${res.status}). Try again.`), { status: res.status });
  }
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `Something went wrong (${res.status}). Try again.`), {
      status: res.status, hidden: !!data?.hidden,
    });
  }
  return data;
}

// Turns network errors into a sentence a rider can act on
export function errorText(err) {
  const msg = err?.message || String(err || 'Unknown error');
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) {
    return 'No signal or the server could not be reached. Try again when you have coverage.';
  }
  return msg;
}
export const isNetworkError = (err) => /Failed to fetch|NetworkError|Load failed|network/i.test(err?.message || '');

export function showMessage(el, text, kind = 'info') {
  el.className = `msg ${kind}`;
  el.textContent = text;
  el.hidden = !text;
}

// Shrinks a photo on the phone before upload. Falls back to the original file if this browser
// cannot decode it (some HEIC files on Android).
export async function shrinkImage(file, maxEdge = 1600, quality = 0.8) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('Could not encode image');
    return { blob, ext: 'jpg', type: 'image/jpeg', shrunk: true };
  } catch (e) {
    console.warn('Shrink skipped, uploading original:', e);
    const ext = (file.name.includes('.') ? file.name.split('.').pop() : '').toLowerCase();
    const type = file.type || 'image/jpeg';
    const blob = file.type ? file : new Blob([file], { type });
    return { blob, ext: /^[a-z0-9]{1,5}$/.test(ext) ? ext : 'jpg', type, shrunk: false };
  }
}

// SHA-256 of a file's bytes as lower-case hex, or null if this browser cannot do it
export async function sha256Hex(file) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    return null;
  }
}

// randomUUID only exists on https pages; fall back so plain-http local testing works too
export const newId = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
      (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));

// Who is signed in. Staff sign in through Cloudflare Access (or the local dev sign-in).
// role: 'admin', 'scorer' or null; isScouter is separate (someone can be both).
export async function currentStaff() {
  const none = { email: null, role: null, isScorer: false, isAdmin: false, isScouter: false, scouterName: null };
  try {
    const me = await api('/api/staff/me');
    return {
      email: me.email, role: me.role, isScorer: !!me.role, isAdmin: me.role === 'admin',
      isScouter: !!me.is_scouter, scouterName: me.scouter_name,
    };
  } catch (e) {
    // Outside /staff/ there is no sign-in page in front, so "not signed in" is normal there.
    if (e.signedOut || e.status === 401) {
      if (!location.pathname.startsWith('/staff/')) return none;
      if (e.status === 401) throw Object.assign(new Error('Sign in required. Reload the page to sign in.'), { signedOut: true });
    }
    throw e;
  }
}

// The "not on the list" card
export function notOnList(container, text) {
  container.insertAdjacentHTML('beforeend', `<div class="msg error">${esc(text)}</div>`);
}

// A bonus location: a map link (opens the phone's map app or the map site) and the numbers.
// Empty when the bonus has no location.
export const mapsUrl = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${Number(lat)},${Number(lon)}`;
export function locationHtml(lat, lon) {
  if (lat === null || lat === undefined || lon === null || lon === undefined) return '';
  return `<a class="map-link" href="${esc(mapsUrl(lat, lon))}" target="_blank" rel="noopener noreferrer">Open in Maps</a>`
    + ` <span class="muted">${esc(Number(lat))}, ${esc(Number(lon))}</span>`;
}

export const isLocalDev = () => ['localhost', '127.0.0.1'].includes(location.hostname);

// Links for the signed-in person: Admin and Bonuses only for admins, Scout for scouters. Someone
// who is only a scouter gets no rider leader board link (their board is on the scout page).
export function navBar(active, who = {}) {
  const scouterOnly = who.isScouter && !who.isScorer;
  const links = [
    ...(who.isScorer ? [['/staff/scorer.html', 'Review'], ['/staff/activity.html', 'Activity']] : []),
    ...(who.isScouter ? [['/staff/scout.html', 'Scout']] : []),
    ...(who.isAdmin ? [['/staff/admin.html', 'Admin'], ['/staff/bonuses.html', 'Bonuses']] : []),
    ...(scouterOnly ? [] : [['/leaderboard.html', 'Leader board']])];
  const out = !who.email ? ''
    : isLocalDev() ? '<button type="button" class="link" id="sign-out">Sign out</button>'
    : '<a href="/cdn-cgi/access/logout" id="sign-out">Sign out</a>';
  return `<nav class="nav">${links.map(([href, label]) =>
    `<a href="${href}" class="${href.endsWith('/' + active) ? 'active' : ''}">${label}</a>`).join('')}${out}</nav>`;
}

// Local dev only: the Sign out button clears the dev sign-in cookie.
export function wireSignOut() {
  const b = document.getElementById('sign-out');
  if (b && b.tagName === 'BUTTON') {
    b.addEventListener('click', async () => {
      await api('/api/dev/login', { method: 'POST', body: { email: '' } }).catch(() => {});
      location.href = '/index.html';
    });
  }
}

// Read / write a small remembered choice; storage can be blocked (private mode), so never throw
export function remember(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
}
export function keep(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
}

// A list that folds away: <details class="fold" data-fold="<store key>"><summary><span class="fold-count">
// </span></summary>...</details>. Open or closed is remembered per list; open the first time.
// count(shown, total, one, many) writes "40 riders" or "3 of 40 bonuses" in the summary.
export function foldList(details) {
  details.open = remember(details.dataset.fold, true) !== false;
  details.addEventListener('toggle', () => keep(details.dataset.fold, details.open));
  return {
    count(shown, total, one, many) {
      const noun = total === 1 ? one : many;
      details.querySelector('.fold-count').textContent = shown === total ? `${total} ${noun}` : `${shown} of ${total} ${noun}`;
    },
  };
}

// Sortable table. Click a header to sort; click again to reverse. The choice is remembered.
//   cols: [{ key, label, num (right-align), desc (first click sorts high-to-low),
//            value(row) -> sort value (default row[key]), cell(row) -> HTML (default escaped value),
//            cls (extra cell class, e.g. 'wrap'), nosort }]
//   opts: { sort: { key, dir: 'asc' | 'desc' }, store: localStorage key, empty: text, rowClass(row) }
// Empty values sort as the smallest, so ascending shows blanks (like "never seen") first.
// Returns { set(rows) } to (re)draw with new rows.
export function sortableTable(el, cols, opts = {}) {
  let rows = [];
  let sort = (opts.store && remember(opts.store, null)) || opts.sort || { key: cols[0].key, dir: 'asc' };
  if (!cols.some((c) => c.key === sort.key)) sort = opts.sort || { key: cols[0].key, dir: 'asc' };
  const valueOf = (c, r) => (c.value ? c.value(r) : r[c.key]);
  const blank = (v) => v === null || v === undefined || v === '';
  const cmp = (a, b) => {
    if (blank(a) || blank(b)) return blank(a) && blank(b) ? 0 : blank(a) ? -1 : 1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  };
  function draw() {
    const col = cols.find((c) => c.key === sort.key);
    const sorted = col ? rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) =>
      (cmp(valueOf(col, a), valueOf(col, b)) * (sort.dir === 'desc' ? -1 : 1)) || i - j).map(([r]) => r) : rows;
    const head = cols.map((c) => {
      const aria = c.key === sort.key ? ` aria-sort="${sort.dir === 'asc' ? 'ascending' : 'descending'}"` : '';
      const label = c.nosort ? esc(c.label) : `<button type="button" class="th-sort" data-sort="${esc(c.key)}">${esc(c.label)}</button>`;
      return `<th class="${c.num ? 'num' : ''}"${aria}>${label}</th>`;
    }).join('');
    const body = sorted.map((r) => `<tr class="${opts.rowClass ? esc(opts.rowClass(r) || '') : ''}">${cols.map((c) =>
      `<td class="${c.num ? 'num' : ''} ${c.cls || ''}">${c.cell ? c.cell(r) : esc(valueOf(c, r))}</td>`).join('')}</tr>`).join('');
    el.innerHTML = `<div class="table-wrap"><table class="data"><thead><tr>${head}</tr></thead><tbody>${
      body || `<tr><td colspan="${cols.length}" class="muted">${esc(opts.empty || 'Nothing to show.')}</td></tr>`}</tbody></table></div>`;
  }
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-sort]');
    if (!b || !el.contains(b)) return;
    const col = cols.find((c) => c.key === b.dataset.sort);
    sort = sort.key === col.key ? { key: col.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
      : { key: col.key, dir: col.desc ? 'desc' : 'asc' };
    if (opts.store) keep(opts.store, sort);
    draw();
  });
  return { set(r) { rows = r || []; draw(); } };
}
