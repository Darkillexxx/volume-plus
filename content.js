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

(() => {
  'use strict';
  const FLAG = '__volumePlusEngine2';
  if (globalThis[FLAG]) return;
  globalThis[FLAG] = true;

  const isTop = window === window.top;
  const state = { enabled: false, gain: 1, limiter: true, host: null, rev: -1 };
  const boosting = () => state.enabled && state.gain !== 1;
  const effectiveGain = () => (state.enabled ? state.gain : 1);

  let ctx = null;
  let input = null; // GainNode every element connects to
  let limiter = null; // DynamicsCompressorNode
  let limiterWired = null;

  const hooked = new WeakSet(); // elements already routed through our graph
  const failed = new WeakSet(); // element already connected to Web Audio by the site
  const blocked = new WeakSet(); // cross-origin source without CORS: connecting would produce silence
  let hookedCount = 0;
  let blockedCount = 0;
  let failedCount = 0;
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
        needsGesture: needsGesture && boosting(),
      };
      const key = JSON.stringify(data);
      if (key === lastReport) return;
      lastReport = key;
      send({ type: 'report', ...data });
    }, 150);
  };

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
    if (useLimiter) {
      input.connect(limiter);
      limiter.connect(ctx.destination);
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
    for (const el of allMedia(document)) {
      if (!el.paused && !el.muted && el.volume > 0) return true;
    }
    return false;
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

  // The browser blocks audio until the user interacts with the page. Wait for any click or key.
  // Not every event grants permission (touchstart does not), so keep waiting until one does.
  const gestureEvents = ['pointerdown', 'pointerup', 'keydown', 'touchend'];
  let gestureWaiting = false;
  function onGesture() {
    if (!audioAllowed()) return;
    stopGestureWait();
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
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

  // ---------- connecting media elements ----------

  // 'ok': safe to connect; 'cors': cross-origin source without CORS (Web Audio would output silence);
  // 'unknown': no source selected yet.
  function sourceStatus(el) {
    if (el.srcObject) return 'ok';
    const src = el.currentSrc || el.src || el.querySelector?.('source[src]')?.src;
    if (!src) return 'unknown';
    let url;
    try {
      url = new URL(src, document.baseURI);
    } catch {
      return 'unknown';
    }
    if (url.protocol === 'blob:' || url.protocol === 'data:' || url.protocol === 'mediastream:') return 'ok';
    if (url.origin === self.origin) return 'ok';
    if (el.crossOrigin !== null) return 'ok'; // CORS request: data is readable
    return 'cors';
  }

  function hook(el) {
    if (!boosting() || hooked.has(el) || failed.has(el)) return;
    const status = sourceStatus(el);
    if (status === 'unknown') return;
    if (status === 'cors') {
      if (!blocked.has(el)) {
        blocked.add(el);
        blockedCount++;
        report();
      }
      return;
    }
    if (blocked.has(el)) {
      blocked.delete(el);
      blockedCount--;
    }
    try {
      ctx.createMediaElementSource(el).connect(input);
      hooked.add(el);
      hookedCount++;
    } catch {
      failed.add(el);
      failedCount++;
    }
    report();
  }

  function* allMedia(root) {
    yield* root.querySelectorAll('video, audio');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.shadowRoot) yield* allMedia(n.shadowRoot);
    }
  }

  let syncing = null;
  function syncMedia() {
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        if (!boosting()) return;
        // A frame without media has nothing to boost: no audio context, no "click the page" hint.
        // Media events bring us back here once an element appears.
        if (!ctx && allMedia(document).next().done) return;
        const running = await ensureRunning();
        if (!boosting()) return; // while waiting, the site was disabled or the volume went back to 100%
        if (!running) {
          if (!needsGesture) {
            needsGesture = true;
            report();
          }
          waitForGesture();
          return;
        }
        if (needsGesture) {
          needsGesture = false;
          report();
        }
        setParams();
        for (const el of allMedia(document)) hook(el);
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  let syncTimer = 0;
  function scheduleSync() {
    clearTimeout(syncTimer);
    if (!boosting()) return;
    // First time immediately, then debounced so the DOM is not scanned on every slider move.
    syncTimer = setTimeout(syncMedia, ctx ? 250 : 0);
  }

  const onMediaEvent = (e) => {
    if (!boosting()) return;
    if (!alive()) return detach();
    const el = e.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (ctx?.state === 'running') hook(el);
    else scheduleSync();
  };
  for (const type of ['loadstart', 'loadedmetadata', 'play', 'playing']) {
    document.addEventListener(type, onMediaEvent, true);
  }

  // The extension was disabled or updated: restore normal audio and do nothing else.
  function detach() {
    state.enabled = false;
    state.rev = Infinity;
    setParams();
    clearTimeout(syncTimer);
    hideOsd();
    if (hookedCount === 0) stopGestureWait();
  }
  setInterval(() => {
    if (state.enabled && !alive()) detach();
  }, 5000);

  // ---------- on-screen indicator (visible in fullscreen too) ----------

  let osd = null;
  let osdText = null;
  let osdFill = null;
  let osdTimer = 0;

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
      ]
        .map((s) => s + '!important')
        .join(';')
    );
    const root = osd.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .box {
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
        .t { min-width: 48px; text-align: right; font-variant-numeric: tabular-nums; }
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
  }

  function showOsd() {
    if (!osd) buildOsd();
    osdText.textContent = Math.round(state.gain * 100) + '%';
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
        // Reopening lifts the indicator above the fullscreen element in the top layer.
        if (osd.matches(':popover-open')) osd.hidePopover();
        osd.showPopover();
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

    setParams();
    if (boosting()) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scheduleSync, { once: true });
      }
      scheduleSync();
    } else {
      clearTimeout(syncTimer);
      hideOsd();
      if (hookedCount === 0) stopGestureWait();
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
    if (e.persisted) init();
  });
})();
