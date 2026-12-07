// In-app updates. The work happens in Rust (`updates_check`,
// `updates_install`, `updates_restart`): this module only shows the answer and
// keeps the modal in step with the download. Nothing happens in a browser,
// where window.desktopAPI is absent.

import { openModal, toastError, toastInfo, toastSuccess } from './ui.js';

let installing = false;
// A copy the updater cannot replace (.deb, .rpm) says so once per launch.
let reported = false;

function api() {
  return (window.desktopAPI && window.desktopAPI.updates) || null;
}

export function initUpdates() {
  const updates = api();
  if (!updates) return;
  const button = document.getElementById('btn-updates');
  if (button) button.addEventListener('click', () => check(true));
  const install = document.getElementById('update-install');
  if (install) install.addEventListener('click', installUpdate);
  if (updates.onProgress) updates.onProgress(onProgress);
  check(false);
}

async function check(manual) {
  const updates = api();
  if (!updates) return;
  let result;
  try {
    result = await updates.check();
  } catch (error) {
    if (manual) toastError('Update check failed', String(error));
    return;
  }
  if (!result || result.available !== true) {
    if (!manual) return;
    if (result && result.error) toastError('Update check failed', result.error);
    else
      toastSuccess(
        'Up to date',
        'Ptychozoon ' + (result.currentVersion || '') + ' is the latest version'
      );
    return;
  }
  if (!result.installable) {
    if (!manual && reported) return;
    reported = true;
    toastInfo(
      'Ptychozoon ' + result.version + ' is available',
      'This copy cannot update itself: install the new package by hand'
    );
    return;
  }
  reported = true;
  show(result);
}

function show(update) {
  const summary = document.getElementById('update-summary');
  if (summary) {
    summary.textContent =
      'Ptychozoon ' +
      update.version +
      ' replaces ' +
      (update.currentVersion || 'this version') +
      '.';
  }
  const notes = document.getElementById('update-notes');
  if (notes) {
    const text = (update.notes || '').trim();
    notes.textContent = text;
    notes.classList.toggle('hidden', text === '');
  }
  setBusy(false);
  setProgress(0, '');
  openModal('update-modal');
}

async function installUpdate() {
  const updates = api();
  if (!updates || installing) return;
  installing = true;
  setBusy(true);
  setProgress(0, 'Downloading...');
  let result;
  try {
    result = await updates.install();
  } catch (error) {
    result = { installed: false, error: String(error) };
  }
  if (result && result.installed) {
    setProgress(100, 'Installed. Restarting...');
    setTimeout(() => updates.restart(), 800);
    return;
  }
  installing = false;
  setBusy(false);
  setProgress(0, '');
  toastError('Update failed', (result && result.error) || 'Unknown error');
}

function onProgress(payload) {
  if (!installing || !payload) return;
  if (payload.installed) {
    setProgress(100, 'Installed. Restarting...');
    return;
  }
  const total = payload.total || 0;
  const percent = total ? Math.min(100, Math.round((payload.downloaded / total) * 100)) : 0;
  setProgress(percent, total ? percent + '%' : megabytes(payload.downloaded || 0));
}

function megabytes(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function setProgress(percent, text) {
  const bar = document.getElementById('update-progress-bar');
  if (bar) bar.style.width = percent + '%';
  const label = document.getElementById('update-progress-text');
  if (label) {
    label.textContent = text || '';
    label.classList.toggle('hidden', !text);
  }
}

function setBusy(busy) {
  const button = document.getElementById('update-install');
  if (!button) return;
  button.disabled = busy;
  button.textContent = busy ? 'Installing...' : 'Install and restart';
}
