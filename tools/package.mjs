// Builds the Chrome Web Store upload: npm run package (or node tools/package.mjs)
// Writes dist/volume-plus-<version>.zip with only the files the extension needs at runtime.
// The zip is written here (no external tools), so paths always use forward slashes.
// Needs Node.js 22.2 or newer (zlib.crc32); see "engines" in package.json.
//
// Options:
//   --no-check   skip the checks (syntax, locales, tests) that otherwise run first;
//                npm run package has already run them, and the package test calls this script itself
//   --out <dir>  write the zip to <dir> instead of dist/
//
// Old Node versions must reach the version check below, so this file imports only what Node 14
// already had (zlib.crc32 is read as a property, not imported) and uses no newer syntax: a missing
// named export or new syntax would fail before any line runs, with an error that does not say what to do.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import childProcess from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 2) || typeof zlib.crc32 !== 'function') {
  console.error(`Packaging needs Node.js 22.2 or newer; this is Node.js ${process.versions.node}. Install the current LTS from https://nodejs.org/.`);
  process.exit(1);
}

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const args = process.argv.slice(2);
let check = true;
let outDir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--no-check') check = false;
  else if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
  else fail(`Unknown option: ${args[i]}\nUsage: node tools/package.mjs [--no-check] [--out <dir>]`);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Everything the extension loads at runtime, and nothing else (no docs, tools, tests or store images).
const INCLUDE = ['manifest.json', 'background.js', 'loader.js', 'content.js', 'popup.html', 'popup.css', 'popup.js', 'icons', '_locales'];

// A zip with a syntax error or a broken locale would be refused by Chrome, or fail for users,
// only after days of store review. So nothing is built unless all checks pass.
if (check) {
  const r = childProcess.spawnSync(process.execPath, [path.join(root, 'tests', 'check.mjs')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) fail('Checks failed: the package was not built.');
}

// The upload should match a commit, so the store version can be traced back. This only warns:
// local test builds are legitimate, and git may not be installed.
const git = childProcess.spawnSync('git', ['status', '--porcelain', '--', ...INCLUDE], { cwd: root, encoding: 'utf8' });
if (git.status === 0 && git.stdout.trim()) {
  console.warn(`Warning: runtime files have uncommitted changes, so this zip matches no commit:\n${git.stdout.trimEnd()}`);
}

const missingItems = INCLUDE.filter((item) => !fs.existsSync(path.join(root, item)));
if (missingItems.length) fail(`Missing from the source tree: ${missingItems.join(', ')}`);

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

// The newest CHANGELOG entry is the version being prepared, and the store refuses a version it already
// has, so a mismatch is almost always a forgotten bump. Only a warning: test builds are legitimate.
const changelogPath = path.join(root, 'CHANGELOG.md');
const newest = fs.existsSync(changelogPath) ? /^## \[([^\]]+)\]/m.exec(fs.readFileSync(changelogPath, 'utf8')) : null;
if (newest && newest[1] !== manifest.version) {
  console.warn(`Warning: manifest.json has version ${manifest.version}, but the newest CHANGELOG.md entry is ${newest[1]}. ` +
    'Set the version before a store upload (CONTRIBUTING.md, Releasing).');
}
const files = [];
const walk = (rel) => {
  const abs = path.join(root, rel);
  if (fs.statSync(abs).isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) walk(`${rel}/${name}`);
  } else if (!/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/.test(rel)) {
    files.push(rel);
  }
};
for (const item of INCLUDE) walk(item);

// Files the popup page loads (<script src>, <link href>), except external URLs.
const popupHtml = fs.readFileSync(path.join(root, manifest.action.default_popup), 'utf8');
const popupRefs = [...popupHtml.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((ref) => !/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(ref));

// Every file the extension needs must be in the package.
const required = [
  manifest.background.service_worker,
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  // Not named in the manifest: background.js injects it with chrome.scripting, and a missing engine
  // would fail silently (injectEngine swallows the error), so the volume would just never change.
  'content.js',
  // Chrome refuses to load a package without the default locale's messages.
  `_locales/${manifest.default_locale}/messages.json`,
  // Every language of the source tree; a locale folder without messages also blocks loading.
  ...fs.readdirSync(path.join(root, '_locales')).map((l) => `_locales/${l}/messages.json`),
  ...popupRefs,
];
const missing = [...new Set(required)].filter((f) => !files.includes(f));
if (missing.length) fail(`Missing from the package: ${missing.join(', ')}`);

// Minimal ZIP writer (deflate, no zip64; fine for a small extension).
const local = [];
const central = [];
let offset = 0;
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) => (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
const now = new Date();
for (const rel of files) {
  const data = fs.readFileSync(path.join(root, rel));
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const name = Buffer.from(rel, 'utf8');
  const crc = zlib.crc32(data);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0800, 6); // UTF-8 names
  head.writeUInt16LE(8, 8);
  head.writeUInt16LE(dosTime(now), 10);
  head.writeUInt16LE(dosDate(now), 12);
  head.writeUInt32LE(crc, 14);
  head.writeUInt32LE(packed.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(name.length, 26);
  local.push(head, name, packed);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt16LE(0x0800, 8);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt16LE(dosTime(now), 12);
  entry.writeUInt16LE(dosDate(now), 14);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(packed.length, 20);
  entry.writeUInt32LE(data.length, 24);
  entry.writeUInt16LE(name.length, 28);
  entry.writeUInt32LE(offset, 42);
  central.push(entry, name);
  offset += head.length + name.length + packed.length;
}
const centralSize = central.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);

if (!outDir) outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `volume-plus-${manifest.version}.zip`);
fs.writeFileSync(out, Buffer.concat([...local, ...central, end]));
const shown = out.startsWith(root + path.sep) ? path.relative(root, out) : out;
console.log(`${shown}: ${files.length} files, ${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
