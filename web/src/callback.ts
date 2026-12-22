import { handleAuthCallback } from './fnos/trimBridge';

const statusEl = document.getElementById('status');
const outcome = handleAuthCallback();

if (statusEl) {
  statusEl.textContent = outcome.message;
}
