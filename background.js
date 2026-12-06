// Volume Plus — service worker.
//
// All state lives in chrome.storage because the service worker can be stopped at any time.
//   storage.local:
//     settings  {limiter, osd, mode: 'all' | 'selected', lang: null | '<code>'}
//     access    {hostname: true | false}   explicit per-site "Enabled on this site" decisions
//     sites     {hostname: gain}           "Remember volume" (independent from access)
//   storage.session:
//     t<tabId>  {gain, host, stale, frames: {frameId: {hooked, blocked, failed, needsGesture}}}
//
// Injection model:
//   loader.js (static, every frame) only says "hello".
//   If processing is enabled for the tab's top-level site and the volume is not 100%,
//   the background injects the content.js engine into that frame with chrome.scripting.
//   The rule always comes from the tab's top-level site, including third-party players in iframes.

const MAX_GAIN = 6; // 600%
const DEFAULT_SETTINGS = { limiter: true, osd: true, mode: 'all', lang: null };

const SYSTEM_PROTOCOLS = new Set([
  'about:', 'chrome:', 'chrome-extension:', 'chrome-search:', 'chrome-untrusted:', 'devtools:',
  'edge:', 'extension:', 'view-source:', 'brave:', 'opera:', 'vivaldi:', 'browser:', 'yabrowser:',
]);

const clamp = (g) => Math.min(MAX_GAIN, Math.max(0, Math.round(Number(g) * 100) / 100 || 0));

const hostOf = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : '';
  } catch {
    return '';
  }
};

const isStorePage = (u) =>
  u.hostname === 'chromewebstore.google.com' ||
  (u.hostname === 'chrome.google.com' && u.pathname.startsWith('/webstore')) ||
  (u.hostname === 'microsoftedge.microsoft.com' && u.pathname.startsWith('/addons'));

// State revision: the engine in a frame ignores messages older than the one it already applied.
// Date.now() keeps growing across service worker restarts; the counter separates events within one millisecond.
let revSeq = 0;
const nextRev = () => Date.now() * 1000 + (revSeq++ % 1000);

// Every storage read-modify-write runs in order. This is not state, only execution order.
// Never call locked() from inside locked().
let queue = Promise.resolve();
const locked = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

async function loadConfig() {
  const { settings, access = {}, sites = {} } = await chrome.storage.local.get(['settings', 'access', 'sites']);
  return { settings: { ...DEFAULT_SETTINGS, ...settings }, access, sites };
}

function isEnabled(host, cfg) {
  if (!host) return false;
  const decision = cfg.access[host];
  if (typeof decision === 'boolean') return decision;
  return cfg.settings.mode !== 'selected';
}

async function getTabState(tabId) {
  const key = 't' + tabId;
  const res = await chrome.storage.session.get(key);
  return res[key] || { gain: 1, host: '', frames: {} };
}

async function saveTabState(tabId, st) {
  await chrome.storage.session.set({ ['t' + tabId]: st });
}

// Call only inside locked(). Moves the tab state to the given host.
// newDoc: a new document loaded in the top frame (navigation or reload).
async function resolveTab(tabId, host, newDoc, cfg) {
  const prev = await getTabState(tabId);
  if (prev.host === host && !newDoc) return prev;
  let gain = 1;
  if (host && host in cfg.sites) gain = clamp(cfg.sites[host]);
  else if (host && prev.host === host) gain = prev.gain; // same site: keep the tab volume
  const st = { gain, host, frames: {} };
  await saveTabState(tabId, st);
  return st;
}

function payloadFor(st, cfg, osd = false) {
  const enabled = isEnabled(st.host, cfg);
  return {
    type: 'apply',
    rev: nextRev(),
    host: st.host,
    enabled,
    gain: st.gain,
    limiter: cfg.settings.limiter,
    osd: Boolean(osd && enabled && cfg.settings.osd),
  };
}

const isActive = (p) => p.enabled && p.gain !== 1;

async function updateBadge(tabId, p) {
  try {
    const text = isActive(p) ? String(Math.round(p.gain * 100)) : '';
    await chrome.action.setBadgeText({ tabId, text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: p.gain > 3 ? '#d93025' : p.gain > 1 ? '#e8710a' : '#1a73e8',
      });
      await chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' });
    }
  } catch {
    // the tab may have been closed
  }
}

function send(tabId, p) {
  chrome.tabs.sendMessage(tabId, p).catch(() => {});
}

async function injectEngine(target) {
  try {
    await chrome.scripting.executeScript({ target, files: ['content.js'], injectImmediately: true });
    return true;
  } catch {
    return false;
  }
}

function topHostOf(sender) {
  return hostOf(sender.frameId === 0 ? sender.url : sender.tab?.url);
}

// ---------- applying state to tabs ----------

// Recomputes the state of open tabs (all of them or one site) and sends it to their frames.
async function refreshTabs(onlyHost = null) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      const host = hostOf(tab.url);
      if (!host || (onlyHost && host !== onlyHost)) return;
      const p = await locked(async () => {
        const cfg = await loadConfig();
        const st = await resolveTab(tab.id, host, false, cfg);
        const p = payloadFor(st, cfg);
        await updateBadge(tab.id, p);
        return p;
      });
      if (isActive(p)) await injectEngine({ tabId: tab.id, allFrames: true });
      send(tab.id, p);
    })
  );
}

// update(gain) returns the new volume. On a disabled site nothing changes and null is returned.
async function setGain(tabId, update, { osd = false } = {}) {
  const r = await locked(async () => {
    const cfg = await loadConfig();
    const st = await getTabState(tabId);
    if (!isEnabled(st.host, cfg)) return null;
    const wasActive = st.gain !== 1;
    st.gain = clamp(update(st.gain));
    await saveTabState(tabId, st);
    if (st.host in cfg.sites) {
      cfg.sites[st.host] = st.gain;
      await chrome.storage.local.set({ sites: cfg.sites });
    }
    const p = payloadFor(st, cfg, osd);
    await updateBadge(tabId, p);
    return { p, inject: !wasActive && isActive(p) };
  });
  if (!r) return null;
  if (r.inject) await injectEngine({ tabId, allFrames: true });
  send(tabId, r.p);
  return r.p.gain;
}

function stepGain(gain, dir) {
  if (dir > 0) return gain < 1 ? Math.min(1, gain + 0.1) : gain + 0.25;
  return gain <= 1 ? gain - 0.1 : Math.max(1, gain - 0.25);
}

// ---------- messages from frames ----------

async function onHello(sender, msg) {
  const tabId = sender.tab?.id;
  if (tabId == null) return null;
  const host = topHostOf(sender);
  const p = await locked(async () => {
    const cfg = await loadConfig();
    const st = await resolveTab(tabId, host, sender.frameId === 0, cfg);
    // The page was open before the extension was updated: it may still run the previous engine,
    // which the new version cannot control. The popup offers to reload the tab.
    if (sender.frameId === 0 && msg.preexisting) {
      st.stale = true;
      await saveTabState(tabId, st);
    }
    const p = payloadFor(st, cfg);
    if (sender.frameId === 0) await updateBadge(tabId, p);
    return p;
  });
  // On a disabled site or at 100% the engine is not injected: the frame keeps only loader.js.
  if (isActive(p)) {
    await injectEngine(
      sender.documentId ? { tabId, documentIds: [sender.documentId] } : { tabId, frameIds: [sender.frameId] }
    );
  }
  return null;
}

async function onInit(sender) {
  const tabId = sender.tab?.id;
  if (tabId == null) return null;
  const host = topHostOf(sender);
  return locked(async () => {
    const cfg = await loadConfig();
    const st = await resolveTab(tabId, host, false, cfg);
    return payloadFor(st, cfg);
  });
}

async function onReport(sender, msg) {
  const tabId = sender.tab?.id;
  if (tabId == null) return;
  await locked(async () => {
    const st = await getTabState(tabId);
    if (st.host !== topHostOf(sender)) return; // report from a previous page
    st.frames[sender.frameId] = {
      hooked: msg.hooked | 0,
      blocked: msg.blocked | 0,
      failed: msg.failed | 0,
      needsGesture: Boolean(msg.needsGesture),
    };
    await saveTabState(tabId, st);
  });
}

// ---------- popup ----------

// The actual reason why the extension can or cannot run on the page.
async function classifyPage(tab) {
  let u;
  try {
    u = new URL(tab.url || tab.pendingUrl || '');
  } catch {
    return 'system';
  }
  if (u.protocol === 'file:') return 'file';
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return SYSTEM_PROTOCOLS.has(u.protocol) ? 'system' : 'unsupported';
  }
  if (isStorePage(u)) return 'store';
  // Browser site access is separate from the extension's own site toggle.
  if (!(await chrome.permissions.contains({ origins: [u.origin + '/*'] }))) return 'noPermission';
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => true, injectImmediately: true });
  } catch {
    return 'unavailable';
  }
  return 'ok';
}

async function popupGet(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const page = await classifyPage(tab);
  const host = hostOf(tab.url);
  if (page !== 'ok') {
    const cfg = await loadConfig();
    return { page, host, settings: cfg.settings };
  }
  const { st, cfg } = await locked(async () => {
    const cfg = await loadConfig();
    return { st: await resolveTab(tabId, host, false, cfg), cfg };
  });
  const p = payloadFor(st, cfg);
  // The tab may predate the install: inject the engine if needed (it never starts twice).
  if (isActive(p)) await injectEngine({ tabId, allFrames: true });
  return {
    page,
    host,
    enabled: p.enabled,
    gain: st.gain,
    remembered: host in cfg.sites,
    frames: st.frames,
    stale: Boolean(st.stale),
    settings: cfg.settings,
  };
}

async function popupSite(tabId, on) {
  const tab = await chrome.tabs.get(tabId);
  const host = hostOf(tab.url);
  if (host) {
    await locked(async () => {
      const { access = {} } = await chrome.storage.local.get('access');
      access[host] = Boolean(on);
      await chrome.storage.local.set({ access });
    });
    await refreshTabs(host); // every tab of this site
  }
  return popupGet(tabId);
}

async function popupRemember(tabId, on) {
  await locked(async () => {
    const st = await getTabState(tabId);
    if (!st.host) return;
    const { sites = {} } = await chrome.storage.local.get('sites');
    if (on) sites[st.host] = st.gain;
    else delete sites[st.host];
    await chrome.storage.local.set({ sites });
  });
}

async function popupSettings(patch) {
  const allowed = {};
  if (typeof patch.limiter === 'boolean') allowed.limiter = patch.limiter;
  if (typeof patch.osd === 'boolean') allowed.osd = patch.osd;
  if (patch.mode === 'all' || patch.mode === 'selected') allowed.mode = patch.mode;
  if (typeof patch.lang === 'string' || patch.lang === null) allowed.lang = patch.lang;
  const settings = await locked(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    const next = { ...DEFAULT_SETTINGS, ...settings, ...allowed };
    await chrome.storage.local.set({ settings: next });
    return next;
  });
  if ('mode' in allowed || 'limiter' in allowed) await refreshTabs();
  return settings;
}

async function handle(msg, sender) {
  const fromPage = Boolean(sender.tab);
  switch (msg?.type) {
    case 'hello':
      return fromPage ? onHello(sender, msg) : null;
    case 'init':
      return fromPage ? onInit(sender) : null;
    case 'report':
      return fromPage ? onReport(sender, msg) : null;
  }
  if (fromPage) return null; // popup commands are accepted only from extension pages
  switch (msg?.type) {
    case 'popup:get':
      return popupGet(msg.tabId);
    case 'popup:set':
      return { gain: await setGain(msg.tabId, () => msg.gain) };
    case 'popup:site':
      return popupSite(msg.tabId, msg.on);
    case 'popup:remember':
      return popupRemember(msg.tabId, msg.on);
    case 'popup:settings':
      return popupSettings(msg.patch || {});
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(
    (res) => sendResponse(res ?? null),
    (err) => sendResponse({ error: String(err) })
  );
  return true;
});

// ---------- keyboard shortcuts ----------

chrome.commands.onCommand.addListener(async (command, tab) => {
  try {
    if (!tab?.id) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) return;
    let update;
    if (command === 'volume-up') update = (g) => stepGain(g, +1);
    else if (command === 'volume-down') update = (g) => stepGain(g, -1);
    else if (command === 'volume-reset') update = () => 1;
    else return;
    // On a disabled site setGain does nothing: no volume change, no badge, no indicator.
    await setGain(tab.id, update, { osd: true });
  } catch (err) {
    console.error('Volume Plus: command failed', err);
  }
});

// ---------- lifecycle ----------

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove('t' + tabId).catch(() => {});
});

// After install or update, attach loader.js to already open tabs.
// It requests the state itself, and the engine is injected only where needed.
// On update the tab is marked: the previous engine stays in it until the page reloads.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    const preexisting = reason === 'update';
    await Promise.allSettled(
      tabs.map(async (t) => {
        const target = { tabId: t.id, allFrames: true };
        await chrome.scripting.executeScript({
          target,
          func: (flag) => {
            globalThis.__volumePlusPreexisting = flag;
          },
          args: [preexisting],
        });
        await chrome.scripting.executeScript({ target, files: ['loader.js'] });
      })
    );
  } catch (err) {
    console.warn('Volume Plus: could not attach to open tabs', err);
  }
});
