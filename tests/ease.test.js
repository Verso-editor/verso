'use strict';
// What a newcomer runs into: found by the usability check of 2026-12-23. Each test failed on 2.9.1.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LOOKS = [['notebook', 'static/app.css'], ['manuscript', 'extensions/manuscript/app.css'], ['letterpress', 'extensions/letterpress/app.css']];
const SHEETS = ['static/app.css', 'static/mobile.css', 'static/signin/signin.css', 'desktop/renderer/desktop.css', ...fs.readdirSync(path.join(ROOT, 'extensions')).flatMap(d => fs.readdirSync(path.join(ROOT, 'extensions', d)).filter(f => f.endsWith('.css') && f !== 'doc.css').map(f => `extensions/${d}/${f}`))];

test('small grey text in menus and windows can be read, in every look (regression 2026-12-23: shortcuts and hints were 2.7 to 1)', () => {
  const rgb = h => h.slice(1).match(/../g).map(v => parseInt(v, 16));
  const mix = (a, b, share) => a.map((v, i) => v * share + b[i] * (1 - share));
  const lum = c => c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const quiet = +/--quiet: (\.\d+);/.exec(read('static/app.css'))?.[1];
  assert.ok(quiet, 'one strength for all of it: --quiet in app.css');
  for (const [look, file] of LOOKS) for (const dark of ['', '[data-dark="1"]']) {
    const css = read(file), i = css.indexOf(`html[data-theme="${look}"]${dark} {`), rule = css.slice(i, css.indexOf('}', i));
    const [bg, fg] = ['menu-bg', 'menu-fg'].map(n => rgb(new RegExp(`--${n}: (#[0-9a-f]{6});`).exec(rule)[1]));
    for (const [where, under] of [['a menu', bg], ['the row you are on', mix(fg, bg, .15)]]) {
      const c = contrast(mix(fg, under, quiet), under);
      assert.ok(c >= 4.5, `${look}${dark}, ${where}: ${c.toFixed(2)}`);
    }
  }
  // no text has a fainter strength of its own. Left out: what can't be used now, and what is a picture, not text
  const PICTURES = /:disabled|\bsvg\b|\.help-i|::before|::after|\.palette \.pi|\.sg-icon|\.voice-dot|\.busy|\.dt-focus/;
  const faint = SHEETS.flatMap(f => [...read(f).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel, body]) => { const o = /(?:^|[;\s])opacity: ([\d.]+)/.exec(body); return o && +o[1] >= .2 && +o[1] < quiet && !PICTURES.test(sel); }).map(m => `${f}: ${m[1].trim()}`));
  assert.deepEqual(faint, []);
});

test('the same thing has one name: pages, the Bin (regression 2026-12-23: "documents", "moved to trash")', () => {
  const app = read('static/app.js'), index = read('static/index.html');
  for (const w of ['No documents yet', 'moved to trash', 'Link to another document', '§Document name§', '§Document title§']) assert.ok(!app.includes(w), w);
  for (const w of ['Documents use this look', 'aria-label="Document source"']) assert.ok(!index.includes(w), w);
});

test('someone who may only read is not offered a new note in their empty list (it would do nothing)', () => {
  assert.match(read('static/app.js'), /className: 'pbtn primary new-first'/);
  assert.match(read('static/signin/signin.css'), /html\.no-write :is\([^)]*\.new-first[^)]*\) \{ display: none; \}/);
});

test('an empty folder does not ask for a right-click or a drag, which a phone does not have (regression 2026-12-23)', () => {
  const app = read('static/app.js'), at = app.indexOf("className: 'folder-empty'");
  assert.ok(at > 0);
  assert.doesNotMatch(app.slice(at, app.indexOf('\n', at)), /right-click|drag/i);
  assert.match(app, /classList\.contains\('phone'\) \? 'Tick the pages' : 'Tick pages, or Shift\+click/);
});

test('the account button and locked pages have a drawn icon, not an emoji (regression 2026-12-23)', () => {
  for (const f of ['static/app.js', 'static/signin/signin.js']) assert.ok(!read(f).includes('🔒'), f);
  assert.match(read('static/icons.js'), /\n    person: '/);
});

test('web app: the menu bar is hidden until it is chosen in View, before the page is drawn; the desktop app keeps its own', () => {
  const vm = require('node:vm'), classes = (protocol, stored) => {
    const seen = new Set(), store = { 'verso.migrated': '1', ...stored };
    const root = { dataset: {}, classList: { add: c => seen.add(c) } };
    vm.runInNewContext(read('static/theme-boot.js'), { location: { protocol }, document: { documentElement: root, getElementById: () => null },
      window: { matchMedia: () => ({ matches: false }) }, localStorage: { getItem: k => store[k] ?? null, setItem() {}, length: 0, key() {} } });
    return seen;
  };
  assert.ok(classes('https:', {}).has('hide-menubar'));
  assert.ok(!classes('https:', { 'verso.menubar': '1' }).has('hide-menubar'));
  assert.ok(!classes('https:', { 'verso.menubar': '1', 'verso.hidden': '["menubar"]' }).has('hide-menubar'), 'hidden once in an older version, chosen now');
  assert.ok(!classes('verso:', {}).has('hide-menubar'));
  assert.ok(classes('verso:', { 'verso.hidden': '["menubar"]' }).has('hide-menubar'));
});

test('phone: pages in a folder are set in, and Select has room for its tick boxes (regression 2026-12-23: one padding for every row wiped both out)', () => {
  const rules = [...read('static/mobile.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /\.doclist li/.test(m[1]));
  assert.ok(rules.length);
  for (const [, sel, body] of rules) assert.doesNotMatch(body, /(^|[;\s])padding(-left|-inline)?:/, sel.trim());
});

test('phone: what a finger has to hit is 44 px high (regression 2026-12-23: 32 px account button, 18 px folder buttons)', () => {
  const css = read('static/mobile.css');
  for (const sel of ['.gacts button', '.gtoggle', '.docname', '.round-btn']) {
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].includes('html.phone') && m[1].includes(sel)).map(m => m[2]).join(' ');
    assert.match(rule, /(?:min-)?height: 44px/, sel);
  }
});
