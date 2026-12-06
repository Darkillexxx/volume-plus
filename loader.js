// Volume Plus — lightweight loader (every frame).
// Never touches audio: it only tells the background that the frame has loaded.
// The content.js engine is injected separately and only where processing is enabled.
(() => {
  if (globalThis.__volumePlusLoader) return;
  globalThis.__volumePlusLoader = true;

  // Set by the background when it attaches loader.js to a tab that was open before an extension update.
  const preexisting = globalThis.__volumePlusPreexisting === true;

  const hello = () => {
    try {
      chrome.runtime.sendMessage({ type: 'hello', preexisting }).catch(() => {});
    } catch {
      // the extension was updated or disabled
    }
  };

  hello();
  // Restored from the back/forward cache: the state may have changed.
  addEventListener('pageshow', (e) => {
    if (e.persisted) hello();
  });
})();
