/*
 * Verso tools (2026-12-18, the user's to-do list): built on window.VersoApp (app.js), like the desktop layer.
 *   Open to-dos   every unticked [ ] of every page in one list (GET /api/todos); click = go there, tick = done
 *   Backup        a .zip of the library (POST /api/backup) and restore from one (POST /api/backup/restore)
 *   Table grid    right-click / double-click a table in the preview: edit it as cells, Verso writes the text
 *   Smart paste   HTML from web pages / Word becomes Verso (static/convert.js); a web address pasted over
 *                 words links them. Each is its own tick box in Preferences; Ctrl+Shift+V = plain text.
 * Everything here goes through VersoApp.api (same headers, sign-in handling) and textContent: no HTML from
 * pages or pastes is ever put into Verso's own window.
 */
(() => {
  'use strict';
  const V = window.VersoApp;
  if (!V) return;
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const { src, toast, plural } = V;

  // ---------------------------------------------------------------- open to-dos
  let todos = [];
  async function loadTodos() {
    const r = await (await V.api('GET', '/api/todos')).json();
    todos = r.items;
    $('todoCount').textContent = todos.length ? (r.more ? `${todos.length}+` : todos.length) : '';
    return r;
  }
  function drawTodos() {
    const q = $('todoFilter').value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const shown = todos.filter(t => words.every(w => t.text.toLowerCase().includes(w) || t.name.toLowerCase().includes(w)));
    const list = $('todoList');
    list.textContent = '';
    let page = null;
    for (const t of shown) {
      if (t.name !== page) {
        page = t.name;
        const n = shown.filter(x => x.name === page).length;
        list.append(el('li', { className: 'todo-page' }, el('b', { textContent: page }),
          t.group ? el('small', { textContent: ' in ' + t.group.split('/').join(' › ') }) : '', el('span', { className: 'gcount', textContent: n })));
      }
      const box = el('input', { type: 'checkbox' });
      box.setAttribute('aria-label', 'Mark done: ' + t.text);
      box.onchange = () => tick(t, box);
      const go = el('button', { className: 'todo-text', textContent: t.text, title: `Open “${t.name}” at line ${t.line}` });
      go.onclick = () => goTo(t);
      list.append(el('li', { className: 'todo-item' }, el('label', { className: 'todo-tick' }, box), go));
    }
    if (!shown.length) list.append(el('li', { className: 'empty', textContent: todos.length ? 'No to-dos match' : 'No open to-dos: everything is ticked off.' }));
    $('todoSum').textContent = words.length ? `${shown.length} of ${plural(todos.length, 'to-do')}` : `${plural(todos.length, 'open to-do')} in ${plural(new Set(todos.map(t => t.name)).size, 'page')}`;
  }
  async function openTodos() {
    await V.save();
    V.openModal('todoModal');
    $('todoList').replaceChildren(el('li', { className: 'empty', textContent: 'Looking through your pages…' }));
    try { await loadTodos(); drawTodos(); } catch (e) { $('todoList').replaceChildren(el('li', { className: 'empty', textContent: 'Could not read the to-dos: ' + e.message })); }
    $('todoFilter').focus();
  }
  async function goTo(t) {
    V.closeModal('todoModal');
    if (V.state.current !== t.name) await V.openDoc(t.name);
    if (V.state.current === t.name) V.jumpTo(t.line, t.text.slice(0, 40));
  }
  /** Tick a to-do in its page. Only when the line still says what the list showed (the page may have changed). */
  const lineRe = t => new RegExp(String.raw`^(\s*(?:[-*+]\s+)?\[) (\]\s+)`);
  async function tick(t, box) {
    box.disabled = true;
    try {
      if (V.state.current === t.name) {
        const v = src.value, lines = v.split('\n'), line = lines[t.line - 1];
        const m = line !== undefined && lineRe(t).exec(line);
        if (!m || !line.includes(t.text)) throw new Error('the page changed; open it to tick this one');
        const at = lines.slice(0, t.line - 1).reduce((n, l) => n + l.length + 1, 0) + m[1].length;
        const [a, b] = [src.selectionStart, src.selectionEnd];
        V.replaceRange(at, at + 1, 'x', a, b);
        await V.save();
      } else {
        const r = await V.api('GET', '/api/docs/' + encodeURIComponent(t.name));
        const text = await r.text(), version = r.headers.get('X-Version');
        const lines = text.split('\n'), line = lines[t.line - 1];
        const m = line !== undefined && lineRe(t).exec(line);
        if (!m || !line.includes(t.text)) throw new Error('the page changed; open it to tick this one');
        lines[t.line - 1] = line.replace(lineRe(t), '$1x$2');
        await V.api('PUT', '/api/docs/' + encodeURIComponent(t.name), lines.join('\n'), { 'X-Base-Version': version });
      }
      todos = todos.filter(x => x !== t);
      $('todoCount').textContent = todos.length || '';
      drawTodos();
      toast('Done: ' + t.text.slice(0, 60));
    } catch (e) {
      box.checked = false; box.disabled = false;
      toast('Not ticked: ' + e.message, 5000);
    }
  }
  $('todoBtn').onclick = openTodos;
  $('todoFilter').addEventListener('input', drawTodos);
  $('todoFilter').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('todoList').querySelector('.todo-text')?.click(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('todoList').querySelector('.todo-text')?.focus(); }
  });
  $('todoList').addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...$('todoList').querySelectorAll('.todo-text')], k = all.indexOf(document.activeElement);
    if (k < 0) return;
    e.preventDefault();
    (all[k + (e.key === 'ArrowDown' ? 1 : -1)] || (e.key === 'ArrowUp' ? $('todoFilter') : all[k])).focus();
  });
  setTimeout(() => loadTodos().catch(() => {}), 1500);            // the count on the button
  window.addEventListener('verso:doc', () => { clearTimeout(loadTodos.t); loadTodos.t = setTimeout(() => loadTodos().catch(() => {}), 800); });

  // ---------------------------------------------------------------------- backup
  $('backupBtn').onclick = () => { $('backupResult').textContent = ''; V.openModal('backupModal'); };
  $('backupMake').onclick = async () => {
    const b = $('backupMake');
    b.disabled = true; b.textContent = 'Making the backup…';
    try {
      await V.save();
      const r = await V.api('POST', '/api/backup', JSON.stringify({ media: $('backupMedia').checked, history: $('backupHistory').checked }), { 'Content-Type': 'application/json' });
      const name = (r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'verso-backup.zip';
      const data = new Uint8Array(await r.arrayBuffer());
      await V.exportHooks.saveFile(name, data, 'application/zip');
      localStorage.setItem('verso.lastBackup', String(Date.now()));
    } catch (e) { toast('Backup failed: ' + e.message, 6000); } finally { b.disabled = false; b.textContent = 'Download backup'; }
  };
  $('backupRestore').onclick = () => $('restoreInput').click();
  $('restoreInput').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const out = $('backupResult');
    out.textContent = `Reading ${f.name}…`;
    try {
      await V.save();
      const r = await (await V.api('POST', '/api/backup/restore', f, { 'Content-Type': 'application/zip' })).json();
      const parts = [];
      parts.push(r.added.length ? `${plural(r.added.length, 'page')} came back` : 'No pages were missing');
      if (r.kept.length) parts.push(`${plural(r.kept.length, 'page')} you still have had other text in the backup: it is in ${r.kept.length === 1 ? 'that page’s' : 'their'} History (${r.kept.slice(0, 5).join(', ')}${r.kept.length > 5 ? '…' : ''})`);
      if (r.same) parts.push(`${plural(r.same, 'page')} already matched`);
      if (r.media) parts.push(`${plural(r.media, 'picture or video', 'pictures and videos')} came back`);
      if (r.history) parts.push(`${plural(r.history, 'earlier version')} went back into page History`);
      if (r.skipped.length) parts.push(`${plural(r.skipped.length, 'file')} in the .zip were damaged or not Verso files and were left out`);
      out.textContent = parts.join('. ') + '.';
      await V.loadList();
    } catch (err) { out.textContent = 'Not restored: ' + err.message; }
  });

  // ---------------------------------------------------------------- table grid
  // The nth table in the preview is the nth table node of Verso.parse (render keeps the order). Its source
  // lines: a `table:` line and the lines indented under it, or a run of lines starting with |.
  function tableNodes(text) {
    const out = [];
    const walk = nodes => {
      for (const n of nodes || []) {
        if (n.type === 'kw' && n.kw === 'table' && n.raw && n.raw.split('\n').some(r => r.trim())) out.push(n);
        walk(n.children);
        for (const it of n.items || []) walk(it.children);
      }
    };
    walk(Verso.parse(text).nodes);
    return out;
  }
  const indentOf = l => l.length - l.trimStart().length;
  /** { head: line index of `table:` or -1, first, last (row lines, inclusive), pad, bare } for a table node. */
  function tableSource(lines, node) {
    const at = node.line - 1, line = lines[at] ?? '';
    if (/^\s*table:/.test(line)) {
      const ind = indentOf(line);
      let last = at;
      for (let k = at + 1; k < lines.length; k++) {
        if (!lines[k].trim()) continue;
        if (indentOf(lines[k]) <= ind) break;
        last = k;
      }
      const firstRow = lines.slice(at + 1, last + 1).find(l => l.trim());
      return { head: at, first: at + 1, last, pad: firstRow ? firstRow.slice(0, indentOf(firstRow)) : ' '.repeat(ind + 2), bare: false };
    }
    let last = at;
    while (last + 1 < lines.length && lines[last + 1].trim().startsWith('|')) last++;
    return { head: -1, first: at, last, pad: line.slice(0, indentOf(line)), bare: true };
  }
  /** Split a row on | like verso.js splitPipes: not inside [..], `code`, or after a backslash. */
  function cells(row) {
    let r = row.trim();
    if (r.startsWith('|')) r = r.slice(1);
    if (r.endsWith('|') && !r.endsWith('\\|')) r = r.slice(0, -1);
    const parts = []; let cur = '', depth = 0;
    for (let k = 0; k < r.length; k++) {
      const ch = r[k];
      if (ch === '\\' && k + 1 < r.length) { cur += ch + r[++k]; continue; }
      if (ch === '`') { const j = r.indexOf('`', k + 1); if (j > 0) { cur += r.slice(k, j + 1); k = j; continue; } }
      if (ch === '[') depth++;
      if (ch === ']' && depth > 0) depth--;
      if (ch === '|' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    parts.push(cur.trim());
    return parts;
  }
  const SEP_RE = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;
  /** A cell typed in the grid: a | that would split the cell gets a backslash; new lines become spaces. */
  function cellText(s) {
    s = s.replace(/\s*\n\s*/g, ' ').trim();
    return cells('|' + s + '|').length > 1 ? s.replace(/(^|[^\\])\|/g, '$1\\|') : s;
  }

  // grid.align: one entry per column, '' / 'left' / 'center' / 'right' (Verso.tableAlign). grid.undo / grid.redo hold
  // copies of { rows, align, r, c }; typing in one cell counts as one step until you move or pause.
  const grid = { rows: [], align: [], hadSep: false, at: null, r: 0, c: 0, undo: [], redo: [], typing: null };
  const UNDO_MAX = 200, TYPING_PAUSE = 1500;
  function openGrid(index) {
    if (V.state.current === V.GUIDE) { toast('The guide cannot be changed: save a copy first'); return; }
    if (src.readOnly) { V.sayReadOnly(); return; }
    const text = src.value, node = tableNodes(text)[index];
    if (!node) { toast('Could not find that table in the text'); return; }
    const lines = text.split('\n'), at = tableSource(lines, node);
    const body = lines.slice(at.first, at.last + 1).filter(l => l.trim());
    const sep = body.find(l => SEP_RE.test(l.trim()));
    const rows = body.filter(l => !SEP_RE.test(l.trim())).map(cells);
    const w = Math.max(1, ...rows.map(r => r.length));
    grid.rows = rows.length ? rows.map(r => [...r, ...Array(w - r.length).fill('')]) : [['']];
    const al = sep ? Verso.tableAlign(sep.trim()) : [];
    grid.align = Array.from({ length: w }, (_, k) => al[k] || '');
    grid.hadSep = !!sep;
    grid.at = { ...at, text };
    grid.r = 0; grid.c = 0;
    grid.undo = []; grid.redo = []; grid.typing = null;
    drawGrid();
    V.openModal('gridModal');
    focusCell();
  }
  function drawGrid() {
    const t = $('gridTable');
    t.textContent = '';
    grid.rows.forEach((row, r) => {
      const tr = el('tr', { className: r === 0 ? 'grid-head' : '' });
      row.forEach((v, c) => {
        const ta = el('textarea', { value: v, rows: 1, spellcheck: true, className: grid.align[c] ? 'al-' + grid.align[c] : '' });
        ta.setAttribute('aria-label', `Row ${r + 1}, column ${c + 1}${r === 0 ? ' (header)' : ''}`);
        ta.oninput = () => {
          const now = Date.now(), ty = grid.typing;
          if (!ty || ty.r !== r || ty.c !== c || now - ty.t > TYPING_PAUSE) remember();
          grid.typing = { r, c, t: now };
          grid.rows[r][c] = ta.value;
        };
        ta.onfocus = () => { grid.r = r; grid.c = c; gridTools(); };
        ta.onkeydown = e => gridKey(e, r, c);
        tr.append(el('td', {}, ta));
      });
      t.append(tr);
    });
    gridTools();
  }
  /** Show the alignment of the column you are in, and whether Undo / Redo have anything to do. */
  function gridTools() {
    const cur = grid.align[grid.c] || '';
    document.querySelectorAll('#gridModal [data-grid^="align-"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.grid === 'align-' + (cur || 'auto'))));
    document.querySelector('#gridModal [data-grid="undo"]').disabled = !grid.undo.length;
    document.querySelector('#gridModal [data-grid="redo"]').disabled = !grid.redo.length;
  }
  const snapshot = () => ({ rows: grid.rows.map(r => [...r]), align: [...grid.align], r: grid.r, c: grid.c });
  /** Keep the table as it is now, before a change, so Undo can bring it back. */
  function remember() {
    grid.undo.push(snapshot());
    if (grid.undo.length > UNDO_MAX) grid.undo.shift();
    grid.redo = [];
    gridTools();
  }
  function undoRedo(back) {
    const from = back ? grid.undo : grid.redo, to = back ? grid.redo : grid.undo;
    if (!from.length) { toast(back ? 'Nothing to undo in this table' : 'Nothing to redo'); return; }
    to.push(snapshot());
    Object.assign(grid, from.pop());
    grid.typing = null;
    drawGrid(); focusCell();
  }
  function focusCell() { $('gridTable').rows[grid.r]?.cells[grid.c]?.querySelector('textarea')?.focus(); }
  function gridKey(e, r, c) {
    const h = grid.rows.length, w = grid.rows[0].length;
    let to = null;
    if (e.key === 'Tab') to = e.shiftKey ? (c > 0 ? [r, c - 1] : r > 0 ? [r - 1, w - 1] : null) : (c < w - 1 ? [r, c + 1] : r < h - 1 ? [r + 1, 0] : 'add');
    else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) to = r < h - 1 ? [r + 1, c] : 'add';
    else if (e.key === 'ArrowUp' && r > 0 && !e.target.value.slice(0, e.target.selectionStart).includes('\n')) to = [r - 1, c];
    else if (e.key === 'ArrowDown' && r < h - 1 && !e.target.value.slice(e.target.selectionEnd).includes('\n')) to = [r + 1, c];
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveGrid(); return; }
    else return;
    if (!to) return;
    e.preventDefault();
    grid.typing = null;
    if (to === 'add') { remember(); grid.rows.push(Array(w).fill('')); grid.r = h; grid.c = e.key === 'Tab' ? 0 : c; drawGrid(); }
    else [grid.r, grid.c] = to;
    focusCell();
  }
  function gridAction(kind) {
    if (kind === 'undo' || kind === 'redo') { undoRedo(kind === 'undo'); return; }
    const { r, c } = grid, w = grid.rows[0].length;
    if (kind === 'row-del' && grid.rows.length < 2) { toast('A table needs at least one row'); return; }
    if (kind === 'col-del' && w < 2) { toast('A table needs at least one column'); return; }
    if (kind.startsWith('align-') && (grid.align[c] || 'auto') === kind.slice(6)) { focusCell(); return; }
    remember();
    grid.typing = null;
    if (kind === 'row-above' || kind === 'row-below') { grid.rows.splice(kind === 'row-above' ? r : r + 1, 0, Array(w).fill('')); if (kind === 'row-below') grid.r++; }
    if (kind === 'col-left' || kind === 'col-right') {
      const at = kind === 'col-left' ? c : c + 1;
      grid.rows.forEach(row => row.splice(at, 0, ''));
      grid.align.splice(at, 0, '');
      if (kind === 'col-right') grid.c++;
    }
    if (kind === 'row-del') { grid.rows.splice(r, 1); grid.r = Math.min(r, grid.rows.length - 1); }
    if (kind === 'col-del') { grid.rows.forEach(row => row.splice(c, 1)); grid.align.splice(c, 1); grid.c = Math.min(c, w - 2); }
    if (kind.startsWith('align-')) { const a = kind.slice(6); grid.align[c] = a === 'auto' ? '' : a; }
    drawGrid(); focusCell();
  }
  function saveGrid() {
    const at = grid.at;
    if (src.value !== at.text) { toast('The page changed while the table was open: open the table again', 5000); V.closeModal('gridModal'); return; }
    const rows = grid.rows.filter((row, k) => k === 0 || row.some(v => v.trim()));
    const line = cs => at.pad + (at.bare ? `| ${cs.join(' | ')} |` : cs.join(' | ').trimEnd());
    // A row of only dashes would read as the alignment row and vanish from the preview: \- keeps it a row (it shows as -).
    const keep = cs => (SEP_RE.test(line(cs).trim()) ? cs.map(v => v.replace(/^(:?)-/, '$1\\-')) : cs);
    const out = rows.map(row => line(keep(row.map(cellText).map(v => v || ' '))));
    // The alignment row goes under the first row. A table that had one keeps it, even with every column back on Auto.
    if (grid.align.some(Boolean) || grid.hadSep) out.splice(1, 0, line(Verso.tableAlignRow(grid.align)));
    const lines = at.text.split('\n');
    const start = lines.slice(0, at.first).reduce((n, l) => n + l.length + 1, 0);
    const end = lines.slice(0, at.last + 1).reduce((n, l) => n + l.length + 1, 0) - 1;
    V.closeModal('gridModal');
    V.replaceRange(start, end, out.join('\n'), start);
    toast('Table saved. Ctrl+Z undoes it.');
  }
  document.querySelector('#gridModal .grid-tools').addEventListener('click', e => { const b = e.target.closest('[data-grid]'); if (b && !b.disabled) gridAction(b.dataset.grid); });
  document.querySelector('#gridModal .grid-tools').addEventListener('mousedown', e => e.preventDefault());   // keep the cell focused
  // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z inside the grid undo the grid's own steps (not the browser's per-box undo).
  $('gridModal').addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'z' || k === 'y') { e.preventDefault(); e.stopPropagation(); undoRedo(k === 'z' && !e.shiftKey); }
  });
  $('gridSave').onclick = saveGrid;
  document.querySelector('[data-close-grid]').onclick = () => V.closeModal('gridModal');
  const tableIndex = (doc, table) => [...doc.querySelectorAll('table.table')].indexOf(table);
  V.menuExtras.preview.push(e => {
    const t = e.target.closest?.('table.table');
    if (!t || V.state.current === V.GUIDE || src.readOnly) return [];
    const k = tableIndex(t.ownerDocument, t);
    return k < 0 ? [] : ['-', { label: 'Edit this table…', run: () => openGrid(k) }];
  });
  V.preview().then(doc => doc.addEventListener('dblclick', e => {
    const t = e.target.closest?.('table.table');
    if (!t || V.state.current === V.GUIDE) return;
    e.preventDefault();
    openGrid(tableIndex(doc, t));
  }));
  V.menuExtras.editor.push(() => {
    const line = src.value.slice(0, src.selectionStart).split('\n').length;
    const k = tableNodes(src.value).findIndex(n => { const s = tableSource(src.value.split('\n'), n); return line - 1 >= (s.head >= 0 ? s.head : s.first) && line - 1 <= s.last; });
    return k < 0 ? [] : [{ label: 'Edit this table in a grid…', run: () => openGrid(k) }];
  });

  // ---------------------------------------------------------------- smart paste
  const SMART = 'verso.smartPaste', LINKP = 'verso.linkPaste';
  const isOn = k => localStorage.getItem(k) !== '0';
  for (const [id, k] of [['smartPasteBox', SMART], ['linkPasteBox', LINKP]]) {
    const box = $(id);
    box.checked = isOn(k);
    box.addEventListener('change', () => localStorage.setItem(k, box.checked ? '1' : '0'));
  }
  /** Is the caret inside code (a ``` fence, or a code:/html:/css:/diagram: block)? Pastes stay as they are there. */
  function inCode(pos) {
    const lines = src.value.slice(0, pos).split('\n');
    let fence = null, rawInd = null;
    for (let k = 0; k < lines.length; k++) {
      const line = lines[k], last = k === lines.length - 1;
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !last) fence = null; continue; }
      if (f && !last) { fence = f[1]; continue; }
      if (rawInd !== null) { if (!line.trim() || indentOf(line) > rawInd) continue; rawInd = null; }
      const m = /^(\s*)(?:code|html|css|diagram)(?::|\s*$)/.exec(line);
      if (m && !last) rawInd = m[1].length;
    }
    return !!fence || rawInd !== null;
  }
  let plainNext = false;
  src.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'KeyV' || e.key.toLowerCase() === 'v')) plainNext = true;
  });
  const ONE_URL = /^(?:https?:\/\/|mailto:)[^\s<>"\]]+$/i;
  src.addEventListener('paste', e => {
    const plainOnly = plainNext;
    plainNext = false;
    if (e.defaultPrevented || !e.clipboardData) return;
    const text = e.clipboardData.getData('text/plain'), html = e.clipboardData.getData('text/html');
    const a = src.selectionStart, b = src.selectionEnd, sel = src.value.slice(a, b);
    if (plainOnly || inCode(a)) return;
    // a web address pasted over a few words on one line: make them a link
    if (isOn(LINKP) && sel.trim() && !sel.includes('\n') && sel.length <= 300 && ONE_URL.test(text.trim()) && !ONE_URL.test(sel.trim())) {
      e.preventDefault();
      const lead = sel.match(/^\s*/)[0], tail = sel.match(/\s*$/)[0];
      document.execCommand('insertText', false, `${lead}[${sel.trim().replace(/\]/g, '\\]')} -> ${text.trim()}]${tail}`);
      return;
    }
    if (!isOn(SMART) || !html || !VersoConvert.richEnough(html)) return;
    let verso;
    try { verso = VersoConvert.htmlToVerso(html); } catch { return; }
    if (!verso.trim()) return;
    e.preventDefault();
    // a block (heading, list, table…) must start on its own line
    const before = src.value.slice(0, a), multi = verso.includes('\n');
    const pre = !multi || !before.trim() || /\n[ \t]*\n[ \t]*$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    document.execCommand('insertText', false, pre + verso + (multi && src.value.slice(b, b + 1) && !src.value.slice(b).startsWith('\n') ? '\n' : ''));
    if (multi) toast('Pasted with its formatting. Ctrl+Z, then Ctrl+Shift+V, pastes plain text instead.', 4500);
  });
})();
