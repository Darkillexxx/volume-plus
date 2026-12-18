// All checks in one command: npm run check (or node tests/check.mjs)
// Stops at the first step that fails, with a non-zero exit code:
//   1. every JSON file parses, and every .js / .mjs file parses the way it is loaded:
//      extension scripts as classic scripts (service worker, content scripts),
//      scripts an HTML page loads with type="module" as modules, tools and tests as Node modules;
//   2. tools/check-locales.mjs;
//   3. the tests (node --test).
// tools/package.mjs runs this before it builds the store zip.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist']);

const list = (dir = '') => {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) out.push(...list(rel));
    } else {
      out.push(rel);
    }
  }
  return out;
};

const node = (args, input) =>
  spawnSync(process.execPath, args, { cwd: root, input, encoding: 'utf8', stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] });

const step = (title, ok) => {
  if (!ok) {
    console.error(`\nFAILED: ${title}`);
    process.exit(1);
  }
};

// ---------- 1. syntax ----------

const files = list().sort();
// A node --check of a plain .js file wraps it like a CommonJS module, which accepts code a browser
// rejects (a top-level return, for example). So classic scripts are parsed with vm.Script instead,
// which is exactly the browser's grammar for them, and modules get a module parse.
const moduleScripts = new Set();
for (const html of files.filter((f) => f.endsWith('.html'))) {
  const dir = path.posix.dirname(html);
  const text = fs.readFileSync(path.join(root, html), 'utf8');
  for (const m of text.matchAll(/<script\b[^>]*>/g)) {
    const src = m[0].match(/\bsrc="([^"]+)"/)?.[1];
    if (src && /\btype="module"/.test(m[0])) moduleScripts.add(path.posix.normalize(path.posix.join(dir, src)));
  }
}

const errors = [];
let parsed = 0;
for (const rel of files) {
  const abs = path.join(root, rel);
  if (rel.endsWith('.json')) {
    try {
      JSON.parse(fs.readFileSync(abs, 'utf8'));
      parsed++;
    } catch (err) {
      errors.push(`${rel}: ${err.message}`);
    }
  } else if (rel.endsWith('.mjs')) {
    if (node(['--check', abs]).status !== 0) errors.push(`${rel}: see above`);
    parsed++;
  } else if (rel.endsWith('.js') && moduleScripts.has(rel)) {
    const r = node(['--input-type=module', '--check'], fs.readFileSync(abs, 'utf8'));
    if (r.status !== 0) errors.push(`${rel} (module): see above`);
    parsed++;
  } else if (rel.endsWith('.js')) {
    try {
      new vm.Script(fs.readFileSync(abs, 'utf8'), { filename: rel });
      parsed++;
    } catch (err) {
      // the stack starts with file:line, the source line and a caret marker
      errors.push(`${err.stack.split('\n\n')[0]}\n${err.name}: ${err.message}`);
    }
  }
}
if (errors.length) console.error(errors.join('\n'));
step('syntax check', !errors.length);
console.log(`Syntax OK: ${parsed} files`);

// ---------- 2. locales ----------

step('locale check', node([path.join(root, 'tools', 'check-locales.mjs')]).status === 0);

// ---------- 3. tests ----------

step('tests', node(['--test']).status === 0);
console.log('\nAll checks passed.');
