// Dragging a node that sits inside a container (a Proxmox guest, a Docker
// service…): onto another VLAN zone of the same container, into another
// container, or out onto the canvas. A copy of the row follows the pointer;
// the zone or container under it is highlighted. The drag starts only after
// the pointer has moved a few pixels, so a double-click still opens the
// node form. The move itself is Topology.moveToContainer.

import { Topology } from './libs.js';
import { state } from './state.js';
import { toastSuccess } from './ui.js';
import { saveConfig } from './io.js';
import { renderTree } from './canvas-render.js';
import { refreshHostList } from './host-list.js';
import { updateMinimap } from './minimap.js';
import { saveStateForUndo } from './undo.js';

const THRESHOLD = 5; // pixels before a press becomes a drag

let pending = null; // { node, rowEl, startX, startY }
let ghost = null;
let highlighted = null;

function clearHighlight() {
  if (highlighted) highlighted.classList.remove('drag-over');
  highlighted = null;
}

// Where the pointer is: `{ containerId, zoneId, el }` over a container
// (zoneId null for its unassigned part or a container without zones), or
// `{ containerId: null }` over the bare canvas, or null elsewhere.
function targetAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const zoneEl = el.closest('.vlan-zone');
  const containerEl = el.closest('.node-container.is-container');
  if (containerEl) {
    const containerId = containerEl.dataset.nodeId;
    if (zoneEl && zoneEl.dataset.zoneId) {
      return { containerId: containerId, zoneId: zoneEl.dataset.zoneId, el: zoneEl };
    }
    return { containerId: containerId, zoneId: null, el: zoneEl || containerEl };
  }
  if (el.closest('.node-container')) return null; // over an ordinary node
  if (el.closest('#viewport')) return { containerId: null, zoneId: null, el: null };
  return null;
}

function worldPoint(x, y) {
  const rect = document.getElementById('viewport').getBoundingClientRect();
  return {
    x: (x - rect.left - state.pointX) / state.scale,
    y: (y - rect.top - state.pointY) / state.scale
  };
}

function onMove(e) {
  if (!pending) return;
  if (!ghost) {
    if (Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY) < THRESHOLD) return;
    ghost = pending.rowEl.cloneNode(true);
    ghost.classList.add('child-node-ghost');
    ghost.style.width = pending.rowEl.getBoundingClientRect().width + 'px';
    document.body.appendChild(ghost);
    pending.rowEl.classList.add('child-node-dragging');
    document.body.style.userSelect = 'none';
  }
  ghost.style.left = e.clientX + 8 + 'px';
  ghost.style.top = e.clientY + 8 + 'px';
  const target = targetAt(e.clientX, e.clientY);
  const el = target && target.el;
  if (el !== highlighted) {
    clearHighlight();
    if (el) {
      el.classList.add('drag-over');
      highlighted = el;
    }
  }
}

async function onUp(e) {
  document.removeEventListener('mousemove', onMove);
  document.removeEventListener('mouseup', onUp);
  const drag = pending;
  const dragged = Boolean(ghost);
  pending = null;
  if (ghost) ghost.remove();
  ghost = null;
  clearHighlight();
  document.body.style.userSelect = '';
  if (!drag || !dragged) return;
  drag.rowEl.classList.remove('child-node-dragging');

  const target = targetAt(e.clientX, e.clientY);
  if (!target) return;
  const node = state.config.nodes.find((candidate) => candidate.id === drag.node.id);
  if (!node) return;
  // Check on a copy first, so a drop that changes nothing leaves no undo step.
  const probe = { nodes: state.config.nodes.map((candidate) => Object.assign({}, candidate)) };
  const point = worldPoint(e.clientX, e.clientY);
  if (!Topology.moveToContainer(probe, node.id, target.containerId, target.zoneId, point)) return;

  const container = target.containerId
    ? state.config.nodes.find((candidate) => candidate.id === target.containerId)
    : null;
  const zone =
    container && target.zoneId
      ? (container.zones || []).find((item) => item.id === target.zoneId)
      : null;
  const where = !container
    ? 'the canvas'
    : (container.name || 'container') + (zone ? ' (' + Topology.zoneBadge(zone) + ')' : '');
  saveStateForUndo(`Move "${node.name || node.id}" to ${where}`);
  Topology.moveToContainer(state.config, node.id, target.containerId, target.zoneId, point);
  await saveConfig();
  renderTree(state.config.nodes);
  refreshHostList();
  updateMinimap();
  toastSuccess('Moved', `${node.name || node.id} moved to ${where}`);
}

export function startChildDrag(e, node, rowEl) {
  if (e.button !== 0) return;
  // The container would start dragging itself otherwise.
  e.stopPropagation();
  pending = { node: node, rowEl: rowEl, startX: e.clientX, startY: e.clientY };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}
