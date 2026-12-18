// Renders the Chrome Web Store images into store/:
//   node tools/store-images/render.mjs [options] [name ...]
// names: screenshot-1 screenshot-2 screenshot-3 promo-small promo-marquee (default: all five)
//
// Options:
//   --browser <path>     Edge or Chrome to use (default: BROWSER_PATH, then the usual install locations)
//   --port <n>           the browser's remote debugging port (default 9651)
//   --server-port <n>    port of the local page server on 127.0.0.1 (default 8751)
//   --profile <dir>      browser profile folder (default: a new temporary folder, deleted afterwards)
//   --out <dir>          where the PNGs go (default: store/)
//
// How it works: server.mjs serves this project on 127.0.0.1; page.html lays out each image with the
// real popup.html in iframes, driven by the fake chrome API in popup-stub.js. A headless browser
// with its own profile takes the screenshots, and png.mjs drops the alpha channel the store refuses.
// The browser never shows a window, and it is shut down at the end, also after an error.
// Needs Node.js 22 or newer (global WebSocket, zlib.crc32) and Edge or Chrome; no npm packages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch, sleep } from './cdp.mjs';
import { startServer } from './server.mjs';
import { pngInfo, toRgb } from './png.mjs';

const ALL = ['screenshot-1', 'screenshot-2', 'screenshot-3', 'promo-small', 'promo-marquee'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const USAGE = `Usage: node tools/store-images/render.mjs [--browser <path>] [--port <n>] [--server-port <n>] ` +
  `[--profile <dir>] [--out <dir>] [${ALL.join(' | ')} ...]`;
const opts = { port: 9651, serverPort: 8751, out: path.join(root, 'store'), names: [] };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const value = () => {
    if (!args[i + 1]) {
      console.error(`${a} needs a value\n${USAGE}`);
      process.exit(1);
    }
    return args[++i];
  };
  if (a === '--browser') opts.browser = value();
  else if (a === '--port') opts.port = Number(value());
  else if (a === '--server-port') opts.serverPort = Number(value());
  else if (a === '--profile') opts.profile = path.resolve(value());
  else if (a === '--out') opts.out = path.resolve(value());
  else if (ALL.includes(a)) opts.names.push(a);
  else {
    console.error(`Unknown argument: ${a}\n${USAGE}`);
    process.exit(1);
  }
}
const names = opts.names.length ? opts.names : ALL;

const ownProfile = !opts.profile;
const profile = opts.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'volume-plus-store-'));
fs.mkdirSync(opts.out, { recursive: true });

let server;
let browser;
let failed = false;
try {
  server = await startServer({ root, port: opts.serverPort });
  browser = await launch({ browser: findBrowser(opts.browser), port: opts.port, profile });
  for (const name of names) {
    const page = await browser.newPage();
    try {
      // The store shows the popup in dark mode on a dark background.
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await page.send('Page.enable');
      const size = { mobile: false, deviceScaleFactor: 1 };
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, ...size });
      await page.send('Page.navigate', { url: `http://127.0.0.1:${opts.serverPort}/tools/store-images/page.html?shot=${name}` });
      // page.js sets window.__result to a promise of the layout result once it starts.
      let result;
      for (let i = 0; i < 100 && !result; i++) {
        await sleep(100);
        result = await page
          .evaluate(`window.__result && Promise.race([window.__result,
            new Promise((r) => setTimeout(r, 15000, { errors: ['the page did not finish within 15 s'] }))])`)
          .catch(() => null);
      }
      if (!result) throw new Error('page.js did not start');
      if (result.errors.length) throw new Error(result.errors.join('\n'));
      await page.send('Emulation.setDeviceMetricsOverride', { width: result.width, height: result.height, ...size });
      await sleep(300);
      const { data } = await page.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: 0, y: 0, width: result.width, height: result.height, scale: 1 },
      });
      const png = toRgb(Buffer.from(data, 'base64'));
      const info = pngInfo(png);
      if (info.width !== result.width || info.height !== result.height || info.colorType !== 2) {
        throw new Error(`wrong output: ${info.width}x${info.height}, color type ${info.colorType}`);
      }
      const file = path.join(opts.out, name + '.png');
      fs.writeFileSync(file, png);
      const shown = result.popups.map((p) => `${p.lang} ${p.value}`).join(', ');
      console.log(`${path.relative(process.cwd(), file)}: ${info.width}x${info.height}${shown ? `, popup ${shown}` : ''}`);
    } catch (err) {
      failed = true;
      console.error(`${name}: ${err.message}`);
    } finally {
      await page.close();
    }
  }
} catch (err) {
  failed = true;
  console.error(err.message);
} finally {
  await browser?.close();
  server?.close();
  if (ownProfile) {
    // The profile can stay locked for a moment after the browser exits.
    for (let i = 0; i < 10; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(300);
      }
    }
  }
}
process.exit(failed ? 1 : 0);
