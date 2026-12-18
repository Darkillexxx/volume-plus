// The store zip built by tools/package.mjs: exactly the runtime files, byte for byte,
// and everything the manifest, the popup page and background.js load is inside it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { ROOT } from './chrome-mock.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'volume-plus-package-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel));
const manifest = JSON.parse(read('manifest.json'));

const runPackager = (root, outDir) =>
  spawnSync(process.execPath, [path.join(root, 'tools', 'package.mjs'), '--no-check', '--out', outDir], { cwd: root, encoding: 'utf8' });

// Reads a zip through its central directory, as browsers and the store do.
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, 'end of central directory record');
  const count = buf.readUInt16LE(eocd + 10);
  assert.equal(buf.readUInt16LE(eocd + 8), count, 'single-disk archive');
  let p = buf.readUInt32LE(eocd + 16);
  assert.equal(p + buf.readUInt32LE(eocd + 12), eocd, 'central directory ends at the end record');
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, `central entry ${n}`);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `local header of ${name}`);
    const localName = buf.toString('utf8', localOffset + 30, localOffset + 30 + buf.readUInt16LE(localOffset + 26));
    assert.equal(localName, name);
    const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const raw = buf.subarray(start, start + csize);
    assert.ok(method === 0 || method === 8, `${name}: stored or deflated`);
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw;
    assert.equal(data.length, size, `${name}: size`);
    assert.equal(zlib.crc32(data), crc, `${name}: CRC-32`);
    assert.ok(!entries.has(name), `${name}: listed once`);
    entries.set(name, data);
  }
  return entries;
}

// The runtime files, listed here independently of the packager's own whitelist.
const expected = [
  'manifest.json', 'background.js', 'loader.js', 'content.js', 'popup.html', 'popup.css', 'popup.js',
  ...fs.readdirSync(path.join(ROOT, 'icons')).map((f) => `icons/${f}`),
  ...fs.readdirSync(path.join(ROOT, '_locales')).map((l) => `_locales/${l}/messages.json`),
].sort();

const build = runPackager(ROOT, tmp);
const zipPath = path.join(tmp, `volume-plus-${manifest.version}.zip`);

test('the packager builds volume-plus-<version>.zip', () => {
  assert.equal(build.status, 0, build.stderr);
  assert.ok(fs.existsSync(zipPath), zipPath);
});

test('the zip holds exactly the runtime files, byte for byte', () => {
  const entries = readZip(fs.readFileSync(zipPath));
  const names = [...entries.keys()].sort();
  assert.deepEqual(names, expected);
  for (const name of names) {
    assert.match(name, /^[\w-]+(\/[\w.-]+)*\.\w+$/, `${name}: relative path with forward slashes`);
    assert.ok(entries.get(name).equals(read(name)), `${name}: same content as the source`);
  }
});

test('every file referenced by manifest.json is in the zip', () => {
  const names = new Set(readZip(fs.readFileSync(zipPath)).keys());
  // Any string value of the manifest that names a local file, wherever it is (icons, popup, scripts,
  // web_accessible_resources, ...), so that a new key is covered without changing this test.
  const refs = [];
  const visit = (v) => {
    if (typeof v === 'string') {
      if (/^[\w./-]+\.(js|mjs|html|css|png|jpg|svg|json|wasm)$/i.test(v) && !/^\w+:/.test(v)) refs.push(v.replace(/^\.?\//, ''));
    } else if (v && typeof v === 'object') {
      Object.values(v).forEach(visit);
    }
  };
  visit(manifest);
  assert.ok(refs.includes(manifest.background.service_worker));
  assert.ok(refs.length >= 10, `found ${refs.length} references`);
  refs.push(`_locales/${manifest.default_locale}/messages.json`);
  for (const ref of refs) assert.ok(names.has(ref), `${ref} (manifest.json) is in the zip`);
});

test('every file the popup page and background.js load is in the zip', () => {
  const names = new Set(readZip(fs.readFileSync(zipPath)).keys());
  const html = read(manifest.action.default_popup).toString('utf8');
  const popupRefs = [...html.matchAll(/\b(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
  assert.ok(popupRefs.includes('popup.js') && popupRefs.includes('popup.css'));
  // background.js injects scripts by file name with chrome.scripting.executeScript({files: [...]}).
  const bg = read(manifest.background.service_worker).toString('utf8');
  const injected = [...bg.matchAll(/files:\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.ok(injected.includes('content.js'), 'background.js injects content.js');
  for (const ref of [...popupRefs, ...injected]) assert.ok(names.has(ref), `${ref} is in the zip`);
});

test('the packager refuses to build without content.js or the default locale', () => {
  // A copy of the runtime files and the packager, broken in one way.
  const variant = (edit) => {
    const root = fs.mkdtempSync(path.join(tmp, 'src-'));
    for (const rel of expected) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), path.join(root, rel));
    }
    fs.mkdirSync(path.join(root, 'tools'));
    fs.copyFileSync(path.join(ROOT, 'tools', 'package.mjs'), path.join(root, 'tools', 'package.mjs'));
    edit(root);
    const out = path.join(root, 'out');
    return { r: runPackager(root, out), out };
  };
  const cases = [
    // content.js dropped from the whitelist: the manifest does not name it, background.js injects it
    ['content.js', (root) => {
      const file = path.join(root, 'tools', 'package.mjs');
      const src = fs.readFileSync(file, 'utf8');
      assert.match(src, /'content\.js', /);
      fs.writeFileSync(file, src.replace(/(const INCLUDE = \[[^\]]*?)'content\.js', /, '$1'));
    }],
    [`_locales/${manifest.default_locale}/messages.json`, (root) => fs.rmSync(path.join(root, '_locales', manifest.default_locale, 'messages.json'))],
  ];
  for (const [file, edit] of cases) {
    const { r, out } = variant(edit);
    assert.notEqual(r.status, 0, `built without ${file}`);
    assert.match(r.stderr, new RegExp(`Missing from the package: .*${file.replace(/[.]/g, '\\.')}`));
    assert.ok(!fs.existsSync(out), 'no zip written');
  }
});
