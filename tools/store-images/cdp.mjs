// Minimal Chrome DevTools Protocol client for a headless Chromium browser (Edge or Chrome).
// Uses only Node built-ins (the global WebSocket needs Node 22).
//
// The browser always runs headless with its own throwaway profile, so it never opens a window
// and never touches the user's own browser profile. close() shuts it down and waits for it to exit.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Usual install locations; --browser <path> or the BROWSER_PATH environment variable take precedence.
const CANDIDATES = {
  win32: [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ],
  darwin: [
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
};

export function findBrowser(explicit) {
  const list = [explicit, process.env.BROWSER_PATH, ...(CANDIDATES[process.platform] || [])].filter(Boolean);
  const found = list.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('No Edge or Chrome found. Pass --browser <path to msedge or chrome> or set BROWSER_PATH.');
  }
  return found;
}

export async function launch({ browser, port, profile }) {
  const proc = spawn(
    browser,
    [
      '--headless=new',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--hide-scrollbars',
      // Same colors on every machine: no monitor profile, no font smoothing differences from GPU.
      '--force-color-profile=srgb',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );
  const exited = new Promise((r) => proc.once('exit', r));

  let wsUrl;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
    } catch {
      await sleep(150);
    }
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error(`The browser did not open its debugging port ${port}. Is the port taken?`);
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d);
      pending.delete(d.id);
    }
  };
  // sessionId: commands for a page go through the browser connection ("flat" sessions).
  const call = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)));
      ws.send(JSON.stringify({ id: i, method, params, sessionId }));
    });

  // A new page in the same headless browser. No newWindow: headless has no windows anyway,
  // and the page is closed again by page.close().
  async function newPage() {
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => call(method, params, sessionId);
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const close = () => call('Target.closeTarget', { targetId }).catch(() => {});
    return { send, evaluate, close };
  }

  async function close() {
    try {
      await Promise.race([call('Browser.close'), sleep(3000)]);
    } catch {
      // already gone
    }
    try {
      ws.close();
    } catch {
      // ignore
    }
    // Browser.close normally ends the process; kill it if it is still there.
    if (proc.exitCode === null) proc.kill();
    await Promise.race([exited, sleep(5000)]);
  }

  return { newPage, close, pid: proc.pid };
}
