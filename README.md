# Volume Plus

A browser extension for Chrome, Edge, Yandex Browser, Opera and Brave that boosts page audio up to 600%.

The tab is never captured the way screen sharing does it: audio is amplified right inside the page's player.
Fullscreen, Alt+Tab and the browser's own indicators behave exactly as they do without the extension.

## Install

1. Open `chrome://extensions` (`edge://extensions` in Edge).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `volume-plus` folder.
4. Pin the extension icon to the toolbar.

After an update, tabs that were already open keep running the previous engine, and the new version
cannot control it. In those tabs the popup shows a hint and a **Reload page** button. Once the tab
reloads, everything works normally.

## Per-site control

The top of the popup shows the current site and the **Enabled on this site** switch.

The settings offer two modes:

- **On all sites.** The extension works everywhere. The switch turns it off for the current site.
- **Only on selected sites.** The extension is off by default and works only where you turn the switch on.

To turn audio processing off everywhere, pick the second mode and leave every site switched off.
The popup and settings stay available.

The decision for a site is stored by hostname (`www.youtube.com`) and is kept when the mode changes.
Sites without a decision follow the mode. The rule always comes from the tab's site, including
third-party players embedded in iframes.

When a site is switched off, audio in all of its tabs immediately returns to 100%, the limiter is
bypassed, the indicator and the badge disappear, and keyboard shortcuts do nothing on that site.
The tab volume and **Remember volume** are kept for the next time the site is switched on.

The switch only controls audio processing. It does not change the browser's own site access setting
(**Site access** in the extension details). If that access is blocked, the popup says so.

## Controls

- Slider from 0 to 600%, preset levels and a **Reset** button.
- The mouse wheel changes the volume only over the volume block.
- Keyboard shortcuts: `Alt+↑` volume up, `Alt+↓` volume down, `Alt+0` reset. The settings list the
  current shortcut for each action. **Change shortcuts** opens `chrome://extensions/shortcuts`,
  where shortcuts can also be made global.
- **Remember volume** restores the site's volume automatically next time.
- **Limiter** prevents distortion at high volume.
- **Volume indicator** shows the level over the page when shortcuts are used, including in fullscreen.

## Language

The popup is available in 20 languages: English, العربية, Čeština, Deutsch, Español, Français, עברית,
Magyar, Italiano, 한국어, Nederlands, Polski, Português, Română, Русский, Srpski, Svenska, Türkçe,
Українська, 中文.

English is the default. Pick another language in the settings; the choice is saved. Language names
in the list align to the interface side: left, or right for Arabic and Hebrew. The extension name,
description and shortcut labels shown by the browser itself follow the browser language.

## Limitations

- It does not run on browser system pages, extension stores or local files.
- Audio loaded from another server without CORS permission cannot be processed by the browser.
  The extension leaves such audio untouched (it would otherwise go silent) and says so in the popup.
- Audio that the site already routes through its own Web Audio graph cannot be changed.
- The browser allows audio processing only after the user interacts with the page. If the popup asks
  you to click the page, one click is enough.

## How it works

- `loader.js` runs in every page and frame but only reports that the frame has loaded. It never touches audio.
- `background.js` decides whether processing is enabled for the tab's site and injects the `content.js`
  engine with `chrome.scripting` only where the site is enabled and the volume is not 100%.
- Dynamic content script registration is not used: it matches each frame's own URL and cannot apply
  the tab's site rule to a third-party player inside an iframe.
- A media element connected to Web Audio cannot be disconnected, so when a site is switched off it
  stays on a neutral path with gain 1. Playback is never interrupted.

## Locale check

```
node tools/check-locales.mjs
```

The script verifies that every locale has the same keys and valid substitutions, that every string
used by `manifest.json` and the popup exists, and that the name and description fit the Chrome Web
Store limits.

## Chrome Web Store

```
node tools/package.mjs
```

builds `dist/volume-plus-<version>.zip` for upload. The listing text, permission justifications,
privacy answers and publishing steps are in [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md); screenshots and
promo tiles are in `store/en` (English) and `store/de` (German). Privacy policy: [PRIVACY.md](PRIVACY.md).
