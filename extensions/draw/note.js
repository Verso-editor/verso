/*
 * Handwritten notes (Draw add-on): a page of its own kind. Instead of the text box you get paper, and every stroke is
 * one line of the page's text (static/verso.js ink), so saving, History, Sync, folders, sharing, locking and backups work
 * as for any page. The paper only shows that text: when the text changes from outside, the paper follows.
 * A picture under the ink is an ordinary upload, named in the text. A PDF becomes one picture per page, made here by pdf.js
 * (extensions/draw/vendor/pdfjs): the PDF itself goes nowhere.
 */
(() => {
  'use strict';
  const V = window.VersoApp, D = window.VersoDrawing, ink = window.Verso?.ink;
  if (!V || !D || !ink || document.getElementById('inkWrap')) return;
  const $ = id => document.getElementById(id), main = $('main'), { src } = V;
  const NEW = 'New handwritten note';
  // how long a note's text may get: a page can be 5 MB on disk, a character here is 3 bytes, and locking adds 78 %
  const full = () => last.length > (V.docCodec.plain(V.state.current) ? 1.6e6 : 0.9e6);

  $('editorWrap').insertAdjacentHTML('beforebegin', '<div class="draw-tools" id="inkTools"></div><div class="draw-wrap" id="inkWrap"></div>');
  let note = null, last = null, page = null;      // what is around the handwriting ({ before, after }); the text the paper shows, and whose
  const board = window.VersoBoard({ id: 'ink', tools: $('inkTools'), wrap: $('inkWrap'), maxW: 1200, maxH: ink.MAX_H, fill: true, ready, changed: write, active: () => paperShown() && !document.querySelector('.modal-backdrop:not([hidden])'),
    pictures: { url: name => V.renderOpts.mediaBase + encodeURIComponent(name), base: () => V.renderOpts.mediaBase, files: addFiles },
    focus: () => { if (document.activeElement !== document.body) document.activeElement?.blur(); } });
  const writing = () => !!note && !src.readOnly;

  /** The page's text changed, or another page opened: is it a note, and what is on it? */
  function follow(undoable = false) {
    const other = page !== V.state.current;              // two new notes have the same text, but not the same Undo
    if (other || src.value !== last) {
      const was = !!note && !other;
      page = V.state.current;
      last = src.value;
      note = V.state.current === V.GUIDE ? null : ink.page(last);
      main.classList.toggle('ink-page', !!note);         // before the paper is measured
      if (note) { const { w, h, paper, pics, strokes } = note, d = { w, h, paper, pics, strokes }; if (was && undoable) board.change(d); else board.set(d, was); } else board.clear();
    }
    main.classList.toggle('ink-locked', !!note && src.readOnly);
  }
  /** May the drawing change now? A full note takes no new stroke (more), but the eraser and Undo still work. */
  function ready(more = false) {
    follow();
    if (!note) return false;
    if (src.readOnly) { V.sayReadOnly(); return false; }
    if (more && full()) { V.toast('This note is full. Start a new one, or rub something out.', 5000); return false; }
    return true;
  }
  function write() {
    last = note.before + ink.write(board.d) + note.after;
    src.value = last;
    src.dispatchEvent(new Event('input'));
  }
  addEventListener('verso:text', () => follow());
  // before the editor itself hears of it (app.js onEdit): it asks what kind of page this is
  addEventListener('input', e => { if (e.target === src) follow(true); }, true);
  addEventListener('verso:rename', e => { if (page === e.detail.from) page = e.detail.to; if (adding?.page === e.detail.from) adding.page = e.detail.to; });
  addEventListener('verso:doc', e => { if (note && e.detail.name) $('inkWrap').scrollTop = 0; });

  // a line that is still being drawn is part of the page before it is left, or kept while signing in again
  const H = V.extHooks, { mayLeave, keepWork } = H;
  H.mayLeave = () => { if (note && board.busy()) board.finish(); return mayLeave?.() ?? true; };
  H.keepWork = () => { if (note && board.busy()) board.finish(); keepWork?.(); };
  H.handwritten = writing;
  H.phoneMenu = () => (paperShown() ? board.more() : []);
  const paperShown = () => writing() && $('inkWrap').clientWidth > 0;
  H.undo = back => { if (!paperShown()) return false; board.undoRedo(back); return true; };
  document.addEventListener('keydown', e => {
    if (!e.defaultPrevented && paperShown() && !e.target.closest?.('input, textarea, select, .modal-backdrop')) board.key(e);
  });

  // ------------------------------------------------------------- a PDF or a picture to write on
  const PDF_JS = '/ext/draw/vendor/pdfjs/', PDF_MAX = 200e6, WIDE = 2000, GAP = 24;      // WIDE: pixels across a page, sharp when zoomed in
  let adding = null;                                // the job that runs: { page, stop }
  const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const PICTURE = /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/;
  async function pdfReader() {
    const js = await import(PDF_JS + 'pdf.min.js');
    js.GlobalWorkerOptions.workerSrc = PDF_JS + 'pdf.worker.min.js';
    return js;
  }
  const blobOf = c => new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('the browser could not make the picture'))), 'image/webp', 0.9));
  /** Every page of a PDF as an uploaded picture. room: how much paper is left. -> { list: [{ name, w, h }], of: pages in the file } */
  async function pagesOf(file, room, job) {
    if (file.size > PDF_MAX) throw new Error('it is bigger than 200 MB');
    const js = await pdfReader();
    const task = js.getDocument({ data: await file.arrayBuffer(), useWasm: false, wasmUrl: PDF_JS, cMapUrl: PDF_JS + 'cmaps/', standardFontDataUrl: PDF_JS + 'fonts/', iccUrl: PDF_JS + 'icc/',
      disableWorkerRendering: true, verbosity: 0 });
    const list = [], stem = [...file.name.replace(/\.pdf$/i, '')].slice(0, 40).join('') || 'pdf', c = document.createElement('canvas');
    try {
      const pdf = await task.promise;
      for (let n = 1; n <= pdf.numPages; n++) {
        const p = await pdf.getPage(n), one = p.getViewport({ scale: 1 }), h = Math.round(board.d.w * one.height / one.width);
        room -= h + GAP;
        if (room < 0) break;
        V.toast(`Adding page ${n} of ${pdf.numPages}…`, 60000, { label: 'Stop', run: () => { job.stop = true; } });
        const viewport = p.getViewport({ scale: Math.min(WIDE / one.width, 8000 / one.height) });
        c.width = Math.max(1, Math.round(viewport.width)); c.height = Math.max(1, Math.round(viewport.height));
        await p.render({ canvas: c, viewport, background: '#ffffff' }).promise;
        const blob = await blobOf(c);
        p.cleanup();
        if (job.stop || V.state.current !== job.page) break;
        list.push({ name: await V.uploadMedia(blob, `${stem}-page-${n}.${blob.type === 'image/webp' ? 'webp' : 'png'}`, job.page), w: one.width, h: one.height });
      }
      return { list, of: pdf.numPages };
    } finally { c.width = 1; task.destroy(); }
  }
  async function pictureOf(file, page) {
    const url = URL.createObjectURL(file), img = new Image();
    try {
      img.src = url;
      await img.decode();
      return { name: await V.uploadMedia(file, file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}.${file.type.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`, page), w: img.naturalWidth || 600, h: img.naturalHeight || 400 };
    } finally { URL.revokeObjectURL(url); }
  }
  async function addFiles(files, sure = false) {
    if (!files.length || !ready()) return;
    if (adding) { V.toast('Wait until the last one is added.'); return; }
    if (!V.state.mayUpload) { V.toast('You are not allowed to add pictures here.', 5000); return; }
    const page = V.state.current;
    if (!sure && !V.docCodec.plain(page)) {
      V.toast('This note is locked, but a PDF or picture you add to it is not encrypted.', 12000, { label: 'Add it anyway', run: () => { if (V.state.current === page) addFiles(files, true); } });
      return;
    }
    const job = adding = { page, stop: false }, trouble = [];
    let done = false;
    const here = () => V.state.current === job.page && !job.stop;
    /** On the paper as soon as the pen is up. */
    const put = async (list, free) => {
      while (here() && board.busy()) await new Promise(r => setTimeout(r, 100));
      return here() && board.addPictures(list, free);
    };
    try {
      const photos = [];
      for (const f of files) {
        if (!here()) break;
        try {
          if (isPdf(f)) {
            const { list, of } = await pagesOf(f, ink.MAX_H - ink.end(board.d) - 40, job);
            if (!here()) break;
            if (list.length && !await put(list, false)) break;
            if (list.length < of) trouble.push(`Only the first ${list.length} of ${of} pages of ${f.name} fit in this note.`);
            done = done || list.length > 0;
          } else if (PICTURE.test(f.type)) photos.push(await pictureOf(f, job.page));
          else trouble.push(`${f.name} is not a PDF or a picture that can be shown here.`);
        } catch (e) {
          trouble.push(e.name === 'PasswordException' ? `${f.name} is protected with a password. Save a copy without one and add that.`
            : e.name === 'InvalidPDFException' ? `${f.name} is not a PDF, or it is damaged.` : `Could not add ${f.name}: ${e.message}`);
        }
      }
      if (photos.length && await put(photos, true)) done = true;
      if (V.state.current !== job.page) trouble.push('You went to another page, so what was being added is left out. Add it again there.');
    } finally { adding = null; }
    V.toast(trouble.join(' ') || (done ? 'Added. Undo takes it away again.' : 'Stopped: nothing was added.'), trouble.length ? 8000 : 4000);
  }
  const wrap = $('inkWrap');
  wrap.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files') && writing()) { e.preventDefault(); wrap.classList.add('drop-hint'); } });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('drop-hint'));
  wrap.addEventListener('drop', e => {
    wrap.classList.remove('drop-hint');
    if (e.dataTransfer.files.length && writing()) { e.preventDefault(); addFiles([...e.dataTransfer.files]); }
  });

  // ------------------------------------------------------------- the ways in
  /** A new note, in folder `group`. It has no title line: the page's name is its title. */
  async function start(group = '') {
    const text = ink.write({ paper: 'lined', w: 1000, h: 1400, strokes: [] }) + '\n';
    if (await V.newDoc('Handwritten note', text, group) === false) return;
    if (main.classList.contains('view-read')) V.setView('write');
  }
  const btn = Object.assign(document.createElement('button'), { id: 'newInk', textContent: NEW, onclick: () => start() });
  btn.dataset.help = 'A page you write on by hand, with a pen, a finger or the mouse. It saves by itself and lives in your folders like any page.';
  $('newDoc').before(btn);
  V.menuExtras.new.push(group => [{ cmd: 'new-ink', label: group ? NEW + ' in this folder' : NEW, run: () => start(group) }]);
  dispatchEvent(new CustomEvent('verso:newkinds'));
  follow();
})();
