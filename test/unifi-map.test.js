'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Topology = require('../renderer/js/topology.js');
const UnifiMap = require('../renderer/js/unifi-map.js');

function emptyDoc() {
  return { nodes: [], links: [], ports: [] };
}

// Gateway <- switch (port 1 of the gateway) <- AP (port 8 of the switch),
// a wired NAS on switch port 3, a phone on the AP, a VPN client.
function network() {
  return {
    devices: [
      { id: 'gw', name: 'UCG Ultra', mac: '74:83:C2:00:00:01', ip: '192.168.1.1', kind: 'gateway' },
      {
        id: 'sw',
        name: 'USW Lite 8',
        mac: '74:83:c2:00:00:02',
        ip: '192.168.1.2',
        kind: 'switch',
        uplinkDeviceId: 'gw',
        uplinkPort: 1,
        uplinkSpeedMbps: 1000
      },
      {
        id: 'ap',
        name: 'U6 Lite',
        mac: '74:83:c2:00:00:03',
        ip: '192.168.1.3',
        kind: 'ap',
        uplinkDeviceId: 'sw',
        uplinkPort: 8,
        uplinkSpeedMbps: 2500
      }
    ],
    clients: [
      {
        id: 'c1',
        name: 'nas',
        mac: '00:11:32:aa:bb:cc',
        ip: '192.168.1.20',
        type: 'WIRED',
        uplinkDeviceId: 'sw',
        uplinkPort: 3
      },
      {
        id: 'c2',
        name: 'Pixel',
        mac: '3a:11:22:33:44:55',
        ip: '192.168.1.50',
        type: 'WIRELESS',
        uplinkDeviceId: 'ap'
      },
      { id: 'c3', name: 'laptop', mac: '00:aa:bb:cc:dd:ee', type: 'VPN' }
    ]
  };
}

function byName(doc, name) {
  return doc.nodes.find((node) => node.name === name);
}

test('builds the tree the controller reports, with ports, medium and speed', () => {
  const doc = emptyDoc();
  const stats = UnifiMap.applyImport(doc, network());
  assert.deepEqual(stats, { added: 5, matched: 0, linked: 4, kept: 0 });

  const gw = byName(doc, 'UCG Ultra');
  const sw = byName(doc, 'USW Lite 8');
  const ap = byName(doc, 'U6 Lite');
  const nas = byName(doc, 'nas');
  const phone = byName(doc, 'Pixel');
  assert.equal(gw.icon, 'router');
  assert.equal(sw.icon, 'network');
  assert.equal(ap.icon, 'wifi');
  assert.equal(nas.icon, 'hard-drive');
  assert.equal(gw.mac, '74:83:c2:00:00:01');
  assert.equal(gw.address, '192.168.1.1');

  assert.equal(Topology.parentNodeId(doc, sw.id, 'primary'), gw.id);
  assert.equal(Topology.parentNodeId(doc, ap.id, 'primary'), sw.id);
  assert.equal(Topology.parentNodeId(doc, nas.id, 'primary'), sw.id);
  assert.equal(Topology.parentNodeId(doc, phone.id, 'primary'), ap.id);
  assert.equal(Topology.parentNodeId(doc, gw.id, 'primary'), null);

  const toAp = Topology.primaryCable(doc, ap.id);
  assert.equal(toAp.sourcePortId, sw.id + '_p8');
  assert.equal(toAp.speed, '2.5G');
  assert.ok(sw.ports.some((port) => port.id === sw.id + '_p8' && port.name === 'Port 8'));
  assert.equal(Topology.primaryCable(doc, nas.id).sourcePortId, sw.id + '_p3');
  assert.equal(Topology.primaryCable(doc, phone.id).medium, 'WiFi');
  assert.ok(doc.ports.some((port) => port.id === sw.id + '_p3' && port.nodeId === sw.id));
});

test('lays the tree out top-down without two nodes on the same spot', () => {
  const doc = emptyDoc();
  UnifiMap.applyImport(doc, network());
  const gw = byName(doc, 'UCG Ultra');
  const sw = byName(doc, 'USW Lite 8');
  const ap = byName(doc, 'U6 Lite');
  const phone = byName(doc, 'Pixel');
  assert.ok(gw.y < sw.y && sw.y < ap.y && ap.y < phone.y);
  const spots = new Set(doc.nodes.map((node) => node.x + ',' + node.y));
  assert.equal(spots.size, doc.nodes.length);
  doc.nodes.forEach((node) => {
    assert.ok(Number.isInteger(node.x) && Number.isInteger(node.y));
  });
});

test('a second import adds nothing and keeps what the user moved or renamed', () => {
  const doc = emptyDoc();
  UnifiMap.applyImport(doc, network());
  const sw = byName(doc, 'USW Lite 8');
  sw.name = 'Office switch';
  sw.x = 9999;
  const links = doc.links.length;
  const stats = UnifiMap.applyImport(doc, network());
  assert.equal(stats.added, 0);
  assert.equal(stats.matched, 5);
  assert.equal(doc.nodes.length, 5);
  assert.equal(doc.links.length, links);
  assert.equal(sw.name, 'Office switch');
  assert.equal(sw.x, 9999);
});

test('existing nodes are matched by MAC, then by address, and hang the import under them', () => {
  const doc = emptyDoc();
  const router = Topology.createNode({
    id: 'mine',
    name: 'My router',
    address: '192.168.1.1',
    x: 5000,
    y: -200
  });
  const nas = Topology.createNode({
    id: 'nas',
    name: 'Storage',
    address: '10.9.9.9',
    mac: '00-11-32-AA-BB-CC',
    x: 0,
    y: 0
  });
  doc.nodes.push(router, nas);
  const stats = UnifiMap.applyImport(doc, network());
  assert.equal(stats.matched, 2);
  assert.equal(stats.added, 3);
  assert.equal(router.mac, '74:83:c2:00:00:01');
  assert.equal(router.name, 'My router');
  assert.equal(nas.address, '10.9.9.9');
  // The gateway was already placed: the new switch goes below it.
  const sw = byName(doc, 'USW Lite 8');
  assert.equal(Topology.parentNodeId(doc, sw.id, 'primary'), 'mine');
  assert.ok(sw.y > router.y);
  assert.ok(Math.abs(sw.x - router.x) < 1000);
});

test('replaceLinks false keeps a parent the user chose', () => {
  const doc = emptyDoc();
  const other = Topology.createNode({ id: 'other', name: 'Old switch', x: 0, y: 0 });
  const nas = Topology.createNode({
    id: 'nas',
    name: 'nas',
    mac: '00:11:32:aa:bb:cc',
    x: 0,
    y: 200
  });
  doc.nodes.push(other, nas);
  Topology.setParent(doc, 'nas', 'primary', 'other');
  const stats = UnifiMap.applyImport(doc, network(), { replaceLinks: false });
  assert.equal(stats.kept, 1);
  assert.equal(Topology.parentNodeId(doc, 'nas', 'primary'), 'other');

  UnifiMap.applyImport(doc, network());
  assert.equal(Topology.parentNodeId(doc, 'nas', 'primary'), byName(doc, 'USW Lite 8').id);
});

test('client options: no VPN, optional Wi-Fi, optional private MAC addresses', () => {
  const data = network();
  assert.deepEqual(
    UnifiMap.selectClients(data.clients).map((client) => client.id),
    ['c1', 'c2']
  );
  assert.deepEqual(
    UnifiMap.selectClients(data.clients, { includeWireless: false }).map((client) => client.id),
    ['c1']
  );
  // 3a:… is locally administered: a Wi-Fi private address.
  assert.ok(UnifiMap.isRandomMac('3a:11:22:33:44:55'));
  assert.ok(!UnifiMap.isRandomMac('00:11:32:aa:bb:cc'));
  assert.deepEqual(
    UnifiMap.selectClients(data.clients, { includeRandomMac: false }).map((client) => client.id),
    ['c1']
  );
});

test('a broken uplink or a loop never points nowhere', () => {
  const doc = emptyDoc();
  const stats = UnifiMap.applyImport(doc, {
    devices: [
      { id: 'a', name: 'A', mac: '74:83:c2:00:00:0a', kind: 'switch', uplinkDeviceId: 'b' },
      { id: 'b', name: 'B', mac: '74:83:c2:00:00:0b', kind: 'switch', uplinkDeviceId: 'a' },
      { id: 'c', name: 'C', mac: '74:83:c2:00:00:0c', kind: 'ap', uplinkDeviceId: 'gone' },
      { id: 'd', name: 'D', mac: '74:83:c2:00:00:0d', kind: 'ap', uplinkDeviceId: 'd' }
    ],
    clients: [
      { id: 'x', mac: '00:11:22:33:44:55', ip: '10.0.0.9', type: 'WIRED', uplinkDeviceId: 'gone' }
    ]
  });
  assert.equal(stats.added, 5);
  assert.equal(stats.linked, 1);
  assert.equal(byName(doc, 'Client 10.0.0.9').address, '10.0.0.9');
  doc.links.forEach((link) => {
    assert.ok(doc.nodes.some((node) => node.id === link.sourceNodeId));
    assert.ok(doc.nodes.some((node) => node.id === link.targetNodeId));
  });
});

test('the import lands to the right of the nodes already on the canvas', () => {
  const doc = emptyDoc();
  doc.nodes.push(
    Topology.createNode({ id: 'far', name: 'Far', address: '8.8.8.8', x: 3000, y: 100 })
  );
  UnifiMap.applyImport(doc, network());
  doc.nodes
    .filter((node) => node.id !== 'far')
    .forEach((node) => assert.ok(node.x > 3000, node.name + ' at ' + node.x));
});

test('the preview counts what would be added', () => {
  const doc = emptyDoc();
  doc.nodes.push(Topology.createNode({ id: 'mine', address: '192.168.1.1' }));
  assert.deepEqual(UnifiMap.preview(doc, network()), {
    devices: 3,
    clients: 2,
    existing: 1,
    links: 4
  });
});

test('the imported document still loads', () => {
  const doc = Topology.emptyDocument();
  UnifiMap.applyImport(doc, network());
  const loaded = Topology.read(JSON.parse(JSON.stringify(doc)));
  assert.equal(loaded.document.nodes.length, 5);
  assert.equal(loaded.document.links.length, 4);
});

test('link speeds use the labels of the cable form', () => {
  assert.equal(UnifiMap.speedLabel(100), '100M');
  assert.equal(UnifiMap.speedLabel(1000), '1G');
  assert.equal(UnifiMap.speedLabel(10000), '10G');
  assert.equal(UnifiMap.speedLabel(0), null);
  assert.equal(UnifiMap.speedLabel('x'), null);
});

test('a switch with many numbered ports gets room for its wider node', () => {
  const clients = [];
  for (let port = 1; port <= 16; port += 1) {
    clients.push({
      id: 'c' + port,
      name: 'host' + port,
      mac: '00:11:22:33:44:' + String(port).padStart(2, '0'),
      type: 'WIRED',
      uplinkDeviceId: 'sw',
      uplinkPort: port
    });
  }
  const data = {
    devices: [
      { id: 'gw', name: 'GW', mac: '74:83:c2:00:00:01', kind: 'gateway' },
      {
        id: 'sw',
        name: 'SW',
        mac: '74:83:c2:00:00:02',
        kind: 'switch',
        uplinkDeviceId: 'gw',
        uplinkPort: 1
      },
      {
        id: 'ap',
        name: 'AP',
        mac: '74:83:c2:00:00:03',
        kind: 'ap',
        uplinkDeviceId: 'gw',
        uplinkPort: 2
      }
    ],
    clients: clients
  };
  const doc = { nodes: [], links: [], ports: [] };
  UnifiMap.applyImport(doc, data);
  const sw = doc.nodes.find((node) => node.name === 'SW');
  const ap = doc.nodes.find((node) => node.name === 'AP');
  // The switch box is (16 + 1) * 56 px wide: the AP sits clear of it.
  assert.ok(Math.abs(ap.x - sw.x) > (17 * 56) / 2, 'switch ' + sw.x + ', AP ' + ap.x);
});
