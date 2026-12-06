# Chrome Web Store Listing — Volume Plus

> Last Updated: 2026-12-06

Everything the Chrome Web Store Developer Dashboard asks for, ready to copy.
The upload package is built with `node tools/package.mjs` (see [Publishing steps](#publishing-steps)).

## Store Listing

**Extension Name**

Volume Plus

**Short Description** (comes from `extDescription` in `_locales`, 103 characters in English)

Boosts page volume up to 600% without capturing the tab. Fullscreen and window switching work as usual.

**Detailed Description** (paste as is: the store shows plain text)

```
Make quiet videos, streams and music louder than the browser allows: Volume Plus raises a page's volume up to 600%.

Unlike tab-capture boosters, it does not record the tab. Fullscreen works normally, Alt+Tab and window switching behave as usual, and the browser shows no "sharing this tab" indicator.

FEATURES
• Volume from 0 to 600% with a slider, preset levels and a Reset button
• Per-site switch: work on all sites, or only on the sites you choose
• Remember volume: each site gets its level back next time
• Limiter that keeps loud audio from distorting
• Keyboard shortcuts: Alt+Up, Alt+Down and Alt+0 (change them in the browser's shortcut settings)
• On-screen volume indicator, also in fullscreen
• Works in embedded players on the page
• Interface in 20 languages, including Arabic and Hebrew

HOW TO USE
1. Open a page with audio or video.
2. Click the Volume Plus icon and drag the slider, or use the shortcuts.
3. To turn the extension off for a site, use the "Enabled on this site" switch.

LIMITATIONS
• Browser system pages and extension stores cannot be changed.
• Audio that a site loads from another server without permission for processing is left untouched; the popup says so.
• The browser allows audio processing only after you interact with the page. If the popup asks, click the page once.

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
| Store Icon | 128×128 PNG (96 px artwork, 16 px padding) | ✅ Ready | `icons/icon-128.png`, drawn by `tools/make-icons.ps1` |
| Screenshots 1–3 | 1280×800 | ✅ Ready | `store/en/screenshot-1…3.png`, `store/de/screenshot-1…3.png` |
| Small Promo Tile | 440×280 | ✅ Ready | `store/en/promo-small.png` (German version in `store/de/`) |
| Marquee Promo Tile | 1400×560 | ✅ Ready | `store/en/promo-marquee.png` (German version in `store/de/`) |

Every image exists in English (`store/en`) and German (`store/de`). In the dashboard:

- **Global screenshots** and the promo tiles: the English set. They are shown for every language without its own set.
- **Localized screenshots**: switch the editing language to German (de) and upload the `store/de` screenshots.

### Screenshot Notes

1. Popup at 250% with the site switch on: the main volume controls.
2. Popup with settings open: site mode, remember volume, limiter, indicator, shortcuts.
3. Popup in two other interface languages side by side (Arabic and Russian in English, Arabic and English in German): 20 interface languages.

The background of every image carries faint language names in their own scripts, with the image's own language slightly brighter.

Screenshots use the real popup with a neutral example site, so no third-party brand appears in them.

## Permissions Justification

The dashboard has a field for each of these.

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Saves the user's settings, the per-site on/off choice and the remembered volume for each site locally in the browser. |
| `scripting` | permissions | Adds the volume engine to a tab only when the user raises or lowers its volume on a site where the extension is enabled, and updates it when the volume or the site switch changes. |
| `activeTab` | permissions | Lets the popup and the keyboard shortcuts act on the tab the user is looking at when they open the popup or press a shortcut. |
| `<all_urls>` | host_permissions | Volume boosting is meant for any site with audio or video, which can't be listed in advance. Embedded players on other domains (in iframes) also need access so their audio follows the page's volume. The extension does not read or send page content; it only amplifies the page's audio players. |
| Content script on `<all_urls>` | content_scripts | A tiny script that reports that a frame has loaded, so a page or embedded player that reloads gets its saved volume back. It does not touch the page or its audio. |

**Remote code:** No, the extension uses no remote code. All code is in the package.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No.

Nothing is transmitted off the device. Settings and per-site volume (stored by hostname) stay in
local extension storage, and `chrome.storage.sync` is not used. In the dashboard's data form, leave every data
type unchecked.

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

The link works only after the repository is public on GitHub. Open it before submitting.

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

1. Register at https://chrome.google.com/webstore/devconsole (one-time $5 fee, paid by the account owner).
2. Build the package: `node tools/package.mjs` creates `dist/volume-plus-<version>.zip`.
3. In the dashboard: **New item**, upload the zip.
4. **Store listing**: paste the description, pick the category, upload the icon, the English screenshots and promo tiles from `store/en/`, then the German screenshots from `store/de/` under the German editing language.
5. **Privacy**: single purpose, permission justifications, "no remote code", data form as above, privacy policy URL.
6. **Distribution**: Public, all regions.
7. **Submit for review**. Extensions with access to all sites are often reviewed for several days.

For an update: bump `version` in `manifest.json`, rebuild, upload in the item's **Package** tab.

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.1.3 | 2026-12-06 | New icon: five rising volume bars, green to red, on dark navy, with a sharp 16 px version. Store images updated to match. | Draft |
| 1.1.2 | 2026-12-06 | New icon: speaker with a "+" on indigo, with the padding the store recommends at 128 px. Store images updated to match. | Draft |
| 1.1.1 | 2026-12-06 | Audio starts only once the browser allows it, so Chrome no longer logs "The AudioContext was not allowed to start" on the Errors page. Frames without media no longer ask to click the page. | Draft |
| 1.1.0 | 2026-12-06 | First store release: per-site switch and modes, 20 languages, limiter, indicator, shortcuts. | Draft |

## Review Notes

### Known Issues / Limitations

- Broad host access (`<all_urls>`) is required by design; see the justification above.
- Tabs open during an extension update keep the previous engine until reloaded; the popup offers a
  **Reload page** button.

### Rejection History

None yet.
