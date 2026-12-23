/* Verso editor app */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const src = $('src'), hl = $('hl'), frame = $('preview'), main = $('main');
  const GUIDE = '\u0000guide';
  const CONTAINER_KW = new Set(['more', 'columns', 'column', 'cards', 'card', 'tabs', 'tab', 'steps', 'step',
    'table', 'code', 'html', 'css', 'quote', 'center', 'right', 'diagram']);

  const state = { docs: [], groups: [], renaming: new Set(), selected: new Set(), selecting: false, anchor: null, current: null, saved: '', saveTimer: 0, renderTimer: 0, saving: null, guideText: '',
    version: null,      // the page version the editor holds (server mtime_ns); every save says it was based on it
    conflict: null,     // set when a save was refused (409): autosave pauses until the user chooses
    snap: null,         // ask the server to keep a version before the next save ('restore', 'replace')
    textHits: null, searchTimer: 0,
    mayWrite: true,     // web app with several people: false = reading only (static/signin/people.js)
    mayUpload: true,    // the same, for adding pictures
    shared: [] };       // pages other people share with you: { id, name, owner, can: 'read' | 'edit', modified }

  // ------------------------------------------------------------------ server
  // Web app: whose library this tab shows. Sent along, so a tab left open never works on the pages of someone
  // who signed in later with the same browser (server.py guard).
  const WHO = document.querySelector('meta[name="verso-user"]')?.content || '';
  const BASE_HEADERS = { 'X-Verso': '1', ...(WHO ? { 'X-Verso-Who': WHO } : {}) };
  async function api(method, path, body, headers = {}) {
    const res = await fetch(path, { method, body, headers: { ...BASE_HEADERS, ...headers } });
    if (!res.ok) {
      let data = {};
      try { data = await res.json(); } catch { /* not json */ }
      // the Sign in add-on (auth.py): this browser's session ended (signed out elsewhere, expired) - the
      // reload shows the sign-in page. What was typed is kept in History on the server only after a save,
      // so the unsaved text goes to localStorage first.
      if (res.status === 401 && data.signin) { keepUnsaved(); location.reload(); }
      throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
    }
    return res;
  }
  /** What add-ons and parts of the web app offer each other, e.g. extHooks.signinTools (static/signin/signin.js). */
  const extHooks = {};
  const jpost = (path, obj) => api('POST', path, JSON.stringify(obj), { 'Content-Type': 'application/json' }).then(r => r.json());
  const docUrl = name => '/api/docs/' + encodeURIComponent(name);

  // Web app with several people (core/people.js): a page someone shares with you is called "@<whose>/<page>"
  // ("/" is never in a page name). It opens and saves like your own, but it can't be renamed, moved, locked,
  // shared on or deleted here, has no History here, and may be read-only. state.shared is filled by
  // static/signin/people.js; empty in the desktop app.
  const isShared = name => typeof name === 'string' && name.startsWith('@') && name.includes('/');
  const pageLabel = name => (isShared(name) ? name.slice(name.indexOf('/') + 1) : name);
  const sharedInfo = name => state.shared.find(d => d.id === name);
  /** Where a page's own pictures are: your uploads, or those of the person whose page it is. */
  const mediaBaseOf = name => (isShared(name) ? `/shared-media/${name.slice(1, name.indexOf('/'))}/${encodeURIComponent(pageLabel(name))}/` : '/media/');
  const readOnly = () => src.readOnly;
  const mayChange = name => (isShared(name) ? sharedInfo(name)?.can === 'edit' : name === GUIDE || state.mayWrite);
  /** The list of shared pages, or what this person may do, was loaded again: does it still fit the open page? */
  function refreshAccess() {
    const name = state.current;
    if (!name || state.conflict) return;
    const can = mayChange(name);
    if (!can && unsaved()) { showConflict({ refused: true }); return; }   // typed and not saved: ask, keep it on screen
    if (src.readOnly === can) { src.readOnly = !can; emit('text'); if (renderPreview.waits) renderPreview(true); showSaveState(); setStatus(can ? 'Saved' : 'Read only'); }
  }

  /** A message at the bottom. With `action` ({ label, run }) the whole message is a button: a click runs it
   *  (e.g. "Open" after an export). It stays while the pointer is on it. */
  function toast(msg, ms = 2600, action = null) {
    const t = $('toast');
    t.replaceChildren(msg);
    t.classList.toggle('has-action', !!action);
    t.onclick = action ? () => { t.hidden = true; action.run(); } : null;
    if (action) { t.append(el('span', { className: 'toast-action', textContent: action.label })); t.setAttribute('role', 'button'); t.tabIndex = 0; }
    else { t.removeAttribute('role'); t.removeAttribute('tabindex'); }
    t.hidden = false;
    const hide = () => { clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms); };
    t.onmouseenter = () => clearTimeout(toast.t);
    t.onmouseleave = hide;
    t.onkeydown = e => { if (action && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.onclick(); } };
    hide();
  }
  /** How the page stands: the Save button's icon and description say it; only trouble is written out beside it. */
  function setStatus(text, err = false) {
    const s = $('status'), b = $('saveBtn'), by = autosaveOn ? 'Saving is automatic, a click saves at once (Ctrl+S)' : 'Click to save (Ctrl+S)';
    s.textContent = text; s.classList.toggle('err', err);
    b.hidden = !text;
    window.VersoIcons.set(b, err ? 'warn' : text === 'Read only' ? 'eye' : text === 'Saved' ? 'saved' : 'save',
      err || text === 'Read only' ? text : text === 'Saved' ? 'Saved' : `${text}\n${by}`);
  }

  // --------------------------------------------------------------- doc list
  function ago(t) {
    const s = Date.now() / 1000 - t;
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
    return new Date(t * 1000).toLocaleDateString();
  }

  // Pages can sit in groups (stored in groups.json by the server; page names and files never change).
  // Select mode (button, Ctrl+click or Shift+click) adds checkboxes and a bar to move or delete many.
  const collapsed = new Set(JSON.parse(localStorage.getItem('verso.collapsed') || '[]'));
  const saveCollapsed = () => localStorage.setItem('verso.collapsed', JSON.stringify([...collapsed]));
  const K = window.VersoKeys;            // what each key does: static/keys.js
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const isMac = navigator.platform.startsWith('Mac');
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

  // ---------------------------------------------------------------- help
  // Any control with data-help="…" (what it is for and, for boxes you type in, an example) gets a small ⓘ at its
  // side while its menu or window is open. The text shows when the pointer is on the ⓘ, when it is clicked or
  // tapped, or when Tab brings you to the control; never by just passing over the control itself. Buttons next to
  // each other share one ⓘ. Add-ons and the desktop app just set data-help. The text is filled in with textContent.
  const helpTip = el('div', { className: 'help-tip', id: 'helpTip', role: 'tooltip', hidden: true });
  document.body.append(helpTip);
  const helpOf = new WeakMap(), helpIcons = new WeakMap();      // ⓘ -> its controls, place -> its ⓘ
  let helpFor = null, helpByTab = false;
  const nameOf = t => (t.getAttribute('aria-label') || t.textContent).trim();
  function showHelp(t, owners = [t]) {
    if (!t.getClientRects().length) return;
    if (helpFor && helpFor !== t) hideHelp();
    helpFor = t;
    const words = o => ('ownKeys' in o.dataset ? o.dataset.help : K.text(o.dataset.help));      // data-own-keys: its keys are not in the table
    const seen = owners.filter(o => (o.dataset.help || o.dataset.tip) && !o.hidden);
    helpTip.textContent = seen.length === 1 ? words(seen[0]) || tipOf(seen[0])      // text only, never HTML
      : seen.map(o => (o.tagName === 'BUTTON' ? `${nameOf(o)}: ` : '') + words(o)).join('\n');
    helpTip.hidden = !seen.length;
    if (!t.dataset.tip) t.setAttribute('aria-describedby', 'helpTip');       // an icon button already has these words as its name
    const r = t.getBoundingClientRect(), w = helpTip.offsetWidth, h = helpTip.offsetHeight, gap = 8;
    const below = r.bottom + gap + h <= innerHeight || r.top - gap - h < 0;
    helpTip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    helpTip.style.top = (below ? Math.max(8, Math.min(r.bottom + gap, innerHeight - h - 8)) : r.top - gap - h) + 'px';
  }
  function hideHelp() {
    if (helpFor) helpFor.removeAttribute('aria-describedby');
    helpFor = null; helpTip.hidden = true;
  }
  // A button that is only an icon (data-tip, icons.js) says what it is for when the pointer rests on it, or Tab reaches it.
  // Not on a touch screen, and not while a menu is open.
  let tipSoon = 0, tipLast = -1e9;
  const tipOf = t => (isMac ? K.text(t.dataset.tip).replace(/\bCtrl\b/g, '⌘') : K.text(t.dataset.tip));
  const menuOpen = () => !!document.querySelector('.menu:not([hidden])');
  document.addEventListener('pointerover', e => {
    const t = e.pointerType === 'touch' ? null : e.target.closest?.('[data-tip]') || null;
    if (t && t === helpFor) return;
    clearTimeout(tipSoon);
    if (helpFor?.dataset.tip) { hideHelp(); tipLast = performance.now(); }
    if (t) tipSoon = setTimeout(() => { if (t.isConnected && t.matches(':hover') && !menuOpen()) showHelp(t); }, performance.now() - tipLast < 400 ? 60 : 450);      // sliding along a row: at once
  });
  /** Where the ⓘ of a control goes: { at, inside }. */
  function helpPlace(t) {
    const p = t.parentElement;
    if (t.tagName === 'BUTTON') {
      const seg = p.closest('[class*="seg"]'), label = seg && seg.previousElementSibling;
      if (!seg && t.closest('.menu, .theme-menu')) return { at: t, inside: true };
      if (seg) return label && label.matches('.menu-label') ? { at: label, inside: true } : { at: seg };
      return { at: [...p.children].filter(b => b.tagName === 'BUTTON' && b.dataset.help).pop() };
    }
    if (t.matches('input, select, textarea')) {
      const label = t.closest('label') || (t.id && document.querySelector(`label[for="${t.id}"]`)) || (t.previousElementSibling?.matches('.help-mark') ? t.previousElementSibling : null);
      if (label) return label.dataset.help ? null : { at: label, inside: true };
      return getComputedStyle(p).display === 'grid' ? null : { at: t };
    }
    return { at: t, inside: true };
  }
  function drawHelp() {
    const places = new Map();
    for (const t of document.querySelectorAll(':is(.menu, .theme-menu, .modal-backdrop):not([hidden]) [data-help]')) {
      const p = helpPlace(t);
      if (!p) continue;
      if (!places.has(p.at)) places.set(p.at, { ...p, owners: [] });
      places.get(p.at).owners.push(t);
    }
    for (const { at, inside, owners } of places.values()) {
      let i = helpIcons.get(at);
      if (!i) { i = el('span', { className: 'help-i' }); i.setAttribute('aria-hidden', 'true'); helpIcons.set(at, i); }
      helpOf.set(i, owners);
      const off = !inside && owners.every(o => o.hidden);
      if (i.hidden !== off) i.hidden = off;
      if (inside ? i.parentElement !== at : at.nextElementSibling !== i) { if (inside) at.append(i); else at.after(i); }
    }
  }
  new MutationObserver(list => {
    if (list.some(m => !(m.target.closest && m.target.closest('.editor-wrap, #docList, #helpTip')))) drawHelp();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-help'] });
  const helpIcon = e => e.target.closest?.('.help-i') || null;
  document.addEventListener('pointerover', e => {
    const i = helpIcon(e);
    if (i && e.pointerType !== 'touch') showHelp(i, helpOf.get(i));
    else if (helpFor && helpFor.matches('.help-i') && i !== helpFor) hideHelp();
  });
  addEventListener('click', e => {                // the ⓘ is inside the row: it must not tick or run it
    const i = helpIcon(e);
    if (!i) return;
    e.preventDefault(); e.stopImmediatePropagation();
    showHelp(i, helpOf.get(i));
  }, true);
  addEventListener('pointerdown', e => { helpByTab = false; clearTimeout(tipSoon); if (!helpIcon(e)) hideHelp(); }, true);
  document.documentElement.addEventListener('pointerleave', () => { clearTimeout(tipSoon); hideHelp(); });
  addEventListener('blur', hideHelp);
  document.addEventListener('focusin', e => {
    const t = e.target.closest?.('[data-help], [data-tip]');
    if (t && helpByTab) showHelp(t); else if (helpFor && t !== helpFor) hideHelp();
  });
  document.addEventListener('focusout', () => hideHelp());
  for (const ev of ['input', 'scroll', 'resize', 'wheel']) addEventListener(ev, hideHelp, { capture: true, passive: true });
  document.addEventListener('keydown', e => { helpByTab = e.key === 'Tab'; clearTimeout(tipSoon); if (!helpByTab) hideHelp(); }, true);

  async function loadList() {
    const [docs, groups] = await Promise.all([api('GET', '/api/docs').then(r => r.json()), api('GET', '/api/groups').then(r => r.json())]);
    state.docs = docs; state.groups = groups.groups;
    api('GET', '/api/trash').then(r => r.json()).then(r => setBinCount(r.items.length)).catch(() => {});
    const names = new Set(docs.map(d => d.name));
    for (const n of state.selected) if (!names.has(n)) state.selected.delete(n);
    renderList();
  }

  // Folders nest: a folder is a path, "Work/Projects" (server.py valid_group). Helpers for paths:
  const leaf = g => g.slice(g.lastIndexOf('/') + 1);
  const parentOf = g => (g.includes('/') ? g.slice(0, g.lastIndexOf('/')) : '');
  const isUnder = (x, g) => x === g || x.startsWith(g + '/');      // g itself or a folder inside it
  const showPath = g => g.split('/').join(' › ');
  const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  /** Every folder in tree order (parents before their folders, each level sorted), with its depth. */
  function folderTree() {
    const kids = new Map();
    for (const g of state.groups) { const p = parentOf(g); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(g); }
    const out = [];
    const walk = (p, depth) => { for (const g of (kids.get(p) || []).sort((x, y) => byName(leaf(x), leaf(y)))) { out.push({ g, depth }); walk(g, depth + 1); } };
    walk('', 0);
    return out;
  }
  const INDENT = 16;

  // ---------------------------------------------- sort, pins and tags (2026-12-18)
  // Sort (the ⇅ button / right-click): pages in every folder and outside them; folders by name (Z-A reverses them).
  // Pinned pages (pins.json on the server, shared with the desktop app) are listed again at the top.
  // Tags come from a page's `tags:` line; the chips under the search box filter the list by one tag.
  const SORTS = { changed: 'Last changed first', oldest: 'Oldest change first', name: 'Name, A to Z', 'name-desc': 'Name, Z to A' };
  let sortBy = SORTS[localStorage.getItem('verso.sort')] ? localStorage.getItem('verso.sort') : 'changed';
  const docOrder = (a, b) => (sortBy === 'name' ? byName(a.name, b.name) : sortBy === 'name-desc' ? byName(b.name, a.name)
    : sortBy === 'oldest' ? a.modified - b.modified : b.modified - a.modified);
  const folderOrder = (x, y) => (sortBy === 'name-desc' ? byName(leaf(y), leaf(x)) : byName(leaf(x), leaf(y)));
  function setSort(how) {
    if (!SORTS[how]) return;
    sortBy = how; localStorage.setItem('verso.sort', how);
    renderList();
  }
  function sortItems() {
    return [{ head: 'Sort pages by' }, ...Object.entries(SORTS).map(([k, label]) => ({ label, checked: k === sortBy, run: () => setSort(k) }))];
  }
  async function setPinned(names, on) {
    try {
      await jpost('/api/pin', { names, pinned: on });
      await loadList();
      toast(on ? (names.length === 1 ? `Pinned “${names[0]}” to the top` : `Pinned ${plural(names.length, 'page')}`) : 'Unpinned');
    } catch (e) { toast('Pin failed: ' + e.message); }
  }
  const tagKey = t => t.toLocaleLowerCase();
  function renderTagBar() {
    const bar = $('tagBar'), counts = new Map();
    for (const d of state.docs) for (const t of d.tags || []) {
      const k = tagKey(t);
      counts.set(k, { label: counts.get(k)?.label || t, n: (counts.get(k)?.n || 0) + 1 });
    }
    if (state.tag && !counts.has(state.tag)) state.tag = null;
    bar.hidden = !counts.size;
    bar.replaceChildren(...[...counts].sort((a, b) => byName(a[1].label, b[1].label)).map(([k, { label, n }]) => {
      const on = state.tag === k;
      const b = el('button', { className: 'tag-chip' + (on ? ' on' : ''), textContent: '#' + label },
        el('span', { className: 'tag-n', textContent: n }));
      b.setAttribute('aria-pressed', on);
      b.dataset.help = on ? 'Showing only pages with this tag. Click again to show every page.'
        : `Show only the pages tagged ${label}. A page gets tags from a line at its top, e.g. tags: work, ${label}`;
      b.onclick = () => { state.tag = on ? null : k; renderList(); };
      return b;
    }));
  }

  function renderList() {
    const q = $('search').value.trim().toLowerCase();
    const ul = $('docList'), box = document.activeElement, before = ul.contains(box) ? rows().map(r => r.dataset.row) : null;
    if (box?.matches('#docList :is(.dname-edit, .gname-edit)') && !box.done) return;   // a name is being typed in the list (a save or sync landed): the list is drawn when that ends
    ul.textContent = '';
    ul.classList.toggle('selecting', state.selecting);
    renderTagBar();
    const tag = state.tag;
    const match = d => d.name.toLowerCase().includes(q) && (!tag || (d.tags || []).some(t => tagKey(t) === tag));
    const filtering = !!q || !!tag;
    const direct = new Map(state.groups.map(g => [g, []]));
    const loose = [];
    for (const d of [...state.docs].sort(docOrder)) (d.group && direct.has(d.group) ? direct.get(d.group) : loose).push(d);
    const pinned = state.docs.filter(d => d.pinned && match(d)).sort(docOrder);
    if (pinned.length) {
      ul.append(el('li', { className: 'loose-head pin-head', textContent: 'Pinned' }));
      for (const d of pinned) ul.append(docItem(d, false, 0, true));
    }
    const inside = g => state.groups.filter(x => isUnder(x, g)).flatMap(x => direct.get(x));   // its pages and its folders' pages
    const hasKids = g => state.groups.some(x => x.startsWith(g + '/'));
    state.visible = [];
    let shownGroups = 0;
    const render = (p, depth) => {
      const kids = state.groups.filter(g => parentOf(g) === p).sort(folderOrder);
      for (const g of kids) {
        const all = inside(g);
        if (filtering && !all.some(match)) continue;
        shownGroups++;
        const open = filtering || !collapsed.has(g);
        ul.append(groupHeader(g, all, open, depth));
        if (!open) continue;
        render(g, depth + 1);                                   // its folders first, then its pages
        for (const d of direct.get(g).filter(match)) ul.append(docItem(d, true, depth + 1));
        if (!all.length && !hasKids(g)) {
          const empty = el('li', { className: 'folder-empty', textContent: 'Empty' });
          empty.dataset.drop = g;
          empty.style.setProperty('--ind', (depth + 1) * INDENT + 'px');
          ul.append(empty);
        }
      }
    };
    render('', 0);
    const looseHits = loose.filter(match);
    if ((shownGroups || pinned.length) && looseHits.length) {
      const head = el('li', { className: 'loose-head', textContent: 'Not in a folder' });
      head.dataset.drop = '';
      ul.append(head);
    }
    for (const d of looseHits) ul.append(docItem(d, false));
    if (state.groups.length) {          // only shows while dragging (app.css); the text is set when a drag starts
      const out = el('li', { className: 'drop-out', textContent: 'Drop here to take pages out of their folder' });
      out.dataset.drop = '';
      ul.append(out);
    }
    const theirs = tag ? [] : state.shared.filter(d => d.name.toLowerCase().includes(q)).sort(docOrder);
    if (theirs.length) {
      ul.append(el('li', { className: 'loose-head shared-head', textContent: 'Shared with you' }));
      for (const d of theirs) ul.append(sharedItem(d));
    }
    const textHits = q && state.textHits?.q === $('search').value.trim() ? state.textHits.results : null;
    if ((!state.docs.length && !theirs.length) || (filtering && !theirs.length && !state.visible.length && !shownGroups && !textHits?.length)) {
      if (filtering) ul.append(el('li', { className: 'empty', textContent: q ? (textHits ? 'No matches' : 'No page names match…') : 'No pages with this tag' }));
      else ul.append(el('li', { className: 'empty first' }, 'No pages yet', el('button', { className: 'pbtn primary new-first', textContent: 'New note', onclick: () => newDoc() })));
    }
    if (textHits?.length) {
      ul.append(el('li', { className: 'loose-head', textContent: `In the text of ${plural(textHits.length, 'page')}` }));
      for (const r of textHits) ul.append(textHit(r, q));
    }
    extHooks.listDrawn?.();             // Sync puts its marks on the rows
    drawRowKeys(before);
    renderBulkBar();
  }

  // -------------------------------------------------- the page list with the keyboard
  // One row of the list is the one the keys are for: rowAt = its data-row ('n:Page', 'p:' its Pinned copy, 'g:Folder',
  // 's:' shared, 'h:' a search hit). Tab goes to that row, the arrows to the others. The list is drawn anew all the time
  // (saving, Sync, selecting): the row keeps the focus, and when it is gone the next one gets it.
  let rowAt = '', reach = null, takeBack = null, deleting = false;
  const rows = () => [...$('docList').querySelectorAll('li[data-row]')];
  const rowPage = li => (/^[nph]:/.test(li?.dataset.row || '') ? li.dataset.row.slice(2) : null);      // a page of your own
  function drawRowKeys(before) {
    const list = rows(), named = new Map(list.map(li => [li.dataset.row, li]));
    if (before && !named.has(rowAt)) {
      const k = before.indexOf(rowAt);
      rowAt = k < 0 ? '' : before.slice(k).find(r => named.has(r)) || before.slice(0, k).reverse().find(r => named.has(r)) || '';
    }
    for (const li of $('docList').children) li.setAttribute('role', li.dataset.row ? 'treeitem' : 'none');
    for (const li of list) li.tabIndex = -1;
    const li = named.get(rowAt) || $('docList').querySelector('li.active[data-row]') || list[0];
    if (li) li.tabIndex = 0;
    if (before && li) { drawRowKeys.back = true; li.focus({ preventScroll: true }); drawRowKeys.back = false; }
  }
  function goToRow(li) {
    if (!li) return;
    for (const r of $('docList').querySelectorAll('li[tabindex="0"]')) r.tabIndex = -1;
    li.tabIndex = 0; li.focus();
  }
  $('docList').addEventListener('focusin', e => {
    const li = e.target.closest('li[data-row]');
    if (li) rowAt = li.dataset.row;
    // the ring is only for the keyboard; a row that is drawn anew keeps what it had
    if (!drawRowKeys.back && e.target.matches('li, button')) $('docList').classList.toggle('by-keys', e.target.matches(':focus-visible'));
  });
  /** Shift + arrow: select from the row where it began to the next page; going back lets go again. */
  function reachTo(li, step) {
    const list = rows(), pages = list.filter(rowPage), at = list.indexOf(li);
    const next = k => list.slice(step > 0 ? k + 1 : 0, step > 0 ? undefined : Math.max(0, k))[step > 0 ? 'find' : 'findLast'](rowPage);
    const to = next(at);
    if (!to && !rowPage(li)) return;
    const from = reach && reach.at === li.dataset.row ? pages.find(r => r.dataset.row === reach.from) : null;
    if (!from) reach = { from: (rowPage(li) ? li : to).dataset.row, before: new Set(state.selected) };
    const end = to || li, a = pages.indexOf(from || (rowPage(li) ? li : to)), b = pages.indexOf(end);
    state.selected.clear();
    for (const n of reach.before) state.selected.add(n);
    for (const r of pages.slice(Math.min(a, b), Math.max(a, b) + 1)) state.selected.add(rowPage(r));
    const now = reach = { ...reach, at: end.dataset.row };
    state.anchor = rowPage(pages[a]);
    goToRow(end);
    setSelecting(true);
    reach = now;
  }
  /** Del in the list: the selected pages (asks once more when there are several), else the page or folder you are on. */
  async function deleteHere(li, repeat) {
    if (repeat || deleting) return;                      // a key held down is not a second yes
    const names = state.selecting ? [...state.selected] : [];
    if (names.length > 1) {
      if (!$('bulkDelete').classList.contains('confirm')) toast(`Press ${K.pretty(K.keys('page-delete'))} again to move ${plural(names.length, 'page')} to the bin`, 3000);
      await deleteSelected();
      return;
    }
    const name = names[0] || rowPage(li);
    if (!name) { if (li?.dataset.group) askDeleteFolder(li, li.dataset.group); return; }
    await deletePages([name]);
  }
  /** Rename what you are on in the list, else the open page. */
  function renameHere() {
    const li = document.activeElement?.closest?.('#docList li[data-row]'), kind = li?.dataset.row[0];
    if (kind === 'g') renameGroupInline(li, li.dataset.group);
    else if (kind === 'n' || kind === 'p') renameDocInline(li, rowPage(li));
    else if (!li) startRename();
  }
  /** A key in the page list. True = it was for the list. */
  function listKey(e) {
    if (e.target.closest('input:not([type=checkbox]), select, #moveMenu')) return false;
    const li = e.target.closest('#docList li[data-row]'), name = rowPage(li), g = li?.dataset.group;
    if (K.hit('page-delete', e)) { if (!li && !state.selected.size) return false; deleteHere(li, e.repeat); return true; }
    if (!li) return false;
    const list = rows(), at = list.indexOf(li), mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') { reach = null; state.visible.forEach(n => state.selected.add(n)); if (state.visible.length) setSelecting(true); return true; }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z' && takeBack) { takeBack(); return true; }
    if (mod || e.altKey) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && e.shiftKey) { reachTo(li, step); return true; }
    if (e.shiftKey) return false;
    if (step) { goToRow(list[at + step]); return true; }
    if (e.key === 'Home' || e.key === 'End') { goToRow(list.at(e.key === 'Home' ? 0 : -1)); return true; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const open = li.querySelector('.gtoggle')?.getAttribute('aria-expanded') === 'true', right = e.key === 'ArrowRight';
      if (g && open !== right && !$('search').value.trim() && !state.tag) li.querySelector('.gtoggle').click();      // while filtering every folder is open
      else if (right) { if (g && list[at + 1]?.dataset.row !== undefined) goToRow(list[at + 1]); }
      else { const up = g ? parentOf(g) : li.dataset.row[0] === 'n' && state.docs.find(d => d.name === name)?.group; if (up) goToRow(list.find(r => r.dataset.group === up)); }
      return true;
    }
    if (e.target.closest('button')) return false;           // Enter and Space press the button
    if (e.key === 'Enter') {
      if (g) li.querySelector('.gtoggle').click();
      else if (name === state.current && li.dataset.row[0] !== 'h') src.focus();         // it is open already: go and write
      else if (name && li.dataset.row[0] !== 'h') openDoc(name);
      else li.click();
      return true;
    }
    if (e.key === ' ') {
      reach = null;
      if (g) { const box = li.querySelector('.gsel'); if (!box.disabled) box.click(); } else if (name) toggleSelect(name);
      return true;
    }
    return false;
  }

  /** The row of a page someone shares with you: it only opens. */
  function sharedItem(d) {
    const li = el('li', { className: 'shared-item' }, el('span', { className: 'dname', textContent: d.name,
      title: `${d.name}: shared by ${d.owner}, ${d.can === 'edit' ? 'you can change it' : 'you can only read it'}` }),
    el('span', { className: 'dfill' }), el('span', { className: 'dtime', textContent: d.can === 'edit' ? d.owner : `${d.owner} · read` }));
    li.classList.toggle('active', d.id === state.current);
    li.dataset.name = d.id;
    li.dataset.row = 's:' + d.id;
    li.onclick = () => openDoc(d.id);
    return li;
  }

  function docItem(d, grouped, depth = 1, pinCopy = false) {
    if (!pinCopy) state.visible.push(d.name);    // the Pinned copy is not counted twice (Shift+click runs, All)
    const picked = state.selected.has(d.name);
    const li = el('li', { className: (grouped ? 'in-group' : '') + (picked ? ' selected' : '') + (d.pinned ? ' is-pinned' : ''), draggable: true });
    li.classList.toggle('active', d.name === state.current);
    li.dataset.name = d.name;
    li.dataset.row = (pinCopy ? 'p:' : 'n:') + d.name;
    li.setAttribute('aria-selected', picked);
    // dropping pages on this row moves them into its folder; the Pinned copy is no drop target (its
    // place in the list says nothing about a folder)
    if (!pinCopy) li.dataset.drop = grouped ? d.group : '';
    if (grouped) li.style.setProperty('--ind', depth * INDENT + 'px');
    const box = el('input', { type: 'checkbox', className: 'dsel', checked: picked, tabIndex: -1 });       // Space on the row ticks it
    box.setAttribute('aria-label', 'Select ' + d.name);
    box.onchange = () => toggleSelect(d.name, box.checked);
    const ren = el('button', { className: 'dren', title: 'Rename (or double-click the name)' }, window.VersoIcons.svg('pencil'));
    ren.setAttribute('aria-label', `Rename ${d.name}`);
    ren.onclick = e => { e.stopPropagation(); renameDocInline(li, d.name); };
    const copy = el('button', { className: 'dcopy', title: 'Make a copy', innerHTML: COPY_ICON });
    copy.setAttribute('aria-label', `Make a copy of ${d.name}`);
    copy.onclick = e => { e.stopPropagation(); copyDocs([d.name]); };
    li.onclick = e => {
      if (e.target === box) return;
      if (e.shiftKey && state.anchor) return selectRange(state.anchor, d.name);
      if (e.ctrlKey || e.metaKey || state.selecting) return toggleSelect(d.name);
      openDoc(d.name);
    };
    const nameEl = el('span', { className: 'dname', textContent: d.name, title: d.pinned ? `${d.name} (pinned)` : d.name });
    if (d.locked) { nameEl.prepend(el('span', { className: 'dlock', ariaHidden: 'true' }, window.VersoIcons.svg('locked'))); nameEl.title += ' (locked with a password)'; }
    nameEl.ondblclick = e => { if (!state.selecting) { e.stopPropagation(); renameDocInline(li, d.name); } };
    li.append(box, nameEl, el('span', { className: 'dfill' }),
      el('span', { className: 'dtime', textContent: ago(d.modified) }), ren, copy);
    li.oncontextmenu = e => contextMenu(e, () => pageItems(d.name, li));
    return li;
  }

  /** A folder's row. docs = every page in it, its folders' pages too. */
  function groupHeader(g, docs, open, depth = 0) {
    const li = el('li', { className: 'group' + (depth ? ' sub' : ''), draggable: true });
    li.dataset.group = g;
    li.dataset.row = 'g:' + g;
    li.setAttribute('aria-expanded', open);
    li.dataset.drop = g;
    li.style.setProperty('--ind', depth * INDENT + 'px');
    if (!open && docs.some(d => d.name === state.current)) {   // folded, but the open page is inside
      li.classList.add('has-active'); li.title = `The page you are on is in this folder`;
    }
    const all = docs.length > 0 && docs.every(d => state.selected.has(d.name));
    const box = el('input', { type: 'checkbox', className: 'gsel', checked: all, disabled: !docs.length, tabIndex: -1 });
    box.setAttribute('aria-label', `Select every page in the folder ${showPath(g)}`);
    box.onchange = () => { docs.forEach(d => (box.checked ? state.selected.add(d.name) : state.selected.delete(d.name))); setSelecting(true); };
    const toggle = el('button', { className: 'gtoggle', tabIndex: -1, title: (open ? 'Fold away: ' : 'Show pages: ') + showPath(g) },
      el('span', { className: 'gcaret', ariaHidden: 'true' }), el('span', { className: 'gname', textContent: leaf(g) }),
      el('span', { className: 'gcount', textContent: docs.length }));
    toggle.setAttribute('aria-expanded', open);
    toggle.onclick = () => { if (collapsed.has(g)) collapsed.delete(g); else collapsed.add(g); saveCollapsed(); renderList(); };
    const add = el('button', { className: 'gadd', innerHTML: PAGE_ICON, title: 'New note in this folder' });
    add.setAttribute('aria-label', 'New note in this folder');
    add.onclick = () => newDoc('Untitled', null, g);
    const more = el('button', { className: 'gmore', title: 'Rename, move or delete this folder' }, window.VersoIcons.svg('more'));
    more.setAttribute('aria-label', `More for the folder ${showPath(g)}`);
    more.setAttribute('aria-haspopup', 'true');
    more.onclick = e => { const r = more.getBoundingClientRect(); openContextMenu(r.left, r.bottom + 2, folderItems(g, docs, li, open), !e.detail); };      // detail 0 = Enter or Space
    li.append(box, toggle, el('span', { className: 'gacts' }, add, more));
    li.oncontextmenu = e => contextMenu(e, () => folderItems(g, docs, li, open));
    return li;
  }

  /** Rename a page in place, in its sidebar row. */
  function renameDocInline(li, name) {
    const input = el('input', { className: 'dname-edit', value: name, maxLength: 100, spellcheck: false });
    input.setAttribute('aria-label', 'Page name');
    li.querySelector('.dname').replaceWith(input);
    li.classList.add('renaming');
    li.draggable = false;                 // or the mouse could not select text in the box
    input.onclick = e => e.stopPropagation();
    input.ondblclick = e => e.stopPropagation();
    input.focus(); input.select();
    const finish = async commit => {
      if (input.done) return; input.done = true;
      const to = input.value.trim();
      if (!(commit && to && to !== name && await renameDoc(name, to))) renderList();
    };
    input.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    };
    input.onblur = () => finish(true);
  }

  function startRename() {
    const n = $('docName');
    if (n.readOnly) return;
    if (!n.offsetParent) toggleBar(document.documentElement.classList.contains('is-desktop') ? 'tabs' : 'topbar', true);   // the name is on the page's tab
    n.focus(); n.select();
  }

  /** Folded folders keep their state when a folder is renamed, moved or removed (map: old path -> new path or ''). */
  function remapCollapsed(map) {
    const now = [...collapsed].map(map).filter(Boolean);
    collapsed.clear(); now.forEach(c => collapsed.add(c)); saveCollapsed();
  }
  /** Rename or move a folder: POST rename to its new path. True when it worked. */
  async function moveFolder(from, to, message) {
    try {
      const r = await (await api('POST', '/api/groups', JSON.stringify({ action: 'rename', name: from, to }), { 'Content-Type': 'application/json' })).json();
      remapCollapsed(c => (isUnder(c, from) ? r.group + c.slice(from.length) : c));
      if (rowAt.startsWith('g:') && isUnder(rowAt.slice(2), from)) rowAt = 'g:' + r.group + rowAt.slice(2 + from.length);       // the row keeps the keyboard under its new name
      const p = parentOf(r.group);
      if (p) { collapsed.delete(p); saveCollapsed(); }          // show where it went
      toast(message(r.group));
      return true;
    } catch (e) {
      toast(e.status === 409 ? `There is already a folder called “${leaf(to)}” there` : e.message, 5000);
      return false;
    } finally { await loadList(); }
  }

  function renameGroupInline(li, g) {
    const input = el('input', { className: 'gname-edit', value: leaf(g), maxLength: 100 });
    input.setAttribute('aria-label', 'Folder name');
    li.querySelector('.gtoggle').replaceWith(input);
    li.draggable = false;                 // or the mouse could not select text in the box
    input.focus(); input.select();
    const finish = async commit => {
      if (input.done) return; input.done = true;
      const name = input.value.trim();
      if (commit && name.includes('/')) { toast('A folder name cannot have a / in it. To put a folder in another, drag it there.', 5000); await loadList(); return; }
      const p = parentOf(g), to = p && name ? `${p}/${name}` : name;
      if (commit && name && to !== g) await moveFolder(g, to, n => `Renamed to “${leaf(n)}”`);
      else await loadList();
    };
    input.onkeydown = e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
    input.onblur = () => finish(true);
  }

  /** What a folder holds, its folders' pages too: { pages: [name], folders: [path] }. */
  const inFolder = g => ({ pages: state.docs.filter(d => d.group && isUnder(d.group, g)).map(d => d.name), folders: state.groups.filter(x => x.startsWith(g + '/')) });
  /** The folder itself goes; what is still in it moves up one level. */
  async function dropFolder(g) {
    await jpost('/api/groups', { action: 'delete', name: g });
    const p = parentOf(g);
    remapCollapsed(c => (c === g ? '' : isUnder(c, g) ? (p ? p + '/' : '') + c.slice(g.length + 1) : c));
  }
  /** Delete a folder and keep what is in it (its menu has asked): that moves up one level. */
  async function deleteFolder(g) {
    const { pages, folders } = inFolder(g), p = parentOf(g);
    try { await dropFolder(g); } catch (e) { toast(e.message); return; }
    toast(!pages.length && !folders.length ? `Deleted the folder “${leaf(g)}”`
      : `Deleted the folder “${leaf(g)}”. What was in it is kept: it moved ${p ? `up into “${leaf(p)}”` : 'to the top of the list'}`, 5000);
    await loadList();
  }

  const PAGE_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">'
    + '<path d="M9 1.8H3.6v12.4h8.8V5.2zM9 1.8v3.4h3.4M8 7.2v4.4M5.8 9.4h4.4"/></svg>';
  const COPY_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">'
    + '<rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1"/></svg>';

  /** Copy pages (same text, same folder). One page: open the copy, like "Make a copy" elsewhere. */
  async function copyDocs(names) {
    await flushSave();
    let made;
    try { made = (await (await api('POST', '/api/copy', JSON.stringify({ names }), { 'Content-Type': 'application/json' })).json()).names; }
    catch (e) { toast(e.message); return; }
    if (state.selecting) setSelecting(false);
    await loadList();
    if (made.length === 1) { await openDoc(made[0]); toast(`Made a copy: “${made[0]}”`); }
    else toast(`Made ${plural(made.length, 'copy', 'copies')}`);
  }

  /** "New folder": an inline name box at the top of the list, or under folder `parent` ("New folder inside"). */
  function newFolderInline(parent = '') {
    if (typeof parent !== 'string') parent = '';
    if (parent && collapsed.delete(parent)) { saveCollapsed(); renderList(); }
    $('docList').querySelector('.folder-new')?.remove();
    const input = el('input', { className: 'gname-edit', placeholder: parent ? `Folder inside “${leaf(parent)}”` : 'Folder name', maxLength: 100 });
    input.setAttribute('aria-label', 'New folder name');
    const li = el('li', { className: 'group folder-new' + (parent ? ' sub' : '') }, input);
    const at = parent && [...$('docList').children].find(x => x.classList.contains('group') && x.dataset.group === parent);
    if (at) { li.style.setProperty('--ind', (parent.split('/').length) * INDENT + 'px'); at.after(li); }
    else $('docList').prepend(li);
    input.focus();
    const finish = async commit => {
      if (input.done) return; input.done = true;
      const name = input.value.trim().replace(/^\/+|\/+$/g, '');
      if (commit && name) {
        try {
          const r = await (await api('POST', '/api/groups', JSON.stringify({ action: 'create', name: parent ? `${parent}/${name}` : name }), { 'Content-Type': 'application/json' })).json();
          collapsed.delete(r.group); saveCollapsed();
          toast(parent ? `Made the folder “${leaf(r.group)}” in “${leaf(parent)}”` : `Made the folder “${r.group}”`);
        } catch (e) { toast(e.message); }
      }
      await loadList();
    };
    input.onkeydown = e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
    input.onblur = () => finish(true);
  }

  // ------------------------------------------------------------- selection
  function setSelecting(on) {
    state.selecting = on;
    if (!on) { state.selected.clear(); state.anchor = null; reach = null; }
    $('selectBtn').setAttribute('aria-pressed', on);
    window.VersoIcons.set($('selectBtn'), 'check', on ? 'Done selecting (Esc)' : 'Select several pages to move, copy or delete');
    renderList();
  }
  function toggleSelect(name, on = !state.selected.has(name)) {
    reach = null;
    if (on) state.selected.add(name); else state.selected.delete(name);
    state.anchor = name;
    setSelecting(true);
  }
  function selectRange(from, to) {
    const a = state.visible.indexOf(from), b = state.visible.indexOf(to);
    if (a < 0 || b < 0) return toggleSelect(to);
    for (const n of state.visible.slice(Math.min(a, b), Math.max(a, b) + 1)) state.selected.add(n);
    setSelecting(true);
  }

  function renderBulkBar() {
    const n = state.selected.size;
    $('bulkBar').hidden = !state.selecting;
    $('bulkCount').textContent = n ? `${plural(n, 'page')} selected` : document.documentElement.classList.contains('phone') ? 'Tick the pages' : 'Tick pages, or Shift+click for a run';
    $('bulkMove').disabled = $('bulkDelete').disabled = $('bulkCopy').disabled = !n;
    const allShown = state.visible.length && state.visible.every(v => state.selected.has(v));
    $('bulkAll').textContent = allShown ? 'None' : 'All';
    if (!n) { $('moveMenu').hidden = true; resetBulkDelete(); }
  }
  function resetBulkDelete() { const b = $('bulkDelete'); b.classList.remove('confirm'); b.textContent = 'Delete'; }

  function openMoveMenu() {
    const m = $('moveMenu');
    if (!m.hidden) { m.hidden = true; return; }
    const names = [...state.selected];
    const groupsOf = new Set(state.docs.filter(d => names.includes(d.name)).map(d => d.group));
    m.textContent = '';
    m.append(el('p', { className: 'menu-label', textContent: `Move ${plural(names.length, 'page')} to` }));
    for (const { g, depth } of folderTree()) {
      const b = el('button', { textContent: leaf(g), title: showPath(g) });
      b.style.paddingLeft = `calc(10px + ${depth} * 1.1em)`;
      if (groupsOf.size === 1 && groupsOf.has(g)) { b.disabled = true; b.title = 'Already here'; }
      b.onclick = () => moveSelected(g);
      m.append(b);
    }
    if ([...groupsOf].some(Boolean)) m.append(el('button', { className: 'no-group', textContent: 'Out of its folder', onclick: () => moveSelected('') }));
    const input = el('input', { className: 'new-group', placeholder: 'New folder…', maxLength: 100 });
    input.setAttribute('aria-label', 'New folder name');
    input.onkeydown = e => {
      if (e.key === 'Enter' && input.value.trim()) moveSelected(input.value.trim());
      if (e.key === 'Escape') { e.stopPropagation(); m.hidden = true; }
    };
    m.append(input);
    m.hidden = false;
    (state.groups.length ? m.querySelector('button:not(:disabled)') || input : input).focus();
  }

  async function moveSelected(group) {
    const names = [...state.selected];
    $('moveMenu').hidden = true;
    await moveDocs(names, group, false);
    setSelecting(false);
    await loadList();
  }
  /** Move pages into folder `group` ('' = out of their folders). Used by Move to… and by dragging. */
  async function moveDocs(names, group, reload = true) {
    try {
      const r = await (await api('POST', '/api/move', JSON.stringify({ names, group }), { 'Content-Type': 'application/json' })).json();
      if (r.group) { collapsed.delete(r.group); saveCollapsed(); }
      toast(r.group ? `Moved ${plural(names.length, 'page')} to “${showPath(r.group)}”` : `Took ${plural(names.length, 'page')} out of ${names.length === 1 ? 'its folder' : 'their folders'}`);
    } catch (e) { toast(e.message); }
    if (reload) await loadList();
  }

  // ------------------------------------------- drag pages and folders
  // Drag a page row onto a folder (its title, or any page in it) to move it there; onto "Not in a folder",
  // a page that is in no folder, or the drop zone at the bottom to take it out. Dragging one of several
  // selected pages moves them all. Select > Move to… does the same from the keyboard.
  // Drag a folder's title onto another folder to put it inside (with everything in it), or onto the drop
  // zone / "Not in a folder" to bring it to the top level. Right-click > Move folder to… does the same.
  const DRAG_TYPE = 'application/x-verso-pages', FOLDER_TYPE = 'application/x-verso-folder';
  let dragOn = false, dragFolder = null;       // the folder being dragged (dragover may not read the data)
  const docListEl = $('docList');
  const dropOf = li => (!li ? null : li.classList.contains('group') && !li.classList.contains('folder-new') ? li.dataset.group ?? null : li.dataset.drop ?? null);
  /** Where a dragged folder may go: not into itself, its own folders, or where it already is. */
  const folderCanGo = (f, g) => g !== null && !isUnder(g, f) && g !== parentOf(f);
  function markDrop(g) {
    for (const li of docListEl.children) {
      const here = g !== null && (li.classList.contains('group') ? li.dataset.group === g
        : li.classList.contains('drop-out') || li.classList.contains('loose-head') ? g === '' : false);
      li.classList.toggle('drop-target', here);
      li.classList.toggle('drop-into', g !== null && g !== '' && li.dataset.drop === g && !!li.dataset.name);
    }
  }
  docListEl.addEventListener('dragstart', e => {
    const row = e.target.closest?.('li');
    if (!row || row.classList.contains('renaming') || row.classList.contains('folder-new') || e.target.closest('input')) return;
    const out = docListEl.querySelector('.drop-out');
    if (row.classList.contains('group')) {
      dragFolder = row.dataset.group;
      e.dataTransfer.setData(FOLDER_TYPE, dragFolder);
      if (out) out.textContent = 'Drop here to move the folder to the top of the list';
    } else if (row.dataset.name) {
      dragFolder = null;
      const name = row.dataset.name;
      const names = state.selected.has(name) && state.selected.size > 1 ? [...state.selected] : [name];
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(names));
      if (names.length > 1) {                        // a small label instead of one row
        const tag = el('div', { className: 'drag-tag', textContent: plural(names.length, 'page') });
        document.body.append(tag);
        e.dataTransfer.setDragImage(tag, 12, 12);
        setTimeout(() => tag.remove());
      }
      if (out) out.textContent = 'Drop here to take pages out of their folder';
    } else return;
    e.dataTransfer.effectAllowed = 'move';
    dragOn = true;
    requestAnimationFrame(() => { if (dragOn) docListEl.classList.add('dragging'); });   // next frame: Chrome snapshots the row first
  });
  const dragKind = e => (e.dataTransfer.types.includes(FOLDER_TYPE) ? 'folder' : e.dataTransfer.types.includes(DRAG_TYPE) ? 'pages' : null);
  docListEl.addEventListener('dragover', e => {
    const kind = dragKind(e);
    if (!kind) return;
    let g = dropOf(e.target.closest('li'));
    if (kind === 'folder' && !(dragFolder !== null && folderCanGo(dragFolder, g))) g = null;
    markDrop(g);
    if (g === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  docListEl.addEventListener('dragleave', e => { if (!docListEl.contains(e.relatedTarget)) markDrop(null); });
  docListEl.addEventListener('drop', e => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    const g = dropOf(e.target.closest('li'));
    markDrop(null);
    dragOn = false; docListEl.classList.remove('dragging');
    if (kind === 'folder') {
      const f = e.dataTransfer.getData(FOLDER_TYPE);
      dragFolder = null;
      if (f && state.groups.includes(f) && folderCanGo(f, g)) moveFolderInto(f, g);
      return;
    }
    let names = [];
    try { names = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); } catch { /* not ours */ }
    if (g === null || !Array.isArray(names)) return;
    const groupOf = new Map(state.docs.map(d => [d.name, d.group || '']));
    names = names.filter(n => groupOf.has(n) && groupOf.get(n) !== g);
    if (!names.length) return;
    if (state.selecting) setSelecting(false);
    moveDocs(names, g);
  });
  docListEl.addEventListener('dragend', () => { dragOn = false; dragFolder = null; markDrop(null); docListEl.classList.remove('dragging'); });
  /** Put folder f inside folder g ('' = the top level), with everything in it. */
  function moveFolderInto(f, g) {
    return moveFolder(f, g ? `${g}/${leaf(f)}` : leaf(f), n => (parentOf(n) ? `Moved “${leaf(f)}” into “${showPath(parentOf(n))}”` : `Moved “${leaf(f)}” to the top of the list`));
  }

  async function deleteSelected() {
    const b = $('bulkDelete'), names = [...state.selected];
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm'); b.textContent = `Delete ${names.length}?`;
      clearTimeout(deleteSelected.t); deleteSelected.t = setTimeout(resetBulkDelete, 3000);
      return;
    }
    resetBulkDelete();
    await deletePages(names);
  }
  /** Move pages to the bin; the message takes it back. What was typed and not saved yet in the open one goes along.
   *  folder: they are all that is in it, and it goes too, with the folders in it (not when a page had to stay). */
  async function deletePages(names, folder = '') {
    if (deleting) return;                               // asked again while it is still busy: two at once would each undo only their own part
    deleting = true;
    try { await binPages(names, folder); } finally { deleting = false; }
  }
  async function binPages(names, folder) {
    const gone = [], follow = state.followTitle;
    let open = state.current;
    if (names.includes(open)) {
      if (extHooks.mayLeave?.() === false) return;       // an add-on holds work that is not in the page yet (it says so)
      state.followTitle = false;                          // it must not take its title as its name on the way to the bin
      while (following) await new Promise(r => setTimeout(r, 20));
      if (state.current !== open && !state.docs.some(d => d.name === open)) { names = names.map(n => (n === open ? state.current : n)); open = state.current; }      // it just did
      if (unsaved()) await save();
      if (unsaved()) { state.followTitle = follow; toast(`“${open}” is not deleted: what you typed in it could not be saved first.`, 6000); return; }
    }
    const pinned = new Set(state.docs.filter(d => d.pinned).map(d => d.name));
    let trouble = '';
    for (const n of names) { try { gone.push({ name: n, id: (await (await api('DELETE', docUrl(n))).json()).bin }); } catch (e) { trouble ||= `“${n}” was not deleted: ${e.message}`; } }
    if (state.current === open && !gone.some(p => p.name === open)) state.followTitle = follow;
    // the deepest folder first: a page that came into it meanwhile moves up and is kept
    const dirs = [];
    if (folder && !trouble) for (const x of [...inFolder(folder).folders, folder].sort((a, b) => b.length - a.length)) {
      try { await dropFolder(x); dirs.push(x); } catch (e) {
        if (e.status === 404) continue;                 // gone already, in another window or by Sync
        trouble = `The folder “${showPath(x)}” was not deleted: ${e.message}`; break;
      }
    }
    setSelecting(false);
    await loadList();
    if (gone.some(p => p.name === open) && state.current === open) { if (state.docs.length) await openDoc(state.docs[0].name); else await openGuide(); }
    const said = [dirs.includes(folder) && `Deleted the folder “${leaf(folder)}”`, gone.length && `${plural(gone.length, 'page')} moved to the bin`].filter(Boolean);
    const undo = () => { if (takeBack === undo) takeBack = null; undoDelete(gone, pinned, open, dirs); }, some = gone.length || dirs.length;
    if (some) takeBack = undo;                          // Ctrl+Z in the page list
    toast([...said, trouble].filter(Boolean).join('. '), 8000, some ? { label: 'Undo', run: undo } : null);
  }
  /** Take back a delete: exactly these pages out of the Bin, in their folder, pinned and open as they were. dirs: the folders that went with them. */
  async function undoDelete(gone, pinned, open, dirs = []) {
    let back = [];
    const all = gone.length;
    try {
      if (all) {                                        // one that was deleted for good meanwhile must not keep the others there
        const there = new Set((await (await api('GET', '/api/trash')).json()).items.map(i => i.id));
        gone = gone.filter(p => there.has(p.id));
        if (!gone.length && !dirs.length) throw new Error(all === 1 ? 'the page is not in the bin any more' : 'the pages are not in the bin any more');
      }
      for (const x of dirs) await jpost('/api/groups', { action: 'create', name: x, back: true });       // also the empty ones, which no page brings back
      if (gone.length) back = (await jpost('/api/trash', { action: 'restore', ids: gone.map(p => p.id) })).restored;
    } catch (e) { toast('Undo did not work: ' + e.message, 5000); if (dirs.length) await loadList(); return; }
    const pins = gone.flatMap((p, k) => (pinned.has(p.name) ? [back[k].name] : []));
    if (pins.length) await jpost('/api/pin', { names: pins, pinned: true }).catch(e => toast('Pin failed: ' + e.message));
    await loadList();
    const k = gone.findIndex(p => p.name === open);
    if (k >= 0) await openDoc(back[k].name);
    const top = dirs.at(-1), lost = all - gone.length;
    toast((top ? `The folder “${leaf(top)}” is back` : back.length === 1 ? `“${back[0].name}” is back` : `${plural(back.length, 'page')} are back`)
      + (lost ? `, without ${plural(lost, 'page')} that ${lost === 1 ? 'is' : 'are'} not in the bin any more` : ''), lost ? 6000 : undefined);
  }

  function uniqueName(base, except = '') {
    const names = new Set(state.docs.map(d => d.name.toLowerCase()));
    names.delete(except.toLowerCase());
    let n = base, k = 2;
    while (names.has(n.toLowerCase())) n = `${base} ${k++}`;
    return n;
  }

  async function newDoc(name = 'Untitled', text = null, group = '') {
    if (!(await leavePage())) return false;
    name = uniqueName(name);
    await api('PUT', docUrl(name), text ?? `title: ${name}\n\n`, { 'X-Base-Version': '0' });
    try {
      if (group) {
        await api('POST', '/api/move', JSON.stringify({ names: [name], group }), { 'Content-Type': 'application/json' });
        collapsed.delete(group); saveCollapsed();
      }
      await loadList();
      await openDoc(name);
    } catch (e) { e.made = name; throw e; }          // it is there: trying again would make a second one
    if (text === null) { src.focus(); src.setSelectionRange(src.value.length, src.value.length); }
  }

  // ----------------------------------------------------------- open / save
  // What a page holds on disk vs what the editor shows. Plain pages: the same. Locked pages (static/lock.js
  // replaces these two): read() asks for the password and decrypts (null = not opened), write() encrypts.
  const docCodec = {
    read: async (name, raw) => raw,
    write: async (name, text) => text,
    plain: name => true,      // false = write() must encrypt, so a page can't be saved synchronously (closing the tab)
  };
  function setText(text) {
    src.value = text; state.saved = text;
    emit('text');
    paint(); renderPreview(true); updateFoot(); showSaveState();
    src.scrollTop = 0; hl.scrollTop = 0;
  }

  async function openDoc(name) {
    if (name !== state.current) { if (!(await leavePage())) return; }
    else if (!autosaveOn && unsaved()) return;      // already open, with typing not saved yet: keep it as it is
    await flushSave();
    let text, version;
    try { const r = await api('GET', docUrl(name)); text = await r.text(); version = r.headers.get('X-Version'); } catch (e) { toast(e.message); return; }
    text = await docCodec.read(name, text);
    if (text == null) return;          // a locked page, and no password given
    if (name !== state.current && extHooks.mayLeave?.() === false) return;    // a drawing was begun while this page loaded
    clearConflict();
    const theirs = isShared(name);
    state.current = name; state.version = version;
    src.readOnly = !mayChange(name);
    renderOpts.mediaBase = mediaBaseOf(name);
    $('historyBtn').hidden = theirs;
    $('docName').value = pageLabel(name); $('docName').readOnly = theirs; $('renameBtn').hidden = theirs;
    $('guideBanner').hidden = true;
    localStorage.setItem('verso.last', name);
    state.followTitle = !theirs && (PLACEHOLDER.test(name) || titleName(text) === name);
    setText(text); setStatus(readOnly() ? 'Read only' : 'Saved'); renderList(); loadBacklinks();
    emit('doc', { name });
    followTitle();
  }

  async function openGuide() {
    if (!(await leavePage())) return;
    if (!state.guideText) state.guideText = await (await fetch('/static/guide.verso')).text();
    if (extHooks.mayLeave?.() === false) return;
    clearConflict();
    state.current = GUIDE; state.version = null; src.readOnly = false; renderOpts.mediaBase = '/media/';
    $('historyBtn').hidden = true; $('backlinks').hidden = true;
    $('docName').value = 'Verso guide'; $('docName').readOnly = true; $('renameBtn').hidden = true;
    state.followTitle = false;
    $('guideBanner').hidden = false;
    localStorage.setItem('verso.last', GUIDE);
    setText(state.guideText); setStatus(''); renderList();
    emit('doc', { name: GUIDE });
  }

  // ------------------------------------------------------------ saving: automatic or by hand
  // On unless turned off (localStorage verso.autosave = '0'; user asked 2026-12-20). Off: typing never saves;
  // Ctrl+S / Save does, leaving the page asks (leavePage), closing the tab or window asks. Actions that work on
  // the stored page (lock, share, export, copy, AI, replace in all pages…) still save first: flushSave().
  // Read-only lookups (search, find counts, History) use autoFlush(), which saves only while autosave is on.
  let autosaveOn = localStorage.getItem('verso.autosave') !== '0';
  const unsaved = () => !!state.current && state.current !== GUIDE && !readOnly() && src.value !== state.saved;
  function showSaveState() {
    document.documentElement.classList.toggle('manual-save', !autosaveOn);
    $('saveBtn').classList.toggle('dirty', !autosaveOn && unsaved());
    if ($('autosaveBox')) $('autosaveBox').checked = autosaveOn;
    if (!autosaveOn && !state.conflict && !state.saving && state.current && state.current !== GUIDE) setStatus(readOnly() ? 'Read only' : unsaved() ? 'Not saved yet' : 'Saved');
  }
  function setAutosave(on) {
    autosaveOn = !!on;
    localStorage.setItem('verso.autosave', on ? '1' : '0');
    showSaveState();
    if (autosaveOn && unsaved()) scheduleSave();
    syncView();
  }
  async function autoFlush() { if (autosaveOn) await save(); }

  let saveAsk = null;
  /** Leaving this page (open another, new page, close its tab or the window). Autosave on: save, go on.
   *  Off with unsaved typing: ask Save / Don't save / Cancel. True = go on, false = stay here. */
  async function leavePage({ asking } = {}) {
    if (extHooks.mayLeave?.() === false) return false;     // an add-on holds work that is not in the page yet (it says so)
    if (state.conflict?.refused && unsaved()) {
      toast('What you typed is not saved. First pick what to do with it, in the bar above the text.', 6000);
      return false;
    }
    if (state.conflict) {
      // the page changed somewhere else and the bar asks which text to keep: leaving keeps the typed text in
      // History (like Keep mine would), so nothing typed is lost; a deleted page's bar keeps nothing
      if (unsaved() && !state.conflict.deleted && src.value !== state.conflict.kept) {
        await keepMineInHistory();
        toast(`Your text from “${pageLabel(state.current)}” is kept in its History: the page had changed somewhere else.`, 6000);
      }
      return true;
    }
    if (autosaveOn || !unsaved()) { await save(); return !state.conflict?.refused; }
    if (saveAsk) return false;          // already asking (another click while the question shows): stay
    if (asking) asking();
    $('saveAskText').textContent = `“${pageLabel(state.current)}” has changes that are not saved.`;
    openModal('saveAskModal');
    $('saveAskSave').focus();
    const choice = await new Promise(resolve => { saveAsk = resolve; });
    if (choice === 'save') { await save(); return !unsaved(); }    // a failed save keeps you on the page
    if (choice === 'discard') { const top = src.scrollTop; setText(state.saved); src.scrollTop = top; showSaveState(); return true; }
    return false;
  }
  function answerSaveAsk(choice) {
    const r = saveAsk; saveAsk = null;
    if (!$('saveAskModal').hidden) closeModal('saveAskModal');
    if (r) r(choice);
  }

  function scheduleSave() {
    if (state.current === GUIDE || !state.current || readOnly()) return;
    if (state.conflict) { setStatus('Not saved', true); return; }
    if (!autosaveOn) { clearTimeout(state.saveTimer); showSaveState(); return; }
    setStatus('Editing…');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(save, 700);
  }

  /** Save the page. One save at a time: each is based on the version the previous one made. */
  async function save() {
    clearTimeout(state.saveTimer);
    while (state.saving) await state.saving;
    if (state.current === GUIDE || !state.current || state.conflict || readOnly()) return;
    const text = src.value, name = state.current;
    if (text === state.saved) { state.snap = null; setStatus('Saved'); return; }
    let failed = false;
    setStatus('Saving…');
    const headers = { 'X-Base-Version': state.version || '0' };
    if (state.snap) { headers['X-Snapshot'] = state.snap; state.snap = null; }
    const p = docCodec.write(name, text).then(body => api('PUT', docUrl(name), body, headers)).then(r => r.json()).then(r => {
      if (state.current === name) { state.saved = text; state.version = r.version; }
      setStatus(src.value === text ? 'Saved' : autosaveOn ? 'Editing…' : 'Not saved yet');
      const d = state.docs.find(x => x.name === name);
      if (d) { d.modified = Date.now() / 1000; }
      if (state.current === name) setTimeout(followTitle);
    }).catch(e => {
      if (e.status === 409 && state.current === name) { showConflict(e.data); state.conflict.kept = text; }   // the server kept it as a version
      else if ((e.status === 403 || (e.status === 404 && isShared(name))) && state.current === name) showConflict({ refused: true });
      else { failed = true; setStatus('Not saved: ' + e.message, true); }     // stays until the next edit or save
    }).finally(() => { if (state.saving === p) state.saving = null; if (!autosaveOn && !failed) showSaveState(); });
    state.saving = p;
    await p;
  }
  async function flushSave() { await save(); }

  // Sign in add-on: when the session ends mid-edit, api() reloads into the sign-in page. Unsaved text waits
  // in this tab's sessionStorage (gone when the tab closes) and comes back after signing in (restoreUnsaved).
  const UNSAVED = 'verso.unsaved';
  function keepUnsaved() {
    extHooks.keepWork?.();
    if (!state.current || state.current === GUIDE || src.value === state.saved) return;
    try { sessionStorage.setItem(UNSAVED, JSON.stringify({ who: WHO, name: state.current, text: src.value, version: state.version })); } catch { /* full */ }
  }
  async function restoreUnsaved() { await restoreText(); await extHooks.restoreWork?.(); }
  async function restoreText() {
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem(UNSAVED)); } catch { /* none */ }
    if (!kept || (kept.who || '') !== WHO) return;                       // someone else's: it waits for them, in this tab only
    if (isShared(kept.name) && !sharedInfo(kept.name)) return;          // people.js calls again when it knows the shared pages
    sessionStorage.removeItem(UNSAVED);
    if (typeof kept.text !== 'string' || !(isShared(kept.name) || state.docs.some(d => d.name === kept.name))) return;
    if (state.current !== kept.name) await openDoc(kept.name);
    if (state.current !== kept.name || src.value === kept.text) return;
    state.version = kept.version;     // if the page changed meanwhile, the save is refused and both texts are kept
    src.value = kept.text;
    src.dispatchEvent(new Event('input'));
    toast('Your unsaved text is back: it was kept while you signed in again.', 6000);
  }

  /** Rename a page (any page, not only the open one). Returns true when it was renamed. */
  async function renameDoc(from, to, { quiet = false } = {}) {
    to = to.trim();
    if (!from || from === GUIDE || !to || to === from) return false;
    state.renaming.add(from);      // the page list may hear of the new name first: the old one is not a deleted page
    try {
      if (from === state.current) await flushSave();
      await api('POST', '/api/rename', JSON.stringify({ from, to }), { 'Content-Type': 'application/json' });
      if (from === state.current) {
        state.current = to; localStorage.setItem('verso.last', to);
        $('docName').value = to;
        if (!quiet) state.followTitle = titleName(src.value) === to;  // renamed by hand: follow the title only if it matches
      }
      if (state.selected.delete(from)) state.selected.add(to);
      if (/^[nph]:/.test(rowAt) && rowAt.slice(2) === from) rowAt = rowAt.slice(0, 2) + to;
      emit('rename', { from, to });
      await loadList();
      toast(quiet ? `Named “${to}” after its title` : `Renamed to “${to}”`);
      return true;
    } catch (e) {
      if (from === state.current) $('docName').value = state.current;
      toast('Rename failed: ' + e.message);
      return false;
    } finally { state.renaming.delete(from); }
  }

  async function rename() {
    const input = $('docName'), from = state.current;
    if (from === GUIDE || !from || isShared(from) || input.value.trim() === from || !input.value.trim()) { input.value = from === GUIDE ? 'Verso guide' : from || ''; return; }
    await renameDoc(from, input.value);
  }

  // ------------------------------------------------- name follows `title:`
  // A page whose name is still "Untitled", or whose name matches its title, takes the name of the
  // `title:` line at its top. Renaming it by hand to something else stops that. It waits until the
  // caret leaves the title line, so the name does not change letter by letter while typing.
  const PLACEHOLDER = /^Untitled(?: \d+)?$/i;
  function titleName(text) {
    const m = String(text).match(/^\s*title:[ \t]*([^\n]*)/);
    if (!m || m[1].includes('{{')) return '';   // a template's own `title: {{title}}` is not a name
    return Verso.plain(m[1])
      .replace(/[^\p{L}\p{N}\p{M}_ .,()&'+-]+/gu, ' ')   // what page names may hold (server NAME_RE)
      .replace(/\.{2,}/g, '.').replace(/\s+/g, ' ')
      .replace(/^[^\p{L}\p{N}\p{M}_]+/u, '').slice(0, 100).replace(/[ .]+$/, '');
  }
  function onTitleLine() {
    if (document.activeElement !== src) return false;
    const m = src.value.match(/^\s*/), start = m[0].lastIndexOf('\n') + 1;   // start of the first non-blank line
    const end = src.value.indexOf('\n', start);
    return src.selectionStart >= start && src.selectionStart <= (end < 0 ? src.value.length : end);
  }
  let following = false;
  async function followTitle() {
    const from = state.current;
    if (following || !state.followTitle || !from || from === GUIDE || state.conflict || onTitleLine()) return;
    const title = titleName(src.value);
    if (!title || title === from) return;
    const to = uniqueName(title, from);
    if (to === from) return;
    following = true;
    try {
      if (!PLACEHOLDER.test(from)) {   // other pages may link here by name: keep those links working
        const links = (await (await api('GET', '/api/backlinks/' + encodeURIComponent(from))).json()).links;
        if (links.length) { state.followTitle = false; return; }
      }
      if (state.current === from) await renameDoc(from, to, { quiet: true });
    } catch { /* stays as it is; try again on the next save */ } finally { following = false; }
  }

  // ---------------------------------------------------------------- preview
  let previewReady;
  function initPreview() {
    previewReady = new Promise(resolve => {
      frame.addEventListener('load', () => {
        const doc = frame.contentDocument;
        doc.documentElement.insertAdjacentHTML('beforeend', Verso.ink.FILTER);      // beside the body, whose content is replaced
        doc.addEventListener('click', onPreviewClick);
        doc.addEventListener('keydown', e => {   // Space / Enter on a focused checklist box
          const box = e.target.closest?.('.box[data-check]');
          if (box && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); toggleCheck(+box.dataset.check, true); }
          else zoomKey(e);
        });
        doc.addEventListener('wheel', zoomWheel, { passive: false });
        doc.addEventListener('contextmenu', e => previewContextMenu(e, doc));
        doc.addEventListener('mousedown', closeContextMenu);
        doc.defaultView.addEventListener('scroll', () => syncScroll('preview'), { passive: true });   // scroll sync
        resolve(doc);
      }, { once: true });
    });
    frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/static/fonts/fonts.css"><link rel="stylesheet" href="/static/verso.css">'
      + exts.filter(m => m.kind === 'look').map(previewLinks).join('')
      + '<style>html{scroll-behavior:smooth;scrollbar-width:thin}html.hide-scrollbars{scrollbar-width:none}</style></head><body class="verso-page verso-preview"></body></html>';
  }
  /** <link>s for an add-on look inside the preview: its fonts and its document stylesheet. */
  const previewLinks = m => [m.fontsCss, m.documentCss].filter(Boolean)
    .map(f => `<link rel="stylesheet" href="/ext/${m.id}/${f}" data-ext="${m.id}">`).join('');

  // ------------------------------------------------------------ Store add-ons
  // Installed add-ons come with the page (server.py index_html: #versoExtensions + their <link>s and
  // <script>s). Installing one later (static/store.js) loads it at once: looks are only stylesheets,
  // so they also unload at once; a tool with a script needs a reload to go away.
  let exts = [];
  try { exts = JSON.parse($('versoExtensions')?.textContent || '[]'); } catch { /* none */ }
  for (const m of exts) if (m.kind === 'look') Verso.registerTheme(m.id, m.typefaces);

  function addLinks(m, files) {
    for (const f of files) {
      const l = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `/ext/${m.id}/${f}` });
      l.dataset.ext = m.id;
      document.head.append(l);
    }
  }
  /** Load a just-installed add-on into this page. Resolves when its stylesheets/scripts are in. */
  async function activateExtension(m) {
    if (exts.some(x => x.id === m.id)) return;
    exts.push(m);
    assetCache = null;
    addLinks(m, [m.fontsCss, ...(m.editorCss || [])].filter(Boolean));
    if (m.kind === 'look') {
      Verso.registerTheme(m.id, m.typefaces);
      const doc = await previewReady;
      doc.head.insertAdjacentHTML('beforeend', previewLinks(m));
      buildLookMenu();
    }
    for (const f of m.scripts || []) {
      await new Promise((ok, fail) => {
        const sc = Object.assign(document.createElement('script'), { src: `/ext/${m.id}/${f}`, onload: ok, onerror: fail });
        sc.dataset.ext = m.id;
        document.body.append(sc);
      });
    }
    emit('extension', { id: m.id, installed: true });
  }
  /** Unload a removed add-on. Returns false when a reload is needed (it had a script). */
  async function deactivateExtension(id) {
    const m = exts.find(x => x.id === id);
    if (!m) return true;
    exts = exts.filter(x => x !== m);
    assetCache = null;
    if (m.scripts?.length) return false;
    if (m.kind === 'look') {
      if (renderOpts.theme === id) pickLook('notebook');
      Verso.unregisterTheme(id);
      buildLookMenu();
    }
    document.querySelectorAll(`[data-ext="${id}"]`).forEach(el => el.remove());
    (await previewReady).querySelectorAll(`[data-ext="${id}"]`).forEach(el => el.remove());
    renderPreview(true);
    emit('extension', { id, installed: false });
    return true;
  }

  const renderOpts = { mediaBase: '/media/', docLink: n => '#doc:' + encodeURIComponent(n), theme: 'notebook', mode: 'auto', types: {}, colors: {} };
  try { Object.assign(renderOpts.types, JSON.parse(localStorage.getItem('verso.types'))); } catch { /* defaults */ }
  try { Object.assign(renderOpts.colors, JSON.parse(localStorage.getItem('verso.colors'))); } catch { /* each look's own */ }
  for (const [look, c] of Object.entries(Verso.OWN_COLOR)) if (renderOpts.colors[look] === c) delete renderOpts.colors[look];

  // ------------------------------------------------------------------ themes
  // Each look restyles the editor and is the default look for documents (a document's own
  // `theme:` line wins). Mode light/dark/auto; auto follows the operating system.
  // The three looks share one layout and one set of words; only colours, type and shapes differ (app.css).
  // Notebook is built in; the other looks are the installed add-ons (Verso.THEMES lists both).
  const NOTEBOOK = { id: 'notebook', name: 'Notebook', summary: 'Friendly: sticky notes and highlighter',
    swatch: 'linear-gradient(135deg, #1b2757 0 45%, #fdfcf7 45% 75%, #ffe36e 75%)', swatchRadius: '8px' };
  const looks = () => [NOTEBOOK, ...exts.filter(m => m.kind === 'look')];
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  /** The Look list in the View menu: Notebook, the installed looks, and a way to get more. */
  function buildLookMenu() {
    $('lookList').innerHTML = looks().map(m => `<button data-theme-pick="${esc(m.id)}" class="${m.id === renderOpts.theme ? 'on' : ''}"`
      + ` data-help="${esc(`Use ${m.name} for Verso and for every page that does not pick its own look.\nTo keep one page in ${m.name} whatever you pick here, write theme: ${m.id} at its top.`)}">`
      + `<span class="swatch" style="background:${esc(m.swatch || '')};border-radius:${esc(m.swatchRadius || '0')}"></span>`
      + `<span><b>${esc(m.name)}</b><small>${esc(m.summary || '')}</small></span></button>`).join('');
  }

  /** The user picks another look: the typeface they were using comes along (user, 2026-12-22). */
  function pickLook(theme) {
    if (Verso.THEMES.includes(theme)) pickType(renderOpts.types[renderOpts.theme], theme);
    applyTheme(theme);
  }
  /** One typeface for every look that has it; a page's own `theme:` line still wins. */
  function pickType(type, look = renderOpts.theme) {
    for (const t of new Set([look, ...Verso.THEMES])) if (Verso.TYPES[t].includes(type)) renderOpts.types[t] = type;
  }
  function pickColor(id) {
    if (Verso.COLORS.includes(id)) renderOpts.colors[renderOpts.theme] = id; else delete renderOpts.colors[renderOpts.theme];
    applyTheme();
  }

  function applyTheme(theme = renderOpts.theme, mode = renderOpts.mode) {
    if (!Verso.THEMES.includes(theme)) theme = 'notebook';
    if (!['light', 'dark', 'auto'].includes(mode)) mode = 'auto';
    renderOpts.theme = theme; renderOpts.mode = mode;
    const typeList = Verso.TYPES[theme];
    if (!typeList.includes(renderOpts.types[theme])) renderOpts.types[theme] = typeList[0];
    localStorage.setItem('verso.theme', theme); localStorage.setItem('verso.mode', mode);
    localStorage.setItem('verso.types', JSON.stringify(renderOpts.types));
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.dark = mode === 'dark' || (mode === 'auto' && darkQuery.matches) ? '1' : '0';
    root.dataset.type = renderOpts.types[theme];
    const color = Verso.COLORS.includes(renderOpts.colors[theme]) ? renderOpts.colors[theme] : '';
    localStorage.setItem('verso.colors', JSON.stringify(renderOpts.colors));
    if (color) root.dataset.color = color; else delete root.dataset.color;
    $('colorRow').innerHTML = ['', ...Verso.COLORS.filter(c => c !== Verso.OWN_COLOR[theme])].map(c => {
      const name = c ? c[0].toUpperCase() + c.slice(1) : 'The look’s own colour';
      return `<button class="color-dot${c ? '' : ' own'}${c === color ? ' on' : ''}" data-color-pick="${c}"${c ? ` data-color="${c}"` : ''} aria-pressed="${c === color}" aria-label="${name}" title="${name}"></button>`;
    }).join('');
    // every look offers every typeface, its own first; each button is shown in its own face
    $('typeSeg').innerHTML = typeList.map(id => [id, Verso.TYPEFACES[id]]).map(([id, t]) => `<button data-type-pick="${esc(id)}" style='font-family:${esc(t.sample || '')}'`
      + ` data-help="${esc(`${t.label || id} for the editor and your pages, in every look. For one page only, write theme: ${theme} ${id} at its top.`)}"`
      + ` class="${id === renderOpts.types[theme] ? 'on' : ''}">${esc(t.label || id)}</button>`).join('');
    document.querySelectorAll('[data-theme-pick]').forEach(b => b.classList.toggle('on', b.dataset.themePick === theme));
    document.querySelectorAll('[data-mode-pick]').forEach(b => b.classList.toggle('on', b.dataset.modePick === mode));
    renderPreview(true);
  }
  darkQuery.addEventListener('change', () => { if (renderOpts.mode === 'auto') applyTheme(); });

  async function renderPreview(now = false) {
    clearTimeout(state.renderTimer);
    if (!now) { state.renderTimer = setTimeout(() => renderPreview(true), 90); return; }
    const doc = await previewReady;
    // while you write by hand the preview is hidden: it is made when Read shows it
    if (extHooks.handwritten?.() && !isRead()) { renderPreview.waits = true; return; }
    renderPreview.waits = false;
    let html, parts = null;
    let classes = `theme-${renderOpts.theme} mode-${renderOpts.mode}`;
    try {
      const r = Verso.render(src.value, { ...renderOpts, preview: true });
      html = r.html; classes = r.classes; parts = r.parts;
      renderPreview.last = { html, classes };
    } catch (e) {
      // A bug in Verso must not wipe the preview: keep the last good one and say what happened.
      console.error('Verso preview:', e);
      const last = renderPreview.last;
      if (last) classes = last.classes;
      html = '<div class="preview-error" role="status"><b>The preview could not show your latest change.</b> '
        + 'Your text is safe and still saving. This is a bug in Verso, not something you did wrong'
        + (last ? '. Below is the preview from just before.' : '.') + '</div>' + (last ? last.html : '');
    }
    doc.body.className = 'verso-page verso-preview ' + classes;
    previewScrollbars(doc);
    if (!(parts && patchPreview(doc, parts, classes))) { doc.body.innerHTML = html; doc.versoBlocks = null; }
    ss.gen++;
    doc.title = $('docName').value;
    if (!(ss.quiet === 'editor' && performance.now() < ss.until)) syncScroll('editor');
    emit('render', { doc });
  }

  /** The preview's scroll bar: the page's own muted colour, thin, or none (View > Show > Scroll bars). */
  function previewScrollbars(doc) {
    const root = doc.documentElement;
    root.classList.toggle('hide-scrollbars', !!bars.get('scrollbars') && !bars.get('scrollbars').shown());
    const key = doc.body.className;
    if (previewScrollbars.key === key) return;
    previewScrollbars.key = key;
    const c = getComputedStyle(doc.body).getPropertyValue('--muted').trim();
    root.style.scrollbarColor = c ? `color-mix(in srgb, ${c} 70%, transparent) transparent` : '';
  }

  // ----------------------------------------------------- preview: patch, don't rebuild
  // Each top-level block Verso renders becomes its own run of nodes in the preview's <article>. A new
  // render is compared block by block (as HTML, with the source line numbers taken out) from both ends,
  // and only the blocks in between are swapped: typing re-lays out one paragraph, not the whole page,
  // and the untouched blocks keep their state (loaded images, open tabs). Blocks that only moved to
  // other lines keep their nodes and get the new data-line / data-check numbers. Pages with raw html:
  // blocks are always rebuilt whole: their tags may not be balanced, so they must be parsed together.
  const NUM_ATTR = / data-(line|check)="(\d+)"/g;
  function blockInfo(part) {
    const nums = { line: [], check: [] };
    const key = part.replace(NUM_ATTR, (_, a, v) => { nums[a].push(v); return ` data-${a}`; });
    return { key, nums, nodes: null };
  }
  /** Put a block's current numbers on its nodes. False if they don't line up (then it is re-parsed). */
  function renumber(nodes, nums) {
    for (const a of ['line', 'check']) {
      const els = [];
      for (const n of nodes) if (n.nodeType === 1) {
        if (n.hasAttribute('data-' + a)) els.push(n);
        els.push(...n.querySelectorAll(`[data-${a}]`));
      }
      if (els.length !== nums[a].length) return false;
      els.forEach((e, k) => { if (e.getAttribute('data-' + a) !== nums[a][k]) e.setAttribute('data-' + a, nums[a][k]); });
    }
    return true;
  }
  /** Patch the preview to the new blocks. False = not possible here; the caller rebuilds the page. */
  function patchPreview(doc, parts, classes) {
    if (parts.some(p => p.includes('<div class="raw-html">'))) return false;
    const blocks = parts.map(blockInfo), body = doc.body;
    let art = body.firstElementChild, old = doc.versoBlocks;
    if (!old || !art || body.childNodes.length !== 1 || art.tagName !== 'ARTICLE') {
      body.textContent = '';
      art = body.appendChild(doc.createElement('article'));
      old = [];
    }
    art.className = 'verso ' + classes;
    const n = blocks.length, m = old.length;
    let a = 0, b = 0;
    while (a < n && a < m && blocks[a].key === old[a].key) a++;
    while (b < n - a && b < m - a && blocks[n - 1 - b].key === old[m - 1 - b].key) b++;
    const kept = (k, o) => {   // block k of the new render reuses old block o
      const nb = blocks[k], ob = old[o];
      nb.nodes = ob.nodes;
      const same = ['line', 'check'].every(x => nb.nums[x].join() === ob.nums[x].join());
      return same || renumber(nb.nodes, nb.nums);
    };
    let lo = a, hi = n - b, olo = a, ohi = m - b;   // new [lo, hi) replaces old [olo, ohi)
    for (let k = 0; k < a; k++) if (!kept(k, k)) { lo = Math.min(lo, k); olo = lo; break; }
    for (let k = n - 1; k >= hi; k--) if (!kept(k, m - n + k)) { hi = Math.max(hi, k + 1); ohi = m - n + hi; break; }
    const t = doc.createElement('template');
    const fresh = k => { t.innerHTML = '\n' + parts[k]; return [...t.content.childNodes]; };   // \n = Verso's separator
    if (hi - lo === ohi - olo) {
      // As many blocks as before (typing inside a block): merge each new block into its old nodes, so
      // only the part of a long list or callout that changed is touched.
      for (let k = lo; k < hi; k++) {
        const prev = old[olo + k - lo].nodes, now = fresh(k);
        if (now.length === prev.length) { blocks[k].nodes = prev.map((n, j) => morph(n, now[j])); continue; }
        for (const node of now) art.insertBefore(node, prev[0]);
        for (const node of prev) node.remove();
        blocks[k].nodes = now;
      }
    } else {
      const next = old[ohi]?.nodes[0] || null;
      for (let o = olo; o < ohi; o++) for (const node of old[o].nodes) node.remove();
      for (let k = lo; k < hi; k++) {
        blocks[k].nodes = fresh(k);
        for (const node of blocks[k].nodes) art.insertBefore(node, next);
      }
    }
    doc.versoBlocks = blocks;
    return true;
  }
  /** Make node `from` the same as `to` (a freshly parsed copy), keeping every child that is already equal;
   *  returns the node now in the tree. Same-kind elements keep their node and get the new attributes. */
  function morph(from, to) {
    if (from.isEqualNode(to)) return from;
    if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName || from.namespaceURI !== to.namespaceURI
        || from.nodeType !== 1 && from.nodeType !== 3) { from.replaceWith(to); return to; }
    if (from.nodeType === 3) { from.nodeValue = to.nodeValue; return from; }
    for (const a of [...from.attributes]) if (!to.hasAttributeNS(a.namespaceURI, a.localName)) from.removeAttributeNS(a.namespaceURI, a.localName);
    for (const a of to.attributes) if (from.getAttributeNS(a.namespaceURI, a.localName) !== a.value) from.setAttributeNS(a.namespaceURI, a.name, a.value);
    const fc = [...from.childNodes], tc = [...to.childNodes];
    let a = 0, b = 0;
    while (a < fc.length && a < tc.length && fc[a].isEqualNode(tc[a])) a++;
    while (b < fc.length - a && b < tc.length - a && fc[fc.length - 1 - b].isEqualNode(tc[tc.length - 1 - b])) b++;
    const fm = fc.slice(a, fc.length - b), tm = tc.slice(a, tc.length - b);
    if (fm.length === tm.length) fm.forEach((f, k) => morph(f, tm[k]));
    else {
      const ref = fc[fc.length - b] || null;
      for (const n of fm) n.remove();
      for (const n of tm) from.insertBefore(n, ref);
    }
    return from;
  }

  const TODO = /^(\s*(?:[-*+]\s+)?\[)([ xX])\]/;
  /**
   * Tick or untick the checklist item on source line `no`: flips the one character between [ and ].
   * Goes through replaceRange, so it autosaves and Ctrl+Z undoes it; the caret is put back where it was.
   * `keepFocus` returns focus to the same box in the re-rendered preview (keyboard use).
   */
  function toggleCheck(no, keepFocus = false) {
    if (readOnly()) { sayReadOnly(); return; }
    const v = src.value;
    let start = 0;
    for (let k = 1; k < no; k++) { start = v.indexOf('\n', start) + 1; if (!start) return; }
    const nl = v.indexOf('\n', start), end = nl < 0 ? v.length : nl;
    const m = TODO.exec(v.slice(start, end));
    if (!m) return;                       // the text changed since the preview was drawn
    const [selA, selB, top] = [src.selectionStart, src.selectionEnd, src.scrollTop];
    const at = start + m[1].length;
    replaceRange(at, at + 1, m[2] === ' ' ? 'x' : ' ', selA, selB);
    src.scrollTop = top;
    renderPreview(true).then(() => {
      if (keepFocus) frame.contentDocument.querySelector(`.box[data-check="${no}"]`)?.focus();
    });
  }

  function onPreviewClick(e) {
    const checkBox = e.target.closest('.box[data-check]');
    if (checkBox) { toggleCheck(+checkBox.dataset.check); return; }
    const copyBtn = e.target.closest('.copy-code');
    if (copyBtn) { copyCode(copyBtn); return; }
    const a = e.target.closest('a');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    e.preventDefault();
    if (a.dataset.doc) {
      const name = a.dataset.doc.trim();
      if (state.docs.some(d => d.name === name)) openDoc(name);
      else if (isShared(state.current)) {      // a link in someone else's page: another page they share, or nothing
        const there = state.current.slice(0, state.current.indexOf('/') + 1) + name;
        if (sharedInfo(there)) openDoc(there); else toast(`“${name}” is not shared with you`);
      } else newDoc(name, `title: ${name}\n\n`).then(ok => { if (ok !== false) toast(`Created “${name}”`); });
    } else if (href.startsWith('#')) {
      const el = frame.contentDocument.getElementById(decodeURIComponent(href.slice(1)));
      if (el) el.scrollIntoView({ block: 'start' });
    } else if (href) {
      window.open(a.href, '_blank', 'noopener');
    }
  }

  /** Copy a code block from the preview. The iframe has focus after the click, so use its clipboard.
   *  Only visible text is copied (see COPY_SCRIPT in verso.js for why). */
  async function copyCode(btn) {
    const code = btn.parentNode.querySelector('code');
    const text = code.innerText, hidden = text !== code.textContent;
    const win = frame.contentWindow, doc = frame.contentDocument;
    let ok = false;
    try { await win.navigator.clipboard.writeText(text); ok = true; } catch {
      const t = doc.createElement('textarea');
      t.value = text; t.style.cssText = 'position:fixed;opacity:0';
      doc.body.append(t); t.select();
      try { ok = doc.execCommand('copy'); } catch { /* blocked */ }
      t.remove();
    }
    btn.textContent = !ok ? 'Copy failed' : hidden ? 'Copied visible text only ⚠' : 'Copied';
    btn.classList.toggle('copy-warn', ok && hidden);
    if (hidden) btn.title = 'This code box contains hidden text. Only the visible text was copied.';
    setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copy-warn'); }, hidden ? 4000 : 1500);
  }

  /** Scroll the preview to the block the caret is in. */
  async function syncToCaret() {
    if (main.classList.contains('view-write')) return;
    if (scrollSyncOn && main.classList.contains('view-split')) { syncScroll('editor'); return; }
    const doc = await previewReady;
    const line = src.value.slice(0, src.selectionStart).split('\n').length;
    let best = null;
    for (const el of doc.querySelectorAll('[data-line]')) {
      if (+el.dataset.line <= line) best = el; else break;
    }
    if (!best) return;
    const r = best.getBoundingClientRect(), h = frame.clientHeight;
    if (r.top < 0 || r.top > h - 40) best.scrollIntoView({ block: 'center' });
  }

  // ------------------------------------------------------------------ editor
  // The coloured copy behind the textarea holds one block <span> per source line (its newline inside) and
  // a closing zero-width space. An edit swaps only the spans of the lines it changed, so the browser
  // re-lays out those lines and not the whole page. Scroll sync reads line tops from these spans.
  let hlLines = [];
  function paint() {
    if (extHooks.handwritten?.()) { hl.textContent = ''; hlLines = []; return; }      // paper instead of text: nothing to colour
    const lines = Verso.highlightVersoLines(src.value), old = hlLines, n = lines.length, m = old.length;
    const span = (from, to) => lines.slice(from, to).map(l => `<span>${l}\n</span>`).join('');
    if (hl.children.length !== m || hl.childNodes.length !== m + 1) {        // first paint (or not ours)
      hl.innerHTML = span(0, n) + '\u200b';
    } else {
      let a = 0, b = 0;
      while (a < n && a < m && lines[a] === old[a]) a++;
      while (b < n - a && b < m - a && lines[n - 1 - b] === old[m - 1 - b]) b++;
      if (a < m - b) {
        const r = document.createRange();
        r.setStartBefore(hl.children[a]); r.setEndAfter(hl.children[m - b - 1]);
        r.deleteContents();
      }
      if (a < n - b) {
        const t = document.createElement('template');
        t.innerHTML = span(a, n - b);
        hl.insertBefore(t.content, hl.children[a] || hl.lastChild);
      }
    }
    hlLines = lines; ss.gen++;
    hl.scrollTop = src.scrollTop;
    if (fd.open) refreshFind(true, false);
  }

  /** Line and column of the caret now; the word count (a pass over the whole page) once typing pauses. */
  function updateFoot() {
    const v = src.value, at = src.selectionStart;
    let line = 1;
    for (let k = v.indexOf('\n'); k !== -1 && k < at; k = v.indexOf('\n', k + 1)) line++;
    $('cursorInfo').textContent = `Line ${line}, column ${at - (at ? v.lastIndexOf('\n', at - 1) : -1)}`;
    if (v === updateFoot.counted) return;
    clearTimeout(updateFoot.t);
    updateFoot.t = setTimeout(countWords, updateFoot.counted === undefined ? 0 : 300);
  }
  function countWords() {
    const v = src.value, words = (v.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
    updateFoot.counted = v;
    $('wordCount').textContent = `${words.toLocaleString()} words · ~${Math.max(1, Math.round(words / 220))} min read`;
  }

  function onEdit() { paint(); renderPreview(); scheduleSave(); updateFoot(); }

  // ------------------------------------------------ auto-closing pairs (like VS Code)
  // Typing an opener adds its closer; typing that closer steps over it; Backspace inside an empty
  // pair removes both; with text selected, the pair wraps it. Pairs only open before a space, the
  // end of a line or punctuation. A quote never pairs straight after a letter or digit (so "don't"
  // keeps one apostrophe) or after the same quote (so ``` and """ still type normally).
  const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
  const CLOSERS = new Set(Object.values(PAIRS));
  src.addEventListener('beforeinput', e => {
    if (e.isComposing || src.readOnly) return;
    const { selectionStart: a, selectionEnd: b, value: v } = src;
    if (e.inputType === 'deleteContentBackward') {
      if (a === b && a > 0 && PAIRS[v[a - 1]] && PAIRS[v[a - 1]] === v[a]) { e.preventDefault(); replaceRange(a - 1, a + 1, ''); }
      return;
    }
    if (e.inputType !== 'insertText' || !e.data || e.data.length !== 1) return;
    const ch = e.data, close = PAIRS[ch];
    if (CLOSERS.has(ch) && a === b && v[a] === ch && (!close || close === ch)) {   // step over the closer
      e.preventDefault(); src.setSelectionRange(a + 1, a + 1); updateFoot(); return;
    }
    if (!close) return;
    if (a !== b) { e.preventDefault(); replaceRange(a, b, ch + v.slice(a, b) + close, a + 1, b + 1); return; }
    const prev = v[a - 1] || '', next = v[a] || '';
    if (next && !/[\s)\]}.,;:!?]/.test(next)) return;
    if (ch === close && (/[\p{L}\p{N}_]/u.test(prev) || prev === ch)) return;
    e.preventDefault(); replaceRange(a, a, ch + close, a + 1);
  });

  // ---------------------------------------------------- suggestions while typing
  // One list under the caret, fed by three sources; each can be switched off in the footer's
  // Preferences (localStorage verso.suggest):
  //   lang  - after `code:` or a ``` fence: languages, like VS Code (p -> perl, php, python...)
  //   kw    - a lowercase word alone at the start of a line: block keywords (ta -> table:, tabs:, tab:);
  //           right after `[`: inline keywords ([ba -> [badge:)
  //   words - 3+ letters of a word: longer words already used on this page, most used first
  //   slash - `/` at the start of a line or after a space: everything in the Insert list (/tab -> Tabs),
  //           so nobody has to learn the keywords first
  // Up/Down choose, Tab accepts, Esc closes (and it stays closed for that word), Ctrl+Space opens it by hand.
  // Enter accepts in the lang and kw lists, but in the words list only after choosing with the arrows:
  // Enter at the end of a sentence must still start a new line. With nothing typed after a fence no
  // language is preselected, so Enter on a bare ``` still just starts a new line.
  const sg = { el: $('suggest'), items: [], sel: -1, from: 0, open: false, kind: '', moved: false, dismissed: -1 };
  const suggestOn = { kw: true, words: true, lang: true, slash: true };
  try { Object.assign(suggestOn, JSON.parse(localStorage.getItem('verso.suggest'))); } catch { /* defaults */ }
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  src.setAttribute('aria-autocomplete', 'list'); src.setAttribute('aria-controls', 'suggest');
  const BLOCK_HELP = {
    note: 'Box: note', tip: 'Box: tip', info: 'Box: information', warning: 'Box: warning', danger: 'Box: danger',
    success: 'Box: done', question: 'Box: question', more: 'Collapsible section', columns: 'Columns side by side',
    column: 'One column, inside columns:', cards: 'A row of cards', card: 'One card, inside cards:', tabs: 'Tabbed panels',
    tab: 'One tab, inside tabs:', steps: 'Numbered steps', step: 'One step, inside steps:', table: 'Table', image: 'Picture',
    video: 'Video', audio: 'Sound', embed: 'Embed a web page', code: 'Code box', html: 'Raw HTML', css: 'Custom CSS', toc: 'Table of contents',
    quote: 'Big quote', center: 'Centred text', right: 'Right-aligned text', title: 'Page title', subtitle: 'Subtitle',
    author: 'Author', date: 'Date', theme: 'Look of this page', tags: 'Tags (filter the sidebar by them)', pagebreak: 'Page break when printing', space: 'Extra space',
    button: 'Buttons', diagram: 'Boxes and arrows',
  };
  const INLINE_HELP = {
    red: 'Red text', orange: 'Orange text', yellow: 'Yellow text', green: 'Green text', blue: 'Blue text', purple: 'Purple text',
    pink: 'Pink text', gray: 'Grey text', color: 'Text in any colour', mark: 'Highlight', big: 'Big text', small: 'Small text',
    sup: 'Superscript', sub: 'Subscript', b: 'Bold', i: 'Italic', u: 'Underline', s: 'Strike through', kbd: 'Keyboard keys',
    badge: 'Badge', button: 'Button', tip: 'Hover tooltip', footnote: 'Footnote', image: 'Picture in the line', progress: 'Progress bar',
  };
  function matchLangs(prefix) {
    const p = prefix.toLowerCase(), out = [];
    for (const [name, label, aliases] of Verso.LANGUAGES) {
      const words = [name, ...aliases.split(' ').filter(Boolean)];
      const score = !p ? 1 : name === p ? 6 : words.includes(p) ? 5 : name.startsWith(p) ? 4
        : words.some(w => w.startsWith(p)) || label.toLowerCase().startsWith(p) ? 3 : name.includes(p) ? 2 : 0;
      if (score) out.push({ name, label, insert: name, score });
    }
    return out.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name));
  }
  function matchKw(p, set, help) {
    return [...set].filter(k => k.startsWith(p))
      .sort((x, y) => (y === p) - (x === p) || x.length - y.length || x.localeCompare(y))
      .map(k => ({ name: k + ':', label: help[k] || '', insert: k + ': ' }));
  }
  // word -> how often it is used on this page (case-folded; shows the most used spelling)
  const WORD_RE = /\p{L}[\p{L}\p{N}'’-]*[\p{L}\p{N}]/gu;
  const SENTENCE_START = /(?:^|\n[ \t]*(?:[-*+>#]+|\d+[.)]|\[[ xX]\])?[ \t]*|[.!?:]["'’”)\]]?\s+|^\s*)$/;
  let wordCache = { text: null, words: null };
  function pageWords() {
    if (wordCache.text === src.value) return wordCache.words;
    const words = new Map(), v = src.value;
    for (const m of v.matchAll(WORD_RE)) {
      const w = m[0];
      if (w.length < 4) continue;
      const k = w.toLowerCase(), e = words.get(k) || { n: 0, forms: new Map(), name: false };
      e.n++; e.forms.set(w, (e.forms.get(w) || 0) + 1);
      // a capital in the middle of a sentence means a name (Verso, Proxmox): keep it. One only at
      // a sentence or line start (after - # > 1. etc.) is just grammar.
      if (/^\p{Lu}/u.test(w) && !SENTENCE_START.test(v.slice(Math.max(0, m.index - 12), m.index))) e.name = true;
      words.set(k, e);
    }
    wordCache = { text: src.value, words };
    return words;
  }
  function matchWords(prefix) {
    const p = prefix.toLowerCase(), out = [];
    for (const [k, e] of pageWords()) {
      if (k.length <= p.length || !k.startsWith(p)) continue;
      // most used spelling, preferring one that starts like what was typed ("acc" -> accepted, not Accepted)
      const up = /^\p{Lu}/u.test(prefix), sameCase = f => /^\p{Lu}/u.test(f) === up;
      let form = [...e.forms].sort((x, y) => sameCase(y[0]) - sameCase(x[0]) || y[1] - x[1])[0][0];
      if (up && /^\p{Ll}/u.test(form)) form = form[0].toUpperCase() + form.slice(1);   // start of a sentence
      else if (!up && !e.name && /^\p{Lu}\p{Ll}/u.test(form)) form = form[0].toLowerCase() + form.slice(1);
      out.push({ name: form, label: e.n > 1 ? `${e.n}×` : '', insert: form, n: e.n });
    }
    return out.sort((x, y) => y.n - x.n || x.name.length - y.name.length || x.name.localeCompare(y.name)).slice(0, 8);
  }
  /** Is `pos` inside code, raw HTML/CSS or a diagram (a ``` fence or an indented code:/html:/css:/diagram: body)?
   *  There a / is a path or a tag, not a request for the Insert list. */
  function inRawBlock(pos) {
    const lines = src.value.slice(0, pos).split('\n');
    let fence = null, raw = -1;
    for (let i = 0; i < lines.length - 1; i++) {
      const line = lines[i], ind = /^[ \t]*/.exec(line)[0].length, body = line.slice(ind);
      if (fence) { if (body.startsWith(fence)) fence = null; continue; }
      if (raw >= 0 && (!body || ind > raw)) continue;
      raw = -1;
      const f = /^(```|~~~)/.exec(body);
      if (f) { fence = f[1]; continue; }
      if (/^(?:code|html|css|diagram):/.test(body)) raw = ind;
    }
    const last = lines[lines.length - 1], ind = /^[ \t]*/.exec(last)[0].length;
    return !!fence || (raw >= 0 && ind > raw);
  }
  /** The Insert list for `/word`: names that start with it first, then any word of the name, then the rest. */
  function matchSlash(q) {
    const p = q.toLowerCase(), out = [];
    SNIPPETS.forEach((s, k) => {
      const label = s[2].toLowerCase(), words = label.split(/[^\p{L}\p{N}]+/u);
      const score = !p ? 1 : label === p || s[3] === p ? 6 : label.startsWith(p) ? 5 : words.some(w => w.startsWith(p)) ? 4 : s[3].startsWith(p) ? 3
        : s[0].toLowerCase().startsWith(p) ? 2 : label.includes(p) ? 1 : 0;
      if (score) out.push({ name: s[2], label: s[0], icon: s[1], key: s[3], score, k });
    });
    // best match first; among equals the shortest name (/tab -> Tabs before Table), then the Insert menu order
    return out.sort((x, y) => y.score - x.score || (p ? x.name.length - y.name.length : 0) || x.k - y.k);
  }
  /** What to suggest at the caret, or null. `force` = Ctrl+Space: words from the first letter. */
  function suggestContext(force = false) {
    const v = src.value, a = src.selectionStart, b = src.selectionEnd;
    const before = v.slice(v.lastIndexOf('\n', a - 1) + 1, a);
    if (suggestOn.lang) {
      // a selection only counts when it is the language word itself (as a code snippet leaves it)
      const selected = v.slice(a, b);
      const m = (a === b || /^[\w+#.-]+$/.test(selected)) && /^\s*(?:code:[ \t]*|(?:```|~~~)[ \t]*)([\w+#.-]*)$/.exec(before);
      if (m) return { kind: 'lang', prefix: m[1], from: a - m[1].length, selected, items: matchLangs(m[1]) };
    }
    if (a !== b || /^[\p{L}\p{N}_'’-]/u.test(v.slice(a, a + 1))) return null;   // only at the end of a word
    if (suggestOn.slash) {
      const m = /(?:^|[ \t])\/([\p{L}\p{N}-]{0,24})$/u.exec(before);
      const items = m && !inRawBlock(a) && matchSlash(m[1]);
      if (items?.length) return { kind: 'slash', prefix: m[1], from: a - m[1].length - 1, items };
    }
    if (suggestOn.kw) {
      for (const [re, set, help] of [[/^[ \t]*([a-z]{2,12})$/, Verso.BLOCK_KW, BLOCK_HELP], [/(?:^|[^[\\])\[([a-z]{1,12})$/, Verso.INLINE_KW, INLINE_HELP]]) {
        const m = re.exec(before), items = m && matchKw(m[1], set, help);
        if (items?.length) return { kind: 'kw', prefix: m[1], from: a - m[1].length, items };
      }
    }
    if (suggestOn.words && !/\[\[[^\]\n]*$/.test(before)) {   // [[ page links have their own list (desktop app)
      const m = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(\\p{L}[\\p{L}\\p{N}'’-]{${force ? 0 : 2},})$`, 'u').exec(before);
      const items = m && matchWords(m[1]);
      if (items?.length) return { kind: 'words', prefix: m[1], from: a - m[1].length, items };
    }
    return null;
  }
  /** Pixel position of text offset `pos` inside the textarea, via a hidden copy with the same layout. */
  function caretXY(pos) {
    const cs = getComputedStyle(src), m = document.createElement('div');
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'tabSize', 'whiteSpace',
      'overflowWrap', 'wordBreak', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) m.style[k] = cs[k];
    Object.assign(m.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', boxSizing: 'border-box', width: src.clientWidth + 'px', border: '0' });
    m.textContent = src.value.slice(0, pos);
    const mark = m.appendChild(document.createElement('span')); mark.textContent = '​';
    document.body.appendChild(m);
    const r = { x: mark.offsetLeft - src.scrollLeft, y: mark.offsetTop - src.scrollTop, h: parseFloat(cs.lineHeight) || 20 };
    m.remove();
    return r;
  }
  function closeSuggest() {
    if (!sg.open) return;
    sg.open = false; sg.el.hidden = true;
    src.setAttribute('aria-expanded', 'false'); src.removeAttribute('aria-activedescendant');
  }
  /** show: open it if closed (typing); otherwise only refresh an open list (caret moves). force: Ctrl+Space. */
  function updateSuggest(show, force = false) {
    const ctx = suggestContext(force);
    if (!ctx || (!show && !sg.open)) { closeSuggest(); return; }
    if (ctx.from !== sg.dismissed) sg.dismissed = -1;
    else if (!force) { closeSuggest(); return; }   // Esc'd (or already completed) for this word
    const typed = ctx.prefix.toLowerCase();
    if (!ctx.items.length || (ctx.kind !== 'slash' && (ctx.items.length === 1 && ctx.items[0].name.toLowerCase().replace(/:$/, '') === typed))) { closeSuggest(); return; }
    Object.assign(sg, { items: ctx.items, from: ctx.from, kind: ctx.kind, moved: false });
    // a bare / selects nothing yet, so "cd /" + Enter still starts a new line
    sg.sel = (ctx.kind !== 'lang' && ctx.kind !== 'slash') || ctx.prefix ? 0
      : ctx.kind === 'slash' ? -1
      : ctx.selected ? Math.max(0, sg.items.findIndex(it => it.name === ctx.selected.toLowerCase())) : -1;
    const n = ctx.prefix.length;
    sg.el.innerHTML = sg.items.map((it, k) => {
      const name = n && it.name.toLowerCase().startsWith(typed) ? `<b>${esc(it.name.slice(0, n))}</b>${esc(it.name.slice(n))}` : esc(it.name);
      const icon = it.icon ? `<i class="sg-icon" aria-hidden="true">${esc(it.icon)}</i>` : '';
      return `<li role="option" id="sg-${k}" data-k="${k}"><span>${icon}${name}</span><small>${esc(it.label)}</small></li>`;
    }).join('');
    sg.el.setAttribute('aria-label', { lang: 'Code languages', kw: 'Verso keywords', words: 'Words from this page', slash: 'Insert' }[ctx.kind]);
    if (ctx.kind === 'words') sg.el.dataset.hint = 'Tab puts it in · Esc closes';
    else if (ctx.kind === 'slash') sg.el.dataset.hint = 'Type to narrow it down · Enter puts it in · Esc closes';
    else delete sg.el.dataset.hint;
    sg.open = true; sg.el.hidden = false; src.setAttribute('aria-expanded', 'true');
    placeSuggest();
    markSuggest();
  }
  /** Put the list under the start of the word (above it, or shifted left, when it would not fit).
   *  Runs again when the editor scrolls; closes once the line has scrolled out of view. */
  function placeSuggest(e) {
    if (!sg.open) return;
    const c = caretXY(sg.from), wrapEl = sg.el.parentElement;
    // only a real scroll may hide it: while typing, the editor scrolls to the caret just after this runs
    if (e?.type === 'scroll' && (c.y < 0 || c.y + c.h > src.clientHeight)) { closeSuggest(); return; }
    let left = src.offsetLeft + c.x, top = src.offsetTop + c.y + c.h + 2;
    left = Math.max(4, Math.min(left, wrapEl.clientWidth - sg.el.offsetWidth - 4));
    if (top + sg.el.offsetHeight > wrapEl.clientHeight && c.y - sg.el.offsetHeight > 0) top = src.offsetTop + c.y - sg.el.offsetHeight - 2;
    sg.el.style.left = left + 'px'; sg.el.style.top = top + 'px';
  }
  function markSuggest() {
    [...sg.el.children].forEach((li, k) => { li.classList.toggle('on', k === sg.sel); li.setAttribute('aria-selected', k === sg.sel); });
    if (sg.sel >= 0) { const li = sg.el.children[sg.sel]; sg.el.scrollTop = li.offsetTop - (sg.el.clientHeight - li.offsetHeight) / 2; src.setAttribute('aria-activedescendant', 'sg-' + sg.sel); }
    else src.removeAttribute('aria-activedescendant');
  }
  function acceptSuggest(k = sg.sel) {
    const it = sg.items[k], kind = sg.kind, from = sg.from;
    closeSuggest();
    if (!it) return;
    const a = src.selectionStart, rest = kind === 'lang' ? /^[\w+#.-]*/.exec(src.value.slice(a))[0] : '';
    if (kind === 'words') sg.dismissed = from;   // do not offer even longer words for the word just completed
    if (kind === 'slash') {                      // take the /word out, then insert as the Insert menu does
      replaceRange(from, a, '', from);
      runSnippet(it.key);
      return;
    }
    replaceRange(from, a + rest.length, it.insert, from + it.insert.length);
    if (kind === 'kw') updateSuggest(true);      // `code: ` goes straight on to the language list
  }
  /** Keys while the list is open; returns true when the key was used. */
  function suggestKey(e) {
    if (!sg.open) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const n = sg.items.length, d = e.key === 'ArrowDown' ? 1 : -1;
      sg.sel = sg.sel < 0 ? (d > 0 ? 0 : n - 1) : (sg.sel + d + n) % n;
      sg.moved = true;
      markSuggest(); return true;
    }
    const typed = src.value.slice(sg.from, src.selectionStart).toLowerCase(), it = sg.items[sg.sel];
    if (e.key === 'Enter' && it && it.name.toLowerCase().replace(/:$/, '') === typed) { closeSuggest(); return false; }   // already complete: new line
    if (!e.shiftKey && it && (e.key === 'Tab' || (e.key === 'Enter' && (sg.kind !== 'words' || sg.moved)))) { acceptSuggest(); return true; }
    if (e.key === 'Escape') { sg.dismissed = sg.from; closeSuggest(); return true; }
    if (e.key === 'Enter' || e.key === 'Tab') closeSuggest();   // nothing chosen: let the key do its normal job
    return false;
  }
  sg.el.addEventListener('mousedown', e => e.preventDefault());   // keep the caret in the editor
  sg.el.addEventListener('click', e => { const li = e.target.closest('li'); if (li) acceptSuggest(+li.dataset.k); });
  src.addEventListener('input', e => updateSuggest(e.inputType === 'insertText'));
  src.addEventListener('blur', closeSuggest);
  src.addEventListener('scroll', placeSuggest);
  src.addEventListener('click', () => updateSuggest(false));
  src.addEventListener('keyup', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') updateSuggest(false); });
  // Preferences: one checkbox per source
  document.querySelectorAll('[data-suggest]').forEach(box => {
    box.checked = !!suggestOn[box.dataset.suggest];
    box.onchange = () => {
      suggestOn[box.dataset.suggest] = box.checked;
      localStorage.setItem('verso.suggest', JSON.stringify(suggestOn));
      closeSuggest();
    };
  });

  /** Replace [start,end) keeping native undo where the browser supports it. */
  function sayReadOnly() { toast('You can read this page, but not change it.' + (state.mayWrite ? ' Copy its text into a page of your own to work on it.' : ''), 5000); }
  /** Nothing can be typed or put in here: says why. */
  function noTyping() {
    if (readOnly()) sayReadOnly();
    else if (extHooks.handwritten?.()) toast('This is a handwritten note: there is no typed text in it to search or change.', 4500);
    else return false;
    return true;
  }
  function replaceRange(start, end, text, selStart = null, selEnd = null) {
    if (extHooks.handwritten?.() && !start && end === src.value.length) {      // an earlier version comes back: the whole page
      src.value = text; src.dispatchEvent(new Event('input')); return;
    }
    if (noTyping()) return;
    src.focus();
    src.setSelectionRange(start, end);
    // Chrome mishandles insertText with an empty string; a plain delete is reliable
    const ok = text === '' ? (start === end || document.execCommand('delete')) : document.execCommand('insertText', false, text);
    if (!ok) {
      src.setRangeText(text, start, end, 'end');
      onEdit();
    }
    if (selStart !== null) src.setSelectionRange(selStart, selEnd ?? selStart);
  }

  function lineBounds(pos) {
    const v = src.value;
    const s = v.lastIndexOf('\n', pos - 1) + 1;
    let e = v.indexOf('\n', pos); if (e < 0) e = v.length;
    return [s, e];
  }

  function wrapSelection(left, right = left) {
    const { selectionStart: s, selectionEnd: e, value: v } = src;
    const sel = v.slice(s, e);
    if (sel && v.slice(s - left.length, s) === left && v.slice(e, e + right.length) === right) {
      replaceRange(s - left.length, e + right.length, sel, s - left.length, e - left.length);  // toggle off
      return;
    }
    const text = sel || 'text';
    replaceRange(s, e, left + text + right, s + left.length, s + left.length + text.length);
  }

  function indentLines(out) {
    const { selectionStart: s0, selectionEnd: e0, value: v } = src;
    const [ls] = lineBounds(s0);
    const [, le] = lineBounds(e0 > s0 && v[e0 - 1] === '\n' ? e0 - 1 : e0);
    const lines = v.slice(ls, le).split('\n');
    const next = lines.map(l => (out ? l.replace(/^( {1,2}|\t)/, '') : '  ' + l));
    const text = next.join('\n');
    const firstDelta = next[0].length - lines[0].length;
    replaceRange(ls, le, text);
    if (s0 === e0) src.setSelectionRange(Math.max(ls, s0 + firstDelta), Math.max(ls, s0 + firstDelta));
    else src.setSelectionRange(ls, ls + text.length);
  }

  /** The whole lines the selection touches, as [start, end]. */
  function pickedLines() {
    const { selectionStart: s, selectionEnd: e, value: v } = src;
    return [lineBounds(s)[0], lineBounds(e > s && v[e - 1] === '\n' ? e - 1 : e)[1]];
  }
  /** Tick the to-dos on the selected lines, or untick them when all of them are ticked. */
  function tickLines() {
    if (noTyping()) return;
    const { selectionStart: s, selectionEnd: e, scrollTop } = src, [ls, le] = pickedLines();
    const lines = src.value.slice(ls, le).split('\n'), todos = lines.filter(l => TODO.test(l));
    if (!todos.length) { toast('There is no to-do on this line. A to-do starts with [ ]'); return; }
    const mark = todos.every(l => TODO.exec(l)[2] !== ' ') ? ' ' : 'x';
    replaceRange(ls, le, lines.map(l => l.replace(TODO, (m, a) => `${a}${mark}]`)).join('\n'), s, e);
    closeSuggest();                                        // nothing was typed
    src.scrollTop = scrollTop;
  }
  /** Move the selected lines one line up (-1) or down (1). */
  function moveLines(step) {
    if (noTyping()) return;
    const { selectionStart: s, selectionEnd: e, value: v } = src, [ls, le] = pickedLines(), block = v.slice(ls, le);
    if (step < 0 ? !ls : le === v.length) return;
    const [a, b] = lineBounds(step < 0 ? ls - 1 : le + 1), other = v.slice(a, b), by = step * (other.length + 1);
    replaceRange(Math.min(a, ls), Math.max(b, le), step < 0 ? block + '\n' + other : other + '\n' + block, s + by, e + by);
    closeSuggest();
    const y = caretXY(src.selectionStart).y;
    if (y < 8) src.scrollTop += y - 8;                     // the browser only shows the end of what was put in
  }

  function onEnter(e) {
    const { selectionStart: s, selectionEnd: end, value: v } = src;
    if (s !== end) return;
    const [ls] = lineBounds(s);
    const line = v.slice(ls, s);
    const ind = line.match(/^\s*/)[0];
    const t = line.slice(ind.length);
    let m;
    // continue lists; an empty item ends the list
    if ((m = t.match(/^((?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|\[[ xX]\]\s+)(.*)$/))) {
      e.preventDefault();
      if (!m[2].trim()) { replaceRange(ls, s, ind.slice(2)); return; }
      let marker = m[1].replace(/\[[xX]\]/, '[ ]');
      const num = marker.match(/^(\d+)([.)])/);
      if (num) marker = marker.replace(/^\d+/, String(+num[1] + 1));
      replaceRange(s, s, '\n' + ind + marker);
      return;
    }
    // after a block keyword that takes a body, indent one step
    if ((m = t.match(/^([a-z]+):(.*)$/)) && Verso.BLOCK_KW.has(m[1]) && (CONTAINER_KW.has(m[1]) || !m[2].trim())) {
      e.preventDefault();
      replaceRange(s, s, '\n' + ind + '  ');
      return;
    }
    if (ind) { e.preventDefault(); replaceRange(s, s, '\n' + ind); }
  }

  /** Insert a block snippet on its own line, keeping the current indentation.
   *  `§word§` is selected after inserting, a single `§` marks the caret. */
  function insertBlock(snippet) {
    const { selectionStart: s, selectionEnd: e, value: v } = src;
    const [ls, le] = lineBounds(s);
    const cur = v.slice(ls, le);
    const ind = cur.match(/^\s*/)[0];
    const sel = v.slice(s, e);
    let text = snippet.replace(/\n/g, '\n' + ind);
    if (sel) text = text.replace(/§[^§]*§|§/, sel + '§');
    let at = s, endAt = e;
    if (!sel && cur.trim()) { at = le; endAt = le; text = '\n\n' + ind + text; }
    else if (!sel) { at = ls + ind.length; endAt = le; }
    if (endAt === v.length || v[endAt] !== '\n') text += '\n';
    const ph = text.match(/§([^§]*)§/);
    let a, b;
    if (ph) { a = text.indexOf('§'); b = a + ph[1].length; text = text.replace(/§([^§]*)§/, '$1'); }
    else { a = text.indexOf('§'); if (a < 0) a = text.length; b = a; text = text.replace('§', ''); }
    replaceRange(at, endAt, text, at + a, at + b);
  }

  /** Undo (or redo) from a menu: on the paper of a handwritten note, else in the text. */
  function undo(back = true) {
    if (extHooks.undo?.(back)) return;
    src.focus(); document.execCommand(back ? 'undo' : 'redo');
  }
  function insertInline(snippet) {
    const { selectionStart: s, selectionEnd: e, value: v } = src;
    const sel = v.slice(s, e);
    let text = snippet;
    if (sel) text = text.replace(/§[^§]*§|§/, sel + '§');
    const placeholder = text.match(/§([^§]*)§/);
    let a, b;
    if (placeholder) {
      a = s + text.indexOf('§'); b = a + placeholder[1].length;
      text = text.replace(/§([^§]*)§/, '$1');
    } else {
      a = b = s + Math.max(0, text.indexOf('§'));
      text = text.replace('§', '');
    }
    replaceRange(s, e, text, a, b);
  }

  // ------------------------------------------------------- snippet catalogue
  // §...§ = selected placeholder, single § = caret
  const SNIPPETS = [
    ['Text', '🔗', 'Link', 'link', 'i', '[§text§ -> https://]'],
    ['Text', '📄', 'Link to another page', 'doclink', 'i', '[[§Page name§]]'],
    ['Text', '🏷', 'Badge', 'badge', 'i', '[badge: §New§ | green]'],
    ['Text', '🎨', 'Coloured text', 'color', 'i', '[red: §text§]'],
    ['Text', '🖍', 'Highlight', 'mark', 'i', '==§text§=='],
    ['Text', '⌨', 'Keyboard keys', 'kbd', 'i', '[kbd: §Ctrl+C§]'],
    ['Text', '¹', 'Footnote', 'footnote', 'i', '[footnote: §source or remark§]'],
    ['Text', '💬', 'Hover tooltip', 'tip', 'i', '[tip: §word§ | explanation shown on hover]'],
    ['Text', '🔘', 'Button (inline)', 'ibutton', 'i', '[button: §Download§ -> https://]'],
    ['Text', '📊', 'Progress bar', 'progress', 'i', '[progress: §60§]'],
    ['Text', '🔠', 'Big text', 'big', 'i', '[big: §text§]'],
    ['Text', '{}', 'Variable', 'var', 'b', 'set §name§ = value'],
    ['Structure', '🅷', 'Heading', 'h1', 'b', '# §Heading§'],
    ['Structure', '🅷', 'Sub-heading', 'h2', 'b', '## §Sub-heading§'],
    ['Structure', '🅷', 'Small heading', 'h3', 'b', '### §Heading§'],
    ['Structure', '📰', 'Title block', 'titleblock', 'b', 'title: §Page title§\nsubtitle: A short description\nauthor: Your name\ndate:'],
    ['Structure', '📑', 'Table of contents', 'toc', 'b', 'toc:§'],
    ['Structure', '#', 'Tags', 'tags', 'b', 'tags: §work, ideas§'],
    ['Structure', '•', 'Bullet list', 'list', 'b', '- §item§\n- item'],
    ['Structure', '1.', 'Numbered list', 'numbers', 'b', '1. §first§\n2. second'],
    ['Structure', '☑', 'Checklist', 'check', 'b', '[ ] §to do§\n[x] done'],
    ['Structure', '―', 'Divider', 'hr', 'b', '---\n§'],
    ['Structure', '⤓', 'Page break (print)', 'pagebreak', 'b', 'pagebreak:\n§'],
    ['Boxes', '📝', 'Note', 'note', 'b', 'note: §Something worth knowing.§'],
    ['Boxes', '💡', 'Tip', 'tip-box', 'b', 'tip: §A helpful hint.§'],
    ['Boxes', '⚠️', 'Warning', 'warning', 'b', 'warning: §Be careful§\n  Explain what could go wrong.'],
    ['Boxes', '⛔', 'Danger', 'danger', 'b', 'danger: §Do not do this.§'],
    ['Boxes', '✅', 'Success', 'success', 'b', 'success: §It worked!§'],
    ['Boxes', '▸', 'Collapsible section', 'more', 'b', 'more: §Click to expand§\n  Hidden until opened.'],
    ['Boxes', '❝', 'Big quote', 'quote', 'b', 'quote: §Words worth repeating.§ | Someone wise'],
    ['Layout', '▥', 'Two columns', 'columns', 'b', 'columns:\n  column:\n    §Left side§\n  column:\n    Right side'],
    ['Layout', '▥', 'Three columns', 'columns3', 'b', 'columns:\n  column:\n    §One§\n  column:\n    Two\n  column:\n    Three'],
    ['Layout', '🃏', 'Cards', 'cards', 'b', 'cards:\n  card: §First§ | blue\n    Short description.\n  card: Second | green\n    Short description.\n  card: Third | purple\n    Short description.'],
    ['Layout', '⧉', 'Tabs', 'tabs', 'b', 'tabs:\n  tab: §First tab§\n    Content of the first tab.\n  tab: Second tab\n    Content of the second tab.'],
    ['Layout', '①', 'Steps', 'steps', 'b', 'steps:\n  step: §Do this first§\n    Details.\n  step: Then this\n    Details.'],
    ['Layout', '⇔', 'Centered', 'center', 'b', 'center:\n  §Centered text§'],
    ['Layout', '🔘', 'Buttons', 'button', 'b', 'button: §Get started§ -> https:// | Learn more -> #'],
    ['Media', '▦', 'Table', 'table', 'b', 'table: §Caption§\n  Name | Role | Since\n  Ann | Editor | 2024\n  Ben | Writer | 2025'],
    ['Media', '🖼', 'Image from your computer', 'upload', 'x', ''],
    ['Media', '🌐', 'Image from a web address', 'imageurl', 'b', 'image: §https://§ | medium | Caption'],
    ['Media', '▶', 'Video (YouTube, Vimeo or file)', 'video', 'b', 'video: §https://www.youtube.com/watch?v=§'],
    ['Media', '🔊', 'Sound file', 'audio', 'b', 'audio: §recording.mp3§ | Caption'],
    ['Media', '🪟', 'Embed a web page', 'embed', 'b', 'embed: §https://§ | height: 400'],
    ['Media', '</>', 'Code', 'code', 'b', 'code: §python§\n  print("hello")'],
    ['Media', '🔀', 'Diagram (boxes and arrows)', 'diagram', 'b', 'diagram: §Home network§\n  Laptop -> Router: Wi-Fi\n  Router -> Server\n  Router -> Printer\n  Server | blue'],
    ['Advanced', '🧩', 'Raw HTML', 'html', 'b', 'html:\n  §<div>anything</div>§'],
    ['Advanced', '🎨', 'Custom CSS', 'css', 'b', 'css:\n  §.verso h1 { color: teal; }§'],
    ['Advanced', '🌓', 'Theme (look, light / dark, wide)', 'theme', 'b', 'theme: §wide§'],
  ];
  const SNIP = Object.fromEntries(SNIPPETS.map(s => [s[3], s]));

  /** An add-on's own row in the Insert list (Ctrl+/ and the / menu): [group, icon, name, key, '', what it does]. */
  function addSnippet(s, run) { SNIPPETS.splice(SNIPPETS.findLastIndex(x => x[0] === s[0]) + 1 || SNIPPETS.length, 0, s); SNIP[s[3]] = s; snippetRuns[s[3]] = run; }
  const snippetRuns = {};
  function runSnippet(key) {
    const s = SNIP[key];
    if (!s) return;
    if (snippetRuns[key]) { snippetRuns[key](); return; }
    if (key === 'upload') { $('fileInput').click(); return; }
    if (s[4] === 'i') insertInline(s[5]);
    else insertBlock(s[5]);
    updateSuggest(true);   // a code snippet leaves its language selected: offer the list straight away
  }

  // ----------------------------------------------------------------- palette
  let palItems = [], palSel = 0, palCaret = null;
  function openPalette() {
    if (noTyping()) return;
    palCaret = [src.selectionStart, src.selectionEnd];
    $('palette').hidden = false; $('paletteInput').value = ''; palSel = 0; drawPalette();
    $('paletteInput').focus();
  }
  function closePalette(restore = true) {
    $('palette').hidden = true;
    if (restore) { src.focus(); if (palCaret) src.setSelectionRange(...palCaret); }
  }
  function drawPalette() {
    const q = $('paletteInput').value.trim().toLowerCase();
    palItems = SNIPPETS.filter(s => !q || `${s[0]} ${s[2]} ${s[3]} ${s[5]}`.toLowerCase().includes(q));
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    const ul = $('paletteList'); ul.textContent = '';
    let group = '';
    palItems.forEach((s, k) => {
      if (s[0] !== group && !q) {
        group = s[0];
        ul.append(Object.assign(document.createElement('li'), { className: 'group', textContent: group }));
      }
      const li = document.createElement('li');
      li.className = k === palSel ? 'sel' : '';
      li.innerHTML = '<span class="pi"></span><span class="pl"></span><span class="pd"></span>';
      li.children[0].textContent = s[1]; li.children[1].textContent = s[2];
      li.children[2].textContent = s[5].split('\n')[0].replace(/§/g, '');
      li.onmousemove = () => { if (palSel !== k) { palSel = k; drawPalette(); } };
      li.onclick = () => choosePalette(k);
      ul.append(li);
    });
    ul.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }
  function choosePalette(k) {
    const s = palItems[k];
    if (!s) return;
    closePalette(true);
    runSnippet(s[3]);
  }
  $('paletteInput').addEventListener('input', () => { palSel = 0; drawPalette(); });
  $('paletteInput').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { palSel = (palSel + 1) % palItems.length; drawPalette(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palSel = (palSel - 1 + palItems.length) % palItems.length; drawPalette(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choosePalette(palSel); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  $('palette').addEventListener('mousedown', e => { if (e.target === $('palette')) closePalette(); });

  // ------------------------------------------------------------ media upload
  /** Store one picture or video for `page` (on a shared page it goes to that page's owner). Resolves to its name. */
  const uploadMedia = async (f, fname, page) =>
    (await (await api('POST', '/api/media', f, { 'X-Filename': encodeURIComponent(fname), ...(isShared(page) ? { 'X-Shared-Page': encodeURIComponent(page) } : {}) })).json()).name;
  /** Put pictures on lines of their own. Selected text stays as it is: they go after it. */
  function insertMedia(lines) {
    src.setSelectionRange(src.selectionEnd, src.selectionEnd);
    insertBlock(lines + '§');
  }
  async function uploadFiles(files) {
    if (noTyping()) return;
    const texts = files.filter(f => TEXT_EXT.test(f.name));
    if (texts.length) { importFiles(texts); files = files.filter(f => !TEXT_EXT.test(f.name)); }
    const names = [], page = state.current;
    for (const f of files) {
      if (!/^(image|video|audio)\//.test(f.type)) { toast(/\.pdf$/i.test(f.name) && exts.some(x => x.id === 'draw') ? 'To write on a PDF, open a handwritten note and press Add PDF or picture.' : `Skipped ${f.name}: not a picture, video or sound file`, 5000); continue; }
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const fname = f.name && f.name !== 'image.png' ? f.name : `pasted-${Date.now()}.${ext}`;
      try {
        names.push([await uploadMedia(f, fname, page), f.type]);
      } catch (e) { toast('Upload failed: ' + e.message); }
    }
    if (!names.length) return;
    if (state.current !== page) { toast('You went to another page while the picture was uploading: add it again there.', 5000); return; }
    if (state.current === GUIDE) toast('Images are saved, but the guide itself is not');
    insertMedia(names.map(([n, t]) => `${t.split('/')[0]}: ${n}`).join('\n'));
  }

  // ----------------------------------------------------------------- export
  // What a standalone page needs: verso.css, the installed looks' stylesheets, and every font face
  // (core + looks, urls made absolute so exportHtml can inline them). Reset when add-ons change.
  let assetCache = null;
  function pageAssets() {
    assetCache = assetCache || (async () => {
      const text = async url => { try { const r = await fetch(url); return r.ok ? await r.text() : ''; } catch { return ''; } };
      const lookCss = {};
      let fontsCss = Verso.rebaseFonts(await text('/static/fonts/fonts.css'), '/static/fonts/');
      for (const m of exts.filter(x => x.kind === 'look')) {
        if (m.documentCss) lookCss[m.id] = await text(`/ext/${m.id}/${m.documentCss}`);
        if (m.fontsCss) fontsCss += '\n' + Verso.rebaseFonts(await text(`/ext/${m.id}/${m.fontsCss}`), `/ext/${m.id}/${m.fontsCss.replace(/[^/]*$/, '')}`);
      }
      return { css: await text('/static/verso.css'), lookCss, fontsCss };
    })();
    return assetCache;
  }
  /** A standalone page for `source` in the current look (History, AI previews; exports add fonts). */
  async function renderStandalone(source, extra = {}) {
    const a = await pageAssets();
    return Verso.renderPage(source, a.css, { ...renderOpts, lookCss: a.lookCss, ...extra });
  }
  const toDataUrl = async url => {
    const blob = await (await fetch(url)).blob();
    return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  };
  async function exportHtml() {
    const a = await pageAssets();
    const name = $('docName').value || 'document';
    let html = Verso.renderPage(src.value, a.css, { mediaBase: renderOpts.mediaBase, docLink: n => encodeURIComponent(n.trim()) + '.html',
      theme: renderOpts.theme, types: renderOpts.types, colors: renderOpts.colors, mode: 'auto', fontsCss: a.fontsCss, lookCss: a.lookCss });
    // embed the fonts the page uses (only in the page's own <style>, never in the document body)
    const cut = html.indexOf('</style>');
    let head = html.slice(0, cut);
    for (const f of new Set([...head.matchAll(/url\("(\/[\w./-]+\.woff2)"\)/g)].map(m => m[1]))) {
      try { head = head.split(`url("${f}")`).join(`url("${await toDataUrl(f)}")`); } catch { /* falls back to system fonts */ }
    }
    html = head + html.slice(cut);
    const media = [...new Set([...html.matchAll(/(?:src|href)="(\/(?:shared-)?media\/[^"]+)"/g)].map(m => m[1]))];
    for (const url of media) {      // embed local images so the file works on its own
      try {
        const data = await toDataUrl(url.replace(/&amp;/g, '&'));
        html = html.split(`"${url}"`).join(`"${data}"`);
      } catch { /* leave the link */ }
    }
    return { name, html };
  }
  /** The .svg of a handwritten note with its pictures inside: as a file of its own it can't fetch them. */
  async function withPictures(svg) {
    for (const url of new Set([...svg.matchAll(/<image [^>]*href="([^"]+)"/g)].map(m => m[1]))) {
      let data = '';
      try { data = await toDataUrl(renderOpts.mediaBase + url.slice(url.lastIndexOf('/') + 1)); } catch { /* gone: its place stays white */ }
      svg = svg.split(`href="${url}"`).join(`href="${data}"`);
    }
    return svg;
  }
  /** The page as a Word file (static/convert.js), built from what the preview shows; pictures from /media/ go inside. */
  /** An .svg picture as { blob: a .png of twice as many pixels (at most 4000 a side), so it prints sharp; width, height: its own }. */
  async function svgToPng(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const w = img.naturalWidth || 600, h = img.naturalHeight || 400, k = Math.min(2, 4000 / Math.max(w, h));
      const c = el('canvas', { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return { blob: await new Promise((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('picture'))), 'image/png')), width: w, height: h };
    } finally { URL.revokeObjectURL(url); }
  }
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  async function exportDocx() {
    const r = Verso.render(src.value, { ...renderOpts, preview: false, docLink: n => '#doc:' + encodeURIComponent(n) });
    const article = new DOMParser().parseFromString(r.html, 'text/html').querySelector('article');
    // handwriting: pictures of at most a page high, one under the other
    const drawn = [];
    for (const svg of article.querySelectorAll('.handwriting > .drawing')) {
      const [, , w, h] = svg.getAttribute('viewBox').split(' ').map(Number), pieces = [];
      for (let y = 0; y < h; y += 1280) {
        const part = Math.min(1280, h - y), piece = svg.cloneNode(true);
        for (const [k, v] of [['viewBox', `0 ${y} ${w} ${part}`], ['height', part]]) piece.setAttribute(k, v);
        for (const i of piece.querySelectorAll('image')) if (+i.getAttribute('y') >= y + part || +i.getAttribute('y') + +i.getAttribute('height') <= y) i.remove();
        const file = new Blob([await withPictures(new XMLSerializer().serializeToString(piece))], { type: 'image/svg+xml' });
        pieces.push(el('p', {}, el('img', { src: `drawn:${drawn.push(file) - 1}` })));
      }
      svg.parentNode.replaceWith(...pieces);
    }
    const image = async url => {
      const own = /^drawn:(\d+)$/.exec(url);
      if (!own && !url.startsWith(renderOpts.mediaBase)) return null;      // other sites' pictures stay a [picture: …] note
      let blob = own ? drawn[+own[1]] : await (await api('GET', url.replace(/&amp;/g, '&'))).blob();
      let size = null;                                                     // Word can't show .svg
      if (blob.type.startsWith('image/svg+xml')) ({ blob, ...size } = await svgToPng(blob));
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' }[blob.type];
      if (!ext) return null;
      let { width, height } = size || { width: 600, height: 400 };
      if (!size) try { const bmp = await createImageBitmap(blob); width = bmp.width; height = bmp.height; bmp.close(); } catch { /* keep the guess */ }
      return { data: new Uint8Array(await blob.arrayBuffer()), ext, width, height };
    };
    return VersoConvert.docx(article, { title: r.title || $('docName').value, image });
  }
  /** The page as Markdown (Verso.toMarkdown: what Markdown can't say keeps its words, loses its styling).
   *  A page that shows pictures or videos from the library becomes a .zip: the .md file and a media/ folder
   *  with them, so the links in the file keep working. */
  async function exportMarkdown(name) {
    const media = new Set();
    const drawn = new Map();                 // handwriting becomes a picture beside them
    const md = Verso.toMarkdown(src.value, { media, drawn });
    const base = name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'document';
    // only plain names inside media/: a name with .. or an absolute path would land outside it when unpacked
    const files = [...media].filter(m => !m.includes('\\') && !m.split('/').some(p => !p || p === '.' || p === '..'));
    if (!files.length && !drawn.size) return { filename: `${base}.md`, data: md, type: 'text/markdown', missing: 0 };
    const entries = [{ name: `${base}.md`, data: md }];
    for (const [n, svg] of drawn) entries.push({ name: 'media/' + n, data: new TextEncoder().encode(await withPictures(svg)) });
    let missing = 0;
    for (const m of files) {
      try { entries.push({ name: 'media/' + m, data: new Uint8Array(await (await api('GET', renderOpts.mediaBase + m.split('/').map(encodeURIComponent).join('/'))).arrayBuffer()) }); }
      catch { missing++; }
    }
    return { filename: `${base}.zip`, data: VersoZip.zip(entries), type: 'application/zip', missing, pictures: files.length - missing };
  }
  function download(filename, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  /** Open an exported page in a new tab (web app: the browser keeps the download itself out of reach).
   *  The page runs in a sandboxed frame with its own origin, so its scripts can never reach Verso. */
  function openHtmlCopy(html, title) {
    const w = window.open('', '_blank');
    if (!w) { toast('The browser blocked the new tab. Open the file from your downloads.', 5000); return; }
    w.opener = null;
    const d = w.document;
    d.title = title;
    d.body.style.margin = '0';
    const f = d.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox');
    f.style.cssText = 'border:0;position:fixed;inset:0;width:100%;height:100%';
    f.srcdoc = html;
    d.body.append(f);
  }
  /** Saving an exported file. The web app downloads it; the desktop app replaces this with a save dialog
   *  and a notification that opens the file (desktop/renderer/desktop.js). */
  const exportHooks = {
    saveFile(filename, text, type) {
      download(filename, text, type);
      if (type === 'text/html') toast('HTML downloaded.', 8000, { label: 'Open it', run: () => openHtmlCopy(text, filename) });
      else toast('Downloaded ' + filename);
    },
  };
  async function doExport(kind) {
    $('exportMenu').hidden = true;
    const name = $('docName').value || 'document';
    if (kind === 'html') { const r = await exportHtml(); await exportHooks.saveFile(`${r.name}.html`, r.html, 'text/html'); }
    if (kind === 'copy') {   // a bare snippet has no script, so leave the copy buttons out
      await navigator.clipboard.writeText(Verso.render(src.value, renderOpts).html.replace(/<button type="button" class="copy-code"[^>]*>Copy<\/button>/g, ''));
      toast('HTML copied');
    }
    if (kind === 'source') await exportHooks.saveFile(`${name}.verso`, src.value, 'text/plain');
    if (kind === 'md') {
      try {
        const r = await exportMarkdown(name);
        await exportHooks.saveFile(r.filename, r.data, r.type);
        // (a .zip because of pictures is explained in the menu's hover help; the saved-file toast stays, with its Open)
        if (r.missing) toast(`${r.missing === 1 ? 'One picture' : `${r.missing} pictures`} could not be found and ${r.missing === 1 ? 'was' : 'were'} left out of the .zip.`, 8000);
      } catch (e) { toast('Markdown export failed: ' + e.message, 6000); }
    }
    if (kind === 'docx') {
      try { await exportHooks.saveFile(`${name}.docx`, await exportDocx(), DOCX_TYPE); } catch (e) { toast('Word export failed: ' + e.message, 6000); }
    }
    if (kind === 'print') {
      if (extHooks.handwritten?.()) { if (!isRead()) setView('read'); } else if (main.classList.contains('view-write')) setView('split');
      await renderPreview(true);
      frame.contentWindow.print();
    }
  }

  // ------------------------------------------------------------------- view
  function setView(v) {
    main.classList.remove('view-write', 'view-split', 'view-read');
    main.classList.add('view-' + v);
    document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    localStorage.setItem('verso.view', v);
    if (v !== 'read') src.focus();
    if (renderPreview.waits) renderPreview(true);
    applyZoom();
  }

  // -------------------------------------------------------------- read zoom
  // Read view only: scales the page in the preview, like browser zoom (CSS zoom on the iframe's
  // root, so text reflows to the pane). Ctrl+= / Ctrl+- / Ctrl+0, Ctrl+scroll or the − 100% + buttons.
  // Remembered in localStorage; Write and Side by side always show 100%.
  const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];
  let readZoom = +localStorage.getItem('verso.readZoom');
  if (!ZOOMS.includes(readZoom)) readZoom = 100;
  const isRead = () => main.classList.contains('view-read');

  async function applyZoom() {
    $('zoomPct').textContent = readZoom + '%';
    $('zoomOut').disabled = readZoom === ZOOMS[0];
    $('zoomIn').disabled = readZoom === ZOOMS[ZOOMS.length - 1];
    const doc = await previewReady, root = doc.documentElement, se = doc.scrollingElement;
    // the View menu's text size, times the Read view zoom
    const z = Math.round(textScale() * (isRead() ? readZoom : 100)) / 100;
    const want = z !== 1 ? String(z) : '';
    if (root.style.zoom === want) return;
    // keep the reader at the same place in the text
    const room = se.scrollHeight - se.clientHeight, at = room > 0 ? se.scrollTop / room : 0;
    root.style.zoom = want;
    se.scrollTo({ top: at * (se.scrollHeight - se.clientHeight), behavior: 'instant' });
  }
  /** step +1 / -1 moves along ZOOMS; 0 goes back to 100%. */
  function zoomBy(step) {
    const i = ZOOMS.indexOf(readZoom);
    readZoom = step === 0 ? 100 : ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + step))];
    localStorage.setItem('verso.readZoom', readZoom);
    applyZoom();
  }
  /** Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0 in Read view. Returns true when it handled the key. */
  function zoomKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || !isRead()) return false;
    const step = { '=': 1, '+': 1, '-': -1, '_': -1, '0': 0 }[e.key];
    if (step === undefined) return false;
    e.preventDefault(); e.stopPropagation();
    zoomBy(step);
    return true;
  }
  // Ctrl+scroll: one mouse-wheel notch (~100) is one step; touchpad pinches send many small deltas.
  let wheelSum = 0;
  function zoomWheel(e) {
    if (!e.ctrlKey || !isRead()) return;
    e.preventDefault();
    wheelSum += e.deltaY;
    if (Math.abs(wheelSum) < 50) return;
    zoomBy(wheelSum < 0 ? 1 : -1);
    wheelSum = 0;
  }
  $('zoomOut').onclick = () => zoomBy(-1);
  $('zoomIn').onclick = () => zoomBy(1);
  $('zoomPct').onclick = () => zoomBy(0);

  // ----------------------------------------------------------------- events
  src.addEventListener('input', onEdit);
  src.addEventListener('scroll', () => {
    hl.scrollTop = src.scrollTop; findHl.scrollTop = src.scrollTop;
    if (!syncToCaret.typing) syncScroll('editor');
  });

  // --------------------------------------------------------------- shortcuts
  // Every key of the shared editor, in the table of static/keys.js. The desktop app adds its own (Desktop.command);
  // only the web app needs some of them here, because there the desktop app has them already.
  const WRITING = { bold: () => wrapSelection('*'), italic: () => wrapSelection('/'), underline: () => wrapSelection('_'), link: () => runSnippet('link'),
    todo: tickLines, 'line-up': () => moveLines(-1), 'line-down': () => moveLines(1) };
  const ANYWHERE = [
    { id: 'save', label: 'Save this page', keys: 'Ctrl+S', group: 'File', run: () => save() },
    { id: 'find', label: 'Find in this page', keys: 'Ctrl+F', group: 'Edit', run: () => openFind(false) },
    { id: 'replace', label: 'Replace', keys: 'Ctrl+H', group: 'Edit', run: () => openFind(true) },
    { id: 'insert', label: 'Insert a block', keys: 'Ctrl+/', group: 'Edit', run: () => { if ($('palette').hidden) openPalette(); else closePalette(); } },
    { id: 'view-write', label: 'Write only', keys: 'Ctrl+1', group: 'View', run: () => setView('write') },
    { id: 'view-split', label: 'Side by side', keys: 'Ctrl+2', group: 'View', run: () => setView('split') },
    { id: 'view-read', label: 'Read only', keys: 'Ctrl+3', group: 'View', run: () => setView('read') },
    { id: 'rename', label: 'Rename the page or folder', keys: 'F2', group: 'Page', run: () => renameHere() },
    { id: 'search', label: 'Search your pages', group: 'Page', run: () => openSearch() },
    { id: 'todos', label: 'To-dos', group: 'Page', run: () => $('todoBtn').click() },
    ...(window.desktop ? [] : [
      { id: 'new-page', label: 'New note', group: 'File', run: () => newDoc() },
      { id: 'history', label: 'Page history', group: 'Page', run: () => { if (!$('historyBtn').hidden) openHistory(); } },
      { id: 'bin', label: 'Bin', group: 'Page', run: () => $('binBtn').click() },
    ]),
  ];
  for (const c of ANYWHERE) K.add(c.id, c);
  for (const [id, label, keys] of [['bold', 'Bold', 'Ctrl+B'], ['italic', 'Italic', 'Ctrl+I'], ['underline', 'Underline', 'Ctrl+U'], ['link', 'Link', 'Ctrl+K'],
    ['todo', 'Tick or untick the to-do', 'Ctrl+Enter'], ['line-up', 'Move the line up', 'Alt+ArrowUp'], ['line-down', 'Move the line down', 'Alt+ArrowDown'],
    ['change-all', 'Change all occurrences', 'Ctrl+Shift+K'], ['suggest', 'Show suggestions', 'Ctrl+Space']]) K.add(id, { label, keys, group: 'Edit' });
  K.add('page-delete', { label: 'Move to the bin', keys: 'Delete', group: 'In the page list', bare: true });
  for (const [group, label, keys, shown] of [
    ['In the page list', 'Go up or down', 'ArrowUp', '↑ ↓'], ['In the page list', 'Fold or unfold a folder', 'ArrowLeft', '← →'], ['In the page list', 'Open the page', 'Enter'],
    ['In the page list', 'Select the page', 'Space'], ['In the page list', 'Select several in a row', 'Shift+ArrowUp', 'Shift+↑ ↓'],
    ['Edit', 'Undo', 'Ctrl+Z'], ['Edit', 'Redo', 'Ctrl+Y'], ['Edit', 'Select all', 'Ctrl+A'], ['Edit', 'Cut', 'Ctrl+X'], ['Edit', 'Copy', 'Ctrl+C'],
    ['Edit', 'Paste', 'Ctrl+V'], ['Edit', 'Paste as plain text', 'Ctrl+Shift+V'], ['Edit', 'Indent or outdent', 'Tab', 'Tab, Shift+Tab'],
    ['View', 'Read: larger or smaller text', 'Ctrl+=', 'Ctrl+= Ctrl+-'], ['View', 'Read: normal size', 'Ctrl+0']]) K.add('fixed ' + keys, { label, keys, group, shown, fixed: true });
  for (const [k, what] of [['Ctrl+Shift+Z', 'Redo'], ['Ctrl+-', 'smaller text'], ['Ctrl++', 'larger text'], ['Ctrl+Shift+_', 'smaller text'], ['Ctrl+Shift++', 'larger text']]) K.reserve(k, `is for “${what}”`);

  // ------------------------------------------------- change all occurrences
  // Select some text (or put the caret in a word) and choose "Change all occurrences" (right-click,
  // Ctrl+Shift+K): every copy on the page is marked and what you type changes them all at once, like
  // several cursors. A caret in a word matches whole words only; a selection matches exactly (case too).
  // Each keystroke is one undo step. Esc, Enter, a click outside the word or Ctrl+Z ends it.
  const CHANGE_ALL = 'Ctrl+Shift+K';
  const ca = { on: false, at: [], len: 0, k: 0, busy: false, skipInput: false, flush: 0 };
  const WORD_CH = /[\p{L}\p{N}_]/u;
  function wordAt(pos) {
    const v = src.value;
    let a = pos, b = pos;
    while (a > 0 && WORD_CH.test(v[a - 1])) a--;
    while (b < v.length && WORD_CH.test(v[b])) b++;
    return a < b ? [a, b] : null;
  }
  /** What "Change all occurrences" would work on now: [start, end, whole word?] or null. */
  function changeAllTarget() {
    const a = src.selectionStart, b = src.selectionEnd;
    if (a !== b) return src.value.slice(a, b).includes('\n') ? null : [a, b, false];
    const w = wordAt(a);
    return w ? [...w, true] : null;
  }
  function startChangeAll() {
    const t = changeAllTarget();
    if (!t) { toast('Select some text on one line, or put the cursor in a word, then choose Change all occurrences.', 5000); return; }
    const [a, b, whole] = t, text = src.value.slice(a, b);
    const body = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(whole ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, 'gu');
    const at = [...src.value.matchAll(re)].map(m => m.index);
    if (at.length < 2) { toast(`“${text}” is only here once on this page.`); return; }
    if (fd.open) closeFind();
    closeSuggest();
    Object.assign(ca, { on: true, at, len: text.length, k: Math.max(0, at.indexOf(a)) });
    src.focus();
    src.setSelectionRange(a, b);
    paintChangeAll();
    toast(`Changing all ${at.length} at once: type to change them. Esc when done.`, 4500);
  }
  function stopChangeAll() {
    if (!ca.on) return;
    ca.on = false;
    if (!fd.open) findHl.textContent = '';
  }
  function paintChangeAll() {
    const v = src.value;
    let html = '', at = 0;
    ca.at.forEach((p, i) => { html += esc(v.slice(at, p)) + `<mark${i === ca.k ? ' class="cur"' : ''}>${esc(v.slice(p, p + ca.len)) || '​'}</mark>`; at = p + ca.len; });
    findHl.innerHTML = html + esc(v.slice(at)) + '\n​';
    findHl.scrollTop = src.scrollTop;
  }
  /** The text of the one being edited becomes cur[0, s) + ins + cur[t, end) everywhere: one edit, one undo step. */
  function applyChangeAll(s, t, ins) {
    const v = src.value, p0 = ca.at[ca.k];
    const next = v.slice(p0, p0 + s) + ins + v.slice(p0 + t, p0 + ca.len);
    const first = ca.at[0], last = ca.at[ca.at.length - 1] + ca.len;
    let out = '', from = first;
    for (const p of ca.at) { out += v.slice(from, p) + next; from = p + ca.len; }
    const d = next.length - ca.len;
    const at = ca.at.map((p, i) => p + i * d), caret = at[ca.k] + s + ins.length;
    // Inside a beforeinput handler Chrome holds back the edit's input events until the handler returns, and
    // text with line breaks fires one per line (hundreds on a long page). skipInput swallows that burst (capture
    // listener below); then ONE plain input event lets highlighting, saving, the outline… run once.
    ca.busy = true; ca.skipInput = true;
    try { replaceRange(first, last, out, caret); } finally { ca.busy = false; }
    clearTimeout(ca.flush);
    ca.flush = setTimeout(() => {
      ca.skipInput = false; ca.busy = true;
      try { src.dispatchEvent(new Event('input')); } finally { ca.busy = false; }
    });
    ca.at = at; ca.len = next.length;
    paintChangeAll();
  }
  // capture: runs before the auto-closing pairs, which would otherwise add a closer to one copy only
  src.addEventListener('beforeinput', e => {
    if (!ca.on || ca.busy) return;
    const p = ca.at[ca.k], a = src.selectionStart - p, b = src.selectionEnd - p;
    if (e.isComposing || a < 0 || b > ca.len) { stopChangeAll(); return; }
    let s = a, t = b, ins = '';
    const kind = e.inputType;
    if (kind === 'insertText' || kind === 'insertReplacementText' || kind === 'insertFromPaste') {
      ins = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if (ins.includes('\n')) { stopChangeAll(); return; }
    } else if (kind === 'deleteContentBackward' || kind === 'deleteWordBackward') {
      if (s === t) { if (s === 0) { stopChangeAll(); return; } s = kind === 'deleteWordBackward' ? 0 : s - 1; }
    } else if (kind === 'deleteContentForward' || kind === 'deleteWordForward') {
      if (s === t) { if (t === ca.len) { stopChangeAll(); return; } t = kind === 'deleteWordForward' ? ca.len : t + 1; }
    } else if (kind === 'deleteByCut') {
      if (s === t) return;
    } else { stopChangeAll(); return; }    // Enter, undo, drag and drop…: back to normal editing
    e.preventDefault(); e.stopImmediatePropagation();
    applyChangeAll(s, t, ins);
  }, true);
  src.addEventListener('input', e => { if (ca.skipInput) e.stopImmediatePropagation(); }, true);   // capture: before every other listener
  src.addEventListener('input', () => { if (ca.on && !ca.busy) stopChangeAll(); });   // any other edit (Tab, a snippet…) ends it
  src.addEventListener('blur', stopChangeAll);
  src.addEventListener('keydown', e => {
    if (ca.on && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); stopChangeAll(); return; }
    if (K.hit('change-all', e)) { e.preventDefault(); e.stopImmediatePropagation(); startChangeAll(); }
  }, true);
  document.addEventListener('selectionchange', () => {
    if (!ca.on || ca.busy || document.activeElement !== src) return;
    const p = ca.at[ca.k];
    if (src.selectionStart < p || src.selectionEnd > p + ca.len) stopChangeAll();
  });

  // ------------------------------------------------------------- scroll sync
  // Side by side: Write and Read scroll together, either one leading. Matched by source line (every
  // preview block carries data-line), so a heading in the text sits level with the same heading in the
  // preview, however long the blocks in between render. Preferences: "Scroll Write and Read together"
  // (on unless turned off; localStorage verso.scrollSync).
  let scrollSyncOn = localStorage.getItem('verso.scrollSync') !== '0';
  const ss = { quiet: '', until: 0, gen: 0 };   // gen: bumped by every paint and preview render
  /** Top of source line k (0-based) in the editor's scroll space, or undefined. Read from the line spans
   *  of the coloured copy (paint), which wraps exactly like the textarea. */
  function lineTopReader() {
    const spans = hl.children;
    if (!spans[0] || spans[0].offsetParent !== hl) return () => undefined;
    return k => (k >= 0 && k < spans.length ? spans[k].offsetTop : undefined);
  }
  /** Pairs [editor y, preview y], rising in both, from the top to the very bottom of each side.
   *  All preview reads, then all editor reads: alternating between the two frames makes the browser
   *  re-check layout on every read (2-3x slower on a long page). A scroll gesture reuses the pairs for
   *  up to 250 ms; any edit or new preview (ss.gen) measures again at once. */
  function scrollPairs(doc) {
    const now = performance.now();
    if (ss.pairs && ss.pairsGen === ss.gen && ss.pairsDoc === doc && now - ss.pairsAt < 250) return ss.pairs;
    const se = doc.scrollingElement, top = lineTopReader(), y0 = se.scrollTop;
    const blocks = doc.body.querySelectorAll('[data-line]');
    const pvs = Array.from(blocks, b => b.getBoundingClientRect().top + y0);
    const eds = Array.from(blocks, b => top(+b.getAttribute('data-line') - 1));
    const edMax = Math.max(0, src.scrollHeight - src.clientHeight), pvMax = Math.max(0, se.scrollHeight - se.clientHeight);
    const pairs = [[0, 0]];
    for (let k = 0; k < pvs.length; k++) {
      const ed = eds[k], pv = pvs[k];
      const [lastEd, lastPv] = pairs[pairs.length - 1];
      if (ed === undefined || ed <= lastEd || pv <= lastPv || ed >= edMax || pv >= pvMax) continue;
      pairs.push([ed, pv]);
    }
    pairs.push([edMax, pvMax]);
    Object.assign(ss, { pairs, pairsGen: ss.gen, pairsDoc: doc, pairsAt: now });
    return pairs;
  }
  function mapY(pairs, y, from, to) {
    for (let i = 1; i < pairs.length; i++) {
      const a = pairs[i - 1], b = pairs[i];
      if (y <= b[from] || i === pairs.length - 1) {
        const span = b[from] - a[from];
        return a[to] + (span > 0 ? Math.min(1, Math.max(0, (y - a[from]) / span)) : 0) * (b[to] - a[to]);
      }
    }
    return 0;
  }
  /** One side scrolled: bring the other level with it. The scroll that causes is ignored for a moment. */
  function syncScroll(leader) {
    if (!scrollSyncOn || !main.classList.contains('view-split')) return;
    if (ss.quiet === leader && performance.now() < ss.until) return;
    const doc = frame.contentDocument, se = doc?.scrollingElement;
    if (!se || !doc.body) return;
    const pairs = scrollPairs(doc);
    const follower = leader === 'editor' ? 'preview' : 'editor';
    const target = leader === 'editor' ? mapY(pairs, src.scrollTop, 0, 1) : mapY(pairs, se.scrollTop, 1, 0);
    const box = leader === 'editor' ? se : src;
    if (Math.abs(box.scrollTop - target) < 1) return;
    ss.quiet = follower; ss.until = performance.now() + 120;
    if (leader === 'editor') se.scrollTo({ top: target, behavior: 'instant' });
    else { src.scrollTop = target; hl.scrollTop = findHl.scrollTop = src.scrollTop; }
  }
  function setScrollSync(on) {
    scrollSyncOn = !!on;
    localStorage.setItem('verso.scrollSync', on ? '1' : '0');
    if ($('scrollSyncBox')) $('scrollSyncBox').checked = scrollSyncOn;
    if (on) syncScroll('editor');
    syncView();
  }
  ['click', 'keyup'].forEach(ev => src.addEventListener(ev, e => {
    updateFoot();
    if (ev === 'click' || /^(Arrow|Page|Home|End)/.test(e.key)) syncToCaret();
  }));
  src.addEventListener('input', () => {
    syncToCaret.typing = true;
    clearTimeout(syncToCaret.t);
    syncToCaret.t = setTimeout(() => { syncToCaret.typing = false; syncToCaret(); }, 150);
  });

  src.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (!e.isComposing && suggestKey(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (K.hit('suggest', e)) { e.preventDefault(); updateSuggest(true, true); return; }
    for (const [id, run] of Object.entries(WRITING)) if (K.hit(id, e)) { e.preventDefault(); run(); return; }
    if (e.key === 'Tab' && !mod && !e.altKey) { e.preventDefault(); indentLines(e.shiftKey); return; }
    if (e.key === 'Enter' && !mod && !e.shiftKey && !e.isComposing) { onEnter(e); return; }
    if (e.key === 'Escape' && fd.open && !sg.open) { e.preventDefault(); closeFind(); return; }
  });

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || zoomKey(e)) return;
    for (const c of ANYWHERE) if (K.hit(c.id, e)) { e.preventDefault(); c.run(); return; }
  });

  src.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); uploadFiles(files); }
  });
  const wrap = $('editorWrap');
  wrap.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); wrap.classList.add('drop-hint'); } });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('drop-hint'));
  wrap.addEventListener('drop', e => {
    wrap.classList.remove('drop-hint');
    if (e.dataTransfer.files.length) { e.preventDefault(); uploadFiles([...e.dataTransfer.files]); }
  });
  $('fileInput').addEventListener('change', e => { uploadFiles([...e.target.files]); e.target.value = ''; });

  $('toolbar').firstElementChild.addEventListener('focusout', e => { e.currentTarget.scrollTop = 0; });       // Tab went through the buttons that don't fit
  $('toolbar').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
  $('toolbar').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.wrap) wrapSelection(b.dataset.wrap);
    else if (b.dataset.snippet) runSnippet(b.dataset.snippet);
  });
  $('insertBtn').onclick = openPalette;
  const menus = { exportBtn: 'exportMenu', libBtn: 'libMenu', viewBtn: 'viewMenu', newBtn: 'newMenu' };
  for (const [btn, menu] of Object.entries(menus)) {
    $(btn).onclick = e => {
      e.stopPropagation();
      const open = $(menu).hidden;
      Object.values(menus).forEach(m => { $(m).hidden = true; });
      $(menu).hidden = !open;
      // phones: the menu is pinned across the screen (app.css), just under the header, which may wrap
      const head = $(btn).closest('header');
      if (head) $(menu).style.top = innerWidth <= 620 ? Math.round(head.getBoundingClientRect().bottom + 6) + 'px' : '';
    };
  }
  $('themeMenu').addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (b?.dataset.themePick) pickLook(b.dataset.themePick);
    if (b?.dataset.modePick) applyTheme(renderOpts.theme, b.dataset.modePick);
    if (b?.dataset.typePick) { pickType(b.dataset.typePick); applyTheme(); }
    if (b?.dataset.colorPick !== undefined) pickColor(b.dataset.colorPick);
    if (b?.id === 'moreLooks') { $('viewMenu').hidden = true; window.VersoStore?.open('look'); }
  });
  document.addEventListener('click', () => { Object.values(menus).forEach(m => { $(m).hidden = true; }); });
  // Every drop-down (View, Export, the AI add-on's, Move to…) closes on a press anywhere
  // outside it and its button. Capture phase, so a click that stops on its way (page rows) still counts.
  // A click in the preview lands in another document: the window loses focus instead, so close on that too.
  function closeMenusOutside(target) {
    document.querySelectorAll('.menu:not([hidden])').forEach(m => {
      if (m.closest('#ctxMenu')) return;              // the right-click menu has its own rules
      const wrap = m.closest('.menu-wrap') || m.parentElement;
      if (!target || !wrap.contains(target)) m.hidden = true;
    });
  }
  /** A menu whose bar was just hidden (View › Show › Top bar) would still be open when the bar comes back. */
  function closeLostMenus() { document.querySelectorAll('.menu:not([hidden])').forEach(m => { if (!m.getClientRects().length) m.hidden = true; }); }
  let menuPress = null;                              // the press that puts a menu away
  const menuBeside = t => (!ctx.hidden && !ctx.contains(t)) || [...document.querySelectorAll('.menu:not([hidden])')].some(m => !ctx.contains(m) && m.getClientRects().length && !m.contains(t));
  document.addEventListener('pointerdown', e => { menuPress = menuBeside(e.target) ? e : null; closeMenusOutside(e.target); }, true);
  /** For what draws at a press (Draw's paper): did this one only put a menu away? Then that is all it does. */
  function putMenuAway(e) {
    if (menuPress !== e) return false;
    closeContextMenu();                              // it waits for a mouse event, and there is none when the paper takes the press
    return true;
  }
  addEventListener('blur', () => closeMenusOutside(null));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') Object.values(menus).forEach(m => { $(m).hidden = true; }); });
  $('moreBtn').onclick = openPalette;
  $('exportMenu').addEventListener('click', e => { const b = e.target.closest('button'); if (b?.dataset.export) doExport(b.dataset.export); });
  document.querySelectorAll('.seg button').forEach(b => { b.onclick = () => setView(b.dataset.view); });
  $('toggleSidebar').onclick = () => toggleBar('sidebar');
  /** The open page's own buttons (Save, Rename, History…): under the page list, or at the end of the tab row while the list is hidden.
   *  On a phone they are in the ⋯ menu, and the page's name and any trouble with saving stand in the top bar. */
  function placeHead() {
    const phone = document.documentElement.classList.contains('phone'), head = $('docHead');
    if (phone) { if (head.previousElementSibling !== $('toggleSidebar')) $('toggleSidebar').after(head); if ($('docTab').parentElement !== head) head.prepend($('docTab')); return; }       // (moving it would end a rename)
    const home = main.classList.contains('no-sidebar') ? $('tabRow') : $('sideActs');
    if (head.parentElement !== home) home.append(head);
    if (head.contains($('docTab'))) $('tabRow').prepend($('docTab'));
  }
  new MutationObserver(placeHead).observe(main, { attributes: true, attributeFilter: ['class'] });
  /** Side by side: is the open page's tab (with the curves at its foot) over the gap between the halves, or over their round corners there? */
  function joinPanes() {
    const tab = $('docTab'), left = $('editorPane'), right = left.nextElementSibling;
    let joined = false;
    if (tab.offsetParent && left.offsetParent && right.offsetParent) {
      const t = tab.getBoundingClientRect(), row = tab.parentElement.getBoundingClientRect(), r = parseFloat(getComputedStyle(tab).borderTopLeftRadius) || 0;
      joined = Math.min(t.right + r, row.right) > left.getBoundingClientRect().right - r && Math.max(t.left - r, row.left) < right.getBoundingClientRect().left + r;
    }
    $('panes').classList.toggle('joined', joined);
  }
  { const seen = new ResizeObserver(joinPanes); for (const id of ['docTab', 'editorPane', 'panes']) seen.observe($(id)); }
  $('newDoc').onclick = () => newDoc();
  $('openGuide').onclick = openGuide;
  $('copyGuide').onclick = () => newDoc('My Verso notes', src.value);
  $('search').addEventListener('input', () => { renderList(); scheduleTextSearch(); });
  /** The search box opens from its icon and goes away again when it is left empty. */
  function openSearch(q = $('search').value) {
    needList();
    $('search').hidden = false; $('searchBtn').setAttribute('aria-expanded', 'true');
    if (q !== $('search').value) { $('search').value = q; $('search').dispatchEvent(new Event('input')); }
    $('search').focus();
  }
  function closeSearch() {
    const had = $('search').value;
    $('search').value = ''; $('search').hidden = true; $('searchBtn').setAttribute('aria-expanded', 'false');
    if (had) $('search').dispatchEvent(new Event('input'));
  }
  $('searchBtn').onmousedown = e => e.preventDefault();       // the box keeps the focus, so this click is not also "left empty"
  $('searchBtn').onclick = () => { if ($('search').hidden) openSearch(); else closeSearch(); };
  $('search').addEventListener('blur', () => { if (!$('search').value.trim()) closeSearch(); });
  $('search').addEventListener('keydown', e => { if (e.key === 'ArrowDown') { e.preventDefault(); goToRow(rows()[0]); } });       // from the words to what they found
  $('search').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); $('searchBtn').focus(); } });
  $('sortBtn').onclick = e => { e.stopPropagation(); const r = $('sortBtn').getBoundingClientRect(); openContextMenu(r.left, r.bottom + 4, sortItems(), e.detail === 0); };
  $('selectBtn').onclick = () => setSelecting(!state.selecting);
  $('bulkDone').onclick = () => setSelecting(false);
  $('bulkAll').onclick = () => {
    const all = state.visible.every(v => state.selected.has(v));
    state.visible.forEach(v => (all ? state.selected.delete(v) : state.selected.add(v)));
    renderList();
  };
  $('bulkMove').onclick = e => { e.stopPropagation(); openMoveMenu(); };
  $('moveMenu').addEventListener('click', e => e.stopPropagation());
  $('bulkDelete').onclick = deleteSelected;
  $('bulkCopy').onclick = () => copyDocs([...state.selected]);
  $('newFolder').onclick = () => { needList(); newFolderInline(); };
  document.addEventListener('click', e => { if (!e.target.closest('#moveMenu, #bulkMove')) $('moveMenu').hidden = true; });
  $('sidebar').addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return;
    if (listKey(e)) { $('docList').classList.add('by-keys'); e.preventDefault(); e.stopPropagation(); return; }
    if (e.key !== 'Escape') return;
    if (!$('moveMenu').hidden) $('moveMenu').hidden = true; else if (state.selecting) setSelecting(false);
  });
  $('docName').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); src.focus(); }
    if (e.key === 'Escape') { $('docName').value = state.current === GUIDE ? 'Verso guide' : pageLabel(state.current); src.focus(); }
  });
  $('docName').addEventListener('change', rename);
  $('renameBtn').onclick = startRename;
  $('saveBtn').onclick = () => { save(); src.focus(); };
  $('saveAskSave').onclick = () => answerSaveAsk('save');
  $('saveAskDiscard').onclick = () => answerSaveAsk('discard');
  $('saveAskCancel').onclick = () => answerSaveAsk(null);
  // closed any other way (Esc, ✕, the backdrop): same as Cancel
  new MutationObserver(() => { if ($('saveAskModal').hidden && saveAsk) answerSaveAsk(null); })
    .observe($('saveAskModal'), { attributes: true, attributeFilter: ['hidden'] });
  showSaveState();
  for (const ev of ['blur', 'keyup', 'mouseup']) src.addEventListener(ev, () => { if (state.followTitle && src.value === state.saved) followTitle(); });

  window.addEventListener('beforeunload', e => {
    if (extHooks.mayLeave?.() === false) e.preventDefault();         // and the text below is still sent
    if (!autosaveOn && unsaved() && !state.conflict) { e.preventDefault(); return; }   // the browser asks "Leave?"
    if (state.current !== GUIDE && state.current && src.value !== state.saved) {
      // a locked page is never sent as typed: start the normal (encrypting) save, and the browser asks
      // "leave the page?" so there is time for it to finish
      if (state.conflict) { /* the conflict bar decides */ } else if (!docCodec.plain(state.current)) save();
      else fetch(docUrl(state.current), { method: 'PUT', body: src.value, keepalive: true, headers: { ...BASE_HEADERS, 'X-Base-Version': state.version || '0' } });
      e.preventDefault();
    }
  });
  setInterval(() => { if (!document.hidden) { renderList(); checkExternal(); } }, 60000);
  window.addEventListener('focus', checkExternal);
  document.addEventListener('visibilitychange', checkExternal);

  // -------------------------------------------------------------- conflicts
  // Every save says which version it was based on. If the page changed since (another tab, another
  // device, a replace-in-all-pages), the server refuses it (409) and keeps the refused text as a
  // version, so nothing typed is lost. Autosave pauses here until the user picks what to keep.
  function showConflict(data = {}) {
    const deleted = /deleted/.test(data.error || ''), refused = !!data.refused;
    state.conflict = { deleted, refused };
    clearTimeout(state.saveTimer);
    $('cfMine').hidden = refused;
    $('conflictText').textContent = refused
      ? 'You can’t change this page any more, so your latest typing here is not saved. Save it as a page of your own, or copy the text.'
      : deleted
      ? 'This page was deleted in another window or on another device. What you type here is not saved.'
      : 'This page was changed in another window or on another device, so your latest typing here is not saved yet.';
    $('cfTheirs').textContent = refused ? 'Drop my changes' : deleted ? 'Leave it deleted' : 'Use the other version';
    $('cfMine').textContent = deleted ? 'Save it again' : 'Keep mine';
    $('conflictBar').hidden = false;
    setStatus('Not saved', true);
  }
  function clearConflict() { state.conflict = null; $('conflictBar').hidden = true; }

  /** Keep the editor's text as a "conflict" version: a save based on a version that cannot match. */
  async function keepMineInHistory() {
    try { await api('PUT', docUrl(state.current), await docCodec.write(state.current, src.value), { 'X-Base-Version': 'stale' }); } catch { /* the 409 is the point */ }
  }

  async function reloadCurrent(keepView = true) {
    const r = await api('GET', docUrl(state.current));
    const text = await docCodec.read(state.current, await r.text());
    if (text == null) return;
    const [a, b, top] = [src.selectionStart, src.selectionEnd, src.scrollTop];
    state.version = r.headers.get('X-Version');
    setText(text);
    if (keepView) {
      src.setSelectionRange(Math.min(a, text.length), Math.min(b, text.length));
      src.scrollTop = hl.scrollTop = findHl.scrollTop = top;
    }
  }

  /** Show the open page as it is now; one that is not shared any more makes way for another page. */
  async function leaveShared() {
    const name = state.current;
    state.saved = src.value;
    if (!isShared(name) || sharedInfo(name)) { src.readOnly = !mayChange(name); try { await reloadCurrent(false); setStatus(readOnly() ? 'Read only' : 'Saved'); return; } catch { /* gone */ } }
    if (state.docs.length) await openDoc(state.docs[0].name); else await openGuide();
  }
  $('cfTheirs').onclick = async () => {
    const c = state.conflict;
    if (!c) return;
    if (c.refused) { state.saved = src.value; clearConflict(); await leaveShared(); return; }
    await keepMineInHistory();
    clearConflict();
    if (c.deleted) {
      state.saved = src.value;
      await loadList();
      if (state.docs.length) await openDoc(state.docs[0].name); else await openGuide();
      toast('Left it deleted. What you had typed is kept with it: restore the page from the Bin and look in its History.', 7000);
      return;
    }
    await reloadCurrent(false);
    setStatus('Saved');
    toast('Showing the other version. What you had typed is kept in History.', 5000);
  };
  $('cfMine').onclick = async () => {
    const c = state.conflict;
    if (!c) return;
    const text = src.value;
    try {
      const r = await (await api('PUT', docUrl(state.current), await docCodec.write(state.current, text), { 'X-Snapshot': 'overwrite' })).json();
      clearConflict(); state.saved = text; state.version = r.version; setStatus('Saved');
      toast(c.deleted ? 'Saved again' : 'Kept yours. The other version is in History.', 4500);
      loadList();
    } catch (e) { setStatus('Not saved: ' + e.message, true); }
  };
  $('cfCopy').onclick = async () => {
    if (!state.conflict) return;
    const text = src.value, name = uniqueName(`${pageLabel(state.current).slice(0, 90).trim()} (mine)`);
    // (a copy of a locked page stays locked, with the same password)
    try { await api('PUT', docUrl(name), await docCodec.write(state.current, text), { 'X-Base-Version': '0' }); } catch (e) { toast(e.message); return; }
    clearConflict();
    state.saved = text;           // the old page keeps the other version: nothing to save there
    await loadList();
    await openDoc(name);
    toast(`Saved your text as “${name}”`);
  };

  /** Has the open page changed on the server (another tab or device)? Runs on focus and every minute.
   *  Without unsaved typing the new text is simply shown; with it, the conflict bar asks. */
  async function checkExternal() {
    const name = state.current;
    if (!name || name === GUIDE || state.conflict || state.saving || document.hidden) return;
    let r;
    try { r = await fetch(docUrl(name), { method: 'HEAD', headers: BASE_HEADERS }); } catch { return; }
    if (r.status === 401 && WHO) { keepUnsaved(); location.reload(); return; }     // signed out, or someone else is in now
    if (name !== state.current || state.saving || state.conflict) return;
    if (r.status === 404 && isShared(name)) {
      if (unsaved()) showConflict({ refused: true });
      else { state.shared = state.shared.filter(d => d.id !== name); toast(`“${pageLabel(name)}” is not shared with you any more`, 5000); await leaveShared(); }
      return;
    }
    if (r.status === 404) { if (state.docs.some(d => d.name === name)) await loadList(); if (name === state.current) showConflict({ error: 'deleted' }); return; }
    const v = r.headers.get('X-Version');
    if (!r.ok || !v || v === state.version) return;
    if (src.value === state.saved) {
      await reloadCurrent();
      setStatus('Saved');
      toast('This page was changed in another window or on another device: showing the new text');
      loadBacklinks();
    } else showConflict({ error: 'changed' });
  }

  // ---------------------------------------------------------- find / replace
  // Ctrl+F finds, Ctrl+H replaces. Matches are drawn on a layer between the highlighted text and the
  // textarea. "All pages" replaces through the server (each changed page gets a version first); the
  // open page is replaced here in the editor, so Ctrl+Z undoes it there.
  const fd = { open: false, case: false, word: false, scope: 'page', hits: [], cur: -1, re: null, all: null, allTimer: 0, confirm: false, confirmTimer: 0 };
  const findHl = $('findHl');

  function findRegex() {
    const q = $('findInput').value;
    if (!q) return null;
    const body = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(fd.word ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, 'gu' + (fd.case ? '' : 'i'));
  }
  function paintFind() {
    if (!fd.open || !fd.hits.length) { findHl.textContent = ''; return; }
    const v = src.value;
    let html = '', at = 0;
    fd.hits.forEach(([a, b], k) => { html += esc(v.slice(at, a)) + `<mark${k === fd.cur ? ' class="cur"' : ''}>${esc(v.slice(a, b))}</mark>`; at = b; });
    findHl.innerHTML = html + esc(v.slice(at)) + '\n​';
    findHl.scrollTop = src.scrollTop;
  }
  function updateFindCount() {
    const n = fd.hits.length, q = $('findInput').value;
    let t = !q ? '' : !n ? 'No matches' : fd.cur >= 0 ? `${fd.cur + 1} of ${n}` : plural(n, 'match', 'matches');
    if (fd.scope === 'all' && q) t += fd.all ? ` · ${fd.all.total} in ${plural(fd.all.pages, 'page')}` : ' · counting…';
    $('findCount').textContent = t;
    $('findCount').classList.toggle('none', !!q && !n && !(fd.all && fd.all.total));
  }
  /** Recompute matches. keepCur keeps the current match (after an edit); recount asks the server again. */
  function refreshFind(keepCur = false, recount = true) {
    if (!fd.open) return;
    const prev = fd.hits[fd.cur]?.[0];
    fd.re = findRegex(); fd.hits = [];
    if (fd.re) for (const m of src.value.matchAll(fd.re)) { fd.hits.push([m.index, m.index + m[0].length]); if (fd.hits.length >= 5000) break; }
    fd.cur = keepCur && prev !== undefined ? fd.hits.findIndex(h => h[0] >= prev) : -1;
    paintFind();
    if (fd.scope === 'all' && recount) countAllPages();
    updateFindCount();
  }
  function countAllPages() {
    clearTimeout(fd.allTimer); fd.all = null; resetReplaceAll();
    const q = $('findInput').value;
    if (!q) return;
    fd.allTimer = setTimeout(async () => {
      try {
        await autoFlush();
        const r = await jpost('/api/replace', { find: q, replace: '', case: fd.case, word: fd.word, dry: true });
        if ($('findInput').value !== q || fd.scope !== 'all') return;
        fd.all = { total: r.total, pages: r.pages.length };
        updateFindCount();
      } catch { /* the count is only a hint */ }
    }, 300);
  }
  /** Scroll the editor so text offset `pos` is comfortably in view. */
  function scrollToPos(pos) {
    const c = caretXY(pos);
    if (c.y < 0 || c.y > src.clientHeight - c.h * 3) src.scrollTop += c.y - src.clientHeight / 3;
    hl.scrollTop = findHl.scrollTop = src.scrollTop;
  }
  function goToHit(k) {
    if (!fd.hits.length) { fd.cur = -1; paintFind(); updateFindCount(); return; }
    fd.cur = (k + fd.hits.length) % fd.hits.length;
    const [a, b] = fd.hits[fd.cur];
    src.setSelectionRange(a, b);
    scrollToPos(a);
    paintFind(); updateFindCount(); updateFoot(); syncToCaret();
  }
  function findNext(dir = 1) {
    if (!fd.hits.length) { updateFindCount(); return; }
    let k = fd.cur + dir;
    if (fd.cur < 0) {     // first jump: from the caret
      const pos = src.selectionStart;
      k = dir > 0 ? fd.hits.findIndex(h => h[0] >= pos) : fd.hits.findLastIndex(h => h[0] < pos);
      if (k < 0) k = dir > 0 ? 0 : fd.hits.length - 1;
    }
    goToHit(k);
  }
  function openFind(replace = false, q = null, focus = true) {
    if (extHooks.handwritten?.()) { noTyping(); return; }
    const sel = src.value.slice(src.selectionStart, src.selectionEnd);
    if (q !== null) $('findInput').value = q;
    else if (sel && !sel.includes('\n') && sel.length < 200) $('findInput').value = sel;
    fd.open = true; $('findBar').hidden = false;
    if (main.classList.contains('view-read')) setView('split');
    refreshFind();
    if (focus) {
      const box = replace && $('findInput').value ? $('replaceInput') : $('findInput');
      box.focus(); box.select();
      if (q === null && fd.hits.length) findNext(1);
    }
  }
  function closeFind() {
    fd.open = false; $('findBar').hidden = true; findHl.textContent = '';
    clearTimeout(fd.allTimer); resetReplaceAll();
    const hit = fd.hits[fd.cur];
    src.focus();
    if (hit) src.setSelectionRange(...hit);
  }
  function replaceOne() {
    if (!fd.hits.length) return;
    if (fd.cur < 0 || !fd.hits[fd.cur]) findNext(1);     // no current match yet: the next one from the caret
    const [a, b] = fd.hits[fd.cur], rep = $('replaceInput').value;
    replaceRange(a, b, rep);              // the editor's own undo; the input event refreshes the matches
    refreshFind(false, fd.scope === 'all');
    const k = fd.hits.findIndex(h => h[0] >= a + rep.length);
    if (fd.hits.length) goToHit(k < 0 ? 0 : k);
    $('replaceInput').focus();
  }
  /** Replace every match in the open page as one undoable edit. Returns how many. */
  function replaceAllHere() {
    refreshFind(false, false);
    const n = fd.hits.length;
    if (!n) return 0;
    const rep = $('replaceInput').value, top = src.scrollTop, caret = src.selectionStart;
    const next = src.value.replace(fd.re, () => rep);
    replaceRange(0, src.value.length, next, Math.min(caret, next.length));
    src.scrollTop = hl.scrollTop = findHl.scrollTop = top;
    return n;
  }
  function resetReplaceAll() {
    fd.confirm = false; clearTimeout(fd.confirmTimer);
    const b = $('replaceAll'); b.classList.remove('confirm'); b.textContent = 'Replace all';
  }
  async function replaceAllClick() {
    const q = $('findInput').value;
    if (!q) { $('findInput').focus(); return; }
    if (fd.scope === 'page') {
      const n = replaceAllHere();
      toast(n ? `Replaced ${plural(n, 'match', 'matches')}. Ctrl+Z undoes it.` : 'No matches on this page');
      refreshFind();
      return;
    }
    const btn = $('replaceAll');
    if (!fd.confirm) {        // first click: count and ask
      await autoFlush();
      let r;
      try { r = await jpost('/api/replace', { find: q, replace: '', case: fd.case, word: fd.word, dry: true }); } catch (e) { toast(e.message); return; }
      if (!r.total) { toast('No matches in any page'); return; }
      fd.confirm = true; btn.classList.add('confirm');
      btn.textContent = `Replace ${r.total} in ${plural(r.pages.length, 'page')}?`;
      fd.confirmTimer = setTimeout(resetReplaceAll, 6000);
      return;
    }
    resetReplaceAll();
    const onPage = state.current && state.current !== GUIDE;
    const here = onPage ? replaceAllHere() : 0;
    if (here) { state.snap = 'replace'; await flushSave(); }
    if (state.conflict) { toast('Not replaced: this page has unsaved changes from another window'); return; }
    let r;
    try {
      r = await jpost('/api/replace', { find: q, replace: $('replaceInput').value, case: fd.case, word: fd.word, skip: onPage ? [state.current] : [] });
    } catch (e) { toast(e.message); return; }
    const pages = r.pages.length + (here ? 1 : 0);
    toast(`Replaced ${plural(r.total + here, 'match', 'matches')} in ${plural(pages, 'page')}. Each page's text from before is in its History.`, 6000);
    await loadList(); loadBacklinks(); refreshFind();
  }
  $('findInput').addEventListener('input', () => { fd.cur = -1; refreshFind(); if (fd.hits.length) findNext(1); });
  $('findInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); findNext(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });
  $('replaceInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });
  $('findPrev').onclick = () => findNext(-1);
  $('findNext').onclick = () => findNext(1);
  $('findClose').onclick = closeFind;
  $('replaceOne').onclick = replaceOne;
  $('replaceAll').onclick = replaceAllClick;
  for (const [id, key] of [['findCase', 'case'], ['findWord', 'word']]) {
    $(id).onclick = () => { fd[key] = !fd[key]; $(id).setAttribute('aria-pressed', fd[key]); refreshFind(true); };
  }
  document.querySelectorAll('[data-scope]').forEach(b => {
    b.onclick = () => {
      fd.scope = b.dataset.scope;
      document.querySelectorAll('[data-scope]').forEach(x => x.classList.toggle('on', x === b));
      resetReplaceAll(); refreshFind(true);
    };
  });
  $('findBar').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });   // keep the boxes focused

  // ----------------------------------------------------------------- jumping
  /** Put the caret on source line `line` (1-based), selecting `needle` there if it is found. */
  function jumpTo(line, needle = '') {
    const v = src.value;
    let s = 0;
    for (let k = 1; k < line; k++) { const n = v.indexOf('\n', s); if (n < 0) break; s = n + 1; }
    let e = v.indexOf('\n', s); if (e < 0) e = v.length;
    let a = s, b = s;
    const at = needle ? v.slice(s, e).toLowerCase().indexOf(needle.toLowerCase()) : -1;
    if (at >= 0) { a = s + at; b = a + needle.length; }
    src.focus(); src.setSelectionRange(a, b);
    scrollToPos(a); updateFoot(); syncToCaret();
  }

  // ------------------------------------------------------ search in the text
  function scheduleTextSearch() {
    clearTimeout(state.searchTimer);
    const q = $('search').value.trim();
    if (!q) { state.textHits = null; return; }
    state.searchTimer = setTimeout(async () => {
      try {
        await autoFlush();
        const r = await (await api('GET', '/api/search?q=' + encodeURIComponent(q))).json();
        if ($('search').value.trim() !== q) return;
        state.textHits = { q, results: r.results.filter(x => x.lines.length) };
        renderList();
      } catch { /* the name matches still show */ }
    }, 220);
  }
  function markWords(text, words) {
    if (!words.length) return esc(text);
    const re = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    let out = '', at = 0;
    for (const m of text.matchAll(re)) { out += esc(text.slice(at, m.index)) + `<mark>${esc(m[0])}</mark>`; at = m.index + m[0].length; }
    return out + esc(text.slice(at));
  }
  function textHit(r, q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean), first = r.lines[0];
    const li = el('li', { className: 'text-hit' + (r.name === state.current ? ' active' : '') });
    const snip = el('small', { className: 'hit-snip' });
    snip.innerHTML = markWords(first.text, words);
    li.dataset.row = 'h:' + r.name;
    li.append(el('span', { className: 'dname', textContent: r.name }), el('span', { className: 'hit-count', textContent: r.count, title: `${r.count} matches` }), snip);
    li.title = r.lines.map(l => `line ${l.line}: ${l.text}`).join('\n');
    li.oncontextmenu = e => contextMenu(e, () => pageItems(r.name, null));
    li.onclick = async () => {
      await openDoc(r.name);
      const word = words.find(w => first.text.toLowerCase().includes(w)) || words[0];
      openFind(false, words.length > 1 && first.text.toLowerCase().includes(q.toLowerCase()) ? q : word, false);
      jumpTo(first.line, word);
    };
    return li;
  }

  // --------------------------------------------------------------- backlinks
  async function loadBacklinks() {
    const box = $('backlinks'), name = state.current;
    if (!name || name === GUIDE || isShared(name)) { box.hidden = true; return; }
    let links;
    try { links = (await (await api('GET', '/api/backlinks/' + encodeURIComponent(name))).json()).links; } catch { box.hidden = true; return; }
    if (name !== state.current) return;
    box.textContent = '';
    box.append(el('span', { className: 'bl-label', textContent: 'Linked from' }));
    if (!links.length) box.append(el('span', { className: 'bl-none', textContent: `No page links here yet. Write [[${name}]] in another page to link to it.` }));
    for (const l of links) {
      const b = el('button', { className: 'bl-link', textContent: l.name, title: `Line ${l.line}: ${l.text}` });
      b.onclick = () => openDoc(l.name).then(() => jumpTo(l.line, '[[' + name));
      box.append(b);
    }
    box.hidden = false;
  }

  // ------------------------------------------------------------------ modals
  function openModal(id) { $(id).hidden = false; $(id).querySelector('[data-close]').focus(); }
  function closeModal(id) { $(id).hidden = true; src.focus(); }
  document.querySelectorAll('.modal-backdrop').forEach(m => {
    m.addEventListener('mousedown', e => { if (e.target === m) closeModal(m.id); });
    m.querySelector('[data-close]').onclick = () => closeModal(m.id);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(m.id); } });
  });
  /** Two-step button: the first click asks (button text changes), a second click within 4 s does it. */
  function confirmClick(btn, ask, fn) {
    if (btn.classList.contains('confirm')) { btn.classList.remove('confirm'); btn.textContent = btn.dataset.label; fn(); return; }
    btn.dataset.label = btn.textContent; btn.classList.add('confirm'); btn.textContent = ask;
    setTimeout(() => { if (btn.classList.contains('confirm')) { btn.classList.remove('confirm'); btn.textContent = btn.dataset.label; } }, 4000);
  }
  const fmtSize = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const agoText = t => { const a = ago(t); return a === 'now' ? 'just now' : /\d[mhd]$/.test(a) ? a + ' ago' : 'on ' + a; };

  // ----------------------------------------------------------------- history
  const REASONS = {
    auto: 'Earlier text', restore: 'Before a restore', replace: 'Before “Replace all” in all pages',
    conflict: 'Not kept: changed at the same time in another window or on another device', overwrite: 'From another window, replaced by “Keep mine”',
    ai: 'Before an AI edit you accepted', backup: 'From a backup you restored', sync: 'Before a change from another device',
  };
  const hs = { versions: [], sel: -1, text: '', view: 'diff', name: '' };

  async function openHistory() {
    if (!state.current || state.current === GUIDE || isShared(state.current)) return;
    await autoFlush();
    let r;
    try { r = await (await api('GET', '/api/history/' + encodeURIComponent(state.current))).json(); } catch (e) { toast(e.message); return; }
    hs.versions = r.versions; hs.sel = -1; hs.name = state.current;
    $('historyTitle').textContent = `History of “${state.current}”`;
    const ul = $('versionList');
    ul.textContent = '';
    if (!hs.versions.length) {
      ul.append(el('li', { className: 'empty', textContent: 'No earlier versions yet. Verso keeps the text from before each editing session (after 10 minutes without saving), and before every restore or replace.' }));
    }
    hs.versions.forEach((v, k) => {
      const when = new Date(v.time * 1000).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const li = el('li', { tabIndex: 0, className: 'v-' + v.reason }, el('b', { textContent: when }), el('small', { textContent: `${REASONS[v.reason] || v.reason} · ${agoText(v.time)}` }));
      li.setAttribute('role', 'option');
      li.onclick = () => pickVersion(k);
      li.onkeydown = e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = ul.children[k + (e.key === 'ArrowDown' ? 1 : -1)]; if (n) { n.focus(); n.click(); } }
      };
      ul.append(li);
    });
    const bare = !hs.versions.length;
    $('historyModal').querySelector('.version-view').hidden = bare;
    $('historyModal').querySelector('.modal').classList.toggle('bare', bare);
    $('versionRestore').disabled = $('versionCopy').disabled = true;
    $('versionDiff').textContent = ''; $('versionPage').srcdoc = '';
    openModal('historyModal');
    if (hs.versions.length) { await pickVersion(0); ul.children[0].focus(); }
  }
  async function pickVersion(k) {
    hs.sel = k;
    [...$('versionList').children].forEach((li, i) => { li.classList.toggle('on', i === k); li.setAttribute('aria-selected', i === k); });
    const v = hs.versions[k];
    let raw;
    try { raw = await (await api('GET', `/api/history/${encodeURIComponent(hs.name)}/${v.id}`)).text(); hs.text = await docCodec.read(hs.name, raw, { quiet: true }); } catch (e) { toast(e.message); return; }
    hs.wasLocked = raw.startsWith('locked: verso 1\n');
    // a version that can't be unlocked now is only shown as a note: never restored or copied as that note
    const closed = hs.text == null;
    if (closed) hs.text = 'title: Locked version\n\nThis version is locked with a password that is not unlocked right now. Open the page itself to unlock it.\n';
    $('versionRestore').disabled = $('versionCopy').disabled = closed;
    showVersion();
  }
  async function showVersion() {
    const diff = $('versionDiff'), page = $('versionPage');
    diff.hidden = hs.view !== 'diff'; page.hidden = hs.view !== 'page';
    document.querySelectorAll('[data-vview]').forEach(b => b.classList.toggle('on', b.dataset.vview === hs.view));
    if (hs.sel < 0) return;
    if (hs.view === 'diff') renderDiff(hs.text, src.value, diff);
    else {
      page.srcdoc = await renderStandalone(hs.text);
    }
  }
  document.querySelectorAll('[data-vview]').forEach(b => { b.onclick = () => { hs.view = b.dataset.vview; showVersion(); }; });

  /** Line diff (longest common subsequence after trimming the common start and end). */
  function lineDiff(a, b) {
    let s = 0, e = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e), out = a.slice(0, s).map(l => [' ', l]);
    const n = A.length, m = B.length;
    if (n * m > 4e6) { A.forEach(l => out.push(['-', l])); B.forEach(l => out.push(['+', l])); }
    else {
      const W = m + 1, T = new Uint32Array((n + 1) * W);
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * W + j] = A[i] === B[j] ? T[(i + 1) * W + j + 1] + 1 : Math.max(T[(i + 1) * W + j], T[i * W + j + 1]);
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (A[i] === B[j]) { out.push([' ', A[i]]); i++; j++; }
        else if (T[(i + 1) * W + j] >= T[i * W + j + 1]) out.push(['-', A[i++]]);
        else out.push(['+', B[j++]]);
      }
      while (i < n) out.push(['-', A[i++]]);
      while (j < m) out.push(['+', B[j++]]);
    }
    a.slice(a.length - e).forEach(l => out.push([' ', l]));
    return out;
  }
  function renderDiff(then, now, box) {
    const d = lineDiff(then.split('\n'), now.split('\n'));
    const gone = d.filter(x => x[0] === '-').length, added = d.filter(x => x[0] === '+').length;
    if (!gone && !added) { box.innerHTML = '<p class="diff-same">This version is the same as the page now.</p>'; return; }
    const near = new Uint8Array(d.length);    // show 3 lines of context around each change
    d.forEach((x, k) => { if (x[0] !== ' ') for (let j = Math.max(0, k - 3); j <= Math.min(d.length - 1, k + 3); j++) near[j] = 1; });
    let html = `<p class="diff-sum"><span class="d-del">${plural(gone, 'line')} gone since then</span><span class="d-add">${plural(added, 'line')} added since then</span></p><div class="diff-lines">`;
    for (let k = 0; k < d.length;) {
      if (!near[k]) { let j = k; while (j < d.length && !near[j]) j++; html += `<div class="d-skip">⋯ ${plural(j - k, 'line')} the same</div>`; k = j; continue; }
      const [op, line] = d[k++];
      html += `<div class="d-row ${op === '-' ? 'd-del' : op === '+' ? 'd-add' : ''}"><span class="d-op" aria-hidden="true">${op === ' ' ? '' : op === '-' ? '−' : '+'}</span><span class="d-text">${esc(line.replace(/[\u2800-\u28ff]{4,}/g, '(a pen stroke)')) || ' '}</span></div>`;
    }
    box.innerHTML = html + '</div>';
  }
  $('historyBtn').onclick = openHistory;
  $('versionRestore').onclick = async () => {
    if (hs.name !== state.current || $('versionRestore').disabled) return;
    const text = hs.text;
    closeModal('historyModal');
    state.snap = 'restore';                 // the page as it is now becomes a version first
    replaceRange(0, src.value.length, text, 0);
    src.scrollTop = 0;
    await autoFlush();
    toast(autosaveOn ? 'Restored. The text from just before is in History too, and Ctrl+Z undoes it.'
      : 'Restored here, not saved yet: Ctrl+S saves it. Ctrl+Z undoes it.', 5000);
  };
  $('versionCopy').onclick = async () => {
    if ($('versionCopy').disabled) return;
    const text = hs.text, locked = !docCodec.plain(hs.name);
    closeModal('historyModal');
    // a copy of a locked page stays locked with the same password (as the conflict bar's copy does)
    let body = text;
    if (locked) { try { body = await docCodec.write(hs.name, text); } catch (e) { toast(e.message, 5000); return; } }
    await newDoc(`${hs.name.slice(0, 85).trim()} (earlier)`, body);
    toast(locked ? 'Opened the earlier version as a new note, locked with the same password'
      : hs.wasLocked ? 'Opened the earlier version as a new note. It is not locked: lock it if it should be.' : 'Opened the earlier version as a new note', 5000);
  };

  // --------------------------------------------------------------------- bin
  function setBinCount(n) { $('binCount').textContent = n || ''; }
  const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|avif)$/i;
  // Tick several items (Shift+click ticks a run; a click on the row ticks it too), then Restore or Delete
  // forever them together from the bar above the list. The server takes a list of ids for both.
  const bin = { items: [], picked: new Set(), anchor: null };
  function pickBin(id, on, range) {
    const ids = bin.items.map(it => it.id);
    const a = ids.indexOf(bin.anchor), b = ids.indexOf(id);
    for (const x of range && a >= 0 && b >= 0 ? ids.slice(Math.min(a, b), Math.max(a, b) + 1) : [id]) on ? bin.picked.add(x) : bin.picked.delete(x);
    bin.anchor = id;
    paintBinPick();
  }
  function paintBinPick() {
    const n = bin.picked.size, all = $('binAll');
    for (const li of $('binList').children) {
      if (!li.dataset.id) continue;
      const on = bin.picked.has(li.dataset.id);
      li.classList.toggle('picked', on);
      li.querySelector('.bin-sel').checked = on;
    }
    $('binPick').hidden = !bin.items.length;
    all.checked = n > 0 && n === bin.items.length;
    all.indeterminate = n > 0 && n < bin.items.length;
    $('binPicked').textContent = n ? `${plural(n, 'item')} ticked` : 'Select all';
    for (const b of [$('binRestoreSel'), $('binPurgeSel')]) {
      b.disabled = !n;
      if (b.classList.contains('confirm')) { b.classList.remove('confirm'); b.textContent = b.dataset.label; }
    }
    $('binRestoreSel').textContent = n > 1 ? `Restore ${n}` : 'Restore';
    $('binPurgeSel').textContent = n > 1 ? `Delete ${n} forever` : 'Delete forever';
  }
  $('binAll').onchange = () => { bin.picked = new Set($('binAll').checked ? bin.items.map(it => it.id) : []); bin.anchor = null; paintBinPick(); };
  $('binRestoreSel').onclick = () => binAction('restore', [...bin.picked]);
  $('binPurgeSel').onclick = () => confirmClick($('binPurgeSel'), `Sure? No undo`, () => binAction('purge', [...bin.picked]));
  /** How long the Bin still keeps it, when it clears itself (it looks once an hour). */
  function goesText(at) {
    if (!at) return '';
    const left = at - Date.now() / 1000;
    return left < 3600 ? 'goes within the hour' : left < 86400 ? 'goes within a day' : `${plural(Math.ceil(left / 86400), 'day')} left`;
  }
  async function renderBin() {
    let items, days;
    try { ({ items, days } = await (await api('GET', '/api/trash')).json()); } catch (e) { toast(e.message); return; }
    $('binWait').textContent = days ? `for ${days === 365 ? 'a year' : days + ' days'}, then they are deleted for good` : 'until you delete them for good';
    $('binPrefs').hidden = !state.mayWrite;
    setBinCount(items.length);
    bin.items = items;
    const live = new Set(items.map(it => it.id));
    for (const id of bin.picked) if (!live.has(id)) bin.picked.delete(id);
    const ul = $('binList');
    ul.textContent = '';
    if (!items.length) ul.append(el('li', { className: 'empty', textContent: 'The bin is empty.' }));
    for (const it of items) {
      const file = it.id.startsWith('media/') ? it.id.slice(6) : '';
      const thumb = file && IMG_EXT.test(file) ? el('img', { className: 'bin-thumb', src: '/trash-media/' + encodeURIComponent(file), alt: '', loading: 'lazy' })
        : el('span', { className: 'bin-icon', ariaHidden: 'true' }, window.VersoIcons.svg(it.kind === 'page' ? 'page' : 'video'));
      const restore = el('button', { className: 'pbtn', textContent: 'Restore' });
      restore.onclick = () => binAction('restore', [it.id]);
      const purge = el('button', { className: 'pbtn danger', textContent: 'Delete forever' });
      purge.onclick = () => confirmClick(purge, 'Sure? No undo', () => binAction('purge', [it.id]));
      const meta = [it.kind === 'page' ? (it.group ? `page from “${showPath(it.group)}”` : 'page') : 'file', fmtSize(it.size), `deleted ${agoText(it.deleted)}`, goesText(it.goes)].filter(Boolean).join(' · ');
      const box = el('input', { type: 'checkbox', className: 'bin-sel' });
      box.setAttribute('aria-label', 'Tick ' + it.name);
      box.onclick = e => { e.stopPropagation(); pickBin(it.id, box.checked, e.shiftKey); };
      const li = el('li', {}, box, thumb, el('span', { className: 'bin-name' }, el('b', { textContent: it.name }), el('small', { textContent: meta })), restore, purge);
      li.dataset.id = it.id;
      li.onclick = e => { if (!e.target.closest('button') && !getSelection().toString()) pickBin(it.id, !bin.picked.has(it.id), e.shiftKey); };
      ul.append(li);
    }
    $('binEmpty').disabled = !items.length;
    paintBinPick();
  }
  async function binAction(action, ids) {
    try {
      const r = await jpost('/api/trash', ids ? { action, ids } : { action });
      if (action === 'restore') {
        const p = r.restored[0];
        toast(r.restored.length > 1 ? `Restored ${plural(r.restored.length, 'item')}`
          : p.kind === 'page' ? `Restored “${p.name}”${p.group ? ` into “${showPath(p.group)}”` : ''}` : `Restored ${p.name}`);
        await loadList();
      } else toast(action === 'empty' ? 'Emptied the bin' : ids.length > 1 ? `Deleted ${plural(ids.length, 'item')} for good` : 'Deleted for good');
      for (const id of ids || []) bin.picked.delete(id);
      if (action === 'empty') bin.picked.clear();
    } catch (e) { toast(e.message); }
    await renderBin();
  }
  $('binBtn').onclick = async () => {
    $('unusedList').textContent = ''; $('unusedActions').hidden = true;
    await renderBin();
    openModal('binModal');
  };
  $('binEmpty').onclick = () => confirmClick($('binEmpty'), 'Empty it? No undo', () => binAction('empty'));
  $('scanMedia').onclick = async () => {
    await flushSave();
    let files;
    try { files = (await (await api('GET', '/api/media/unused')).json()).files; } catch (e) { toast(e.message); return; }
    const ul = $('unusedList');
    ul.textContent = '';
    if (!files.length) { ul.append(el('li', { className: 'empty', textContent: 'Every upload is used by a page.' })); $('unusedActions').hidden = true; return; }
    for (const f of files) {
      const box = el('input', { type: 'checkbox', checked: !f.old && !f.locked, className: 'unused-pick' });
      box.dataset.name = f.name; box.dataset.size = f.size;
      box.onchange = updateCleanBtn;
      const thumb = IMG_EXT.test(f.name) ? el('img', { className: 'bin-thumb', src: '/media/' + encodeURIComponent(f.name), alt: '', loading: 'lazy' })
        : el('span', { className: 'bin-icon', ariaHidden: 'true' }, window.VersoIcons.svg('video'));
      const note = f.old ? 'an earlier version or a page in the bin still uses it'
        : f.locked ? 'no page shows it, but a locked page might (its text can’t be checked)' : 'no page uses it';
      ul.append(el('li', {}, el('label', { className: 'unused-row' }, box, thumb,
        el('span', { className: 'bin-name' }, el('b', { textContent: f.name }), el('small', { textContent: `${fmtSize(f.size)} · ${note}` })))));
    }
    $('unusedActions').hidden = false;
    updateCleanBtn();
  };
  function updateCleanBtn() {
    const picked = [...document.querySelectorAll('.unused-pick:checked')];
    const size = picked.reduce((a, b) => a + +b.dataset.size, 0);
    $('cleanMedia').textContent = picked.length ? `Move ${plural(picked.length, 'file')} (${fmtSize(size)}) to the bin` : 'Tick the files to move';
    $('cleanMedia').disabled = !picked.length;
  }
  $('cleanMedia').onclick = async () => {
    const names = [...document.querySelectorAll('.unused-pick:checked')].map(b => b.dataset.name);
    try {
      const r = await jpost('/api/media/clean', { names });
      const skipped = names.length - r.moved.length;
      toast(`Moved ${plural(r.moved.length, 'file')} to the bin${skipped ? ` (${skipped} became used meanwhile and stayed)` : ''}`);
    } catch (e) { toast(e.message); }
    $('unusedList').textContent = ''; $('unusedActions').hidden = true;
    await renderBin();
  };

  // ------------------------------------------------------------------ import
  // static/importer.js does the work (Markdown, Obsidian, Notion, Evernote, .zip and folders) and wires the
  // Import window. Files dropped on the editor or the page list come here.
  const TEXT_EXT = /\.(md|markdown|mdown|txt|verso|plume|html?|csv|enex|zip)$/i;   // .plume: files from before the rename
  function importFiles(files) {
    if (window.VersoImport) window.VersoImport.files(files);
  }
  const side = $('sidebar');
  side.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); side.classList.add('drop-hint'); } });
  side.addEventListener('dragleave', e => { if (!side.contains(e.relatedTarget)) side.classList.remove('drop-hint'); });
  side.addEventListener('drop', e => {
    side.classList.remove('drop-hint');
    const files = [...e.dataTransfer.files].filter(f => TEXT_EXT.test(f.name));
    if (e.dataTransfer.files.length) e.preventDefault();
    if (files.length) importFiles(files); else if (e.dataTransfer.files.length) toast('Drop .md, .txt, .verso, .html, .enex or .zip files here to import them');
  });

  // ------------------------------------------------- text size and bars
  // Text size (View menu): Small / Medium / Large scales every font of the editor (html[data-text] sets
  // the --ts token in app.css) and the preview (CSS zoom, see applyZoom). Exports are not affected.
  // Bars: each can be hidden on its own and comes back from the View menu, a right-click on the page or
  // its shortcut; Ctrl+Shift+A shows them all. The desktop app adds its own bars with registerBar().
  const TEXT_SIZES = { small: 0.9, medium: 1, large: 1.2 };
  const SHOW_ALL = 'Ctrl+Shift+A', HIDE_ALL = 'Ctrl+Shift+H';
  let textSize = TEXT_SIZES[localStorage.getItem('verso.textSize')] ? localStorage.getItem('verso.textSize') : 'medium';
  function textScale() { return TEXT_SIZES[textSize]; }
  function setTextSize(size) {
    if (!TEXT_SIZES[size]) return;
    textSize = size;
    localStorage.setItem('verso.textSize', size);
    if (size === 'medium') delete document.documentElement.dataset.text; else document.documentElement.dataset.text = size;
    document.querySelectorAll('[data-text-pick]').forEach(b => b.classList.toggle('on', b.dataset.textPick === size));
    applyZoom();
    syncView();
  }

  const PLACEHOLDER_TEXT = 'Start writing… press Ctrl+/ to insert boxes, tables, columns and more.';
  const barKey = b => (b.id === 'sidebar' ? 'toggle-sidebar' : 'bar-' + b.id);       // its id in the table of shortcuts
  K.add('show-all-bars', { label: 'Show all bars', keys: SHOW_ALL, group: 'View' });
  K.add('hide-all-bars', { label: 'Hide all bars', keys: HIDE_ALL, group: 'View' });
  const hiddenBars = new Set();
  try { (JSON.parse(localStorage.getItem('verso.hidden')) || []).forEach(b => hiddenBars.add(b)); } catch { /* none hidden */ }
  const bars = new Map();
  /** A bar the user may hide: { id, label, keys, shown(), show(on) }. Default: the class hide-<id> on <html>. */
  function registerBar(bar) {
    const b = {
      shown: () => !hiddenBars.has(bar.id),
      show: on => {
        if (on) hiddenBars.delete(bar.id); else hiddenBars.add(bar.id);
        localStorage.setItem('verso.hidden', JSON.stringify([...hiddenBars]));
        document.documentElement.classList.toggle('hide-' + bar.id, !on);
      },
      ...bar,
    };
    bars.set(b.id, b);
    K.add(barKey(b), { label: `Show or hide: ${b.label}`, keys: b.keys || '', group: 'View' });
    if (!bar.show) document.documentElement.classList.toggle('hide-' + b.id, hiddenBars.has(b.id));
    syncView();
    return b;
  }
  /** The page list, shown: the next step of what was picked in a menu is in there. */
  function needList() { toggleBar('sidebar', true); }
  function toggleBar(id, on) {
    const b = bars.get(id);
    if (!b) return;
    const want = on ?? !b.shown();
    if (want === b.shown()) return;
    b.show(want);
    closeLostMenus();
    const all = K.keys('show-all-bars');
    if (!want) toast(`${b.label} hidden. ${K.pretty(K.keys(barKey(b))) || 'View menu'} shows it again${all ? ` (${K.pretty(all)}: all bars)` : ''}.`, 4500);
    syncView();
  }
  function showAllBars() {
    for (const b of bars.values()) if (!b.shown()) b.show(true);
    syncView();
  }
  /** Only the text and the preview: every bar goes (the View menu's "Hide all bars", Ctrl+Shift+H). */
  function hideAllBars() {
    if (!anyShown()) return;
    for (const b of bars.values()) if (b.shown()) b.show(false);
    closeLostMenus();
    toast(`All bars hidden. ${[K.pretty(K.keys('show-all-bars')), 'a right-click'].filter(Boolean).join(' or ').replace(/^a/, 'A')} brings them back.`, 5000);
    syncView();
  }
  const anyHidden = () => [...bars.values()].some(b => !b.shown());
  const anyShown = () => [...bars.values()].some(b => b.shown());
  function viewState() {
    return { textSize, kinds: extras('new', '').map(k => ({ cmd: k.cmd, label: k.label })), bars: [...bars.values()].map(b => ({ id: b.id, label: b.label, shown: b.shown() })), keys: Object.fromEntries(K.list().filter(c => !c.fixed).map(c => [c.id, K.keys(c.id)])) };
  }
  /** Redraw the View menu's checkboxes and tell the desktop app (its menu bar has the same items). */
  function syncView() {
    const list = $('barList');
    if (list) {
      list.replaceChildren(...[...bars.values()].map(b => {
        const box = el('input', { type: 'checkbox', checked: b.shown() });
        box.onchange = () => toggleBar(b.id, box.checked);
        const keys = K.pretty(K.keys(barKey(b)));
        const row = el('label', { className: 'bar-row' }, box, el('span', { textContent: b.label }), el('kbd', { textContent: keys }));
        row.dataset.help = (b.help || `Show or hide the ${b.label.toLowerCase()}.`) + (keys ? ` Shortcut: ${keys}.` : '');
        return row;
      }));
    }
    if ($('showAllBars')) { $('showAllBars').disabled = !anyHidden(); $('hideAllBars').disabled = !anyShown(); }
    if ($('scrollSyncBox')) $('scrollSyncBox').checked = scrollSyncOn;
    if ($('autosaveBox')) $('autosaveBox').checked = autosaveOn;
    emit('view', viewState());
  }

  addEventListener('verso:newkinds', syncView);
  addEventListener('verso:keys', () => { syncView(); showSaveState(); src.placeholder = K.text(PLACEHOLDER_TEXT); });

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return;
    if (K.hit('show-all-bars', e)) { e.preventDefault(); showAllBars(); return; }
    if (K.hit('hide-all-bars', e)) { e.preventDefault(); hideAllBars(); return; }
    for (const b of bars.values()) if (K.hit(barKey(b), e)) { e.preventDefault(); toggleBar(b.id); return; }
  });

  $('viewMenu').addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('[data-text-pick]');
    if (b) setTextSize(b.dataset.textPick);
    if (e.target.closest('#showAllBars')) showAllBars();
    if (e.target.closest('#hideAllBars')) { $('viewMenu').hidden = true; hideAllBars(); }
  });

  // --------------------------------------------------------- right-click menus
  // One menu for the whole app, in the look of the other menus. Items: { label, keys, run, disabled,
  // checked (shows a tick), danger }, '-' for a line, { head } for a heading, { note } for small print.
  // Focus stays where it was (the editor keeps its selection); arrows, Enter and Esc work while it is open.
  // Shift+right-click always gives the browser's own menu (spelling suggestions).
  // { label, sub: [items] } opens a menu beside its row (nested in it, so ctx.contains() covers them all).
  const ctx = el('div', { className: 'menu ctx-menu', id: 'ctxMenu', role: 'menu', hidden: true });
  document.body.append(ctx);
  let ctxPanels = [];        // the open menus, outermost first: { el, rows: [{ b, it }], sel }
  let ctxSide = null, ctxTimer = 0;
  function setCtxSel(p, i) { p.sel = i; p.rows.forEach((r, k) => r.b.classList.toggle('on', k === i)); p.rows[i]?.b.scrollIntoView({ block: 'nearest' }); }

  function fillPanel(box, items) {
    const p = { el: box, rows: [], sel: -1 };
    box.textContent = '';
    for (const it of items) {
      if (!it) continue;
      if (it === '-') { if (box.lastChild && !box.lastChild.classList.contains('ctx-sep')) box.append(el('div', { className: 'ctx-sep', role: 'separator' })); continue; }
      if (it.head) { box.append(el('p', { className: 'menu-label', textContent: it.head })); continue; }
      if (it.note) { box.append(el('p', { className: 'ctx-note', textContent: it.note })); continue; }
      const b = el('button', { className: it.danger ? 'danger' : '', disabled: !!it.disabled, tabIndex: -1 },
        el('span', { className: 'ctx-tick', textContent: it.checked ? '✓' : '', ariaHidden: 'true' }),
        el('span', { className: 'ctx-label', textContent: it.label }),
        it.sub ? el('span', { className: 'ctx-more', textContent: '›', ariaHidden: 'true' }) : el('kbd', { textContent: K.pretty(it.cmd && K.has(it.cmd) ? K.keys(it.cmd) : it.keysNow ?? K.current(it.keys)) }));
      b.setAttribute('role', it.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (it.checked !== undefined) b.setAttribute('aria-checked', String(!!it.checked));
      if (it.sub) { b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false'); }
      const k = p.rows.length;
      b.onclick = e => { e.stopPropagation(); if (it.sub) { openSub(p, k, !e.detail); return; } closeContextMenu(); it.run?.(); };
      if (!it.disabled) {
        p.rows.push({ b, it });
        b.onmousemove = () => {
          if (p.sel === k) return;
          setCtxSel(p, k);
          // a moment's wait, so the pointer can cross other rows on its way into the menu beside them
          clearTimeout(ctxTimer);
          ctxTimer = setTimeout(() => { if (p.sel === k && !ctx.hidden) { if (it.sub) openSub(p, k); else closeSubs(p); } }, 180);
        };
      }
      box.append(b);
    }
    while (box.lastChild?.classList.contains('ctx-sep')) box.lastChild.remove();
    return p;
  }
  /** Close the menus opened from p (and theirs). */
  function closeSubs(p) {
    clearTimeout(ctxTimer);
    for (const q of ctxPanels.splice(ctxPanels.indexOf(p) + 1)) q.el.remove();
    p.rows.forEach(r => { if (r.it.sub) r.b.setAttribute('aria-expanded', 'false'); });
  }
  function openSub(p, k, keyboard = false) {
    const { b, it } = p.rows[k];
    closeSubs(p);
    setCtxSel(p, k);
    const box = el('div', { className: 'menu ctx-menu', role: 'menu' }), q = fillPanel(box, it.sub);
    box.setAttribute('aria-label', it.label);
    ctx.append(box);
    ctxPanels.push(q);
    b.setAttribute('aria-expanded', 'true');
    const r = b.getBoundingClientRect(), w = box.offsetWidth;
    placePanel(box, r.right + w > innerWidth - 4 && r.left - w >= 4 ? r.left - w : r.right, r.top - 5, 0);
    // the pointer entering it keeps the row it came from lit
    box.onmouseenter = () => { clearTimeout(ctxTimer); setCtxSel(p, k); };
    if (keyboard && q.rows.length) setCtxSel(q, 0);
  }
  /** Put a menu at x, y, inside the window. When it does not fit below y it goes above it (up = 1) or just moves up. */
  function placePanel(box, x, y, up) {
    const w = box.offsetWidth, h = box.offsetHeight;
    box.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px';
    box.style.top = Math.max(4, y + h > innerHeight - 4 ? Math.min(up ? y - h : y, innerHeight - h - 4) : y) + 'px';
  }

  /** side: what ← and → do where no submenu takes them (a menu bar goes to the next menu): side(-1 | 1). */
  function openContextMenu(x, y, items, keyboard = false, side = null) {
    closeContextMenu();
    const p = fillPanel(ctx, items);
    if (!ctx.childElementCount) return;
    ctxPanels = [p]; ctxSide = side;
    Object.values(menus).forEach(m => { $(m).hidden = true; });
    ctx.hidden = false;
    ctx.style.left = ctx.style.top = '0px';
    placePanel(ctx, x, y, side ? 0 : 1);
    ctx.scrollTop = 0;
    if (keyboard && p.rows.length) setCtxSel(p, 0);
  }
  function closeContextMenu() { clearTimeout(ctxTimer); ctx.hidden = true; ctxPanels.slice(1).forEach(q => q.el.remove()); ctxPanels = []; ctxSide = null; }
  /** Use in a contextmenu listener: opens the menu at the pointer (or by the element, for the Menu key). */
  function contextMenu(e, items, at) {
    if (e.shiftKey || e.defaultPrevented) return false;
    e.preventDefault(); e.stopPropagation();
    const keyboard = e.button !== 2;
    let x = e.clientX, y = e.clientY;
    if (at) ({ x, y } = at);
    else if (keyboard) { const r = e.target.getBoundingClientRect(); x = r.left + 12; y = r.top + Math.min(r.height, 28); }
    openContextMenu(x, y, typeof items === 'function' ? items() : items, keyboard);
    return true;
  }
  ctx.addEventListener('mousedown', e => e.preventDefault());   // keep the focus (and the editor's selection)
  ctx.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('mousedown', e => { if (!ctx.hidden && !ctx.contains(e.target)) closeContextMenu(); }, true);
  document.addEventListener('keydown', e => {
    if (ctx.hidden) return;
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    const p = ctxPanels.at(-1), n = p.rows.length, row = p.rows[p.sel];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (n) setCtxSel(p, p.sel < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (p.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n); }
    else if (e.key === 'Home' || e.key === 'End') { if (n) setCtxSel(p, e.key === 'Home' ? 0 : n - 1); }
    else if (e.key === 'ArrowRight') { if (row?.it.sub) openSub(p, p.sel, true); else ctxSide?.(1); }
    else if (e.key === 'ArrowLeft') { if (ctxPanels.length > 1) closeSubs(ctxPanels.at(-2)); else ctxSide?.(-1); }
    else if (e.key === 'Enter' || e.key === ' ') { if (row) row.b.click(); else closeContextMenu(); }
    else if (e.key === 'Escape' && ctxPanels.length > 1) closeSubs(ctxPanels.at(-2));
    else if (e.key === 'Escape' || e.key === 'Tab') closeContextMenu();
    else { closeContextMenu(); return; }   // any other key does its normal job
    e.preventDefault(); e.stopPropagation();
  }, true);
  addEventListener('blur', closeContextMenu);
  addEventListener('resize', closeContextMenu);
  document.addEventListener('scroll', e => { if (!ctx.contains(e.target)) closeContextMenu(); }, true);

  /** Extra items other layers add (the desktop app: "Open in a new tab"). */
  const menuExtras = { page: [], folder: [], editor: [], preview: [], new: [] };    // new: other kinds of page to start (Draw's handwritten note)
  const extras = (kind, ...args) => menuExtras[kind].flatMap(fn => fn(...args) || []);
  const showAllItem = () => (anyHidden() ? ['-', { label: 'Show all bars', keys: SHOW_ALL, run: showAllBars }] : []);
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  /** Right-click on a bar or an empty part of the window: text size and which bars to show. */
  function viewItems() {
    return [
      { head: 'Text size' },
      ...Object.keys(TEXT_SIZES).map(s => ({ label: cap(s), checked: s === textSize, run: () => setTextSize(s) })),
      { head: 'Show' },
      ...[...bars.values()].map(b => ({ label: b.label, cmd: barKey(b), checked: b.shown(), run: () => toggleBar(b.id) })),
      '-',
      { label: 'Show all bars', keys: SHOW_ALL, disabled: !anyHidden(), run: showAllBars },
      { label: 'Hide all bars', keys: HIDE_ALL, disabled: !anyShown(), run: hideAllBars },
    ];
  }

  function selectOnly(name) { state.selected.clear(); state.selected.add(name); state.anchor = name; setSelecting(true); }
  function pageItems(name, li) {
    return [
      { label: 'Open', disabled: name === state.current, run: () => openDoc(name) },
      ...extras('page', name),
      '-',
      li && { label: 'Rename', cmd: 'rename', run: () => renameDocInline(li, name) },
      { label: 'Make a copy', run: () => copyDocs([name]) },
      { label: 'Move to a folder…', run: () => { needList(); selectOnly(name); openMoveMenu(); } },
      state.docs.find(d => d.name === name)?.pinned ? { label: 'Unpin', run: () => setPinned([name], false) }
        : { label: 'Pin to the top', run: () => setPinned([name], true) },
      '-',
      { label: 'Select', run: () => { needList(); toggleSelect(name, true); } },
      { label: 'Delete', cmd: li && 'page-delete', danger: true, run: () => deletePages([name]) },
    ];
  }
  function folderItems(g, docs, li, open) {
    const r = () => li.getBoundingClientRect();
    return [
      ...extras('new', g),
      { label: 'New note in this folder', run: () => newDoc('Untitled', null, g) },
      { label: 'New folder inside', run: () => newFolderInline(g) },
      { label: open ? 'Fold away' : 'Show its pages', run: () => li.querySelector('.gtoggle')?.click() },
      { label: 'Rename folder', cmd: 'rename', run: () => renameGroupInline(li, g) },
      { label: 'Move folder to…', run: () => {
        const targets = folderTree().filter(t => folderCanGo(g, t.g));
        openContextMenu(r().left + 20, r().bottom, [
          { head: `Move “${leaf(g)}” to` },
          parentOf(g) ? { label: 'The top of the list (in no folder)', run: () => moveFolderInto(g, '') } : null,
          ...targets.map(t => ({ label: ' '.repeat(t.depth) + leaf(t.g), run: () => moveFolderInto(g, t.g) })),
          ...(!targets.length && !parentOf(g) ? [{ note: 'There is no other folder to put it in yet.' }] : []),
        ], true);
      } },
      ...extras('folder', g),
      { label: 'Select its pages', disabled: !docs.length, run: () => { docs.forEach(d => state.selected.add(d.name)); setSelecting(true); } },
      '-',
      { label: 'Delete folder…', cmd: 'page-delete', danger: true, run: () => askDeleteFolder(li, g) },
    ];
  }
  /** Deleting a folder asks what happens to what is in it: keep it (the first choice) or delete that too. */
  function askDeleteFolder(li, g) {
    const r = li.getBoundingClientRect(), { pages, folders } = inFolder(g), p = parentOf(g);
    const holds = [pages.length && plural(pages.length, 'page'), folders.length && plural(folders.length, 'folder')].filter(Boolean).join(' and ');
    openContextMenu(r.left + 20, r.bottom, [
      { head: holds ? `Delete “${leaf(g)}”? It has ${holds} in it.` : `Delete “${leaf(g)}”?` },
      ...(holds ? [
        { label: `Keep what is in it (moves ${p ? `to “${leaf(p)}”` : 'to the top of the list'})`, run: () => deleteFolder(g) },
        { label: pages.length ? `Delete what is in it too (${plural(pages.length, 'page')} to the bin)` : 'Delete what is in it too', danger: true, run: () => deletePages(pages, g) },
      ] : [{ label: 'Delete folder', danger: true, run: () => deleteFolder(g) }]),
      { label: 'Cancel', run: () => {} },
    ], true);
  }
  function sidebarItems() {
    return [
      ...extras('new', ''),
      { label: 'New note', run: () => newDoc() },
      { label: 'New folder', run: () => newFolderInline() },
      { label: 'Import…', run: () => $('importBtn').click() },
      '-',
      { label: state.selecting ? 'Stop selecting' : 'Select pages', run: () => setSelecting(!state.selecting) },
      '-',
      ...sortItems(),
      '-',
      { label: 'New note from a template…', run: () => $('newTemplate').click() },
      { label: 'Today’s note', run: () => $('todayBtn').click() },
      { label: 'To-dos', run: () => $('todoBtn').click() },
      { label: 'Bin', run: () => $('binBtn').click() },
      '-',
      { label: bars.get('tags')?.shown() ? 'Hide the tag filter' : 'Show the tag filter', run: () => toggleBar('tags') },
      { label: 'Hide the pages sidebar', cmd: 'toggle-sidebar', run: () => toggleBar('sidebar', false) },
      ...showAllItem(),
    ];
  }

  async function clipboardAction(kind) {
    src.focus();
    const text = src.value.slice(src.selectionStart, src.selectionEnd);
    if (document.execCommand(kind)) return;
    try {
      await navigator.clipboard.writeText(text);
      if (kind === 'cut') document.execCommand('delete');
    } catch { toast(`Use ${K.pretty(kind === 'cut' ? 'Ctrl+X' : 'Ctrl+C')}: the browser did not allow it from the menu`); }
  }
  async function pasteText() {
    let text;
    try { text = await navigator.clipboard.readText(); } catch { toast(`Use ${K.pretty('Ctrl+V')}: the browser did not allow reading the clipboard`); return; }
    src.focus();
    if (text) document.execCommand('insertText', false, text);
  }
  function editorItems() {
    const has = src.selectionStart !== src.selectionEnd;
    return [
      { label: 'Cut', keys: 'Ctrl+X', disabled: !has, run: () => clipboardAction('cut') },
      { label: 'Copy', keys: 'Ctrl+C', disabled: !has, run: () => clipboardAction('copy') },
      { label: 'Paste', keys: 'Ctrl+V', run: pasteText },
      { label: 'Select all', keys: 'Ctrl+A', run: () => { src.focus(); src.select(); } },
      '-',
      { label: 'Bold', keys: 'Ctrl+B', run: () => wrapSelection('*') },
      { label: 'Italic', keys: 'Ctrl+I', run: () => wrapSelection('/') },
      { label: 'Link…', keys: 'Ctrl+K', run: () => runSnippet('link') },
      { label: 'Insert a block…', keys: 'Ctrl+/', run: openPalette },
      '-',
      { label: 'Find…', keys: 'Ctrl+F', run: () => openFind(false) },
      { label: 'Replace…', keys: 'Ctrl+H', run: () => openFind(true) },
      { label: 'Change all occurrences', keys: CHANGE_ALL, disabled: !changeAllTarget(), run: startChangeAll },
      ...extras('editor'),
      ...showAllItem(),
      '-',
      { note: 'Shift+right-click gives the browser’s own menu, with spelling suggestions.' },
    ];
  }
  function previewItems(e, doc) {
    const a = e.target.closest?.('a[href]'), sel = doc.getSelection().toString();
    const view = ['write', 'split', 'read'].find(v => main.classList.contains('view-' + v));
    const href = a ? a.getAttribute('href') : '';
    const external = a && /^(https?|mailto):/i.test(href);
    return [
      a && { label: a.dataset.doc ? 'Open this page' : 'Open link', run: () => a.click() },
      external && { label: 'Copy link address', run: () => navigator.clipboard.writeText(a.href).then(() => toast('Link copied')) },
      '-',
      { label: 'Copy', keys: 'Ctrl+C', disabled: !sel, run: () => navigator.clipboard.writeText(sel).then(() => toast('Copied')) },
      '-',
      { label: 'Write only', keys: 'Ctrl+1', checked: view === 'write', run: () => setView('write') },
      { label: 'Side by side', keys: 'Ctrl+2', checked: view === 'split', run: () => setView('split') },
      { label: 'Read only', keys: 'Ctrl+3', checked: view === 'read', run: () => setView('read') },
      view === 'read' && '-',
      view === 'read' && { label: 'Zoom in', keys: 'Ctrl+=', run: () => zoomBy(1) },
      view === 'read' && { label: 'Zoom out', keys: 'Ctrl+-', run: () => zoomBy(-1) },
      view === 'read' && { label: `Back to 100% (now ${readZoom}%)`, keys: 'Ctrl+0', disabled: readZoom === 100, run: () => zoomBy(0) },
      '-',
      { label: 'Print / save as PDF', run: () => doExport('print') },
      ...extras('preview', e),
      ...showAllItem(),
    ];
  }

  // Wiring. Page rows and folders set their own handlers (docItem, groupHeader, textHit); the preview's
  // document is wired in initPreview. The desktop app keeps its native editor menu (spelling; menu.js).
  const editorMenu = { custom: true };
  src.addEventListener('contextmenu', e => {
    if (!editorMenu.custom) return;
    const c = caretXY(src.selectionEnd), r = src.getBoundingClientRect();
    contextMenu(e, editorItems, e.button === 2 ? null : { x: r.left + c.x, y: r.top + c.y + c.h });
  });
  $('sidebar').addEventListener('contextmenu', e => {
    if (e.target.closest('input, textarea, .bulkbar, .menu')) return;
    contextMenu(e, sidebarItems);
  });
  document.addEventListener('contextmenu', e => {   // the bars and any other empty part of the window
    if (e.defaultPrevented || e.target.closest('input, textarea, [contenteditable], select, .modal-backdrop, .palette-backdrop, .dt-backdrop, .menu, a[href]')) return;
    contextMenu(e, viewItems);
  });
  function previewContextMenu(e, doc) {
    if (e.shiftKey) return;
    const r = frame.getBoundingClientRect();
    // the iframe's coordinates are in its own (zoomed) page: map them onto the window
    const z = parseFloat(doc.documentElement.style.zoom) || 1;
    let x = r.left + e.clientX, y = r.top + e.clientY;
    if (e.button !== 2) { x = r.left + 20; y = r.top + 20; }
    else if (z !== 1 && !('currentCSSZoom' in doc.documentElement)) { x = r.left + e.clientX * z; y = r.top + e.clientY * z; }
    e.preventDefault();
    openContextMenu(x, y, previewItems(e, doc), e.button !== 2);
  }

  // ----------------------------------------------------------- desktop hook
  // The desktop app (desktop/renderer/desktop.js) builds on this editor instead of forking it:
  // it gets these functions and listens for verso:doc / verso:rename / verso:render events.
  // The phone version (static/mobile.js) uses them too.
  function emit(type, detail) { window.dispatchEvent(new CustomEvent('verso:' + type, { detail })); }
  window.VersoApp = { state, GUIDE, src, frame, renderOpts, api, jpost, toast, openDoc, openGuide, newDoc, loadList, renderList,
    save: flushSave, saveNow: save, leavePage, setAutosave, autosave: () => autosaveOn, setView, openFind, openPalette, openHistory, doExport, exportHtml, applyTheme, pickLook, replaceRange, caretXY,
    jumpTo, checkExternal, loadBacklinks, uniqueName, renameDoc, startRename, renameHere, titleName, preview: () => previewReady,
    lineDiff, esc, plural,     // lineDiff/esc/plural: also used by extensions/ai/ai.js
    renderStandalone, extensions: () => exts.slice(), activateExtension, deactivateExtension,   // static/store.js
    isShared, sharedInfo, pageLabel, nameOf, openSearch, placeHead, joinPanes, refreshAccess, restoreUnsaved, sayReadOnly, noTyping, undo, openModal, closeModal, confirmClick, extHooks, docCodec, setStatus, setText,
    // View menu and right-click menus (desktop/renderer/desktop.js adds bars, menu items and the menu bar)
    startChangeAll, CHANGE_ALL, wrapSelection, runSnippet, addSnippet, insertMedia, uploadMedia, indentLines, registerBar, toggleBar, showAllBars, hideAllBars, setTextSize, setScrollSync, viewState, TEXT_SIZES, SHOW_ALL, HIDE_ALL,
    openContextMenu, contextMenu, putMenuAway, menuExtras, editorItems, viewItems, pageItems, editorMenu, exportHooks };

  // ------------------------------------------------------------------- boot
  (async () => {
    initPreview();
    const saved = localStorage.getItem('verso.theme') || 'notebook';
    buildLookMenu();
    applyTheme(saved, localStorage.getItem('verso.mode') || 'auto');
    if (renderOpts.theme !== saved) {   // e.g. Manuscript, which became a Store add-on, or one that was removed
      const name = saved.charAt(0).toUpperCase() + saved.slice(1);
      setTimeout(() => toast(`Your look “${name}” is not installed, so Verso uses Notebook. Get it back from Extensions.`, 7000), 600);
    }
    setView(localStorage.getItem('verso.view') || 'split');
    if (localStorage.getItem('verso.sidebar') === '0' || innerWidth < 900) main.classList.add('no-sidebar');
    setTextSize(textSize);
    registerBar({ id: 'topbar', label: 'Top bar', keys: 'Ctrl+Shift+M', help: 'The bar at the top: Write, Side by side and Read, Insert, View, Library and Export or import.' });
    registerBar({ id: 'sidebar', label: 'Pages sidebar', keys: 'Ctrl+\\', help: 'Your pages and folders on the left, with search, New, To-dos and the open page’s own buttons.',
      shown: () => !main.classList.contains('no-sidebar'),
      show: on => { main.classList.toggle('no-sidebar', !on); localStorage.setItem('verso.sidebar', on ? '1' : '0'); } });
    registerBar({ id: 'tags', label: 'Tag filter', help: 'The #tag buttons above the page list. Clicking one shows only the pages with that tag. They come from a tags: line at the top of a page, e.g. tags: work, ideas' });
    registerBar({ id: 'toolbar', label: 'Formatting buttons', keys: 'Ctrl+Shift+B', help: 'The row of buttons above your text: Bold, Italic, Link, Heading, List and More…' });
    registerBar({ id: 'panehead', label: 'Pane titles', keys: 'Ctrl+Shift+L', help: 'The small titles above the text and the preview, with the preview’s zoom buttons.' });
    registerBar({ id: 'statusbar', label: 'Status bar', keys: 'Ctrl+Shift+F', help: 'The line under your text: where the cursor is and the word count.' });
    registerBar({ id: 'scrollbars', label: 'Scroll bars', help: 'The scroll bars at the side of the text, the preview, the page list and menus. Hidden, you still scroll with the mouse wheel, the touchpad or the keys.',
      show: on => {
        if (on) hiddenBars.delete('scrollbars'); else hiddenBars.add('scrollbars');
        localStorage.setItem('verso.hidden', JSON.stringify([...hiddenBars]));
        document.documentElement.classList.toggle('hide-scrollbars', !on);
        previewReady.then(previewScrollbars);
      } });
    document.documentElement.classList.toggle('hide-scrollbars', hiddenBars.has('scrollbars'));
    src.placeholder = K.text(PLACEHOLDER_TEXT);
    K.relabel();
    try { await loadList(); } catch (e) { toast('Cannot reach the Verso server: ' + e.message, 8000); }
    const last = localStorage.getItem('verso.last');
    if (last && last !== GUIDE && state.docs.some(d => d.name === last)) await openDoc(last);
    else if (last !== GUIDE && state.docs.length) await openDoc(state.docs[0].name);
    else await openGuide();
    await restoreUnsaved();
  })();
})();
