# Contributing to Volume Plus

Thanks for helping. This page covers the development loop, the checks, translations, the store images
and releases. What the extension does for users is in [README.md](README.md).

## Ground rules

These keep the extension easy to review and safe to install:

- **No new permissions** or host permissions. The extension has `storage`, `scripting`, `activeTab` and
  `<all_urls>`; a change that needs more is a different design.
- **No network requests, no analytics, no remote code.** Everything the extension runs is in the package.
- **The popup stays 300 px wide** and compact. Check long translations (German, Hungarian) beside the
  switches.
- **All 20 languages stay complete.** A new or changed string is not done until every locale has it.
- **Store claims stay true.** If a change affects what the listing, the privacy policy or the store
  images say, update them in the same change ([CHROMEWEBSTORE.md](CHROMEWEBSTORE.md), [PRIVACY.md](PRIVACY.md),
  `store/`).
- Code style: 2-space indent, single quotes, semicolons, and English comments that explain *why*.

## Setup

- Node.js 22.2 or newer. There are no npm dependencies, so there is nothing to `npm install`.
- Chrome or Edge (any Chromium browser from version 123) to run the extension, and Edge or Chrome
  for the store images.
- Windows only for redrawing the icons.

## Development loop

1. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click
   **Load unpacked** and select the repository folder.
2. After editing:
   - `popup.html`, `popup.css`, `popup.js` or the popup strings: close and reopen the popup.
   - `background.js`, `content.js`, `loader.js`, `manifest.json` or the strings the browser shows
     (name, description, shortcut names): click the reload button on the extension's card.
3. Reload the test tabs too. A tab that was open before the extension reloaded keeps the previous
   engine for the players it already holds; the popup then shows a hint and **Reload page**.

Where to look when something goes wrong:

- the service worker: **Inspect views: service worker** on the extension's card;
- the popup: right-click inside it and choose **Inspect**;
- the engine: the page's own DevTools console (content scripts run in an isolated world; pick the
  extension in the console's JavaScript context selector);
- errors the extension logged: **Errors** on the extension's card.

To test limited site access, open the extension's **Details**, set **Site access** to **On click**,
and check that the popup and the shortcuts still work on the current tab.

## Checks

```
npm run check     # 1. every file parses the way it is loaded  2. locale check  3. tests
npm test          # tests only (node --test)
```

Without npm: `node tests/check.mjs` and `node --test`.

- `tests/background.test.mjs` runs the unchanged `background.js` against a mocked `chrome` API
  (`tests/chrome-mock.mjs`) with a fake clock. When the popup protocol, the frame report or the
  storage layout changes, update the tests with it.
- `tests/package.test.mjs` builds the zip and checks that it holds exactly the runtime files.
- `tools/check-locales.mjs` checks that every locale has the same keys, no empty strings, matching
  placeholders and store-sized name and description, that every key the manifest and the popup use
  exists, and that the `_locales` folders match the language list in `popup.js`.

The checks cannot tell whether the extension sounds right. Before a release, try a few real pages:
a video site, a music player, a page with an embedded player, and a page with no media.

## Strings and languages

All strings live in `_locales/<code>/messages.json`. English (`en`) is the reference and the only file
with `description` fields; they tell translators where a string appears and how long it may be.

**Changing an English string:** update the same key in all 19 other locales in the same change.
The locale check only sees missing keys, not outdated translations.

**Adding a language:**

1. Create `_locales/<code>/messages.json` with every key of the English file, in the same order,
   without the `description` fields. `<code>` must be a locale code that Chrome and the Chrome Web
   Store accept (for example `pt_BR`, `zh_CN`).
2. Keep `extName` and `extDescription` within the store limits (75 and 132 characters). Where the
   language puts a space before `%`, use a no-break space (U+00A0; U+202F in French).
3. Add `['<code>', '<name in that language>']` to `LANGS` in `popup.js`, and the code to `RTL` there if
   the script runs right to left.
4. If the folder name is not the right language tag for the text (Serbian: `sr` folder, `sr-Latn`
   text), map it in `tagOf()` in `popup.js` and in the indicator's language tag in `content.js`.
5. Update the language list and the count in [README.md](README.md), the count in
   [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md) (detailed description and primary language), and the third
   screenshot's caption in `tools/store-images/page.js` ("20 languages", "18 more"); then render the
   store images again.
6. Run `npm run check`, then open the popup in the new language: the switch labels must fit in one or
   two lines, and nothing may widen the popup.

## Icons

```
npm run icons
```

or, without npm, `powershell -NoProfile -ExecutionPolicy Bypass -File tools/make-icons.ps1`.
Windows only (it draws with System.Drawing). The generated PNGs in `icons/` are committed, so this is
needed only when the icon design changes.

## Store images

The screenshots and promo tiles in `store/` are rendered from the real popup:

```
node tools/store-images/render.mjs
```

It serves the project on `127.0.0.1` (port 8751), opens `tools/store-images/page.html` once per image in
a headless Edge or Chrome with a throwaway profile (debugging port 9651), and writes
`store/screenshot-1.png` … `screenshot-3.png` (1280×800), `promo-small.png` (440×280) and
`promo-marquee.png` (1400×560) as PNG without alpha, as the store asks. No window opens, and the
browser is shut down at the end.

- The popup runs with a fake `chrome` API from `tools/store-images/popup-stub.js`. When `popup.js` starts
  using another API or message, add it there, or the images show the popup's error state. The renderer
  refuses an image whose popup shows a status line or warning, or that does not fit.
- Captions and layout are in `tools/store-images/page.js`. Captions are in English and must stay true:
  the listing's limitations apply to them too.
- Options: `--browser <path>` (or `BROWSER_PATH`), `--port <n>`, `--server-port <n>`, `--profile <dir>`,
  `--out <dir>`, and image names to render only some of them.

Render them again whenever the popup's look, its English or German strings, the icon or a caption
changes, then look at every image before committing it.

## Releasing

1. Set `version` in `manifest.json` higher than the last version submitted to the store; the store
   refuses anything else. The submitted versions are in the
   [version history](CHROMEWEBSTORE.md#version-history).
2. In [CHANGELOG.md](CHANGELOG.md), turn **Unreleased** into the version and date.
3. If the listing, a permission's use, the stored data or the popup's look changed, update
   [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md), [PRIVACY.md](PRIVACY.md) (with a new date) and the store images.
4. Commit everything, then run `npm run package`. It runs the checks, builds
   `dist/volume-plus-<version>.zip`, and warns if runtime files have uncommitted changes (then the zip
   matches no commit: commit and build again) or if the version is not the newest CHANGELOG entry.
5. Upload the zip in the item's **Package** tab of the Chrome Web Store Developer Dashboard, update the
   listing fields that changed, and submit. The full list is under
   [Publishing steps](CHROMEWEBSTORE.md#publishing-steps).
6. Tag the commit the zip was built from and push the tag:
   `git tag -a v<version> -m "Volume Plus <version>"`, then `git push origin v<version>`.
   A GitHub release with the zip attached is optional.
7. Set the version's status in the CHROMEWEBSTORE.md version history (Submitted, then Published).
