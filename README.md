# Volume Plus

A browser extension for Chrome, Edge, Yandex Browser, Opera and Brave that boosts page audio up to 600%.

The tab is never captured the way screen sharing does it: audio is amplified right inside the page's player.
Fullscreen, Alt+Tab and the browser's own indicators behave exactly as they do without the extension.

## Install

### From the Chrome Web Store

Store page: https://chromewebstore.google.com/detail/gelehmjlkhjpfmmnnkahliiiaacaldoc

If that page does not show the extension, it is not public yet; use the [manual install](#manual-install)
for now. A store install updates itself; a manual one does not.

- **Chrome:** click **Add to Chrome**.
- **Edge:** the store shows a banner about extensions from other stores. Click **Allow extensions from
  other stores** (also a switch on `edge://extensions`), then **Add to Chrome**.
- **Opera:** first install Opera's own **Install Chrome Extensions** add-on from addons.opera.com, then
  open the store page again and click **Add to Opera**.
- **Brave** and **Yandex Browser:** install directly from the store page.

Then pin the extension icon to the toolbar. Volume Plus needs Chrome 123 or newer, or a browser
based on it.

### Manual install

Browsers do not install a zip file directly; it has to be unpacked first.

1. Get `volume-plus-<version>.zip`: build it with `npm run package` (see [CONTRIBUTING.md](CONTRIBUTING.md)),
   or download it from a GitHub release if one is attached there.
2. Unpack it into a folder you will keep: the browser loads the extension from that folder every time.
3. Open the browser's extensions page: `chrome://extensions`, `edge://extensions`, `opera://extensions`,
   `brave://extensions` or `browser://extensions` (Yandex Browser).
4. Turn on **Developer mode**, click **Load unpacked** and select the folder.

A manual install never updates itself. To update it, replace the folder's contents with the new version
and click the reload button on the extension's card. Its settings are separate from a store install's.

To work on the code, load the repository folder itself the same way; see [CONTRIBUTING.md](CONTRIBUTING.md).

### After an update

Tabs that were already open keep running the previous engine until they reload, and the new version
cannot control the players it holds. Where that happens, the popup shows a hint and a **Reload page**
button. Once the tab reloads, everything works normally.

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
bypassed, the on-screen level and the badge disappear, and keyboard shortcuts do nothing on that site
(the toolbar badge briefly shows **OFF**). The tab volume and **Remember for this site** are kept for
the next time the site is switched on.

### Browser site access

The switch only controls audio processing. It does not change the browser's own site access setting
(**Site access** in the extension details).

- **On all sites** (the default): everything above applies.
- **On click** or **On specific sites:** on other sites, opening the popup or pressing one of the
  shortcuts lets the extension work on the current tab. This temporary access covers the site open in
  the tab, so players embedded from other sites may stay at 100%. After the page reloads, open the
  popup or press a shortcut again to bring the boost back.
- If the popup says it has no access to the site, its **Allow on this site** button opens the browser's
  prompt to give the extension access to that site.

## Controls

- Slider from 0 to 600%, preset levels and a **Reset** button. The arrow keys move the slider in 5% steps.
- **Remember for this site**, under the presets: switch it on and the site gets its volume back next
  time. It is off by default and is stored per hostname.
- The mouse wheel changes the volume only over the volume block.
- **Settings and shortcuts** (at the bottom of the popup):
  - **Limiter (no distortion)** keeps loud audio from clipping at high volume.
  - **On-screen level for shortcuts** shows the level over the page when you change the volume with a
    keyboard shortcut, including in fullscreen. Changes made in the popup do not show it.
  - Keyboard shortcuts: `Alt+↑` volume up, `Alt+↓` volume down, `Alt+0` reset. The settings list the
    current shortcut for each action. **Change shortcuts** opens the browser's shortcuts page
    (`chrome://extensions/shortcuts`), where shortcuts can also be made global.
    Microsoft Edge does not give `Alt+↓` to extensions, so there volume down starts without a shortcut
    ("Not assigned" in the settings): choose one for it at `edge://extensions/shortcuts`.

The popup also explains when the boost cannot work: no audio or video player on the page yet, audio
the browser does not allow to process, audio the site already processes itself, or a page that has to
be clicked first.

## Language

The popup is available in 20 languages: English, العربية, Čeština, Deutsch, Español, Français, עברית,
Magyar, Italiano, 한국어, Nederlands, Polski, Português (Brasil), Română, Русский, Srpski, Svenska,
Türkçe, Українська, 中文 (简体).

English is the default. Pick another language in the settings; the choice is saved. Language names
in the list align to the interface side: left, or right for Arabic and Hebrew. Serbian is written in
Latin script, in the ekavian standard. The extension name, description and shortcut labels shown by
the browser itself follow the browser language.

## Limitations

- It does not run on browser system pages, extension stores or local files.
- Audio loaded from another server without permission for processing (CORS) cannot be processed by
  the browser. The extension leaves such audio untouched (it would otherwise go silent) and says so in
  the popup.
- An `<audio>` player whose address is on the same site but redirects to another server without that
  permission goes silent once it is boosted, and only a reload brings its sound back. The popup warns
  about it; reload the page and switch the site off.
- Audio that the site already routes through its own Web Audio graph cannot be changed.
- Players that never add their audio element to the page (for example `new Audio()` in Howler's html5
  mode), players that use Web Audio directly, and calls (WebRTC streams) cannot be boosted.
- The browser allows audio processing only after the user interacts with the page. If the popup asks
  you to click the page, one click is enough.

## How it works

- `loader.js` runs in every page and frame but only reports that the frame has loaded. It never touches
  audio. A prerendered page reports only once it is shown.
- `background.js` decides whether processing is enabled for the tab's site and injects the `content.js`
  engine with `chrome.scripting` only where the site is enabled and the volume is not 100%. It also runs
  a no-op check in the current tab when the popup opens, and on enabled sites when a shortcut is pressed,
  to find out whether the page can be reached. After an install, update or re-enable it attaches
  `loader.js` to the tabs that are already open.
- Dynamic content script registration is not used: it matches each frame's own URL and cannot apply
  the tab's site rule to a third-party player inside an iframe.
- The engine connects only players that are playing, and it creates no audio processing on pages
  without one.
- A media element connected to Web Audio cannot be disconnected, so when a site is switched off it
  stays on a neutral path with gain 1. Playback is never interrupted.

## Development

Node.js 22.2 or newer; there is nothing to `npm install`.

```
npm run check     # syntax of every file, locale check, tests
npm test          # tests only
npm run package   # checks, then dist/volume-plus-<version>.zip for the store
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers the development loop, adding a language, the store images
and the release steps.

## Documents

- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [PRIVACY.md](PRIVACY.md): the privacy policy.
- [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md): the store listing text, permission justifications, privacy
  answers and publishing steps. Screenshots and promo tiles are in `store/`.
