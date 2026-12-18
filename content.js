// Volume Plus — audio engine.
//
// Injected by background.js through chrome.scripting, only into frames of tabs
// where processing is enabled and the volume is not 100%.
//
// Audio is boosted right on the page: <video>/<audio> are routed through Web Audio
// (GainNode → limiter → output). The tab is never captured, so fullscreen and
// window switching keep working as usual.
//
// A MediaElementAudioSourceNode cannot be detached from its element. When a site is disabled,
// already connected elements stay on a neutral path: gain 1, limiter bypassed.
//
// Known limitation: players that never insert their element into the page (new Audio())
// and players that use Web Audio directly cannot be reached from here.

(() => {
  'use strict';
  const FLAG = '__volumePlusEngine2';
  if (globalThis[FLAG]) return;
  globalThis[FLAG] = true;

  const isTop = window === window.top;
  const state = { enabled: false, gain: 1, limiter: true, host: null, rev: -1, lang: null };
  const boosting = () => state.enabled && state.gain !== 1;
  const effectiveGain = () => (state.enabled ? state.gain : 1);

  // DynamicsCompressorNode always adds automatic makeup gain (about +1.2 dB with the settings below).
  // This cancels it, so quiet audio plays at the level the badge shows and loud peaks stay below 0 dBFS.
  const LIMITER_MAKEUP_FIX = 0.8715;

  let ctx = null;
  let input = null; // GainNode every element connects to
  let limiter = null; // DynamicsCompressorNode
  let post = null; // GainNode after the limiter (makeup compensation)
  let limiterWired = null;

  const hooked = new WeakSet(); // elements already routed through our graph
  const failed = new WeakSet(); // element already connected to Web Audio by the site
  const blocked = new WeakSet(); // cross-origin source without CORS: connecting would produce silence
  const tainted = new WeakSet(); // hooked, but its current source turned out to be cross-origin: silent
  const sources = new WeakMap(); // element → its MediaElementAudioSourceNode
  let seen = new WeakSet(); // media found in this frame since the last scan
  let hookedCount = 0;
  let blockedCount = 0;
  let failedCount = 0;
  let taintedCount = 0;
  let foundCount = 0;
  let needsGesture = false;

  // ---------- extension messaging ----------

  const alive = () => {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  };

  const send = async (msg) => {
    if (!alive()) return null;
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch {
      return null;
    }
  };

  let reportTimer = 0;
  let lastReport = '';
  const report = () => {
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      const data = {
        hooked: hookedCount,
        blocked: blockedCount,
        failed: failedCount,
        tainted: taintedCount,
        found: foundCount,
        needsGesture: needsGesture && boosting(),
      };
      const key = JSON.stringify(data);
      if (key === lastReport) return;
      lastReport = key;
      send({ type: 'report', ...data });
    }, 150);
  };

  function setNeedsGesture(value) {
    if (needsGesture === value) return;
    needsGesture = value;
    report();
  }

  // ---------- audio graph ----------

  function createGraph() {
    ctx = new AudioContext();
    input = ctx.createGain();
    input.gain.value = effectiveGain();

    // The limiter keeps boosted audio from clipping.
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.15;
    post = ctx.createGain();
    post.gain.value = LIMITER_MAKEUP_FIX;

    // While elements are connected the context must keep running, even on a disabled site,
    // otherwise their audio would go silent.
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'running' || ctx.state === 'closed' || hookedCount === 0) return;
      if (audioAllowed()) ctx.resume().catch(() => {});
      else waitForGesture();
    });
    wire();
  }

  function wire() {
    if (!ctx) return;
    const useLimiter = state.enabled && state.limiter && state.gain > 1;
    if (useLimiter === limiterWired) return;
    input.disconnect();
    limiter.disconnect();
    post.disconnect();
    if (useLimiter) {
      input.connect(limiter);
      limiter.connect(post);
      post.connect(ctx.destination);
    } else {
      input.connect(ctx.destination);
    }
    limiterWired = useLimiter;
  }

  function setParams() {
    if (!ctx) return;
    const now = ctx.currentTime;
    input.gain.cancelScheduledValues(now);
    input.gain.setTargetAtTime(effectiveGain(), now, 0.012);
    wire();
  }

  // Chrome reports every AudioContext created or resumed without permission to play
  // ("The AudioContext was not allowed to start"), and the warning shows up on the extension's
  // Errors page. So start audio only when the browser allows it: the user has interacted with
  // this frame, or a media element here already plays with sound (the same autoplay rule).
  function audioAllowed() {
    const policy = navigator.getAutoplayPolicy?.('audiocontext');
    if (policy) return policy === 'allowed';
    if (navigator.userActivation?.hasBeenActive ?? true) return true;
    return collectMedia().some((el) => !el.paused && !el.muted && el.volume > 0);
  }

  async function ensureRunning() {
    if (ctx?.state === 'running') return true;
    if (!audioAllowed()) return false;
    if (!ctx) createGraph();
    if (ctx.state === 'running') return true;
    try {
      await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
    } catch {
      /* ignore */
    }
    return ctx.state === 'running';
  }

  // Nothing is connected and nothing is boosted: let the audio thread sleep.
  function suspendIfIdle() {
    if (ctx && hookedCount === 0 && ctx.state === 'running') ctx.suspend().catch(() => {});
  }

  // The browser blocks audio until the user interacts with the page. Wait for any click or key.
  // Not every event grants permission (touchstart does not), so keep waiting until one does.
  const gestureEvents = ['pointerdown', 'pointerup', 'keydown', 'touchend'];
  let gestureWaiting = false;
  function onGesture() {
    if (!audioAllowed()) return;
    stopGestureWait();
    if (ctx && ctx.state !== 'running' && hookedCount > 0) ctx.resume().catch(() => {});
    if (boosting()) syncMedia();
  }
  function waitForGesture() {
    if (gestureWaiting) return;
    gestureWaiting = true;
    gestureEvents.forEach((t) => window.addEventListener(t, onGesture, true));
  }
  function stopGestureWait() {
    if (!gestureWaiting) return;
    gestureWaiting = false;
    gestureEvents.forEach((t) => window.removeEventListener(t, onGesture, true));
  }

  // ---------- source checks ----------

  // A canvas stays tainted once a cross-origin frame is drawn on it, so a tainted one is replaced.
  let probe = null;
  function frameTainted(video) {
    try {
      probe ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      probe.drawImage(video, 0, 0, 1, 1);
      probe.getImageData(0, 0, 1, 1);
      return false;
    } catch (e) {
      probe = null;
      return e?.name === 'SecurityError';
    }
  }

  // 'ok': safe to connect; 'cors': cross-origin data without CORS (Web Audio would output silence);
  // 'unknown': no source selected yet, or a source Web Audio cannot take (leave it alone).
  function sourceStatus(el) {
    // A MediaStream (calls) reaches Web Audio as silence through this node: boosting cannot work.
    if (el.srcObject) return el.srcObject instanceof MediaStream ? 'unknown' : 'ok';
    // Only the source the browser actually picked counts; guessing from src or <source> can be wrong.
    const src = el.currentSrc;
    if (!src) return 'unknown';
    let url;
    try {
      url = new URL(src, document.baseURI);
    } catch {
      return 'unknown';
    }
    if (url.protocol === 'blob:' || url.protocol === 'data:' || url.protocol === 'mediastream:') return 'ok';
    if (url.origin !== self.origin && el.crossOrigin === null) return 'cors';
    // Taint follows the final response: a same-origin URL may redirect to another origin.
    // A video frame shows this before connecting (audio-only elements are caught by watchSilence).
    if (el instanceof HTMLVideoElement && el.readyState >= 2 && frameTainted(el)) return 'cors';
    return 'ok';
  }

  function check(el) {
    const status = sourceStatus(el);
    if (status === 'cors' && !blocked.has(el)) {
      blocked.add(el);
      blockedCount++;
      report();
    }
    return status;
  }

  function setTainted(el, value) {
    if (tainted.has(el) === value) return;
    if (value) tainted.add(el);
    else tainted.delete(el);
    taintedCount += value ? 1 : -1;
    report();
  }

  // Cross-origin data reaches Web Audio as exact zeros, and that cannot be undone. A hooked element
  // that keeps playing with sound but only gives zeros is reported, so the popup can explain it.
  // Silence at the start of a track looks the same for a moment, so wait several samples and
  // clear the mark as soon as any sound comes through.
  const verified = new WeakMap(); // element → source already confirmed to carry sound
  const watching = new WeakSet();
  const srcKey = (el) => el.currentSrc || (el.srcObject ? 'object' : '');
  function watchSilence(el) {
    const node = sources.get(el);
    if (!node || !ctx || watching.has(el) || verified.get(el) === srcKey(el)) return;
    watching.add(el);
    const tap = ctx.createAnalyser();
    tap.fftSize = 2048;
    node.connect(tap);
    const buf = new Float32Array(tap.fftSize);
    let silent = 0;
    let last = el.currentTime;
    const stop = () => {
      watching.delete(el);
      try {
        node.disconnect(tap);
      } catch {
        /* ignore */
      }
    };
    const tick = () => {
      // Started again by the next 'playing' or 'volumechange'. A muted element gives zeros anyway.
      if (el.paused || el.muted || el.volume === 0 || ctx.state !== 'running') return stop();
      const moved = el.currentTime !== last;
      last = el.currentTime;
      // A video without an audio track is silent too; Chromium counts decoded audio, so skip those.
      const hasAudio = !('webkitAudioDecodedByteCount' in el) || el.webkitAudioDecodedByteCount > 0;
      if (moved && hasAudio) {
        tap.getFloatTimeDomainData(buf);
        if (buf.some((v) => v !== 0)) {
          verified.set(el, srcKey(el));
          setTainted(el, false);
          return stop();
        }
        if (++silent >= 8) setTainted(el, true);
      }
      setTimeout(tick, silent >= 8 ? 1500 : 400);
    };
    setTimeout(tick, 400);
  }

  // ---------- connecting media elements ----------

  function hook(el) {
    if (!boosting() || !ctx || hooked.has(el) || failed.has(el)) return;
    if (blocked.has(el)) {
      blocked.delete(el);
      blockedCount = Math.max(0, blockedCount - 1);
    }
    try {
      const node = ctx.createMediaElementSource(el);
      node.connect(input);
      sources.set(el, node);
      hooked.add(el);
      hookedCount++;
      // The context may have been put to sleep while nothing was connected.
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      watchSilence(el);
    } catch {
      failed.add(el);
      failedCount++;
    }
    report();
  }

  // Only playing elements are connected. A site that wires its own Web Audio (visualizer,
  // equalizer) does it in its click or play handler, and an element can belong to only one
  // MediaElementAudioSourceNode: connecting later lets the site win instead of breaking its player.
  async function connect(els) {
    const ready = els.filter((el) => !hooked.has(el) && !failed.has(el) && check(el) === 'ok');
    // Nothing that can be boosted: no audio context, no "click the page" hint.
    if (!ready.length) return;
    const running = await ensureRunning();
    if (!boosting()) return; // while waiting, the site was disabled or the volume went back to 100%
    if (!running) {
      setNeedsGesture(true);
      waitForGesture();
      return;
    }
    setNeedsGesture(false);
    setParams();
    for (const el of ready) hook(el);
  }

  // ---------- finding media: document and shadow roots (open and closed) ----------

  // Media events do not cross shadow boundaries, and an observer on document does not see inside
  // shadow roots. So every shadow root gets its own listeners and is observed on its own.
  const roots = new Set();
  const MEDIA = 'video, audio';
  const OBSERVE = { childList: true, subtree: true };
  const mediaEvents = ['playing', 'loadstart', 'volumechange'];

  // Only custom elements and these built-ins can host a shadow root; asking the extension API
  // for every element of a large page would cost far more than this name check.
  const SHADOW_HOSTS = new Set([
    'article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'header', 'main', 'nav', 'p', 'section', 'span',
  ]);
  const shadowOf = (el) => {
    if (el.shadowRoot) return el.shadowRoot;
    if (!(el instanceof HTMLElement) || !(el.localName.includes('-') || SHADOW_HOSTS.has(el.localName))) return null;
    try {
      // Closed roots too: chrome.dom is available to content scripts without a permission.
      return chrome.dom?.openOrClosedShadowRoot?.(el) ?? null;
    } catch {
      return null;
    }
  };

  function addRoot(root) {
    if (roots.has(root)) return false;
    roots.add(root);
    for (const type of mediaEvents) root.addEventListener(type, onMediaEvent, true);
    observer?.observe(root, OBSERVE);
    discover(root);
    return true;
  }

  // Registers every shadow root under node. Returns true if a new one was found.
  function discover(node) {
    let added = false;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let n = node.nodeType === Node.ELEMENT_NODE ? node : walker.nextNode(); n; n = walker.nextNode()) {
      const root = shadowOf(n);
      if (root) added = addRoot(root) || added;
      else if (n.localName.includes('-') && !n.matches(':defined')) watchUpgrade(n);
    }
    return added;
  }

  // A custom element gets its shadow root when its definition loads, which can be long after
  // it was inserted, and no mutation is visible from outside. The page's customElements
  // registry is not reachable from here, so check these elements again with a growing delay.
  const undefinedEls = new Set();
  let upgradeTimer = 0;
  let upgradeDelay = 500;
  function watchUpgrade(el) {
    if (undefinedEls.size >= 500) return;
    undefinedEls.add(el);
    if (upgradeTimer && upgradeDelay <= 1000) return;
    clearTimeout(upgradeTimer);
    upgradeDelay = 500;
    upgradeTimer = setTimeout(checkUpgrades, upgradeDelay);
  }
  function checkUpgrades() {
    upgradeTimer = 0;
    let added = false;
    for (const el of undefinedEls) {
      if (!el.isConnected) undefinedEls.delete(el);
      else if (el.matches(':defined')) {
        undefinedEls.delete(el);
        added = discover(el) || added;
      }
    }
    if (added) scheduleSync();
    if (undefinedEls.size && observer) {
      upgradeDelay = Math.min(upgradeDelay * 2, 30000);
      upgradeTimer = setTimeout(checkUpgrades, upgradeDelay);
    }
  }

  // An element already in the page can get its shadow root later (embed SDKs turn a container into a
  // player this way). That is no DOM mutation, and media events do not leave the root, so while boosting
  // such a root is found from user input inside it (a click on its play button), and an autoplaying
  // player by a few full walks while no player was found at all.
  const inputEvents = ['pointerdown', 'keydown'];
  function onInput(e) {
    let added = false;
    // Seen from outside, the path ends at the host of a closed root, which is enough to reach the root.
    for (const n of e.composedPath()) {
      if (!(n instanceof Element)) continue;
      const root = shadowOf(n);
      if (root) added = addRoot(root) || added;
    }
    if (added) scheduleSync();
  }
  const REWALK_GAPS = [2000, 3000, 10000, 15000]; // walks at about 2, 5, 15 and 30 s
  let rewalkStep = 0;
  let rewalkTimer = 0;
  function scheduleRewalk() {
    clearTimeout(rewalkTimer);
    rewalkTimer = observer && rewalkStep < REWALK_GAPS.length ? setTimeout(rewalk, REWALK_GAPS[rewalkStep]) : 0;
  }
  function rewalk() {
    rewalkTimer = 0;
    if (!observer || foundCount > 0) return;
    // Walking a large page takes time, so not while it is hidden; go on once it is shown again.
    if (document.hidden) {
      document.addEventListener('visibilitychange', scheduleRewalk, { once: true });
      return;
    }
    rewalkStep++;
    if (discover(document)) scheduleSync();
    scheduleRewalk();
  }

  function collectMedia() {
    const list = [...document.querySelectorAll(MEDIA)];
    for (const root of roots) {
      if (!root.host.isConnected) roots.delete(root); // found again if the host comes back
      else list.push(...root.querySelectorAll(MEDIA));
    }
    return list;
  }

  // New elements and shadow hosts are picked up from DOM changes, batched, only while boosting.
  let observer = null;
  let discovered = false;
  let pending = [];
  let mutationTimer = 0;
  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) if (n.nodeType === Node.ELEMENT_NODE) pending.push(n);
      }
      if (pending.length && !mutationTimer) mutationTimer = setTimeout(processMutations, 250);
    });
    observer.observe(document, OBSERVE);
    for (const root of roots) observer.observe(root, OBSERVE);
    inputEvents.forEach((t) => window.addEventListener(t, onInput, true));
    rewalkStep = 0;
    scheduleRewalk();
  }
  function stopObserver() {
    observer?.disconnect();
    observer = null;
    discovered = false; // roots attached meanwhile are found by a full walk next time
    pending = [];
    clearTimeout(mutationTimer);
    mutationTimer = 0;
    clearTimeout(upgradeTimer);
    upgradeTimer = 0;
    undefinedEls.clear();
    inputEvents.forEach((t) => window.removeEventListener(t, onInput, true));
    clearTimeout(rewalkTimer);
    rewalkTimer = 0;
    document.removeEventListener('visibilitychange', scheduleRewalk);
  }
  function processMutations() {
    mutationTimer = 0;
    const nodes = pending;
    pending = [];
    if (!boosting()) return;
    // While a page loads, a parent and its children arrive as separate records. Walk only the
    // topmost added nodes, so the work stays proportional to what was added, not to the page.
    const added = new Set(nodes);
    let changed = false;
    for (const n of added) {
      if (!n.isConnected) continue;
      let p = n.parentNode;
      while (p && !added.has(p)) p = p.parentNode;
      if (p) continue;
      if (n.matches(MEDIA) || n.querySelector(MEDIA)) changed = true;
      changed = discover(n) || changed;
    }
    if (changed) scheduleSync();
  }

  // ---------- scanning ----------

  let syncing = null;
  let syncAgain = false;
  function syncMedia() {
    if (syncing) {
      syncAgain = true;
      return syncing;
    }
    syncing = (async () => {
      try {
        do {
          syncAgain = false;
          if (!boosting()) return;
          startObserver();
          if (!discovered) {
            discover(document);
            discovered = true;
          }
          const list = collectMedia();
          seen = new WeakSet(list);
          foundCount = list.length;
          blockedCount = list.filter((el) => blocked.has(el)).length;
          report();
          await connect(list.filter((el) => !el.paused));
        } while (syncAgain);
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  let syncTimer = 0;
  let firstSyncDone = false;
  function scheduleSync() {
    clearTimeout(syncTimer);
    if (!boosting()) return;
    // The first scan right away, then debounced: gain changes apply at once through setParams,
    // and the page is not scanned on every slider move.
    syncTimer = setTimeout(syncMedia, firstSyncDone ? 250 : 0);
    firstSyncDone = true;
  }

  function onMediaEvent(e) {
    const el = e.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (!alive()) return detach();
    if (hooked.has(el)) {
      // The site may switch a connected element to another source (next track, an ad).
      if (e.type === 'volumechange' && el.paused) return;
      if (e.type !== 'volumechange' && sourceStatus(el) === 'cors') setTainted(el, true);
      else if (!el.paused) watchSilence(el);
      return;
    }
    if (e.type !== 'playing' || !boosting()) return;
    if (!seen.has(el)) {
      seen.add(el);
      foundCount++;
      report();
    }
    connect([el]);
  }
  for (const type of mediaEvents) document.addEventListener(type, onMediaEvent, true);

  // The extension was disabled or updated: restore normal audio and do nothing else.
  function detach() {
    state.enabled = false;
    state.rev = Infinity;
    setParams();
    clearTimeout(syncTimer);
    stopObserver();
    hideOsd();
    if (hookedCount === 0) {
      stopGestureWait();
      suspendIfIdle();
    }
  }
  setInterval(() => {
    if (state.enabled && !alive()) detach();
  }, 5000);

  // ---------- on-screen indicator (visible in fullscreen too) ----------

  let osd = null;
  let osdText = null;
  let osdFill = null;
  let osdTimer = 0;
  let osdFullscreen = null; // fullscreen element when the indicator was last opened

  function buildOsd() {
    osd = document.createElement('volume-plus-osd');
    osd.setAttribute('popover', 'manual');
    osd.setAttribute(
      'style',
      [
        'position:fixed',
        'inset:28px auto auto 50%',
        'transform:translateX(-50%)',
        'margin:0',
        'padding:0',
        'border:0',
        'background:transparent',
        'overflow:visible',
        'pointer-events:none',
        'z-index:2147483647',
        'width:auto',
        'height:auto',
        'color-scheme:dark',
        'opacity:1',
        'visibility:visible',
        'filter:none',
        'clip-path:none',
        'animation:none',
        'transition:none',
      ]
        .map((s) => s + '!important')
        .join(';')
    );
    const root = osd.attachShadow({ mode: 'closed' });
    // all: initial stops the page's inherited text styles (letter-spacing, text-transform…) here.
    root.innerHTML = `
      <style>
        .box {
          all: initial;
          display: flex; align-items: center; gap: 12px;
          padding: 10px 16px; border-radius: 14px;
          background: rgba(18, 18, 22, .82);
          backdrop-filter: blur(10px);
          box-shadow: 0 8px 30px rgba(0,0,0,.35);
          color: #fff; font: 600 15px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
          direction: ltr;
          animation: vp-in .12s ease-out;
        }
        .box.out { opacity: 0; transition: opacity .35s ease; }
        .t { min-width: 48px; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
        .bar { position: relative; width: 160px; height: 6px; border-radius: 3px; background: rgba(255,255,255,.18); }
        .fill { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--c, #4cc38a); }
        .mark { position: absolute; top: -3px; bottom: -3px; left: calc(100% / 6); width: 2px; background: rgba(255,255,255,.55); border-radius: 1px; }
        @keyframes vp-in { from { opacity: 0; transform: translateY(-6px); } }
      </style>
      <div class="box">
        <div class="bar"><div class="fill"></div><div class="mark"></div></div>
        <div class="t"></div>
      </div>`;
    osdText = root.querySelector('.t');
    osdFill = root.querySelector('.fill');
  }

  function hideOsd() {
    clearTimeout(osdTimer);
    if (!osd) return;
    try {
      if (osd.matches(':popover-open')) osd.hidePopover();
    } catch {
      /* ignore */
    }
    osd.remove();
    osdFullscreen = null;
  }

  // Same format as the popup (Intl percent), in the popup's language, which the background sends.
  // The browser's language is only a fallback for a message without one; an unknown tag gets the plain form.
  const percentFormats = new Map();
  function fmtPercent(g) {
    let tag = state.lang;
    if (!tag) {
      try {
        tag = chrome.i18n.getUILanguage();
      } catch {
        tag = navigator.language;
      }
    }
    tag = String(tag || 'en').replace('_', '-');
    if (tag === 'sr') tag = 'sr-Latn'; // the extension's Serbian is written in Latin script
    try {
      if (!percentFormats.has(tag)) {
        percentFormats.set(tag, new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 0 }));
      }
      return percentFormats.get(tag).format(g);
    } catch {
      return Math.round(g * 100) + '%';
    }
  }

  function showOsd() {
    if (!osd) buildOsd();
    osdText.textContent = fmtPercent(state.gain);
    osdFill.style.width = Math.min(100, (state.gain / 6) * 100) + '%';
    osdFill.style.setProperty('--c', state.gain > 3 ? '#e5484d' : state.gain > 1 ? '#f76b15' : '#4cc38a');
    const box = osdText.parentElement;
    box.classList.remove('out');

    const canPopover = typeof osd.showPopover === 'function';
    // Without the popover API, put the indicator inside the fullscreen element so it stays visible.
    const fs = document.fullscreenElement;
    const parent = !canPopover && fs && !(fs instanceof HTMLMediaElement) ? fs : document.documentElement;
    if (osd.parentNode !== parent) parent.appendChild(osd);
    if (canPopover) {
      try {
        // Reopening lifts the indicator above a new fullscreen element in the top layer. Only then:
        // every reopen restarts the fade-in, which would blink on each key repeat.
        const open = osd.matches(':popover-open');
        if (!open || fs !== osdFullscreen) {
          if (open) osd.hidePopover();
          osd.showPopover();
        }
        osdFullscreen = fs;
      } catch {
        /* ignore */
      }
    }

    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => {
      box.classList.add('out');
      osdTimer = setTimeout(hideOsd, 380);
    }, 1100);
  }

  // ---------- state from the background ----------

  function applyState(p) {
    if (!p || p.type !== 'apply' || typeof p.gain !== 'number') return;
    if (p.rev < state.rev) return; // outdated message
    if (state.host !== null && p.host !== state.host) return; // belongs to another site
    state.rev = p.rev;
    state.host = p.host;
    state.enabled = Boolean(p.enabled);
    state.gain = p.gain;
    state.limiter = Boolean(p.limiter);
    if (typeof p.lang === 'string' || p.lang === null) state.lang = p.lang;

    setParams();
    if (boosting()) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scheduleSync, { once: true });
      }
      scheduleSync();
    } else {
      clearTimeout(syncTimer);
      stopObserver();
      hideOsd();
      if (hookedCount === 0) stopGestureWait();
      suspendIfIdle();
      needsGesture = false;
      report();
    }
    if (isTop && p.osd && state.enabled) showOsd();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'apply') applyState(msg);
  });

  const init = async () => applyState(await send({ type: 'init' }));
  init();
  addEventListener('pageshow', (e) => {
    // Restored from the back/forward cache: the background forgot this frame, so report again.
    if (e.persisted) {
      init().then(() => {
        lastReport = '';
        report();
      });
    }
  });
})();
