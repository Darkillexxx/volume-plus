// Service worker state logic, tested through its listeners with a mocked chrome API.
// Run: node --test (or npm test)
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground, POPUP, EXT_ID } from './chrome-mock.mjs';

const tab = (id = 7, url = 'https://www.example.com/watch') => ({ id, url });
const HOST = 'www.example.com';

// Opens the tab the way the browser does: the manifest loader says hello from the top frame.
async function opened(opts = {}) {
  const t = opts.tab || tab();
  const bg = loadBackground({ tabs: [t], ...opts });
  await bg.dispatch({ type: 'hello' }, bg.page(t));
  return { t, bg };
}

describe('site decisions and modes', () => {
  test("'all' mode: a site without a decision is enabled; at 100% nothing is injected", async () => {
    const { bg } = await opened();
    const r = await bg.dispatch({ type: 'popup:get', tabId: 7 });
    assert.equal(r.page, 'ok');
    assert.equal(r.host, HOST);
    assert.equal(r.enabled, true);
    assert.equal(r.gain, 1);
    assert.equal(r.remembered, false);
    assert.equal(r.settings.mode, 'all');
    assert.equal(bg.engineInjections().length, 0);
    assert.equal(bg.badges[7], '');
  });

  test("'all' mode: a site switched off refuses volume changes and gets no engine", async () => {
    const { bg } = await opened({ local: { access: { [HOST]: false }, sites: { [HOST]: 3 } } });
    assert.equal(bg.engineInjections().length, 0, 'remembered boost is not applied on a disabled site');
    assert.equal(bg.badges[7], '');
    assert.deepEqual(await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 }), { gain: null, reason: 'off' });
    assert.equal(bg.engineInjections().length, 0);
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).enabled, false);
  });

  test("'selected' mode: only sites with an explicit 'on' decision are enabled", async () => {
    const { bg } = await opened({ local: { settings: { mode: 'selected' } } });
    assert.deepEqual(await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 }), { gain: null, reason: 'off' });
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).enabled, false);

    const on = await opened({ local: { settings: { mode: 'selected' }, access: { [HOST]: true } } });
    assert.deepEqual(await on.bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 }), { gain: 2 });
    assert.equal(on.bg.badges[7], '200');
  });

  test('popup:site stores the decision for the host and updates every tab of that site only', async () => {
    const a = tab(7);
    const b = tab(8, 'https://www.example.com/other');
    const c = tab(9, 'https://elsewhere.example.org/');
    const bg = loadBackground({ tabs: [a, b, c] });
    for (const t of [a, b, c]) await bg.dispatch({ type: 'hello' }, bg.page(t));
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    await bg.dispatch({ type: 'popup:set', tabId: 9, gain: 2 });
    const before9 = bg.applies(9).length;

    let r = await bg.dispatch({ type: 'popup:site', tabId: 7, on: false });
    assert.equal(r.enabled, false);
    assert.deepEqual(bg.local.data.access, { [HOST]: false });
    assert.equal(bg.applies(7).at(-1).enabled, false);
    assert.equal(bg.applies(8).at(-1).enabled, false, 'other tab of the same site');
    assert.equal(bg.applies(9).length, before9, 'a tab of another site is left alone');
    assert.equal(bg.badges[7], '');
    assert.equal(bg.badges[9], '200');

    r = await bg.dispatch({ type: 'popup:site', tabId: 7, on: true });
    assert.equal(r.enabled, true);
    assert.equal(r.gain, 2, 'the tab volume survives switching the site off and on');
    assert.equal(bg.badges[7], '200');
    assert.deepEqual(bg.local.data.access, { [HOST]: true });
  });

  test("switching to 'selected' mode turns off open tabs that have no decision", async () => {
    const { bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    const s = await bg.dispatch({ type: 'popup:settings', patch: { mode: 'selected' } });
    assert.equal(s.mode, 'selected');
    assert.equal(bg.applies(7).at(-1).enabled, false);
    assert.equal(bg.badges[7], '');
  });

  test("frames follow the tab's top-level site, also for third-party players", async () => {
    const { t, bg } = await opened({ local: { sites: { [HOST]: 2 } } });
    await bg.dispatch({ type: 'hello' }, bg.page(t, 3));
    const st = bg.tabState(7);
    assert.equal(st.host, HOST);
    assert.equal(st.gain, 2);
    const targets = bg.engineInjections().map((o) => o.target);
    assert.deepEqual(targets, [
      { tabId: 7, documentIds: ['doc-7-0'] },
      { tabId: 7, documentIds: ['doc-7-3'] },
    ]);
    // a player in a frame of a site switched off is not processed, whatever the player's own site
    const off = await opened({ local: { sites: { [HOST]: 2 }, access: { [HOST]: false, 'player.example.net': true } } });
    await off.bg.dispatch({ type: 'hello' }, off.bg.page(off.t, 3));
    assert.equal(off.bg.engineInjections().length, 0);
  });

  test('without sender.documentId (older browsers) the engine targets the frame id', async () => {
    const t = tab();
    const bg = loadBackground({ tabs: [t], local: { sites: { [HOST]: 2 } } });
    await bg.dispatch({ type: 'hello' }, bg.page(t, 0, { documentId: undefined }));
    assert.deepEqual(bg.engineInjections()[0].target, { tabId: 7, frameIds: [0] });
  });
});

describe('volume values', () => {
  test('popup:set clamps to 0..600% and rounds to whole percent', async () => {
    const { bg } = await opened();
    const cases = [[9, 6], [-1, 0], [Number.NaN, 0], ['abc', 0], [null, 0], ['2', 2], [1.234, 1.23], [6, 6], [0, 0]];
    for (const [input, want] of cases) {
      const r = await bg.dispatch({ type: 'popup:set', tabId: 7, gain: input });
      assert.equal(r.gain, want, `gain ${String(input)}`);
      assert.equal(bg.tabState(7).gain, want);
    }
  });

  test('badge shows the percentage while boosting, with a color per range', async () => {
    const { bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 9 });
    assert.equal(bg.badges[7], '600');
    assert.equal(bg.colors[7], '#d93025');
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 1.5 });
    assert.equal(bg.badges[7], '150');
    assert.equal(bg.colors[7], '#e8710a');
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 0.5 });
    assert.equal(bg.badges[7], '50');
    assert.equal(bg.colors[7], '#1a73e8');
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 1 });
    assert.equal(bg.badges[7], '');
  });

  test('the engine is injected once, when the volume first leaves 100%', async () => {
    const { bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 1 });
    assert.equal(bg.engineInjections().length, 0);
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 3 });
    assert.equal(bg.engineInjections().length, 1);
    assert.deepEqual(bg.engineInjections()[0].target, { tabId: 7, allFrames: true });
    assert.equal(bg.probes.length, 0, 'the popup has already checked the page');
    const p = bg.applies(7).at(-1);
    assert.equal(p.gain, 3);
    assert.equal(p.host, HOST);
    assert.equal(p.enabled, true);
    assert.equal(p.limiter, true);
    assert.equal(p.osd, false, 'no on-screen indicator for popup changes');
  });

  test('popup:set on a store page or a browser page is refused as unavailable', async () => {
    for (const url of ['https://chromewebstore.google.com/detail/x', 'https://chrome.google.com/webstore/detail/x', 'https://microsoftedge.microsoft.com/addons/detail/x', 'chrome://settings/', 'file:///C:/a.mp4', undefined]) {
      const bg = loadBackground({ tabs: [{ id: 7, url }] });
      assert.deepEqual(await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 }), { gain: null, reason: 'unavailable' }, String(url));
      assert.equal(bg.engineInjections().length, 0);
    }
  });
});

describe('revisions', () => {
  test('every state sent to the pages has a higher revision than the one before', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 }); // same clock value
    await bg.dispatch({ type: 'popup:settings', patch: { limiter: false } });
    const init = await bg.dispatch({ type: 'init' }, bg.page(t));
    const revs = [...bg.applies(7).map((p) => p.rev), init.rev];
    assert.ok(revs.length >= 4);
    for (let i = 1; i < revs.length; i++) assert.ok(revs[i] > revs[i - 1], `rev ${i}: ${revs[i]} > ${revs[i - 1]}`);
    assert.equal(bg.session.data.lastRev, revs.at(-1), 'kept in storage.session');
  });

  test('revisions keep growing when the clock goes back, across a worker restart', async () => {
    const { t, bg } = await opened({ now: 2_000_000_000_000 });
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    const r1 = bg.applies(7).at(-1).rev;
    bg.clock.now -= 3_600_000; // clock set back one hour
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 3 });
    const r2 = bg.applies(7).at(-1).rev;
    assert.ok(r2 > r1, `${r2} > ${r1}`);
    // worker restart: same storage, fresh memory, clock still behind
    const bg2 = loadBackground({ tabs: [t], now: bg.clock.now, sessionArea: bg.session, localArea: bg.local });
    await bg2.dispatch({ type: 'popup:set', tabId: 7, gain: 4 });
    const r3 = bg2.applies(7).at(-1).rev;
    assert.ok(r3 > r2, `${r3} > ${r2}`);
    const init = await bg2.dispatch({ type: 'init' }, bg2.page(t));
    assert.ok(init.rev > r3);
  });
});

describe('remembered volume', () => {
  test('popup:remember stores the volume, popup:set keeps it current, off removes it', async () => {
    const { bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2.5 });
    assert.equal(await bg.dispatch({ type: 'popup:remember', tabId: 7, on: true }), null);
    assert.deepEqual(bg.local.data.sites, { [HOST]: 2.5 });
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).remembered, true);
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 3 });
    assert.deepEqual(bg.local.data.sites, { [HOST]: 3 });
    await bg.dispatch({ type: 'popup:remember', tabId: 7, on: false });
    assert.deepEqual(bg.local.data.sites, {});
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 4 });
    assert.deepEqual(bg.local.data.sites, {}, 'not remembered again by a later change');
  });

  test('a new document of a remembered site starts at the remembered volume', async () => {
    const t = tab(7, 'https://first.example.org/');
    const bg = loadBackground({ tabs: [t], local: { sites: { [HOST]: 2 } } });
    await bg.dispatch({ type: 'hello' }, bg.page(t));
    assert.equal(bg.tabState(7).gain, 1);
    t.url = 'https://www.example.com/watch';
    await bg.dispatch({ type: 'hello' }, bg.page(t));
    assert.equal(bg.tabState(7).host, HOST);
    assert.equal(bg.tabState(7).gain, 2);
    assert.equal(bg.badges[7], '200');
    assert.equal(bg.engineInjections().length, 1);
    // a stored value out of range is clamped
    const bg2 = loadBackground({ tabs: [t], local: { sites: { [HOST]: 50 } } });
    await bg2.dispatch({ type: 'hello' }, bg2.page(t));
    assert.equal(bg2.tabState(7).gain, 6);
  });

  test('without "Remember volume", a reload keeps the tab volume and another site starts at 100%', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 2 });
    await bg.dispatch({ type: 'hello' }, bg.page(t)); // reload: new document, same site
    assert.equal(bg.tabState(7).gain, 2);
    t.url = 'https://other.example.org/';
    await bg.dispatch({ type: 'hello' }, bg.page(t));
    assert.equal(bg.tabState(7).gain, 1);
    assert.equal(bg.badges[7], '');
  });

  test('popup:remember on a tab without a site does nothing', async () => {
    const bg = loadBackground({ tabs: [{ id: 7, url: 'chrome://newtab/' }] });
    assert.equal(await bg.dispatch({ type: 'popup:remember', tabId: 7, on: true }), null);
    assert.equal(bg.local.data.sites, undefined);
  });
});

describe('popup message validation', () => {
  test('popup commands are refused from pages, tabless content scripts and other extensions', async () => {
    const { t, bg } = await opened();
    const refused = [
      bg.page(t),
      bg.page(t, 3),
      { id: EXT_ID, url: 'https://web.panel.example/', origin: 'https://web.panel.example', frameId: 0 },
      { id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', url: 'chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/popup.html' },
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}.evil.example/popup.html` },
      { id: EXT_ID },
    ];
    for (const sender of refused) {
      for (const msg of [
        { type: 'popup:settings', patch: { mode: 'selected' } },
        { type: 'popup:set', tabId: 7, gain: 5 },
        { type: 'popup:site', tabId: 7, on: false },
        { type: 'popup:remember', tabId: 7, on: true },
        { type: 'popup:get', tabId: 7 },
      ]) {
        assert.equal(await bg.dispatch(msg, sender), null, `${msg.type} from ${sender.url}`);
      }
    }
    assert.equal(bg.local.data.settings, undefined);
    assert.equal(bg.local.data.access, undefined);
    assert.equal(bg.local.data.sites, undefined);
    assert.equal(bg.tabState(7).gain, 1);
    assert.equal(bg.engineInjections().length, 0);
    const s = await bg.dispatch({ type: 'popup:settings', patch: { mode: 'selected' } }, POPUP);
    assert.equal(s.mode, 'selected');
  });

  test('popup:settings keeps only known keys with valid values', async () => {
    const bg = loadBackground();
    let s = await bg.dispatch({ type: 'popup:settings', patch: { mode: 'none', limiter: 'yes', osd: 1, lang: 5, evil: true, __proto__: { x: 1 } } });
    assert.deepEqual(s, { limiter: true, osd: true, mode: 'all', lang: null });
    assert.deepEqual(bg.local.data.settings, { limiter: true, osd: true, mode: 'all', lang: null });
    s = await bg.dispatch({ type: 'popup:settings', patch: { mode: 'selected', limiter: false, osd: false, lang: 'he' } });
    assert.deepEqual(s, { limiter: false, osd: false, mode: 'selected', lang: 'he' });
    s = await bg.dispatch({ type: 'popup:settings', patch: { lang: null } });
    assert.equal(s.lang, null);
    s = await bg.dispatch({ type: 'popup:settings' });
    assert.deepEqual(s, { limiter: false, osd: false, mode: 'selected', lang: null });
  });

  test('unknown or malformed messages get null and change nothing', async () => {
    const { t, bg } = await opened();
    for (const msg of [null, undefined, 42, 'popup:get', {}, { type: 'apply' }, { type: 'popup:nope' }]) {
      assert.equal(await bg.dispatch(msg, POPUP), null);
      assert.equal(await bg.dispatch(msg, bg.page(t)), null);
    }
    assert.equal(bg.tabState(7).gain, 1);
  });

  test('a popup message for a closed tab answers with an error instead of hanging', async () => {
    const bg = loadBackground();
    const r = await bg.dispatch({ type: 'popup:get', tabId: 99 });
    assert.match(r.error, /No tab/);
  });
});

describe('popup:get page classification', () => {
  const classify = async (url, opts = {}) => {
    const bg = loadBackground({ tabs: [{ id: 7, url }], ...opts });
    return (await bg.dispatch({ type: 'popup:get', tabId: 7 })).page;
  };

  test('pages the extension never runs on', async () => {
    assert.equal(await classify('chrome://extensions/'), 'system');
    assert.equal(await classify('edge://settings/'), 'system');
    assert.equal(await classify('about:blank'), 'system');
    assert.equal(await classify(undefined), 'system');
    assert.equal(await classify('file:///C:/video.mp4'), 'file');
    assert.equal(await classify('ftp://example.com/'), 'unsupported');
    assert.equal(await classify('https://chromewebstore.google.com/detail/x'), 'store');
    assert.equal(await classify('https://microsoftedge.microsoft.com/addons/detail/x'), 'store');
  });

  test('the page is tried before permissions.contains (activeTab grant)', async () => {
    const url = 'https://www.example.com/';
    assert.equal(await classify(url, { contains: () => false }), 'ok');
    assert.equal(await classify(url, { contains: () => false, scriptable: () => false }), 'noPermission');
    assert.equal(await classify(url, { contains: () => true, scriptable: () => false }), 'unavailable');
  });

  test('a non-ok page answers without tab state', async () => {
    const bg = loadBackground({ tabs: [{ id: 7, url: 'chrome://newtab/' }] });
    const r = await bg.dispatch({ type: 'popup:get', tabId: 7 });
    assert.deepEqual(Object.keys(r).sort(), ['host', 'page', 'settings']);
  });

  test('under activeTab a remembered boost gets its engine when the popup opens', async () => {
    const bg = loadBackground({ tabs: [tab()], contains: () => false, local: { sites: { [HOST]: 1.5 } } });
    const r = await bg.dispatch({ type: 'popup:get', tabId: 7 });
    assert.equal(r.page, 'ok');
    assert.equal(r.gain, 1.5);
    assert.equal(r.enabled, true);
    assert.equal(bg.engineInjections().length, 1);
  });
});

describe('keyboard shortcuts', () => {
  test('steps: +25% above 100%, 10% below, never past the limits', async () => {
    const { t, bg } = await opened();
    const steps = [
      ['volume-up', 1.25], ['volume-up', 1.5], ['volume-down', 1.25], ['volume-down', 1],
      ['volume-down', 0.9], ['volume-up', 1], ['volume-reset', 1],
    ];
    for (const [cmd, want] of steps) {
      await bg.command(cmd, t);
      assert.equal(bg.tabState(7).gain, want, `${cmd} -> ${want}`);
    }
    for (let i = 0; i < 30; i++) await bg.command('volume-up', t);
    assert.equal(bg.tabState(7).gain, 6);
    for (let i = 0; i < 40; i++) await bg.command('volume-down', t);
    assert.equal(bg.tabState(7).gain, 0);
    await bg.command('volume-reset', t);
    assert.equal(bg.tabState(7).gain, 1);
    await bg.command('volume-sideways', t);
    assert.equal(bg.tabState(7).gain, 1, 'unknown command');
  });

  test('a shortcut shows the on-screen indicator and re-injects the engine (reload under activeTab)', async () => {
    const { t, bg } = await opened();
    await bg.command('volume-up', t);
    await bg.command('volume-up', t);
    const p = bg.applies(7).at(-1);
    assert.equal(p.osd, true);
    assert.equal(p.gain, 1.5);
    assert.equal(bg.engineInjections().length, 2, 'each press injects; the engine starts only once');
    assert.ok(bg.probes.length >= 2, 'the page is probed first');
    // the on-screen indicator follows the setting
    await bg.dispatch({ type: 'popup:settings', patch: { osd: false } });
    await bg.command('volume-up', t);
    assert.equal(bg.applies(7).at(-1).osd, false);
  });

  test("the indicator gets the popup's language: English until one is picked", async () => {
    const { t, bg } = await opened();
    await bg.command('volume-up', t);
    assert.equal(bg.applies(7).at(-1).lang, 'en', "an unset language is the popup's English default");
    await bg.dispatch({ type: 'popup:settings', patch: { lang: 'pt_BR' } });
    await bg.command('volume-up', t);
    assert.equal(bg.applies(7).at(-1).lang, 'pt_BR');
  });

  test('without a tab argument the active tab is used', async () => {
    const { bg } = await opened();
    await bg.command('volume-up', undefined);
    assert.equal(bg.tabState(7).gain, 1.25);
  });

  test('a shortcut with no tab record (no loader, activeTab) creates the state and injects', async () => {
    const t = tab();
    const bg = loadBackground({ tabs: [t] });
    await bg.command('volume-up', t);
    assert.equal(bg.tabState(7).host, HOST);
    assert.equal(bg.tabState(7).gain, 1.25);
    assert.equal(bg.badges[7], '125');
    assert.equal(bg.engineInjections().length, 1);
    assert.equal(bg.applies(7).at(-1).host, HOST);
  });

  test('a shortcut after a move to another site without hello acts on the new site', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'popup:set', tabId: 7, gain: 3 });
    t.url = 'https://other.example.org/';
    await bg.command('volume-down', t);
    assert.equal(bg.tabState(7).host, 'other.example.org');
    assert.equal(bg.tabState(7).gain, 0.9);
    assert.equal(bg.applies(7).at(-1).host, 'other.example.org');
  });

  test('on a disabled site: OFF flash, nothing injected, the previous badge comes back', async () => {
    const { t, bg } = await opened({ local: { access: { [HOST]: false } } });
    bg.badges[7] = 'X';
    bg.colors[7] = [1, 2, 3, 255];
    await bg.command('volume-up', t);
    assert.equal(bg.badges[7], 'OFF');
    assert.equal(bg.colors[7], '#5f6368');
    assert.equal(bg.probes.length + bg.injected.length, 0, 'nothing is injected on a disabled site');
    assert.equal(bg.tabState(7).gain, 1);
    await bg.advance(900);
    await bg.command('volume-up', t); // a second press restarts the timer and keeps the first snapshot
    await bg.advance(900);
    assert.equal(bg.badges[7], 'OFF');
    await bg.advance(700);
    assert.equal(bg.badges[7], 'X');
    assert.deepEqual(bg.colors[7], [1, 2, 3, 255]);
  });

  test("in 'selected' mode a site without a decision also flashes OFF", async () => {
    const { t, bg } = await opened({ local: { settings: { mode: 'selected' } } });
    await bg.command('volume-up', t);
    assert.equal(bg.badges[7], 'OFF');
    assert.equal(bg.probes.length + bg.injected.length, 0);
    await bg.advance(1500);
    assert.equal(bg.badges[7], '');
  });

  test('a real badge update during the flash wins (site enabled from the popup)', async () => {
    const { t, bg } = await opened({ local: { access: { [HOST]: false }, sites: { [HOST]: 2 } } });
    await bg.command('volume-up', t);
    assert.equal(bg.badges[7], 'OFF');
    await bg.dispatch({ type: 'popup:site', tabId: 7, on: true });
    assert.equal(bg.badges[7], '200');
    await bg.advance(2000);
    assert.equal(bg.badges[7], '200');
  });

  test('on the Web Store after a boosted site: OFF, and the site is not touched', async () => {
    const { t, bg } = await opened({ local: { sites: { [HOST]: 2 } } });
    t.url = 'https://chromewebstore.google.com/detail/x';
    bg.badges[7] = ''; // the browser clears the badge on navigation
    await bg.command('volume-up', t);
    assert.equal(bg.local.data.sites[HOST], 2);
    assert.equal(bg.badges[7], 'OFF');
    assert.equal(bg.probes.length, 0, 'no probe on a store page');
    await bg.advance(1500);
    assert.equal(bg.badges[7], '');
  });

  test('on a browser error page (same host, not scriptable) nothing changes', async () => {
    let broken = false;
    const { t, bg } = await opened({ local: { sites: { [HOST]: 2 } }, scriptable: () => !broken });
    const before = bg.engineInjections().length;
    broken = true;
    bg.badges[7] = '';
    await bg.command('volume-up', t);
    assert.equal(bg.local.data.sites[HOST], 2);
    assert.equal(bg.tabState(7).gain, 2);
    assert.equal(bg.badges[7], 'OFF');
    assert.equal(bg.engineInjections().length, before);
  });

  test('on a browser page (no URL visible) the shortcut flashes OFF', async () => {
    const t = { id: 9, url: undefined };
    const bg = loadBackground({ tabs: [t] });
    await bg.command('volume-reset', t);
    assert.equal(bg.badges[9], 'OFF');
    assert.equal(bg.errors.length, 0);
  });

  test('closing the tab during the flash does not restore a badge', async () => {
    const { t, bg } = await opened({ local: { access: { [HOST]: false } } });
    await bg.command('volume-up', t);
    bg.chrome.tabs.onRemoved.fire(7);
    bg.badges[7] = 'gone';
    await bg.advance(2000);
    assert.equal(bg.badges[7], 'gone');
  });
});

describe('engine reports', () => {
  test('fields are whitelisted and coerced; reports from a previous page are dropped', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'report', hooked: '2', blocked: 1.7, failed: -3, tainted: 1, found: 4, needsGesture: 1, evil: 'x', __proto__: { polluted: 1 } }, bg.page(t, 2));
    let r = await bg.dispatch({ type: 'popup:get', tabId: 7 });
    assert.deepEqual(r.frames, { 2: { hooked: 2, blocked: 1, failed: 0, tainted: 1, found: 4, needsGesture: true } });
    await bg.dispatch({ type: 'report', hooked: 0, found: 0 }, bg.page(t, 0));
    r = await bg.dispatch({ type: 'popup:get', tabId: 7 });
    assert.deepEqual(Object.keys(r.frames).sort(), ['0', '2']);
    assert.deepEqual(r.frames[0], { hooked: 0, blocked: 0, failed: 0, tainted: 0, found: 0, needsGesture: false });
    // a report sent by the previous site of the tab (top host differs)
    await bg.dispatch({ type: 'report', hooked: 9 }, { ...bg.page(t, 0), url: 'https://gone.example/' });
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).frames[0].hooked, 0);
    // a report without a tab
    await bg.dispatch({ type: 'report', hooked: 9 }, { id: EXT_ID, url: 'https://panel.example/', frameId: 0 });
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).frames[0].hooked, 0);
  });

  test('a new document in the top frame clears the frame reports', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'report', hooked: 1, found: 1 }, bg.page(t));
    await bg.dispatch({ type: 'hello' }, bg.page(t));
    assert.deepEqual((await bg.dispatch({ type: 'popup:get', tabId: 7 })).frames, {});
  });
});

describe('prerender and stale tabs', () => {
  test('messages from a prerendered document are ignored until it is shown', async () => {
    const { t, bg } = await opened({ local: { sites: { 'next.example.org': 2 } } });
    const pre = { ...bg.page(t, 4, { documentLifecycle: 'prerender' }), url: 'https://next.example.org/' };
    assert.equal(await bg.dispatch({ type: 'hello' }, pre), null);
    assert.equal(await bg.dispatch({ type: 'init' }, pre), null);
    assert.equal(await bg.dispatch({ type: 'report', hooked: 3 }, pre), null);
    assert.equal(bg.engineInjections().length, 0);
    assert.equal(bg.tabState(7).host, HOST);
    assert.deepEqual(bg.tabState(7).frames, {});
    // after activation the page is the top frame with its own URL; the remembered volume applies
    t.url = 'https://next.example.org/';
    await bg.dispatch({ type: 'hello' }, bg.page(t));
    assert.equal(bg.tabState(7).host, 'next.example.org');
    assert.equal(bg.tabState(7).gain, 2);
    assert.equal(bg.badges[7], '200');
    assert.equal(bg.engineInjections().length, 1);
  });

  test('a preexisting tab is stale only once a player fails, and a reload clears it', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'hello', preexisting: true }, bg.page(t));
    await bg.dispatch({ type: 'hello', preexisting: true }, bg.page(t, 3));
    const stale = async () => (await bg.dispatch({ type: 'popup:get', tabId: 7 })).stale;
    assert.equal(await stale(), false);
    assert.equal(bg.tabState(7).preexisting, true);
    await bg.dispatch({ type: 'report', hooked: 1, failed: 0 }, bg.page(t));
    assert.equal(await stale(), false);
    await bg.dispatch({ type: 'report', hooked: 0, failed: 1 }, bg.page(t, 3));
    assert.equal(await stale(), true);
    await bg.dispatch({ type: 'hello' }, bg.page(t)); // reload: a new document without the flag
    assert.equal(await stale(), false);
    assert.equal(bg.tabState(7).preexisting, undefined);
  });

  test('failed players in a tab opened after the extension started do not mark it stale', async () => {
    const { t, bg } = await opened();
    await bg.dispatch({ type: 'report', hooked: 0, failed: 2 }, bg.page(t));
    assert.equal((await bg.dispatch({ type: 'popup:get', tabId: 7 })).stale, false);
  });
});

describe('lifecycle', () => {
  const loaderInj = (bg) => bg.injected.filter((o) => o.files?.[0] === 'loader.js');
  const flagInj = (bg) => bg.injected.filter((o) => o.func);
  const start = async (fire, extra = {}) => {
    const tabs = [tab(), tab(8, 'https://b.example/'), tab(9, 'chrome://newtab/')];
    const bg = loadBackground({ tabs, session: {}, frames: (id) => (id === 7 ? [0, 5] : [0]), ...extra });
    fire?.(bg);
    await bg.advance(1000);
    return bg;
  };

  test('install attaches loader.js to open http(s) tabs, not marked preexisting', async () => {
    const bg = await start((bg) => bg.chrome.runtime.onInstalled.fire({ reason: 'install' }));
    assert.deepEqual(loaderInj(bg).map((o) => o.target.tabId).sort(), [7, 8]);
    assert.deepEqual(flagInj(bg).map((o) => o.args[0]), [false, false]);
    assert.deepEqual(loaderInj(bg).find((o) => o.target.tabId === 7).target.frameIds, [0, 5]);
    assert.equal(bg.session.data.attached, true);
  });

  test('update and re-enable (no event) mark tabs preexisting; browser startup attaches nothing', async () => {
    let bg = await start((bg) => bg.chrome.runtime.onInstalled.fire({ reason: 'update' }));
    assert.deepEqual(flagInj(bg).map((o) => o.args[0]), [true, true]);
    bg = await start();
    assert.deepEqual(flagInj(bg).map((o) => o.args[0]), [true, true]);
    assert.equal(loaderInj(bg).length, 2);
    bg = await start((bg) => bg.chrome.runtime.onStartup.fire());
    assert.equal(bg.injected.length, 0);
  });

  test('a browser or shared module update is a browser startup: nothing attached, nothing preexisting', async () => {
    // onInstalled can fire before onStartup at such a startup; it must not count as an update of this extension.
    for (const reason of ['chrome_update', 'shared_module_update']) {
      const bg = await start((bg) => {
        bg.chrome.runtime.onInstalled.fire({ reason });
        bg.chrome.runtime.onStartup.fire();
      });
      assert.equal(bg.injected.length, 0, reason);
    }
  });

  test('frames whose loader already runs are skipped; a worker restart does not attach again', async () => {
    const bg = await start(null, { loaderRan: (tabId, f) => tabId === 8 || f === 5 });
    assert.deepEqual(loaderInj(bg).map((o) => [o.target.tabId, o.target.frameIds]), [[7, [0]]]);
    const bg2 = loadBackground({ tabs: [tab()], sessionArea: bg.session });
    await bg2.advance(1500);
    assert.equal(bg2.injected.length, 0);
  });

  test('closing a tab drops its record', async () => {
    const { bg } = await opened();
    assert.ok(bg.tabState(7));
    bg.chrome.tabs.onRemoved.fire(7);
    await bg.advance(0);
    assert.equal(bg.tabState(7), undefined);
  });
});
