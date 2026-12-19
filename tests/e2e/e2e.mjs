// End-to-end test of Volume Plus in headless Microsoft Edge, driven like a user.
//
//   node tests/e2e/e2e.mjs [--ext <dir>] [--port 9661] [--http 8761] [--udd <dir>] [--shots <dir>] [--json <file>]
//                          [--only gesture,boost,popup,keys,limiter]
//   (EDGE=<path to msedge.exe> overrides the default Windows install path)
//
// What it does: starts a local test server (pages with <audio> in the light DOM, in open and closed shadow
// roots, in a custom element defined later, in a cross-origin iframe, and a page without media), starts
// a truly headless Edge with its own throwaway profile, loads the unpacked extension (the repository by
// default, or an extracted store zip with --ext), and checks:
//   boost   200% doubles the audio peak (light DOM, open shadow root added later, closed shadow roots,
//           custom element upgraded later, cross-origin iframe), measured with an AnalyserNode tap that the
//           test adds in the extension's isolated world before the engine is injected;
//   site    switching the site off returns to 100% without pausing, switching it on restores the boost;
//   popup   the real popup.html (opened as a background tab so the test page stays the active tab):
//           arrow keys, Remember / Limiter / Indicator switches after a volume change, language ar / de,
//           the "no player found" note, a late first answer from a busy page, and no console errors;
//   keys    the service worker's own chrome.commands.onCommand listener (its source is taken from
//           background.js and called in the worker) on an enabled and on a disabled site, real Alt+Up / Alt+0
//           key presses (DevTools key events reach the browser's shortcut handling), and that every
//           suggested shortcut was assigned;
//   limiter at 600% the limiter keeps peaks below 1.0;
//   gesture no "AudioContext was not allowed to start" warning before the user interacts with the page.
//
// Nothing here is part of the extension or the store zip; it needs Node 22+ (global WebSocket) and Edge.
// The browser runs with --headless=new and its own --user-data-dir, never opens a window, closes every page
// it opened, and is killed by its user-data-dir at the end, also after a failure.
// Exit code: 0 when every check passed, 1 otherwise.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXT = path.resolve(opt('ext', repo));
if (!fs.existsSync(path.join(EXT, 'manifest.json'))) {
  console.error(`No manifest.json in ${EXT}; pass --ext <extension folder>.`);
  process.exit(2);
}
const PORT = Number(opt('port', 9661));
const HTTP = Number(opt('http', 8761));
const UDD = path.resolve(opt('udd', path.join(os.tmpdir(), `volume-plus-e2e-${process.pid}`)));
const SHOTS = opt('shots', null);
const ONLY = opt('only', null)?.split(',');
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const BASE = `http://127.0.0.1:${HTTP}`;
const OTHER = `http://localhost:${HTTP}`; // another site (host), for the disabled-site and iframe cases
const V6 = `http://[::1]:${HTTP}`; // a third site, for the gesture case
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const want = (name) => !ONLY || ONLY.includes(name);

const results = [];
const check = (name, ok, info) => {
  const line = info === undefined ? '' : typeof info === 'string' ? info : JSON.stringify(info);
  results.push({ ok: Boolean(ok), name, info: line });
  console.log(ok ? 'PASS' : 'FAIL', name, line.length > 600 ? line.slice(0, 600) + '…' : line);
};

// ---------- test server ----------

function wav(amp, seconds = 4, freq = 440, sr = 48000) {
  const n = sr * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sr) * amp * 32767), 44 + i * 2);
  return b;
}
const TONE = wav(0.3, 20);
const LOUD = wav(0.9, 20);

// Every page: a big button at the top left, every <audio> the page made is in window.__media,
// and any click in the page plays them all (the click is the user gesture).
const head = (title) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0}button{position:absolute;left:0;top:0;width:200px;height:100px}iframe{position:absolute;left:0;top:0;width:400px;height:300px;border:0}</style>
<script>
window.__media = [];
function mk(parent, src) { const a = document.createElement('audio'); a.src = src || '/tone.wav'; a.loop = true; parent.appendChild(a); __media.push(a); return a; }
function playAll() { for (const a of __media) a.play().catch((e) => (a.__err = e.name)); }
addEventListener('click', playAll);
function state() { return __media.map((a) => ({ paused: a.paused, t: a.currentTime, muted: a.muted, err: a.__err || null })); }
</script>`;
const PAGES = {
  '/light': `${head('light')}<body><button>play</button><script>mk(document.body)</script>`,
  '/loud': `${head('loud')}<body><button>play</button><script>mk(document.body, '/loud.wav')</script>`,
  // An open shadow root added after boosting started (page calls addOpen()).
  '/openlate': `${head('openlate')}<body><button>play</button><script>
    function addOpen() { const h = document.createElement('div'); const r = h.attachShadow({ mode: 'open' }); mk(r); document.body.append(h); playAll(); }</script>`,
  // A closed shadow root present from the start.
  '/closed': `${head('closed')}<body><button>play</button><div id="h"></div><script>
    mk(document.getElementById('h').attachShadow({ mode: 'closed' }))</script>`,
  // A closed shadow root added after boosting started.
  '/closedlate': `${head('closedlate')}<body><button>play</button><script>
    function addClosed() { const h = document.createElement('section'); mk(h.attachShadow({ mode: 'closed' })); document.body.append(h); playAll(); }</script>`,
  // A custom element in the page from the start, defined (upgraded, closed root) only later.
  '/custom': `${head('custom')}<body><button>play</button><x-player></x-player><script>
    function define() { customElements.define('x-player', class extends HTMLElement { constructor() { super(); mk(this.attachShadow({ mode: 'closed' })); } }); playAll(); }</script>`,
  // An element already in the page that gets a shadow root (and a player inside it) only later.
  '/attachlate': `${head('attachlate')}<body><button>play</button><div id="h"></div><script>
    function attach() { mk(document.getElementById('h').attachShadow({ mode: 'open' })); playAll(); }</script>`,
  // Same, but the page also holds a paused player from the start (so the engine does not re-walk the page
  // for lack of players), and the new player starts only from a click on the play button inside the root.
  '/attachclick': `${head('attachclick')}<body><button>play</button><audio src="/tone.wav"></audio>
    <div id="h" style="position:absolute;left:0;top:120px;width:200px;height:100px"></div><script>
    removeEventListener('click', playAll);
    function attachPaused() { const r = document.getElementById('h').attachShadow({ mode: 'open' }); const a = mk(r);
      const b = document.createElement('button'); b.textContent = 'play'; b.style.cssText = 'width:200px;height:100px'; b.onclick = () => a.play(); r.append(b); }</script>`,
  '/frame': `${head('frame')}<body><iframe src="${OTHER}/light"></iframe>`,
  '/empty': `${head('empty')}<body><p>No media here.</p>`,
  // Blocks its main thread for a while on demand, so the popup's first popup:get answers late.
  '/stall': `${head('stall')}<body><p>Busy page.</p><script>
    function stall(ms) { setTimeout(() => { const end = Date.now() + ms; while (Date.now() < end); }, 0); }</script>`,
  // Autoplays muted (allowed without a gesture); the first click unmutes.
  // A muted <video> autoplays without a gesture (Edge keeps a muted <audio> paused); the first click unmutes it.
  '/gesture': `${head('gesture')}<body><button>play</button><video id="m" src="/tone.wav" loop autoplay muted playsinline></video><script>
    const a = document.getElementById('m'); __media.push(a); addEventListener('click', () => (a.muted = false));</script>`,
  // Tries to autoplay with sound: the browser blocks it until a gesture.
  '/blocked': `${head('blocked')}<body><button>play</button><script>mk(document.body).autoplay = true;</script>`,
};

const server = http.createServer((q, s) => {
  const u = q.url.split('?')[0];
  if (u === '/tone.wav' || u === '/loud.wav') {
    s.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' });
    return s.end(u === '/tone.wav' ? TONE : LOUD);
  }
  if (!PAGES[u]) {
    s.writeHead(404);
    return s.end();
  }
  s.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  s.end(PAGES[u]);
});
await new Promise((r) => server.listen({ port: HTTP, host: '::', ipv6Only: false }, r));

// ---------- browser ----------

function killBrowser() {
  if (process.platform !== 'win32') return;
  const needle = UDD.replace(/'/g, "''");
  // Only Edge processes: this script's own command line (--udd) and the PowerShell running this query
  // contain the same path, and killing them would end the run before the report is written.
  spawnSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | ? { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
}

fs.mkdirSync(UDD, { recursive: true });
const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${UDD}`,
  '--enable-unsafe-extension-debugging', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-sync', 'about:blank',
], { stdio: 'ignore' });

let wsUrl;
for (let i = 0; i < 100 && !wsUrl; i++) {
  try {
    wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
  } catch {
    await sleep(200);
  }
}
if (!wsUrl) {
  killBrowser();
  throw new Error('Edge did not open its DevTools endpoint');
}
const ws = new WebSocket(wsUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pend = new Map();
const logs = new Map(); // sessionId -> [{kind, level, text, url}]
const sessionTarget = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pend.has(d.id)) {
    pend.get(d.id)(d);
    pend.delete(d.id);
    return;
  }
  const list = d.sessionId && logs.get(d.sessionId);
  if (d.method === 'Target.attachedToTarget' && d.sessionId && logs.has(d.sessionId)) {
    // an out-of-process iframe of a page we watch: watch it too
    watch(d.params.sessionId).catch(() => {});
  }
  if (!list) return;
  if (d.method === 'Runtime.consoleAPICalled') {
    list.push({ kind: 'console', level: d.params.type, text: d.params.args.map((a) => a.value ?? a.description ?? '').join(' ') });
  } else if (d.method === 'Runtime.exceptionThrown') {
    list.push({ kind: 'exception', level: 'error', text: d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text });
  } else if (d.method === 'Log.entryAdded') {
    list.push({ kind: 'log', level: d.params.entry.level, text: d.params.entry.text, url: d.params.entry.url });
  }
};
const send = (method, params = {}, sessionId) =>
  new Promise((res) => {
    const id = ++seq;
    pend.set(id, res);
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
const call = async (method, params, sessionId) => {
  const r = await send(method, params, sessionId);
  if (r.error) throw new Error(method + ': ' + JSON.stringify(r.error));
  return r.result;
};

async function watch(sessionId) {
  if (!logs.has(sessionId)) logs.set(sessionId, []);
  await call('Runtime.enable', {}, sessionId);
  await call('Log.enable', {}, sessionId);
  await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
}

const opened = new Set();
// Opens a page the way a tab would, with its console watched from the first line.
async function open(url, { background = false } = {}) {
  const { targetId } = await call('Target.createTarget', { url: 'about:blank', background });
  opened.add(targetId);
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  sessionTarget.set(sessionId, targetId);
  await watch(sessionId);
  await call('Page.enable', {}, sessionId);
  const loaded = new Promise((r) => {
    const h = (m) => {
      const d = JSON.parse(m.data);
      if (d.sessionId === sessionId && d.method === 'Page.loadEventFired') {
        ws.removeEventListener('message', h);
        r();
      }
    };
    ws.addEventListener('message', h);
  });
  await call('Page.navigate', { url }, sessionId);
  await Promise.race([loaded, sleep(8000)]);
  if (!background) await call('Target.activateTarget', { targetId }).catch(() => {});
  return { targetId, sessionId, url };
}
async function close(page) {
  if (!page) return;
  try {
    await call('Target.closeTarget', { targetId: page.targetId });
  } catch {
    /* already closed */
  }
  opened.delete(page.targetId);
}
async function ev(page, expr) {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, page.sessionId);
  if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ' -> ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function click(page, x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, page.sessionId);
  }
}
async function clickEl(page, selector) {
  const r = await ev(page, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
    e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  if (!r) throw new Error('no element ' + selector);
  await click(page, r[0], r[1]);
}
const KEYS = { ArrowRight: 39, ArrowLeft: 37, ArrowUp: 38, ArrowDown: 40, Enter: 13, Tab: 9, 0: 48 };
const CODES = { 0: 'Digit0' };
async function key(page, k, modifiers = 0) {
  const p = { key: k, code: CODES[k] || k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k], modifiers };
  await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...p }, page.sessionId);
  await call('Input.dispatchKeyEvent', { type: 'keyUp', ...p }, page.sessionId);
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const { data } = await call('Page.captureScreenshot', { format: 'png' }, page.sessionId);
  fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
}
const problems = (page, re = /./) => (logs.get(page.sessionId) || []).filter((l) => (l.level === 'error' || l.level === 'warning') && re.test(l.text));

// ---------- service worker ----------

let extId;
let swSess = null;
async function findWorker() {
  for (let k = 0; k < 60; k++) {
    const { targetInfos } = await call('Target.getTargets');
    for (const t of targetInfos.filter((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'))) {
      const id = new URL(t.url).host;
      if (extId && id !== extId) continue;
      try {
        const { sessionId } = await call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        const r = await send('Runtime.evaluate', { expression: 'chrome.runtime.getManifest().name', returnByValue: true }, sessionId);
        const name = r.result?.result?.value;
        if (String(name).startsWith('Volume Plus') || name === '__MSG_extName__' || extId) {
          extId = id;
          logs.set(sessionId, []);
          await call('Runtime.enable', {}, sessionId);
          await call('Log.enable', {}, sessionId);
          return sessionId;
        }
        await call('Target.detachFromTarget', { sessionId });
      } catch {
        /* the worker went away meanwhile */
      }
    }
    await sleep(250);
  }
  throw new Error('no Volume Plus service worker');
}
async function sw(expr) {
  for (let k = 0; k < 3; k++) {
    if (!swSess) swSess = await findWorker();
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, swSess);
    if (r.error) {
      swSess = null;
      continue;
    }
    if (r.result.exceptionDetails) {
      throw new Error(expr.slice(0, 80) + ' -> ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    }
    return r.result.result.value;
  }
  throw new Error('service worker evaluation failed');
}
// Helpers available inside S(): the popup sender, tab lookup, badge, engine presence and the audio meter.
const H = `const P = { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const tabOf = async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id;
  const badge = (tabId) => chrome.action.getBadgeText({ tabId });
  const inFrames = async (tabId, func, args = []) => { try { return (await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args })).map((r) => r.result); } catch (e) { return [String(e)]; } };
  const engine = async (tabId) => (await inFrames(tabId, () => Boolean(globalThis.__volumePlusEngine2))).some(Boolean);
  const meter = async (tabId, ms = 800) => { const r = await inFrames(tabId, (ms) => globalThis.__qaMeter?.(ms) ?? null, [ms]);
    const ok = r.filter((x) => x && typeof x === 'object'); return { peak: Math.max(0, ...ok.map((x) => x.peak)), contexts: ok.reduce((n, x) => n + x.contexts, 0) }; };
  const get = (tabId) => handle({ type: 'popup:get', tabId }, P);
  const set = (tabId, gain) => handle({ type: 'popup:set', tabId, gain }, P);
  const site = (tabId, on) => handle({ type: 'popup:site', tabId, on }, P);
  const settings = (patch) => handle({ type: 'popup:settings', patch }, P);`;
const S = (body) => sw(`(async () => { ${H} ${body} })()`);

// The meter: an AnalyserNode on everything the engine connects to the output, in the extension's
// isolated world (the engine's world), installed before the engine is injected.
const METER = `() => {
  if (globalThis.__qaMeter) return 'again';
  const connect = AudioNode.prototype.connect;
  const taps = new Map();
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = connect.call(this, dest, ...rest);
    if (dest instanceof AudioDestinationNode) {
      let a = taps.get(this.context);
      if (!a) { a = this.context.createAnalyser(); a.fftSize = 2048; taps.set(this.context, a); }
      connect.call(this, a);
    }
    return r;
  };
  globalThis.__qaMeter = async (ms) => {
    const buf = new Float32Array(2048); let peak = 0; const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      for (const a of taps.values()) { a.getFloatTimeDomainData(buf); for (const v of buf) if (Math.abs(v) > peak) peak = Math.abs(v); }
      await new Promise((r) => setTimeout(r, 15));
    }
    return { peak, contexts: taps.size };
  };
  return 'ok';
}`;
const tabId = (page) => S(`return await tabOf(${JSON.stringify(page.url)});`);
const instrument = (id) => S(`return await inFrames(${id}, ${METER});`);
const near = (v, want, tol) => Math.abs(v - want) <= tol;
const tabState = (id) => S(`const st = (await chrome.storage.session.get('t${id}'))['t${id}']; const l = await chrome.storage.local.get(null);
  return { gain: st.gain, badge: await badge(${id}), sites: l.sites || {}, settings: l.settings || {} };`);


// The service worker's own shortcut listener, taken from background.js, called with (command, tab).
const bgSource = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
const cmdMatch = bgSource.match(/chrome\.commands\.onCommand\.addListener\(((?:async )?\([^)]*\) => \{[\s\S]*?\n\})\);/);
// id null: no tab given, the listener picks the active tab itself (as for a shortcut pressed on a browser page).
const shortcut = (id, command) =>
  S(`const listener = ${cmdMatch ? cmdMatch[1] : 'null'}; if (!listener) return 'listener not found';
    await listener(${JSON.stringify(command)}, ${id == null ? 'undefined' : `await chrome.tabs.get(${id})`}); return 'ok';`);

const en = JSON.parse(fs.readFileSync(path.join(EXT, '_locales', 'en', 'messages.json'), 'utf8'));
const msgs = (code) => JSON.parse(fs.readFileSync(path.join(EXT, '_locales', code, 'messages.json'), 'utf8'));

// ---------- the tests ----------

let ext = null;
const pages = [];
const track = (p) => (pages.push(p), p);
let exitCode = 1;
try {
  for (const t of (await call('Target.getTargets')).targetInfos) {
    if (t.type === 'page' && !t.url.startsWith('about:blank')) await call('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
  }
  // Developer mode on, so the extension's Errors list collects warnings and errors (read at the end).
  ext = await open('edge://extensions/', { background: true });
  await ev(ext, `new Promise((r) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, () => r(chrome.runtime.lastError?.message || 'ok')))`).catch(() => {});
  // --load-extension may be ignored by this browser build: then load it through DevTools.
  try {
    swSess = await Promise.race([findWorker(), sleep(4000).then(() => null)]);
  } catch {
    swSess = null;
  }
  if (!swSess) {
    extId = (await call('Extensions.loadUnpacked', { path: EXT })).id;
    swSess = await findWorker();
  }
  const manifest = await sw('chrome.runtime.getManifest()');
  check('extension loaded', Boolean(extId), { extId, version: manifest.version, from: EXT });
  // The browser assigns a suggested key only if it accepts it; an unassigned one shows "Not assigned" in the popup.
  const commands = await sw('chrome.commands.getAll()');
  const assigned = Object.fromEntries(commands.map((c) => [c.name, c.shortcut]));
  const unassigned = Object.entries(manifest.commands || {}).filter(([n, c]) => c.suggested_key && !assigned[n]).map(([n, c]) => [n, c.suggested_key.default]);
  // Edge keeps Alt+Down for itself; README.md and the store listing say so and point to the shortcuts page.
  const isEdge = /\bEdg\//.test(await sw('navigator.userAgent'));
  const unexpected = unassigned.filter(([, k]) => !(isEdge && k === 'Alt+Down'));
  check('every suggested shortcut is assigned in a fresh profile (except Alt+Down in Edge, documented)', unexpected.length === 0, { unassigned, assigned, isEdge });

  // ---- 6. no AudioContext warning before a user gesture (fresh pages, no activation yet) ----
  if (want('gesture')) {
    await S(`const { sites = {} } = await chrome.storage.local.get('sites'); sites['[::1]'] = 2; await chrome.storage.local.set({ sites }); return 1;`);
    const g = track(await open(V6 + "/gesture"));
    const gb = track(await open(V6 + '/blocked'));
    const ge = track(await open(V6 + '/empty'));
    await sleep(3000);
    const gid = await tabId(g);
    let r = await S(`return { g: await get(${gid}), eng: await engine(${gid}), badge: await badge(${gid}) };`);
    const f0 = Object.values(r.g.frames || {})[0] || {};
    const gInfo = { media: await ev(g, 'state()'), policy: await S(`return await inFrames(${gid}, () => [navigator.getAutoplayPolicy?.('audiocontext'), navigator.userActivation.hasBeenActive]);`) };
    check('gesture: remembered 200% injects the engine at load (badge 200)', r.eng && r.badge === '200', { eng: r.eng, badge: r.badge });
    check('gesture: muted autoplay page reports needsGesture before any click', f0.needsGesture === true && f0.hooked === 0, { frames: r.g.frames, ...gInfo });
    const acRe = /AudioContext/i;
    const warned = [g, gb, ge].flatMap((p) => problems(p, acRe).map((l) => ({ page: p.url, ...l })));
    check('gesture: no "AudioContext was not allowed to start" warning before a gesture', warned.length === 0, warned);
    await click(g, 100, 50);
    await sleep(1500);
    r = await S(`return { g: await get(${gid}) };`);
    const f1 = Object.values(r.g.frames || {})[0] || {};
    check('gesture: after a click the player is boosted and the hint clears', f1.hooked === 1 && f1.needsGesture === false, r.g.frames);
    const all = [g, gb, ge].flatMap((p) => problems(p, acRe).map((l) => ({ page: p.url, ...l })));
    check('gesture: still no AudioContext warning after the click', all.length === 0, all);
    const bid = await tabId(gb);
    r = await S(`return await get(${bid});`);
    check('gesture: blocked autoplay page reports no hooked player and no gesture hint (nothing plays)', Object.values(r.frames || {}).every((f) => f.hooked === 0), r.frames);
    for (const p of [g, gb, ge]) await close(p);
    await S(`const { sites = {} } = await chrome.storage.local.get('sites'); delete sites['[::1]']; await chrome.storage.local.set({ sites }); return 1;`);
  }

  // ---- 1 + 2. boost to 200% in the light DOM; site off and on ----
  let light = null;
  let lightId = null;
  if (want('boost') || want('popup') || want('keys')) {
    light = track(await open(BASE + '/light'));
    lightId = await tabId(light);
    await instrument(lightId);
    await click(light, 100, 50);
    await sleep(500);
    const st = await ev(light, 'state()');
    check('light: the page plays after a click', st[0] && !st[0].paused, st);
    let r = await S(`const g = await get(${lightId}); const s = await set(${lightId}, 2); await wait(1200);
      return { page: g.page, s, badge: await badge(${lightId}), m: await meter(${lightId}), g: await get(${lightId}) };`);
    const f = Object.values(r.g.frames || {})[0] || {};
    check('light: popup:get says ok, set answers 2, badge 200', r.page === 'ok' && r.s.gain === 2 && r.badge === '200', { page: r.page, s: r.s, badge: r.badge });
    check('light: report has the contract fields (hooked 1, found 1, tainted 0)', f.hooked === 1 && f.found === 1 && f.tainted === 0 && f.blocked === 0 && f.failed === 0 && f.needsGesture === false, r.g.frames);
    const boosted = r.m.peak;
    check('light: 200% peak is about 0.6 (tone peak 0.3)', near(boosted, 0.6, 0.06), r.m);
    // site off: back to 100% without pausing
    const t0 = (await ev(light, 'state()'))[0].t;
    r = await S(`const off = await site(${lightId}, false); await wait(600); return { off: off.enabled, badge: await badge(${lightId}), m: await meter(${lightId}) };`);
    await sleep(300);
    const st2 = (await ev(light, 'state()'))[0];
    check('site off: popup answers enabled=false, badge cleared', r.off === false && r.badge === '', r);
    check('site off: the player keeps playing (not paused, time advances)', !st2.paused && st2.t > t0, { before: t0, after: st2 });
    check('site off: level back to 100% (peak about 0.3)', near(r.m.peak, 0.3, 0.03), r.m);
    check('boost ratio: 200% / 100% is about 2', near(boosted / r.m.peak, 2, 0.2), { ratio: boosted / r.m.peak });
    r = await S(`const on = await site(${lightId}, true); await wait(600); return { on: on.enabled, gain: on.gain, badge: await badge(${lightId}), m: await meter(${lightId}) };`);
    check('site on: 200% restored (badge 200, peak about 0.6)', r.on === true && r.gain === 2 && r.badge === '200' && near(r.m.peak, 0.6, 0.06), r);
    // limiter off at 200%: an exact doubling
    r = await S(`await settings({ limiter: false }); await wait(600); const m = await meter(${lightId}); await settings({ limiter: true }); await wait(300); return m;`);
    check('limiter off, 200%: peak is 0.6 within 2%', near(r.peak, 0.6, 0.012), r);
  }

  // ---- 1. shadow roots and other placements ----
  const placements = [
    ['open shadow root added later', '/openlate', 'addOpen()'],
    ['closed shadow root', '/closed', null],
    ['closed shadow root added later', '/closedlate', 'addClosed()'],
    ['custom element defined later (closed root)', '/custom', 'define()'],
    ['shadow root attached later to an element already in the page', '/attachlate', 'attach()'],
  ];
  if (want('boost')) {
    for (const [name, url, later] of placements) {
      const p = track(await open(BASE + url));
      const id = await tabId(p);
      await instrument(id);
      await click(p, 100, 50);
      await S(`await set(${id}, 2); return 1;`);
      await sleep(800);
      if (later) await ev(p, later);
      await sleep(later === 'define()' ? 3000 : 1800);
      const st = await ev(p, 'state()');
      const r = await S(`const g = await get(${id}); return { frames: g.frames, m: await meter(${id}) };`);
      const f = Object.values(r.frames || {})[0] || {};
      check(`${name}: plays and is boosted to 200% (hooked 1, peak about 0.6)`, st[0] && !st[0].paused && f.hooked === 1 && near(r.m.peak, 0.6, 0.06), { media: st, frames: r.frames, m: r.m });
      await close(p);
    }
    // A root attached later to an element already in the page, found only from the click inside it:
    // checked before the first re-walk (2 s), which would not run anyway, as a player was found.
    {
      const p = track(await open(BASE + '/attachclick'));
      const id = await tabId(p);
      await instrument(id);
      await click(p, 100, 50);
      await S(`await set(${id}, 2); return 1;`);
      await sleep(300);
      await ev(p, 'attachPaused()');
      await click(p, 100, 170);
      await sleep(700);
      const st = await ev(p, 'state()');
      const r = await S(`const g = await get(${id}); return { frames: g.frames, m: await meter(${id}) };`);
      const f = Object.values(r.frames || {})[0] || {};
      check('shadow root attached later, played from a click inside it: boosted within 1 s (found 2, hooked 1, peak about 0.6)',
        st[0] && !st[0].paused && f.found === 2 && f.hooked === 1 && near(r.m.peak, 0.6, 0.06), { media: st, frames: r.frames, m: r.m });
      await close(p);
    }
    // cross-origin iframe: the rule comes from the top-level site
    const fr = track(await open(BASE + '/frame'));
    const fid = await tabId(fr);
    await sleep(500);
    await instrument(fid);
    await click(fr, 100, 50);
    await S(`await set(${fid}, 2); return 1;`);
    await sleep(1500);
    const r = await S(`const g = await get(${fid}); return { frames: g.frames, m: await meter(${fid}) };`);
    const hooked = Object.values(r.frames || {}).reduce((n, f) => n + f.hooked, 0);
    check('cross-origin iframe: its player is boosted to 200%', hooked === 1 && near(r.m.peak, 0.6, 0.06), r);
    await close(fr);
  }

  // ---- 5. limiter at 600% ----
  if (want('limiter')) {
    for (const [name, url] of [['tone 0.3', '/light'], ['tone 0.9', '/loud']]) {
      const p = track(await open(BASE + url));
      const id = await tabId(p);
      await instrument(id);
      await click(p, 100, 50);
      await S(`await set(${id}, 2); return 1;`);
      await sleep(800);
      const r = await S(`await set(${id}, 6); const first = await meter(${id}, 400); const steady = await meter(${id}, 1500);
        const g = await get(${id}); return { first, steady, badge: await badge(${id}), limiter: g.settings.limiter };`);
      check(`limiter on, 600%, ${name}: peaks stay below 1.0 (including the jump from 200%)`, r.limiter === true && r.badge === '600' && r.first.peak < 1 && r.steady.peak < 1, r);
      if (url === '/loud') {
        const off = await S(`await settings({ limiter: false }); await wait(500); const m = await meter(${id}, 800); await settings({ limiter: true }); await wait(500);
          const back = await meter(${id}, 1000); return { off: m, back };`);
        check('limiter off, 600%, tone 0.9: unlimited (peak about 5.4); back on: below 1.0', off.off.peak > 4.5 && off.back.peak < 1, off);
      }
      await close(p);
    }
  }

  // ---- 4. shortcuts through the worker's own onCommand listener ----
  if (want('keys')) {
    check('shortcut listener found in background.js', Boolean(cmdMatch));
    // enabled site (the light tab is at 200%)
    let r = await S(`await set(${lightId}, 2); await wait(300); return 1;`);
    const res = await shortcut(lightId, 'volume-up');
    await sleep(500);
    r = await S(`const st = (await chrome.storage.session.get('t${lightId}'))['t${lightId}']; return { gain: st.gain, badge: await badge(${lightId}), m: await meter(${lightId}) };`);
    const osd = await ev(light, `(() => { const o = document.querySelector('volume-plus-osd'); return o ? { open: o.matches(':popover-open') } : null; })()`);
    check('shortcut up on an enabled site: 225%, badge 225, louder', res === 'ok' && r.gain === 2.25 && r.badge === '225' && near(r.m.peak, 0.675, 0.07), r);
    check('shortcut up shows the on-screen indicator (popover open)', osd?.open === true, osd);
    // The indicator uses the popup's language (English unless one was picked), not the browser's.
    const osdText = () => S(`return (await inFrames(${lightId}, () => { const o = document.querySelector('volume-plus-osd');
      const t = o && chrome.dom.openOrClosedShadowRoot(o)?.querySelector('.t'); return t ? t.textContent : null; }))[0];`);
    const textEn = await osdText();
    await S(`await settings({ lang: 'de' }); return 1;`);
    await shortcut(lightId, 'volume-up');
    await sleep(300);
    const textDe = await osdText();
    await S(`await settings({ lang: null }); return 1;`);
    await shortcut(lightId, 'volume-down');
    await sleep(300);
    check("the indicator formats the level in the popup's language (225% in English, 250 % in German)",
      textEn === '225%' && textDe === '250\u00a0%', { textEn, textDe });
    await shortcut(lightId, 'volume-down');
    await shortcut(lightId, 'volume-down');
    await sleep(400);
    r = await S(`const st = (await chrome.storage.session.get('t${lightId}'))['t${lightId}']; return { gain: st.gain, badge: await badge(${lightId}) };`);
    check('shortcut down twice: 175%', r.gain === 1.75 && r.badge === '175', r);
    await shortcut(lightId, 'volume-reset');
    await sleep(500);
    r = await S(`const st = (await chrome.storage.session.get('t${lightId}'))['t${lightId}']; return { gain: st.gain, badge: await badge(${lightId}), m: await meter(${lightId}) };`);
    check('shortcut reset: 100%, badge cleared, level 100%', r.gain === 1 && r.badge === '' && near(r.m.peak, 0.3, 0.03), r);
    // indicator off: no indicator
    await S(`await settings({ osd: false }); return 1;`);
    await sleep(2000); // the previous indicator fades out
    await shortcut(lightId, 'volume-up');
    await sleep(300);
    const osd2 = await ev(light, `(() => { const o = document.querySelector('volume-plus-osd'); return o ? o.matches(':popover-open') : false; })()`);
    check('shortcut with "Volume indicator" off: no indicator', osd2 === false, osd2);
    await S(`await settings({ osd: true }); await set(${lightId}, 1); return 1;`);

    // disabled site (another host)
    const other = track(await open(OTHER + '/light'));
    const oid = await tabId(other);
    await click(other, 100, 50);
    r = await S(`await set(${oid}, 1.5); await wait(400); const off = await site(${oid}, false); await wait(400); return { off: off.enabled, badge: await badge(${oid}) };`);
    check('disabled site: popup:site off answers enabled=false, badge empty', r.off === false && r.badge === '', r);
    const res2 = await shortcut(oid, 'volume-up');
    r = await S(`const during = await badge(${oid}); await wait(1800); const after = await badge(${oid});
      const st = (await chrome.storage.session.get('t${oid}'))['t${oid}']; return { during, after, gain: st.gain };`);
    const osd3 = await ev(other, `Boolean(document.querySelector('volume-plus-osd'))`);
    check('shortcut on a disabled site: "OFF" flash, then the empty badge comes back, volume unchanged, no indicator',
      res2 === 'ok' && r.during === 'OFF' && r.after === '' && r.gain === 1.5 && osd3 === false, { ...r, osd: osd3 });
    await S(`await site(${oid}, true); await set(${oid}, 1); return 1;`);
    await close(other);
    // a browser page
    const sys = track(await open('edge://version/'));
    const sid = await S(`return (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;`);
    await shortcut(null, 'volume-up');
    r = await S(`return await badge(${sid});`);
    check('shortcut on a browser page: "OFF" flash', r === 'OFF', r);
    await close(sys);
    // Real key presses: DevTools key events reach the browser's extension shortcuts (Alt = modifier 1).
    await call('Target.activateTarget', { targetId: light.targetId });
    await S(`await set(${lightId}, 1); return 1;`);
    await key(light, 'ArrowUp', 1);
    await key(light, 'ArrowUp', 1);
    await sleep(500);
    const k1 = await tabState(lightId);
    // Alt+Down only where the browser assigned it (see the check above)
    if (assigned['volume-down'] === 'Alt+Down' || assigned['volume-down'] === 'Alt+Down arrow') await key(light, 'ArrowDown', 1);
    else await shortcut(lightId, 'volume-down');
    await sleep(500);
    const k2 = await tabState(lightId);
    await key(light, '0', 1);
    await sleep(500);
    const k3 = await tabState(lightId);
    check('real keys on an enabled site: Alt+Up x2 = 150%, volume down = 125%, Alt+0 = 100%',
      k1.gain === 1.5 && k1.badge === '150' && k2.gain === 1.25 && k3.gain === 1 && k3.badge === '', { k1, k2, k3 });
    const other2 = track(await open(OTHER + '/light'));
    const o2 = await tabId(other2);
    await S(`await site(${o2}, false); return 1;`);
    await sleep(300);
    await key(other2, 'ArrowUp', 1);
    await sleep(300);
    const k4 = await tabState(o2);
    await sleep(1700);
    const k5 = await tabState(o2);
    check('real Alt+Up on a disabled site: "OFF" flash, cleared after 1.5 s, volume unchanged', k4.badge === 'OFF' && k5.badge === '' && k5.gain === 1, { k4, k5 });
    await S(`await site(${o2}, true); return 1;`);
    await close(other2);
  }

  // ---- 3. the popup ----
  async function openPopup(target) {
    await call('Target.activateTarget', { targetId: target.targetId });
    await sleep(200);
    const pop = track(await open(`chrome-extension://${extId}/popup.html`, { background: true }));
    await sleep(1200);
    // the popup has taken the active tab; bring it to the front so it renders and gets input
    await call('Target.activateTarget', { targetId: pop.targetId });
    await call('Emulation.setFocusEmulationEnabled', { enabled: true }, pop.sessionId);
    await call('Emulation.setDeviceMetricsOverride', { width: 300, height: 640, deviceScaleFactor: 1, mobile: false }, pop.sessionId);
    await sleep(300);
    return pop;
  }
  const ui = (pop) => ev(pop, `(() => { const q = (s) => document.querySelector(s);
    return { host: q('#host').textContent, value: q('#value').textContent, slider: q('#slider').value, sliderDisabled: q('#slider').disabled,
      site: q('#site-toggle').checked, remember: q('#remember').checked, limiter: q('#limiter').checked, osd: q('#osd').checked,
      note: q('#note').hidden ? null : q('#note').textContent, warn: q('#warn').hidden ? null : q('#warn').textContent,
      dir: document.documentElement.dir, lang: document.documentElement.lang, title: document.title,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, loading: document.body.classList.contains('loading') }; })()`);

  if (want('popup')) {
    await S(`await set(${lightId}, 1); const { sites = {} } = await chrome.storage.local.get('sites'); delete sites['127.0.0.1']; await chrome.storage.local.set({ sites }); return 1;`);
    let pop = await openPopup(light);
    let u = await ui(pop);
    check('popup: opens on the test page (host 127.0.0.1, 100%, enabled, visible)', u.host === '127.0.0.1' && u.slider === '100' && u.site && !u.loading, u);
    await shot(pop, 'popup-en');
    // arrow keys move off 100%
    await ev(pop, `document.querySelector('#slider').focus()`);
    await key(pop, 'ArrowRight');
    await sleep(500);
    let t = await tabState(lightId);
    u = await ui(pop);
    check('popup: ArrowRight on the slider moves 100% -> 105%', u.slider === '105' && t.gain === 1.05 && t.badge === '105', { slider: u.slider, value: u.value, ...t });
    for (let i = 0; i < 3; i++) await key(pop, 'ArrowUp');
    await key(pop, 'ArrowLeft');
    await sleep(600);
    t = await tabState(lightId);
    u = await ui(pop);
    check('popup: ArrowUp x3 then ArrowLeft -> 115%', u.slider === '115' && t.gain === 1.15 && u.value.replace(/\s/g, '') === '115%', { slider: u.slider, value: u.value, gain: t.gain });
    await ev(pop, `document.querySelector('#slider').blur()`);
    await key(pop, 'ArrowLeft'); // not focused: nothing must change
    // Remember switch survives a volume change
    await clickEl(pop, '#remember');
    await sleep(400);
    await ev(pop, `document.querySelector('#slider').focus()`);
    await key(pop, 'ArrowRight');
    await sleep(800);
    t = await tabState(lightId);
    u = await ui(pop);
    check('popup: Remember stays on after a volume change and stores the new volume', u.remember === true && t.sites['127.0.0.1'] === 1.2, { remember: u.remember, sites: t.sites, gain: t.gain });
    // Limiter and Indicator switches survive a volume change
    await clickEl(pop, '#settings summary');
    await sleep(200);
    await clickEl(pop, '#limiter');
    await sleep(300);
    await clickEl(pop, '#osd');
    await sleep(300);
    await ev(pop, `document.querySelector('#slider').focus()`);
    await key(pop, 'ArrowRight');
    await sleep(800);
    t = await tabState(lightId);
    u = await ui(pop);
    check('popup: Limiter and Indicator stay off after a volume change', u.limiter === false && u.osd === false && t.settings.limiter === false && t.settings.osd === false && t.gain === 1.25,
      { limiter: u.limiter, osd: u.osd, settings: t.settings, gain: t.gain });
    await clickEl(pop, '#limiter');
    await clickEl(pop, '#osd');
    await sleep(300);
    // a preset click, then switches again
    await clickEl(pop, '#presets button[data-v="200"]');
    await sleep(800);
    t = await tabState(lightId);
    u = await ui(pop);
    check('popup: preset 200 sets 200%; switches still on', t.gain === 2 && u.slider === '200' && u.limiter && u.osd && u.remember, { ...u, gain: t.gain });
    check('popup: no warning and no "no player" note on a page with a boosted player', u.warn === null && u.note === null, { warn: u.warn, note: u.note });
    // languages
    for (const code of ['ar', 'de']) {
      await clickEl(pop, '#lang-btn');
      await sleep(200);
      await clickEl(pop, `#lang-${code}`);
      await sleep(700);
      u = await ui(pop);
      const m = msgs(code);
      const texts = await ev(pop, `[...document.querySelectorAll('[data-i18n]')].map((n) => [n.dataset.i18n, n.textContent, n.hidden || n.closest('[hidden]') !== null])`);
      const wrong = texts.filter(([k, txt]) => m[k] && !m[k].message.includes('$') && txt !== m[k].message);
      const raw = texts.filter(([k, txt]) => txt === k || !txt);
      const stored = (await tabState(lightId)).settings.lang;
      // In RTL the switch sits on the left of its label, in LTR on the right.
      const geo = await ev(pop, `(() => { const t = document.querySelector('#site-toggle').getBoundingClientRect(); const l = document.querySelector('[data-i18n=siteToggle]').getBoundingClientRect(); return { toggle: t.left, label: l.left, visible: t.width > 0 && l.width > 0 }; })()`);
      const dirOk = geo.visible && (code === 'ar' ? u.dir === 'rtl' && geo.toggle < geo.label : u.dir === 'ltr' && geo.toggle > geo.label);
      check(`popup: language ${code}: dir, lang, title and every visible string from _locales/${code}`,
        dirOk && u.lang === code && u.title === m.extName.message && !wrong.length && !raw.length && stored === code && !u.overflow,
        { dir: u.dir, geo, lang: u.lang, title: u.title, stored, overflow: u.overflow, wrong, raw, value: u.value });
      await sleep(300);
      await shot(pop, 'popup-' + code);
    }
    // back to English for the rest
    await clickEl(pop, '#lang-btn');
    await sleep(200);
    await clickEl(pop, '#lang-en');
    await sleep(500);
    const popErrors = problems(pop);
    check('popup: no console errors or warnings', popErrors.length === 0, popErrors);
    await close(pop);
    // Remember off again, so later pages of 127.0.0.1 start at 100%
    await S(`const { sites = {} } = await chrome.storage.local.get('sites'); delete sites['127.0.0.1']; await chrome.storage.local.set({ sites }); return 1;`);

    // the no-player note on a page without media
    const empty = track(await open(BASE + '/empty'));
    const eid = await tabId(empty);
    pop = await openPopup(empty);
    u = await ui(pop);
    check('popup on a page without media: opens at 100% with no note', u.host === '127.0.0.1' && u.slider === '100' && u.note === null, u);
    await clickEl(pop, '#presets button[data-v="200"]');
    await sleep(1800);
    u = await ui(pop);
    const g = await S(`return (await get(${eid})).frames;`);
    check('popup on a page without media: 200% shows the "no player found" note', u.note === en.noMedia.message && u.warn === null, { note: u.note, warn: u.warn, frames: g });
    check('engine reports found 0 on a page without media', Object.values(g || {}).length >= 1 && Object.values(g).every((f) => f.found === 0), g);
    await shot(pop, 'popup-nomedia');
    await clickEl(pop, '#reset');
    await sleep(500);
    u = await ui(pop);
    check('popup: Reset returns to 100% and hides the note', u.slider === '100' && u.note === null, u);
    const popErrors2 = problems(pop);
    check('popup (no media page): no console errors or warnings', popErrors2.length === 0, popErrors2);
    await close(pop);
    await close(empty);

    // A late first answer after a setting changed during the 1.5 s fallback is read again, not dropped.
    const busy = track(await open(BASE + '/stall'));
    await ev(busy, 'stall(4500)');
    pop = await openPopup(busy);
    let early = await ui(pop);
    for (let i = 0; i < 20 && early.loading; i++) {
      await sleep(100);
      early = await ui(pop);
    }
    await ev(pop, `document.querySelector('#limiter').click()`);
    await sleep(5000);
    u = await ui(pop);
    check('popup: a slow page shows "unavailable" first, and its late answer still replaces it after a settings change',
      early.host === '' && u.host === '127.0.0.1' && u.limiter === false && !u.sliderDisabled, { early, late: u });
    await S(`await settings({ limiter: true }); return 1;`);
    await close(pop);
    await close(busy);
  }

  // ---- errors collected by the browser for this extension ----
  const info = await ev(ext, `new Promise((r) => chrome.developerPrivate.getExtensionInfo('${extId}', (i) => r(i ? { runtime: i.runtimeErrors, manifest: i.manifestErrors } : chrome.runtime.lastError?.message)))`).catch((e) => String(e));
  const extErrors = typeof info === 'object' ? [...(info.runtime || []), ...(info.manifest || [])].map((e) => ({ level: e.severity, msg: e.message, src: e.source, ctx: e.contextUrl })) : info;
  check('extension Errors page is empty (developer mode on for the whole run)', Array.isArray(extErrors) && extErrors.length === 0, extErrors);
  const swErr = (logs.get(swSess) || []).filter((l) => l.level === 'error' || l.level === 'warning');
  check('service worker: no console errors or warnings', swErr.length === 0, swErr);
  const pageAc = pages.flatMap((p) => problems(p, /AudioContext/).map((l) => ({ page: p.url, ...l })));
  check('no AudioContext warning on any test page during the whole run', pageAc.length === 0, pageAc);
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  check('script error', false, e.stack || String(e));
} finally {
  for (const id of [...opened]) await call('Target.closeTarget', { targetId: id }).catch(() => {});
  await call('Browser.close').catch(() => {});
  try {
    ws.close();
  } catch {
    /* ignore */
  }
  await sleep(1000);
  proc.kill();
  killBrowser();
  server.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  if (argv.includes('--json')) fs.writeFileSync(opt('json', 'e2e-results.json'), JSON.stringify(results, null, 2));
  process.exit(exitCode);
}
