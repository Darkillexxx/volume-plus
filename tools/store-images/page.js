// Lays out one store image: page.html?shot=<name>. render.mjs loads it once per image.
// The popups are the real popup.html in iframes, with the fake chrome API from popup-stub.js,
// so the images always show the popup as it currently looks. Captions are in English; the third
// screenshot shows the English and German popups side by side. The background shows the names of all
// 20 interface languages, faded behind the caption.
//
// Every caption must stay true: the listing's limitations apply to the images too
// (for example, not every player can be boosted, so no caption says "any").

const SHOTS = {
  'screenshot-1': {
    width: 1280,
    height: 800,
    pad: 96,
    brand: 44,
    title: 'Make quiet pages<br>louder, up to 600%',
    titleSize: 56,
    text: 'Boost videos, streams and songs right in the page.<br>Fullscreen and Alt+Tab keep working as usual.',
    textSize: 21,
    textWidth: 600,
    bullets: ['Slider, presets and keyboard shortcuts', 'Limiter against distortion', 'On-screen level for shortcuts, also in fullscreen'],
    popups: [{ scale: 1.5, gain: 2.5 }],
  },
  'screenshot-2': {
    width: 1280,
    height: 800,
    pad: 96,
    brand: 44,
    title: 'Your rules,<br>site by site',
    titleSize: 56,
    text:
      'Turn the boost off where you don’t need it, or keep it only on the sites you choose. ' +
      'Switch on “Remember for this site” and the site gets its level back next time.',
    textSize: 21,
    textWidth: 560,
    popups: [{ scale: 1.15, gain: 1.5, remembered: true, settingsOpen: true }],
  },
  'screenshot-3': {
    width: 1280,
    height: 800,
    pad: 96,
    brand: 44,
    title: '20<br>languages',
    titleSize: 56,
    text: 'English by default. German and 18 more, including right-to-left Arabic and Hebrew; switch any time in the settings.',
    textSize: 21,
    textWidth: 320,
    gap: 36,
    popups: [
      { scale: 1.15, gain: 2, lang: 'en' },
      { scale: 1.15, gain: 3, lang: 'de' },
    ],
  },
  'promo-small': {
    width: 440,
    height: 280,
    pad: 40,
    brand: 36,
    title: 'Louder pages,<br>up to 600%',
    titleSize: 34,
    text: 'Fullscreen and Alt+Tab keep working.',
    textSize: 15,
    textWidth: 360,
    words: 0.55,
    popups: [],
  },
  'promo-marquee': {
    width: 1400,
    height: 560,
    pad: 110,
    brand: 44,
    title: 'Make quiet pages louder,<br>up to 600%',
    titleSize: 54,
    text: 'No tab capture: fullscreen and Alt+Tab work as usual.<br>Per-site control, limiter and shortcuts.',
    textSize: 20,
    textWidth: 680,
    popups: [{ scale: 1.2, gain: 2.5 }],
  },
};

const HOST = 'radio.example.org'; // a neutral example site: no third-party brand in the images

// Same layout on every run, so a re-render changes only what really changed.
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// All 20 interface languages, each in its own script, as the popup's language list names them.
const LANGUAGE_NAMES = [
  'English', 'العربية', 'Čeština', 'Deutsch', 'Español', 'Français', 'עברית', 'Magyar', 'Italiano', '한국어',
  'Nederlands', 'Polski', 'Português', 'Română', 'Русский', 'Srpski', 'Svenska', 'Türkçe', 'Українська', '中文',
];

// Language names scattered loosely behind the content: every language appears, none twice in a row,
// a few sizes and opacities for depth, and enough space between them that they read as texture.
function drawWords(box, width, height, scale = 1) {
  const rnd = random(20261219);
  const order = [];
  const deal = () => {
    const deck = [...LANGUAGE_NAMES];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    if (order.length && deck[0] === order[order.length - 1]) deck.push(deck.shift());
    order.push(...deck);
  };
  const sizes = [20, 24, 30, 40, 54];
  let i = 0;
  let row = 0;
  for (let y = 14 * scale; y < height; y += 74 * scale, row++) {
    let x = (row % 2 ? -70 : -10) * scale - rnd() * 60 * scale;
    while (x < width) {
      if (i >= order.length) deal();
      const word = order[i++];
      const size = sizes[Math.floor(rnd() * sizes.length)] * scale;
      const span = document.createElement('span');
      span.textContent = word;
      if (/[\u0590-\u06ff]/.test(word)) span.dir = 'rtl';
      span.style.fontSize = size + 'px';
      // Bigger words are fainter, so no single word stands out.
      span.style.opacity = (0.10 - (size / scale - 20) * 0.0013 + rnd() * 0.02).toFixed(3);
      span.style.left = x + 'px';
      span.style.top = y + (rnd() - 0.5) * 22 * scale + 'px';
      box.append(span);
      x += span.offsetWidth + (56 + rnd() * 70) * scale;
    }
  }
}

function el(tag, attrs = {}, html) {
  const n = document.createElement(tag);
  Object.assign(n, attrs);
  if (html !== undefined) n.innerHTML = html;
  return n;
}

function buildText(spec) {
  const small = spec.width < 600;
  const box = el('div', { className: 'text' });
  box.style.width = spec.textWidth + 'px';
  const brand = el('div', { className: 'brand' });
  brand.style.fontSize = Math.round(spec.brand * 0.48) + 'px';
  brand.style.marginBottom = (small ? 22 : 36) + 'px';
  // icon-128.png has 16 px of store padding around 96 px of artwork; the caption shows the artwork only.
  const icon = el('span', { className: 'icon' });
  icon.style.width = icon.style.height = spec.brand + 'px';
  const img = el('img', { src: '/icons/icon-128.png', alt: '' });
  img.style.width = img.style.height = (spec.brand * 128) / 96 + 'px';
  img.style.margin = (-spec.brand * 16) / 96 + 'px';
  icon.append(img);
  brand.append(icon, el('span', {}, 'Volume Plus'));
  const h1 = el('h1', {}, spec.title);
  h1.style.fontSize = spec.titleSize + 'px';
  const p = el('p', {}, spec.text);
  p.style.fontSize = spec.textSize + 'px';
  p.style.marginTop = (small ? 14 : 22) + 'px';
  box.append(brand, h1, p);
  if (spec.bullets) {
    const ul = el('ul');
    ul.style.fontSize = Math.round(spec.textSize * 0.9) + 'px';
    ul.style.marginTop = '26px';
    ul.style.display = 'grid';
    ul.style.gap = '10px';
    for (const b of spec.bullets) ul.append(el('li', {}, b));
    box.append(ul);
  }
  return box;
}

function popupUrl(p) {
  const q = new URLSearchParams({ host: HOST, gain: String(p.gain), lang: p.lang || 'en' });
  if (p.remembered) q.set('remembered', '1');
  return '/popup.html?' + q;
}

// Resolves once the popup has rendered its real state (popup.js removes body.loading then).
async function loadPopup(frame, iframe, p) {
  await new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
  const doc = iframe.contentDocument;
  for (let i = 0; i < 200 && doc.body.classList.contains('loading'); i++) await new Promise((r) => setTimeout(r, 25));
  if (doc.body.classList.contains('loading')) throw new Error('the popup never finished loading');
  await doc.fonts.ready;
  if (p.settingsOpen) doc.querySelector('#settings').open = true;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const h = Math.ceil(doc.documentElement.scrollHeight);
  iframe.style.height = h + 'px';
  iframe.style.transform = `scale(${p.scale})`;
  frame.style.width = Math.round(300 * p.scale) + 2 + 'px';
  frame.style.height = Math.round(h * p.scale) + 2 + 'px';
  const visible = (sel) => {
    const n = doc.querySelector(sel);
    return Boolean(n && !n.hidden && n.getClientRects().length);
  };
  // What the popup shows, so render.mjs can refuse an image of a broken or warning popup.
  return {
    lang: doc.documentElement.lang,
    value: doc.querySelector('#value').textContent,
    status: visible('#status') ? doc.querySelector('#status').textContent : '',
    warning: visible('#warn') || visible('#note') || visible('#stale'),
    height: h,
  };
}

async function main() {
  const name = new URLSearchParams(location.search).get('shot');
  const spec = SHOTS[name];
  if (!spec) throw new Error(`unknown shot "${name}"; known: ${Object.keys(SHOTS).join(', ')}`);
  const canvas = document.querySelector('#canvas');
  canvas.style.width = spec.width + 'px';
  canvas.style.height = spec.height + 'px';
  const content = document.querySelector('#content');
  content.style.padding = `0 ${spec.pad}px`;
  drawWords(document.querySelector('#words'), spec.width, spec.height, spec.words || 1);
  content.append(buildText(spec));

  const loads = [];
  if (spec.popups.length) {
    const row = el('div', { className: 'popups' });
    row.style.gap = (spec.gap || 0) + 'px';
    for (const p of spec.popups) {
      const frame = el('div', { className: 'frame' });
      const iframe = el('iframe', { src: popupUrl(p), title: 'Volume Plus popup' });
      frame.append(iframe);
      row.append(frame);
      loads.push(loadPopup(frame, iframe, p));
    }
    content.append(row);
  }
  const popups = await Promise.all(loads);
  await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  const errors = [];
  const inside = (n, what) => {
    const r = n.getBoundingClientRect();
    if (r.top < 8 || r.left < 8 || r.bottom > spec.height - 8 || r.right > spec.width - 8) {
      errors.push(`${what} does not fit in the image`);
    }
  };
  inside(content.querySelector('.text'), 'the caption');
  content.querySelectorAll('.frame').forEach((f, i) => inside(f, `popup ${i + 1}`));
  const text = content.querySelector('.text').getBoundingClientRect();
  const row = content.querySelector('.popups')?.getBoundingClientRect();
  if (row && text.right > row.left - 24) errors.push('the caption runs into the popup');
  popups.forEach((p, i) => {
    if (p.status || p.warning) errors.push(`popup ${i + 1} shows a status or warning: "${p.status}"`);
  });
  return { name, width: spec.width, height: spec.height, popups, errors };
}

window.__result = main().catch((err) => ({ errors: [String(err && err.stack ? err.stack : err)] }));
