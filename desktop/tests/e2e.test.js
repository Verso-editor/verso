'use strict';
// End-to-end: the real app on a virtual display, real key presses, a throwaway library.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { launch, sleep } = require('./driver');

const DOCS = {
  Home: 'title: Home\n\nSee [[Recipes]].\n\n# Plans\n\ntext\n\n## Soon\n\n# Later\n\ncode: bash\n  # not a heading\n',
  Recipes: 'title: Recipes\n\n[[Home]] [[Bread]]\n',
  Bread: 'title: Bread\n\nknead\n',
};
const read = (app, n) => fs.readFileSync(path.join(app.data, 'docs', n + '.verso'), 'utf8');
const caretToEnd = 'VersoApp.src.focus(), VersoApp.src.setSelectionRange(VersoApp.src.value.length, VersoApp.src.value.length)';

test('desktop app end to end', { timeout: 120000 }, async t => {
  const app = await launch({ docs: DOCS, groups: { groups: ['Templates'], docs: {} } });
  try {
    await t.test('starts with the editor, the desktop layer and no errors', async () => {
      assert.ok(await app.eval('!!document.querySelector(".dt-strip") && !!window.Desktop.tool'));
      assert.match(await app.eval('document.title'), / — Verso$/);
    });

    await t.test('opening pages gives each a tab; Ctrl+W closes, Ctrl+Shift+T reopens', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval('VersoApp.openDoc("Recipes")');
      const tabs = await app.eval('Desktop.tabs.tabs');
      assert.ok(tabs.includes('Home') && tabs.includes('Recipes'));
      await app.key('w', { ctrl: true });
      await app.until('!Desktop.tabs.tabs.includes("Recipes")');
      await app.key('t', { ctrl: true, shift: true });
      await app.until('VersoApp.state.current === "Recipes" && Desktop.tabs.tabs.includes("Recipes")');
      await app.key('Tab', { ctrl: true });
      await app.until('VersoApp.state.current !== "Recipes"');
    });

    await t.test('Ctrl+P finds a page by part of its name; no match creates one', async () => {
      await app.key('p', { ctrl: true });
      await app.until('!document.querySelector(".pick-backdrop").hidden');
      await app.type('brd');
      await app.key('Enter');
      await app.until('VersoApp.state.current === "Bread"');
      await app.key('p', { ctrl: true });
      await app.type('fresh idea');
      await app.until('document.querySelector(".pick-item.on")');
      await app.key('ArrowDown');   // past any fuzzy hits to "Create page"
      const label = await app.eval('[...document.querySelectorAll(".pick-item")].pop().textContent');
      assert.match(label, /Create page “fresh idea”/);
      await app.eval('[...document.querySelectorAll(".pick-item")].pop().click()');
      await app.until('VersoApp.state.current === "fresh idea"');
      assert.ok(fs.existsSync(path.join(app.data, 'docs', 'fresh idea.verso')));
    });

    await t.test('the command palette runs commands', async () => {
      await app.key('p', { ctrl: true, shift: true });
      await app.type('write only');
      await app.key('Enter');
      await app.until('document.getElementById("main").classList.contains("view-write")');
      await app.key('2', { ctrl: true });
      await app.until('document.getElementById("main").classList.contains("view-split")');
    });

    await t.test('typing [[ suggests pages and Enter completes the link', async () => {
      await app.eval('VersoApp.openDoc("Bread")');
      await app.eval(caretToEnd);
      await app.key('Enter');
      await app.type('see ');
      await app.key('[');
      await app.key('[');
      await app.until('!document.querySelector(".dt-links").hidden');
      await app.type('rec');
      await app.until('document.querySelector(".dt-links li.on")?.textContent.startsWith("Recipes")');
      await app.key('Enter');
      const v = await app.eval('VersoApp.src.value');
      assert.ok(v.endsWith('see [[Recipes]]'), JSON.stringify(v.slice(-30)));
      assert.ok(await app.eval('document.querySelector(".dt-links").hidden'));
      await app.eval('VersoApp.save()');
      assert.ok(read(app, 'Bread').endsWith('see [[Recipes]]'));
    });

    await t.test('Ctrl+click on a [[link]] in the text opens that page', async () => {
      await app.eval('(() => { const s = VersoApp.src, i = s.value.lastIndexOf("Recipes") + 2; s.focus(); s.setSelectionRange(i, i); s.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true })); })()');
      await app.until('VersoApp.state.current === "Recipes"');
    });

    await t.test('the outline lists headings (not # lines in code) and jumps to them', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.key('o', { ctrl: true, shift: true });
      await app.until('document.querySelectorAll(".dt-h").length');
      const heads = await app.eval('[...document.querySelectorAll(".dt-h")].map(x => x.textContent)');
      assert.deepStrictEqual(heads, ['Home', 'Plans', 'Soon', 'Later']);
      await app.eval('document.querySelectorAll(".dt-h")[3].click()');
      const line = await app.eval('VersoApp.src.value.slice(0, VersoApp.src.selectionStart).split("\\n").length');
      assert.strictEqual(line, 11);
      assert.ok(await app.eval('document.querySelectorAll(".dt-h")[3].classList.contains("on")'));
    });

    await t.test('daily note and templates make pages in the right folder', async () => {
      await app.key('d', { ctrl: true, shift: true });
      // built by hand like templates.js does: toLocaleDateString('en-CA') gives 12/21/2026 on a Node without full ICU (CI)
      const today = (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date());
      await app.until(`VersoApp.state.current === ${JSON.stringify(today)}`);
      await app.until(`VersoApp.state.docs.find(d => d.name === ${JSON.stringify(today)})?.group === "Daily"`);
      fs.writeFileSync(path.join(app.data, 'docs', 'Standup.verso'), 'title: {{title}}\n\nOn {{date}}\n');
      fs.writeFileSync(path.join(app.data, 'groups.json'), JSON.stringify({ groups: ['Templates', 'Daily'], docs: { Standup: 'Templates', [today]: 'Daily' } }));
      await app.until('VersoApp.state.docs.some(d => d.name === "Standup" && d.group === "Templates")');   // live reload picked it up
      await app.key('n', { ctrl: true, shift: true });
      await app.type('standup');
      await app.key('Enter');
      await app.until('VersoApp.state.current === "New Standup"');
      const v = await app.eval('VersoApp.src.value');
      assert.match(v, /^title: New Standup\n\nOn \w+day, /);
    });

    await t.test('a page changed on disk shows up in the open editor', async () => {
      await app.eval('VersoApp.openDoc("Recipes")');
      fs.writeFileSync(path.join(app.data, 'docs', 'Recipes.verso'), 'title: Recipes\n\nchanged outside\n');
      await app.until('VersoApp.src.value.includes("changed outside")');
      fs.unlinkSync(path.join(app.data, 'docs', 'Bread.verso'));
      await app.until('!Desktop.tabs.tabs.includes("Bread")');
    });

    await t.test('focus mode hides everything but the text, keeps Side by side, and comes back', async () => {
      await app.eval('VersoApp.setView("split")');
      await app.key('F9');
      await app.until('document.documentElement.classList.contains("dt-focus")');
      assert.strictEqual(await app.eval('getComputedStyle(document.querySelector(".topbar")).display'), 'none');
      assert.ok(await app.eval('document.getElementById("main").classList.contains("view-split")'));
      assert.ok(await app.eval('document.getElementById("previewPane").offsetWidth > 100 && document.getElementById("editorPane").offsetWidth > 100'));
      await app.key('F9');
      await app.until('!document.documentElement.classList.contains("dt-focus") && document.getElementById("main").classList.contains("view-split")');
    });

    await t.test('the link map opens and shows the pages', async () => {
      await app.key('g', { ctrl: true, shift: true });
      await app.until('!document.querySelector(".dt-graph").parentNode.hidden');
      assert.match(await app.eval('document.querySelector(".dt-graph-info").textContent'), /pages · \d+ links/);
      await app.key('Escape');
      await app.until('document.querySelector(".dt-graph").parentNode.hidden');
    });

    await t.test('PDF and website export write real files', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval('Desktop.run("export-pdf")');
      const pdf = path.join(app.saveTo, 'Home.pdf');
      for (let i = 0; i < 80 && !fs.existsSync(pdf); i++) await sleep(100);
      assert.strictEqual(fs.readFileSync(pdf).subarray(0, 5).toString(), '%PDF-');
      await app.eval('Desktop.run("export-site")');
      await app.until('document.querySelector(".pick-item.on")');
      await app.key('Enter');   // "All pages"
      const index = path.join(app.saveTo, 'Verso pages', 'index.html');
      for (let i = 0; i < 50 && !fs.existsSync(index); i++) await sleep(100);
      assert.ok(fs.existsSync(path.join(app.saveTo, 'Verso pages', 'recipes.html')));
    });

    await t.test('HTML export saves a file and its notification opens it; nothing else can be opened', async () => {
      await app.eval('VersoApp.openDoc("Recipes")');
      await app.eval('VersoApp.doExport("html")');
      const html = path.join(app.saveTo, 'Recipes.html');
      for (let i = 0; i < 50 && !fs.existsSync(html); i++) await sleep(100);
      assert.match(fs.readFileSync(html, 'utf8'), /<title>Recipes/);
      await app.until('document.getElementById("toast").classList.contains("has-action") && !document.getElementById("toast").hidden');
      assert.match(await app.eval('document.getElementById("toast").textContent'), /Recipes\.html\.Open$/);
      assert.strictEqual(await app.eval(`desktop.openExported(${JSON.stringify(html)})`), '');
      assert.match(await app.eval('desktop.openExported("/etc/passwd")'), /not a file Verso exported/);
      await app.eval('document.getElementById("toast").click()');
      await app.until('document.getElementById("toast").hidden');
    });

    await t.test('Markdown export: a .md file, or a .zip with the pictures when the page has some', async () => {
      await app.eval('VersoApp.openDoc("Recipes")');
      await app.eval('VersoApp.doExport("md")');
      const md = path.join(app.saveTo, 'Recipes.md');
      for (let i = 0; i < 50 && !fs.existsSync(md); i++) await sleep(100);
      assert.strictEqual(fs.readFileSync(md, 'utf8'), await app.eval('Verso.toMarkdown(VersoApp.src.value)'));
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      fs.writeFileSync(path.join(app.data, 'media', 'dot one.png'), png);
      fs.writeFileSync(path.join(app.data, 'docs', 'Picture page.verso'), '# Pictures\n\nnote: *Look*\n\nimage: dot one.png | A dot\nimage: gone.png\n');
      await app.until('VersoApp.openDoc("Picture page").then(() => true, () => false)');
      await app.until('VersoApp.src.value.includes("dot one.png")');
      await app.eval('VersoApp.doExport("md")');
      const zip = path.join(app.saveTo, 'Picture page.zip');
      for (let i = 0; i < 50 && !fs.existsSync(zip); i++) await sleep(100);
      const files = Object.fromEntries(require('../../static/zip.js').unzip(new Uint8Array(fs.readFileSync(zip))).map(f => [f.name, Buffer.from(f.data)]));
      assert.deepStrictEqual(Object.keys(files).sort(), ['Picture page.md', 'media/dot one.png']);   // gone.png is not in the library
      assert.ok(files['media/dot one.png'].equals(png));
      assert.match(files['Picture page.md'].toString(), /^# Pictures\n\n> \[!NOTE\]\n> \*\*Look\*\*\n\n!\[A dot\]\(media\/dot%20one\.png\)/);
      await app.until('/left out of the \\.zip/.test(document.getElementById("toast").textContent)');
    });

    await t.test('saving by hand: View > Saving off, Ctrl+S saves, leaving a page or closing its tab asks', async () => {
      const disk = n => fs.readFileSync(path.join(app.data, 'docs', n + '.verso'), 'utf8');
      const typeAtEnd = async s => { await app.eval('(VersoApp.src.focus(), VersoApp.src.setSelectionRange(1e9, 1e9), 0)'); await app.type(s); };
      const ask = '!document.getElementById("saveAskModal").hidden';
      await app.until('VersoApp.openDoc("Home").then(() => VersoApp.state.current === "Home")');
      await app.eval('document.getElementById("autosaveBox").click()');
      try {
      assert.strictEqual(await app.eval('localStorage.getItem("verso.autosave")'), '0');
      assert.ok(await app.eval('!document.getElementById("saveBtn").hidden'));
      await typeAtEnd('xyz');
      await sleep(1500);                                         // autosave would have saved by now
      assert.ok(!disk('Home').includes('xyz'));
      assert.strictEqual(await app.eval('document.getElementById("status").textContent'), 'Not saved yet');
      await app.key('s', { ctrl: true });
      await app.until('VersoApp.state.saved === VersoApp.src.value');
      assert.ok(disk('Home').includes('xyz'));
      // leaving with changes not saved: Cancel stays, Don't save throws them away
      await typeAtEnd('abc');
      await app.eval('(VersoApp.openDoc("Recipes"), 0)');
      await app.until(ask);
      await app.eval('document.getElementById("saveAskCancel").click()');
      await app.until('document.getElementById("saveAskModal").hidden');
      assert.strictEqual(await app.eval('VersoApp.state.current'), 'Home');
      assert.ok(await app.eval('VersoApp.src.value.endsWith("abc")'));
      await app.eval('(VersoApp.openDoc("Recipes"), 0)');
      await app.until(ask);
      await app.eval('document.getElementById("saveAskDiscard").click()');
      await app.until('VersoApp.state.current === "Recipes"');
      assert.ok(!disk('Home').includes('abc'));
      // closing the page's tab asks too; Save keeps the text
      await app.until('VersoApp.openDoc("Home").then(() => VersoApp.state.current === "Home")');
      assert.ok(!(await app.eval('VersoApp.src.value')).includes('abc'));
      await typeAtEnd('def');
      await app.key('w', { ctrl: true });
      await app.until(ask);
      await app.eval('document.getElementById("saveAskSave").click()');
      await app.until('!Desktop.tabs.tabs.includes("Home")');
      assert.ok(disk('Home').includes('def'));
      // back on: typing saves by itself again
      await app.eval('document.getElementById("autosaveBox").click()');
      assert.ok(await app.eval('document.getElementById("saveBtn").hidden'));
      await app.until('VersoApp.openDoc("Home").then(() => VersoApp.state.current === "Home")');
      await typeAtEnd('ghi');
      for (let i = 0; i < 40 && !disk('Home').includes('ghi'); i++) await sleep(100);
      assert.ok(disk('Home').includes('ghi'));
      } finally {   // never leave the later tests (and closing the app) with saving by hand
        await app.eval('(document.getElementById("saveAskModal").hidden || document.getElementById("saveAskCancel").click(), VersoApp.setAutosave(true), 0)');
      }
    });

    await t.test('popups close on a click outside them, also in the preview', async () => {
      await app.eval('document.getElementById("viewBtn").click()');
      assert.ok(await app.eval('!document.getElementById("viewMenu").hidden'));
      assert.ok(await app.eval('!document.getElementById("themeBtn") && !!document.querySelector("#viewMenu #lookList button").offsetParent && !!document.getElementById("moreLooks").offsetParent'));
      await app.eval('document.getElementById("docList").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
      assert.ok(await app.eval('document.getElementById("viewMenu").hidden'));
      await app.eval('document.getElementById("exportBtn").click()');
      assert.ok(await app.eval('!document.getElementById("exportMenu").hidden'));
      await app.eval('window.dispatchEvent(new Event("blur"))');   // what a click in the preview frame does
      assert.ok(await app.eval('document.getElementById("exportMenu").hidden'));
    });

    await t.test('a page can be renamed from its sidebar row, the Rename button and F2', async () => {
      const row = n => `[...document.querySelectorAll("#docList li")].find(li => li.querySelector(".dname")?.textContent === ${JSON.stringify(n)})`;
      await app.eval(`${row('fresh idea')}.querySelector(".dren").click()`);
      await app.until('document.activeElement?.classList.contains("dname-edit")');
      await app.eval('document.activeElement.value = "Fresh notes"');
      await app.key('Enter');
      await app.until(`!!${row('Fresh notes')}`);
      assert.ok(fs.existsSync(path.join(app.data, 'docs', 'Fresh notes.verso')));
      assert.ok(!fs.existsSync(path.join(app.data, 'docs', 'fresh idea.verso')));
      await app.until('Desktop.tabs.tabs.includes("Fresh notes") && !Desktop.tabs.tabs.includes("fresh idea")');   // the tab follows a moment later
      await app.eval('VersoApp.openDoc("Fresh notes")');
      assert.ok(await app.eval('!document.getElementById("renameBtn").hidden'));
      await app.eval('VersoApp.src.focus()');
      await app.key('F2');
      await app.until('document.activeElement?.id === "docName"');
      // regression 2026-12-22: in the name box, middle-click pastes and right-click is the text menu; neither is the tab's
      const inName = type => app.eval(`(() => { const e = new MouseEvent("${type}", { button: ${type === 'auxclick' ? 1 : 2}, bubbles: true, cancelable: true });
        document.getElementById("docName").dispatchEvent(e); return e.defaultPrevented; })()`);
      assert.strictEqual(await inName('auxclick'), false);
      assert.strictEqual(await inName('contextmenu'), false);
      await sleep(200);
      assert.ok(await app.eval('Desktop.tabs.tabs.includes("Fresh notes")'));
      await app.key('Escape');
    });

    await t.test('an Untitled page takes its title: as its name once the caret leaves the title line', async () => {
      await app.key('n', { ctrl: true });
      await app.until('VersoApp.state.current === "Untitled"');
      await app.eval('VersoApp.src.focus(), VersoApp.src.setSelectionRange(7, 15)');   // "Untitled" in "title: Untitled"
      await app.type('shopping list');
      await app.eval('VersoApp.save()');
      await sleep(300);
      assert.strictEqual(await app.eval('VersoApp.state.current'), 'Untitled', 'not renamed while typing the title');
      await app.key('ArrowDown');
      await app.until('VersoApp.state.current === "shopping list"');
      assert.ok(fs.existsSync(path.join(app.data, 'docs', 'shopping list.verso')));
      assert.ok(!fs.existsSync(path.join(app.data, 'docs', 'Untitled.verso')));
      assert.ok(await app.eval('Desktop.tabs.tabs.includes("shopping list")'));
      // the name keeps following the title while they match
      await app.eval('VersoApp.src.setSelectionRange(20, 20)');
      await app.type(' two');
      await app.key('ArrowDown');
      await app.until('VersoApp.state.current === "shopping list two"');
    });

    await t.test('an Untitled page saved earlier is named from its title when opened; odd characters are dropped', async () => {
      fs.writeFileSync(path.join(app.data, 'docs', 'Untitled 3.verso'), '\ntitle: Linux: [b: Triage] / App\n\nnote: hi\n');
      await app.eval('VersoApp.openDoc("Untitled 3")');
      await app.until('VersoApp.state.current === "Linux Triage App"');
      assert.strictEqual(read(app, 'Linux Triage App'), '\ntitle: Linux: [b: Triage] / App\n\nnote: hi\n');
    });

    await t.test('renaming by hand stops the name following the title; linked pages never follow', async () => {
      await app.eval('VersoApp.openDoc("shopping list two")');
      await app.eval('(document.getElementById("docName").value = "Groceries"), document.getElementById("docName").dispatchEvent(new Event("change"))');
      await app.until('VersoApp.state.current === "Groceries"');
      await app.eval('VersoApp.src.focus(), VersoApp.src.setSelectionRange(7, 7)');
      await app.type('big ');
      await app.key('ArrowDown');
      await app.eval('VersoApp.save()');
      await sleep(400);
      assert.strictEqual(await app.eval('VersoApp.state.current'), 'Groceries');
      // Recipes is linked from Home, so changing its title must not rename it (that would break [[Recipes]])
      await app.eval('VersoApp.openDoc("Recipes")');
      await app.eval('VersoApp.src.focus(), VersoApp.src.setSelectionRange(14, 14)');
      await app.type('x');
      await app.key('ArrowDown');
      await app.eval('VersoApp.save()');
      await sleep(400);
      assert.strictEqual(await app.eval('VersoApp.state.current'), 'Recipes');
    });

    await t.test('suggestions while typing: keywords at a line start and after [, words from the page', async () => {
      const list = 'suggest.hidden ? "" : [...suggest.children].map(li => (li.classList.contains("on") ? ">" : "") + li.firstChild.textContent).join(" ")';
      await app.eval('VersoApp.openDoc("Bread")');
      await app.eval(caretToEnd);
      await app.key('Enter'); await app.type('Sourdough starter needs feeding.'); await app.key('Enter');
      await app.type('ta');
      await app.until(`${list} === ">tab: tabs: tags: table:"`);
      await app.key('Tab');
      assert.ok((await app.eval('VersoApp.src.value')).endsWith('\ntab: '));
      for (let i = 0; i < 5; i++) await app.key('Backspace');   // keep the next lines out of the tab: block
      await app.type('more [ba');
      await app.until(`${list} === ">badge:"`);
      await app.key('Enter');
      assert.ok((await app.eval('VersoApp.src.value')).endsWith('more [badge: ]'));
      await app.eval(caretToEnd); await app.key('Enter'); await app.type('the sou');
      await app.until(`${list} === ">sourdough"`);   // lowercase as typed, though the page wrote Sourdough
      await app.key('Enter');                         // Enter without choosing: a new line, not the word
      { const v = await app.eval('VersoApp.src.value'); assert.ok(v.endsWith('the sou\n'), JSON.stringify(v.slice(-60))); }
      await app.type('sta'); await app.until(`${list} === ">starter"`);
      await app.key('Tab');
      assert.ok((await app.eval('VersoApp.src.value')).endsWith('\nstarter'));
      assert.strictEqual(await app.eval(list), '');
      await app.type(' on Proxmox. we like prox');   // a capital mid-sentence is a name: kept
      await app.until(`${list} === ">Proxmox"`);
      await app.key('Escape');
    });

    await t.test('Read view zooms the page with Ctrl+= / Ctrl+- / Ctrl+0, not the window; other views stay at 100%', async () => {
      // real key codes (=, -, 0), so the View menu's window-zoom accelerators would fire if the page let them
      const press = async (key, code, vk) => {
        for (const type of ['rawKeyDown', 'keyUp']) await app.cmd('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: 2 });
      };
      const zoom = 'VersoApp.frame.contentDocument.documentElement.style.zoom';
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval('VersoApp.setView("read")');
      await press('=', 'Equal', 187);
      await app.until(`${zoom} === "1.1" && zoomPct.textContent === "110%"`);
      await press('-', 'Minus', 189); await press('-', 'Minus', 189);
      await app.until(`${zoom} === "0.9"`);
      assert.strictEqual(await app.eval('devicePixelRatio'), 1);   // the window itself did not zoom
      assert.strictEqual(await app.eval('localStorage.getItem("verso.readZoom")'), '90');
      await app.eval('VersoApp.setView("split")');
      await app.until(`${zoom} === ""`);                              // Side by side is always 100%
      await app.eval('VersoApp.setView("read")');
      await app.until(`${zoom} === "0.9"`);                           // and Read comes back at the chosen size
      await press('0', 'Digit0', 48);
      await app.until(`${zoom} === "" && zoomPct.textContent === "100%"`);
      await app.eval('VersoApp.setView("split")');
    });

    await t.test('the Store installs a look, it can be used at once, and removing it falls back to Notebook', async () => {
      const installed = () => { try { return Object.keys(JSON.parse(fs.readFileSync(path.join(app.data, 'extensions.json'), 'utf8')).installed); } catch { return []; } };
      assert.deepStrictEqual(await app.eval('Verso.THEMES'), ['notebook']);
      assert.strictEqual(await app.eval('document.querySelectorAll("#lookList [data-theme-pick]").length'), 1);
      await app.eval('document.getElementById("storeBtn").click()');
      await app.until('document.querySelectorAll("#storeList [data-sid]").length === 4');   // manuscript, letterpress, ai, sync
      assert.strictEqual(await app.eval('document.querySelectorAll("#storeList .store-chip").length'), 0);
      await app.eval('document.querySelector(\'[data-sid="manuscript"]\').click()');
      await app.until('document.getElementById("storeInstall")');
      await app.eval('document.getElementById("storeInstall").click()');
      await app.until('document.getElementById("storeUse")');
      assert.deepStrictEqual(installed(), ['manuscript']);
      assert.ok(await app.eval('Verso.THEMES.includes("manuscript") && !!document.querySelector(\'head link[data-ext="manuscript"]\')'));
      assert.strictEqual(await app.eval('document.querySelectorAll("#lookList [data-theme-pick]").length'), 2);
      await app.eval('document.getElementById("storeUse").click()');
      await app.until('document.documentElement.dataset.theme === "manuscript"');
      const preview = 'VersoApp.frame.contentDocument';
      await app.until(`${preview}.querySelector('link[data-ext="manuscript"]') && ${preview}.body.className.includes("theme-manuscript")`);
      // another look keeps the typeface (user, 2026-12-22); picking one goes for every look
      assert.strictEqual(await app.eval('document.documentElement.dataset.type'), 'nunito');
      await app.eval('document.querySelector("[data-type-pick=newsreader]").click()');
      await app.until(`${preview}.fonts.check('16px "Newsreader"') && getComputedStyle(${preview}.querySelector(".verso")).fontFamily.includes("Newsreader")`);
      // a second colour: this look's own mix, in the editor and the page; the look's own again with the first dot
      const primary = 'getComputedStyle(document.getElementById("exportBtn")).backgroundColor', own = await app.eval(primary);
      await app.eval('document.querySelector("[data-color-pick=blue]").click()');
      await app.until(`${primary} !== ${JSON.stringify(own)} && ${preview}.body.className.includes("color-blue")`);
      assert.strictEqual(await app.eval('localStorage.getItem("verso.colors")'), '{"manuscript":"blue"}');
      await app.eval('document.querySelector("[data-color-pick=\'\']").click()');
      await app.until(`${primary} === ${JSON.stringify(own)} && !${preview}.body.className.includes("color-")`);
      // remove: asks first, then unloads without a reload and goes back to Notebook
      await app.eval('document.getElementById("storeRemove").click()');
      assert.match(await app.eval('document.getElementById("storeRemove").textContent'), /Remove it\?/);
      await app.eval('document.getElementById("storeRemove").click()');
      await app.until('document.getElementById("storeInstall")');
      assert.deepStrictEqual(installed(), []);
      assert.strictEqual(await app.eval('document.documentElement.dataset.theme + " " + document.documentElement.dataset.type'), 'notebook newsreader');
      await app.eval('document.querySelector("[data-type-pick=nunito]").click()');
      assert.ok(await app.eval(`!Verso.THEMES.includes("manuscript") && !document.querySelector('[data-ext="manuscript"]') && !${preview}.querySelector('[data-ext="manuscript"]')`));
      await app.eval('VersoApp.closeModal("storeModal")');
    });

    await t.test('the Store installs the AI add-on: its button appears without a reload', async () => {
      assert.ok(await app.eval('!document.getElementById("aiBtn")'));
      await app.eval('VersoStore.open("tool")');
      // the desktop's tools: AI and Sync (Sign in is web-only)
      await app.until('document.querySelectorAll("#storeList [data-sid]").length === 2 && !document.querySelector(\'[data-sid="signin"]\')');
      await app.eval('document.querySelector(\'[data-sid="ai"]\').click()');
      await app.until('document.getElementById("storeInstall")');
      assert.match(await app.eval('document.getElementById("storeDetail").textContent'), /can never change, rename or delete/);
      await app.eval('document.getElementById("storeInstall").click()');
      await app.until('document.getElementById("aiBtn") && document.getElementById("storeRemove")');
      await app.eval('VersoApp.closeModal("storeModal")');
    });

    await t.test('View: text size scales the editor and the preview', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval('VersoApp.setView("split")');
      const size = 'parseFloat(getComputedStyle(VersoApp.src).fontSize)';
      const zoom = 'VersoApp.frame.contentDocument.documentElement.style.zoom';
      assert.strictEqual(await app.eval(size), 14);
      await app.eval('VersoApp.setTextSize("large")');
      await app.until(`document.documentElement.dataset.text === "large" && Math.abs(${size} - 16.8) < .01 && ${zoom} === "1.2"`);
      // the highlight layer under the textarea must stay in step with it
      assert.strictEqual(await app.eval('getComputedStyle(document.getElementById("hl")).lineHeight'), await app.eval('getComputedStyle(VersoApp.src).lineHeight'));
      await app.eval('VersoApp.setView("read")');
      await app.until(`${zoom} === "1.2"`);
      await app.eval('VersoApp.setView("split")');
      await app.eval('VersoApp.setTextSize("small")');
      await app.until(`Math.abs(${size} - 12.6) < .01 && ${zoom} === "0.9"`);
      assert.strictEqual(await app.eval('localStorage.getItem("verso.textSize")'), 'small');
      await app.eval('VersoApp.setTextSize("medium")');
      await app.until(`${size} === 14 && ${zoom} === "" && !document.documentElement.dataset.text`);
    });

    await t.test('title bar: the menus and tools; tabs on the page; Library and Import menus run the sidebar buttons', async () => {
      const labels = await app.eval('Array.from(document.querySelectorAll(".dt-menus .dt-menu")).map(b => b.textContent)');
      assert.deepStrictEqual(labels, ['File', 'Edit', 'View', 'Page', 'E&xtensions', 'Help'].map(l => l.replace('&', '')));
      // the index tabs touch the page under them, start at its left edge, and the open one has the page's colour (user, 2026-12-22)
      assert.ok(await app.eval('document.body.firstElementChild.id === "dtTitle" && !!document.querySelector("#dtTitle .dt-menus") && !!document.querySelector("#dtTitle .dt-tool")'));
      const box = sel => app.eval(`(r => ({ left: r.left, top: r.top, bottom: r.bottom }))(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`);
      const tab = await box('.dt-tab.on'), pane = await box('.pane');
      assert.ok(Math.abs(tab.bottom - pane.top) < 1, `${tab.bottom} ${pane.top}`);
      assert.ok(Math.abs((await box('.dt-tab')).left - pane.left) < 1);
      assert.strictEqual(await app.eval('getComputedStyle(document.querySelector(".dt-tab.on")).backgroundColor'), await app.eval('getComputedStyle(document.querySelector(".pane")).backgroundColor'));
      assert.ok(await app.eval('!document.querySelector(".logo") && document.getElementById("docTab").contains(document.getElementById("docName"))'));
      assert.ok((await box('#search')).top < pane.top - 40, 'search starts at the top, beside the top bar');
      // Extensions opens at once from the menu bar
      await app.eval('[...document.querySelectorAll(".dt-menus .dt-menu")].find(b => b.textContent === "Extensions").click()');
      await app.until('!document.getElementById("storeModal").hidden');
      await app.eval('VersoApp.closeModal("storeModal")');
      // the tab is where a page is renamed; other tabs coming and going don't end it
      await app.key('F2');
      await app.until('document.activeElement.id === "docName" && document.getElementById("docTab").classList.contains("naming")');
      await app.eval('document.getElementById("status").textContent += " "');
      await sleep(100);
      assert.strictEqual(await app.eval('document.activeElement.id'), 'docName');
      await app.key('Escape');
      await app.until('document.activeElement === VersoApp.src');
      assert.ok(await app.eval('document.getElementById("dtTitleName").textContent.endsWith("Verso")'));
      // the sidebar buttons are hidden; the Library menu opens the Bin through them
      assert.ok(await app.eval('!document.getElementById("binBtn").offsetParent && !document.getElementById("openGuide").offsetParent && !document.getElementById("docsHead")'));
      await app.eval('document.getElementById("libBtn").click()');
      await app.until('!document.getElementById("libMenu").hidden');
      await app.eval('document.querySelector("#libMenu [data-click=binBtn]").click()');
      await app.until('!document.getElementById("binModal").hidden && document.getElementById("libMenu").hidden');
      await app.eval('document.querySelector("#binModal [data-close]").click()');
      await app.until('document.getElementById("binModal").hidden');
      assert.ok(await app.eval('!!document.querySelector("#exportMenu [data-click=importBtn]") && document.getElementById("exportLabel").nextElementSibling.textContent === "Save as PDF…"'));
      // hiding the menus leaves one ☰; the tag filter is a bar of its own
      await app.eval('VersoApp.toggleBar("menubar", false)');
      await app.until('!document.querySelector(".dt-menus").offsetParent && !!document.querySelector(".dt-menu-all").offsetParent');
      // without the tabs the title bar says which page is open
      const nameShown = 'getComputedStyle(document.getElementById("dtTitleName")).visibility';
      assert.strictEqual(await app.eval(nameShown), 'hidden');
      await app.eval('VersoApp.toggleBar("tabs", false)');
      await app.until(`${nameShown} === "visible"`);
      await app.eval('VersoApp.toggleBar("tags", false)');
      assert.ok(await app.eval('document.documentElement.classList.contains("hide-tags")'));
      await app.eval('VersoApp.showAllBars()');
    });

    await t.test('bars hide and come back with their shortcuts; Ctrl+Shift+A shows them all', async () => {
      const shown = sel => `!!document.querySelector("${sel}").offsetParent`;
      await app.key('m', { ctrl: true, shift: true });
      await app.until(`!${shown('.topbar')} && JSON.parse(localStorage.getItem("verso.hidden")).includes("topbar")`);
      await app.key('m', { ctrl: true, shift: true });
      await app.until(shown('.topbar'));
      await app.key('b', { ctrl: true, shift: true });
      await app.key('j', { ctrl: true, shift: true });
      await app.key('l', { ctrl: true, shift: true });
      await app.key('f', { ctrl: true, shift: true });
      await app.until(`!${shown('#toolbar')} && !${shown('.dt-tabs')} && !${shown('.dt-new')} && !${shown('.pane-head')} && !${shown('.editor-foot')}`);
      assert.ok(await app.eval(`${shown('#status')} && ${shown('#renameBtn')}`), 'hiding the tabs keeps the save status and the page buttons');   // regression 2026-12-22
      await app.eval('VersoApp.toggleBar("sidebar", false)');
      await app.until(`!${shown('#sidebar')}`);
      await app.key('a', { ctrl: true, shift: true });
      await app.until(`${shown('#toolbar')} && ${shown('.dt-tabs')} && ${shown('.pane-head')} && ${shown('.editor-foot')} && ${shown('#sidebar')}`);
      assert.strictEqual(await app.eval('localStorage.getItem("verso.hidden")'), '[]');
      // the commands are in the palette / app menu too
      assert.ok(await app.eval('["bar-topbar", "bar-tabs", "bar-menubar", "toggle-sidebar", "show-all-bars", "text-large"].every(id => Desktop.commands.has(id))'));
      await app.eval('Desktop.run("bar-toolbar")');
      await app.until(`!${shown('#toolbar')}`);
      await app.eval('Desktop.run("show-all-bars")');
      await app.until(shown('#toolbar'));
      // Hide all bars: Ctrl+Shift+H, then Ctrl+Shift+A brings them back
      await app.key('h', { ctrl: true, shift: true });
      await app.until(`!${shown('.topbar')} && !${shown('#toolbar')} && !${shown('.dt-strip')} && !${shown('#sidebar')} && !${shown('.editor-foot')}`);
      assert.ok(await app.eval('VersoApp.viewState().bars.every(b => !b.shown)'));
      await app.key('a', { ctrl: true, shift: true });
      await app.until(`${shown('.topbar')} && ${shown('#toolbar')} && ${shown('#sidebar')}`);
      assert.ok(await app.eval('Desktop.commands.has("hide-all-bars")'));
      // the window's menu bar came back too: let the window settle (a resize closes right-click menus)
      let h = 0;
      for (let i = 0; i < 20; i++) { await sleep(100); const now = await app.eval('innerHeight'); if (now === h) break; h = now; }
    });

    await t.test('right-click menus: page rows, folders, tabs and bars; keys work in them', async () => {
      const open = '!document.getElementById("ctxMenu").hidden';
      // A window still settling after the menu-bar steps closes a fresh right-click menu (a resize closes menus):
      // that made this test fail about 1 run in 3. So: right-click, and if the menu is not still open 200 ms
      // later, click again (up to 5 times). What the menu holds is checked by the steps that follow.
      const rightClick = async sel => {
        for (let attempt = 0; attempt < 5; attempt++) {
          const [x, y] = await app.eval(`(e => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + Math.min(r.width / 2, 40), r.top + r.height / 2]; })(document.querySelector(${JSON.stringify(sel)}))`);
          for (const type of ['mousePressed', 'mouseReleased']) await app.cmd('Input.dispatchMouseEvent', { type, x, y, button: 'right', buttons: 2, clickCount: 1 });
          for (let i = 0; i < 20 && !(await app.eval(open)); i++) await sleep(50);
          await sleep(200);
          if (await app.eval(open)) return;
        }
      };
      const items = 'Array.from(document.querySelectorAll("#ctxMenu > button")).map(b => b.querySelector(".ctx-label").textContent)';
      await app.eval('VersoApp.loadList()');
      await rightClick('#docList li:not(.group):not(.loose-head):not(.folder-empty) .dname');
      await app.until(open);
      const pageMenu = await app.eval(items);
      for (const want of ['Open', 'Rename', 'Make a copy', 'Move to a folder…', 'Select', 'Delete…']) assert.ok(pageMenu.includes(want), want);
      await app.key('Escape');
      await app.until('document.getElementById("ctxMenu").hidden');

      // Make a copy through the menu with the keyboard
      await rightClick('#docList li:not(.group):not(.loose-head):not(.folder-empty) .dname');
      await app.until(open);
      const n = pageMenu.indexOf('Make a copy') - (await app.eval('Array.from(document.querySelectorAll("#ctxMenu > button")).filter(b => b.disabled).length'));
      for (let i = 0; i <= n; i++) await app.key('ArrowDown');
      assert.strictEqual(await app.eval('document.querySelector("#ctxMenu > button.on .ctx-label").textContent'), 'Make a copy');
      const before = fs.readdirSync(path.join(app.data, 'docs')).length;
      await app.key('Enter');
      await app.until('document.getElementById("ctxMenu").hidden');
      for (let i = 0; i < 60 && fs.readdirSync(path.join(app.data, 'docs')).length === before; i++) await sleep(50);
      assert.strictEqual(fs.readdirSync(path.join(app.data, 'docs')).length, before + 1);

      await rightClick('#docList li.group .gname');
      await app.until(open);
      assert.ok((await app.eval(items)).includes('Rename folder'));
      await app.key('Escape');

      await rightClick('.dt-tab');
      await app.until(open);
      assert.ok((await app.eval(items)).includes('Close the other tabs'));
      await app.key('Escape');

      // a bar: text size and the bars, ticked
      await rightClick('.doc-sub');
      await app.until(open);
      const barMenu = await app.eval(items);
      for (const want of ['Small', 'Medium', 'Large', 'Top bar', 'Formatting buttons', 'Tabs', 'Menus and tools', 'Show all bars']) assert.ok(barMenu.includes(want), want);
      assert.strictEqual(await app.eval('Array.from(document.querySelectorAll("#ctxMenu > button")).find(b => b.textContent.includes("Medium")).getAttribute("aria-checked")'), 'true');
      await app.eval('Array.from(document.querySelectorAll("#ctxMenu > button")).find(b => b.textContent.includes("Formatting buttons")).click()');
      await app.until('!document.querySelector("#toolbar").offsetParent && document.getElementById("ctxMenu").hidden');
      await app.eval('VersoApp.showAllBars()');

      // the preview has its own menu; the text gets main.js's (spelling), drawn like the others
      await app.eval('VersoApp.setView("split")');
      await rightClick('#preview');
      await app.until(open);
      assert.ok((await app.eval(items)).includes('Side by side'));
      await app.key('Escape');
      await app.eval('VersoApp.src.focus()');
      await rightClick('#src');
      await app.until(open);
      const textMenu = await app.eval(items);
      for (const want of ['Cut', 'Copy', 'Paste', 'Select all', 'Bold', 'Find…', 'Change all occurrences']) assert.ok(textMenu.includes(want), want);
      await app.key('Escape');
    });

    // regression: the desktop menus were drawn by the system and looked like another app, 2026-12-22
    await t.test('File, Edit, View… are drawn by the app: submenus, keys, ticks, and they work on the text', async () => {
      const ctx = 'document.getElementById("ctxMenu")', open = `!${ctx}.hidden`;
      const label = '(b => b && b.querySelector(".ctx-label").textContent)';
      const menu = name => `[...document.querySelectorAll(".dt-menus .dt-menu")].find(b => b.textContent === "${name}")`;
      const at = async expr => app.eval(`(r => [r.left + r.width / 2, r.top + r.height / 2])((${expr}).getBoundingClientRect())`);
      const mouse = async (expr, ...types) => { const [x, y] = await at(expr);
        for (const type of types) await app.cmd('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); };
      const click = expr => mouse(expr, 'mouseMoved', 'mousePressed', 'mouseReleased');
      const row = (name, box = '#ctxMenu') => `[...document.querySelectorAll("${box} > button")].find(b => ${label}(b) === "${name}")`;

      await click(menu('File'));
      await app.until(open);
      assert.strictEqual(await app.eval(`${row('New page')}.querySelector("kbd").textContent`), 'Ctrl+N');
      assert.strictEqual(await app.eval(`${row('Save automatically')}.getAttribute("aria-checked")`), 'true');
      assert.ok(await app.eval(`${menu('File')}.classList.contains("open")`));
      // along the bar with the pointer, then with the arrows
      await mouse(menu('Edit'), 'mouseMoved');
      await app.until(`${row('Undo')} && ${menu('Edit')}.classList.contains("open") && !${menu('File')}.classList.contains("open")`);
      assert.strictEqual(await app.eval(`${row('Copy')}.querySelector("kbd").textContent`), 'Ctrl+C');
      await app.key('ArrowRight');
      await app.until(row('Write only'));
      await app.key('ArrowLeft');
      await app.until(row('Undo'));
      // a second click on the open menu's button closes it
      await click(menu('Edit'));
      await app.until(`!(${open})`);
      await sleep(150);
      assert.ok(!(await app.eval(open)));

      // the text keeps the cursor, so Edit works on it
      await app.eval('(VersoApp.src.focus(), VersoApp.src.setSelectionRange(0, 0))');
      await click(menu('Edit'));
      await app.until(row('Select all'));
      await click(row('Select all'));
      await app.until('VersoApp.src.selectionEnd === VersoApp.src.value.length && VersoApp.src.value.length > 0');

      // a submenu with the keyboard: Alt+V, Text size, Large
      const sub = '#ctxMenu .ctx-menu';
      await app.key('v', { alt: true });
      await app.until(row('Text size'));
      for (let i = 0; i < 30 && await app.eval(`${label}(document.querySelector("#ctxMenu > button.on"))`) !== 'Text size'; i++) await app.key('ArrowDown');
      await app.key('ArrowRight');
      await app.until(row('Large', sub));
      assert.strictEqual(await app.eval(`${row('Medium', sub)}.getAttribute("aria-checked")`), 'true');
      await app.key('ArrowLeft');
      await app.until(`!document.querySelector("${sub}") && ${open}`);
      await app.key('ArrowRight');
      await app.until(row('Large', sub));
      await app.key('End');
      await app.key('Enter');
      await app.until(`document.documentElement.dataset.text === "large" && !(${open})`);
      await app.eval('VersoApp.setTextSize("medium")');

      // and with the pointer; a click on the free part of the title bar closes it all
      await click(menu('View'));
      await app.until(row('Show'));
      await mouse(row('Show'), 'mouseMoved');
      await app.until(row('Formatting buttons', sub));
      const inside = await app.eval(`(r => r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)(document.querySelector("${sub}").getBoundingClientRect())`);
      assert.ok(inside);
      assert.strictEqual(await app.eval('getComputedStyle(document.getElementById("dtTitle")).webkitAppRegion'), 'no-drag');
      await click('document.getElementById("dtTitleName")');
      await app.until(`!(${open}) && !document.querySelector("${sub}")`);
      assert.strictEqual(await app.eval('getComputedStyle(document.getElementById("dtTitle")).webkitAppRegion'), 'drag');

      // hidden menus: one ☰ with all of them
      await app.eval('VersoApp.toggleBar("menubar", false)');
      await click('document.querySelector(".dt-menu-all")');
      await app.until(row('Help'));
      await click(row('Help'));
      await app.until(row('Keyboard shortcuts', sub));
      await app.key('Escape'); await app.key('Escape');
      await app.until(`!(${open})`);
      await app.eval('VersoApp.showAllBars()');

      // a pick whose name no longer fits its place does nothing (the menu was rebuilt meanwhile)
      const pages = fs.readdirSync(path.join(app.data, 'docs')).length;
      await app.eval('(desktop.pickMenu("app", [0, 0], "Something else"), desktop.pickMenu("app", [0, 99], "New page"), desktop.pickMenu("app", ["constructor"], "x"), desktop.pickMenu("app", null, "x"))');
      await sleep(300);
      assert.strictEqual(fs.readdirSync(path.join(app.data, 'docs')).length, pages);

      // zoomed in, the text's menu still opens at the pointer
      await click(menu('View')); await app.until(row('Zoom in')); await click(row('Zoom in'));
      await sleep(300);
      await app.eval('(addEventListener("contextmenu", e => { window.lastRight = [e.clientX, e.clientY]; }, { capture: true, once: true }), VersoApp.src.focus())');
      const [x, y] = await app.eval('(r => [r.left + 60, r.top + 40])(VersoApp.src.getBoundingClientRect())'), z = await app.eval('devicePixelRatio');
      for (const type of ['mousePressed', 'mouseReleased']) await app.cmd('Input.dispatchMouseEvent', { type, x: x * z, y: y * z, button: 'right', buttons: 2, clickCount: 1 });
      await app.until(row('Bold'));
      const [mx, my, rx, ry] = await app.eval(`(r => [r.left, r.top, ...window.lastRight])(${ctx}.getBoundingClientRect())`);
      assert.ok(z > 1 && Math.abs(mx - rx) < 3 && Math.abs(my - ry) < 3, `${z}: ${mx},${my} ${rx},${ry}`);
      await app.key('Escape');
      await click(menu('View')).catch(() => {});
      await app.key('Escape');
      await app.eval('desktop.menuItems().then(m => desktop.pickMenu("app", [2, m[2].sub.findIndex(i => i.label === "Normal size")], "Normal size"))');
      await app.until('devicePixelRatio === 1');
    });

    await t.test('To-dos sits above New page in the sidebar, not in the Library menu; folders open with + and fold with −', async () => {
      const r = await app.eval(`(() => {
        const top = id => document.getElementById(id).getBoundingClientRect(), t = top('todoBtn'), n = top('newDoc');
        return { shown: t.height > 0 && t.bottom <= n.top, lib: document.getElementById('libMenu').textContent.includes('To-dos'), names: [document.getElementById('newDoc').textContent, document.getElementById('newFolder').textContent],
          web: !!document.getElementById('menuBar') };
      })()`);
      assert.deepStrictEqual(r, { shown: true, lib: false, names: ['New page', 'New folder'], web: false });
      const icon = open => app.eval(`(b => b ? getComputedStyle(b, '::before').maskImage : '')(document.querySelector('.gtoggle[aria-expanded="${open}"] .gcaret'))`);
      const minus = await icon(true);
      await app.eval('document.querySelector(\'.gtoggle[aria-expanded="true"]\').click()');
      const plus = await icon(false);
      assert.ok(minus && plus && minus !== plus);
      await app.eval('document.querySelector(\'.gtoggle[aria-expanded="false"]\').click()');
    });

    // the user, 2026-12-22: tips "keep popping up randomly when I hover"; an icon at the side instead
    await t.test('help: an ⓘ at the side shows it, the control itself never does; the ⓘ does not run its row', async () => {
      const r = await app.eval(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms)), tip = document.getElementById('helpTip');
        const over = t => { for (const n of ['pointerover', 'pointermove']) t.dispatchEvent(new PointerEvent(n, { bubbles: true, pointerType: 'mouse', screenX: Math.random() * 500 })); };
        const text = () => (tip.hidden ? '' : tip.textContent), out = {};
        document.getElementById('viewBtn').click(); await wait(50);
        const box = document.getElementById('scrollSyncBox'), row = box.closest('label'), was = box.checked, i = row.querySelector('.help-i');
        over(row); await wait(900); out.row = text();
        over(i); await wait(30); out.icon = text() === row.dataset.help;
        i.click(); out.same = box.checked === was; out.stays = text() !== '';
        over(row); await wait(30); out.left = text();
        const size = document.querySelector('[data-text-pick="small"]').parentElement, label = size.previousElementSibling;
        out.inGroup = size.querySelectorAll('.help-i').length; over(label.querySelector('.help-i') || size.nextElementSibling); out.group = /Small: .*\\nMedium: .*\\nLarge: /.test(text());
        const n = document.querySelectorAll('#viewMenu .help-i').length;
        document.getElementById('viewBtn').click(); document.getElementById('viewBtn').click(); await wait(50);
        out.once = n > 5 && document.querySelectorAll('#viewMenu .help-i').length === n;
        document.getElementById('viewBtn').click();
        return out;
      })()`);
      assert.deepStrictEqual(r, { row: '', icon: true, same: true, stays: true, left: '', inGroup: 0, group: true, once: true });
    });

    // regression: hide the top bar from its own View menu, show it again: the menu was still open, 2026-12-22
    await t.test('hiding the top bar closes the menu it was hidden from', async () => {
      const r = await app.eval(`(async () => {
        document.getElementById('viewBtn').click();
        const open = !document.getElementById('viewMenu').hidden;
        VersoApp.toggleBar('topbar', false); VersoApp.toggleBar('topbar', true);
        return [open, document.getElementById('viewMenu').hidden];
      })()`);
      assert.deepStrictEqual(r, [true, true]);
    });

    // regression: with the page list hidden, New folder and Move/Delete asked their next question where nobody saw it, 2026-12-22
    await t.test('New folder shows the page list when it is hidden', async () => {
      const r = await app.eval(`(() => {
        VersoApp.toggleBar('sidebar', false);
        document.getElementById('newFolder').click();
        const s = document.getElementById('sidebar').getBoundingClientRect().width > 0;
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return s;
      })()`);
      assert.strictEqual(r, true);
    });

    // regression: the lines under Write and Preview (and over the two bottom bars) were at different heights, 2026-12-22
    await t.test('side by side: the lines across both halves are at the same height', async () => {
      const was = await app.eval('[document.documentElement.dataset.text || "", document.documentElement.classList.contains("hide-toolbar")]');
      await app.eval('VersoApp.setView("split")');
      // regression: with text selected the status bar went onto two lines, 2026-12-22
      await app.eval('(VersoApp.src.focus(), VersoApp.src.select())');
      await sleep(100);
      // one row of links: a page many pages link to has a taller bar, and that is fine
      await app.eval('document.querySelectorAll(".backlinks .bl-link").forEach((b, i) => { if (i) b.remove(); })');
      for (const text of ['small', '', 'large']) for (const bare of [true, false]) {
        await app.eval(`(document.documentElement.dataset.text = '${text}', document.documentElement.classList.toggle('hide-toolbar', ${bare}))`);
        await sleep(60);
        const m = await app.eval(`(() => {
          const box = s => document.querySelector(s).getBoundingClientRect(), line = (s, e) => parseFloat(getComputedStyle(document.querySelector(s))['border' + e + 'Width']);
          return { heads: [box('.editor-pane .pane-head').bottom, box('.preview-pane .pane-head').bottom], feet: [box('.editor-foot').top, box('.backlinks').top],
            lines: [line('.editor-pane .pane-head', 'Bottom'), line('.preview-pane .pane-head', 'Bottom'), line('.editor-wrap', 'Top')] };
        })()`);
        const where = `text ${text || 'medium'}, buttons ${bare ? 'hidden' : 'shown'}: ${JSON.stringify(m)}`;
        assert.ok(Math.abs(m.heads[0] - m.heads[1]) < .1, 'top, ' + where);
        assert.ok(Math.abs(m.feet[0] - m.feet[1]) < .1, 'bottom, ' + where);
        assert.deepStrictEqual(m.lines, [1, 1, 0], 'one line, ' + where);
      }
      await app.eval(`(document.documentElement.dataset.text = '${was[0]}', document.documentElement.classList.toggle('hide-toolbar', ${was[1]}), VersoApp.src.setSelectionRange(0, 0))`);
    });

    await t.test('table grid: line up a column, undo and redo step by step, save writes the alignment row', async () => {
      fs.writeFileSync(path.join(app.data, 'docs', 'Prices.verso'), 'title: Prices\n\ntable:\n  Item | Cost\n  Tea | 3\n');
      await app.eval('VersoApp.loadList()');
      await app.eval('VersoApp.openDoc("Prices")');
      const doc = 'VersoApp.frame.contentDocument';
      await app.until(`!!${doc}.querySelector("table.table")`);
      await app.eval(`${doc}.querySelector("table.table td").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      await app.until('!document.getElementById("gridModal").hidden');
      const cell = (r, c) => `document.getElementById("gridTable").rows[${r}].cells[${c}].querySelector("textarea")`;
      const pressed = 'document.querySelector("#gridModal [aria-pressed=true]").dataset.grid';
      const undoOff = 'document.querySelector("#gridModal [data-grid=undo]").disabled';
      assert.strictEqual(await app.eval(undoOff), true);
      await app.eval(`${cell(0, 1)}.focus()`);
      assert.strictEqual(await app.eval(pressed), 'align-auto');
      await app.eval('document.querySelector("#gridModal [data-grid=align-right]").click()');
      assert.strictEqual(await app.eval(pressed), 'align-right');
      assert.match(await app.eval(`${cell(1, 1)}.className`), /al-right/);
      await app.eval(`${cell(1, 0)}.focus(), ${cell(1, 0)}.setSelectionRange(3, 3)`);
      await app.type('s!');                                           // one typing step, not two
      assert.strictEqual(await app.eval(undoOff), false, 'Undo is ready as soon as you type');
      assert.strictEqual(await app.eval(`${cell(1, 0)}.value`), 'Teas!');
      await app.key('z', { ctrl: true });
      assert.strictEqual(await app.eval(`${cell(1, 0)}.value`), 'Tea');
      await app.key('z', { ctrl: true });                            // the alignment comes off
      assert.strictEqual(await app.eval(`${cell(1, 1)}.className`), '');
      assert.strictEqual(await app.eval(undoOff), true);
      await app.key('z', { ctrl: true, shift: true });
      await app.key('y', { ctrl: true });
      assert.strictEqual(await app.eval(`${cell(1, 0)}.value`), 'Teas!');
      assert.match(await app.eval(`${cell(1, 1)}.className`), /al-right/);
      await app.eval('document.querySelector("#gridModal [data-grid=col-left]").click()');   // the new column has no alignment
      await app.eval('document.querySelector("#gridModal [data-grid=undo]").click()');
      assert.strictEqual(await app.eval('document.getElementById("gridTable").rows[0].cells.length'), 2);
      await app.eval('document.getElementById("gridSave").click()');
      const want = 'title: Prices\n\ntable:\n  Item | Cost\n  --- | --:\n  Teas! | 3\n';
      for (let i = 0; i < 60 && read(app, 'Prices') !== want; i++) await sleep(100);
      assert.strictEqual(read(app, 'Prices'), want);
      await app.until(`!!${doc}.querySelector("th.al-right")`);
      assert.match(await app.eval(`${doc}.querySelector("tbody td.al-right").textContent`), /^3$/);

      // A table written with | and a |---| row comes back exactly as it was when nothing changed.
      const bare = 'title: Prices\n\n| Item | Cost |\n| --- | :--: |\n| Tea | 3 |\n';
      fs.writeFileSync(path.join(app.data, 'docs', 'Prices.verso'), bare);
      await app.until('VersoApp.src.value.includes("| Item |")');
      await app.until(`!!${doc}.querySelector("th.al-center")`);
      await app.eval(`${doc}.querySelector("table.table td").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      await app.until('!document.getElementById("gridModal").hidden');
      await app.eval(`${cell(0, 1)}.focus()`);
      assert.strictEqual(await app.eval(pressed), 'align-center');
      await app.eval('document.getElementById("gridSave").click()');
      await sleep(800);
      assert.strictEqual(read(app, 'Prices'), bare);

      // A row of only dashes is data, not a second alignment row: it is kept and still shows.
      await app.eval(`${doc}.querySelector("table.table td").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      await app.until('!document.getElementById("gridModal").hidden');
      await app.eval(`${cell(1, 0)}.focus()`);
      await app.eval('document.querySelector("#gridModal [data-grid=row-below]").click()');
      await app.eval(`${cell(2, 0)}.focus()`);
      await app.type('--');
      await app.eval(`${cell(2, 1)}.focus()`);
      await app.type('--');
      await app.eval('document.getElementById("gridSave").click()');
      const dashes = 'title: Prices\n\n| Item | Cost |\n| --- | :--: |\n| Tea | 3 |\n| \\-- | \\-- |\n';
      for (let i = 0; i < 60 && read(app, 'Prices') !== dashes; i++) await sleep(100);
      assert.strictEqual(read(app, 'Prices'), dashes);
      await app.until(`${doc}.querySelectorAll("tbody tr").length === 2`);
      assert.strictEqual(await app.eval(`${doc}.querySelectorAll("tbody tr")[1].textContent`), '----');
    });

    await t.test('typing / opens the insert menu; Enter puts the block in', async () => {
      await app.eval('VersoApp.openDoc("Recipes")');
      await app.eval(caretToEnd);
      await app.key('Enter'); await app.key('Enter');
      await app.type('/tab');
      await app.until('!document.getElementById("suggest").hidden');
      assert.match(await app.eval('document.querySelector("#suggest li").textContent'), /^.?Tabs/);
      await app.key('Enter');
      await app.until('VersoApp.src.value.includes("tabs:") && !VersoApp.src.value.includes("/tab")');
    });

    await t.test('a locked page is saved locked, and opens again only with its password', async () => {
      const PW = 'four words are better';
      await app.eval('VersoApp.newDoc("Diary", "title: Diary\\n\\nmy secret\\n")');
      await app.until('VersoApp.state.current === "Diary"');
      await app.eval('document.getElementById("lockBtn").click()');
      await app.until('!document.getElementById("lockModal").hidden');
      await app.eval(`document.getElementById("lockPw").value = ${JSON.stringify(PW)}, document.getElementById("lockPw2").value = ${JSON.stringify(PW)}, document.getElementById("lockGo").click()`);
      for (let i = 0; i < 100 && !read(app, 'Diary').startsWith('locked: verso 1\n'); i++) await sleep(100);
      assert.ok(read(app, 'Diary').startsWith('locked: verso 1\n') && !read(app, 'Diary').includes('secret'));
      await app.until('document.getElementById("lockModal").hidden');   // closes once the earlier versions are deleted too
      const hist = path.join(app.data, 'history', 'Diary');
      if (fs.existsSync(hist)) assert.deepStrictEqual(fs.readdirSync(hist).filter(f => f.endsWith('.verso')).map(f => fs.readFileSync(path.join(hist, f), 'utf8')).filter(x => x.includes('secret')), []);
      await app.eval('document.getElementById("lockBtn").click()');
      await app.eval('[...document.querySelectorAll("button, [role=menuitem]")].find(x => /Lock now/.test(x.textContent)).click()');
      await app.until('VersoApp.state.current !== "Diary"');
      app.eval('VersoApp.openDoc("Diary")');
      await app.until('!document.getElementById("lockModal").hidden');
      await app.eval('document.getElementById("lockPw").value = "not the password", document.getElementById("lockGo").click()');
      await app.until('/not right/.test(document.getElementById("lockErr").textContent)', 15000);
      await app.eval(`document.getElementById("lockPw").value = ${JSON.stringify(PW)}, document.getElementById("lockGo").click()`);
      await app.until('VersoApp.state.current === "Diary" && VersoApp.src.value.includes("my secret")', 15000);
    });

    await t.test('import: Obsidian notes keep folders, tags, links and pictures; Evernote keeps to-dos', async () => {
      await app.eval(`(async () => {
        const f = (p, body, type = 'text/plain') => { const x = new File([body], p.split('/').pop(), { type }); Object.defineProperty(x, 'webkitRelativePath', { value: p }); return x; };
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const enex = '<en-export><note><title>Shop</title><content><![CDATA[<en-note><div><en-todo checked="true"/>milk</div><div><en-todo/>bread</div><en-media type="image/png" hash="' + VersoImport.md5(png) + '"/></en-note>]]></content><resource><data encoding="base64">' + btoa(String.fromCharCode(...png)) + '</data><mime>image/png</mime></resource></note></en-export>';
        await VersoImport.files([
          f('Vault/Work/Alpha.md', '---\\ntags: [work]\\n---\\n# Alpha\\n\\nSee [[Beta]] ![[dot.png]]\\n\\n\`\`\`\\n[[not a link]]\\n\`\`\`\\n'),
          f('Vault/Beta.md', 'Hello'), f('Vault/files/dot.png', png, 'image/png'), f('notes.enex', enex)]);
      })()`);
      for (let i = 0; i < 60 && !fs.existsSync(path.join(app.data, 'docs', 'Shop.verso')); i++) await sleep(100);
      const alpha = read(app, 'Alpha');
      assert.match(alpha, /^title: Alpha\ntags: work\n/);
      assert.match(alpha, /See \[\[Beta\]\] \[image: dot(-\d+)?\.png\]/);
      assert.match(alpha, /```\n\[\[not a link\]\]\n```/);
      assert.match(read(app, 'Shop'), /\[x\] milk\n\n\[ \] bread\n\nimage: /);
      const groups = JSON.parse(fs.readFileSync(path.join(app.data, 'groups.json'), 'utf8'));
      assert.strictEqual(groups.docs.Alpha, 'Vault/Work');
    });

    await t.test('closing the window saves typing that was not saved yet', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval(caretToEnd);
      await app.type('zz');
      await app.eval('window.close()');
      for (let i = 0; i < 60 && !read(app, 'Home').endsWith('zz'); i++) await sleep(100);
      assert.ok(read(app, 'Home').endsWith('zz'));
    });

    assert.deepStrictEqual(app.console.filter(l => /EXCEPTION|Error/.test(l)), []);
  } finally {
    await app.close();
  }
});
