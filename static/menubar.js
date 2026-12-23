/*
 * Menu bars. First how a menu bar works (VersoApp.menuBar), for the web app and the desktop app's title bar alike: the
 * menus are the same list the right-click menus use. Then the web app's own bar: File, Edit, View, Page, Extensions,
 * Help, at the left of the top bar; when that is too narrow they fold into one ☰ button. The desktop app's bar
 * is desktop-titlebar.js and the phone has its ⋯ menu, so the second part does nothing there.
 */
(() => {
  'use strict';
  const V = window.VersoApp;
  if (!V) return;

  const ctx = document.getElementById('ctxMenu');
  const wired = [];                        // the buttons that open a menu
  let openAt = null, asked = 0;
  const visible = () => wired.filter(b => b.offsetParent);
  /** Open a menu under button b. items() may answer later (the desktop app asks its main process). */
  async function show(b, items, keyboard) {
    const mine = ++asked, list = await items();
    if (mine !== asked) return;            // another menu was asked for, or everything was closed, meanwhile
    const r = b.getBoundingClientRect();
    V.openContextMenu(r.left, r.bottom + 2, list, keyboard, step => {
      const all = visible(), next = all[(all.indexOf(b) + step + all.length) % all.length];
      if (next && next !== b) next.openMenu(true);
    });
    openAt = b;
    b.classList.add('open'); b.setAttribute('aria-expanded', 'true');
  }
  function wire(b, items) {
    let wasOpen = false;
    wired.push(b);
    b.setAttribute('aria-haspopup', 'true');
    b.openMenu = (keyboard, under = b) => show(under, items, keyboard);
    b.addEventListener('pointerdown', () => { wasOpen = openAt === b; asked++; });    // the press itself closes an open menu
    b.addEventListener('mousedown', e => e.preventDefault());    // Cut, Paste… work on the text the cursor is in: it stays there
    b.onclick = e => { e.stopPropagation(); if (wasOpen && e.detail) { wasOpen = false; return; } b.openMenu(!e.detail); };
    b.onmouseenter = () => { if (openAt && openAt !== b) b.openMenu(); };   // sliding along an open menu bar
  }
  new MutationObserver(() => {
    wired.forEach(b => { if (ctx.hidden || b !== openAt) { b.classList.remove('open'); b.removeAttribute('aria-expanded'); } });
    if (ctx.hidden) openAt = null;
  }).observe(ctx, { attributes: true, attributeFilter: ['hidden', 'style'] });
  V.menuBar = { wire };

  // ---------------------------------------------------------------- the web app's bar
  if (window.desktop || location.protocol === 'verso:') return;
  const $ = id => document.getElementById(id), root = document.documentElement;
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const click = id => () => $(id).click();
  const own = () => V.state.current && V.state.current !== V.GUIDE && !V.isShared(V.state.current);
  const row = (label, sel) => ({ label, run: () => document.querySelector(sel).click() });
  const viewIs = v => $('main').classList.contains('view-' + v);

  const MENUS = {
    File: () => [
      ...V.menuExtras.new.flatMap(f => f('')),
      { label: 'New note', run: () => V.newDoc() },
      { label: 'New folder', run: click('newFolder') },
      { label: 'New note from a template…', run: click('newTemplate') },
      { label: 'Today’s note', run: click('todayBtn') },
      '-',
      { label: 'Save', keys: 'Ctrl+S', run: () => V.saveNow() },
      '-',
      { label: 'Import notes…', run: click('importBtn') },
      { label: 'Backup and restore…', run: click('backupBtn') },
      '-',
      { head: 'Export this page' },
      row('Web page (.html)', '[data-export="html"]'), row('Word (.docx)', '[data-export="docx"]'), row('Markdown (.md)', '[data-export="md"]'),
      row('Verso source (.verso)', '[data-export="source"]'), row('Print / save as PDF', '[data-export="print"]'),
      '-',
      { label: 'Preferences…', keys: 'Ctrl+,', run: () => window.VersoPrefs.open() },
    ],
    Edit: () => [
      { label: 'Undo', keys: 'Ctrl+Z', run: () => V.undo() },
      { label: 'Redo', keys: 'Ctrl+Y', run: () => V.undo(false) },
      '-',
      ...V.editorItems().filter(x => !x || !x.note),
    ],
    View: () => [
      { label: 'Write only', keys: 'Ctrl+1', checked: viewIs('write'), run: () => V.setView('write') },
      { label: 'Side by side', keys: 'Ctrl+2', checked: viewIs('split'), run: () => V.setView('split') },
      { label: 'Read only', keys: 'Ctrl+3', checked: viewIs('read'), run: () => V.setView('read') },
      '-',
      ...V.viewItems(),
      '-',
      { label: 'Look, colour and typeface…', run: () => setTimeout(click('viewBtn')) },
    ],
    Page: () => [
      ...(own() ? [
        { label: 'Rename', keys: 'F2', run: () => V.startRename() },
        ...['historyBtn', 'lockBtn', 'shareBtn'].map($).filter(b => b && !b.hidden).map(b => ({ label: V.nameOf(b), run: () => b.click() })),
        '-',
        ...V.pageItems(V.state.current).filter(x => x && !['Open', 'Select'].includes(x.label)),
      ] : [{ note: 'Open one of your own pages first.' }]),
      '-',
      { label: 'To-dos', run: click('todoBtn') },
      { label: 'Bin', run: click('binBtn') },
    ],
    Extensions: null,                      // one thing in it: it opens at once
    Help: () => [
      { label: 'How to write in Verso', run: click('openGuide') },
      { label: 'Keyboard shortcuts', run: () => window.VersoShortcuts.open() },
      { label: 'Source code (AGPL v3)', run: click('sourceLink') },
      '-',
      { label: 'About Verso', run: click('aboutBtn') },
    ],
  };

  const bar = el('div', { className: 'menubar', id: 'menuBar' });
  bar.setAttribute('role', 'menubar');
  const buttons = Object.entries(MENUS).map(([label, items]) => {
    const b = el('button', { className: 'mb-item', textContent: label });
    b.setAttribute('role', 'menuitem');
    b.dataset.menu = label;
    if (!items) { b.onclick = click('storeBtn'); return b; }
    wire(b, items);
    return b;
  });
  const all = el('button', { className: 'mb-item mb-all', textContent: '☰', title: 'Menu (File, Edit, View…)' });
  all.setAttribute('aria-label', 'Menu');
  wire(all, () => Object.entries(MENUS).map(([label, items]) => (items ? { label, sub: items() } : { label, run: click('storeBtn') })));
  bar.append(all, ...buttons);
  $('toggleSidebar').after(bar);

  // one ☰ when the menus don't fit next to the other buttons
  const top = document.querySelector('.topbar');
  const over = () => top.scrollWidth > top.clientWidth + 1;
  function fit() {
    bar.classList.remove('folded'); top.classList.remove('tight');
    if (over()) bar.classList.add('folded');
    if (over()) top.classList.add('tight');
  }
  new ResizeObserver(fit).observe(top);
  new MutationObserver(fit).observe(root, { attributes: true, attributeFilter: ['data-text', 'data-type', 'data-theme', 'class'] });
  document.fonts?.ready.then(fit);
  addEventListener('load', fit);           // add-ons put buttons in the top bar too
  // hidden until it is chosen (theme-boot.js does that before the page is drawn): the icons and the right-click menus have it all too
  V.registerBar({ id: 'menubar', label: 'Menu bar', help: 'The File, Edit, View, Page, Extensions and Help menus at the top left. It is hidden at first: everything in it is also behind the icons or a right-click.',
    shown: () => localStorage.getItem('verso.menubar') === '1',
    show: on => { localStorage.setItem('verso.menubar', on ? '1' : '0'); root.classList.toggle('hide-menubar', !on); } });
  fit();
})();
