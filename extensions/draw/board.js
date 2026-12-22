/*
 * The paper you draw on (Draw add-on): tools, pen, shapes, eraser, selecting, zoom, undo. Two places use it: the Draw
 * window (draw.js) and a handwritten note (note.js). window.VersoBoard(o) fills o.tools and o.wrap and gives the board back:
 *   o.id        start of the ids of its parts ('draw' -> #drawLive, #drawUndo…)
 *   o.maxW      widest it is shown at 100 %, in pixels;  o.maxH  longest the paper can get
 *   o.ready(more) asked before every change (more: a new stroke): false = not now
 *   o.changed() after every change;  o.penSeen()  the first time a pen is used
 *   o.active()  is this board the one the keyboard and the clipboard mean now?
 *   o.pictures  { url(name), base(), files(list) }: pictures can lie under the ink (a note). Without it only strokes.
 * Only the part in view is drawn, so a long note costs no more than a short one. Colours: the sheet is white with dark
 * ink, like the picture it becomes; draw.css lets it take the colours of the page. A photo keeps its own colours, so it is
 * drawn once more, with the ink on it, on a second sheet over the first (as static/verso.js inkPhotos does).
 */
(() => {
  'use strict';
  const D = window.VersoDrawing, V = window.VersoApp;
  if (!D || !V || window.VersoBoard) return;
  const COLORS = [['Black (white in the dark)', '#1f2937'], ['White (black in the dark)', '#ffffff'], ['Blue', '#1d4ed8'], ['Red', '#dc2626'], ['Green', '#15803d'], ['Orange', '#ea580c'], ['Purple', '#7e22ce'], ['Yellow', '#facc15']];
  const SIZES = [['Fine', 2], ['Medium', 4], ['Thick', 8]];
  const TOOLS = [['pen', 'Pen'], ['marker', 'Highlighter'], ['shape', 'Shape'], ['eraser', 'Eraser'], ['select', 'Select'], ['hand', 'Hand']];
  const SHAPE = { line: 'Line', arrow: 'Arrow', box: 'Box', circle: 'Circle', triangle: 'Triangle' };
  const CLOSED = ['box', 'circle', 'triangle'];      // these can be solid
  const PAPER = { plain: 'Plain', lined: 'Lined', squared: 'Squared' };
  const PEN_BUTTON = { eraser: 'Erases', select: 'Selects', none: 'Does nothing' };
  const UNDO_MAX = 200, ROOM = 80, MORE = 320, ZOOMS = [.5, .75, 1, 1.25, 1.5, 2, 3, 4], MARK = '#3b5bdb', CLIP = 'application/x-verso-ink', PICS_KEPT = 60;
  // what the hand holds, wherever it draws: each tool remembers its own colour and size
  const held = { tool: 'pen', kind: 'line', solid: false, pen: { color: COLORS[0][1], size: 4 }, marker: { color: '#facc15', size: 4 }, shape: { color: COLORS[0][1], size: 4 } };
  let penSeen = false;                     // once a pen is used, touching scrolls: a resting hand draws nothing
  const YELLOW = '#facc15', YELLOW_DARK = '#ae841c';      // the dark's filter (draw.css) turns this into gold, and yellow into brown (verso.css --ink-yellow)
  let copied = null;                       // { strokes, pics, base }: what Copy took, for any drawing or note
  const penButton = () => { const v = localStorage.getItem('verso.penButton'); return Object.hasOwn(PEN_BUTTON, v || '') ? v : 'eraser'; };

  window.VersoPrefs?.choice({ section: 'Handwriting', id: 'penButton', label: 'The button on your pen', options: PEN_BUTTON, get: penButton, set: v => localStorage.setItem('verso.penButton', v),
    help: 'What the button on the side of a pen does while you hold it down, in a handwritten note and in the Draw window. The other end of a pen that has an eraser always erases.' });

  window.VersoBoard = o => {
    const $ = part => document.getElementById(o.id + part), { wrap, tools: bar } = o;
    const btn = (attrs, label) => `<button class="pbtn" ${attrs}>${label}</button>`;
    bar.innerHTML = `
      <span class="draw-group draw-pens" role="group" aria-label="Tool">${TOOLS.map(([t, n]) => btn(`data-tool="${t}"`, n)).join('')}</span>
      <span class="draw-group draw-row" role="group" aria-label="Shape" id="${o.id}Shapes" hidden>${D.SHAPES.map(k => btn(`data-kind="${k}"`, SHAPE[k])).join('')}${btn(`id="${o.id}Solid" title="Filled with its colour"`, 'Solid')}</span>
      <span class="draw-group draw-row" role="group" aria-label="What is selected" id="${o.id}Picked" hidden>${btn(`id="${o.id}Copy" title="Copy (Ctrl+C)"`, 'Copy')}${btn(`id="${o.id}Paste" title="Paste (Ctrl+V)"`, 'Paste')}${btn(`id="${o.id}Delete" title="Delete (Del)"`, 'Delete')}</span>
      <span class="draw-group" role="group" aria-label="Colour">${COLORS.map(([n, c]) => `<button class="draw-ink" data-color="${c}" style="--ink:${c}" title="${n}" aria-label="${n}"></button>`).join('')}</span>
      <span class="draw-group" role="group" aria-label="Thickness">${SIZES.map(([n, s]) => btn(`data-size="${s}" style="--dot:${s * 2 + 2}px" title="${n}"`, n)).join('')}</span>
      <span class="draw-group draw-undo">${btn(`id="${o.id}Undo" data-icon="↶" title="Undo (Ctrl+Z)"`, 'Undo')}${btn(`id="${o.id}Redo" data-icon="↷" title="Redo (Ctrl+Y)"`, 'Redo')}</span>
      <span class="draw-group draw-extra">${o.pictures ? btn(`id="${o.id}Add"`, 'Add PDF or picture') : ''}${btn(`id="${o.id}PaperPick" aria-haspopup="true"`, 'Paper')}</span>
      <span class="draw-group draw-extra" role="group" aria-label="Zoom">${btn(`id="${o.id}ZoomOut" title="Zoom out (Ctrl+-)" aria-label="Zoom out"`, '−')}${btn(`id="${o.id}Zoom" title="Back to 100% (Ctrl+0)"`, '100%')}${btn(`id="${o.id}ZoomIn" title="Zoom in (Ctrl+=)" aria-label="Zoom in"`, '+')}</span>`;
    wrap.innerHTML = `<div class="draw-paper" id="${o.id}Paper"><div class="draw-view"><div class="draw-sheet"><canvas id="${o.id}Ink"></canvas><canvas class="draw-live" id="${o.id}Live" aria-label="Drawing area"></canvas></div>`
      + `<div class="draw-photos"><canvas id="${o.id}Photos"></canvas><canvas id="${o.id}Over"></canvas></div></div></div>`;
    const ink = $('Ink'), live = $('Live'), photos = $('Photos'), over = $('Over'), page = $('Paper'), view = page.firstChild;
    // the drawing; undo/redo hold { strokes, pics, paper, w, h }
    const dr = { w: 1000, h: 640, strokes: [], pics: [], paper: 'plain', undo: [], redo: [], dirty: false };
    // what the pointer is doing: a stroke, a shape ({ from }), rubbing out, a loop, or dragging what is selected
    let stroke = null, shaping = null, erasing = null, loop = null, drag = null;
    let sel = null;                        // what is selected: { strokes: Set, pics: Set, box }
    let back = '';                         // the tool to go back to, when the pen's button brought Select
    let grab = null, wheelUp = -1e9, trail = [], gliding = 0;      // the hand (or the mouse wheel pressed) holds the paper; how it moved; it rolls on
    let pan = null, frame = 0, scrolled = 0, top = 0, left = 0, px = 1, zoom = 1, wish = null;
    const touching = new Map();
    const shows = () => wrap.clientWidth > 0, ready = more => o.ready?.(more) !== false, changed = () => o.changed?.();
    const busy = () => !!(stroke || erasing || loop || drag || grab), hasPhotos = () => dr.pics.some(p => !p.page);

    // ------------------------------------------------------------- the paper
    const isDark = () => document.documentElement.dataset.dark === '1';
    function paint(ctx, s) {
      const turned = s.color === YELLOW && s.tool !== 'marker' && isDark() && (ctx.canvas === ink || ctx.canvas === live);      // (photos are not filtered)
      ctx.strokeStyle = ctx.fillStyle = turned ? YELLOW_DARK : s.color; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.globalAlpha = s.tool === 'marker' ? D.MARKER_ALPHA : 1;
      for (const l of s === stroke ? D.lines(s).map(asPath) : madeOf(s).paths) { ctx.lineWidth = l.w; ctx.stroke(l.p); if (s.solid) ctx.fill(l.p); }
      ctx.globalAlpha = 1;
    }
    const made = new WeakMap(), asPath = l => ({ w: l.w, p: new Path2D(l.d) });
    /** A finished stroke never changes: its lines and where it is are worked out once. */
    function madeOf(s) {
      if (!made.has(s)) made.set(s, { box: D.bounds([s]), paths: D.lines(s).map(asPath) });
      return made.get(s);
    }
    function clean(canvas) {
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(px, 0, 0, px, -left * px, -top * px);
      return ctx;
    }
    const inView = ([l, t, r, b]) => b >= top && t <= top + ink.height / px && r >= left && l <= left + ink.width / px;
    const picBox = p => [p.x, p.y, p.x + p.w, p.y + p.h];

    // the pictures: fetched when they come into view, and only the last few kept
    const loaded = new Map();
    function pictureOf(name) {
      const url = o.pictures?.url(name);
      if (!url) return null;
      let e = loaded.get(url);
      if (e) loaded.delete(url);
      else {
        e = { img: new Image(), state: 'loading' };
        const done = state => { e.state = state; if (loaded.get(url) === e) look(); };
        e.img.src = url;
        e.img.decode().then(() => done('ok'), () => done('missing'));
      }
      loaded.set(url, e);
      if (loaded.size > PICS_KEPT) loaded.delete(loaded.keys().next().value);
      return e;
    }
    function paintPic(ctx, p) {
      const e = pictureOf(p.name);
      if (!p.page || e?.state !== 'ok') { ctx.fillStyle = e?.state === 'ok' ? '#ffffff' : '#eef0f3'; ctx.fillRect(p.x, p.y, p.w, p.h); }
      if (e?.state === 'ok') ctx.drawImage(e.img, p.x, p.y, p.w, p.h);
      else if (e?.state === 'missing') { ctx.fillStyle = '#4b5563'; ctx.font = '20px sans-serif'; ctx.fillText('This picture is not here (any more)', p.x + 16, p.y + 36, Math.max(1, p.w - 32)); }
    }
    /** Draw inside picture p only. */
    function within(ctx, p, fn) {
      ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip(); fn(); ctx.restore();
    }
    const lifted = x => !!drag?.moved && (sel.strokes.has(x) || sel.pics.has(x));      // it hangs on the pointer: drawn by drawLive
    function drawAll() {
      const ctx = clean(ink), end = top + ink.height / px;
      ctx.fillStyle = '#ffffff'; ctx.fillRect(left, top, ink.width / px, end - top);
      ctx.strokeStyle = '#d5deea'; ctx.lineWidth = 1; ctx.stroke(new Path2D(D.paperLines(dr.paper, dr.w, Math.min(end, dr.h), top)));
      const pics = dr.pics.filter(p => !lifted(p) && inView(picBox(p))), strokes = dr.strokes.filter(s => !lifted(s) && inView(madeOf(s).box));
      for (const p of pics) paintPic(ctx, p);
      for (const s of strokes) paint(ctx, s);
      if (!hasPhotos()) return;
      const c = clean(photos), own = pics.filter(p => !p.page);
      for (const p of own) within(c, p, () => {
        for (const q of own) if (D.touch(picBox(q), p)) paintPic(c, q);
        for (const s of strokes) if (D.touch(madeOf(s).box, p)) paint(c, s);
      });
    }
    function drawLive() {
      frame = 0;
      const ctx = clean(live), c = hasPhotos() ? clean(over) : null, still = c ? dr.pics.filter(p => !p.page && !lifted(p) && inView(picBox(p))) : [];
      if (stroke) { paint(ctx, stroke); for (const p of still) within(c, p, () => paint(c, stroke)); }
      if (drag?.moved) {
        const { k, x, y } = drag.m, go = g => { g.translate(x, y); g.scale(k, k); }, own = [...sel.pics].filter(p => !p.page);
        ctx.save(); go(ctx);
        for (const p of sel.pics) paintPic(ctx, p);
        for (const s of sel.strokes) paint(ctx, s);
        ctx.restore();
        for (const p of still) within(c, p, () => { go(c); for (const s of sel.strokes) paint(c, s); });
        if (own.length) {
          c.save(); go(c);
          for (const p of own) within(c, p, () => { paintPic(c, p); for (const s of sel.strokes) paint(c, s); });
          c.restore();
        }
      }
      drawMarks(c || ctx);
    }
    /** The loop being drawn, or a tint over what is selected with a grip at its corner to make it bigger or smaller. */
    function drawMarks(ctx) {
      ctx.fillStyle = MARK;
      if (loop) {
        ctx.globalAlpha = 0.18; ctx.beginPath();
        for (const [x, y] of loop) ctx.lineTo(x, y);
        ctx.fill();
      } else if (sel) {
        const [l, t, r, b] = boxNow();
        ctx.globalAlpha = 0.14; ctx.fillRect(l, t, r - l, b - t);
        ctx.globalAlpha = 1; ctx.beginPath(); ctx.arc(r, b, gripSize() / 2, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    new MutationObserver(() => { if (shows()) { drawAll(); drawLive(); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-dark'] });
    const ask = () => { if (!frame) frame = requestAnimationFrame(drawLive); };

    /** Fit the paper to the window. The drawing keeps its own measure (dr.w wide), however wide it is shown. */
    function measure() {
      const pad = parseFloat(getComputedStyle(wrap).paddingLeft) * 2, fit = Math.min(wrap.clientWidth - pad, o.maxW || dr.w) / dr.w, k = fit * zoom;
      if (o.fill) dr.h = Math.min(o.maxH, Math.max(dr.h, Math.ceil(wrap.clientHeight / fit * 1.5), Math.ceil(endOfInk() + wrap.clientHeight / fit * .8)));      // always empty paper to scroll to
      const wide = Math.min(dr.w * k, wrap.clientWidth), tall = Math.min(Math.ceil(dr.h * k), wrap.clientHeight), sharp = Math.min(2, devicePixelRatio || 1);
      page.style.width = dr.w * k + 'px';
      page.style.height = dr.h * k + 'px';
      view.style.width = wide + 'px';
      view.style.height = tall + 'px';
      const second = hasPhotos();
      for (const c of [ink, live, photos, over]) {
        const on = second || c === ink || c === live, w = on ? Math.round(wide * sharp) : 1, h = on ? Math.round(tall * sharp) : 1;
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      }
      px = ink.width / wide * k;
      $('Zoom').textContent = Math.round(zoom * 100) + '%';
      $('ZoomOut').disabled = zoom <= ZOOMS[0];
      $('ZoomIn').disabled = zoom >= ZOOMS.at(-1);
    }
    const endOfInk = () => Math.max(0, ...dr.pics.map(p => p.y + p.h), dr.strokes.reduce((b, s) => Math.max(b, madeOf(s).box[3]), 0));
    function layout() { if (shows()) { measure(); look(); } }
    /** Draw the part of the paper that is in view: the sheet stays in the window while the paper scrolls. */
    function look() {
      scrolled = 0;
      if (!shows()) return;
      const p = page.getBoundingClientRect(), v = view.getBoundingClientRect(), u = dr.w / p.width;
      top = Math.max(0, (v.top - p.top) * u);
      left = Math.max(0, (v.left - p.left) * u);
      drawAll(); drawLive();
    }
    const lookSoon = () => { if (!scrolled) scrolled = requestAnimationFrame(look); };
    wrap.addEventListener('scroll', lookSoon, { passive: true });
    /** Zoom to z, and keep what is at (x, y) in the window where it is. */
    function zoomTo(z, x, y) {
      z = Math.max(ZOOMS[0], Math.min(ZOOMS.at(-1), z));
      if (!shows() || busy() || z === zoom) return;
      still();                                     // it would roll on to where that was before
      const a = page.getBoundingClientRect(), u = (x - a.left) / a.width, v = (y - a.top) / a.height;
      zoom = z;
      measure();
      const b = page.getBoundingClientRect();
      wrap.scrollLeft += b.left + u * b.width - x;
      wrap.scrollTop += b.top + v * b.height - y;
      look();
    }
    /** Zoom as far as wheel or fingers got by now: once per frame. */
    function zoomWish() {
      const w = wish;
      wish = null;
      if (!w) return;
      zoomTo(w.z, w.x, w.y);
      if (pan) Object.assign(pan, { x: w.x, y: w.y, left: wrap.scrollLeft, top: wrap.scrollTop });
    }
    /** One step in or out (0: back to 100 %), around the middle of the window. */
    function zoomBy(step) {
      const r = wrap.getBoundingClientRect(), z = !step ? 1 : step > 0 ? ZOOMS.find(v => v > zoom + .01) : ZOOMS.findLast(v => v < zoom - .01);
      if (z) zoomTo(z, r.left + r.width / 2, r.top + r.height / 2);
    }
    wrap.addEventListener('wheel', e => {
      still();
      if (!e.ctrlKey) return;
      e.preventDefault();                          // not the whole window
      const by = Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) / 100);
      if (!wish) requestAnimationFrame(() => { zoomWish(); });
      wish = { z: (wish?.z || zoom) * by, x: e.clientX, y: e.clientY };
    }, { passive: false });
    /** Something close to the bottom: more paper. */
    function grow() {
      const b = D.box(dr)[3], room = o.fill ? Math.max(ROOM, wrap.clientHeight * dr.w / page.getBoundingClientRect().width / 2) : ROOM;
      if (dr.h >= o.maxH || !(b > dr.h - room)) return;
      dr.h = Math.min(o.maxH, Math.max(dr.h, Math.ceil(b)) + MORE);
      layout();
    }

    // ------------------------------------------------------------- the buttons
    function tools() {
      const picks = held.tool === 'select', mine = picks ? [...(sel?.strokes || [])] : null, kind = held[held.tool];
      const same = key => (mine.every(s => s[key] === mine[0][key]) ? mine[0]?.[key] : null);
      const press = (key, on) => bar.querySelectorAll(`[data-${key}]`).forEach(b => {
        b.setAttribute('aria-pressed', String(on(b.dataset[key])));
        if (key === 'color' || key === 'size') b.disabled = !kind && !mine?.length;
      });
      press('tool', v => v === held.tool);
      press('kind', v => v === held.kind);
      press('color', v => (mine ? same('color') : kind?.color) === v);
      press('size', v => (mine ? same('size') : kind?.size) === +v);
      $('Shapes').hidden = held.tool !== 'shape';
      $('Solid').hidden = !CLOSED.includes(held.kind);
      $('Solid').setAttribute('aria-pressed', String(held.solid));
      $('Picked').hidden = !picks;
      $('Copy').disabled = $('Delete').disabled = !sel;
      $('Paste').disabled = !copied;
      $('Undo').disabled = !dr.undo.length;
      $('Redo').disabled = !dr.redo.length;
      live.dataset.tool = held.tool;
      if (document.activeElement?.disabled) o.focus?.();      // a greyed-out button would take the keys with it
    }
    function setTool(t) { held.tool = t; back = ''; if (t !== 'select') select(null); tools(); }
    const asNow = () => ({ strokes: dr.strokes, pics: dr.pics, paper: dr.paper, w: dr.w, h: dr.h });
    /** Keep the drawing as it is now, before a change. */
    function remember() {
      dr.undo.push(asNow());
      if (dr.undo.length > UNDO_MAX) dr.undo.shift();
      dr.redo = []; dr.dirty = true;
    }
    function undoRedo(isUndo) {
      const a = isUndo ? dr.undo : dr.redo, b = isUndo ? dr.redo : dr.undo;
      if (busy() || !ready() || !a.length) return;
      b.push(asNow());
      Object.assign(dr, a.pop());
      dr.dirty = true; sel = null;
      layout(); tools(); changed();
    }
    const papers = () => Object.entries(PAPER).map(([v, label]) => ({ label, checked: v === dr.paper, run: () => {
      if (v !== dr.paper && !busy() && ready()) { remember(); dr.paper = v; drawAll(); tools(); changed(); }
    } }));
    const under = (b, items) => { const r = b.getBoundingClientRect(); V.openContextMenu(r.left, r.bottom + 4, items); };
    const actions = {
      Solid: () => { held.solid = !held.solid; }, Undo: () => undoRedo(true), Redo: () => undoRedo(false),
      Copy: () => { copy(); document.execCommand('copy'); }, Paste: () => paste(), Delete: () => remove(),
      ZoomOut: () => zoomBy(-1), ZoomIn: () => zoomBy(1), Zoom: () => zoomBy(0),
      PaperPick: b => under(b, papers()),
      Add: () => {
        const f = Object.assign(document.createElement('input'), { type: 'file', multiple: true, accept: 'application/pdf,image/*' });
        f.onchange = () => o.pictures.files([...f.files]);
        f.click();
      },
    };
    bar.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || busy()) return;
      const { tool, kind, color, size } = b.dataset;
      if (tool) setTool(tool);
      else if (kind) held.kind = kind;
      else if (color || size) {
        const now = color ? { color } : { size: +size };
        if (held.tool !== 'select') Object.assign(held[held.tool], now);
        else if (sel?.strokes.size && ready() && sel) swap(s => ({ ...s, ...now }), p => p);
      } else actions[b.id.slice(o.id.length)]?.(b);
      tools();
    });

    // ------------------------------------------------------------- what is selected
    function select(s) {
      const some = s && (s.strokes.length || s.pics.length);
      sel = some ? { strokes: new Set(s.strokes), pics: new Set(s.pics), box: D.box(s), bare: bare(s) } : null;
      ask();
    }
    /** The box without the width of the ink: what must stay on the paper. */
    const bare = s => D.box({ strokes: [], pics: [...s.pics, ...s.strokes.map(({ pts }) => { let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < pts.length; i += 3) { l = Math.min(l, pts[i]); r = Math.max(r, pts[i]); t = Math.min(t, pts[i + 1]); b = Math.max(b, pts[i + 1]); } return { x: l, y: t, w: r - l, h: b - t }; })] });
    /** Where the selection is now, also while it hangs on the pointer. */
    const boxNow = () => { const m = drag?.m || { k: 1, x: 0, y: 0 }; return sel.box.map((v, i) => v * m.k + (i % 2 ? m.y : m.x)); };
    const gripSize = () => 16 * dr.w / page.getBoundingClientRect().width;
    /** Put something else in the place of what is selected, in the same order, as one step for Undo. */
    function swap(ofStroke, ofPic) {
      const strokes = [], pics = [], put = (list, chosen, fn, into) => list.map(x => { if (!chosen.has(x)) return x; const y = fn(x); into.push(y); return y; });
      remember();
      dr.strokes = put(dr.strokes, sel.strokes, ofStroke, strokes);
      dr.pics = put(dr.pics, sel.pics, ofPic, pics);
      drag = null;
      select({ strokes, pics });
      drawAll(); grow(); tools(); changed();
    }
    function remove() {
      if (!sel || busy() || !ready() || !sel) return;      // ready() may find the page changed: then nothing is selected
      remember();
      dr.strokes = dr.strokes.filter(s => !sel.strokes.has(s));
      dr.pics = dr.pics.filter(p => !sel.pics.has(p));
      sel = null;
      layout(); tools(); changed();
    }
    function copy() {
      if (!sel || busy()) return false;
      copied = { id: `${Date.now()}-${Math.random()}`, strokes: dr.strokes.filter(s => sel.strokes.has(s)), pics: dr.pics.filter(p => sel.pics.has(p)), base: o.pictures?.base() };
      tools();
      return true;
    }
    /** Things in a bare box, moved by (x, y): not over the edge of the paper. fit: made smaller when they are wider than it. */
    function fitting([l, t, r, b], x, y, fit = false) {
      const k = fit ? Math.min(1, dr.w / (r - l || 1), o.maxH / (b - t || 1)) : 1;
      const keep = (v, a, c, max) => Math.max(Math.min(0, -a), Math.min(Math.max(0, max - a - (c - a) * k), v));
      return { k, x: keep(x, l, r, dr.w) + l * (1 - k), y: keep(y, t, b, o.maxH) + t * (1 - k) };      // k is measured from the corner of the paper
    }
    /** Add strokes and pictures as one step, and select them. */
    function add(strokes, pics) {
      if (busy() || !ready(strokes.length > 0)) return false;
      remember();
      dr.strokes = [...dr.strokes, ...strokes];
      dr.pics = [...dr.pics, ...pics];
      held.tool = 'select'; back = '';
      select({ strokes, pics });
      grow(); layout(); tools(); changed();
      return true;
    }
    function paste() {
      if (!copied) return;
      // a picture belongs to one library: somebody else's page can't show it
      const pics = o.pictures && copied.base === o.pictures.base() ? copied.pics : [], { strokes } = copied;
      if (pics.length < copied.pics.length) V.toast(o.pictures ? 'Pictures stay behind: they belong to the notes they came from.' : 'Only handwriting can be pasted here, so the pictures stay behind.', 5000);
      if (!strokes.length && !pics.length) return;
      const box = bare({ strokes, pics }), seen = inView(box), m = fitting(box, seen ? 24 : left + 40 - box[0], seen ? 24 : top + 40 - box[1], true);
      add(strokes.map(s => D.movedStroke(s, m)), pics.map(p => D.movedPic(p, m)));
    }

    // ------------------------------------------------------------- the hand
    /** Where an event is on the paper, in the drawing's own measure. */
    function spot(e) {
      const r = page.getBoundingClientRect(), k = dr.w / r.width, keep = (v, max) => D.n1(Math.max(0, Math.min(max, v)));
      return [keep((e.clientX - r.left) * k, dr.w), keep((e.clientY - r.top) * k, dr.h)];
    }
    const force = e => (e.pointerType === 'pen' && stroke.tool === 'pen' && e.pressure > 0 ? Math.min(9, Math.round(e.pressure * 9)) : D.STEADY);
    const eventsOf = e => { const all = e.getCoalescedEvents?.() || []; return all.length ? all : [e]; };
    function addPoints(e) {
      if (shaping) { shaping.to = spot(e); stroke.pts = D.shape(shaping.kind, shaping.from, shaping.to, e.shiftKey); ask(); return; }
      for (const ev of eventsOf(e)) {
        const [x, y] = spot(ev), P = stroke.pts, n = P.length;
        if (n && Math.hypot(x - P[n - 3], y - P[n - 2]) < Math.min(1, 1 / zoom)) continue;
        P.push(x, y, force(ev));
      }
      ask();
    }
    function eraseTo(e) {
      const to = spot(e), left = dr.strokes.filter(s => !D.touches(s, erasing.at, to, 6 / Math.max(1, zoom)));
      erasing.at = to;
      if (left.length < dr.strokes.length) rubOut(left);
    }
    function rubOut(left) {
      if (!ready() || !erasing) return;
      if (!erasing.changed) { remember(); erasing.changed = true; sel = null; }
      dr.strokes = left;
      drawAll(); tools(); changed();
    }
    const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    /** Select: on the grip = bigger or smaller, on what is selected = move it, anywhere else = a new loop. */
    function selectFrom(e) {
      const at = spot(e), [l, t, r, b] = sel ? boxNow() : [];
      const grip = sel && far(at, [r, b]) <= gripSize() * (e.pointerType === 'mouse' ? 1 : 1.6);
      if (grip || (sel && at[0] >= l && at[0] <= r && at[1] >= t && at[1] <= b)) {
        drag = { at, grip, m: { k: 1, x: 0, y: 0 }, moved: false };
        return;
      }
      select(null);
      loop = [at];
    }
    function selectTo(e) {
      if (loop) { for (const ev of eventsOf(e)) loop.push(spot(ev)); ask(); return; }
      const at = spot(e), [l, t] = sel.bare, [L, T, r, b] = sel.box;
      if (!drag.moved) {
        if (far(at, drag.at) * page.getBoundingClientRect().width / dr.w < 4) return;      // a tap that trembles
        drag.moved = true;
        drawAll();                                 // without what hangs on the pointer now
      }
      if (drag.grip) {                             // the corner across stays where it is
        const w = r - L, h = b - T, k = ((at[0] - L) * w + (at[1] - T) * h) / (w * w + h * h);
        const m = Math.min(Math.max(k, .05, 12 / Math.max(w, h)), (dr.w - l) / Math.max(1, sel.bare[2] - l), (o.maxH - t) / Math.max(1, sel.bare[3] - t));
        drag.m = { k: m, x: l - l * m, y: t - t * m };
      } else drag.m = fitting(sel.bare, at[0] - drag.at[0], at[1] - drag.at[1]);
      ask();
    }
    function selectEnd() {
      const line = loop, d = drag;
      loop = null;
      const tapped = line ? line.every(p => far(p, line[0]) < 6) : !d.moved;
      if (d?.moved) {
        if (ready() && sel) swap(s => D.movedStroke(s, d.m), p => D.movedPic(p, d.m)); else { drag = null; drawAll(); }
        return;
      }
      drag = null;
      select(tapped ? D.pick(dr, line ? line[0] : d.at, gripSize() / 2) : D.inside(dr, line));
      if (!sel && back) { held.tool = back; back = ''; }      // the pen's button brought Select: a tap beside it ends that
    }
    function drop() { const was = drag; stroke = shaping = erasing = loop = drag = grab = null; if (was) drawAll(); drawLive(); tools(); }
    function finish() {
      if (stroke) {
        const s = stroke, small = shaping && far(shaping.from, shaping.to) < 4;
        stroke = shaping = null;
        if (!small && ready()) {
          remember();
          dr.strokes = [...dr.strokes, s];
          const h = dr.h;
          grow();
          if (dr.h === h) { if (hasPhotos()) drawAll(); else paint(ink.getContext('2d'), s); }
          changed();
        }
      } else if (loop || drag) selectEnd();
      else if (erasing && !erasing.changed) {      // it met no line: a solid shape under it goes (not sooner, or nothing could be rubbed out on one)
        const s = D.solidAt(dr.strokes, erasing.at);
        if (s) rubOut(dr.strokes.filter(q => q !== s));
      }
      erasing = grab = null;
      drawLive(); tools();
    }
    const middle = () => { const t = [...touching.values()], n = t.length; return { x: t.reduce((a, p) => a + p[0], 0) / n, y: t.reduce((a, p) => a + p[1], 0) / n, apart: n > 1 ? far(t[0], t[1]) : 0 }; };
    const hold = () => { const m = middle(); return { ...m, left: wrap.scrollLeft, top: wrap.scrollTop, start: m.apart, zoom, zooming: false }; };
    /** Fingers that do not draw: they push the paper, and two of them zoom when they move apart or together. */
    function push() {
      const m = middle();
      moveTo(pan.left - (m.x - pan.x), pan.top - (m.y - pan.y));      // from where it began: a window scrolls in whole pixels
      if (!m.apart || !pan.start) return;
      if (!pan.zooming && Math.abs(m.apart - pan.start) > 16) { pan.zooming = true; pan.start = m.apart; }
      if (!pan.zooming) return;
      const z = pan.zoom * m.apart / pan.start;
      if (!wish) requestAnimationFrame(() => { zoomWish(); });
      wish = { z, x: m.x, y: m.y };
    }
    function moveTo(x, y) {
      wrap.scrollLeft = x; wrap.scrollTop = y;
      trail.push([performance.now(), x, y]);
      if (trail.length > 8) trail.shift();
    }
    const still = () => { cancelAnimationFrame(gliding); gliding = 0; trail = []; };
    /** Let go while it moved: the paper rolls on and slows down, as pages do under a finger. */
    function glide() {
      const now = performance.now(), a = trail.find(p => now - p[0] < 100), b = trail.at(-1), dt = a ? b[0] - a[0] : 0;
      still();
      if (dt < 12 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      let [t, x, y] = b, vx = (x - a[1]) / dt, vy = (y - a[2]) / dt;
      const roll = at => {
        const d = Math.max(0, Math.min(40, at - t)), slow = Math.exp(-d / 325);
        t = at; x += vx * d; y += vy * d; vx *= slow; vy *= slow;
        wrap.scrollLeft = x; wrap.scrollTop = y;
        gliding = Math.hypot(vx, vy) > .03 ? requestAnimationFrame(roll) : 0;
      };
      gliding = requestAnimationFrame(roll);
    }
    let active = null;                       // the pointer that draws
    live.addEventListener('pointerdown', e => {
      e.preventDefault();
      still();
      if (!ready()) return;
      o.focus?.();
      if (V.putMenuAway(e)) { if (e.pointerType === 'touch') touching.set(e.pointerId, [e.clientX, e.clientY]); return; }      // (a second finger is still a second one)
      const pen = e.pointerType === 'pen';
      if (pen && !penSeen) { penSeen = true; tools(); o.penSeen?.(); }
      // the other end of the pen rubs out; the button on its side does what was chosen for it
      const end = pen && (e.button === 5 || !!(e.buttons & 32)), side = pen && !end && (e.button === 2 || !!(e.buttons & 2));
      if (e.pointerType === 'touch') {
        touching.set(e.pointerId, [e.clientX, e.clientY]);
        live.setPointerCapture(e.pointerId);
        if (active !== null && !touching.has(active)) return;     // the pen is writing: a hand coming down does nothing
        if (penSeen || touching.size > 1) {        // two fingers, or a hand beside the pen: scroll and zoom
          if (active !== null && touching.has(active)) { active = null; drop(); }
          pan = hold();
          return;
        }
        if (held.tool === 'hand') { pan = hold(); return; }
      } else if (active !== null) {
        if (!pen || !touching.has(active)) return;
        active = null; drop();                     // the hand came down just before the pen: its line goes
      }
      if (e.pointerType === 'mouse' && e.button === 1 || held.tool === 'hand' && e.button === 0 && !end) {
        pan = null; active = e.pointerId;
        live.setPointerCapture(e.pointerId);
        live.dataset.tool = 'hand';
        grab = { x: e.clientX, y: e.clientY, left: wrap.scrollLeft, top: wrap.scrollTop };
        return;
      }
      if (e.button !== 0 && !end && !side) return;
      const tool = end ? 'eraser' : side ? penButton() : held.tool;
      if (tool === 'none') return;
      pan = null;
      active = e.pointerId;
      live.setPointerCapture(e.pointerId);
      if (tool === 'eraser') { live.dataset.tool = tool; erasing = { at: spot(e), changed: false }; eraseTo(e); return; }
      if (tool === 'select') {
        if (held.tool !== 'select') { const was = held.tool; setTool('select'); back = was === 'eraser' ? 'pen' : was; }
        selectFrom(e);
        return;
      }
      if (!ready(true)) { active = null; return; }
      select(null);
      stroke = { tool: tool === 'marker' ? 'marker' : 'pen', color: held[tool].color, size: held[tool].size, pts: [], ...(zoom > 1 ? { fine: true } : {}), ...(tool === 'shape' && held.solid && CLOSED.includes(held.kind) ? { solid: true } : {}) };
      shaping = tool === 'shape' ? { kind: held.kind, from: spot(e), to: spot(e) } : null;
      addPoints(e);
    });
    live.addEventListener('pointermove', e => {
      if (touching.has(e.pointerId)) touching.set(e.pointerId, [e.clientX, e.clientY]);
      if (e.pointerId === active) { if (grab) moveTo(grab.left - (e.clientX - grab.x), grab.top - (e.clientY - grab.y)); else if (erasing) eraseTo(e); else if (stroke) addPoints(e); else if (loop || drag) selectTo(e); }
      else if (pan && touching.has(e.pointerId)) push();
    });
    function up(e) {
      touching.delete(e.pointerId);
      if (e.button === 1) wheelUp = performance.now();
      const zoomed = !!pan && (pan.zooming || pan.zoomed);
      if (pan && !touching.size && !zoomed) glide();
      pan = pan && touching.size ? { ...hold(), zoomed } : null;
      if (e.pointerId !== active) return;
      active = null;
      finish();                                    // also when the system took the pointer away: the line so far stays
    }
    live.addEventListener('pointerup', up);
    live.addEventListener('pointercancel', up);
    live.addEventListener('contextmenu', e => e.preventDefault());      // the button on the side of a pen
    new ResizeObserver(() => { if (shows() && !busy()) layout(); }).observe(wrap);

    // ------------------------------------------------------------- the keyboard and the clipboard
    /** A key pressed while this board is the one in use. True: it was for the board. */
    function key(e) {
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
      if (e.altKey) return false;
      const run = mod ? { z: () => undoRedo(!e.shiftKey), y: () => undoRedo(false), '=': () => zoomBy(1), '+': () => zoomBy(1), '-': () => zoomBy(-1), _: () => zoomBy(-1), 0: () => zoomBy(0) }[k]
        : sel && !busy() && { delete: remove, backspace: remove, escape: () => { select(null); tools(); } }[k];
      if (run) { still(); run(); } else if (mod || !rolls(e)) return false;
      e.preventDefault(); e.stopPropagation();
      return true;
    }
    /** The keys that scroll any page scroll the paper, unless they are for a button or a list. */
    function rolls(e) {
      const t = e.target, high = wrap.clientHeight * .9;
      if (busy() || !(t.contains(wrap) || wrap.contains(t) || (bar.contains(t) && e.key !== ' '))) return false;
      const by = { PageDown: high, PageUp: -high, ' ': e.shiftKey ? -high : high, ArrowDown: 60, ArrowUp: -60, Home: -1e9, End: 1e9 }[e.key];
      if (!by) return false;
      still();
      wrap.scrollTop += by;
      return true;
    }
    const mine = e => o.active() && !e.target.closest?.('input, textarea, select, [contenteditable]');
    for (const type of ['copy', 'cut']) document.addEventListener(type, e => {
      if (!mine(e) || !copy()) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', 'Handwriting');
      e.clipboardData.setData(CLIP, copied.id);        // so Ctrl+V knows that this is still what was copied last
      if (type === 'cut') remove();
    });
    document.addEventListener('paste', e => {
      if (!mine(e)) return;
      if (performance.now() - wheelUp < 300) return e.preventDefault();      // Linux pastes when the wheel is let go: it only moved the paper
      const files = [...(e.clipboardData?.files || [])];
      if (files.length && o.pictures) { e.preventDefault(); o.pictures.files(files); }
      else if (copied && e.clipboardData?.getData(CLIP) === copied.id) { e.preventDefault(); if (!busy()) paste(); }
      else V.toast(o.pictures ? 'Handwriting, pictures and PDFs can be pasted here.' : 'Only handwriting can be pasted here.');
    });

    return {
      /** What the toolbar has no room for on a phone (draw.css), for the phone's ⋯ menu (static/mobile.js): [icon, label, run]. */
      more: () => [o.pictures && ['picture', 'Add PDF or picture', () => actions.Add()], ['page', 'Paper…', () => under(bar, papers())],
        zoom !== 1 && ['find', 'Back to 100%', () => zoomBy(0)]].filter(Boolean),
      d: dr, layout, tools, undoRedo, finish, key, busy, penSeen: () => penSeen,
      /** Put a drawing on the board: nothing to undo, a tool that draws in the hand. same: it is the same one, changed elsewhere. */
      set(d, same = false) {
        Object.assign(dr, { strokes: [], pics: [], paper: 'plain', undo: [], redo: [], dirty: false }, d);
        active = null; stroke = shaping = erasing = loop = drag = grab = sel = pan = wish = null; touching.clear(); still();
        if (!same) { zoom = 1; if (['eraser', 'select', 'hand'].includes(held.tool)) held.tool = back || 'pen'; back = ''; }
        layout(); tools();
      },
      /** Something else took the place of the drawing (an earlier version): Undo brings this one back. */
      change(d) { remember(); Object.assign(dr, d); stroke = shaping = erasing = loop = drag = sel = null; layout(); tools(); },
      /** Pictures from outside. free: one to move about, selected and in view; else pages, one under the other from the end on. */
      addPictures(list, free) {
        if (free) {
          let y = top + 40;
          const pics = list.map(({ name, w, h }) => {
            const k = Math.min(1, 600 / w, 800 / h, (dr.w - 40) / w), p = { name, page: false, x: Math.round(Math.max(20, Math.min(dr.w - w * k - 20, left + 40))), y: Math.round(y), w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
            y += p.h + 24;
            return p;
          });
          return add([], pics);
        }
        if (busy() || !ready()) return false;
        let y = D.end(dr);
        const from = y = y ? Math.ceil(y) + 40 : 0, pics = [];
        for (const { name, w, h } of list) { const p = { name, page: true, x: 0, y, w: dr.w, h: Math.max(1, Math.round(dr.w * h / w)) }; pics.push(p); y += p.h + 24; }
        remember();
        dr.pics = [...dr.pics, ...pics];
        grow(); layout(); tools(); changed();
        still();
        wrap.scrollTop = from * page.getBoundingClientRect().width / dr.w;
        return true;
      },
      /** Give the memory back. */
      clear() {
        Object.assign(dr, { strokes: [], pics: [], undo: [], redo: [], dirty: false });
        stroke = shaping = erasing = loop = drag = sel = null; loaded.clear();
        for (const c of [ink, live, photos, over]) c.width = 1;
      },
    };
  };
})();
