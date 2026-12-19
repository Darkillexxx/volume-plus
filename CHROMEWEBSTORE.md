# Chrome Web Store Listing — Volume Plus

> Last Updated: 2026-12-18

Everything the Chrome Web Store Developer Dashboard asks for, ready to copy.
The upload package is built with `npm run package` (or `node tools/package.mjs`), which runs all checks
first; see [Publishing steps](#publishing-steps). Store page:
https://chromewebstore.google.com/detail/gelehmjlkhjpfmmnnkahliiiaacaldoc

## Store Listing

**Extension Name** (comes from `extName` in `_locales`; the same in every language. `short_name` in
`manifest.json` keeps "Volume Plus" where space is tight)

Volume Plus - Volume Booster

**Short Description** (comes from `extDescription` in `_locales`, 103 characters in English)

Boosts page volume up to 600% without capturing the tab. Fullscreen and window switching work as usual.

**Detailed Description** (paste as is: the store shows plain text)

```
Make quiet videos, streams and music louder than the browser allows: Volume Plus raises a page's volume up to 600%.

Unlike tab-capture boosters, it does not record the tab. Fullscreen works normally, Alt+Tab and window switching behave as usual, and the browser shows no "sharing this tab" indicator.

FEATURES
• Volume from 0 to 600% with a slider, preset levels and a Reset button
• Per-site switch: work on all sites, or only on the sites you choose
• Remember for this site: switch it on and the site gets its level back next time
• Limiter that keeps loud audio from distorting
• Keyboard shortcuts: Alt+Up, Alt+Down and Alt+0 (change them in the browser's shortcut settings; Microsoft Edge keeps Alt+Down for itself, so set volume down there)
• On-screen volume level when you use the shortcuts, also in fullscreen
• Works in embedded players on the page
• The popup tells you when a page has no player yet or when its audio can't be boosted
• Interface in 20 languages, including Arabic and Hebrew

HOW TO USE
1. Open a page with audio or video.
2. Click the Volume Plus icon and drag the slider, or use the shortcuts.
3. To turn the extension off for a site, use the "Enabled on this site" switch.

LIMITATIONS
• Browser system pages and extension stores cannot be changed.
• Audio that a site loads from another server without permission for processing is left untouched; the popup says so.
• Audio the site already processes itself, players that never add their audio to the page, and calls cannot be boosted.
• An audio player whose address redirects to another server without that permission goes silent once boosted; the popup warns about it. Reload the page and switch the site off.
• The browser allows audio processing only after you interact with the page. If the popup asks, click the page once.
• If you limit the extension's site access to "On click", open the popup or press a shortcut on the page you want to boost.

PRIVACY
Volume Plus collects no data and makes no network requests. Settings and per-site volume stay in your browser.

Source code and support: https://github.com/Darkillexxx/volume-plus
```

**Category**

Tools (alternative: Accessibility)

**Single Purpose**

Raises the audio volume of web pages above 100%, with per-site control.

**Primary Language**

English. The listing can be translated per language in the dashboard; the extension name and short
description already come in 20 languages from `_locales`.

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon | 128×128 PNG (96 px artwork, 16 px padding) | ✅ Ready | `icons/icon-128.png`, drawn by `npm run icons` (Windows only) |
| Screenshot 1 | 1280×800 | ✅ Ready | `store/screenshot-1.png` |
| Screenshot 2 | 1280×800 | ✅ Ready | `store/screenshot-2.png` |
| Screenshot 3 | 1280×800 | ✅ Ready | `store/screenshot-3.png` |
| Small Promo Tile | 440×280 | ✅ Ready | `store/promo-small.png` |
| Marquee Promo Tile | 1400×560 | ✅ Ready | `store/promo-marquee.png` |

The screenshots and tiles are rendered from the real popup by `node tools/store-images/render.mjs`
(headless Edge or Chrome; see [CONTRIBUTING.md](CONTRIBUTING.md#store-images)). They are PNG without
alpha. Render them again whenever the popup's look changes. The icon is drawn by `npm run icons`
(without npm: `powershell -NoProfile -ExecutionPolicy Bypass -File tools/make-icons.ps1`), which runs on
Windows only; its outputs are committed.

### Screenshot Notes

1. Popup at 250% with the site switch on: the main volume controls and **Remember for this site**.
2. Popup with **Settings and shortcuts** open: site mode, limiter, on-screen level, language and keyboard
   shortcuts, with **Remember for this site** switched on under the presets.
3. The popup in English and German side by side: 20 interface languages.

All captions are in English. The background carries the faint names of all 20 interface languages, each in its own script.

Screenshots use the real popup with a neutral example site, so no third-party brand appears in them.

## Permissions Justification

The dashboard has a field for each of these.

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Saves the user's settings, the per-site on/off choice and the remembered volume for each site locally in the browser, and keeps each open tab's current volume in session storage while the browser runs. |
| `scripting` | permissions | Injects only the extension's own bundled scripts: (1) the volume engine into a tab's frames when the extension is enabled on that site and its volume is not 100% (set by the user or remembered for the site); (2) right after the extension is installed, updated or re-enabled, the small loader into tabs that were already open, so they work without a reload; (3) a no-op check in the current tab when the popup opens, or when a shortcut is pressed on a site where the extension is enabled, to tell whether the page can be reached. Volume changes are then sent as messages. No remote code is run. |
| `activeTab` | permissions | Used when the user has limited this extension's site access (for example to "On click"): clicking the toolbar icon or pressing one of the extension's keyboard shortcuts lets the popup and the shortcuts work on the current tab, without access to the whole site. |
| `<all_urls>` | host_permissions | Volume boosting is meant for any site with audio or video, which can't be listed in advance. Embedded players on other domains (in iframes) also need access so their audio follows the page's volume. The extension does not read or send page content; it only amplifies the page's audio players. |
| Content script on `<all_urls>` | content_scripts | A tiny script that reports that a frame has loaded (a prerendered page only once it is shown), so a page or embedded player that reloads gets its saved volume back. It does not touch the page or its audio. |

If the user has withheld site access, the popup's **Allow on this site** button calls
`chrome.permissions.request` for that one site. The site is already covered by `host_permissions`, so
this asks for nothing beyond what is declared above.

**Remote code:** No, the extension uses no remote code. All code is in the package.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No.

Nothing is transmitted off the device. Settings and per-site volume (stored by hostname) stay in
local extension storage, and `chrome.storage.sync` is not used. While the browser runs, each open
tab's volume, its site's hostname and a count of its media players are kept in session storage in
memory, for the popup; they are removed when the tab closes or the browser exits. In the dashboard's
data form, leave every data type unchecked.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | No | No | — | No |

### Data Use Certification

Tick all three in the dashboard:

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**

https://github.com/Darkillexxx/volume-plus/blob/main/PRIVACY.md

Publicly reachable; open it again before each submission. The policy can change without a new
package, but its "Last updated" date and the copy on GitHub must match what the extension does.

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name**: chosen when registering the developer account.

**Contact Email**: the developer account's email, verified in the dashboard. It is shown publicly
on the listing, so a separate address can be used.

**Support URL**: https://github.com/Darkillexxx/volume-plus/issues

**Homepage URL**: https://github.com/Darkillexxx/volume-plus

## Publishing steps

### First submission (done for 1.1.3)

1. Register at https://chrome.google.com/webstore/devconsole (one-time $5 fee, paid by the account owner).
2. Build the package: `npm run package` (or `node tools/package.mjs`) runs the checks, then creates
   `dist/volume-plus-<version>.zip`. It warns when runtime files have uncommitted changes; then the zip
   matches no commit, so commit and build again.
3. In the dashboard: **New item**, upload the zip.
4. **Store listing**: paste the description, pick the category, upload the icon, then the screenshots (as global screenshots) and promo tiles from `store/`.
5. **Privacy**: single purpose, permission justifications, "no remote code", data form as above, privacy policy URL.
6. **Distribution**: Public, all regions.
7. **Submit for review**. Extensions with access to all sites are often reviewed for several days.

### For an update

1. Set `version` in `manifest.json` higher than the last submitted version (see the table below); the
   store refuses an upload whose version is not higher.
2. Run the checks and build: `npm run package`. Commit first, so the zip matches a commit.
3. In the item's **Package** tab, upload `dist/volume-plus-<version>.zip`.
4. Update only the store fields that changed (listing text, justifications, privacy form, images).
5. **Submit for review**, then tag the commit (see [CONTRIBUTING.md](CONTRIBUTING.md#releasing)) and
   set the version's status below.

Fields that changed since the 1.1.3 submission, to update with 1.2.0:

- **Detailed Description**: the FEATURES and LIMITATIONS sections.
- **Permission justifications**: `scripting`, `activeTab`, `storage` and the content script.
- **Store images**: all five, re-rendered with the new popup.
- The short description changes by itself in German and Swedish, where `extDescription` was reworded.

## Version History

Details of each version are in [CHANGELOG.md](CHANGELOG.md).

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.2.1 | 2026-12-19 | Store name is "Volume Plus - Volume Booster", so searches for "volume booster" find it. No code changes. | Ready to upload |
| 1.2.0 | 2026-12-18 | Popup and engine fixes: works with "On click" site access, Allow button, no-player and blocked-audio hints, opt-in Remember for this site under the presets, limiter without make-up gain, shadow DOM players, accessibility and translation fixes. | Submitted |
| 1.1.3 | 2026-12-06 | New icon: five rising volume bars, green to red, on dark navy, with a sharp 16 px version. Store images updated to match. | Submitted |
| 1.1.2 | 2026-12-06 | New icon: speaker with a "+" on indigo, with the padding the store recommends at 128 px. | Never uploaded (superseded by 1.1.3) |
| 1.1.1 | 2026-12-06 | Audio starts only once the browser allows it, so Chrome no longer logs "The AudioContext was not allowed to start" on the Errors page. Frames without media no longer ask to click the page. | Never uploaded (superseded by 1.1.3) |
| 1.1.0 | 2026-12-06 | First version prepared for the store: per-site switch and modes, 20 languages, limiter, indicator, shortcuts. | Never uploaded (superseded by 1.1.3) |

Change 1.1.3 to **Published** once the review approves it.

## Review Notes

### Known Issues / Limitations

- Broad host access (`<all_urls>`) is required by design; see the justification above.
- Tabs open during an extension update keep the previous engine until reloaded. Where it still holds a
  player, the popup offers a **Reload page** button.

### Rejection History

None yet.
