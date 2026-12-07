// Proxmox guests: ask the API of a Proxmox VE host (port 8006) for its virtual
// machines and containers, then add the selected ones under a Proxmox
// container node on the canvas, one VLAN zone per VLAN tag
// (js/proxmox-map.js). Importing again updates the guests already there.
//
// The API token is used for this request only: it is not written to the
// topology file nor to the keyring.

import { ProxmoxMap } from './libs.js';
import { escapeHtml } from './util.js';
import { state } from './state.js';
import { closeModal, onAction, openModal, toastError, toastInfo, toastSuccess } from './ui.js';
import { saveConfig } from './io.js';
import { viewportCenter } from './viewport.js';
import { renderTree } from './canvas-render.js';
import { refreshHostList } from './host-list.js';
import { saveStateForUndo } from './undo.js';

let guests = []; // { node, vmid, name, type, status, selected }
let targetHost = '';

export function openProxmoxModal() {
  if (!window.desktopAPI || !window.desktopAPI.proxmox) {
    toastInfo(
      'Proxmox unavailable',
      'Proxmox discovery is only available in the desktop application'
    );
    return;
  }
  guests = [];
  targetHost = '';
  document.getElementById('pve-results').innerHTML = '';
  document.getElementById('pve-results').classList.add('hidden');
  document.getElementById('btn-add-guests').classList.add('hidden');
  document.getElementById('pve-token-secret').value = '';
  document.getElementById('pve-status').textContent = '';
  openModal('proxmox-modal');
}

async function discoverGuests() {
  const address = document.getElementById('pve-address').value.trim();
  const portText = document.getElementById('pve-port').value.trim();
  const tokenId = document.getElementById('pve-token-id').value.trim();
  const tokenSecret = document.getElementById('pve-token-secret').value;
  const insecureTls = document.getElementById('pve-insecure').checked;
  if (!address) {
    toastError('Missing host', 'Enter the address of a Proxmox VE host');
    return;
  }
  if (!tokenId || !tokenSecret) {
    toastError('Missing token', 'Enter the API token id and its secret');
    return;
  }
  const port = portText ? Number(portText) : null;
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    toastError('Invalid port', 'The API port must be between 1 and 65535');
    return;
  }

  const status = document.getElementById('pve-status');
  status.textContent = 'Asking the Proxmox API...';
  document.getElementById('pve-results').classList.add('hidden');
  document.getElementById('btn-add-guests').classList.add('hidden');

  let result;
  try {
    result = await window.desktopAPI.proxmox.discover({
      address,
      port,
      tokenId,
      tokenSecret,
      insecureTls
    });
  } catch (error) {
    result = { success: false, error: error && error.message ? error.message : 'Unknown error' };
  }
  if (!result || result.success !== true) {
    status.textContent = '';
    toastError('Proxmox discovery failed', (result && result.error) || 'Unknown error');
    return;
  }

  targetHost = address;
  guests = [];
  (result.nodes || []).forEach((node) => {
    (node.guests || []).forEach((guest) => {
      guests.push(Object.assign({ node: node.name, selected: guest.status === 'running' }, guest));
    });
  });
  const version = result.version ? `Proxmox VE ${result.version}` : 'Proxmox VE';
  status.textContent = `${version}: ${guests.length} guest${guests.length === 1 ? '' : 's'}`;
  renderGuests();
  document.getElementById('pve-results').classList.remove('hidden');
  document.getElementById('btn-add-guests').classList.toggle('hidden', guests.length === 0);
}

function renderGuests() {
  const container = document.getElementById('pve-results');
  container.innerHTML = '';
  if (guests.length === 0) return;
  const table = document.createElement('table');
  table.className = 'discovery-table';
  table.innerHTML =
    '<thead><tr><th></th><th>VMID</th><th>Name</th><th>Kind</th><th>Address</th><th>VLAN</th><th>Node</th><th>Status</th></tr></thead>';
  const body = document.createElement('tbody');
  guests.forEach((guest, index) => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td><input type="checkbox" class="pve-select" ${guest.selected ? 'checked' : ''}></td>
      <td class="font-mono">${escapeHtml(String(guest.vmid))}</td>
      <td>${escapeHtml(guest.name)}</td>
      <td class="text-slate-400">${guest.type === 'lxc' ? 'Container' : 'VM'}</td>
      <td class="font-mono">${escapeHtml(guest.address || '')}</td>
      <td class="text-slate-400">${guest.vlan ? escapeHtml(String(guest.vlan)) : ''}</td>
      <td class="text-slate-400">${escapeHtml(guest.node)}</td>
      <td class="text-slate-400">${escapeHtml(guest.status || '')}</td>
    `;
    row.querySelector('.pve-select').addEventListener('change', (event) => {
      guests[index].selected = event.target.checked;
    });
    body.appendChild(row);
  });
  table.appendChild(body);
  container.appendChild(table);
}

async function addGuests() {
  const selected = guests.filter((guest) => guest.selected);
  if (selected.length === 0) {
    toastInfo('Nothing selected', 'Tick the guests you want to add to the canvas');
    return;
  }
  saveStateForUndo('Import Proxmox guests');
  const stats = ProxmoxMap.applyGuests(state.config, targetHost, selected, viewportCenter());
  const saved = await saveConfig();
  if (saved && saved.success === false) {
    toastError('Save failed', saved.error || 'The topology could not be saved');
    return;
  }
  const parts = [];
  if (stats.added) parts.push(`${stats.added} added`);
  if (stats.updated) parts.push(`${stats.updated} updated`);
  if (stats.zones) parts.push(`${stats.zones} VLAN zone${stats.zones === 1 ? '' : 's'} created`);
  toastSuccess('Guests imported', `${parts.join(', ')} under ${stats.container.name}`);
  closeModal('proxmox-modal');
  renderTree(state.config.nodes);
  refreshHostList();
}

export function bindProxmoxControls() {
  onAction('open-proxmox', openProxmoxModal);
  onAction('discover-proxmox', discoverGuests);
  onAction('add-guests', addGuests);
}
