/*
 * Draw add-on for the Verso editor: write and sketch with a pen, a finger or the mouse (extensions/draw/manifest.json).
 * The drawing itself (its lines, its .svg file) is drawing.js; this is the window. Saving uploads a NEW picture each
 * time and puts its name in the page through the normal edit path, so Ctrl+Z, History, sharing and Sync work as for
 * any picture and an older drawing is never written over. Builds on window.VersoApp (static/app.js).
 */
(() => {
  'use strict';
  const V = window.VersoApp, D = window.VersoDrawing;
  if (!V || !D || document.getElementById('drawModal')) return;
  const $ = id => document.getElementById(id);
  const { src, toast } = V;

  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-backdrop" id="drawModal" hidden>
      <div class="modal draw-modal" id="drawBox" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="drawTitle">
        <header class="modal-head"><b id="drawTitle">Draw</b><button class="find-close" id="drawClose" data-close aria-label="Close">✕</button></header>
        <div class="draw-tools" id="drawTools"></div>
        <div class="draw-wrap" id="drawWrap"></div>
        <footer class="draw-foot"><span class="draw-note" id="drawNote"></span>
          <button class="pbtn" id="drawCancel">Cancel</button><button class="pbtn primary" id="drawSave">Save</button></footer>
      </div>
    </div>`);
  const modal = $('drawModal'), wrap = $('drawWrap');
  // the open drawing. from: the picture being changed ('' = a new one)
  const dr = { page: '', from: '', saving: false, asking: 0, kept: false };
  const board = window.VersoBoard({ id: 'draw', tools: $('drawTools'), wrap, maxH: D.MAX_H, ready: () => !dr.saving, changed: buttons, penSeen: () => note(), active: () => isOpen(),
    focus: () => $('drawBox').focus({ preventScroll: true }) });
  const d = board.d;
  const isOpen = () => !modal.hidden;
  const unsaved = () => board.busy() || (d.dirty && !!(d.strokes.length || dr.from));
  function buttons() { $('drawSave').disabled = !d.strokes.length || !d.dirty || dr.saving; }
  function note() {
    const locked = !V.docCodec.plain(dr.page) ? 'This page is locked, but pictures and drawings on it are not encrypted. ' : '';
    $('drawNote').textContent = locked + (board.penSeen() ? 'The pen draws; a finger scrolls.' : 'Draw with a pen, a finger or the mouse.');
  }

  // ------------------------------------------------------------- open, save, close
  function mayDraw() {
    if (V.state.current === V.GUIDE) { toast('The guide cannot be changed: save a copy first'); return false; }
    if (V.noTyping()) return false;
    if (!V.state.mayUpload) { toast('You are not allowed to add pictures here, so a drawing could not be saved.', 5000); return false; }
    return !!V.state.current;
  }
  function show(from, was) {
    if (isOpen()) return;
    Object.assign(dr, { page: V.state.current, from, saving: false, kept: false });
    $('drawTitle').textContent = from ? 'Change drawing' : 'Draw';
    calm();
    modal.hidden = false;
    wrap.scrollTop = 0;
    board.set(was || { w: Math.round(Math.max(320, Math.min(1000, wrap.clientWidth - 24))), h: Math.max(400, Math.min(1200, wrap.clientHeight - 24)) });
    buttons(); note();
    $('drawClose').focus();
  }
  const start = () => { if (mayDraw()) show('', null); };
  async function change(name) {
    if (!mayDraw()) return;
    if (!D.places(src.value, name).length) { toast('This drawing is shown through HTML or a variable, so it can’t be changed from here.', 5000); return; }
    const page = V.state.current;
    let was = null;
    try { was = D.read(await (await V.api('GET', V.renderOpts.mediaBase + encodeURIComponent(name))).text()); }
    catch (e) { toast('Could not open the drawing: ' + e.message, 5000); return; }
    if (V.state.current !== page) return;
    if (!was) { toast('This picture was not made with Draw, or it is damaged, so it can’t be changed here.', 5000); return; }
    show(name, was);
  }
  function close() {
    modal.hidden = true;
    board.clear();
    src.focus();
  }
  function calm() {
    clearTimeout(dr.asking); dr.asking = 0;
    $('drawCancel').textContent = 'Cancel'; $('drawCancel').classList.remove('confirm');
  }
  /** Cancel, ✕ and Esc: with something drawn, the first press asks. */
  function cancel() {
    if (dr.saving) return;
    if (!unsaved() || dr.asking) { calm(); close(); return; }
    $('drawCancel').textContent = 'Throw it away?'; $('drawCancel').classList.add('confirm');
    dr.asking = setTimeout(calm, 4000);
  }
  const two = n => String(n).padStart(2, '0');
  function fileName(t = new Date()) {            // the time too: two devices never give two drawings one name
    return `drawing-${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}-${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}.svg`;
  }
  async function save() {
    if (dr.saving || !d.dirty || !d.strokes.length || board.busy()) return;
    const lost = () => (V.state.current !== dr.page ? `This drawing belongs to “${V.pageLabel(dr.page)}”. Open that page, then save it.`
      : dr.from && !D.places(src.value, dr.from).length ? 'The drawing is no longer in the page, so there is nothing to change. Undo that in the text, then save again.' : '');
    if (lost()) { toast(lost(), 6000); return; }
    dr.saving = true; calm(); buttons();
    try {
      const svg = D.write(d);
      if (svg.length > D.MAX_BYTES) { toast('This drawing is too big for one picture. Rub out a part and put it in a second drawing.', 6000); return; }
      const file = new Blob([svg], { type: 'image/svg+xml' });
      const name = await V.uploadMedia(file, fileName(), dr.page);
      if (lost()) { toast(lost(), 6000); return; }              // the page changed while it was sent: keep it open
      if (src.readOnly) { V.sayReadOnly(); return; }
      const from = dr.from, at = from ? D.places(src.value, from) : [];
      close();
      if (!from) V.insertMedia(`image: ${name}`);
      else {
        const a = at[0][0], b = at.at(-1)[1];                   // one edit, so one Ctrl+Z
        let text = '', k = a;
        for (const [s, e] of at) { text += src.value.slice(k, s) + name; k = e; }
        V.replaceRange(a, b, text, a);
      }
      toast(from ? 'Drawing changed. Ctrl+Z brings the old one back.' : 'Drawing added. Double-click it to change it.', 4000);
    } catch (e) { toast('Could not save the drawing: ' + e.message, 6000); }
    finally { dr.saving = false; if (isOpen()) buttons(); }
  }
  $('drawSave').onclick = save;
  $('drawCancel').onclick = $('drawClose').onclick = cancel;
  modal.addEventListener('keydown', e => {
    if (board.key(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) cancel(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); save(); }
  });
  // another page, or closing the window, waits until the drawing is saved or thrown away
  V.extHooks.mayLeave = () => {
    if (!isOpen() || !unsaved() || dr.kept || V.state.current !== dr.page) return true;
    toast('Your drawing is not saved yet: press Save or Cancel first.', 5000);
    return false;
  };
  // signed out while drawing: the page reloads. The drawing waits in this tab, like typed text (app.js keepUnsaved)
  const KEPT = 'verso.drawing', WHO = document.querySelector('meta[name="verso-user"]')?.content || '';
  V.extHooks.keepWork = () => {
    if (!isOpen() || !unsaved()) return;
    board.finish();
    const { page, from } = dr, { w, h, strokes, paper } = d;
    try { sessionStorage.setItem(KEPT, JSON.stringify({ who: WHO, page, from, d: { w, h, strokes, paper } })); dr.kept = true; } catch { /* full: the browser asks before it leaves */ }
  };
  V.extHooks.restoreWork = async () => {
    let k = null;
    try { k = JSON.parse(sessionStorage.getItem(KEPT)); } catch { /* none */ }
    if (!k || k.who !== WHO || isOpen() || (V.isShared(k.page) && !V.sharedInfo(k.page))) return;     // as restoreText
    sessionStorage.removeItem(KEPT);
    if (V.state.current !== k.page) await V.openDoc(k.page);
    if (V.state.current !== k.page || src.readOnly) return;
    show(k.from, k.d);
    d.dirty = true; buttons();
    toast('Your drawing is back: it was kept while you signed in again.', 6000);
  };
  addEventListener('verso:rename', e => { if (dr.page === e.detail.from) dr.page = e.detail.to; });
  addEventListener('verso:doc', () => { if (isOpen() && !unsaved() && !dr.saving) close(); });

  if (V.state.current) V.extHooks.restoreWork();      // the editor was up before this file

  // ------------------------------------------------------------- the ways in
  V.addSnippet(['Media', '✎', 'Drawing', 'draw', '', 'Write or sketch with a pen, a finger or the mouse'], start);
  document.querySelector('#toolbar [data-snippet="upload"]').insertAdjacentHTML('afterend', '<button data-snippet="draw" title="Write or sketch with a pen, a finger or the mouse">Draw</button>');
  const OURS = /^drawing-[\w-]+\.svg$/;
  /** The drawing a click in the preview is on ('' = none). Only its name says so here: change() checks the file. */
  function drawingAt(e) {
    const img = e.target.closest?.('img');
    const url = img?.getAttribute('src') || '';
    if (!url.startsWith(V.renderOpts.mediaBase)) return '';
    let name = '';
    try { name = decodeURIComponent(url.slice(V.renderOpts.mediaBase.length)); } catch { /* odd address */ }
    return OURS.test(name) ? name : '';
  }
  const canChange = () => V.state.current !== V.GUIDE && !src.readOnly;
  V.menuExtras.preview.push(e => {
    const name = canChange() && drawingAt(e);
    return name ? ['-', { label: 'Change this drawing…', run: () => change(name) }] : [];
  });
  V.menuExtras.editor.push(() => {
    const v = src.value, a = src.selectionStart, from = v.lastIndexOf('\n', a - 1) + 1, to = v.indexOf('\n', a);
    const name = /image:[ \t]*(drawing-[\w-]+\.svg)/.exec(v.slice(from, to < 0 ? v.length : to))?.[1];
    return name && canChange() ? [{ label: 'Change this drawing…', run: () => change(name) }] : [];
  });
  V.preview().then(doc => doc.addEventListener('dblclick', e => {
    const name = drawingAt(e);
    if (!name) return;
    e.preventDefault(); e.stopPropagation();       // in a table: the drawing, not also the table's grid
    change(name);
  }, true));
})();
