// A minimal fake of the chrome.* APIs that background.js uses, and a loader that runs the unchanged
// background.js in a node:vm context with it. Tests talk to the worker only through its listeners
// (runtime.onMessage, commands.onCommand, tabs.onRemoved, onInstalled/onStartup), like the browser does:
// top-level helpers declared with const are not reachable from outside the vm context anyway.
//
// Timers are fake: setTimeout/clearTimeout/Date.now in the worker use a manual clock that the test
// moves with advance(ms), so the 1.5 s badge flash and the 1 s startup timeout take no real time.
//
// Objects created inside the vm context have other prototypes than the test's own, so compare them
// with plain(), not directly with assert.deepStrictEqual.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');

export const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
// sender of messages from the popup
export const POPUP = Object.freeze({ id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html`, origin: `chrome-extension://${EXT_ID}` });

// A JSON round trip gives plain objects of this realm, comparable with deepStrictEqual.
export const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Lets every pending promise chain of the worker run. The mocks never wait for real timers,
// so all of the worker's work is microtasks, and they are all done before setImmediate fires.
export const flush = () => new Promise((r) => setImmediate(r));

// chrome.storage area. Values are cloned on the way in and out, as the real API does.
export function area(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(keys) {
      const ks = keys == null ? Object.keys(data) : [].concat(keys);
      return Object.fromEntries(ks.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) data[k] = structuredClone(v);
    },
    async remove(k) {
      for (const x of [].concat(k)) delete data[x];
    },
  };
}

const event = () => {
  const ls = [];
  return { addListener: (f) => ls.push(f), ls, fire: (...a) => ls.map((f) => f(...a)) };
};

// opts:
//   tabs           [{id, url}] the open tabs (the test may change tab.url later to simulate navigation)
//   local, session initial storage contents (session defaults to {attached: true}: no startup attach)
//   localArea, sessionArea  reuse storage areas, to simulate a service worker restart
//   scriptable(tabId, frameId) -> bool   whether executeScript works there (default: yes)
//   frames(tabId) -> [frameId]           frames for allFrames injections (default [0])
//   loaderRan(tabId, frameId) -> bool    loader.js of this instance already runs there
//   contains(origin) -> bool             chrome.permissions.contains (default: yes)
//   now            initial clock value in ms
export function loadBackground(opts = {}) {
  const tabs = opts.tabs || [];
  const sent = [];
  const injected = [];
  const probes = [];
  const badges = {};
  const colors = {};
  const session = opts.sessionArea || area(opts.session ?? { attached: true });
  const local = opts.localArea || area(opts.local || {});
  const scriptable = opts.scriptable || (() => true);
  const framesOf = opts.frames || (() => [0]);

  // ---------- fake clock ----------
  const clock = { now: opts.now ?? 1_800_000_000_000 };
  const timers = new Map();
  let timerSeq = 0;
  const setTimeoutFake = (fn, ms = 0) => {
    const id = ++timerSeq;
    timers.set(id, { fn, at: clock.now + Math.max(0, Number(ms) || 0) });
    return id;
  };
  const clearTimeoutFake = (id) => {
    timers.delete(id);
  };
  // Runs the timers due within ms, in order, letting the worker finish its work after each one.
  const advance = async (ms) => {
    const end = clock.now + ms;
    await flush();
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
      if (!next) break;
      timers.delete(next[0]);
      clock.now = next[1].at;
      next[1].fn();
      await flush();
    }
    clock.now = end;
    await flush();
  };

  const chrome = {
    storage: { local, session },
    runtime: {
      id: EXT_ID,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      onMessage: event(),
      onInstalled: event(),
      onStartup: event(),
    },
    commands: { onCommand: event() },
    tabs: {
      onRemoved: event(),
      async query(q = {}) {
        let list = tabs;
        if (q.url) list = list.filter((t) => /^https?:/.test(t.url || ''));
        if (q.active) list = list.filter((t) => t.active !== false);
        return list.map((t) => ({ ...t }));
      },
      async get(id) {
        const t = tabs.find((x) => x.id === id);
        if (!t) throw new Error(`No tab with id: ${id}.`);
        return { ...t };
      },
      async sendMessage(tabId, p) {
        sent.push({ tabId, p: plain(p) });
      },
    },
    action: {
      async setBadgeText({ tabId, text }) {
        badges[tabId] = text;
      },
      async getBadgeText({ tabId }) {
        return badges[tabId] ?? '';
      },
      async setBadgeBackgroundColor({ tabId, color }) {
        colors[tabId] = color;
      },
      async getBadgeBackgroundColor({ tabId }) {
        return colors[tabId] ?? [0, 0, 0, 0];
      },
      async setBadgeTextColor() {},
    },
    scripting: {
      async executeScript(o) {
        const { tabId } = o.target;
        const ids = o.target.frameIds || (o.target.allFrames ? framesOf(tabId) : [0]);
        if (o.func && !o.args) {
          // canScript(): a frame-0 probe
          probes.push(plain(o.target));
          if (!ids.every((f) => scriptable(tabId, f))) throw new Error('Cannot access contents of the page.');
          return ids.map((frameId) => ({ frameId, result: true }));
        }
        const ok = ids.filter((f) => scriptable(tabId, f));
        if (!ok.length) throw new Error('Cannot access contents of the page.');
        injected.push({ target: plain(o.target), files: o.files ? [...o.files] : undefined, args: o.args ? plain(o.args) : undefined, func: Boolean(o.func) });
        if (o.func) {
          // attachOpenTabs(): the function runs in each frame; emulate its result.
          return ok.map((frameId) => ({ frameId, result: opts.loaderRan?.(tabId, frameId) ? false : true }));
        }
        return ok.map((frameId) => ({ frameId, result: undefined }));
      },
    },
    permissions: {
      async contains({ origins }) {
        return opts.contains ? opts.contains(origins[0]) : true;
      },
    },
  };

  const errors = [];
  const ctx = vm.createContext({
    chrome,
    URL,
    console: { ...console, error: (...a) => errors.push(a), warn: (...a) => errors.push(a) },
    Date: { now: () => clock.now },
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
  });
  vm.runInContext(SOURCE, ctx, { filename: path.join(ROOT, 'background.js') });

  // Sends a message the way runtime.sendMessage does and resolves with the response.
  const dispatch = (msg, sender = POPUP) =>
    new Promise((resolve) => {
      let answered = false;
      const keep = chrome.runtime.onMessage.ls[0](msg, sender, (r) => {
        answered = true;
        resolve(plain(r));
      });
      if (keep !== true && !answered) resolve(undefined);
    });

  // The sender of a message from a frame of the tab, as Chrome builds it.
  const page = (tab, frameId = 0, extra = {}) => ({
    id: EXT_ID,
    tab: { ...tab },
    frameId,
    url: frameId === 0 ? tab.url : 'https://player.example.net/embed',
    origin: frameId === 0 ? new URL(tab.url).origin : 'https://player.example.net',
    documentId: `doc-${tab.id}-${frameId}`,
    documentLifecycle: 'active',
    ...extra,
  });

  const command = async (name, tab) => {
    await Promise.all(chrome.commands.onCommand.fire(name, tab && { ...tab }));
    await flush();
  };

  const engineInjections = () => injected.filter((o) => o.files?.[0] === 'content.js');
  const applies = (tabId) => sent.filter((s) => s.tabId === tabId && s.p.type === 'apply').map((s) => s.p);
  const tabState = (tabId) => plain(session.data['t' + tabId]);

  return {
    chrome, ctx, clock, advance, timers, errors,
    sent, injected, probes, badges, colors, session, local,
    dispatch, page, command, engineInjections, applies, tabState,
  };
}
