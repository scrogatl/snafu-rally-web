// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for scout.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, api, fmtTime, errorText, isNetworkError, showMessage, shrinkImage, newId, currentStaff,
         notOnList, navBar, wireSignOut, remember, keep, locationHtml, SIGNED_OUT } from '../lib.js';
const app = $('#app');

let session = null;
let current = null;      // code of the bonus being viewed
let draft = null;        // { clientId, file, shrunk, photoPath } kept across retries
let stopped = false;     // the sign-in expired: no more auto-refresh
let tab = remember('scout_tab', 'needed');
if (!['needed', 'done', 'board'].includes(tab)) tab = 'needed';

const STATUS = { pending: 'Waiting for review', approved: 'Approved - the reference photo', rejected: 'Rejected', closed: 'Not needed' };
const STATUS_CLASS = { pending: 'pending', approved: 'approved', rejected: 'denied', closed: 'received' };

async function start() {
  let who;
  try { who = await currentStaff(); } catch (e) { app.innerHTML = `<div class="msg error">${esc(errorText(e))}</div>`; return; }
  if (!who.isScouter) {
    app.innerHTML = navBar('scout.html', who);
    notOnList(app, `${who.email} is not on the scouter list. Ask a rally admin to add it.`);
    wireSignOut();
    return;
  }
  app.innerHTML = navBar('scout.html', who) + $('#page').innerHTML;
  wireSignOut();
  wire();
  await load();
  // Other scouters' photos get approved while this page is open: check every 30 s (not while a photo
  // is chosen but not sent, so a half-filled form is never disturbed) and when the scouter comes back
  setInterval(() => { if (!stopped && document.visibilityState === 'visible' && !draft) load(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!stopped && document.visibilityState === 'visible') load(); });
}

async function load() {
  let data;
  try { data = await api('/api/staff/scout/session'); } catch (e) {
    if (e.signedOut) stopped = true;
    showMessage($('#page-msg'), e.signedOut ? SIGNED_OUT : session && isNetworkError(e) ? 'No signal - the list may be out of date.' : errorText(e),
      session && isNetworkError(e) ? 'warn' : 'error');
    return;
  }
  session = data;
  document.title = `${data.event_name} - scouting`;
  $('#event-name').textContent = data.event_name;
  $('#scout-line').textContent = `Scouting - ${data.me.name}`;
  const done = data.bonuses.filter((b) => b.done).length;
  $('#progress').textContent = `${done} of ${data.bonuses.length} bonuses have a reference photo.`;
  renderList();
  if (tab === 'board') loadBoard();
  if (current) openBonus(current, true);
  else $('#list-view').hidden = false;
}

// Scouter leader board: approved reference photos per scouter
async function loadBoard() {
  let data;
  try { data = (await api('/api/staff/scout/leaderboard')).rows; } catch (e) {
    showMessage($('#board-msg'), e.signedOut ? SIGNED_OUT : errorText(e), 'error');
    return;
  }
  showMessage($('#board-msg'), '');
  $('#board').innerHTML = data.map((r) => `<tr class="${r.name === session?.me?.name ? 'attention' : ''}">
    <td class="num">${esc(r.finish)}</td><td>${esc(r.name)}</td>
    <td class="num"><strong>${esc(r.approved)}</strong></td><td class="num">${esc(r.sent)}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">No scouters yet.</td></tr>';
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const latestMine = (b) => b.photos.find((p) => p.mine) || null;
function badgeFor(b) {
  if (b.done) return ['received', b.full ? 'Done - full' : 'Done'];
  if (b.full) return ['received', 'Full - waiting for the admin'];
  const mine = latestMine(b);
  if (mine?.status === 'pending') return ['pending', 'Your photo is waiting for review'];
  if (mine?.status === 'rejected') return ['denied', 'Rejected - send another'];
  if (b.waiting) return ['pending', `${plural(b.waiting, 'photo')} waiting`];
  return ['', ''];
}

function renderList() {
  const needed = session.bonuses.filter((b) => !b.done);
  const done = session.bonuses.filter((b) => b.done);
  $('#n-needed').textContent = needed.length;
  $('#n-done').textContent = done.length;
  for (const t of document.querySelectorAll('#tabs [data-tab]')) {
    const on = t.dataset.tab === tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on);
  }
  $('#bonus-pane').hidden = tab === 'board';
  $('#board-pane').hidden = tab !== 'board';
  const q = $('#search').value.trim().toLowerCase();
  const match = (b) => !q || b.code.toLowerCase().includes(q) || (b.name || '').toLowerCase().includes(q);
  const items = (tab === 'done' ? done : needed).filter(match);
  const empty = q ? 'No bonuses match.'
    : tab === 'done' ? 'No bonuses are done yet.' : 'Every bonus has a reference photo. Thank you!';
  $('#bonus-list').innerHTML = items.map((b) => {
    const [cls, label] = badgeFor(b);
    return `<li><button type="button" class="bonus-btn${b.done ? ' done' : ''}" data-code="${esc(b.code)}">
      <span><span class="bonus-code">${esc(b.code)}</span> ${esc(b.name || '')}
        <br><span class="muted">${esc(b.points)} pts</span></span>
      ${label ? `<span class="badge ${cls}">${esc(label)}</span>` : ''}
    </button></li>`;
  }).join('') || `<li class="muted" style="padding:12px 4px">${empty}</li>`;
}

// Every photo for this bonus: the approved one first, then the waiting ones from everyone, and this
// scouter's own rejected ones (with the reason).
function renderPhotos(b) {
  $('#b-history').hidden = !b.photos.length;
  $('#b-pool-line').textContent = `${b.in_pool} of ${session.max_photos} photos for this bonus so far.`;
  $('#b-history-list').innerHTML = b.photos.map((m) => {
    const who = m.mine ? 'you' : m.sender;
    return `<li class="history-item">
      <div><span class="badge ${STATUS_CLASS[m.status] || ''}">${esc(STATUS[m.status] || m.status)}</span>
        <span class="muted">from ${esc(who)}, sent ${esc(fmtTime(m.submitted_at))}</span>
        ${m.reason && (m.status === 'rejected' || m.status === 'closed') ? `<br>Reason: ${esc(m.reason)}` : ''}</div>
      ${m.photo_url ? `<img class="photo-preview" src="${esc(m.photo_url)}" alt="Photo for ${esc(b.code)} from ${esc(who)}" loading="lazy">` : ''}</li>`;
  }).join('');
}

function openBonus(code, keepDraft = false) {
  const b = session.bonuses.find((x) => x.code === code);
  if (!b) { current = null; $('#bonus-view').hidden = true; $('#list-view').hidden = false; return; }
  current = code;
  if (!keepDraft) {
    draft = null;
    $('#photo-form').reset();
    $('#preview').hidden = true;
    showMessage($('#form-msg'), '');
  }
  $('#b-code').textContent = b.code;
  $('#b-name').textContent = b.name || '';
  $('#b-meta').textContent = `${b.points} pts`;
  $('#b-desc').textContent = b.description || '';
  $('#b-loc').innerHTML = locationHtml(b.lat, b.lon);
  $('#b-loc').hidden = b.lat === null || b.lat === undefined;
  const ref = $('#b-ref');
  ref.hidden = !b.done;
  if (b.done) ref.src = b.ref_photo; else ref.removeAttribute('src');
  renderPhotos(b);

  // Full: no more photos. Done but not full: more are welcome (the admin may pick a better one).
  const full = b.full ? `This bonus has ${plural(session.max_photos, 'photo')}, the most allowed. Thanks - pick another one.` : '';
  const note = full || (b.done ? 'This bonus has a reference photo. You can still send a better one.' : '');
  showMessage($('#b-blocked'), note, b.full ? 'warn' : 'ok');
  $('#photo-form').hidden = !!full;
  if (full) draft = null;

  $('#list-view').hidden = true;
  $('#bonus-view').hidden = false;
  if (!keepDraft) window.scrollTo(0, 0);
}

function backToList() {
  current = null; draft = null;
  $('#bonus-view').hidden = true;
  $('#list-view').hidden = false;
}

function wire() {
  $('#search').addEventListener('input', renderList);
  $('#tabs').addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab]');
    if (!t) return;
    tab = t.dataset.tab; keep('scout_tab', tab); renderList();
    if (tab === 'board') loadBoard();
  });
  $('#bonus-list').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-code]');
    if (b) openBonus(b.dataset.code);
  });
  $('#back').addEventListener('click', backToList);
  $('#photo').addEventListener('change', () => {
    const f = $('#photo').files[0];
    draft = f ? { clientId: newId(), file: f, shrunk: null, photoPath: null } : null;
    const img = $('#preview');
    if (f) { img.src = URL.createObjectURL(f); img.hidden = false; } else { img.hidden = true; }
  });
  $('#photo-form').addEventListener('submit', send);
  window.addEventListener('online', () => showMessage($('#form-msg'), 'Signal is back - you can send now.', 'ok'));
}

async function send(ev) {
  ev.preventDefault();
  const msg = $('#form-msg');
  const btn = $('#send-btn');
  if (!draft) { showMessage(msg, 'Add a photo first.', 'error'); return; }
  const code = current;
  btn.disabled = true;
  try {
    // 1. Upload (once - a retry skips this if it already went up)
    if (!draft.photoPath) {
      if (!draft.shrunk) {
        showMessage(msg, 'Preparing photo...');
        draft.shrunk = await shrinkImage(draft.file);
      }
      showMessage(msg, 'Sending photo...');
      const up = await api(`/api/staff/scout/photo/${code}/${draft.clientId}.${draft.shrunk.ext}`, { method: 'PUT', raw: draft.shrunk.blob });
      draft.photoPath = up.path;
    }
    // 2. Record it (the client id makes a repeated tap safe)
    showMessage(msg, 'Saving...');
    await api('/api/staff/scout/submit', {
      method: 'POST',
      body: {
        client_id: draft.clientId, bonus_code: code, photo_path: draft.photoPath, note: $('#note').value,
        taken_at: draft.file?.lastModified ? new Date(draft.file.lastModified).toISOString() : null,
      },
    });
    backToList();
    await load();
    showMessage($('#page-msg'), `Sent: ${code}. An admin will review it.`, 'ok');
    window.scrollTo(0, 0);
  } catch (e) {
    if (/the most allowed/.test(e?.message || '')) {
      // Other scouters filled the bonus first: nothing to retry
      backToList();
      await load();
      showMessage($('#page-msg'), e.message, 'warn');
    } else {
      showMessage(msg, e.signedOut ? SIGNED_OUT
        : isNetworkError(e) ? 'No signal or the server could not be reached. Your photo is kept - tap Send again when you have coverage.'
        : errorText(e), 'error');
    }
  } finally {
    btn.disabled = false;
  }
}

start();
