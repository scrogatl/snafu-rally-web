// SPDX-License-Identifier: GPL-3.0-or-later
// Page script for index.html (kept out of the page: the CSP allows same-origin script files only).
import { $, api, errorText, showMessage, isLocalDev, currentStaff } from './lib.js';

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
