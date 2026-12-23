'use strict';
// What a newcomer runs into (usability check, 2026-12-23), in the real app. Each test failed on 2.9.1.
const { test } = require('node:test');
const assert = require('node:assert');
const { launch, sleep } = require('./driver');

const seen = sel => `!!document.querySelector(${JSON.stringify(sel)})?.offsetParent`;
const list = `[...document.querySelectorAll('#docList li[data-name]')].map(li => li.dataset.name)`;

test('the very first time: the empty list says so and starts a note', { timeout: 60000 }, async () => {
  const app = await launch({});
  try {
    assert.match(await app.eval('document.getElementById("docList").textContent'), /No pages yet/);
    await app.eval('document.querySelector("#docList button").click()');
    await app.until('VersoApp.state.current === "Untitled" && document.activeElement === VersoApp.src');
    assert.ok(!(await app.eval('document.getElementById("docList").textContent')).includes('No pages yet'));
  } finally { await app.close(); }
});

test('everyday tasks', { timeout: 120000 }, async t => {
  const app = await launch({ docs: { Milk: 'title: Milk\n\n[ ] buy\n', Notes: 'title: Notes\n\ntext\n', Zebra: 'title: Zebra\n' }, groups: { groups: ['Home', 'Empty'], docs: { Milk: 'Home' } } });
  try {
    await t.test('a page deleted by mistake comes back with Undo: same folder, still pinned, open again', async () => {
      await app.eval('VersoApp.openDoc("Milk")');
      await app.eval('fetch("/api/pin", { method: "POST", headers: { "X-Verso": "1", "Content-Type": "application/json" }, body: JSON.stringify({ names: ["Milk"], pinned: true }) }).then(r => r.ok)');
      await app.eval('VersoApp.loadList()');
      await app.until('VersoApp.state.docs.find(d => d.name === "Milk").pinned');
      await app.eval('VersoApp.pageItems("Milk").find(i => i?.label === "Delete").run()');
      await app.until('!VersoApp.state.docs.some(d => d.name === "Milk") && VersoApp.state.current !== "Milk"');
      assert.match(await app.eval('document.getElementById("toast").textContent'), /1 page moved to the bin/);
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until('VersoApp.state.current === "Milk"');
      assert.deepStrictEqual(await app.eval('(d => [d.group, !!d.pinned])(VersoApp.state.docs.find(d => d.name === "Milk"))'), ['Home', true]);
    });

    await t.test('Undo brings back only what was deleted just now, not an older page with the same name', async () => {
      await app.eval('fetch("/api/docs/Zebra", { method: "DELETE", headers: { "X-Verso": "1" } }).then(r => r.ok)');
      await app.eval('VersoApp.loadList()');
      await app.eval('VersoApp.newDoc("Zebra", "title: Zebra\\n\\nthe new one\\n")');
      await app.eval('VersoApp.pageItems("Zebra").find(i => i?.label === "Delete").run()');
      await app.until('!VersoApp.state.docs.some(d => d.name === "Zebra")');
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until('VersoApp.state.current === "Zebra"');
      assert.match(await app.eval('VersoApp.src.value'), /the new one/);
      assert.strictEqual(await app.eval('fetch("/api/trash").then(r => r.json()).then(r => r.items.filter(i => i.name === "Zebra").length)'), 1);
    });

    await t.test('deleting the page you are typing in takes the last words along: Undo brings them back', async () => {
      for (const auto of [true, false]) {
        await app.eval(`(VersoApp.setAutosave(${auto}), VersoApp.newDoc("Draft", "title: Draft\\n"))`);
        await app.eval('(VersoApp.src.value += "typed just now", VersoApp.src.dispatchEvent(new Event("input", { bubbles: true })), VersoApp.pageItems("Draft").find(i => i?.label === "Delete").run())');
        await app.until('!VersoApp.state.docs.some(d => d.name === "Draft") && VersoApp.state.current !== "Draft"');
        await app.eval('document.querySelector("#toast .toast-action").click()');
        await app.until('VersoApp.state.current === "Draft"');
        assert.match(await app.eval('VersoApp.src.value'), /typed just now/);
        await app.eval('fetch("/api/docs/Draft", { method: "DELETE", headers: { "X-Verso": "1" } }).then(() => VersoApp.loadList()).then(() => VersoApp.openDoc("Notes"))');
      }
      await app.eval('VersoApp.setAutosave(true)');
    });

    await t.test('a page that is about to take its title as its name is deleted too, not renamed on the way', async () => {
      await app.eval('Promise.all(["Aa", "Ab", "Ac", "Ad"].map(n => fetch("/api/docs/" + n, { method: "PUT", headers: { "X-Verso": "1", "X-Base-Version": "0" }, body: "x" }))).then(() => VersoApp.newDoc())');
      const name = await app.eval('VersoApp.state.current');
      assert.match(name, /^Untitled/);
      await app.eval(`(VersoApp.src.value = "title: Shopping\\n\\nmilk", VersoApp.src.setSelectionRange(99, 99), VersoApp.src.dispatchEvent(new Event("input", { bubbles: true })),
        VersoApp.pageItems("Aa").find(i => i?.label === "Select").run(), ["Ab", "Ac", "Ad", ${JSON.stringify(name)}].forEach(n => VersoApp.state.selected.add(n)),
        document.getElementById("bulkDelete").click(), document.getElementById("bulkDelete").click())`);
      await app.until('/moved to the bin/.test(document.getElementById("toast").textContent) && !document.getElementById("toast").hidden && !VersoApp.state.docs.some(d => d.name === "Aa")');
      assert.match(await app.eval('document.getElementById("toast").textContent'), /^5 pages moved to the binUndo$/);
      assert.ok(!(await app.eval('fetch("/api/docs").then(r => r.text())')).includes('Shopping'));
    });

    await t.test('a page that could not be deleted: the reason stays in the message', async () => {
      await app.eval('VersoApp.newDoc("Short lived", "x")');
      await app.eval('(VersoApp.pageItems("Short lived").find(i => i?.label === "Select").run(), VersoApp.state.selected.add("Gone elsewhere"), document.getElementById("bulkDelete").click(), document.getElementById("bulkDelete").click())');
      await app.until('!VersoApp.state.docs.some(d => d.name === "Short lived") && !document.getElementById("toast").hidden');
      await app.until('/1 page moved to the bin.*“Gone elsewhere” was not deleted: no such page/.test(document.getElementById("toast").textContent)');
    });

    await t.test('History of a page without earlier versions shows no buttons for them', async () => {
      await app.eval('VersoApp.openDoc("Notes")');
      await app.eval('document.getElementById("historyBtn").click()');
      await app.until(seen('#historyModal .version-list'));
      assert.strictEqual(await app.eval(seen('#versionRestore')), false);
      assert.match(await app.eval('document.getElementById("versionList").textContent'), /No earlier versions yet/);
      assert.ok(await app.eval('(u => u.scrollWidth <= u.clientWidth)(document.getElementById("versionList"))'), 'the sentence is cut off');
      await app.key('Escape');
    });

    await t.test('a folder has two buttons, big enough, and its menu has the rest', async () => {
      await app.eval(`document.querySelector('li[data-group="Home"] .gtoggle').focus()`);       // as reached with Tab: the buttons show
      const box = await app.eval(`[...document.querySelectorAll('li[data-group="Home"] .gacts button')].map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
      assert.strictEqual(box.length, 2);
      for (const [w, h] of box) assert.ok(w >= 24 && h >= 24, `${w}×${h}`);
      await app.eval(`document.querySelector('li[data-group="Home"] .gmore').click()`);
      await app.until('!document.getElementById("ctxMenu").hidden');
      const menu = await app.eval('document.getElementById("ctxMenu").innerText');
      assert.match(menu, /Rename folder/); assert.match(menu, /Delete folder/);
      await app.key('Escape');
      await app.until('document.getElementById("ctxMenu").hidden');
    });

    // user, 2026-12-23: "Delete on a folder should prompt to keep or remove its contents"
    await t.test('deleting a folder asks what happens to its pages: keep them, or delete them too with Undo', async () => {
      const post = (path, body) => `fetch(${JSON.stringify(path)}, { method: "POST", headers: { "X-Verso": "1", "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.ok)`;
      const folders = 'VersoApp.state.groups.filter(g => /^Trip/.test(g))', where = '["Plan", "Maps"].map(n => VersoApp.state.docs.find(d => d.name === n)?.group ?? null)';
      const ask = async (g, answer) => {
        await app.eval(`document.querySelector('li[data-group="${g}"] .gmore').click()`);
        await app.eval('[...document.querySelectorAll("#ctxMenu button")].find(b => /Delete folder/.test(b.textContent)).click()');
        const said = await app.eval('document.getElementById("ctxMenu").innerText');
        await app.eval(`[...document.querySelectorAll("#ctxMenu button")].find(b => b.textContent.includes(${JSON.stringify(answer)})).click()`);
        return said;
      };
      await app.eval('VersoApp.newDoc("Plan", "title: Plan\\n").then(() => VersoApp.newDoc("Maps", "title: Maps\\n"))');
      for (const g of ['Trip', 'Trip/Hike', 'Trip/Later']) await app.eval(post('/api/groups', { action: 'create', name: g }));
      await app.eval(post('/api/move', { names: ['Plan'], group: 'Trip' }));
      await app.eval(post('/api/move', { names: ['Maps'], group: 'Trip/Hike' }));
      await app.eval('VersoApp.loadList()');

      assert.match(await ask('Trip', 'Cancel'), /Delete “Trip”\? It has 2 pages and 2 folders in it\./);
      assert.deepStrictEqual(await app.eval(where), ['Trip', 'Trip/Hike'], 'Cancel changes nothing');

      // everything goes, the words typed just now too, and all of it comes back: also the empty folder
      await app.eval('(VersoApp.src.value += "typed just now", VersoApp.src.dispatchEvent(new Event("input", { bubbles: true })))');
      await ask('Trip', 'Delete what is in it too (2 pages to the bin)');
      await app.until(`${folders}.length === 0 && !VersoApp.state.docs.some(d => ["Plan", "Maps"].includes(d.name)) && VersoApp.state.current !== "Maps"`);
      assert.match(await app.eval('document.getElementById("toast").textContent'), /^Deleted the folder “Trip”\. 2 pages moved to the binUndo$/);
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until('VersoApp.state.current === "Maps"');
      assert.deepStrictEqual(await app.eval(where), ['Trip', 'Trip/Hike']);
      assert.deepStrictEqual((await app.eval(folders)).sort(), ['Trip', 'Trip/Hike', 'Trip/Later']);
      assert.match(await app.eval('VersoApp.src.value'), /typed just now/);

      // (review 2026-12-23) chosen twice, a folder another window deleted already, and a page that left the bin: still all of it, and Undo brings back the rest
      await app.eval(post('/api/groups', { action: 'delete', name: 'Trip/Later' }));
      await app.eval(`document.querySelector('li[data-group="Trip"] .gmore').click()`);
      await app.eval('[...document.querySelectorAll("#ctxMenu button")].find(b => /Delete folder/.test(b.textContent)).click()');
      await app.eval('(b => { b.click(); b.click(); })([...document.querySelectorAll("#ctxMenu button")].find(b => /in it too/.test(b.textContent)))');
      await app.until(`${folders}.length === 0 && /^Deleted the folder “Trip”\\. 2 pages moved to the binUndo$/.test(document.getElementById("toast").textContent)`);
      await app.eval('fetch("/api/trash").then(r => r.json()).then(r => fetch("/api/trash", { method: "POST", headers: { "X-Verso": "1", "Content-Type": "application/json" }, body: JSON.stringify({ action: "purge", ids: [r.items.find(i => i.name === "Plan").id] }) })).then(r => r.ok)');
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until('/The folder “Trip” is back, without 1 page that is not in the bin any more/.test(document.getElementById("toast").textContent)');
      assert.deepStrictEqual(await app.eval(where), [null, 'Trip/Hike']);
      await app.eval('VersoApp.newDoc("Plan", "title: Plan\\n", "Trip")');
      await app.eval(post('/api/groups', { action: 'create', name: 'Trip/Later' }));
      await app.eval('VersoApp.loadList()');

      await ask('Trip/Hike', 'Keep what is in it (moves to “Trip”)');
      await app.until('!VersoApp.state.groups.includes("Trip/Hike")');
      assert.deepStrictEqual(await app.eval(where), ['Trip', 'Trip']);

      // only folders in it, no pages
      await app.eval(post('/api/move', { names: ['Plan', 'Maps'], group: '' }));
      await app.eval('VersoApp.loadList()');
      assert.match(await ask('Trip', 'Delete what is in it too'), /It has 1 folder in it/);
      await app.until(`${folders}.length === 0`);
      await app.eval('document.querySelector("#toast .toast-action").click()');
      await app.until(`${folders}.length === 2`);
    });

    await t.test('a page that can not be deleted keeps its folder', async () => {
      await app.eval('fetch("/api/move", { method: "POST", headers: { "X-Verso": "1", "Content-Type": "application/json" }, body: JSON.stringify({ names: ["Plan", "Maps"], group: "Trip" }) }).then(() => VersoApp.loadList())');
      await app.eval('fetch("/api/docs/Plan", { method: "DELETE", headers: { "X-Verso": "1" } }).then(r => r.ok)');      // elsewhere, not seen here yet
      await app.eval(`document.querySelector('li[data-group="Trip"] .gmore').click()`);
      await app.eval('[...document.querySelectorAll("#ctxMenu button")].find(b => /Delete folder/.test(b.textContent)).click()');
      await app.eval('[...document.querySelectorAll("#ctxMenu button")].find(b => /too/.test(b.textContent)).click()');
      await app.until('/1 page moved to the bin.*“Plan” was not deleted/.test(document.getElementById("toast").textContent)');
      assert.ok(await app.eval('VersoApp.state.groups.includes("Trip")'));
    });

    await t.test('small things to click are 24 px: tags, folder names, ticks in To-dos', async () => {
      await app.eval('VersoApp.openDoc("Notes").then(() => { VersoApp.src.value = "title: Notes\\ntags: work\\n\\n[ ] call\\n"; VersoApp.src.dispatchEvent(new Event("input", { bubbles: true })); return VersoApp.save(); })');
      await app.eval('VersoApp.loadList()');
      await app.until(seen('.tag-chip'));
      await app.eval('document.getElementById("todoBtn").click()');
      await app.until(seen('.todo-item input'));
      const low = await app.eval(`[...document.querySelectorAll('.tag-chip, .gtoggle, .todo-item label')].map(e => [e.className || e.tagName, Math.round(e.getBoundingClientRect().height)])`);
      assert.ok(low.length >= 5, JSON.stringify(low));
      for (const [what, h] of low) assert.ok(h >= 24, `${what}: ${h} px`);
      await app.key('Escape');
    });

    await t.test('the buttons over the text stay on one row; what does not fit is under More…', async () => {
      const inView = `(r => [...document.querySelectorAll('#toolbar button')].filter(b => { const c = b.getBoundingClientRect(); return c.top >= r.top && c.bottom <= r.bottom && c.right <= r.right + 1; }))(document.getElementById('toolbar').getBoundingClientRect())`;
      for (const [width, least] of [[1400, 6], [1000, 3], [800, 1]]) {
        await app.cmd('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
        await app.eval('VersoApp.setView("split")');
        await app.until('document.getElementById("toolbar").offsetHeight < 60');
        assert.ok(await app.eval(`${inView}.includes(document.getElementById('moreBtn'))`), 'More… at ' + width);
        const n = await app.eval(`${inView}.length`);
        assert.ok(n > least, `${n} buttons at ${width}`);
      }
      await app.cmd('Emulation.clearDeviceMetricsOverride');
      await app.eval('VersoApp.setView("write")');       // wide again: they all come back
      await app.until(`${inView}.length === document.querySelectorAll('#toolbar button').length`);
    });

    await t.test('side by side in a narrow window: the open tab is one piece with the page under it, also over the gap (regression 2026-12-23)', async () => {
      await app.eval('Promise.all(["A page with quite a long name", "Voice note 2026-12-23"].map(n => fetch("/api/docs/" + encodeURIComponent(n), { method: "PUT", headers: { "X-Verso": "1", "X-Base-Version": "0" }, body: "x" }))).then(() => VersoApp.loadList()).then(() => VersoApp.openDoc("A page with quite a long name")).then(() => VersoApp.openDoc("Voice note 2026-12-23"))');
      await app.eval('(VersoApp.toggleBar("sidebar", false), VersoApp.setView("split"))');
      let over = 0, apart = 0;
      for (let width = 910; width <= 1590; width += 40) {      // wide enough for any order of the tabs (it depends on timing)
        await app.cmd('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: false });
        await sleep(150);
        const at = await app.eval(`(() => { const r = q => document.querySelector(q).getBoundingClientRect(), t = r('#docTab'), e = r('.editor-pane'), p = r('.preview-pane'); return { left: t.left, right: t.right, foot: t.bottom, gap: [e.right, p.left] }; })()`);
        const shot = (await app.cmd('Page.captureScreenshot', { format: 'png' })).result.data;
        // how many dots are not the page's colour: along the tab's foot and just under it, and in the middle of the gap
        const [bad, gapOpen] = await app.eval(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode();
          const c = Object.assign(document.createElement('canvas'), { width: i.width, height: i.height }).getContext('2d'); c.drawImage(i, 0, 0);
          const page = getComputedStyle(document.querySelector('.pane')).backgroundColor.match(/\\d+/g).map(Number);
          const other = (x, y) => [...c.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3).some((v, k) => Math.abs(v - page[k]) > 12);
          const bad = []; for (const y of [-2, 1, 3]) for (let x = ${at.left} + 1; x < ${at.right} + 1; x++) if (other(x, ${at.foot} + y)) bad.push([Math.round(x), y]);
          return [bad, other(${(at.gap[0] + at.gap[1]) / 2}, ${at.foot} + 1)]; })()`);
        assert.deepStrictEqual(bad, [], `at ${width}: ${JSON.stringify(at)}`);
        if (at.left < at.gap[0] && at.right > at.gap[1]) over++;
        if (at.right < at.gap[0] - 40) { apart++; assert.ok(gapOpen, 'away from the tab the two halves stay apart, at ' + width); }
      }
      assert.ok(over && apart, `the widths tried both: ${over} ${apart}`);
      await app.cmd('Emulation.clearDeviceMetricsOverride');
      await app.eval('VersoApp.toggleBar("sidebar", true)');
    });

    await t.test('View: every ⓘ is beside something, and Show all / Hide all explain themselves once', async () => {
      await app.eval('document.getElementById("viewBtn").click()');
      await app.until(seen('#hideAllBars'));
      assert.strictEqual(await app.eval('document.querySelector(".all-bars").nextElementSibling.className'), 'menu-note');
      await app.key('Escape');
    });
  } finally { await app.close(); }
});

test('the test driver gives every app a screen of its own (they shared one: closing the first could end the second)', { timeout: 60000 }, async () => {
  const first = await launch({}), second = await launch({});
  await first.close();
  await sleep(500);
  assert.strictEqual(await Promise.race([second.eval('1 + 1'), sleep(3000).then(() => 'gone')]), 2);
  await second.close();
});
