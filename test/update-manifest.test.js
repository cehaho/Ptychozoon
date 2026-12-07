'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const script = path.join(__dirname, '..', 'scripts', 'update-manifest.js');
const baseUrl = 'https://github.com/cehaho/Ptychozoon/releases/download/v1.2.0';

function workspace(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ptycho-manifest-'));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function generate(root) {
  const out = path.join(root, 'latest.json');
  execFileSync(process.execPath, [
    script,
    '--root',
    root,
    '--version',
    'v1.2.0',
    '--base-url',
    baseUrl + '/',
    '--notes',
    'Two lines',
    '--out',
    out
  ]);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

test('a signed bundle lands under both updater keys for its target', () => {
  const root = workspace({
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.AppImage': 'binary',
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.AppImage.sig': 'linux-signature\n',
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64-setup.exe': 'binary',
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64-setup.exe.sig': 'windows-signature'
  });
  const manifest = generate(root);

  assert.equal(manifest.version, '1.2.0', 'the leading v is dropped');
  assert.equal(manifest.notes, 'Two lines');
  assert.match(manifest.pub_date, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    'linux-x86_64',
    'linux-x86_64-appimage',
    'windows-x86_64',
    'windows-x86_64-nsis'
  ]);
  assert.deepEqual(manifest.platforms['linux-x86_64-appimage'], {
    signature: 'linux-signature',
    url: baseUrl + '/Ptychozoon_1.2.0_amd64.AppImage'
  });
  assert.deepEqual(manifest.platforms['linux-x86_64'], manifest.platforms['linux-x86_64-appimage']);
  assert.deepEqual(manifest.platforms['windows-x86_64-nsis'], {
    signature: 'windows-signature',
    url: baseUrl + '/Ptychozoon_1.2.0_x64-setup.exe'
  });
});

test('the macOS archive takes its target from the artifact directory', () => {
  const root = workspace({
    'updater-darwin-aarch64/Ptychozoon.app.tar.gz': 'binary',
    'updater-darwin-aarch64/Ptychozoon.app.tar.gz.sig': 'mac-signature'
  });
  const manifest = generate(root);
  assert.deepEqual(manifest.platforms['darwin-aarch64-app'], {
    signature: 'mac-signature',
    url: baseUrl + '/Ptychozoon.app.tar.gz'
  });
  assert.deepEqual(manifest.platforms['darwin-aarch64'], manifest.platforms['darwin-aarch64-app']);
});

test('the NSIS installer wins the plain key over the MSI next to it', () => {
  const root = workspace({
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64-setup.exe': 'binary',
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64-setup.exe.sig': 'nsis',
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64_en-US.msi': 'binary',
    'updater-windows-x86_64/Ptychozoon_1.2.0_x64_en-US.msi.sig': 'msi'
  });
  const manifest = generate(root);
  assert.equal(manifest.platforms['windows-x86_64'].signature, 'nsis');
  assert.equal(manifest.platforms['windows-x86_64-msi'].signature, 'msi');
});

test('a signature with no target anywhere is refused', () => {
  // An AppImage name carries its architecture; this one does not.
  const root = workspace({ 'Ptychozoon.AppImage.sig': 'sig' });
  assert.throws(
    () => generate(root),
    /no target in the file name/,
    'the build must say which target it signed'
  );
});

test('a bundle the updater cannot install is ignored', () => {
  const root = workspace({
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.AppImage': 'binary',
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.AppImage.sig': 'sig',
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.deb': 'binary',
    'updater-linux-x86_64/Ptychozoon_1.2.0_amd64.deb.sig': 'deb-sig'
  });
  const manifest = generate(root);
  assert.equal(manifest.platforms['linux-x86_64-deb'], undefined);
  assert.equal(Object.keys(manifest.platforms).length, 2);
});
