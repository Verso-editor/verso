'use strict';
// The table of shortcuts (static/keys.js): what was pressed, what the user chose, what may be chosen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('node:vm');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'static', 'keys.js'), 'utf8');

function start({ stored, desktop = false } = {}) {
  const box = new Map(stored === undefined ? [] : [['verso.keys', stored]]), told = [];
  const window = { addEventListener() {}, dispatchEvent: e => told.push(e.type), ...(desktop ? { desktop: {} } : {}) };
  vm.runInNewContext(CODE, { window, navigator: { platform: 'Linux' }, CustomEvent: class { constructor(type) { this.type = type; } },
    localStorage: { getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: k => box.delete(k) } });
  const K = window.VersoKeys;
  K.add('bold', { label: 'Bold', keys: 'Ctrl+B' }); K.add('link', { label: 'Link', keys: 'Ctrl+K' });
  K.add('insert', { label: 'Insert', keys: 'Ctrl+/' }); K.add('search', { label: 'Search' });
  K.add('view', { label: 'Write', keys: 'Ctrl+1' }); K.add('side', { label: 'Sidebar', keys: 'Ctrl+\\' });
  K.add('del', { label: 'To the bin', keys: 'Delete', bare: true }); K.add('undo', { label: 'Undo', keys: 'Ctrl+Z', fixed: true });
  return { K, box, told };
}
const plain = x => JSON.parse(JSON.stringify(x));
const ev = (key, mods = '', code = '', alt = false) => ({ key, code, ctrlKey: mods.includes('c'), shiftKey: mods.includes('s'), altKey: mods.includes('a'), metaKey: mods.includes('m'), getModifierState: () => alt });

test('a key is known by its letter; by its place where the keyboard has other letters', () => {
  const { K } = start();
  assert.ok(K.hit('bold', ev('b', 'c', 'KeyB')) && K.hit('bold', ev('B', 'c')) && K.hit('bold', ev('b', 'm')));
  assert.ok(K.hit('bold', ev('и', 'c', 'KeyB')), 'Cyrillic');
  assert.ok(!K.hit('bold', ev('n', 'c', 'KeyB')), 'Dvorak: the letter counts, not its place');
  assert.ok(!K.hit('bold', ev('b')) && !K.hit('bold', ev('b', 'cs')) && !K.hit('bold', ev('b', 'ca')));
  assert.ok(K.hit('insert', ev('/', 'cs', 'Digit7')), 'German: / is Shift+7');
  assert.ok(K.hit('view', ev('&', 'c', 'Digit1')), 'AZERTY: 1 without Shift is &');
  assert.ok(K.hit('side', ev('\\', 'c', 'Backslash')) && K.hit('side', ev('#', 'c', 'Backslash')));
  assert.ok(!K.hit('bold', ev('b', 'ca', 'KeyB', true)), 'AltGr types a sign');
  assert.ok(!K.hit('search', ev('Control', 'c')) && !K.hit('nothing', ev('b', 'c')));
  assert.equal(K.names(ev(' ', 'c'))[0], 'Ctrl+Space');
});

test('a chosen shortcut works instead of the old one, is kept, and can be put back', () => {
  const { K, box, told } = start();
  K.set('bold', 'Ctrl+Shift+Y');
  assert.ok(K.hit('bold', ev('Y', 'cs')) && !K.hit('bold', ev('b', 'c')));
  assert.deepEqual(told, ['verso:keys']);
  assert.ok(start({ stored: box.get('verso.keys') }).K.hit('bold', ev('Y', 'cs')));
  assert.equal(K.text('Bold (Ctrl+B)'), 'Bold (Ctrl+Shift+Y)');
  assert.equal(K.text('Undo (Ctrl+Z), F2, Ctrl+K'), 'Undo (Ctrl+Z), F2, Ctrl+K');
  K.set('bold', '');
  assert.ok(!K.hit('bold', ev('b', 'c')));
  assert.equal(K.text('Bold (Ctrl+B)'), 'Bold');
  K.set('bold', null);
  assert.ok(K.hit('bold', ev('b', 'c')) && !K.anyChosen() && !box.has('verso.keys'));
});

test('one shortcut does one thing: the other loses it, and gets it back when it is free again', () => {
  const { K } = start();
  assert.deepEqual(plain(K.check('bold', 'Ctrl+K')), { taken: ['link'] });
  K.set('bold', 'Ctrl+K');
  assert.ok(K.hit('bold', ev('k', 'c')) && !K.hit('link', ev('k', 'c')));
  assert.equal(K.keys('link'), '');
  K.set('search', 'Ctrl+K');
  assert.deepEqual([K.keys('bold'), K.keys('link'), K.keys('search')], ['', '', 'Ctrl+K']);
  K.set('link', null);
  assert.deepEqual([K.keys('link'), K.keys('search')], ['Ctrl+K', '']);
  K.reset();
  assert.deepEqual([K.keys('bold'), K.keys('link'), K.keys('search')], ['Ctrl+B', 'Ctrl+K', '']);
});

test('refused: keys that type, keys that are for something fixed, and what the browser keeps', () => {
  const { K } = start(), web = k => plain(K.check('bold', k)), app = start({ desktop: true }).K;
  for (const k of ['B', 'Shift+B', 'Enter', 'Delete', '?', 'Shift+?']) assert.match(web(k).why, /for typing/, k);
  assert.match(web('Ctrl+Z').why, /Undo/);
  assert.match(web('Ctrl+T').why, /browser/);
  assert.deepEqual(plain(app.check('bold', 'Ctrl+T')), { ok: true });
  for (const k of ['F4', 'Shift+F4', 'Alt+B', 'Ctrl++', 'Ctrl+Alt+ArrowUp']) assert.deepEqual(web(k), { ok: true }, k);
  assert.deepEqual(plain(K.check('del', 'Backspace')), { ok: true });
  K.set('undo', 'Ctrl+J');
  assert.equal(K.keys('undo'), 'Ctrl+Z');
});

test('help about keys that belong to something else is left alone (review 2026-12-23: the AI prompt has its own Ctrl+Enter)', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('extensions/ai/ai.js'), /aiPromptInput'\)\.dataset\.ownKeys = /);
  assert.match(read('static/app.js'), /'ownKeys' in o\.dataset/);
  for (const k of ['Ctrl+Shift++', 'Ctrl+Shift+_']) assert.ok(read('static/app.js').includes(`['${k}'`), `${k} zooms in Read`);
});

test('damaged settings: the shortcuts Verso comes with', () => {
  for (const stored of ['{', 'null', '[]', '7', '{"bold":7,"undo":"Ctrl+J"}']) {
    const { K } = start({ stored });
    assert.deepEqual([K.keys('bold'), K.keys('undo')], ['Ctrl+B', 'Ctrl+Z'], stored);
  }
  const { K, box } = start({ stored: '{"not here now":"Ctrl+J"}' });
  K.set('bold', 'Ctrl+G');
  assert.deepEqual(JSON.parse(box.get('verso.keys')), { 'not here now': 'Ctrl+J', bold: 'Ctrl+G' });
});
