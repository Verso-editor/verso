'use strict';
// The Draw add-on in the real app: selecting, zoom, shapes, the pen's button and eraser end, a PDF or picture under the ink.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { launch, sleep } = require('./driver');
const { ink } = require('../../static/verso.js');
const drawing = require('../../extensions/draw/drawing');

/** A small PDF: a page per text, A4 upright or [width, height], in Helvetica that is not in the file. */
function pdf(texts, [w, h] = [595, 842]) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${texts.length} /Kids [${texts.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  texts.forEach((t, i) => {
    const s = `0.9 0.1 0.1 rg 60 60 100 100 re f 0 g BT /F1 48 Tf 60 ${h - 120} Td (${t}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const k = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return k; }), x = out.length;
  return `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(k => String(k).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}

test('Draw: selecting, zoom, shapes, the pen, PDFs and pictures', { timeout: 180000 }, async t => {
  const app = await launch({ docs: { Home: 'title: Home\n' } });
  const note = () => app.eval('Verso.ink.page(VersoApp.src.value)');
  const tool = name => app.eval(`document.querySelector('#inkTools [data-tool=${name}]').click()`);
  const click = id => app.eval(`document.getElementById('${id}').click()`);
  /** Move a pointer through places given in the note's own measure. */
  const move = (points, { id = 1, type = 'mouse', button = 0, buttons = 1, shift = false, up = true } = {}) => app.eval(`(() => {
    inkLive.setPointerCapture = () => {};
    const ps = ${JSON.stringify(points)}, ev = (t, [x, y], b) => { const r = inkPaper.getBoundingClientRect(), k = r.width / 1000;
      inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: ${id}, pointerType: '${type}', pressure: .5, button: b, buttons: ${buttons}, shiftKey: ${shift}, clientX: r.left + x * k, clientY: r.top + y * k })); };
    ev('pointerdown', ps[0], ${button}); for (const p of ps.slice(1)) ev('pointermove', p, -1); if (${up}) ev('pointerup', ps.at(-1), ${button});
  })()`);
  const start = async (d = {}) => {
    await app.eval(`VersoApp.setText(${JSON.stringify(ink.write({ paper: 'plain', w: 1000, h: 1400, pics: [], strokes: [], ...d }) + '\n')})`);
    await tool('pen');
  };
  const pen = (...pts) => ({ tool: 'pen', size: 4, color: '#1f2937', pts: pts.flatMap(([x, y]) => [x, y, 5]) });
  const near = (a, b, by = 2) => assert.ok(Math.abs(a - b) <= by, `${a} is not about ${b}`);
  /** The colour of the note at a place, as it is on the screen. */
  const pixel = async (x, y) => {
    const at = await app.eval(`(() => { const r = inkPaper.getBoundingClientRect(), k = r.width / 1000; return [r.left + ${x} * k, r.top + ${y} * k]; })()`);
    const shot = (await app.cmd('Page.captureScreenshot', { format: 'png', clip: { x: at[0] - 1, y: at[1] - 1, width: 3, height: 3, scale: 1 } })).result.data;
    return app.eval(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: 3, height: 3 }).getContext('2d'); c.drawImage(i, 0, 0); return [...c.getImageData(1, 1, 1, 1).data].slice(0, 3); })()`);
  };
  const look = async mode => { await app.eval(`VersoApp.applyTheme(VersoApp.renderOpts.theme, '${mode}')`); await sleep(300); };
  /** Give the note a file, as if it was dropped on the paper. */
  const drop = (name, type, base64) => app.eval(`(() => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob('${base64}'), c => c.charCodeAt(0))], ${JSON.stringify(name)}, { type: '${type}' })); inkWrap.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); })()`);
  const photo = () => app.eval(`(() => { const c = Object.assign(document.createElement('canvas'), { width: 400, height: 200 }), g = c.getContext('2d'); g.fillStyle = '#ffe0a0'; g.fillRect(0, 0, 400, 200); return c.toDataURL('image/png').split(',')[1]; })()`);
  try {
    await app.eval(`(async () => { const r = await VersoApp.jpost('/api/extensions', { action: 'install', id: 'draw' }); await VersoApp.activateExtension(r.extension); })()`);
    await app.until('!!window.newInk');
    await look('light');
    await click('newInk');
    await app.until('VersoApp.state.current === "Handwritten note" && inkWrap.clientHeight > 100');

    await t.test('a loop selects what is mostly in it; dragging moves it, the grip makes it bigger, Undo takes each step back', async () => {
      await start({ strokes: [pen([100, 100], [200, 100]), pen([100, 150], [200, 150]), pen([150, 400], [900, 400])] });
      await tool('select');
      await move([[80, 80], [220, 80], [220, 420], [80, 420], [80, 80]]);
      assert.ok(await app.eval('!inkDelete.disabled'));
      await move([[150, 125], [160, 130], [250, 225]]);
      let n = await note();
      assert.deepEqual(n.strokes.map(s => s.pts[0]), [200, 200, 150], 'only the two in the loop moved');
      near(n.strokes[0].pts[1], 200, 1);
      // its box is 200-300 x 200-250 (and the width of the ink): the grip at the right bottom, twice as far
      await move([[303, 253], [350, 280], [409, 309]]);
      n = await note();
      near(n.strokes[0].pts[3] - n.strokes[0].pts[0], 200, 8);
      assert.ok(n.strokes[0].size > 4 && n.strokes[2].size === 4);
      await app.eval('VersoApp.undo()'); await app.eval('VersoApp.undo()');
      assert.deepEqual((await note()).strokes.map(s => s.pts[0]), [100, 100, 150]);
      assert.ok(await app.eval('inkDelete.disabled'), 'nothing stays selected after Undo');
    });

    await t.test('a press on the paper that puts a menu away draws nothing; the next one does', async () => {
      const at = (x, y) => app.eval(`(() => { const r = inkPaper.getBoundingClientRect(), k = r.width / 1000; return [r.left + ${x} * k, r.top + ${y} * k]; })()`);
      const mouse = async (...points) => {                     // the real thing: pointer and mouse events as Chrome makes them
        const ps = []; for (const [x, y] of points) ps.push(await at(x, y));
        const send = (type, [x, y], buttons) => app.cmd('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 });
        await send('mouseMoved', ps[0], 0); await send('mousePressed', ps[0], 1);
        for (const p of ps.slice(1)) await send('mouseMoved', p, 1);
        await send('mouseReleased', ps.at(-1), 0);
      };
      const open = '[...document.querySelectorAll(".menu")].filter(m => m.getClientRects().length).length';
      const ways = {
        'a drop-down': 'viewBtn.click()',
        'a menu of the menu bar': 'document.querySelector("#dtTitle .mb-item, #dtTitle [aria-haspopup]").click()',
        'a right-click menu': 'VersoApp.openContextMenu(200, 200, [{ label: "One", run() {} }])',
        'the paper menu': 'inkPaperPick.click()',
      };
      for (const [what, how] of Object.entries(ways)) for (const name of ['pen', 'eraser', 'select']) {
        await start({ strokes: [pen([50, 400], [250, 400])] });
        await tool(name);
        await app.eval(`void (${how})`);
        await app.until(open);
        assert.equal(await app.eval(`document.elementFromPoint(...${JSON.stringify(await at(150, 400))}).id`), 'inkLive', 'the press is beside the menu');
        await mouse([150, 400], [170, 430], [190, 460]);
        assert.equal(await app.eval(open), 0, `${what} is gone (${name})`);
        assert.deepEqual((await note()).strokes.map(s => s.pts.length), [6], `${what}: nothing happened on the paper (${name})`);
        assert.ok(await app.eval('inkDelete.disabled'), 'nothing got selected');
      }
      await tool('pen');
      await mouse([100, 440], [200, 450], [300, 460]);
      assert.equal((await note()).strokes.length, 2, 'the next press writes');
    });

    await t.test('two fingers that put a menu away write nothing either', async () => {
      await start();
      await app.eval('viewBtn.click()');
      await move([[200, 300], [210, 330]], { id: 11, type: 'touch', up: false });
      assert.ok(await app.eval('viewMenu.hidden'));
      await move([[400, 300], [420, 380]], { id: 12, type: 'touch' });
      await app.eval(`(() => { for (const t of ['pointermove', 'pointerup']) inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 11, pointerType: 'touch', clientX: 400, clientY: 500 })); })()`);
      assert.equal((await note())?.strokes.length ?? 0, 0);
      await move([[200, 300], [260, 330]], { id: 13, type: 'touch' });
      assert.equal((await note()).strokes.length, 1);
      await app.eval('void (inkWrap.scrollTop = 0)');                  // (the two fingers moved the paper)
    });

    await t.test('a tap picks one stroke; colour, copy, paste and delete work on it; it can not leave the paper', async () => {
      await start({ strokes: [pen([100, 100], [200, 100]), pen([100, 300], [200, 300])] });
      await tool('select');
      await move([[150, 100]]);
      await app.eval(`document.querySelector('#inkTools [data-color="#dc2626"]').click()`);
      assert.deepEqual((await note()).strokes.map(s => s.color), ['#dc2626', '#1f2937']);
      await click('inkCopy'); await click('inkPaste');
      assert.equal((await note()).strokes.length, 3);
      await move([[170, 124], [100, 100], [-900, -900]]);             // the copy is selected: away over the edge
      let n = await note();
      assert.ok(n.strokes[2].pts[0] >= 0 && n.strokes[2].pts[1] >= 0, String(n.strokes[2].pts));
      await app.key('Delete');
      assert.equal((await note()).strokes.length, 2);
      await move([[600, 600]]);
      await app.key('Backspace');
      assert.equal((await note()).strokes.length, 2, 'nothing selected, nothing deleted');
      // what was copied goes into another note, also with Ctrl+V; a stroke that is not selected is not in the clipboard
      await move([[150, 100]]);
      await app.eval('window.clip = new DataTransfer(), document.body.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: clip }))');
      const paste = d => app.eval(`document.body.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: ${d} }))`);
      await paste('clip');
      n = await note();
      assert.equal(n.strokes.length, 3);
      assert.equal(n.strokes[2].color, '#dc2626');
      // the same through the system's clipboard: the Copy button (a real click), then Ctrl+V
      await app.eval('VersoApp.undo()');
      await move([[150, 100]]);
      const [bx, by] = await app.eval('(() => { const r = inkCopy.getBoundingClientRect(); return [r.left + 9, r.top + 9]; })()');
      for (const type of ['mousePressed', 'mouseReleased']) await app.cmd('Input.dispatchMouseEvent', { type, x: bx, y: by, button: 'left', clickCount: 1 });
      await app.cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'] });
      await app.until('Verso.ink.page(VersoApp.src.value).strokes.length === 3');
      // regression: something else was copied since, and Ctrl+V still put the old handwriting there, 2026-12-22
      await app.eval('window.other = new DataTransfer(), other.setData("text/plain", "a sentence")');
      await paste('other');
      assert.equal((await note()).strokes.length, 3);
    });

    // regression: what the review of 2026-12-22 found
    await t.test('a page with ink over its edge moves as far as it is dragged, no smaller and no higher', async () => {
      const mark = { tool: 'marker', size: 8, color: '#facc15', pts: [900, 3000, 5, 1000, 3000, 5] };
      await start({ h: 6000, pics: [{ name: 'gone.webp', page: true, x: 0, y: 2800, w: 1000, h: 1400 }], strokes: [mark] });
      await tool('select');
      await app.eval('inkWrap.scrollTop = 2800 * inkPaper.clientWidth / 1000');
      await sleep(50);
      await move([[500, 3100]]);
      await move([[500, 3100], [500, 3120], [500, 3130]]);
      const n = await note();
      assert.deepEqual([n.pics[0].x, n.pics[0].y, n.pics[0].w], [0, 2830, 1000]);
      assert.deepEqual(n.strokes[0].pts, [900, 3030, 5, 1000, 3030, 5]);
      await app.eval('inkWrap.scrollTop = 0');
    });
    await t.test('small writing at 400% is as fine after opening the note again', async () => {
      await start();
      for (let i = 0; i < 5; i++) await click('inkZoomIn');
      await app.eval('inkWrap.scrollLeft = inkWrap.scrollTop = 0');
      await sleep(50);
      await move([[50, 50], [50.3, 50.7], [50.9, 51.2], [51.6, 51.4]]);
      await click('inkZoom');
      assert.deepEqual((await note()).strokes[0].pts.filter((_, i) => i % 3 < 2), [50, 50, 50.3, 50.7, 50.9, 51.2, 51.6, 51.4]);
    });
    await t.test('a finger that moves slowly still pushes the paper', async () => {
      await start({ h: 4000 });
      await app.eval(`(() => { inkLive.setPointerCapture = () => {}; const ev = (t, id, y) => inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: 500 + id * 9, clientY: y }));
        ev('pointerdown', 21, 500); ev('pointerdown', 22, 500);
        for (let i = 1; i <= 100; i++) { ev('pointermove', 21, 500 - i * .4); ev('pointermove', 22, 500 - i * .4); }
        ev('pointerup', 21, 460); ev('pointerup', 22, 460); })()`);
      near(await app.eval('inkWrap.scrollTop'), 40);
      await app.eval('inkWrap.scrollTop = 0');
    });

    await t.test('shapes: straight, sharp, even with Shift; a tap leaves nothing', async () => {
      await start();
      await tool('shape');
      const kind = k => app.eval(`document.querySelector('#inkTools [data-kind=${k}]').click()`);
      await kind('line');
      await move([[100, 100], [200, 130], [300, 103]]);
      await kind('box');
      await move([[100, 200], [150, 210], [300, 260]], { shift: true });
      await kind('circle');
      await move([[400, 200], [600, 300]]);
      await move([[700, 700]]);
      const { strokes } = await note();
      assert.equal(strokes.length, 3);
      assert.deepEqual(strokes[0].pts, [100, 100, 5, 300, 100, 5].map((v, i) => (i === 3 ? strokes[0].pts[3] : v)), 'almost level is level');
      const [l, , r, b] = ink.bounds([strokes[1]]);
      near(r - l, 206); near(b, 403);
      await app.eval('VersoApp.undo()');
      assert.equal((await note()).strokes.length, 2, 'a shape is one step');
      assert.ok(await app.eval('inkPicked.hidden && !inkShapes.hidden'));
    });

    await t.test('a solid shape is filled; the eraser takes it only when nothing on it was rubbed out', async () => {
      await start();
      await tool('shape');
      const kind = k => app.eval(`document.querySelector('#inkTools [data-kind=${k}]').click()`);
      await kind('line'); assert.ok(await app.eval('inkSolid.hidden'), 'a line can not be solid');
      await kind('box'); await click('inkSolid');
      assert.equal(await app.eval('inkSolid.getAttribute("aria-pressed")'), 'true');
      await app.eval(`document.querySelector('#inkTools [data-color="#dc2626"]').click()`);
      await move([[100, 100], [200, 200], [300, 300]]);
      assert.equal((await note()).strokes[0].solid, true);
      const [r, g] = await pixel(200, 200); assert.ok(r > 180 && g < 80, 'red in the middle: ' + [r, g]);
      await click('inkSolid'); await kind('circle'); await move([[400, 100], [500, 200]]);
      assert.equal((await note()).strokes[1].solid, undefined);
      await tool('pen'); await move([[180, 200], [220, 200]]);
      await tool('eraser');
      await move([[200, 170], [200, 230]]);
      assert.deepEqual((await note()).strokes.map(s => !!s.solid), [true, false], 'the line on it went, the box stays');
      await move([[200, 170], [200, 230]]);
      assert.deepEqual((await note()).strokes.map(s => !!s.solid), [false]);
      await app.eval('VersoApp.undo()');
      assert.equal((await note()).strokes.length, 2, 'and comes back with Undo');
      await app.eval(`(() => { document.querySelector('#inkTools [data-tool=shape]').click(); document.querySelector('#inkTools [data-color="#1f2937"]').click(); })()`);
    });

    await t.test('scrolling: the wheel, the keys, the Hand, the wheel pressed; there is always empty paper below', async () => {
      const top = () => app.eval('inkWrap.scrollTop'), up = () => app.eval('void (inkWrap.scrollTop = 0)');
      await start({ h: 300, strokes: [pen([100, 100], [200, 100])] });
      assert.ok(await app.eval('inkWrap.scrollHeight > inkWrap.clientHeight * 1.4'), 'a new note scrolls too');
      await up();
      const [x, y] = await app.eval('(() => { const r = inkWrap.getBoundingClientRect(); return [r.left + 200, r.top + 200]; })()');
      await app.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 120 });
      await app.until('inkWrap.scrollTop > 80');
      await up();
      await app.key('ArrowDown'); assert.equal(await top(), 60);
      await app.eval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))`);
      assert.ok(await app.eval('inkWrap.scrollTop + inkWrap.clientHeight > inkWrap.scrollHeight - 2'));
      for (const [what, opts] of [['hand', {}], ['hand', { type: 'pen' }], ['pen', { button: 1, buttons: 4 }]]) {
        await up(); await tool(what);
        const k = await app.eval('inkPaper.getBoundingClientRect().width / 1000');
        await app.eval(`(() => { inkLive.setPointerCapture = () => {};
          const ev = (t, y, b) => inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1, pointerType: '${opts.type || 'mouse'}', pressure: .5, button: b, buttons: ${opts.buttons || 1}, clientX: ${x}, clientY: y }));
          ev('pointerdown', ${y} + 100, ${opts.button || 0}); ev('pointermove', ${y} + 40, -1); ev('pointermove', ${y}, -1); ev('pointerup', ${y}, ${opts.button || 0}); })()`);
        near(await top(), 100, 2);
        assert.equal((await note()).strokes.length, 1, `${what} draws nothing (${k})`);
      }
      await up(); await tool('hand');
      await move([[300, 300], [300, 200]], { id: 21, type: 'touch' });
      assert.ok(await top() > 20, 'one finger is enough with the Hand');
      // writing further down keeps room below
      await up(); await tool('pen');
      const high = () => app.eval('inkPaper.clientHeight'), was = await high();
      await app.eval(`VersoApp.setText(${JSON.stringify(ink.write({ paper: 'plain', w: 1000, h: 300, pics: [], strokes: [pen([100, 1500], [200, 1500])] }) + '\n')})`);
      assert.ok(await high() > was);
      assert.ok(await app.eval('inkPaper.clientHeight - 1500 * inkPaper.clientWidth / 1000 > inkWrap.clientHeight * .7'));
      await up();
    });

    await t.test('a finger lets go while it moves: the paper rolls on, and a touch stops it', async () => {
      await start({ h: 6000 });
      await tool('hand');
      const flick = `(async () => { inkLive.setPointerCapture = () => {}; const r = inkWrap.getBoundingClientRect();
        const ev = (t, y) => inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 31, pointerType: 'touch', clientX: r.left + 200, clientY: r.top + y }));
        ev('pointerdown', 400); for (let y = 380; y >= 200; y -= 20) { await new Promise(r => setTimeout(r, 8)); ev('pointermove', y); } ev('pointerup', 200); return inkWrap.scrollTop; })()`;
      const at = await app.eval(flick);
      await app.until(`inkWrap.scrollTop > ${at} + 60`);
      await move([[300, 300]], { id: 32, type: 'touch' });
      const stop = await app.eval('inkWrap.scrollTop'); await sleep(200);
      assert.equal(await app.eval('inkWrap.scrollTop'), stop);
      // a zoom button while it rolls: it stays where the zoom put it
      await app.eval('void (inkWrap.scrollTop = 0)'); await app.eval(flick); await click('inkZoomIn');
      const put = await app.eval('inkWrap.scrollTop'); await sleep(200);
      assert.equal(await app.eval('inkWrap.scrollTop'), put); await click('inkZoom');
      // Linux pastes when the wheel is let go: that says nothing after moving the paper with it
      await app.eval(`(() => { inkLive.setPointerCapture = () => {}; for (const t of ['pointerdown', 'pointerup']) inkLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 1, buttons: 4, clientX: 500, clientY: 500 })); })()`);
      assert.equal(await app.eval(`(() => { const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }); let said = 0; const t = VersoApp.toast; const m = new MutationObserver(() => said++); m.observe(document.body, { childList: true, subtree: true, characterData: true }); document.body.dispatchEvent(e); const n = m.takeRecords().length; m.disconnect(); return n; })()`), 0);
      await app.eval('void (inkWrap.scrollTop = 0)'); await tool('pen');
    });

    await t.test('zoom: the buttons, Ctrl and the wheel, two fingers; writing lands where the pen is', async () => {
      await start();
      const width = () => app.eval('inkPaper.clientWidth'), before = await width();
      await click('inkZoomIn'); await click('inkZoomIn'); await click('inkZoomIn');
      near(await width(), before * 2, 3);
      assert.equal(await app.eval('inkZoom.textContent'), '200%');
      assert.ok(await app.eval('inkLive.clientWidth <= inkWrap.clientWidth && inkWrap.scrollWidth > inkWrap.clientWidth'), 'only what is in view is drawn');
      await app.eval('inkWrap.scrollLeft = 300, inkWrap.scrollTop = 200');
      await sleep(80);
      await move([[600, 400], [700, 400]]);
      let n = await note();
      assert.deepEqual(n.strokes[0].pts.slice(0, 2), [600, 400]);
      assert.equal(n.h, 1400, 'zooming does not change the note');
      const [r, g, b] = await pixel(650, 400);
      assert.ok(r + g + b < 300, `ink where it was written: ${[r, g, b]}`);
      await app.key('0', { ctrl: true });
      near(await width(), before);
      // the wheel keeps what is under the pointer
      const at = await app.eval(`(async () => { const r = inkWrap.getBoundingClientRect(), x = r.left + 200, y = r.top + 150, u = () => { const p = inkPaper.getBoundingClientRect(); return [(x - p.left) / p.width, (y - p.top) / p.width]; }, a = u();
        for (let i = 0; i < 3; i++) { inkLive.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100, clientX: x, clientY: y })); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }
        return [a, u()]; })()`);
      near(at[0][0], at[1][0], 0.005); near(at[0][1], at[1][1], 0.005);
      await click('inkZoom');
      await click('inkZoomOut'); await click('inkZoomOut');
      near(await width(), before / 2, 3);
      assert.equal((await note()).h, 1400);
      await click('inkZoom');
      // two fingers: apart = bigger, and the line the first one began is gone
      await move([[300, 300], [310, 300]], { id: 11, type: 'touch', up: false });
      await move([[400, 300], [500, 300], [700, 300]], { id: 12, type: 'touch', up: false });
      await app.until(`inkPaper.clientWidth > ${before * 1.5}`);
      await app.eval(`[11, 12].forEach(pointerId => inkLive.dispatchEvent(new PointerEvent('pointerup', { pointerId, pointerType: 'touch', bubbles: true })))`);
      n = await note();
      assert.equal(n.strokes.length, 1);
      await click('inkZoom');
    });

    await t.test('the eraser end rubs out, the button on the side does what was chosen, and the pen writes on after', async () => {
      const lines = [pen([100, 100], [300, 100]), pen([100, 200], [300, 200]), pen([100, 300], [300, 300])];
      await start({ strokes: lines });
      await move([[200, 80], [200, 120]], { type: 'pen', button: 5, buttons: 32 });
      assert.equal((await note()).strokes.length, 2, 'the other end');
      await move([[200, 180], [200, 220]], { type: 'pen', button: 2, buttons: 2 });
      assert.equal((await note()).strokes.length, 1, 'the side button rubs out at first');
      const pick = v => app.eval(`VersoPrefs.open().then(() => { const s = document.getElementById('penButton'); s.value = '${v}'; s.onchange(); document.querySelector('#prefsModal [data-close]').click(); })`);
      await pick('select');
      await move([[80, 280], [320, 280], [320, 320], [80, 320]], { type: 'pen', button: 2, buttons: 2 });
      await move([[200, 300], [210, 310], [200, 400]], { type: 'pen' });
      near((await note()).strokes[0].pts[1], 400);
      await move([[800, 800]], { type: 'pen' });                      // beside it: the pen is a pen again
      await move([[500, 500], [600, 500]], { type: 'pen' });
      assert.equal((await note()).strokes.length, 2);
      await pick('none');
      await move([[550, 480], [550, 520]], { type: 'pen', button: 2, buttons: 2 });
      assert.equal((await note()).strokes.length, 2);
      await pick('eraser');
    });

    await t.test('a PDF: every page under the ink, as a picture of its own; writing on it, picking it, exports', async () => {
      await start();
      await drop('My report.pdf', 'application/pdf', Buffer.from(pdf(['First', 'Second'])).toString('base64'));
      await app.until('/page-2/.test(VersoApp.src.value)', 20000).catch(async e => { throw new Error(e.message + '\n' + await app.eval('toast.textContent') + app.console.join('\n')); });
      let n = await note();
      assert.deepEqual(n.pics.map(p => [p.page, p.x, p.w]), [[true, 0, 1000], [true, 0, 1000]]);
      assert.ok(n.pics[1].y >= n.pics[0].h && n.h >= n.pics[1].y + n.pics[1].h);
      assert.ok(fs.statSync(path.join(app.data, 'media', n.pics[0].name)).size > 1000);
      await app.eval('inkWrap.scrollTop = 1000 * inkPaper.clientWidth / 1000');
      await sleep(500);
      const [r, g] = await pixel(200, 1225);
      await app.eval('inkWrap.scrollTop = 0');
      assert.ok(r > 180 && g < 90, `the red box of page 1: ${[r, g]}`);
      const text = await app.eval(`(async () => { const i = new Image(); i.src = '/media/${n.pics[0].name}'; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: i.naturalWidth, height: i.naturalHeight }).getContext('2d'); c.drawImage(i, 0, 0); const d = c.getImageData(180, 250, 500, 180).data; let dark = 0; for (let k = 0; k < d.length; k += 4) if (d[k] < 80) dark++; return dark; })()`);
      assert.ok(text > 2000, 'the words are there, in a font the PDF does not bring: ' + text);
      // written on it, a loop takes the writing and leaves the page; a tap on the page takes both
      await move([[300, 600], [500, 600]]);
      await tool('select');
      await move([[250, 550], [550, 550], [550, 650], [250, 650]]);
      await app.key('Delete');
      n = await note();
      assert.deepEqual([n.strokes.length, n.pics.length], [0, 2]);
      await app.eval('VersoApp.undo()');
      await move([[800, 900]]);
      await app.key('Delete');
      n = await note();
      assert.deepEqual([n.strokes.length, n.pics.length], [0, 1]);
      await app.eval('VersoApp.undo()');
      n = await note();
      assert.deepEqual([n.strokes.length, n.pics.length], [1, 2]);
      await app.eval('VersoApp.save()');
      const unused = await app.eval(`(async () => (await (await VersoApp.api('GET', '/api/media/unused')).json()).files)()`);
      assert.deepEqual(unused, []);
      // an exported page and a Word file have the pages in them
      await app.eval('VersoApp.doExport("html")'); await app.eval('VersoApp.doExport("docx")'); await app.eval('VersoApp.doExport("md")');
      const got = ext => fs.readdirSync(app.saveTo).find(f => f.endsWith(ext));
      for (let i = 0; i < 100 && !(got('.html') && got('.docx') && got('.zip')); i++) await sleep(100);
      const html = fs.readFileSync(path.join(app.saveTo, got('.html')), 'utf8');
      assert.equal(html.split('href="data:image/webp').length - 1, 2);
      const { readZip } = require('../../core/zipfile');
      let z = readZip(path.join(app.saveTo, got('.docx')));
      assert.ok(z.filter(e => /media\/.*png$/.test(e.name)).some(e => e.read().length > 15000), 'the page is in the Word picture'); z.close();
      z = readZip(path.join(app.saveTo, got('.zip')));
      assert.match(z.find(e => e.name === 'media/handwriting-1.svg').read().toString(), /href="data:image\/webp;base64,/); z.close();
      await app.eval('VersoApp.setView("read")');
      await app.until('VersoApp.frame.contentDocument.querySelectorAll(".handwriting image").length === 2');
      await app.eval('VersoApp.setView("split")');
    });

    await t.test('a PDF is added also when the note gets another name meanwhile, or the pen is down when it is ready', async () => {
      await start();
      const before = await app.eval('VersoApp.state.current');
      const longName = 'x'.repeat(39) + '😀.pdf';                             // and a name that is cut in the middle of an emoji
      await app.eval(`(() => { const real = VersoApp.uploadMedia; window.gate = new Promise(r => { window.letGo = r; }); VersoApp.uploadMedia = async (...a) => { window.uploading = true; await gate; VersoApp.uploadMedia = real; return real(...a); }; })()`);
      await drop(longName, 'application/pdf', Buffer.from(pdf(['One'])).toString('base64'));
      await app.until('window.uploading');
      await app.eval(`VersoApp.renameDoc(${JSON.stringify(before)}, 'Lecture 3')`);
      await move([[100, 300], [200, 300]], { up: false });
      await app.eval('letGo()');
      await sleep(700);
      await app.eval(`inkLive.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse', bubbles: true }))`);
      await app.until('Verso.ink.page(VersoApp.src.value).pics.length === 1');
      assert.equal((await note()).strokes.length, 1);
      await app.eval(`VersoApp.renameDoc('Lecture 3', ${JSON.stringify(before)})`);
    });

    await t.test('a photo: added in view and selected, takes its ink along, and keeps its colours in the dark', async () => {
      await start();
      await drop('cat.png', 'image/png', await photo());
      await app.until('/image: cat/.test(VersoApp.src.value)');
      let [p] = (await note()).pics;
      assert.deepEqual([p.page, p.w, p.h], [false, 400, 200]);
      await app.eval('document.querySelector("#inkTools [data-tool=pen]").click()');
      await move([[p.x + 50, p.y + 100], [p.x + 600, p.y + 100]]);           // begins on the photo, ends on the paper
      await tool('select');
      await move([[p.x + 20, p.y + 20]]);
      await move([[p.x + 20, p.y + 20], [p.x + 40, p.y + 40], [p.x + 120, p.y + 120]]);
      const q = (await note()).pics[0];
      assert.deepEqual([q.x - p.x, q.y - p.y], [100, 100]);
      await app.eval('VersoApp.undo()');
      await tool('pen');
      const dark = c => c[0] + c[1] + c[2] < 330, sum = c => c[0] + c[1] + c[2];
      await look('light');
      const light = [await pixel(p.x + 30, p.y + 30), await pixel(p.x + 200, p.y + 100), await pixel(p.x + 500, p.y + 100)];
      assert.ok(!dark(light[0]) && dark(light[1]) && dark(light[2]), JSON.stringify(light));
      await look('dark');
      assert.ok(await app.eval('document.documentElement.dataset.dark === "1"'));
      const night = [await pixel(p.x + 30, p.y + 30), await pixel(p.x + 200, p.y + 100), await pixel(p.x + 500, p.y + 100), await pixel(p.x + 500, p.y + 150)];
      assert.ok(Math.abs(sum(night[0]) - sum(light[0])) < 20, 'the photo is the same');
      assert.ok(dark(night[1]), 'and so is what is written on it: ' + night[1]);
      assert.ok(!dark(night[2]) && dark(night[3]), 'beside it the ink is light on dark paper');
      await look('light');
    });

    // regression 2026-12-22: the dark turned yellow ink brown, on the paper and in Read
    await t.test('yellow ink is gold in the dark, not brown, while writing, in Read and in a drawing on a page', async () => {
      const strokes = [{ ...pen([100, 100], [600, 100]), size: 8, color: '#facc15' }, { ...pen([100, 200], [600, 200]), size: 8, color: '#1d4ed8' }, { ...pen([100, 300], [600, 300]), size: 8, color: '#ea580c' }];
      const yellow = (c, where) => assert.ok(c[0] > 180 && c[1] / c[0] > 0.68 && c[2] < 110, `${where}: ${c}`);      // (the brown was 125,69,0)
      const shown = async (doc, box, x, y) => {      // a pixel of a picture in the preview, by its own measure
        const at = await app.eval(`(() => { const f = VersoApp.frame.getBoundingClientRect(), r = VersoApp.frame.contentDocument.querySelector('${doc}').getBoundingClientRect(); return [f.left + r.left + ${x} * r.width / ${box}, f.top + r.top + ${y} * r.width / ${box}]; })()`);
        const shot = (await app.cmd('Page.captureScreenshot', { format: 'png', clip: { x: at[0] - 1, y: at[1] - 1, width: 3, height: 3, scale: 1 } })).result.data;
        return app.eval(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: 3, height: 3 }).getContext('2d'); c.drawImage(i, 0, 0); return [...c.getImageData(1, 1, 1, 1).data].slice(0, 3); })()`);
      };
      await start({ strokes });
      await app.eval('inkWrap.scrollTop = 0'); await sleep(200);
      await look('light'); yellow(await pixel(300, 100), 'light');
      await look('dark'); yellow(await pixel(300, 100), 'dark, writing');
      const blue = await pixel(300, 200); assert.ok(blue[2] > 200 && blue[2] > blue[0], 'blue: ' + blue);
      await app.eval('document.querySelector("[data-view=read]").click()'); await sleep(500);
      yellow(await shown('.handwriting > .drawing', 1000, 300, 100), 'dark, Read');
      const orange = await shown('.handwriting > .drawing', 1000, 300, 300); assert.ok(orange[1] / orange[0] < 0.68, 'orange stays orange: ' + orange);
      const file = 'drawing-2026-12-22-101500.svg';
      fs.writeFileSync(path.join(app.data, 'media', file), drawing.write({ w: 1000, h: 640, paper: 'plain', strokes }));
      const { text, name } = await app.eval('({ text: VersoApp.src.value, name: VersoApp.state.current })');
      await app.eval('VersoApp.openDoc("Home")'); await app.until('VersoApp.state.current === "Home"');
      await app.eval(`VersoApp.setText('title: Home\\n\\nimage: ${file}\\n')`); await sleep(700);
      const [, w, t] = /width="(\d+)" height="\d+" viewBox="\S+ (\S+)/.exec(fs.readFileSync(path.join(app.data, 'media', file), 'utf8')).map(Number);
      yellow(await shown('img.drawing', w, w / 2, 100 - t), 'a drawing on a page');
      await app.eval(`VersoApp.openDoc(${JSON.stringify(name)})`); await app.until(`VersoApp.state.current === ${JSON.stringify(name)}`);
      await app.eval('document.querySelector("[data-view=write]").click()'); await app.until('inkWrap.clientHeight > 100'); await look('light');
    });

    await t.test('what can not be added is said in plain words, and changes nothing', async () => {
      await start();
      const before = await app.eval('VersoApp.src.value'), says = async rx => { await app.until(`${rx}.test(toast.textContent)`, 8000); assert.equal(await app.eval('VersoApp.src.value'), before); };
      await drop('broken.pdf', 'application/pdf', Buffer.from('not a pdf at all').toString('base64'));
      await says('/broken.pdf is not a PDF, or it is damaged/');
      await drop('song.mp3', 'audio/mpeg', Buffer.from('x').toString('base64'));
      await says('/song.mp3 is not a PDF or a picture/');
      await app.eval('window.wasPlain = VersoApp.docCodec.plain, VersoApp.docCodec.plain = () => false');
      await drop('cat.png', 'image/png', await photo());
      await says('/locked, but .* not encrypted/');
      await app.eval('VersoApp.docCodec.plain = wasPlain, VersoApp.state.mayUpload = false');
      await drop('cat.png', 'image/png', await photo());
      await says('/not allowed to add pictures/');
      await app.eval('VersoApp.state.mayUpload = true');
    });

    await t.test('the Draw window has the same tools, without pictures; Esc lets go of a selection first', async () => {
      await app.eval('VersoApp.openDoc("Home")');
      await app.eval('VersoApp.runSnippet("draw")');
      await app.until('!drawModal.hidden');
      assert.ok(await app.eval('!document.getElementById("drawAdd") && !!drawZoomIn && !!document.querySelector("#drawTools [data-tool=select]")'));
      const go = pts => app.eval(`(() => { drawLive.setPointerCapture = () => {}; const r = drawPaper.getBoundingClientRect(), ps = ${JSON.stringify(pts)}, ev = (t, [x, y]) => drawLive.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: r.left + x, clientY: r.top + y })); ev('pointerdown', ps[0]); ps.slice(1).forEach(p => ev('pointermove', p)); ev('pointerup', ps.at(-1)); })()`);
      await go([[100, 100], [200, 100]]);
      await app.eval('document.querySelector("#drawTools [data-tool=select]").click()');
      await go([[150, 100]]);
      assert.ok(await app.eval('!drawDelete.disabled'));
      await app.key('Escape');
      assert.ok(await app.eval('drawDelete.disabled && !drawModal.hidden && drawCancel.textContent === "Cancel"'));
      await app.eval('drawSave.click()');
      await app.until('drawModal.hidden && /image: drawing-/.test(VersoApp.src.value)');
    });

    assert.deepEqual(app.console.filter(l => /EXCEPTION/.test(l)), []);
  } finally { await app.close(); }
});
