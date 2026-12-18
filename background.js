// Volume Plus — service worker.
//
// All state lives in chrome.storage because the service worker can be stopped at any time.
//   storage.local:
//     settings  {limiter, osd, mode: 'all' | 'selected', lang: null | '<code>'}
//     access    {hostname: true | false}   explicit per-site "Enabled on this site" decisions
//     sites     {hostname: gain}           "Remember volume" (independent from access)
//   storage.session:
//     t<tabId>  {gain, host, preexisting, stale,
//                frames: {frameId: {hooked, blocked, failed, tainted, found, needsGesture}}}
//     lastRev   last state revision sent to the pages
//     attached  loader.js was attached to the tabs that were open when this extension instance started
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
const count = (n) => Math.max(0, Number(n) | 0);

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

// A page of a site the extension may run on, judged by its address only.
const isSitePage = (url) => {
  if (!hostOf(url)) return false;
  return !isStorePage(new URL(url));
};

// Every storage read-modify-write runs in order. This is not state, only execution order.
// Never call locked() from inside locked().
let queue = Promise.resolve();
const locked = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

// State revision: the engine in a frame ignores messages older than the one it already applied.
// It must only grow while engines live, even if the system clock is set back (time sync after sleep,
// a manual change), otherwise those engines would ignore every change. So the last value is kept in
// storage.session, which outlives service worker restarts and is cleared only together with the
// engines that used it (extension reload or update, browser restart). Call only inside locked().
let lastRev = null;
async function nextRev() {
  if (lastRev === null) lastRev = Number((await chrome.storage.session.get('lastRev')).lastRev) || 0;
  lastRev = Math.max(Date.now() * 1000, lastRev + 1);
  await chrome.storage.session.set({ lastRev });
  return lastRev;
}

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

const isActive = (p) => p.enabled && p.gain !== 1;
const isActiveState = (st, cfg) => isActive({ enabled: isEnabled(st.host, cfg), gain: st.gain });

// The message for the engines. Call only inside locked(): it takes a new revision.
async function payloadFor(st, cfg, osd = false) {
  const enabled = isEnabled(st.host, cfg);
  return {
    type: 'apply',
    rev: await nextRev(),
    host: st.host,
    enabled,
    gain: st.gain,
    limiter: cfg.settings.limiter,
    osd: Boolean(osd && enabled && cfg.settings.osd),
    // The indicator formats the level like the popup, whose default is English, not the browser language.
    lang: cfg.settings.lang || 'en',
  };
}

// ---------- toolbar badge ----------

// Brief "OFF" after a shortcut that could not act, then the previous badge comes back.
// tabId -> {timer, text, color}: the badge to restore.
const flashes = new Map();

async function updateBadge(tabId, p) {
  // The real state replaces a pending "OFF" flash at once, and the flash must not restore an older badge.
  const flash = flashes.get(tabId);
  if (flash) {
    clearTimeout(flash.timer);
    flashes.delete(tabId);
  }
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

// Feedback for a shortcut pressed where it does nothing: a site that is switched off, or a page
// the extension cannot run on. Without it the shortcut looks broken, even in fullscreen.
// Only the badge changes: nothing is injected into the page.
async function flashOff(tabId) {
  let flash = flashes.get(tabId);
  try {
    if (!flash) {
      // Snapshot once, so repeated presses do not take "OFF" for the badge to restore.
      const [text, color] = await Promise.all([
        chrome.action.getBadgeText({ tabId }),
        chrome.action.getBadgeBackgroundColor({ tabId }),
      ]);
      flash = { timer: 0, text, color };
    }
    clearTimeout(flash.timer);
    flashes.set(tabId, flash);
    await chrome.action.setBadgeText({ tabId, text: 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#5f6368' });
    await chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' });
  } catch {
    flashes.delete(tabId); // the tab was closed
    return;
  }
  flash.timer = setTimeout(async () => {
    if (flashes.get(tabId) !== flash) return;
    flashes.delete(tabId);
    try {
      await chrome.action.setBadgeText({ tabId, text: flash.text });
      if (flash.text) await chrome.action.setBadgeBackgroundColor({ tabId, color: flash.color });
    } catch {
      // the tab was closed
    }
  }, 1500);
}

// ---------- pages ----------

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

// Whether the extension can run in the tab's top frame right now. Fails on browser error pages,
// on hosts blocked by policy, and where site access is withheld and no activeTab grant applies.
async function canScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => true, injectImmediately: true });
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
        const p = await payloadFor(st, cfg);
        await updateBadge(tab.id, p);
        return p;
      });
      if (isActive(p)) await injectEngine({ tabId: tab.id, allFrames: true });
      send(tab.id, p);
    })
  );
}

// update(gain) returns the new volume. Returns {gain} with the volume that was set,
// or {gain: null, reason: 'off' | 'unavailable'} when nothing changed.
// The site comes from the tab's address, not from the last stored state: the tab may have moved
// to a page where loader.js cannot run (error page, store, browser page), or the state may be missing.
// probe: check first that the page can run the extension (the popup has already checked it).
async function setGain(tabId, update, { osd = false, probe = false } = {}) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const url = tab?.url || tab?.pendingUrl || '';
  if (!isSitePage(url)) return { gain: null, reason: 'unavailable' };
  const host = hostOf(url);
  // On a disabled site nothing is injected, not even the probe.
  if (!isEnabled(host, await loadConfig())) return { gain: null, reason: 'off' };
  if (probe && !(await canScript(tabId))) return { gain: null, reason: 'unavailable' };
  const r = await locked(async () => {
    const cfg = await loadConfig();
    if (!isEnabled(host, cfg)) return null;
    const prev = await getTabState(tabId);
    const st = await resolveTab(tabId, host, false, cfg);
    // An engine runs in the tab only if it was already boosting this site. A new or replaced state
    // (no loader in the tab, other site) may start above 100% from "Remember volume".
    const hadEngine = prev.host === host && isActiveState(prev, cfg);
    st.gain = clamp(update(st.gain));
    await saveTabState(tabId, st);
    if (host in cfg.sites) {
      cfg.sites[host] = st.gain;
      await chrome.storage.local.set({ sites: cfg.sites });
    }
    const p = await payloadFor(st, cfg, osd);
    await updateBadge(tabId, p);
    // A shortcut also re-injects: after a reload under an activeTab grant no loader.js runs, so
    // the stored state may say "boosting" while the new page has no engine. Injecting twice is a no-op.
    return { p, inject: isActive(p) && (!hadEngine || probe) };
  });
  if (!r) return { gain: null, reason: 'off' };
  if (r.inject) await injectEngine({ tabId, allFrames: true });
  send(tabId, r.p);
  return { gain: r.p.gain };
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
    // The page was open before the extension was updated, reloaded or re-enabled: the previous engine
    // may still own its players, and the new one cannot control them. onReport marks the tab stale
    // only when that really happens, so the popup offers a reload only where it helps.
    if (msg.preexisting && !st.preexisting) {
      st.preexisting = true;
      await saveTabState(tabId, st);
    }
    const p = await payloadFor(st, cfg);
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
    const f = {
      hooked: count(msg.hooked),
      blocked: count(msg.blocked),
      failed: count(msg.failed),
      tainted: count(msg.tainted),
      found: count(msg.found),
      needsGesture: Boolean(msg.needsGesture),
    };
    st.frames[sender.frameId] = f;
    // A player the new engine cannot take over in a page the previous engine ran in: that is
    // the previous engine holding it, and only a reload frees it.
    if (st.preexisting && f.failed > 0) st.stale = true;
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
  // Try the page first: opening the popup grants activeTab, which works even when the user limited
  // the extension's site access ("On click", specific sites). permissions.contains() does not see it.
  if (await canScript(tab.id)) return 'ok';
  // Browser site access is separate from the extension's own site toggle.
  if (!(await chrome.permissions.contains({ origins: [u.origin + '/*'] }))) return 'noPermission';
  return 'unavailable';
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
  // The tab may predate the install, or run without loader.js under an activeTab grant:
  // inject the engine if needed (it never starts twice).
  if (isActiveState(st, cfg)) await injectEngine({ tabId, allFrames: true });
  return {
    page,
    host,
    enabled: isEnabled(st.host, cfg),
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

// The popup and other pages of this extension. A missing sender.tab is not enough: content scripts
// in frames outside tabs (browser side panels, web panels) send messages without one too.
const isExtensionPage = (sender) =>
  sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));

async function handle(msg, sender) {
  if (!isExtensionPage(sender)) {
    // A prerendered page is not shown yet; loader.js says hello once it is (and no engine runs before).
    if (sender.documentLifecycle === 'prerender') return null;
    switch (msg?.type) {
      case 'hello':
        return onHello(sender, msg);
      case 'init':
        return onInit(sender);
      case 'report':
        return onReport(sender, msg);
      default:
        return null; // popup commands are accepted only from extension pages
    }
  }
  switch (msg?.type) {
    case 'popup:get':
      return popupGet(msg.tabId);
    case 'popup:set':
      return setGain(msg.tabId, () => msg.gain);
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
    // The shortcut grants activeTab, so this also works where site access is limited to "On click".
    const r = await setGain(tab.id, update, { osd: true, probe: true });
    if (r.gain === null) await flashOff(tab.id);
  } catch (err) {
    console.error('Volume Plus: command failed', err);
  }
});

// ---------- lifecycle ----------

chrome.tabs.onRemoved.addListener((tabId) => {
  flashes.delete(tabId);
  chrome.storage.session.remove('t' + tabId).catch(() => {});
});

// What started this instance of the extension. Listeners must be added synchronously at the top level.
// Re-enabling the extension fires no event at all, hence the timeout.
const startReason = new Promise((resolve) => {
  chrome.runtime.onInstalled.addListener(({ reason }) => resolve(reason));
  chrome.runtime.onStartup.addListener(() => resolve('startup'));
  setTimeout(() => resolve('enable'), 1000);
});

// Browsers do not run manifest content scripts in tabs that are already open. So when this extension
// instance starts (install, update, reload, re-enable) loader.js is attached to them here; it asks for
// the state itself, and the engine is injected only where needed. storage.session is cleared exactly
// when a new instance starts, so the flag makes this run once per instance, not on every worker restart.
async function attachOpenTabs() {
  if ((await chrome.storage.session.get('attached')).attached) return;
  await chrome.storage.session.set({ attached: true });
  const reason = await startReason;
  // At browser startup every tab loads its pages anew, with the manifest loader. A browser or shared
  // module update arrives at such a startup too (onStartup and onInstalled race), so it is no reason either.
  if (reason === 'startup' || reason === 'chrome_update' || reason === 'shared_module_update') return;
  // After an update, reload or re-enable the previous engine may still run in a tab until it reloads.
  const preexisting = reason !== 'install';
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.allSettled(
    tabs.map(async (t) => {
      // Frames whose loader already runs in this instance (a page that loaded meanwhile) are skipped.
      const results = await chrome.scripting.executeScript({
        target: { tabId: t.id, allFrames: true },
        func: (flag) => {
          if (globalThis.__volumePlusLoader) return false;
          globalThis.__volumePlusPreexisting = flag;
          return true;
        },
        args: [preexisting],
      });
      const frameIds = results.filter((r) => r.result === true).map((r) => r.frameId);
      if (frameIds.length) {
        await chrome.scripting.executeScript({ target: { tabId: t.id, frameIds }, files: ['loader.js'] });
      }
    })
  );
}

attachOpenTabs().catch((err) => console.warn('Volume Plus: could not attach to open tabs', err));
