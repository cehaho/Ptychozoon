// UniFi import: ask a UniFi OS console (src-tauri/src/unifi.rs) for its
// devices and clients, show what would be added, then let UnifiMap
// (js/unifi-map.js) place them and draw the cables. One undo step reverts
// the whole import.
//
// The API key is used for this request only: it is not written to the
// topology file nor to the keyring.

import { UnifiMap } from './libs.js';
import { state } from './state.js';
import { closeModal, onAction, openModal, toastError, toastInfo, toastSuccess } from './ui.js';
import { saveConfig } from './io.js';
import { renderTree } from './canvas-render.js';
import { refreshHostList } from './host-list.js';
import { saveStateForUndo } from './undo.js';
import { focusOnNode } from './viewport.js';

let lastResult = null;

function options() {
  return {
    includeWireless: document.getElementById('unifi-wireless').checked,
    includeRandomMac: document.getElementById('unifi-random').checked,
    replaceLinks: document.getElementById('unifi-replace').checked
  };
}

function plural(count, word) {
  return count + ' ' + word + (count === 1 ? '' : 's');
}

export function openUnifiModal() {
  if (!window.desktopAPI || !window.desktopAPI.unifi) {
    toastInfo('UniFi unavailable', 'The UniFi import is only available in the desktop application');
    return;
  }
  lastResult = null;
  document.getElementById('unifi-key').value = '';
  document.getElementById('unifi-status').textContent = '';
  document.getElementById('btn-unifi-apply').classList.add('hidden');
  openModal('unifi-modal');
}

function showPreview() {
  const status = document.getElementById('unifi-status');
  if (!lastResult) return;
  const counts = UnifiMap.preview(state.config, lastResult, options());
  const version = lastResult.version ? 'UniFi Network ' + lastResult.version : 'UniFi Network';
  const site = lastResult.site ? ' (' + lastResult.site + ')' : '';
  const lines = [
    version +
      site +
      ': ' +
      plural(counts.devices, 'device') +
      ', ' +
      plural(counts.clients, 'client') +
      '.',
    counts.existing + ' already on the canvas, ' + plural(counts.links, 'cable') + ' to draw.'
  ];
  if (!lastResult.portsAvailable) {
    lines.push('The console did not give the switch port numbers: cables are drawn without them.');
  }
  status.textContent = lines.filter(Boolean).join(' ');
  document
    .getElementById('btn-unifi-apply')
    .classList.toggle('hidden', counts.devices + counts.clients === 0);
}

async function discover() {
  const address = document.getElementById('unifi-address').value.trim();
  const apiKey = document.getElementById('unifi-key').value;
  const site = document.getElementById('unifi-site').value.trim();
  const insecureTls = document.getElementById('unifi-insecure').checked;
  if (!address) {
    toastError('Missing console', 'Enter the address of the UniFi OS console');
    return;
  }
  if (!apiKey.trim()) {
    toastError('Missing API key', 'Create one in UniFi: Settings > Control Plane > Integrations');
    return;
  }
  const status = document.getElementById('unifi-status');
  status.textContent = 'Asking the UniFi console...';
  document.getElementById('btn-unifi-apply').classList.add('hidden');
  let result;
  try {
    result = await window.desktopAPI.unifi.discover({
      address,
      port: null,
      apiKey,
      site: site || null,
      insecureTls
    });
  } catch (error) {
    result = { success: false, error: error && error.message ? error.message : String(error) };
  }
  if (!result || result.success !== true) {
    status.textContent = '';
    lastResult = null;
    toastError('UniFi import failed', (result && result.error) || 'Unknown error');
    return;
  }
  lastResult = result;
  showPreview();
}

async function apply() {
  if (!lastResult) return;
  saveStateForUndo('Import from UniFi');
  const stats = UnifiMap.applyImport(state.config, lastResult, options());
  const saved = await saveConfig();
  if (saved && saved.success === false) {
    toastError('Save failed', saved.error || 'The topology could not be saved');
    return;
  }
  renderTree(state.config.nodes);
  refreshHostList();
  closeModal('unifi-modal');
  const kept = stats.kept ? ', ' + plural(stats.kept, 'cable') + ' kept as drawn' : '';
  toastSuccess(
    'UniFi import done',
    plural(stats.added, 'node') +
      ' added, ' +
      stats.matched +
      ' already there, ' +
      plural(stats.linked, 'cable') +
      ' drawn' +
      kept
  );
  const gateway = (lastResult.devices || []).find((device) => device.kind === 'gateway');
  const mac = gateway && gateway.mac;
  const node = mac && state.config.nodes.find((candidate) => candidate.mac === mac);
  if (node) focusOnNode(node.id);
}

export function bindUnifiControls() {
  onAction('discover-unifi', discover);
  onAction('apply-unifi', apply);
  ['unifi-wireless', 'unifi-random'].forEach((id) => {
    document.getElementById(id).addEventListener('change', showPreview);
  });
}
