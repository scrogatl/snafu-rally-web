// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for activity.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, api, ago, fmtTime, errorText, showMessage, currentStaff, notOnList, SIGNED_OUT,
         navBar, wireSignOut, sortableTable, remember, keep } from '../lib.js';

const app = $('#app');
let tab = remember('activity_tab', 'feed');
let feed, riders, scorers;   // sortable tables
let feedRows = [];
let stopped = false;  // the sign-in expired: no more auto-refresh
const timeValue = (k) => (r) => (r[k] ? new Date(r[k]).getTime() : null);
const timeCell = (k) => (r) => `<span title="${esc(fmtTime(r[k]))}">${esc(ago(r[k]))}</span>`;
const who = (actor) => (/^rider \d+$/.test(actor) ? `Rider ${actor.slice(6)}` : actor);
const actionBadge = { submitted: 'pending', approved: 'approved', denied: 'denied', reverted: '' };

async function start() {
  let me;
  try { me = await currentStaff(); } catch (e) { app.innerHTML = `<div class="msg error">${esc(errorText(e))}</div>`; return; }
  if (!me.isScorer) {
    app.innerHTML = navBar('activity.html', me);
    notOnList(app, `${me.email} is not on the scorer list. Ask the organizer to add it.`);
    wireSignOut();
    return;
  }
  app.classList.add('wide');
  app.innerHTML = `${navBar('activity.html', me)}
    <h1>Activity</h1>
    <div class="row"><p class="muted grow" id="updated"></p>
      <button type="button" class="secondary" id="refresh">Refresh</button></div>
    <div class="tiles">
      <div class="tile"><div class="n" id="t-seen"></div><div class="muted">riders opened their link</div></div>
      <div class="tile"><div class="n" id="t-claimed"></div><div class="muted">riders have sent a claim</div></div>
      <div class="tile"><div class="n" id="t-pending"></div><div class="muted">waiting for review</div></div>
      <div class="tile"><div class="n" id="t-last"></div><div class="muted">last rider claim</div></div>
    </div>
    <div class="tabs">
      <button type="button" data-tab="feed">Claim activity</button>
      <button type="button" data-tab="riders">Riders</button>
      <button type="button" data-tab="staff">Staff</button>
    </div>
    <div id="msg" class="msg" hidden></div>
    <section data-panel="feed">
      <input type="search" id="feed-filter" placeholder="Filter by rider number, bonus code or who">
      <p class="muted">Newest 300 events: rider submissions and scorer decisions.</p>
      <div id="feed"></div>
    </section>
    <section data-panel="riders">
      <p class="muted">Highlighted riders have never opened their link. "Last seen" updates when a rider opens or refreshes their page.</p>
      <div id="riders"></div>
    </section>
    <section data-panel="staff">
      <p class="muted">"Last seen" is the last time a scorer or admin used the staff pages.</p>
      <div id="scorers"></div>
    </section>`;
  wireSignOut();

  feed = sortableTable($('#feed'), [
    { key: 'at', label: 'Time', desc: true, value: timeValue('at'), cell: timeCell('at') },
    { key: 'actor', label: 'Who', value: (r) => who(r.actor), cell: (r) => esc(who(r.actor)) },
    { key: 'action', label: 'Action', cell: (r) => `<span class="badge ${actionBadge[r.action] || ''}">${esc(r.action)}</span>` },
    { key: 'rider_number', label: 'Rider', num: true },
    { key: 'rider_name', label: 'Name' },
    { key: 'bonus_code', label: 'Bonus', cell: (r) => `<span class="bonus-code">${esc(r.bonus_code)}</span> ${esc(r.bonus_name || '')}` },
    { key: 'points', label: 'Points', num: true, desc: true },
    { key: 'reason', label: 'Reason', cls: 'wrap' },
  ], { sort: { key: 'at', dir: 'desc' }, store: 'activity_sort_feed', empty: 'No claim activity yet.' });

  riders = sortableTable($('#riders'), [
    { key: 'rider_number', label: '#', num: true },
    { key: 'name', label: 'Name' },
    { key: 'last_seen_at', label: 'Last seen', desc: true, value: timeValue('last_seen_at'), cell: timeCell('last_seen_at') },
    { key: 'claims', label: 'Claims', num: true, desc: true, value: (r) => Number(r.claims) },
    { key: 'pending', label: 'Pending', num: true, desc: true, value: (r) => Number(r.pending) },
    { key: 'approved', label: 'Approved', num: true, desc: true, value: (r) => Number(r.approved) },
    { key: 'denied', label: 'Denied', num: true, desc: true, value: (r) => Number(r.denied) },
    { key: 'last_claim_at', label: 'Last claim', desc: true, value: timeValue('last_claim_at'),
      cell: (r) => (r.last_claim_at ? timeCell('last_claim_at')(r) : '') },
    { key: 'score', label: 'Score', num: true, desc: true, value: (r) => Number(r.score), cell: (r) => esc(Number(r.score)) },
  ], { sort: { key: 'rider_number', dir: 'asc' }, store: 'activity_sort_riders', empty: 'Import riders first.',
       rowClass: (r) => (r.last_seen_at ? '' : 'attention') });

  scorers = sortableTable($('#scorers'), [
    { key: 'email', label: 'Email' },
    { key: 'is_admin', label: 'Role', value: (r) => (r.is_admin ? 'admin' : 'scorer') },
    { key: 'last_seen_at', label: 'Last seen', desc: true, value: timeValue('last_seen_at'), cell: timeCell('last_seen_at') },
  ], { sort: { key: 'email', dir: 'asc' }, store: 'activity_sort_staff', empty: 'No scorers.' });

  app.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab; keep('activity_tab', tab); showTab();
  }));
  $('#refresh').addEventListener('click', load);
  $('#feed-filter').addEventListener('input', drawFeed);
  showTab();
  await load();
  setInterval(() => { if (!stopped && !document.hidden) load(); }, 30000);
}

function showTab() {
  if (!['feed', 'riders', 'staff'].includes(tab)) tab = 'feed';
  app.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  app.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
}

function drawFeed() {
  const f = $('#feed-filter').value.trim().toLowerCase();
  feed.set(!f ? feedRows : feedRows.filter((r) => (/^\d+$/.test(f) ? String(r.rider_number) === f
    : (r.bonus_code || '').toLowerCase().startsWith(f) || (r.actor || '').toLowerCase().includes(f))));
}

async function load() {
  let d;
  try { d = await api('/api/staff/activity'); } catch (e) {
    if (e.signedOut) stopped = true;
    showMessage($('#msg'), e.signedOut ? SIGNED_OUT : errorText(e), 'error');
    return;
  }
  showMessage($('#msg'), '');

  feedRows = d.feed;
  drawFeed();
  riders.set(d.riders);
  scorers.set(d.staff);

  const t = d.tiles;
  $('#t-seen').textContent = `${t.seen} / ${t.riders}`;
  $('#t-claimed').textContent = `${t.sent} / ${t.riders}`;
  $('#t-pending').textContent = t.pending;
  $('#t-last').textContent = t.last_rider_claim_at ? ago(t.last_rider_claim_at) : '-';
  $('#updated').textContent = `Updated ${fmtTime(d.updated_at)} - refreshes every 30 seconds`;
}

start();
