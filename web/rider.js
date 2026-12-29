// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for rider.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, fmtTime, api, errorText, isNetworkError, showMessage, shrinkImage, sha256Hex, newId, locationHtml } from './lib.js';

// Token comes from the personal link (?t=...). It stays in the address on purpose, so a bookmark
// or Home Screen shortcut keeps working. Remembered too, in case the page is opened without it.
const params = new URLSearchParams(location.search);
let token = params.get('t');
try {
  if (token) localStorage.setItem('rally_token', token);
  else token = localStorage.getItem('rally_token');
} catch (e) { /* private mode: the link must be used each time */ }

let session = null;
let current = null;   // bonus being viewed
// Drafts: at most one per bonus, kept while the page is open (SPEC 6.3).
//   { clientId, bonusCode, file, sha256, shrunk, photoPath, previewUrl, note }
const drafts = new Map();

const NO_SIGNAL_KEPT = 'No signal or the server could not be reached. Your photo is kept - tap Submit again when you have coverage.';

const statusLabel = {
  approved: ['approved', 'Approved'],
  pending: ['pending', 'Waiting for review'],
  denied: ['denied', 'Denied - you can try again'],
  received: ['received', 'Received'],
};
const historyLabel = { approved: 'Approved', pending: 'Waiting for review', denied: 'Denied', received: 'Received' };

// Photos of past submissions: path -> blob link (null = not found). Kept for this visit only.
const photoUrls = {};

function renderHistory() {
  const h = current.history || [];
  $('#c-history').hidden = !h.length;
  $('#c-history-list').innerHTML = h.map((c) => {
    let photo;
    if (!c.photo_path) photo = `<span class="muted">${current.is_combo ? 'No photo (combo)' : 'No photo'}</span>`;
    else if (photoUrls[c.photo_path]) photo = `<img class="photo-preview" src="${esc(photoUrls[c.photo_path])}" alt="Your photo for ${esc(current.code)}">`;
    else if (photoUrls[c.photo_path] === null) photo = '<span class="muted">Photo not found.</span>';
    else photo = `<button type="button" class="secondary" data-photo="${esc(c.photo_path)}">Show photo</button>`;
    return `<li class="history-item">
      <div><span class="badge ${esc(c.status)}">${esc(historyLabel[c.status] || c.status)}</span>
        <span class="muted">sent ${esc(fmtTime(c.submitted_at))}${c.by_staff ? ' by rally staff' : ''}</span>
        ${c.status === 'denied' && c.reason ? `<br>Reason: ${esc(c.reason)}` : ''}</div>
      ${photo}</li>`;
  }).join('');
}

// Fetches one past photo with the token header, only when the rider taps (to save data).
async function showPhoto(btn) {
  const path = btn.dataset.photo;
  btn.disabled = true;
  btn.textContent = 'Loading photo...';
  showMessage($('#c-history-msg'), '');
  try {
    const res = await fetch(`/api/rider/photo?path=${encodeURIComponent(path)}`, { headers: { 'X-Rider-Token': token } });
    if (res.status === 404) photoUrls[path] = null;
    else if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not load the photo. Try again.');
    else photoUrls[path] = URL.createObjectURL(await res.blob());
    renderHistory();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Show photo';
    showMessage($('#c-history-msg'), errorText(e), 'error');
  }
}

// List view choices, remembered on this phone
const prefs = { filter: 'all', group: true };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('rally_list_prefs') || '{}')); } catch (e) { /* ignore */ }
const savePrefs = () => { try { localStorage.setItem('rally_list_prefs', JSON.stringify(prefs)); } catch (e) { /* ignore */ } };

const outOfAttempts = (b) => b.attempts >= session.max_attempts;

// Label shown on a bonus. A combo whose parts are all approved counts without its own claim.
function badgeFor(b) {
  if (drafts.has(b.code)) return ['draft', 'Photo picked - not sent yet'];
  if (b.status === 'approved') return statusLabel.approved;
  if (b.counted) return ['approved', 'Counted - all parts approved'];
  if (b.status === 'pending') return statusLabel.pending;
  if (b.status === 'denied') return outOfAttempts(b) ? ['denied', 'Denied - no attempts left'] : statusLabel.denied;
  if (b.status === 'received') return statusLabel.received;
  return ['', ''];
}

// "Claimed" = the rider has sent it. A denied bonus with attempts left is also "to get".
const isClaimed = (b) => b.counted || ['approved', 'pending', 'denied', 'received'].includes(b.status);
const canRetry = (b) => b.status === 'denied' && !b.counted && !outOfAttempts(b);
const isToGet = (b) => !isClaimed(b) || canRetry(b);

function renderScore() {
  const s = session.score;
  if (!s) { $('#score-card').hidden = true; return; }
  const pending = session.bonuses.filter((b) => b.status === 'pending' && !b.counted).length;
  $('#score-total').textContent = Number(s.total).toLocaleString();
  const parts = [`${s.bonuses_counted} bonus${s.bonuses_counted === 1 ? '' : 'es'} approved`];
  if (pending) parts.push(`${pending} waiting for review`);
  if (s.worst_penalty) parts.push(`includes a ${-s.worst_penalty}% penalty`);
  $('#score-line').textContent = parts.join(' - ');
  $('#board-link').hidden = !session.shows_leaderboard;
  $('#score-card').hidden = false;
}

async function load() {
  if (!token) {
    showMessage($('#msg'), 'Open this page from your personal rider link.', 'error');
    $('#rider-line').textContent = '';
    return;
  }
  let data;
  try {
    data = await api('/api/rider/session', { token });
  } catch (e) {
    if (e.status === 401) {
      showMessage($('#msg'), e.message, 'error');
      $('#rider-line').textContent = '';
      $('#list-view').hidden = true;
      $('#claim-view').hidden = true;
      session = null;
      return;
    }
    if (session) showMessage($('#msg'), isNetworkError(e) ? 'No signal - the list may be out of date.' : errorText(e), 'warn');
    else {
      showMessage($('#msg'), isNetworkError(e) ? 'No signal. Open this page again when you have coverage.' : errorText(e), 'error');
      $('#rider-line').textContent = '';
    }
    return;
  }
  session = data;
  document.title = data.event_name;
  $('#event-name').textContent = data.event_name;
  $('#rider-line').textContent = `Rider ${data.rider.number} - ${data.rider.name}`;
  if (!data.claims_open) showMessage($('#msg'), 'Claims are closed.', 'warn');
  else if ($('#msg').classList.contains('warn') || $('#msg').classList.contains('error')) showMessage($('#msg'), '');
  renderScore();
  renderList();
  if (current) openClaim(current.code);
  else $('#list-view').hidden = false;
}

function bonusItem(b) {
  const [cls, label] = badgeFor(b);
  return `<li><button type="button" class="bonus-btn" data-code="${esc(b.code)}">
    <span><span class="bonus-code">${esc(b.code)}</span> ${esc(b.name || '')}
      <br><span class="muted">${esc(b.points)} pts${b.is_combo ? ' - combo' : ''}</span></span>
    ${label ? `<span class="badge ${esc(cls)}">${esc(label)}</span>` : ''}
  </button></li>`;
}
const groupHeading = (text, n) => `<li class="group-head">${esc(text)} (${n})</li>`;

function renderList() {
  const all = session.bonuses;
  const claimed = all.filter(isClaimed);
  const todo = all.filter(isToGet);
  $('#n-todo').textContent = todo.length;
  $('#n-claimed').textContent = claimed.length;
  $('#n-all').textContent = all.length;
  for (const t of document.querySelectorAll('#filter-tabs [data-filter]')) {
    const on = t.dataset.filter === prefs.filter;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
  }
  $('#group-wrap').hidden = prefs.filter !== 'all';
  $('#group').checked = prefs.group;

  const q = $('#search').value.trim().toLowerCase();
  const match = (b) => !q || b.code.toLowerCase().includes(q) || (b.name || '').toLowerCase().includes(q);
  const empty = (text) => `<li class="muted" style="padding:12px 4px">${esc(text)}</li>`;
  let html;
  if (prefs.filter === 'todo') {
    const items = todo.filter(match);
    html = items.map(bonusItem).join('') || empty(q ? 'No bonuses match.' : 'Nothing left to get - every bonus is claimed.');
  } else if (prefs.filter === 'claimed') {
    const items = claimed.filter(match);
    html = items.map(bonusItem).join('') || empty(q ? 'No bonuses match.' : 'No bonuses claimed yet.');
  } else if (prefs.group) {
    // Each bonus once here: one that can be sent again goes under "To get".
    const a = todo.filter(match), c = claimed.filter((b) => !canRetry(b) && match(b));
    html = (a.length ? groupHeading('To get', a.length) + a.map(bonusItem).join('') : '') +
           (c.length ? groupHeading('Claimed', c.length) + c.map(bonusItem).join('') : '');
    html = html || empty('No bonuses match.');
  } else {
    html = all.filter(match).map(bonusItem).join('') || empty('No bonuses match.');
  }
  $('#bonus-list').innerHTML = html;
}

// Shows the bonus view. A draft for this bonus (a photo picked but not sent) comes back with it.
function openClaim(code) {
  const changed = current?.code !== code;
  current = session.bonuses.find((b) => b.code === code);
  if (!current) return;
  const draft = drafts.get(code);
  if (changed) {
    $('#claim-form').reset();
    showMessage($('#claim-msg'), '');
    $('#c-ref-img').hidden = true;
    $('#c-ref-img').removeAttribute('src');
    $('#c-ref-btn').textContent = 'Show reference photo';
    showMessage($('#c-ref-msg'), '');
    showMessage($('#c-history-msg'), '');
    $('#note').value = draft?.note || '';
  }
  $('#preview').hidden = !draft?.previewUrl;
  if (draft?.previewUrl) $('#preview').src = draft.previewUrl;
  $('#c-code').textContent = current.code;
  $('#c-name').textContent = current.name || '';
  $('#c-meta').textContent = `${current.points} pts` +
    (current.attempts ? ` - ${current.attempts} of ${session.max_attempts} attempts used` : '');
  $('#c-desc').textContent = current.description || '';
  $('#c-loc').innerHTML = locationHtml(current.lat, current.lon);
  $('#c-loc').hidden = current.lat === null || current.lat === undefined;
  $('#c-ref').hidden = !current.ref_photo;
  renderHistory();
  $('#photo-label').innerHTML = current.is_combo
    ? '<strong>Photo</strong> (not needed for a combo)'
    : '<strong>Photo</strong> (required)';

  let blocked = '';
  if (!session.claims_open) blocked = 'Claims are closed.';
  else if (current.status === 'approved') blocked = 'This bonus is already approved for you.';
  else if (current.counted) blocked = 'This combo already counts: all of its bonuses are approved.';
  else if (current.attempts >= session.max_attempts) blocked = 'You have used all attempts for this bonus. See rally staff.';
  showMessage($('#c-blocked'), blocked, 'warn');
  // An unsent draft keeps its form, so the rider can tap Submit again.
  $('#claim-form').hidden = !!blocked && !draft;
  if (!blocked && current.status === 'received') {
    showMessage($('#c-blocked'), 'You sent this bonus already. Send it again only if rally staff ask you to.');
  }
  $('#list-view').hidden = true;
  $('#claim-view').hidden = false;
  if (changed) window.scrollTo(0, 0);
}

function backToList() {
  current = null;
  $('#claim-view').hidden = true;
  $('#list-view').hidden = false;
  renderList();
}

$('#search').addEventListener('input', renderList);
$('#c-ref-btn').addEventListener('click', () => {
  const img = $('#c-ref-img');
  const show = img.hidden;
  if (show && !img.getAttribute('src')) img.src = current.ref_photo;
  img.hidden = !show;
  $('#c-ref-btn').textContent = show ? 'Hide reference photo' : 'Show reference photo';
  showMessage($('#c-ref-msg'), '');
});
$('#c-ref-img').addEventListener('error', () => {
  const img = $('#c-ref-img');
  if (!img.getAttribute('src')) return;
  img.hidden = true;
  img.removeAttribute('src');
  $('#c-ref-btn').textContent = 'Show reference photo';
  showMessage($('#c-ref-msg'), 'The photo could not load. Try again when you have signal.', 'error');
});
$('#c-history-list').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-photo]');
  if (b) showPhoto(b);
});
$('#filter-tabs').addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-filter]');
  if (!t) return;
  prefs.filter = t.dataset.filter; savePrefs(); renderList();
});
$('#group').addEventListener('change', () => { prefs.group = $('#group').checked; savePrefs(); renderList(); });

// Scorers approve while the rider rides: refresh when the rider comes back to the page (only from
// the list, so a half-filled claim is never disturbed).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session && !$('#list-view').hidden) load();
});
$('#bonus-list').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-code]');
  if (btn) openClaim(btn.dataset.code);
});
$('#back').addEventListener('click', backToList);

// Picking a photo starts a new draft for this bonus (a new client id: a different photo is a new attempt).
$('#photo').addEventListener('change', async () => {
  const f = $('#photo').files[0];
  const old = drafts.get(current.code);
  if (old?.previewUrl) URL.revokeObjectURL(old.previewUrl);
  if (!f) { drafts.delete(current.code); $('#preview').hidden = true; return; }
  const draft = {
    clientId: newId(), bonusCode: current.code, file: f, sha256: null, shrunk: null, photoPath: null,
    previewUrl: URL.createObjectURL(f), note: $('#note').value,
  };
  drafts.set(current.code, draft);
  $('#preview').src = draft.previewUrl;
  $('#preview').hidden = false;
  showMessage($('#claim-msg'), '');
  draft.sha256 = await sha256Hex(f);
});
$('#note').addEventListener('input', () => {
  const d = current && drafts.get(current.code);
  if (d) d.note = $('#note').value;
});

function duplicateMessage(code, status) {
  if (status === 'approved') return `Already approved: ${code}. No need to send it again.`;
  if (status === 'denied') return `You already sent this photo for ${code} and it was denied. Take a new photo to try again.`;
  return `Already received: ${code}. No need to send it again.`;
}

function dropDraft(code) {
  const d = drafts.get(code);
  if (d?.previewUrl) URL.revokeObjectURL(d.previewUrl);
  drafts.delete(code);
}

$('#claim-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('#claim-msg');
  const btn = $('#submit-btn');
  const code = current.code;
  let draft = drafts.get(code);
  if (!current.is_combo && !draft?.file) { showMessage(msg, 'Add a photo first.', 'error'); return; }
  if (!draft) {
    draft = { clientId: newId(), bonusCode: code, file: null, sha256: null, shrunk: null, photoPath: null, previewUrl: null, note: $('#note').value };
    drafts.set(code, draft);
  }
  draft.note = $('#note').value;

  btn.disabled = true;
  try {
    if (draft.file && !draft.photoPath) {
      if (!draft.shrunk) {
        showMessage(msg, 'Preparing photo...');
        draft.shrunk = await shrinkImage(draft.file);
        if (!draft.sha256) draft.sha256 = await sha256Hex(draft.file);
      }
      showMessage(msg, 'Sending photo...');
      const up = await api(`/api/rider/photo/${draft.clientId}.${draft.shrunk.ext}`, { method: 'PUT', raw: draft.shrunk.blob, token });
      draft.photoPath = up.path;
    }
    showMessage(msg, 'Saving...');
    const r = await api('/api/rider/submit', {
      method: 'POST', token,
      body: {
        client_id: draft.clientId, bonus_code: code, photo_path: draft.photoPath, photo_sha256: draft.sha256,
        note: draft.note, taken_at: draft.file?.lastModified ? new Date(draft.file.lastModified).toISOString() : null,
      },
    });
    dropDraft(code);
    current = null;
    $('#claim-view').hidden = true;
    await load();
    const text = r.duplicate ? duplicateMessage(code, r.status)
      : r.status === 'received' ? `Received: ${code}.`
      : `Received: ${code}. It will show as approved once a scorer reviews it.`;
    showMessage($('#msg'), text, 'ok');
    window.scrollTo(0, 0);
  } catch (e) {
    // Keep the draft: the same upload and client id are reused on the next tap.
    if (e.status === 401) showMessage(msg, e.message, 'error');
    else showMessage(msg, isNetworkError(e) ? NO_SIGNAL_KEPT : errorText(e), 'error');
    renderList();
  } finally {
    btn.disabled = false;
  }
});

window.addEventListener('online', () => {
  if (drafts.size) showMessage(current ? $('#claim-msg') : $('#msg'), 'Signal is back - you can submit now.', 'ok');
});
load();
