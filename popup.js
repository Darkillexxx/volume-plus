// Volume Plus — popup.
// The popup language is chosen by the user and does not follow the browser language,
// so strings come from the same _locales/*/messages.json files but are loaded manually
// (chrome.i18n.getMessage() always uses the browser language).

const LANGS = [
  ['en', 'English'],
  ['ar', 'العربية'],
  ['cs', 'Čeština'],
  ['de', 'Deutsch'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['he', 'עברית'],
  ['hu', 'Magyar'],
  ['it', 'Italiano'],
  ['ko', '한국어'],
  ['nl', 'Nederlands'],
  ['pl', 'Polski'],
  ['pt_BR', 'Português (Brasil)'],
  ['ro', 'Română'],
  ['ru', 'Русский'],
  ['sr', 'Srpski'],
  ['sv', 'Svenska'],
  ['tr', 'Türkçe'],
  ['uk', 'Українська'],
  ['zh_CN', '中文 (简体)'],
];
const RTL = new Set(['ar', 'he']);

const PAGE_STATUS = {
  system: { i18n: 'stSystem' },
  store: { i18n: 'stStore' },
  file: { i18n: 'stFile' },
  unsupported: { i18n: 'stUnsupported' },
  noPermission: { i18n: 'stNoPermission' },
  unavailable: { i18n: 'stUnavailable' },
};

const COMMANDS = [
  { name: 'volume-up', i18n: 'cmdUp' },
  { name: 'volume-down', i18n: 'cmdDown' },
  { name: 'volume-reset', i18n: 'reset' },
];

// Chrome reports "Up", Edge reports "Up arrow".
const KEY_NAMES = {
  Up: '↑', Down: '↓', Left: '←', Right: '→',
  'Up arrow': '↑', 'Down arrow': '↓', 'Left arrow': '←', 'Right arrow': '→',
};

const $ = (s) => document.querySelector(s);
const el = {
  host: $('#host'),
  siteToggle: $('#site-toggle'),
  status: $('#status'),
  volume: $('#volume'),
  value: $('#value'),
  slider: $('#slider'),
  reset: $('#reset'),
  presets: $('#presets'),
  warn: $('#warn'),
  mode: $('#mode'),
  remember: $('#remember'),
  limiter: $('#limiter'),
  osd: $('#osd'),
  langBtn: $('#lang-btn'),
  langCurrent: $('#lang-current'),
  langList: $('#lang-list'),
  note: $('#note'),
  stale: $('#stale'),
  actions: $('#actions'),
  reload: $('#reload'),
  allow: $('#allow'),
  keys: $('#keys'),
  editKeys: $('#edit-keys'),
};

// ---------- localization ----------

// English is the default; another language is used only after the user picks it in the settings.
const DEFAULT_LANG = 'en';
let lang = DEFAULT_LANG;
let dict = {};
let fallback = {};
const dictCache = new Map();

function loadDict(code) {
  if (!dictCache.has(code)) {
    dictCache.set(
      code,
      fetch(chrome.runtime.getURL(`_locales/${code}/messages.json`))
        .then((r) => r.json())
        .catch(() => ({}))
    );
  }
  return dictCache.get(code);
}

// Same format as chrome.i18n: $NAME$ → placeholders.name.content, where $1… are arguments.
function t(key, ...args) {
  const m = dict[key] || fallback[key];
  if (!m) return key;
  const ph = m.placeholders || {};
  return m.message
    .replace(/\$([A-Za-z0-9_@]+)\$/g, (all, name) => {
      const p = ph[name.toLowerCase()];
      return p ? p.content.replace(/\$(\d)/g, (_, i) => args[i - 1] ?? '') : all;
    })
    .replace(/\$\$/g, '$');
}

// BCP 47 tag for a locale folder. Our Serbian strings are Latin script, and a bare "sr" means Cyrillic.
const tagOf = (code) => (code === 'sr' ? 'sr-Latn' : code.replace('_', '-'));
const locale = () => tagOf(lang);
const fmtPercent = (g) => new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 0 }).format(g);
const fmtNumber = (n) => new Intl.NumberFormat(locale()).format(n);

async function setLanguage(code) {
  if (!LANGS.some(([c]) => c === code)) code = 'en';
  [dict, fallback] = await Promise.all([loadDict(code), loadDict('en')]);
  lang = code;
  document.documentElement.lang = locale();
  document.documentElement.dir = RTL.has(code) ? 'rtl' : 'ltr';
  document.title = t('extName');
  for (const n of document.querySelectorAll('[data-i18n]')) n.textContent = t(n.dataset.i18n);
  for (const n of document.querySelectorAll('[data-i18n-aria]')) n.setAttribute('aria-label', t(n.dataset.i18nAria));
  for (const b of el.presets.children) {
    b.textContent = fmtNumber(Number(b.dataset.v));
    // The visible digits alone are announced as a bare number; the name keeps them and adds the unit.
    b.setAttribute('aria-label', fmtPercent(Number(b.dataset.v) / 100));
  }
  const name = LANGS.find(([c]) => c === code)[1];
  el.langCurrent.textContent = name;
  el.langCurrent.lang = locale();
  for (const li of el.langList.children) li.setAttribute('aria-selected', String(li.dataset.code === code));
  render();
  await renderKeys();
}

// ---------- rendering ----------

let s = null; // state from the background
let inflight = false; // a volume update is being sent
let pending = null; // latest value waiting to be sent
// Bumped by every user change, so a refetch that started earlier does not undo it when it lands.
let epoch = 0;

const colorFor = (g) => (g > 3 ? 'var(--danger)' : g > 1 ? 'var(--hot)' : 'var(--accent)');

function renderGain(gain) {
  const pct = Math.round(gain * 100);
  const text = fmtPercent(gain);
  // Writing the same text again into the live <output> makes screen readers repeat it.
  if (el.value.textContent !== text) el.value.textContent = text;
  el.slider.value = String(pct);
  el.slider.setAttribute('aria-valuetext', text);
  el.slider.style.setProperty('--p', (pct / 600) * 100 + '%');
  document.documentElement.style.setProperty('--c', colorFor(gain));
  for (const b of el.presets.children) b.setAttribute('aria-pressed', String(Number(b.dataset.v) === pct));
}

// The slider speaks its own aria-valuetext, so the live <output> stays quiet while it has focus;
// presets and Reset still get the new value announced through the output.
el.slider.addEventListener('focus', () => el.value.setAttribute('aria-live', 'off'));
el.slider.addEventListener('blur', () => el.value.setAttribute('aria-live', 'polite'));

// "No player found" waits this long after boosting starts, so the engine has time to report.
const NO_MEDIA_DELAY = 1000;
let activeSince = null; // when boosting became active while the popup is open
let noteTimer = 0;
let lastWarn = null;
let lastNote = null;

const num = (v) => Math.max(0, Number(v) || 0);

function renderWarnings() {
  const active = s?.page === 'ok' && s.enabled && s.gain !== 1;
  const frames = Object.values((active && s.frames) || {});
  const sum = (k) => frames.reduce((n, f) => n + num(f[k]), 0);
  const hooked = sum('hooked');
  const failed = sum('failed');
  const tainted = Math.min(sum('tainted'), hooked);
  const lost = sum('blocked') + tainted;
  // Media seen in the page; engines without the "found" field count only what they touched.
  const found = frames.reduce((n, f) => n + Math.max(num(f.found), num(f.hooked) + num(f.blocked) + num(f.failed)), 0);

  const msgs = [];
  if (frames.some((f) => f.needsGesture)) msgs.push(t('warnGesture'));
  // When nothing at all can be boosted, "some audio" would understate it.
  if (lost > 0) msgs.push(hooked - tainted <= 0 && failed === 0 ? t('warnCorsAll') : t('warnCors'));
  // In a tab opened before an update the previous engine owns the elements; the hint above explains it.
  if (failed > 0 && !s.stale) msgs.push(t('warnTaken'));

  // No player: the badge shows the boost while nothing changes, so say why. A stale tab runs the old
  // engine, which does not report empty frames, so it is left out.
  if (!active) activeSince = null;
  else if (activeSince === null) activeSince = performance.now();
  let note = '';
  clearTimeout(noteTimer);
  if (active && !msgs.length && !s.stale && found === 0) {
    // A frame that already reported "nothing found" is an answer; no report yet needs a short wait.
    const wait = frames.length ? 0 : NO_MEDIA_DELAY - (performance.now() - activeSince);
    if (wait <= 0) note = t('noMedia');
    else noteTimer = setTimeout(renderWarnings, wait);
  }

  // Live regions announce every replaced node, so they are rewritten only when the text changes.
  const key = msgs.join('\n');
  if (key !== lastWarn) {
    lastWarn = key;
    el.warn.hidden = msgs.length === 0;
    el.warn.replaceChildren(
      ...msgs.map((m) => {
        const p = document.createElement('p');
        p.textContent = m;
        return p;
      })
    );
  }
  if (note !== lastNote) {
    lastNote = note;
    el.note.hidden = !note;
    el.note.textContent = note;
  }
}

function render() {
  if (!s) return;
  const ok = s.page === 'ok';
  const active = ok && s.enabled;

  el.host.textContent = s.host || '';
  el.host.hidden = !s.host;
  el.siteToggle.checked = active;
  el.siteToggle.disabled = !ok;

  const status = PAGE_STATUS[s.page];
  el.status.hidden = !status;
  el.status.textContent = status ? t(status.i18n) : '';
  el.stale.hidden = !(ok && s.stale);
  el.reload.hidden = !(s.page === 'unavailable' || (ok && s.stale));
  el.allow.hidden = s.page !== 'noPermission';
  el.actions.hidden = el.reload.hidden && el.allow.hidden;

  el.volume.hidden = !ok;
  el.volume.classList.toggle('off', !active);
  for (const c of [el.slider, el.reset, el.remember, ...el.presets.children]) c.disabled = !active;
  if (!(inflight || pending !== null)) renderGain(ok ? s.gain : 1);

  el.remember.checked = Boolean(s.remembered);
  el.mode.value = s.settings.mode;
  el.limiter.checked = s.settings.limiter;
  el.osd.checked = s.settings.osd;
  renderWarnings();
}

function kbdList(shortcut) {
  const parts = shortcut.includes('+') ? shortcut.split('+') : [...shortcut];
  const frag = document.createDocumentFragment();
  parts.forEach((p, i) => {
    if (i && shortcut.includes('+')) {
      const plus = document.createElement('span');
      plus.className = 'plus';
      plus.textContent = '+';
      frag.append(plus);
    }
    const k = document.createElement('kbd');
    k.textContent = KEY_NAMES[p] || p;
    frag.append(k);
  });
  return frag;
}

async function renderKeys() {
  let cmds = [];
  try {
    cmds = await chrome.commands.getAll();
  } catch {
    /* ignore */
  }
  const rows = COMMANDS.flatMap(({ name, i18n }) => {
    const shortcut = cmds.find((c) => c.name === name)?.shortcut || '';
    const dt = document.createElement('dt');
    dt.textContent = t(i18n);
    const dd = document.createElement('dd');
    dd.dir = 'ltr'; // shortcuts read left to right even in RTL
    if (shortcut) {
      dd.className = 'set';
      dd.append(kbdList(shortcut));
    } else {
      dd.dir = 'auto';
      dd.textContent = t('notAssigned');
    }
    return [dt, dd];
  });
  el.keys.replaceChildren(...rows);
}

// ---------- background messaging ----------

// Changes are sent strictly in order so quick toggles never get mixed up.
let chain = Promise.resolve();
function request(msg) {
  const run = chain.then(() => chrome.runtime.sendMessage(msg));
  chain = run.catch(() => {});
  return run;
}

// popup:get, popup:site and popup:settings always answer with an object, so no answer is a failure too.
const isError = (res) => res == null || Boolean(res.error);

let tabId;
let tabUrl = '';

// popup:get changes no setting, so it skips the queue: a slow page must not hold back later changes.
async function fetchState() {
  try {
    const res = tabId != null ? await chrome.runtime.sendMessage({ type: 'popup:get', tabId }) : null;
    if (!isError(res)) return res;
  } catch {
    /* ignore */
  }
  return fallbackState();
}

async function fallbackState() {
  let settings;
  try {
    ({ settings } = await chrome.storage.local.get('settings'));
  } catch {
    /* ignore */
  }
  return {
    page: 'unavailable',
    host: '',
    settings: { limiter: true, osd: true, mode: 'all', lang: null, ...settings },
  };
}

// Refetches the whole state; calls that arrive meanwhile are folded into one more round.
let refetching = false;
let refetchAgain = false;
async function refresh() {
  if (refetching) {
    refetchAgain = true;
    return;
  }
  refetching = true;
  try {
    do {
      refetchAgain = false;
      const my = epoch;
      const next = await fetchState();
      if (my === epoch) s = next;
    } while (refetchAgain);
  } finally {
    refetching = false;
  }
  render();
}

// Items align to the interface side (text-align: start on the list),
// while each name is isolated and written in its own direction.
for (const [code, name] of LANGS) {
  const li = document.createElement('li');
  li.id = 'lang-' + code;
  li.setAttribute('role', 'option');
  li.dataset.code = code;
  const span = document.createElement('bdi');
  span.lang = tagOf(code);
  span.textContent = name;
  li.append(span);
  el.langList.append(li);
}

// The popup stays invisible until it has something true to show, but never longer than this:
// a hung page can keep popup:get waiting, and then the user sees "unavailable" with a Reload button.
const START_TIMEOUT = 1500;
try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  tabUrl = tab?.url || tab?.pendingUrl || '';
  const real = fetchState();
  const first = await Promise.race([real, new Promise((r) => setTimeout(r, START_TIMEOUT, null))]);
  if (first) {
    s = first;
  } else {
    s = await fallbackState();
    const my = epoch;
    real.then((res) => {
      // A change made meanwhile (a setting) makes this answer outdated, but the page may well work:
      // read the state again instead of staying on "unavailable".
      if (my !== epoch) return refresh();
      s = res;
      render();
    });
  }
  await setLanguage(s.settings.lang || DEFAULT_LANG);
} catch (e) {
  console.error(e);
  // Still show something usable: the settings and the "unavailable" hint.
  if (!s) {
    s = await fallbackState();
    await setLanguage(s.settings.lang || DEFAULT_LANG).catch(() => {});
  }
} finally {
  document.body.classList.remove('loading');
}

// ---------- volume ----------

async function pushGain(gain) {
  pending = gain;
  if (inflight) return;
  inflight = true;
  while (pending !== null) {
    const g = pending;
    pending = null;
    try {
      const res = await request({ type: 'popup:set', tabId, gain: g });
      if (res?.gain != null) s.gain = res.gain;
    } catch {
      /* ignore */
    }
  }
  inflight = false;
  render();
}

function setGain(gain) {
  if (el.slider.disabled) return;
  gain = Math.min(6, Math.max(0, Math.round(gain * 100) / 100));
  renderGain(gain);
  pushGain(gain);
}

// The snap to 100% helps a mouse drag land on it. Arrow keys move in steps of 5, so snapping them
// would keep them stuck at 100%; only pointer drags snap.
let dragging = false;
el.slider.addEventListener('pointerdown', () => (dragging = true));
// The pointer can be released outside the slider, so the release is caught on the window too.
for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => (dragging = false));
el.slider.addEventListener('change', () => (dragging = false));

el.slider.addEventListener('input', () => {
  let pct = Number(el.slider.value);
  if (dragging && Math.abs(pct - 100) <= 5) pct = 100;
  setGain(pct / 100);
});
el.presets.addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.v;
  if (v) setGain(Number(v) / 100);
});
el.reset.addEventListener('click', () => setGain(1));

// The wheel changes volume only over the volume block. Over the settings it scrolls.
// Trackpads send many small events per swipe, so the distance is added up: 10% per 100px,
// which is one notch of a regular mouse wheel. Horizontal scrolling is left alone.
const WHEEL_STEP_PX = 100;
let wheelAcc = 0;
let wheelAt = 0;
el.volume.addEventListener(
  'wheel',
  (e) => {
    if (el.slider.disabled || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1);
    // A pause or a change of direction starts a new gesture.
    if (e.timeStamp - wheelAt > 200 || Math.sign(px) !== Math.sign(wheelAcc)) wheelAcc = 0;
    wheelAt = e.timeStamp;
    wheelAcc += px;
    const steps = Math.trunc(wheelAcc / WHEEL_STEP_PX);
    if (!steps) return;
    wheelAcc -= steps * WHEEL_STEP_PX;
    setGain((Number(el.slider.value) - steps * 10) / 100);
  },
  { passive: false }
);

// ---------- site and settings ----------

// Every switch updates the local state first, so a render that happens before the answer
// (volume change, frame report) shows the new position instead of the old one.

let siteTicket = 0;
el.siteToggle.addEventListener('change', async () => {
  const on = el.siteToggle.checked;
  const my = ++siteTicket;
  epoch++;
  s = { ...s, enabled: on };
  render();
  const res = await request({ type: 'popup:site', tabId, on }).catch(() => null);
  if (my !== siteTicket) return;
  if (!isError(res)) {
    s = res;
    render();
  } else {
    // Show what is really in effect rather than the optimistic state.
    await refresh();
  }
});

el.remember.addEventListener('change', async () => {
  const on = el.remember.checked;
  epoch++;
  s.remembered = on;
  const res = await request({ type: 'popup:remember', tabId, on }).catch(() => ({ error: true }));
  // popup:remember answers null on success.
  if (res?.error && s.remembered === on) {
    s.remembered = !on;
    render();
  }
});

async function saveSettings(patch) {
  epoch++;
  const before = s.settings;
  s.settings = { ...s.settings, ...patch };
  const res = await request({ type: 'popup:settings', patch }).catch(() => null);
  if (!isError(res) && 'mode' in res) {
    s.settings = res;
  } else {
    // Undo only the keys that still hold this attempt's value; a later change may have replaced them.
    for (const [k, v] of Object.entries(patch)) if (s.settings[k] === v) s.settings = { ...s.settings, [k]: before[k] };
  }
  render();
  return !isError(res);
}

el.mode.addEventListener('change', async () => {
  // The mode decides which sites are enabled, so the whole state is read again.
  if (await saveSettings({ mode: el.mode.value })) await refresh();
});
el.limiter.addEventListener('change', () => saveSettings({ limiter: el.limiter.checked }));
el.osd.addEventListener('change', () => saveSettings({ osd: el.osd.checked }));

// ---------- language list (keyboard-accessible listbox) ----------

const langItems = [...el.langList.children];
let activeLang = -1;

function setActiveLang(i) {
  activeLang = (i + langItems.length) % langItems.length;
  langItems.forEach((li, n) => li.classList.toggle('active', n === activeLang));
  el.langList.setAttribute('aria-activedescendant', langItems[activeLang].id);
  langItems[activeLang].scrollIntoView({ block: 'nearest' });
}

function openLangList() {
  el.langList.hidden = false;
  el.langBtn.setAttribute('aria-expanded', 'true');
  setActiveLang(Math.max(0, langItems.findIndex((li) => li.dataset.code === lang)));
  el.langList.focus();
}

function closeLangList(returnFocus = true) {
  if (el.langList.hidden) return;
  el.langList.hidden = true;
  el.langBtn.setAttribute('aria-expanded', 'false');
  el.langList.removeAttribute('aria-activedescendant');
  if (returnFocus) el.langBtn.focus();
}

async function chooseLang(code) {
  closeLangList();
  if (code === lang) return;
  if (s) s.settings = { ...s.settings, lang: code };
  request({ type: 'popup:settings', patch: { lang: code } }).catch(() => {});
  await setLanguage(code);
}

el.langBtn.addEventListener('click', () => (el.langList.hidden ? openLangList() : closeLangList()));
el.langBtn.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    openLangList();
  }
});
el.langList.addEventListener('keydown', (e) => {
  const keys = {
    ArrowDown: () => setActiveLang(activeLang + 1),
    ArrowUp: () => setActiveLang(activeLang - 1),
    Home: () => setActiveLang(0),
    End: () => setActiveLang(langItems.length - 1),
    Enter: () => chooseLang(langItems[activeLang].dataset.code),
    ' ': () => chooseLang(langItems[activeLang].dataset.code),
    Escape: () => closeLangList(),
  };
  if (e.key === 'Tab') return closeLangList(false);
  if (!keys[e.key]) return;
  e.preventDefault();
  keys[e.key]();
});
el.langList.addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (li) chooseLang(li.dataset.code);
});
el.langList.addEventListener('focusout', (e) => {
  if (!el.langList.contains(e.relatedTarget) && e.relatedTarget !== el.langBtn) closeLangList(false);
});

// ---------- page actions ----------

el.reload.addEventListener('click', async () => {
  await chrome.tabs.reload(tabId).catch(() => {});
  window.close();
});

// The site is already in host_permissions; the user withheld it ("On click" or specific sites).
// Asking for it again adds no permission. The request must run directly in the click.
function originPattern() {
  try {
    const u = new URL(tabUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin + '/*';
  } catch {
    /* ignore */
  }
  return `*://${s.host}/*`;
}

el.allow.addEventListener('click', async () => {
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: [originPattern()] });
  } catch {
    /* ignore */
  }
  // The browser prompt may close the popup; the grant still applies the next time it opens.
  if (granted) await refresh();
});

el.editKeys.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// While the popup is open: frame reports, volume changes from shortcuts, navigation to another site,
// and a page that finished loading after the popup said it was unavailable.
chrome.storage.session.onChanged.addListener((changes) => {
  const next = changes['t' + tabId]?.newValue;
  if (!next || !s) return;
  if (s.page !== 'ok' || next.host !== s.host || Boolean(next.stale) !== Boolean(s.stale)) {
    refresh();
    return;
  }
  s = { ...s, frames: next.frames };
  if (!inflight && pending === null) s.gain = next.gain;
  render();
});
