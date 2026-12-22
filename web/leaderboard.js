// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for leaderboard.html (kept out of the page: the CSP allows same-origin script files only).
import { $, esc, api, ago, errorText, isNetworkError, showMessage, currentStaff, navBar, wireSignOut } from './lib.js';

// Signed-in scorers get their page links and the board even while it is hidden from riders.
let staff = false;
let lastOk = null;

async function load() {
  try {
    const data = await api(staff ? '/api/staff/leaderboard' : '/api/public/leaderboard');
    showMessage($('#msg'), '');
    $('#board').hidden = false;
    $('#rows').innerHTML = data.rows.map((r) => `<tr>
      <td>${esc(r.finish)}</td><td>${esc(r.rider_number)}</td><td>${esc(r.name)}</td>
      <td class="num">${esc(r.bonuses_counted)}</td><td class="num"><strong>${esc(Number(r.score))}</strong></td></tr>`).join('');
    lastOk = data.updated_at;
    $('#updated').textContent = `Updated ${new Date(data.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} - refreshes every 30 seconds`;
  } catch (e) {
    if (e.hidden) {
      showMessage($('#msg'), e.message, 'info');
      $('#board').hidden = true;
      $('#updated').textContent = '';
    } else if (isNetworkError(e) && lastOk) {
      // Keep the last table on screen.
      showMessage($('#msg'), `No signal - last updated ${ago(lastOk)}.`, 'warn');
    } else {
      showMessage($('#msg'), errorText(e), 'error');
    }
  }
}

currentStaff().then((who) => {
  if (who.isScorer) {
    staff = true;
    $('#nav').innerHTML = navBar('leaderboard.html', who);
    wireSignOut();
  }
}).catch(() => { /* the board works without the links */ }).finally(() => {
  load();
  setInterval(() => { if (!document.hidden) load(); }, 30000);
});
