// UniFi import: turns what the controller reports (devices, clients and who
// is plugged into what) into nodes, cables and positions on the canvas.
//
// Pure functions only. app/unifi-ui.js owns the dialog and saves the
// document; src-tauri/src/unifi.rs talks to the controller and hands over
// this shape:
//
//   devices: [{ id, name, model, mac, ip, state, kind, uplinkDeviceId,
//               uplinkPort, uplinkSpeedMbps }]
//   clients: [{ id, name, mac, ip, type, uplinkDeviceId, uplinkPort }]
//
// `kind` is gateway, switch, ap or other; a client `type` is WIRED,
// WIRELESS, VPN or TELEPORT. An existing node is found by MAC, then by
// address, and keeps its name and position: importing twice adds nothing.
(function (root, factory) {
  const api = factory(root.Topology, root.Discovery);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.UnifiMap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (TopologyLib, DiscoveryLib) {
  'use strict';

  const Topology = TopologyLib || (typeof require === 'function' ? require('./topology.js') : null);
  const Discovery =
    DiscoveryLib || (typeof require === 'function' ? require('./discovery.js') : null);

  const DEVICE_ICONS = { gateway: 'router', switch: 'network', ap: 'wifi', other: 'box' };
  // Layout in world pixels.
  const LEVEL_GAP = 240; // between a device and what hangs below it
  const CELL_X = 170; // one client
  const CELL_Y = 130;
  const CLIENT_COLUMNS = 6;
  const DEVICE_WIDTH = 220; // a device with nothing below it
  const SUBTREE_GAP = 80;
  const MARGIN = 400; // between the import and the nodes already there
  // A node with N numbered ports on its bottom side is (N + 1) * 56 px wide
  // (TopologyCanvas.nodeSize): its subtree needs at least that much room.
  const PORT_SPACING = 56;

  function text(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  // A MAC the controller reports, in the `aa:bb:cc:dd:ee:ff` form nodes keep.
  function macOf(value) {
    const parsed = Topology.parseMac(value);
    return parsed ? parsed.toLowerCase() : null;
  }

  // Locally administered (bit 0x02 of the first octet): Wi-Fi private
  // addresses, which change and say nothing about the device.
  function isRandomMac(mac) {
    const value = macOf(mac);
    if (!value) return false;
    return (parseInt(value.slice(0, 2), 16) & 0x02) !== 0;
  }

  function speedLabel(mbps) {
    const value = Number(mbps);
    if (!Number.isFinite(value) || value <= 0) return null;
    const known = { 100: '100M', 1000: '1G', 2500: '2.5G', 5000: '5G', 10000: '10G' };
    if (known[value]) return known[value];
    if (value >= 1000) return value / 1000 + 'G';
    return value + 'M';
  }

  // The clients worth a node, given the dialog options.
  function selectClients(clients, options) {
    const opts = options || {};
    return (clients || []).filter((client) => {
      if (!client || typeof client !== 'object') return false;
      const type = text(client.type).toUpperCase();
      if (type === 'VPN' || type === 'TELEPORT') return false;
      if (type === 'WIRELESS' && opts.includeWireless === false) return false;
      if (opts.includeRandomMac === false && isRandomMac(client.mac)) return false;
      return Boolean(macOf(client.mac) || text(client.ip));
    });
  }

  // Everything to place, devices first: `{ key, name, mac, ip, icon,
  // uplinkKey, uplinkPort, medium, speed, isDevice }`.
  function entries(data, options) {
    const devices = Array.isArray(data && data.devices) ? data.devices : [];
    const byId = new Map();
    const list = [];
    devices.forEach((device) => {
      if (!device || typeof device !== 'object' || !text(device.id)) return;
      const key = 'device:' + text(device.id);
      if (byId.has(key)) return;
      const kind = DEVICE_ICONS[device.kind] ? device.kind : 'other';
      const entry = {
        key: key,
        name: text(device.name) || text(device.model) || 'UniFi device',
        mac: macOf(device.mac),
        ip: text(device.ip),
        icon: DEVICE_ICONS[kind],
        kind: kind,
        uplinkKey: text(device.uplinkDeviceId) ? 'device:' + text(device.uplinkDeviceId) : null,
        uplinkPort: Number.isInteger(device.uplinkPort) ? device.uplinkPort : null,
        medium: null,
        speed: speedLabel(device.uplinkSpeedMbps),
        isDevice: true
      };
      byId.set(key, entry);
      list.push(entry);
    });
    selectClients(data && data.clients, options).forEach((client, index) => {
      const mac = macOf(client.mac);
      const key = 'client:' + (text(client.id) || mac || text(client.ip) || String(index));
      if (byId.has(key)) return;
      const wireless = text(client.type).toUpperCase() === 'WIRELESS';
      const ip = text(client.ip);
      const name = text(client.name);
      const entry = {
        key: key,
        name: name || (ip ? 'Client ' + ip : 'Client ' + (mac || index)),
        mac: mac,
        ip: ip,
        icon: Discovery.suggestIcon({ hostname: name.replace(/\s+/g, '-'), vendor: client.vendor }),
        kind: 'client',
        uplinkKey: text(client.uplinkDeviceId) ? 'device:' + text(client.uplinkDeviceId) : null,
        uplinkPort: Number.isInteger(client.uplinkPort) ? client.uplinkPort : null,
        medium: wireless ? 'WiFi' : null,
        speed: null,
        isDevice: false
      };
      byId.set(key, entry);
      list.push(entry);
    });
    // An uplink the controller did not list (another site, removed) is
    // dropped rather than pointing nowhere; so is a loop.
    list.forEach((entry) => {
      if (entry.uplinkKey && (!byId.has(entry.uplinkKey) || entry.uplinkKey === entry.key)) {
        entry.uplinkKey = null;
      }
    });
    breakCycles(list, byId);
    return list;
  }

  function breakCycles(list, byId) {
    list.forEach((entry) => {
      const seen = new Set([entry.key]);
      let current = entry;
      while (current.uplinkKey) {
        if (seen.has(current.uplinkKey)) {
          current.uplinkKey = null;
          break;
        }
        seen.add(current.uplinkKey);
        current = byId.get(current.uplinkKey);
      }
    });
  }

  function findNode(nodes, entry) {
    if (entry.mac) {
      const byMac = nodes.find((node) => node.mac && macOf(node.mac) === entry.mac);
      if (byMac) return byMac;
    }
    if (entry.ip) {
      const address = Discovery.canonicalAddress(entry.ip);
      const byIp = nodes.find(
        (node) => !node.isContainer && Discovery.canonicalAddress(node.address) === address
      );
      if (byIp) return byIp;
    }
    return null;
  }

  function nodeId(entry, nodes) {
    const base =
      'node_unifi_' + (entry.mac ? entry.mac.replace(/:/g, '') : entry.key.replace(/\W+/g, '_'));
    if (!nodes.some((node) => node.id === base)) return base;
    let suffix = 2;
    while (nodes.some((node) => node.id === base + '_' + suffix)) suffix += 1;
    return base + '_' + suffix;
  }

  // Width each entry needs below itself: its clients in a block of
  // CLIENT_COLUMNS, its devices side by side.
  function measure(entry, childrenOf, widths) {
    if (widths.has(entry.key)) return widths.get(entry.key);
    const children = childrenOf.get(entry.key) || [];
    const devices = children.filter((child) => child.isDevice);
    const clients = children.filter((child) => !child.isDevice);
    const clientWidth = Math.min(clients.length, CLIENT_COLUMNS) * CELL_X;
    let deviceWidth = 0;
    devices.forEach((child, index) => {
      deviceWidth += measure(child, childrenOf, widths) + (index > 0 ? SUBTREE_GAP : 0);
    });
    const ports = new Set(
      children
        .filter((child) => Number.isInteger(child.uplinkPort))
        .map((child) => child.uplinkPort)
    ).size;
    const ownWidth = ports > 0 ? (ports + 1) * PORT_SPACING + SUBTREE_GAP : 0;
    const width = Math.max(DEVICE_WIDTH, ownWidth, clientWidth, deviceWidth);
    widths.set(entry.key, width);
    return width;
  }

  // Positions for every entry: each root at the top of its own column, its
  // clients in a grid under it, then its devices side by side below that.
  function layout(list) {
    const childrenOf = new Map();
    list.forEach((entry) => {
      if (!entry.uplinkKey) return;
      if (!childrenOf.has(entry.uplinkKey)) childrenOf.set(entry.uplinkKey, []);
      childrenOf.get(entry.uplinkKey).push(entry);
    });
    const widths = new Map();
    const positions = new Map();
    // Devices before loose clients, gateways first.
    const rank = (entry) => (entry.kind === 'gateway' ? 0 : entry.isDevice ? 1 : 2);
    const roots = list.filter((entry) => !entry.uplinkKey).sort((a, b) => rank(a) - rank(b));

    function place(entry, left, top) {
      const width = measure(entry, childrenOf, widths);
      positions.set(entry.key, { x: left + width / 2, y: top });
      const children = childrenOf.get(entry.key) || [];
      const clients = children.filter((child) => !child.isDevice);
      const devices = children.filter((child) => child.isDevice);
      const columns = Math.min(clients.length, CLIENT_COLUMNS);
      const gridLeft = left + width / 2 - (columns * CELL_X) / 2 + CELL_X / 2;
      clients.forEach((client, index) => {
        positions.set(client.key, {
          x: gridLeft + (index % CLIENT_COLUMNS) * CELL_X,
          y: top + LEVEL_GAP + Math.floor(index / CLIENT_COLUMNS) * CELL_Y
        });
      });
      const rows = Math.ceil(clients.length / CLIENT_COLUMNS);
      const deviceTop = top + LEVEL_GAP + (rows > 0 ? rows * CELL_Y + LEVEL_GAP / 2 : 0);
      let deviceWidth = 0;
      devices.forEach((child, index) => {
        deviceWidth += measure(child, childrenOf, widths) + (index > 0 ? SUBTREE_GAP : 0);
      });
      let cursor = left + (width - deviceWidth) / 2;
      devices.forEach((child) => {
        place(child, cursor, deviceTop);
        cursor += measure(child, childrenOf, widths) + SUBTREE_GAP;
      });
    }

    // Loose clients (no known uplink) share one grid after the trees.
    const looseClients = roots.filter((entry) => !entry.isDevice);
    const treeRoots = roots.filter((entry) => entry.isDevice);
    let cursor = 0;
    treeRoots.forEach((entry) => {
      place(entry, cursor, 0);
      cursor += measure(entry, childrenOf, widths) + SUBTREE_GAP * 2;
    });
    looseClients.forEach((entry, index) => {
      positions.set(entry.key, {
        x: cursor + (index % CLIENT_COLUMNS) * CELL_X + CELL_X / 2,
        y: Math.floor(index / CLIENT_COLUMNS) * CELL_Y
      });
    });
    return positions;
  }

  // Where the import goes: under a root that is already on the canvas,
  // else to the right of everything already there.
  function origin(list, positions, matched, nodes) {
    const anchor = list.find((entry) => matched.has(entry.key) && !entry.uplinkKey);
    if (anchor) {
      const node = matched.get(anchor.key);
      const planned = positions.get(anchor.key);
      if (Number.isFinite(node.x) && Number.isFinite(node.y)) {
        return { dx: node.x - planned.x, dy: node.y - planned.y };
      }
    }
    const placed = nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
    if (placed.length === 0) return { dx: 0, dy: 0 };
    let minX = Infinity;
    positions.forEach((point) => {
      minX = Math.min(minX, point.x);
    });
    const maxX = Math.max(...placed.map((node) => node.x));
    const minY = Math.min(...placed.map((node) => node.y));
    return { dx: maxX + MARGIN - minX, dy: minY };
  }

  // The port a cable leaves the parent by: `Port 5` on its bottom side when
  // the controller gives the number, else the parent's default output.
  function parentPort(parent, number) {
    if (!Number.isInteger(number)) return null;
    if (!Array.isArray(parent.ports)) parent.ports = [];
    const id = parent.id + '_p' + number;
    if (!parent.ports.some((port) => port.id === id)) {
      parent.ports.push({ id: id, name: 'Port ' + number, side: 'bottom' });
    }
    return id;
  }

  // Applies the controller's view to `doc` (changed in place) and returns
  // `{ added, matched, linked, kept }`. `options.replaceLinks` (default
  // true) moves a node whose cable the controller sees elsewhere; otherwise
  // a node that already has a parent keeps it.
  function applyImport(doc, data, options) {
    const opts = options || {};
    if (!Array.isArray(doc.nodes)) doc.nodes = [];
    if (!Array.isArray(doc.links)) doc.links = [];
    const list = entries(data, opts);
    const nodesByKey = new Map();
    const matched = new Map();
    const stats = { added: 0, matched: 0, linked: 0, kept: 0 };

    list.forEach((entry) => {
      const existing = findNode(doc.nodes, entry);
      if (existing) {
        if (!existing.mac && entry.mac) existing.mac = entry.mac;
        if (!text(existing.address) && entry.ip) existing.address = entry.ip;
        nodesByKey.set(entry.key, existing);
        matched.set(entry.key, existing);
        stats.matched += 1;
      }
    });

    const positions = layout(list);
    const shift = origin(list, positions, matched, doc.nodes);

    list.forEach((entry) => {
      if (nodesByKey.has(entry.key)) return;
      const point = positions.get(entry.key) || { x: 0, y: 0 };
      const node = Topology.createNode({
        id: nodeId(entry, doc.nodes),
        name: entry.name,
        address: entry.ip,
        icon: entry.icon,
        mac: entry.mac || undefined,
        x: Math.round(point.x + shift.dx),
        y: Math.round(point.y + shift.dy)
      });
      doc.nodes.push(node);
      nodesByKey.set(entry.key, node);
      stats.added += 1;
    });

    const replace = opts.replaceLinks !== false;
    list.forEach((entry) => {
      if (!entry.uplinkKey) return;
      const child = nodesByKey.get(entry.key);
      const parent = nodesByKey.get(entry.uplinkKey);
      if (!child || !parent || child.id === parent.id) return;
      const current = Topology.parentNodeId(doc, child.id, 'primary');
      if (current && current !== parent.id && !replace) {
        stats.kept += 1;
        return;
      }
      Topology.setParent(doc, child.id, 'primary', parent.id);
      const cable = Topology.primaryCable(doc, child.id);
      if (!cable) return;
      const portId = parentPort(parent, entry.uplinkPort);
      if (portId) cable.sourcePortId = portId;
      if (entry.medium) cable.medium = entry.medium;
      if (entry.speed) cable.speed = entry.speed;
      stats.linked += 1;
    });
    doc.ports = Topology.collectPorts(doc.nodes);
    return stats;
  }

  // Counts for the dialog before anything is added.
  function preview(doc, data, options) {
    const list = entries(data, options);
    const nodes = (doc && doc.nodes) || [];
    let existing = 0;
    list.forEach((entry) => {
      if (findNode(nodes, entry)) existing += 1;
    });
    const devices = list.filter((entry) => entry.isDevice).length;
    return {
      devices: devices,
      clients: list.length - devices,
      existing: existing,
      links: list.filter((entry) => entry.uplinkKey).length
    };
  }

  return {
    isRandomMac: isRandomMac,
    speedLabel: speedLabel,
    selectClients: selectClients,
    entries: entries,
    layout: layout,
    applyImport: applyImport,
    preview: preview
  };
});
