// Locale check: node tools/check-locales.mjs
// - every locale has the same keys and no empty strings;
// - extName and extDescription fit the Chrome Web Store limits;
// - $NAME$ substitutions are declared in placeholders and match the English version;
// - every __MSG_x__ in manifest.json and every key used by popup.html / popup.js exists;
// - the _locales folders match the language list in popup.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const errors = [];

const locales = fs.readdirSync(path.join(root, '_locales')).sort();
const dicts = Object.fromEntries(locales.map((l) => [l, JSON.parse(read(`_locales/${l}/messages.json`))]));
const ref = dicts.en;
if (!ref) throw new Error('_locales/en is missing');
const refKeys = Object.keys(ref).sort();

const tokens = (s) => [...s.matchAll(/\$([A-Za-z0-9_@]+)\$/g)].map((m) => m[1].toLowerCase()).sort();

for (const [code, dict] of Object.entries(dicts)) {
  const keys = Object.keys(dict).sort();
  const missing = refKeys.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !refKeys.includes(k));
  if (missing.length) errors.push(`${code}: missing keys ${missing.join(', ')}`);
  if (extra.length) errors.push(`${code}: extra keys ${extra.join(', ')}`);
  for (const [key, m] of Object.entries(dict)) {
    if (typeof m.message !== 'string' || !m.message.trim()) errors.push(`${code}.${key}: empty string`);
    const ph = Object.keys(m.placeholders || {}).map((p) => p.toLowerCase()).sort();
    const used = [...new Set(tokens(m.message || ''))];
    for (const t of used) if (!ph.includes(t)) errors.push(`${code}.${key}: $${t}$ has no placeholder`);
    const refPh = Object.keys(ref[key]?.placeholders || {}).map((p) => p.toLowerCase()).sort();
    if (ph.join() !== refPh.join()) errors.push(`${code}.${key}: placeholders differ from en`);
  }
  // Chrome Web Store limits: name ≤ 75, description ≤ 132 characters.
  for (const [key, max] of [['extName', 75], ['extDescription', 132]]) {
    const len = [...(dict[key]?.message || '')].length;
    if (len > max) errors.push(`${code}.${key}: ${len} characters, the store allows ${max}`);
  }
}

const manifestKeys = [...read('manifest.json').matchAll(/__MSG_(\w+)__/g)].map((m) => m[1]);
for (const k of manifestKeys) if (!ref[k]) errors.push(`manifest.json: missing key ${k}`);

const html = read('popup.html');
const js = read('popup.js');
const uiKeys = [
  ...[...html.matchAll(/data-i18n(?:-aria)?="(\w+)"/g)].map((m) => m[1]),
  ...[...js.matchAll(/\bt\('(\w+)'/g)].map((m) => m[1]),
  ...[...js.matchAll(/i18n: '(\w+)'/g)].map((m) => m[1]),
];
for (const k of new Set(uiKeys)) if (!ref[k]) errors.push(`popup: missing key ${k}`);

const langBlock = js.match(/const LANGS = \[([\s\S]*?)\];/);
const popupLangs = langBlock ? [...langBlock[1].matchAll(/\['(\w+)'/g)].map((m) => m[1]).sort() : [];
if (popupLangs.join() !== locales.join()) {
  errors.push(`popup.js LANGS (${popupLangs.join(',')}) ≠ _locales (${locales.join(',')})`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`OK: ${locales.length} locales, ${refKeys.length} keys, manifest ${manifestKeys.length}, popup ${new Set(uiKeys).size}`);
