// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for index.html (kept out of the page: the CSP allows same-origin script files only).
import { $, api, errorText, showMessage, isLocalDev, currentStaff } from './lib.js';

// Why the Worker sent the browser here (SPEC 6.4). Only these fixed texts are shown: the address
// never decides the words on the page.
export const SPLASH_ERRORS = {
  'not-found': 'That page does not exist. If it was your rider link, check that you opened the whole '
    + 'link, or ask the rally staff to send it again.',
  'sign-in': 'Please sign in to use the staff pages. Open the staff page again below.',
  server: 'Something went wrong on the server. Try again in a minute.',
};
const GENERIC_ERROR = 'Something went wrong. Try again, or start from this page.';

const code = new URLSearchParams(location.search).get('error');
if (code !== null) {
  showMessage($('#error'), Object.hasOwn(SPLASH_ERRORS, code) ? SPLASH_ERRORS[code] : GENERIC_ERROR, 'error');
  // Drop the code from the address, so a reload or a saved link does not show the message again.
  history.replaceState(null, '', location.pathname);
}

// The leader board button goes away while the board is not public (staff reach it from their pages).
api('/api/public/leaderboard').catch((e) => { if (e.hidden) $('#board-link').hidden = true; });

if (isLocalDev()) {
  $('#dev').hidden = false;
  const show = async () => {
    const who = await currentStaff().catch(() => ({ email: null }));
    showMessage($('#dev-msg'), who.email ? `Signed in as ${who.email}${who.role ? ` (${who.role})` : ''}${who.isScouter ? ' (scouter)' : ''}.` : 'Not signed in.');
  };
  $('#dev-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/api/dev/login', { method: 'POST', body: { email: $('#dev-email').value } });
      await show();
    } catch (e) {
      showMessage($('#dev-msg'), errorText(e), 'error');
    }
  });
  show();
}
