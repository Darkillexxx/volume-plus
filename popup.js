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
  ['pt_BR', 'Português'],
  ['ro', 'Română'],
  ['ru', 'Русский'],
  ['sr', 'Srpski'],
  ['sv', 'Svenska'],
  ['tr', 'Türkçe'],
  ['uk', 'Українська'],
  ['zh_CN', '中文'],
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
  stale: $('#stale'),
  reload: $('#reload'),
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

const locale = () => lang.replace('_', '-');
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
  for (const b of el.presets.children) b.textContent = fmtNumber(Number(b.dataset.v));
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

const colorFor = (g) => (g > 3 ? 'var(--danger)' : g > 1 ? 'var(--hot)' : 'var(--accent)');

function renderGain(gain) {
  const pct = Math.round(gain * 100);
  el.value.textContent = fmtPercent(gain);
  el.slider.value = String(pct);
  el.slider.setAttribute('aria-valuetext', fmtPercent(gain));
  el.slider.style.setProperty('--p', (pct / 600) * 100 + '%');
  document.documentElement.style.setProperty('--c', colorFor(gain));
  for (const b of el.presets.children) b.setAttribute('aria-pressed', String(Number(b.dataset.v) === pct));
}

function renderWarnings() {
  const active = s?.page === 'ok' && s.enabled && s.gain !== 1;
  const frames = Object.values((active && s.frames) || {});
  const msgs = [];
  if (frames.some((f) => f.needsGesture)) msgs.push(t('warnGesture'));
  if (frames.some((f) => f.blocked > 0)) msgs.push(t('warnCors'));
  // In a tab opened before an update the previous engine owns the elements; the hint above explains it.
  if (frames.some((f) => f.failed > 0) && !s.stale) msgs.push(t('warnTaken'));
  el.warn.hidden = msgs.length === 0;
  el.warn.replaceChildren(
    ...msgs.map((m) => {
      const p = document.createElement('p');
      p.textContent = m;
      return p;
    })
  );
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

  el.volume.hidden = !ok;
  el.volume.classList.toggle('off', !active);
  for (const c of [el.slider, el.reset, ...el.presets.children]) c.disabled = !active;
  if (!(inflight || pending !== null)) renderGain(ok ? s.gain : 1);

  el.remember.checked = Boolean(s.remembered);
  el.remember.disabled = !ok;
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

// Requests are sent strictly in order so quick toggles never get mixed up.
let chain = Promise.resolve();
function request(msg) {
  const run = chain.then(() => chrome.runtime.sendMessage(msg));
  chain = run.catch(() => {});
  return run;
}

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const tabId = tab?.id;

async function fetchState() {
  try {
    const res = tabId != null ? await request({ type: 'popup:get', tabId }) : null;
    if (res && !res.error) return res;
  } catch {
    /* ignore */
  }
  const { settings } = await chrome.storage.local.get('settings');
  return {
    page: 'unavailable',
    host: '',
    settings: { limiter: true, osd: true, mode: 'all', lang: null, ...settings },
  };
}

// Items align to the interface side (text-align: start on the list),
// while each name is isolated and written in its own direction.
for (const [code, name] of LANGS) {
  const li = document.createElement('li');
  li.id = 'lang-' + code;
  li.setAttribute('role', 'option');
  li.dataset.code = code;
  const span = document.createElement('bdi');
  span.lang = code.replace('_', '-');
  span.textContent = name;
  li.append(span);
  el.langList.append(li);
}

s = await fetchState();
await setLanguage(s.settings.lang || DEFAULT_LANG);
document.body.classList.remove('loading');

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

el.slider.addEventListener('input', () => {
  let pct = Number(el.slider.value);
  if (Math.abs(pct - 100) <= 5) pct = 100; // slight snap to 100%
  setGain(pct / 100);
});
el.presets.addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.v;
  if (v) setGain(Number(v) / 100);
});
el.reset.addEventListener('click', () => setGain(1));

// The wheel changes volume only over the volume block. Over the settings it scrolls.
el.volume.addEventListener(
  'wheel',
  (e) => {
    if (el.slider.disabled) return;
    e.preventDefault();
    setGain((Number(el.slider.value) + (e.deltaY < 0 ? 10 : -10)) / 100);
  },
  { passive: false }
);

// ---------- site and settings ----------

let siteTicket = 0;
el.siteToggle.addEventListener('change', async () => {
  const on = el.siteToggle.checked;
  const my = ++siteTicket;
  s = { ...s, enabled: on };
  render();
  const res = await request({ type: 'popup:site', tabId, on }).catch(() => null);
  if (my === siteTicket && res && !res.error) {
    s = res;
    render();
  }
});

el.remember.addEventListener('change', () => {
  request({ type: 'popup:remember', tabId, on: el.remember.checked }).catch(() => {});
});

el.mode.addEventListener('change', async () => {
  await request({ type: 'popup:settings', patch: { mode: el.mode.value } }).catch(() => {});
  s = await fetchState();
  render();
});

el.limiter.addEventListener('change', () => {
  request({ type: 'popup:settings', patch: { limiter: el.limiter.checked } }).catch(() => {});
});

el.osd.addEventListener('change', () => {
  request({ type: 'popup:settings', patch: { osd: el.osd.checked } }).catch(() => {});
});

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

el.reload.addEventListener('click', async () => {
  await chrome.tabs.reload(tabId).catch(() => {});
  window.close();
});

el.editKeys.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// While the popup is open: frame reports, volume changes from shortcuts, navigation to another site.
chrome.storage.session.onChanged.addListener(async (changes) => {
  const next = changes['t' + tabId]?.newValue;
  if (!next || !s) return;
  if (s.page === 'ok' && next.host !== s.host) {
    s = await fetchState();
  } else {
    s = { ...s, frames: next.frames };
    if (!inflight && pending === null) s.gain = next.gain;
  }
  render();
});
