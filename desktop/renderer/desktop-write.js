/* Verso desktop - writing aids:
 *   Outline (Ctrl+Shift+O): the page's headings; click one to go there; the one you are in is marked.
 *   [[ page links: typing [[ lists your pages; Enter or Tab puts the name in.
 *   Ctrl+click a [[link]] or [text -> address] in the text to open it.
 *   Double-click the preview to jump to that spot in the text.
 *   Focus mode (F9): only the text, centred, the line you type on stays in the middle of the screen. */
(() => {
  'use strict';
  const { P, $, el, command, fuzzy } = window.Desktop;
  const src = P.src;

  // ---------------------------------------------------------------- outline
  const ol = el('ol', { className: 'dt-outline-list' });
  const outline = el('aside', { className: 'dt-outline', id: 'dtOutline', hidden: localStorage.getItem('verso.desktop.outline') !== '1' },
    el('p', { className: 'dt-side-head', textContent: 'Outline' }), ol);
  $('work').before(outline);
  let heads = [];

  /** Headings with their line numbers, skipping code/html/css blocks (a # there is not a heading). */
  function scan(text) {
    const out = [];
    let skipIndent = -1;
    text.split('\n').forEach((line, i) => {
      const indent = line.length - line.trimStart().length, t = line.trim();
      if (skipIndent >= 0) { if (!t || indent > skipIndent) return; skipIndent = -1; }
      if (/^(code|html|css)\s*:/.test(t)) { skipIndent = indent; return; }
      let m;
      if (i < 40 && (m = /^title\s*:\s*(.+)$/.exec(t)) && !out.length) out.push({ level: 0, text: m[1], line: i + 1 });
      else if ((m = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/.exec(t))) out.push({ level: m[1].length, text: m[2].replace(/[*/_=~`]/g, ''), line: i + 1 });
    });
    return out;
  }
  function drawOutline() {
    if (outline.hidden) return;
    heads = scan(src.value);
    ol.replaceChildren(...heads.map(h => el('li', { className: `dt-h dt-h${h.level}`, textContent: h.text, title: `Line ${h.line}`, onclick: () => P.jumpTo(h.line) })));
    if (!heads.length) ol.append(el('li', { className: 'dt-empty', textContent: 'No headings yet. Start a line with # to add one.' }));
    markOutline();
  }
  function markOutline() {
    if (outline.hidden || !heads.length) return;
    const line = src.value.slice(0, src.selectionStart).split('\n').length;
    let k = -1;
    heads.forEach((h, i) => { if (h.line <= line) k = i; });
    [...ol.children].forEach((li, i) => li.classList.toggle('on', i === k));
  }
  let outlineTimer = 0;
  src.addEventListener('input', () => { clearTimeout(outlineTimer); outlineTimer = setTimeout(drawOutline, 250); });
  ['click', 'keyup'].forEach(ev => src.addEventListener(ev, markOutline));
  addEventListener('verso:doc', drawOutline);
  command('outline', 'Show / hide the outline', 'Ctrl+Shift+O', () => {
    outline.hidden = !outline.hidden;
    localStorage.setItem('verso.desktop.outline', outline.hidden ? '0' : '1');
    drawOutline();
    syncTool();
  }, 'View');

  // ------------------------------------------------------- [[ autocomplete
  const lk = { open: false, items: [], sel: 0, from: 0 };
  const box = el('ul', { className: 'suggest dt-links', role: 'listbox', hidden: true });
  box.setAttribute('aria-label', 'Pages');
  $('editorWrap').append(box);
  function linkContext() {
    if (src.selectionStart !== src.selectionEnd) return null;
    const pos = src.selectionStart, before = src.value.slice(Math.max(0, pos - 120), pos);
    const m = /\[\[([^\]\n|[]*)$/.exec(before);
    return m ? { prefix: m[1], from: pos - m[1].length } : null;
  }
  function closeLinks() { lk.open = false; box.hidden = true; }
  function updateLinks() {
    const c = linkContext();
    if (!c || P.state.current === P.GUIDE) { closeLinks(); return; }
    const q = c.prefix.trim();
    lk.items = P.state.docs.map(d => ({ d, m: fuzzy(q, d.name) })).filter(r => r.m && r.d.name !== P.state.current)
      .sort((a, b) => b.m.score - a.m.score).slice(0, 12).map(r => r.d);
    if (!lk.items.length) { closeLinks(); return; }
    lk.from = c.from; lk.sel = 0; lk.open = true;
    drawLinks();
    const xy = P.caretXY(c.from - 2);
    box.style.left = Math.max(0, xy.x + src.offsetLeft) + 'px';
    box.style.top = (xy.y + xy.h + src.offsetTop + 2) + 'px';
    box.hidden = false;
  }
  function drawLinks() {
    box.replaceChildren(...lk.items.map((d, i) => {
      const li = el('li', { className: i === lk.sel ? 'on' : '', role: 'option' }, el('span', { textContent: d.name }), el('small', { textContent: d.group || '' }));
      li.onmousedown = e => { e.preventDefault(); acceptLink(i); };
      return li;
    }));
    box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function acceptLink(i) {
    const d = lk.items[i];
    closeLinks();
    if (!d) return;
    const pos = src.selectionStart, after = src.value.slice(pos, pos + 2);
    // auto-closing pairs usually typed the ]] already: step over it
    if (after === ']]') { P.replaceRange(lk.from, pos, d.name); src.setSelectionRange(lk.from + d.name.length + 2, lk.from + d.name.length + 2); }
    else P.replaceRange(lk.from, pos, d.name + ']]');
  }
  // microtask: auto-closing pairs insert '[]' and only then put the caret between them
  src.addEventListener('input', () => queueMicrotask(updateLinks));
  // close a little later (a click on the list must land first), and only if the editor did not get focus back:
  // a stale close from an earlier blur used to hide a list that had just opened
  src.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== src) closeLinks(); }, 150));
  src.addEventListener('scroll', () => { if (lk.open) updateLinks(); });
  // capture: runs before the editor's own Enter/Tab handling
  src.addEventListener('keydown', e => {
    if (!lk.open || e.isComposing) return;
    const keys = { ArrowDown: 1, ArrowUp: -1 };
    if (e.key in keys) lk.sel = (lk.sel + keys[e.key] + lk.items.length) % lk.items.length, drawLinks();
    else if (e.key === 'Enter' || e.key === 'Tab') acceptLink(lk.sel);
    else if (e.key === 'Escape') closeLinks();
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);

  // ----------------------------------------------- Ctrl+click opens a link
  function linkAt(pos) {
    const v = src.value, s = v.lastIndexOf('\n', pos - 1) + 1, nl = v.indexOf('\n', pos), line = v.slice(s, nl < 0 ? v.length : nl), at = pos - s;
    for (const m of line.matchAll(/\[\[([^\]\n]*)\]\]/g)) if (at >= m.index && at <= m.index + m[0].length) return { doc: m[1].split('|')[0].trim() };
    for (const m of line.matchAll(/\[([^\]\n]*?)->\s*([^\]\s]+)\s*\]/g)) if (at >= m.index && at <= m.index + m[0].length) return { url: m[2] };
    return null;
  }
  src.addEventListener('click', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const l = linkAt(src.selectionStart);
    if (!l) return;
    if (l.doc) {
      if (P.state.docs.some(d => d.name === l.doc)) P.openDoc(l.doc);
      else P.newDoc(l.doc, `title: ${l.doc}\n\n`).then(() => P.toast(`Created “${l.doc}”`));
    } else if (/^(https?:|mailto:)/i.test(l.url)) window.open(l.url, '_blank', 'noopener');
    else if (/^#/.test(l.url)) P.toast('That link goes to a heading on this page');
  });
  const hint = $('writeHint');
  if (hint && !hint.textContent) hint.textContent = 'Ctrl+click a link to open it';

  // --------------------------------------------- preview double-click → text
  P.preview().then(doc => doc.addEventListener('dblclick', e => {
    const b = e.target.closest?.('[data-line]');
    if (!b) return;
    if (document.querySelector('#main').classList.contains('view-read')) P.setView('split');
    P.jumpTo(+b.dataset.line);
  }));
  const rh = $('readHint');
  if (rh && !rh.textContent) rh.textContent = 'Double-click to jump to the text';

  // ------------------------------------------------------------- focus mode
  function typewriter() {
    if (!document.documentElement.classList.contains('dt-focus')) return;
    const xy = P.caretXY(src.selectionStart);
    const want = src.scrollTop + xy.y - src.clientHeight * 0.42;
    if (Math.abs(want - src.scrollTop) > 4) src.scrollTop = Math.max(0, want);
  }
  src.addEventListener('input', () => requestAnimationFrame(typewriter));
  src.addEventListener('keyup', e => { if (/^(Arrow|Page|Enter)/.test(e.key)) typewriter(); });
  const exitBtn = el('button', { className: 'dt-focus-exit', textContent: 'Leave focus mode (F9)', onclick: () => toggleFocus() });
  document.body.append(exitBtn);
  // Keeps the view it starts in: Side by side stays side by side (text + preview), only the bars go.
  function toggleFocus() {
    const root = document.documentElement, on = !root.classList.contains('dt-focus');
    root.classList.toggle('dt-focus', on);
    if (!$('main').classList.contains('view-read')) src.focus();
    if (on) typewriter();
    exitBtn.textContent = VersoKeys.text('Leave focus mode (F9)');
    syncTool();
  }
  command('focus', 'Focus mode (only the text)', 'F9', toggleFocus, 'View');

  function syncTool() {
    document.querySelector('.dt-tool[data-cmd="outline"]')?.classList.toggle('on', !outline.hidden);
    document.querySelector('.dt-tool[data-cmd="focus"]')?.classList.toggle('on', document.documentElement.classList.contains('dt-focus'));
  }
  window.Desktop.syncTool = syncTool;
  window.Desktop.scanHeadings = scan;
})();
