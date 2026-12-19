# Changelog

All notable changes to Volume Plus. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions are the `version` in `manifest.json`. Which version is live in the Chrome Web Store, and
which were never uploaded, is tracked in [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md#version-history).

## [1.2.1] - 2026-12-19

### Changed

- The extension is listed as **Volume Plus - Volume Booster**, so people searching the store for a
  volume booster can find it. The short name stays "Volume Plus" where space is tight. No code changes.

## [1.2.0] - 2026-12-18

### Added

- **Allow on this site** button in the popup when the browser's site access for the extension is
  limited ("On click" or specific sites). It opens the browser's own prompt for the current site;
  no new permission is requested.
- With site access set to "On click", the popup and the keyboard shortcuts now work on the current
  tab (through `activeTab`) instead of always reporting "No access".
- A note in the popup when the volume is changed but the page has no audio or video player yet, and
  a stronger warning when none of the page's audio can be boosted.
- A shortcut pressed where it cannot act (site switched off, browser or store page, no access)
  shows "OFF" on the toolbar badge for 1.5 seconds.
- A **Reload page** button when the popup cannot reach the page. If the page does not answer within
  1.5 seconds, the popup shows that state instead of staying blank.
- Descriptions for translators in `_locales/en/messages.json`.
- Automated tests and checks: `npm run check` (syntax, locales, tests), `npm test`, and
  `npm run package`, which runs the checks before it builds the zip and warns when runtime files have
  uncommitted changes. No npm dependencies; Node.js 22.2 or newer.
- `tools/store-images/`: renders the store screenshots and promo tiles from the real popup.
- This changelog and [CONTRIBUTING.md](CONTRIBUTING.md).

### Changed

- **Remember volume** moved out of the settings: it is now the **Remember for this site** switch under
  the preset buttons, and it is disabled while the site is switched off.
- The settings panel is called **Settings and shortcuts**. **Volume indicator** is now
  **On-screen level for shortcuts**, and **Limiter** is **Limiter (no distortion)**, saying what each does.
- The limiter no longer adds about 1.2 dB of automatic make-up gain, so loud audio stays below full
  scale (measured peak 0.90 at 600%).
- Only players that are actually playing are connected, so a site that builds its own Web Audio graph
  when playback starts keeps working. No audio processing is started on pages without a player that
  can be boosted, and it is suspended when nothing is boosted.
- The engine watches the page for new players only while it boosts, and its page scans are debounced.
- The on-screen level no longer flickers while a shortcut key is held, the page's styles can no longer
  change it, and it formats the percentage for the popup's language.
- The "reload this tab" hint after an update appears only in tabs where the previous version still
  holds a player, not in every tab that was open. It now also says "or restarted", because it shows
  after a reload or a switch off and on of the extension as well.
- Shortcuts act on the site that is open in the tab now, not on the site stored for the tab earlier.
- `minimum_chrome_version` is 123: the popup's colors and light/dark theme use CSS `light-dark()`,
  which older versions ignore (the switches lost their track there).
- Popup accessibility: the arrow keys move the slider off 100%; switches keep their position while the
  popup re-renders; a failed change is undone instead of showing a false state; warnings and the value
  are no longer announced twice; better contrast for switches and small text; Windows contrast themes
  keep switch states and focus rings; preset buttons are announced as percentages; the mouse wheel
  ignores horizontal scrolling and trackpads no longer overshoot.
- Translations: "site" instead of "page" in Hungarian and Polish, clearer wording in German, Polish,
  Czech, Dutch, Swedish, Russian, Ukrainian, Serbian, Arabic and Hebrew, French typography, and
  no-break spaces before "%". The language list says **Português (Brasil)** and **中文 (简体)**, and
  the Serbian (Latin script) interface is tagged as such.
- Store listing: permission justifications match what the code does, the privacy policy lists every
  stored item, and the store images were re-rendered with the current popup. The first screenshot no
  longer says "any" video, since some players cannot be boosted.

### Fixed

- Players inside shadow roots, including closed ones, are boosted, not only those found by the first
  page scan.
- Audio that redirects to another server, or switches to one, without permission for processing is
  no longer counted as boosted. Videos are checked before they are connected; an `<audio>` that goes
  silent is reported in the popup (see the limitations in the README).
- Calls and other live streams (`MediaStream`) are left alone instead of being counted as boosted.
- After the back/forward cache restores a page, its popup warnings come back.
- Prerendered pages are set up for their own site once they are shown, not for the previous page.
- After the extension is disabled and enabled again, it attaches to the tabs that are already open,
  as it already did after an install or update.
- Setting the system clock back no longer makes running pages ignore volume changes.
- Popup commands are accepted only from the extension's own pages.
- The package build checks that the engine (`content.js`) and every locale are in the zip.

## [1.1.3] - 2026-12-06

The version submitted to the Chrome Web Store (built from commit 4c875fc; later commits changed only
the store images and docs).

### Changed

- New icon: five rising volume bars, green to red, on a dark navy rounded square, with a
  pixel-aligned four-bar version at 16 px and the store's 16 px padding at 128 px.
- Store screenshots and promo tiles re-rendered with the new icon: one English set, with the popup
  in English and German side by side in the third screenshot.

## [1.1.2] - 2026-12-06

Not uploaded to the store.

### Changed

- New icon: a white speaker with an orange "+" on indigo.

## [1.1.1] - 2026-12-06

Not uploaded to the store.

### Fixed

- Audio processing starts only once the browser allows it, so Chrome no longer logs "The AudioContext
  was not allowed to start" on the extension's Errors page.
- Frames without media no longer ask the user to click the page.

## [1.1.0] - 2026-12-06

The first version, prepared for the store but not uploaded.

### Added

- Boosts page audio up to 600% inside the page's own players, so fullscreen and
  Alt+Tab keep working.
- Per-site switch with "On all sites" and "Only on selected sites" modes, remembered volume per site,
  limiter, on-screen volume indicator, keyboard shortcuts (`Alt+↑`, `Alt+↓`, `Alt+0`).
- Popup in 20 languages, English by default, with right-to-left Arabic and Hebrew.
- Store listing, privacy policy, store images and `tools/package.mjs` to build the upload zip.

[1.2.1]: https://github.com/Darkillexxx/volume-plus/compare/v1.2.0...main
[1.2.0]: https://github.com/Darkillexxx/volume-plus/compare/v1.1.3...v1.2.0
[1.1.3]: https://github.com/Darkillexxx/volume-plus/commits/4c875fc
[1.1.2]: https://github.com/Darkillexxx/volume-plus/commits/4b48c59
[1.1.1]: https://github.com/Darkillexxx/volume-plus/commits/908ffee
[1.1.0]: https://github.com/Darkillexxx/volume-plus/commits/62e2591
