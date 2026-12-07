'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Topology = require('../renderer/js/topology.js');
const ProxmoxMap = require('../renderer/js/proxmox-map.js');

function guests() {
  return [
    {
      vmid: 101,
      name: 'zulip',
      type: 'lxc',
      status: 'running',
      mac: 'BC:24:11:AA:BB:01',
      vlan: 30,
      address: '192.168.30.137'
    },
    {
      vmid: 102,
      name: 'chatto',
      type: 'lxc',
      status: 'running',
      mac: 'bc:24:11:aa:bb:02',
      vlan: 30,
      address: '192.168.30.207'
    },
    {
      vmid: 103,
      name: 'mail',
      type: 'lxc',
      status: 'running',
      mac: 'bc:24:11:aa:bb:03',
      vlan: 20,
      address: '10.0.20.5'
    },
    {
      vmid: 200,
      name: 'win',
      type: 'qemu',
      status: 'stopped',
      mac: 'bc:24:11:aa:bb:04',
      vlan: null,
      address: null
    }
  ];
}

function childrenOf(doc, container) {
  return doc.nodes.filter((node) => node.containerId === container.id);
}

test('guests land in one VLAN zone per tag, with address and MAC', () => {
  const doc = { nodes: [], links: [] };
  const stats = ProxmoxMap.applyGuests(doc, '192.168.30.196', guests(), { x: 100, y: 50 });
  assert.equal(stats.added, 4);
  assert.equal(stats.zones, 2);
  const container = stats.container;
  assert.equal(container.containerType, 'proxmox');
  assert.equal(container.address, '192.168.30.196');
  assert.deepEqual(
    container.zones.map((zone) => [zone.vlanId, zone.name]),
    [
      [20, 'VLAN 20'],
      [30, 'VLAN 30']
    ]
  );
  const byName = Object.fromEntries(childrenOf(doc, container).map((node) => [node.name, node]));
  const vlan30 = container.zones.find((zone) => zone.vlanId === 30);
  assert.equal(byName.zulip.zoneId, vlan30.id);
  assert.equal(byName.zulip.address, '192.168.30.137');
  assert.equal(byName.zulip.mac, 'bc:24:11:aa:bb:01');
  assert.equal(byName.mail.zoneId, container.zones.find((zone) => zone.vlanId === 20).id);
  // No tag: no zone; no address: not monitored until one is set.
  assert.equal(byName.win.zoneId, undefined);
  assert.equal(byName.win.address, '');
});

test('importing again updates the guests already there instead of adding them', () => {
  const doc = { nodes: [], links: [] };
  ProxmoxMap.applyGuests(doc, 'pve', guests());
  const container = doc.nodes.find((node) => node.isContainer);
  const zulip = childrenOf(doc, container).find((node) => node.name === 'zulip');
  zulip.name = 'Zulip (prod)';
  const stats = ProxmoxMap.applyGuests(doc, 'pve', guests());
  assert.equal(stats.added, 0);
  assert.equal(stats.updated, 4);
  assert.equal(stats.zones, 0);
  assert.equal(childrenOf(doc, container).length, 4);
  assert.equal(zulip.name, 'Zulip (prod)');
  assert.equal(doc.nodes.filter((node) => node.isContainer).length, 1);
});

test('guests added by hand before are found by name and completed', () => {
  const doc = { nodes: [], links: [] };
  const { container } = ProxmoxMap.ensureContainer(doc, '192.168.30.197');
  const handMade = Topology.createNode({
    id: 'lxc1',
    name: 'LXC Zulip',
    address: '',
    containerId: container.id
  });
  const withAddress = Topology.createNode({
    id: 'lxc2',
    name: 'chatto',
    address: '192.168.30.250',
    containerId: container.id
  });
  doc.nodes.push(handMade, withAddress);
  const stats = ProxmoxMap.applyGuests(doc, '192.168.30.197', guests().slice(0, 2));
  assert.equal(stats.added, 0);
  assert.equal(stats.updated, 2);
  assert.equal(handMade.name, 'LXC Zulip');
  assert.equal(handMade.address, '192.168.30.137');
  assert.equal(handMade.mac, 'bc:24:11:aa:bb:01');
  // An address set by hand is kept.
  assert.equal(withAddress.address, '192.168.30.250');
  assert.equal(handMade.zoneId, withAddress.zoneId);
});

test('a zone the user made for the same VLAN is reused', () => {
  const doc = { nodes: [], links: [] };
  const { container } = ProxmoxMap.ensureContainer(doc, 'pve');
  container.zones = [{ id: 'mine', vlanId: 30, name: 'Services', color: '#000000' }];
  const stats = ProxmoxMap.applyGuests(doc, 'pve', guests().slice(0, 1));
  assert.equal(stats.zones, 0);
  assert.equal(container.zones.length, 1);
  assert.equal(childrenOf(doc, container)[0].zoneId, 'mine');
});

test('a container without any VLAN keeps no empty zone list', () => {
  const doc = { nodes: [], links: [] };
  const stats = ProxmoxMap.applyGuests(doc, 'pve', [guests()[3]]);
  assert.equal(stats.container.zones, undefined);
});

test('the imported document still loads', () => {
  const doc = Topology.emptyDocument();
  ProxmoxMap.applyGuests(doc, '192.168.30.196', guests());
  const loaded = Topology.read(JSON.parse(JSON.stringify(doc)));
  assert.ok(loaded.ok);
  const container = loaded.document.nodes.find((node) => node.isContainer);
  assert.equal(container.zones.length, 2);
  assert.equal(loaded.document.nodes.filter((node) => node.zoneId).length, 3);
});

test('guests without a VLAN tag are grouped by their /24 subnet', () => {
  const doc = { nodes: [], links: [] };
  const untagged = [
    { vmid: 1, name: 'zulip', type: 'lxc', mac: 'bc:24:11:00:00:01', address: '192.168.30.137' },
    { vmid: 2, name: 'chatto', type: 'lxc', mac: 'bc:24:11:00:00:02', address: '192.168.30.207' },
    { vmid: 3, name: 'dns', type: 'lxc', mac: 'bc:24:11:00:00:03', address: '192.168.0.220' },
    { vmid: 4, name: 'ovh-sync', type: 'lxc', mac: 'bc:24:11:00:00:04', address: null }
  ];
  const stats = ProxmoxMap.applyGuests(doc, 'pve', untagged);
  assert.equal(stats.zones, 2);
  const container = stats.container;
  const names = container.zones.map((zone) => zone.name).sort();
  assert.deepEqual(names, ['192.168.0.0/24', '192.168.30.0/24']);
  const net30 = container.zones.find((zone) => zone.subnet === '192.168.30.0/24');
  assert.equal(net30.vlanId, undefined);
  assert.equal(Topology.zoneBadge(net30), 'LAN');
  const byName = Object.fromEntries(childrenOf(doc, container).map((node) => [node.name, node]));
  assert.equal(byName.zulip.zoneId, net30.id);
  assert.equal(byName.chatto.zoneId, net30.id);
  assert.notEqual(byName.dns.zoneId, net30.id);
  // No address anywhere: no zone.
  assert.equal(byName['ovh-sync'].zoneId, undefined);

  // The user gives the zone its VLAN number: a tagged guest of VLAN 30
  // and a second import both land in the same zone.
  net30.vlanId = 30;
  assert.equal(Topology.zoneBadge(net30), 'VLAN 30');
  const again = ProxmoxMap.applyGuests(doc, 'pve', [
    untagged[0],
    {
      vmid: 5,
      name: 'new',
      type: 'lxc',
      mac: 'bc:24:11:00:00:05',
      vlan: 30,
      address: '192.168.30.50'
    }
  ]);
  assert.equal(again.zones, 0);
  assert.equal(childrenOf(doc, container).find((node) => node.name === 'new').zoneId, net30.id);
});

test('a guest whose address was typed by hand is filed by that address', () => {
  const doc = { nodes: [], links: [] };
  const { container } = ProxmoxMap.ensureContainer(doc, 'pve');
  const node = Topology.createNode({
    id: 'ovh',
    name: 'LXC Ovh sync',
    address: '192.168.30.116',
    containerId: container.id
  });
  doc.nodes.push(node);
  ProxmoxMap.applyGuests(doc, 'pve', [{ vmid: 9, name: 'sync', type: 'lxc', address: null }]);
  // "LXC Ovh sync" ends with the guest name "sync": matched, then filed.
  assert.equal(container.zones[0].subnet, '192.168.30.0/24');
  assert.equal(node.zoneId, container.zones[0].id);
});

test('subnetOf reads an IPv4 address only', () => {
  assert.equal(ProxmoxMap.subnetOf('10.0.20.5'), '10.0.20.0/24');
  assert.equal(ProxmoxMap.subnetOf(' 192.168.30.116 '), '192.168.30.0/24');
  assert.equal(ProxmoxMap.subnetOf('2001:db8::1'), null);
  assert.equal(ProxmoxMap.subnetOf('pve.lan'), null);
  assert.equal(ProxmoxMap.subnetOf('300.1.1.1'), null);
  assert.equal(ProxmoxMap.subnetOf(''), null);
});

test('zone badges never read VLAN undefined', () => {
  assert.equal(Topology.zoneBadge({ vlanId: 10 }), 'VLAN 10');
  assert.equal(Topology.zoneBadge({ vlanId: '20' }), 'VLAN 20');
  assert.equal(Topology.zoneBadge({ vlanId: 0 }), 'LAN');
  assert.equal(Topology.zoneBadge({}), 'LAN');
  assert.equal(Topology.zoneBadge(null), 'LAN');
});
