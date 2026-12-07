// Proxmox import: puts the guests of a Proxmox VE host under its container
// node, one VLAN zone per VLAN tag, with the address and MAC the API gave.
// A guest without a tag (its VLAN set by the switch port, not by Proxmox)
// goes into a zone per IPv4 /24 instead: `192.168.30.0/24`, badge `LAN`
// until the user types its VLAN number in the container's zones.
//
// Pure functions only. app/proxmox-ui.js owns the dialog and saves the
// document; src-tauri/src/proxmox.rs gives each guest `{ vmid, name, type,
// status, mac, vlan, address }`.
//
// A guest already in the container (same MAC, else same name) is updated
// rather than added again: its empty address and MAC are filled and it moves
// into its VLAN zone, but its name and its other settings stay.
(function (root, factory) {
  const api = factory(root.Topology);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.ProxmoxMap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (TopologyLib) {
  'use strict';

  const Topology = TopologyLib || (typeof require === 'function' ? require('./topology.js') : null);

  // Zone colours, picked from the VLAN id so a VLAN keeps its colour.
  const ZONE_COLORS = [
    '#3b82f6',
    '#22c55e',
    '#f59e0b',
    '#a855f7',
    '#ec4899',
    '#14b8a6',
    '#ef4444',
    '#84cc16'
  ];

  function text(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function vlanOf(guest) {
    const vlan = Number(guest && guest.vlan);
    return Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null;
  }

  // `192.168.30.0/24` for an IPv4 address; the prefix is not known, /24 is
  // the usual home and lab network. Nothing for IPv6 or a name.
  function subnetOf(address) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text(address));
    if (!match) return null;
    const octets = match.slice(1, 4).map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return octets.join('.') + '.0/24';
  }

  function macOf(value) {
    const parsed = Topology.parseMac(value);
    return parsed ? parsed.toLowerCase() : null;
  }

  // The container node of this Proxmox host, created on first import.
  function ensureContainer(doc, host, center) {
    const existing = doc.nodes.find(
      (node) =>
        node.isContainer && node.containerType === 'proxmox' && String(node.address || '') === host
    );
    if (existing) return { container: existing, created: false };
    const point = center || {};
    const container = Topology.createNode({
      id: 'node_' + Date.now() + '_pve',
      name: host,
      address: host,
      icon: 'server',
      isContainer: true,
      containerType: 'proxmox',
      expanded: true,
      x: Number.isFinite(point.x) ? Math.round(point.x) : 0,
      y: Number.isFinite(point.y) ? Math.round(point.y) : 0
    });
    doc.nodes.push(container);
    return { container: container, created: true };
  }

  // The zone of this VLAN in the container, created when missing. A zone the
  // user made for the same VLAN id is reused, whatever its name.
  function ensureZone(container, vlan) {
    if (!Array.isArray(container.zones)) container.zones = [];
    const existing = container.zones.find((zone) => Number(zone.vlanId) === vlan);
    if (existing) return existing;
    const zone = {
      id: 'zone_' + container.id + '_vlan' + vlan,
      vlanId: vlan,
      name: 'VLAN ' + vlan,
      color: ZONE_COLORS[vlan % ZONE_COLORS.length]
    };
    container.zones.push(zone);
    container.zones.sort((a, b) => (Number(a.vlanId) || 0) - (Number(b.vlanId) || 0));
    return zone;
  }

  // The zone of this subnet, made by an earlier import (same `subnet`) or
  // created now.
  function ensureSubnetZone(container, subnet) {
    if (!Array.isArray(container.zones)) container.zones = [];
    const existing = container.zones.find((zone) => zone.subnet === subnet);
    if (existing) return existing;
    const third = Number(subnet.split('.')[2]) || 0;
    const zone = {
      id: 'zone_' + container.id + '_net_' + subnet.replace(/\W+/g, '_').replace(/_+$/, ''),
      name: subnet,
      subnet: subnet,
      color: ZONE_COLORS[third % ZONE_COLORS.length]
    };
    container.zones.push(zone);
    return zone;
  }

  function findGuestNode(doc, container, guest) {
    const children = doc.nodes.filter((node) => node.containerId === container.id);
    const mac = macOf(guest.mac);
    if (mac) {
      const byMac = children.find((node) => node.mac && macOf(node.mac) === mac);
      if (byMac) return byMac;
    }
    const name = text(guest.name).toLowerCase();
    if (!name) return null;
    return (
      children.find((node) => text(node.name).toLowerCase() === name) ||
      // A name given by hand often adds the kind: "LXC Zulip" for "zulip".
      children.find((node) => {
        const words = text(node.name).toLowerCase().split(/\s+/);
        return words.length > 1 && words[words.length - 1] === name && !node.mac;
      }) ||
      null
    );
  }

  // Applies the selected guests to `doc` (changed in place). Returns
  // `{ container, added, updated, zones }`.
  function applyGuests(doc, host, guests, center) {
    if (!Array.isArray(doc.nodes)) doc.nodes = [];
    const { container } = ensureContainer(doc, host, center);
    const zonesBefore = (container.zones || []).length;
    const stats = { container: container, added: 0, updated: 0, zones: 0 };
    const stamp = Date.now();
    (guests || []).forEach((guest, index) => {
      if (!guest || typeof guest !== 'object') return;
      const vlan = vlanOf(guest);
      const address = text(guest.address);
      const mac = macOf(guest.mac);
      const existing = findGuestNode(doc, container, guest);
      // No tag: the subnet of the reported address, else of the address
      // already typed on the node.
      const subnet =
        vlan === null ? subnetOf(address) || subnetOf(existing && existing.address) : null;
      const zone =
        vlan !== null
          ? ensureZone(container, vlan)
          : subnet
            ? ensureSubnetZone(container, subnet)
            : null;
      if (existing) {
        if (!text(existing.address) && address) existing.address = address;
        if (!existing.mac && mac) existing.mac = mac;
        if (zone) existing.zoneId = zone.id;
        stats.updated += 1;
        return;
      }
      const node = Topology.createNode({
        id: 'node_' + stamp + '_' + index,
        name: text(guest.name) || String(guest.type || 'guest') + ' ' + guest.vmid,
        // Without an address (stopped VM, no guest agent) the node is not
        // monitored until one is set in the node form.
        address: address,
        icon: 'server',
        mac: mac || undefined,
        containerId: container.id,
        zoneId: zone ? zone.id : undefined
      });
      doc.nodes.push(node);
      stats.added += 1;
    });
    stats.zones = (container.zones || []).length - zonesBefore;
    if (container.zones && container.zones.length === 0) delete container.zones;
    return stats;
  }

  return {
    ensureContainer: ensureContainer,
    ensureZone: ensureZone,
    ensureSubnetZone: ensureSubnetZone,
    subnetOf: subnetOf,
    applyGuests: applyGuests
  };
});
