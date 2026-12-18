# Volume Plus Privacy Policy

Last updated: 2026-12-18

Volume Plus does not collect, transmit, sell or share any personal data.

## What is stored on your device

The extension keeps its settings in the browser's local extension storage on your computer:

- your preferences: site mode, limiter, on-screen level and popup language;
- the on/off decision for each site you switched, stored by hostname (for example `www.example.com`);
- the remembered volume for sites where **Remember for this site** is on, stored by hostname.

While the browser runs, it also keeps this in the browser's temporary session storage, in memory only:

- for each open tab: its current volume, the hostname of the site open in it, and a count of the
  page's audio and video players the extension could or could not process (used for hints in the
  popup). This is removed when the tab closes or the browser exits;
- two internal values with no personal data: a revision number, so pages apply changes in order,
  and a note that tabs open at install or update time were already handled.

This data never leaves your device. It is not synced to an account and is not sent to the developer
or to anyone else. Removing the extension deletes all of it.

## What the extension does on web pages

On pages where it is enabled and the volume is not 100%, Volume Plus amplifies the audio of the
page's own audio and video players. It does not read, record or store page content, form input,
browsing history or audio.

To apply the right per-site setting it reads the address of open tabs; only the hostname is kept, as
described above.

To tell the user when the browser blocks the processing of a player's audio, the extension checks,
in the page and in memory only, whether a boosted player outputs nothing but silence, and whether the
browser blocks reading a video frame (one frame scaled down to a single pixel). Nothing from these
checks is kept or sent; only the resulting count of players that could not be processed is stored,
as described above.

## Network access

The extension makes no network requests. It contains no analytics, advertising or tracking code
and loads no code from the internet.

## Changes

If this policy changes, the new version will be published at this address with a new date.

## Contact

Questions about this policy: open an issue at https://github.com/Darkillexxx/volume-plus/issues
