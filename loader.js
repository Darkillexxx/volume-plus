// Volume Plus — lightweight loader (every frame).
// Never touches audio: it only tells the background that the frame has loaded.
// The content.js engine is injected separately and only where processing is enabled.
(() => {
  if (globalThis.__volumePlusLoader) return;
  globalThis.__volumePlusLoader = true;

  // Set by the background when it attaches loader.js to a tab that was open before the extension
  // was updated, reloaded or re-enabled: the previous engine may still own the page's players.
  const preexisting = globalThis.__volumePlusPreexisting === true;

  const hello = () => {
    try {
      chrome.runtime.sendMessage({ type: 'hello', preexisting }).catch(() => {});
    } catch {
      // the extension was updated or disabled
    }
  };

  // A prerendered page (speculation rules, the address bar's page preloading) is not shown yet,
  // and while it is hidden the browser still reports the previous page as the tab's address.
  // Saying hello only once it is shown makes the background configure it for its own site.
  // This holds for every frame of the prerendered page: they all report document.prerendering.
  if (document.prerendering) document.addEventListener('prerenderingchange', hello, { once: true });
  else hello();
  // Restored from the back/forward cache: the state may have changed.
  addEventListener('pageshow', (e) => {
    if (e.persisted) hello();
  });
})();
