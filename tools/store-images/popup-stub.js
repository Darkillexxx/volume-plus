// Fake chrome.* API for rendering the real popup.html in an ordinary page (store images only).
// It answers the popup's messages the way background.js does, from a state set in the address:
//   popup.html?host=radio.example.org&gain=2.5&lang=de&remembered=1
// Only what popup.js uses is here. When popup.js starts using another API or message,
// add it here too, or the store images show the "Couldn't connect to the page" fallback.
(() => {
  const q = new URLSearchParams(location.search);
  const host = q.get('host') || 'radio.example.org';
  const settings = {
    limiter: q.get('limiter') !== '0',
    osd: q.get('osd') !== '0',
    mode: q.get('mode') === 'selected' ? 'selected' : 'all',
    lang: q.get('lang') || null,
  };
  // popup:get for a page the extension runs on. One player that is boosted, so no warning or
  // "no player found" note appears: the images show the normal case.
  const state = {
    page: 'ok',
    host,
    enabled: q.get('enabled') !== '0',
    gain: Number(q.get('gain') || 1),
    remembered: q.get('remembered') === '1',
    frames: { 0: { hooked: 1, blocked: 0, failed: 0, tainted: 0, found: 1, needsGesture: false } },
    stale: false,
    settings,
  };
  const copy = (o) => JSON.parse(JSON.stringify(o));

  window.chrome = {
    runtime: {
      // popup.js fetches _locales/<code>/messages.json through this; the server serves the project root.
      getURL: (p) => '/' + p,
      sendMessage: async (msg) => {
        switch (msg?.type) {
          case 'popup:get':
            return copy({ ...state, settings });
          case 'popup:set':
            state.gain = Math.min(6, Math.max(0, Number(msg.gain) || 0));
            return { gain: state.gain };
          case 'popup:site':
            state.enabled = Boolean(msg.on);
            return copy({ ...state, settings });
          case 'popup:remember':
            state.remembered = Boolean(msg.on);
            return null;
          case 'popup:settings':
            Object.assign(settings, msg.patch);
            return copy(settings);
          default:
            return null;
        }
      },
    },
    tabs: {
      query: async () => [{ id: 1, url: `https://${host}/` }],
      reload: async () => {},
      create: async () => {},
    },
    // The default shortcuts from manifest.json, as Chrome reports them.
    commands: {
      getAll: async () => [
        { name: 'volume-up', shortcut: 'Alt+Up' },
        { name: 'volume-down', shortcut: 'Alt+Down' },
        { name: 'volume-reset', shortcut: 'Alt+0' },
      ],
    },
    storage: {
      local: { get: async () => ({ settings: copy(settings) }) },
      session: { onChanged: { addListener: () => {} } },
    },
    permissions: { request: async () => false },
  };
  window.close = () => {};
})();
