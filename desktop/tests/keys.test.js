'use strict';
// The keyboard in the real app: the page list, the lines of the text, and shortcuts of your own.
const { test } = require('node:test');
const assert = require('node:assert');
const { launch } = require('./driver');

const row = 'document.activeElement.dataset.row';
const names = 'VersoApp.state.docs.map(d => d.name).sort()';
const picked = '[...VersoApp.state.selected].sort()';
const at = (app, key) => app.eval(`(document.querySelector('#docList li[data-row="${key}"]').focus(), ${row})`);

test('the page list', { timeout: 120000 }, async t => {
  const app = await launch({ docs: { A: 'title: A\n', B: 'title: B\n', C: 'title: C\n', D: 'title: D\n', In: 'title: In\n' }, groups: { groups: ['Box'], docs: { In: 'Box' } } });
  try {
    await app.eval('(localStorage.setItem("verso.sort", "name"), location.reload())').catch(() => {});
    await app.until('window.VersoApp && VersoApp.state.docs.length === 5 && document.querySelector("#docList li[data-row]")');
    await app.eval('VersoApp.openDoc("A")');

    await t.test('arrows, Enter, and folding a folder', async () => {
      await at(app, 'g:Box');
      const steps = [];
      for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'Home', 'End']) { await app.key(k); steps.push(await app.eval(row)); }
      assert.deepStrictEqual(steps, ['n:In', 'n:A', 'n:B', 'g:Box', 'n:D']);
      await app.key('Enter');
      await app.until('VersoApp.state.current === "D"');
      assert.strictEqual(await app.eval(row), 'n:D', 'the list is drawn anew and the row keeps the keyboard');
      await at(app, 'n:In');
      await app.key('ArrowLeft'); assert.strictEqual(await app.eval(row), 'g:Box');
      await app.key('ArrowLeft'); assert.strictEqual(await app.eval('!!document.querySelector(\'[data-row="n:In"]\')'), false);
      assert.strictEqual(await app.eval(row), 'g:Box');
      await app.key('ArrowRight'); await app.key('ArrowRight'); assert.strictEqual(await app.eval(row), 'n:In');
      assert.strictEqual(await app.eval('document.querySelectorAll(\'#docList [tabindex="0"]\').length'), 1, 'Tab stops once in the list');
      await at(app, 'n:D'); await app.key('Enter');
      assert.strictEqual(await app.eval('document.activeElement.id'), 'src', 'Enter on the open page: go and write');
    });

    await t.test('Shift + arrows select a run and let go again; Space, Ctrl+A, Esc', async () => {
      await at(app, 'n:A');
      await app.key('ArrowDown', { shift: true }); await app.key('ArrowDown', { shift: true });
      assert.deepStrictEqual(await app.eval(picked), ['A', 'B', 'C']);
      await app.key('ArrowUp', { shift: true });
      assert.deepStrictEqual(await app.eval(picked), ['A', 'B']);
      await app.key('ArrowUp', { shift: true }); await app.key('ArrowUp', { shift: true });
      assert.deepStrictEqual(await app.eval(picked), ['A', 'In'], 'over the folder, to the other side of where it began');
      await app.key('Escape'); assert.deepStrictEqual(await app.eval(picked), []);
      await at(app, 'n:B'); await app.key(' '); await app.key('ArrowDown'); await app.key('ArrowDown', { shift: true });
      assert.deepStrictEqual(await app.eval(picked), ['B', 'C', 'D']);
      await app.key('a', { ctrl: true }); assert.strictEqual(await app.eval('VersoApp.state.selected.size'), 5);
      await app.key('Escape'); assert.strictEqual(await app.eval('VersoApp.state.selecting'), false);
    });

    await t.test('Del: one page at once, several after a second Del, Ctrl+Z brings them back; in the text it only deletes text', async () => {
      await at(app, 'n:B'); await app.key('Delete');
      await app.until('VersoApp.state.docs.length === 4');
      await app.until(`${row} === "n:C"`);
      await app.key('z', { ctrl: true });
      await app.until('VersoApp.state.docs.length === 5');
      await at(app, 'n:B'); await app.key('ArrowDown', { shift: true });
      await app.key('Delete');
      assert.match(await app.eval('document.getElementById("toast").textContent'), /Press Del again to move 2 pages/);
      assert.strictEqual(await app.eval('VersoApp.state.docs.length'), 5);
      await app.key('Delete');
      await app.until('VersoApp.state.docs.length === 3');
      assert.deepStrictEqual(await app.eval(names), ['A', 'D', 'In']);
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until('VersoApp.state.docs.length === 5');
      await app.eval('(VersoApp.src.focus(), VersoApp.src.setSelectionRange(0, 0))'); await app.key('Delete');
      assert.strictEqual(await app.eval('VersoApp.state.docs.length'), 5);
      await app.key('z', { ctrl: true });
    });

    await t.test('Del on a folder asks first', async () => {
      await at(app, 'g:Box'); await app.key('Delete');
      await app.until('!document.getElementById("ctxMenu").hidden');
      assert.match(await app.eval('document.getElementById("ctxMenu").innerText'), /Keep what is in it[^]*Delete what is in it too/);
      await app.key('Escape');
      assert.deepStrictEqual(await app.eval('VersoApp.state.groups'), ['Box']);
    });

    await t.test('F2 renames the row you are on, not the open page; the row keeps the keyboard', async () => {
      await at(app, 'n:C'); await app.key('F2');
      await app.until('document.activeElement.matches(".dname-edit")');
      await app.type('Cc'); await app.key('Enter');
      await app.until('VersoApp.state.docs.some(d => d.name === "Cc")');
      await app.until(`${row} === "n:Cc"`);
      await at(app, 'g:Box'); await app.key('F2');
      await app.until('document.activeElement.matches(".gname-edit")'); await app.key('Escape');
      await app.eval('VersoApp.src.focus()'); await app.key('F2');
      assert.strictEqual(await app.eval('document.activeElement.id'), 'docName');
      await app.key('Escape');
    });
    await t.test('a folder name that is taken: the folder keeps the keyboard, so Del can not hit a page (review 2026-12-23)', async () => {
      await app.eval('VersoApp.jpost("/api/groups", { action: "create", name: "Taken" }).then(() => VersoApp.loadList())');
      await at(app, 'g:Box'); await app.key('F2');
      await app.until('document.activeElement.matches(".gname-edit")');
      await app.type('Taken'); await app.key('Enter');
      await app.until('/already a folder/.test(document.getElementById("toast").textContent) && !document.querySelector(".gname-edit")');
      assert.strictEqual(await app.eval(row), 'g:Box');
      await app.key('F2'); await app.until('document.activeElement.matches(".gname-edit")');
      await app.type('Crate'); await app.key('Enter');
      await app.until(`${row} === "g:Crate"`);
    });
  } finally { await app.close(); }
});

test('lines, and shortcuts of your own', { timeout: 120000 }, async t => {
  const app = await launch({ docs: { L: 'one\n[ ] two\n- [x] three\nfour' } });
  const text = () => app.eval('VersoApp.src.value'), caret = (a, b = a) => app.eval(`(VersoApp.src.focus(), VersoApp.src.setSelectionRange(${a}, ${b}))`);
  const label = id => app.eval(`document.querySelector('#keysList [data-id="${id}"]').textContent`), pick = id => app.eval(`document.querySelector('#keysList [data-id="${id}"]').click()`);
  try {
    await t.test('Alt + arrows move lines, Ctrl+Enter ticks', async () => {
      await caret(1);
      await app.key('ArrowUp', { alt: true }); assert.match(await text(), /^one\n/);
      await app.key('ArrowDown', { alt: true });
      assert.strictEqual(await text(), '[ ] two\none\n- [x] three\nfour');
      assert.strictEqual(await app.eval('VersoApp.src.selectionStart'), 9);
      await app.key('z', { ctrl: true }); assert.strictEqual(await text(), 'one\n[ ] two\n- [x] three\nfour', 'one step back');
      await caret(5, 14); await app.key('ArrowDown', { alt: true });
      assert.strictEqual(await text(), 'one\nfour\n[ ] two\n- [x] three');
      await app.key('ArrowDown', { alt: true }); assert.strictEqual(await text(), 'one\nfour\n[ ] two\n- [x] three');
      await app.key('Enter', { ctrl: true }); assert.strictEqual(await text(), 'one\nfour\n[x] two\n- [x] three');
      await app.key('Enter', { ctrl: true }); assert.strictEqual(await text(), 'one\nfour\n[ ] two\n- [ ] three');
      await caret(0); await app.key('Enter', { ctrl: true }); assert.match(await text(), /^one\nfour/);
      assert.match(await app.eval('document.getElementById("toast").textContent'), /no to-do on this line/);
    });

    await t.test('a moved or ticked line does not open the suggestions (review 2026-12-23)', async () => {
      await app.eval('VersoApp.newDoc("S", "milkshake\\nx\\n[ ] milk\\ny")');
      const closed = () => app.eval('document.getElementById("suggest").hidden');
      await caret(12); await app.key('ArrowUp', { alt: true });
      await caret(12); await app.key('ArrowDown', { alt: true }); assert.ok(await closed(), 'after a move');
      await app.eval('(VersoApp.src.value = "milkshake\\nx\\n[ ] milk", 0)'); await caret(14); await app.key('Enter', { ctrl: true }); assert.ok(await closed(), 'after a tick');
      await app.eval('VersoApp.openDoc("L")');
      await app.until('VersoApp.state.current === "L"');
    });

    await t.test('Preferences > Shortcuts: choose, take one over, put back', async () => {
      await app.key(',', { ctrl: true });
      await app.eval('document.getElementById("keysBtn").click()');
      await app.until('document.querySelector("#keysList .key-row")');
      await pick('bold'); await app.key('k'); assert.match(await app.eval('document.getElementById("keysList").textContent'), /for typing/);
      await app.key('k', { ctrl: true }); assert.match(await app.eval('document.querySelector("#keysList [role=alert]").textContent'), /Ctrl\+K belongs to “Link”/);
      assert.strictEqual(await app.eval('VersoKeys.keys("bold")'), 'Ctrl+B', 'nothing before the yes');
      await app.eval('document.querySelector("#keysList [role=alert] button").click()');
      assert.deepStrictEqual([await label('bold'), await label('link')], ['Ctrl+K', 'None']);
      await pick('focus'); await app.key('g', { ctrl: true, alt: true }); assert.strictEqual(await label('focus'), 'Ctrl+Alt+G');
      await pick('search'); await app.key('q', { ctrl: true }); assert.match(await app.eval('document.querySelector("#keysList [role=alert]").textContent'), /closes Verso/);
      await app.key('Escape'); assert.strictEqual(await app.eval('document.getElementById("keysModal").hidden'), false, 'Esc stops only the asking');
      await app.key('Escape'); assert.strictEqual(await app.eval('document.getElementById("keysModal").hidden'), true);
      await caret(0, 3); await app.key('k', { ctrl: true }); assert.match(await text(), /^\*one\*/);
      await app.key('b', { ctrl: true }); assert.match(await text(), /^\*one\*/);
      await app.key('g', { ctrl: true, alt: true }); assert.ok(await app.eval('document.documentElement.classList.contains("dt-focus")'));
      assert.match(await app.eval('document.querySelector(".dt-focus-exit").textContent'), /Ctrl\+Alt\+G/);
      await app.key('g', { ctrl: true, alt: true });
      const menu = await app.eval('desktop.menuItems()'), all = menu.flatMap(m => m.sub || []);
      assert.strictEqual(all.find(i => i.label === 'Focus mode').keys, 'Ctrl+Alt+G', 'the menu says so too');
      assert.match(await app.eval('document.querySelector("#toolbar [data-wrap=\\"*\\"]").title'), /Ctrl\+K/);
      await app.eval('VersoKeys.reset()');
      await app.key('b', { ctrl: true }); assert.match(await text(), /^one/);
      assert.match(await app.eval('document.querySelector("#toolbar [data-wrap=\\"*\\"]").title'), /Ctrl\+B/);
    });
  } finally { await app.close(); }
});
