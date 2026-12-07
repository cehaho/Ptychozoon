#!/usr/bin/env node
'use strict';

// Builds the `latest.json` manifest read by `tauri-plugin-updater` from
// https://github.com/cehaho/Ptychozoon/releases/latest/download/latest.json.
//
// The release workflow uploads each job's updater bundles and their `.sig`
// files as a `updater-<platform>` artifact, then runs:
//
//   node scripts/update-manifest.js --root updater --version 1.2.0 \
//     --base-url https://github.com/cehaho/Ptychozoon/releases/download/v1.2.0 \
//     --out latest.json
//
// A signature file names the bundle it signs: `X.AppImage.sig` signs
// `X.AppImage`, `X-setup.exe.sig` signs `X-setup.exe`, and so on. The artifact
// directory (`updater-linux-x86_64`) gives the target; without one the
// extension and the file name decide.
//
// Each bundle is published twice: under `{os}-{arch}-{installer}` and under
// `{os}-{arch}`, the two keys the plugin looks for, in that order.

const fs = require('node:fs');
const path = require('node:path');

// Signed bundle extension -> updater installer name and operating system.
const BUNDLES = [
  { ext: '.app.tar.gz', installer: 'app', os: 'darwin' },
  { ext: '.AppImage', installer: 'appimage', os: 'linux' },
  { ext: '.exe', installer: 'nsis', os: 'windows' },
  { ext: '.msi', installer: 'msi', os: 'windows' }
];

const ARCHES = [
  { pattern: /(aarch64|arm64)/i, arch: 'aarch64' },
  { pattern: /(x86_64|amd64|x64)/i, arch: 'x86_64' },
  { pattern: /(i686|i386|ia32)/i, arch: 'i686' },
  { pattern: /armv7/i, arch: 'armv7' }
];

const TARGET = /^(?:updater-)?(windows|linux|darwin)-(x86_64|aarch64|i686|armv7)$/;

function parseArgs(argv) {
  const options = { out: 'latest.json' };
  const names = {
    '--root': 'root',
    '--version': 'version',
    '--base-url': 'baseUrl',
    '--notes': 'notes',
    '--out': 'out'
  };
  for (let i = 0; i < argv.length; i += 1) {
    const name = names[argv[i]];
    if (!name) throw new Error('Unknown argument: ' + argv[i]);
    const value = argv[(i += 1)];
    if (value === undefined) throw new Error('Missing value for ' + argv[i - 1]);
    options[name] = value;
  }
  for (const required of ['root', 'version', 'baseUrl']) {
    if (!options[required])
      throw new Error('Missing --' + required.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));
  }
  return options;
}

function signedFiles(directory) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...signedFiles(full));
    else if (entry.name.endsWith('.sig')) found.push(full);
  }
  return found.sort();
}

function archOf(name) {
  const match = ARCHES.find((candidate) => candidate.pattern.test(name));
  return match ? match.arch : null;
}

// The artifact directory usually says which target the bundles belong to.
function targetFromDirs(root, file) {
  let directory = path.dirname(file);
  while (directory.startsWith(root) && directory !== path.dirname(directory)) {
    const match = path.basename(directory).match(TARGET);
    if (match) return match[1] + '-' + match[2];
    directory = path.dirname(directory);
  }
  return null;
}

function platformOf(root, file, asset, bundle) {
  const fromDirectory = targetFromDirs(root, file);
  if (fromDirectory) return fromDirectory;
  const arch = archOf(asset);
  if (!arch) {
    throw new Error(
      path.basename(file) + ': no target in the file name, put it under updater-<os>-<arch>/'
    );
  }
  return bundle.os + '-' + arch;
}

// Reads every signed bundle and returns the manifest platforms.
function collect(root, baseUrl) {
  const platforms = {};
  const skipped = [];
  for (const file of signedFiles(root)) {
    const asset = path.basename(file, '.sig');
    const bundle = BUNDLES.find((candidate) => asset.endsWith(candidate.ext));
    if (!bundle) {
      skipped.push(path.basename(file));
      continue;
    }
    const platform = platformOf(root, file, asset, bundle);
    const entry = {
      signature: fs.readFileSync(file, 'utf8').trim(),
      url: baseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(asset)
    };
    platforms[platform + '-' + bundle.installer] = entry;
    // The first bundle of a target wins the plain key, and a bundle that is
    // not listed first (the MSI next to the NSIS installer) keeps its own.
    if (!platforms[platform]) platforms[platform] = entry;
  }
  return { platforms, skipped };
}

function main(argv) {
  const options = parseArgs(argv);
  if (!fs.existsSync(options.root)) throw new Error('No such directory: ' + options.root);
  const { platforms, skipped } = collect(options.root, options.baseUrl);
  const keys = Object.keys(platforms);
  if (keys.length === 0) {
    throw new Error('No updater bundle next to a .sig file under ' + options.root);
  }
  const manifest = {
    version: options.version.replace(/^v/, ''),
    notes: options.notes || '',
    pub_date: new Date().toISOString(),
    platforms
  };
  fs.writeFileSync(options.out, JSON.stringify(manifest, null, 2) + '\n');
  console.log(
    'Wrote ' +
      options.out +
      ' for ' +
      manifest.version +
      ': ' +
      keys.join(', ') +
      (skipped.length ? ' (ignored ' + skipped.join(', ') + ')' : '')
  );
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = { collect, parseArgs };
