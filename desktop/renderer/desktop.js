/* Verso desktop layer - core: the command table, shortcuts, window title, saving on close, live reload.
 * Loaded after the shared editor (static/app.js), which exposes window.VersoApp.
 * The other desktop-*.js files add their commands to Desktop.commands. */
(() => {
  'use strict';
  const P = window.VersoApp, $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const isMac = navigator.platform.startsWith('Mac');

  /** Commands: id -> { label, keys (shown, e.g. 'Ctrl+Shift+P'), run, group, own }.
   *  own: this layer handles the keys; otherwise the shared editor already does. */
  const commands = new Map();
  function command(id, label, keys, run, group = '', own = !!keys) { commands.set(id, { id, label, keys, run, group, own }); }
  function run(id) { const c = commands.get(id); if (c) c.run(); }

  /** 'Ctrl+Shift+P' matches a keydown? */
  function matches(keys, e) {
    if (!keys) return false;
    const parts = keys.split('+'), key = parts.pop();
    const want = { ctrl: parts.includes('Ctrl'), shift: parts.includes('Shift'), alt: parts.includes('Alt') };
    if ((e.ctrlKey || e.metaKey) !== want.ctrl || e.shiftKey !== want.shift || e.altKey !== want.alt) return false;
    return e.key.toUpperCase() === key.toUpperCase() || (key === '\\' && e.code === 'Backslash');
  }
  const pretty = keys => (keys && isMac ? keys.replace('Ctrl', '⌘') : keys) || '';

  // Keys the shared editor already handles (Ctrl+S/F/H, Ctrl+/, Ctrl+1/2/3, Ctrl+B/I/U/K) stay with it.
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing) return;
    for (const c of commands.values()) {
      if (c.own && matches(c.keys, e)) { e.preventDefault(); e.stopPropagation(); c.run(); return; }
    }
  }, true);

  // --- the commands the shared editor already has (listed so the menu and the palette can run them)
  const click = id => () => $(id).click();
  command('find', 'Find in this page', 'Ctrl+F', () => P.openFind(false), 'Edit');
  command('replace', 'Replace', 'Ctrl+H', () => P.openFind(true), 'Edit');
  command('insert', 'Insert a block (box, table, columns…)', 'Ctrl+/', () => P.openPalette(), 'Edit');
  command('view-write', 'View: write only', 'Ctrl+1', () => P.setView('write'), 'View');
  command('view-split', 'View: write and read side by side', 'Ctrl+2', () => P.setView('split'), 'View');
  command('view-read', 'View: read only', 'Ctrl+3', () => P.setView('read'), 'View');
  command('history', 'Page history (earlier versions)', '', () => P.openHistory(), 'Page');
  command('bin', 'Bin (deleted pages and files)', '', click('binBtn'), 'Page');
  command('import', 'Import Markdown or text files', '', click('importBtn'), 'File');
  command('store', 'Extensions: add looks and tools', 'Ctrl+Shift+X', click('storeBtn'), 'Extensions');
  command('guide', 'How to write in Verso', 'F1', () => P.openGuide(), 'Help');
  command('export-html', 'Export page as an HTML file', '', () => P.doExport('html'), 'File');
  command('print', 'Print the page', '', () => P.doExport('print'), 'File');
  command('new-folder', 'New folder', '', click('newFolder'), 'File');
  command('rename', 'Rename this page', 'F2', () => P.startRename(), 'Page');
  command('show-library', 'Show the library folder', '', () => desktop.showLibrary(), 'File');

  command('export-pdf', 'Export page as PDF', 'Ctrl+Shift+E', async () => {
    try {
      await P.save();
      const { name, html } = await P.exportHtml();
      const r = await desktop.exportPdf(name, html);
      if (r.ok) savedToast(r.path);
    } catch (e) { P.toast('PDF export failed: ' + e.message, 6000); }
  }, 'File');

  for (const id of ['find', 'replace', 'insert', 'view-write', 'view-split', 'view-read']) commands.get(id).own = false;

  // ------------------------------------------- View: text size and bars (the shared editor owns the keys)
  // Every bar of the shared editor plus the desktop's own: the tab strip and the window's menu bar.
  // The main process gets the state (preload setViewState) to tick the View menu and to hide the menu bar.
  P.registerBar({ id: 'tabs', label: desktop.titleBar ? 'Tabs' : 'Tabs and tools', keys: 'Ctrl+Shift+J',
    help: desktop.titleBar ? 'The tabs of the pages you have open, on top of the page. When hidden, the title bar shows the page name.' : 'The tabs of the pages you have open, and the tool buttons beside them.' });
  P.registerBar(desktop.titleBar
    ? { id: 'menubar', label: 'Menus and tools', keys: '', help: 'The File, Edit, View… menus and the tool buttons in the title bar. When hidden, one ☰ button there holds everything, and Alt with a menu’s first letter still opens it (Alt+F: File).' }
    : { id: 'menubar', label: 'Menu bar (Alt shows it)', keys: '', help: 'The File, Edit, View… menus at the top of the window. When hidden, Alt shows them for a moment.' });
  // Text boxes: main.js says what belongs in the right-click menu (spelling suggestions + our items, menu.js).
  P.editorMenu.custom = false;
  /** Menu items from the main process as items of the app's own menus. */
  const menuItems = (which, list, at = []) => list.map((it, i) => (it === '-' ? it
    : { ...it, sub: it.sub && menuItems(which, it.sub, [...at, i]), run: () => desktop.pickMenu(which, [...at, i], it.label) }));
  desktop.onTextMenu((items, x, y) => P.openContextMenu(x, y, menuItems('text', items)));
  const barCommands = () => {
    for (const b of P.viewState().bars) {
      const id = b.id === 'sidebar' ? 'toggle-sidebar' : 'bar-' + b.id;
      if (!commands.has(id)) command(id, `Show / hide: ${b.label}`, b.keys, () => P.toggleBar(b.id), 'View', false);
    }
  };
  barCommands();
  command('show-all-bars', 'Show all bars', P.SHOW_ALL, () => P.showAllBars(), 'View', false);
  command('hide-all-bars', 'Hide all bars', P.HIDE_ALL, () => P.hideAllBars(), 'View', false);
  for (const size of Object.keys(P.TEXT_SIZES)) command('text-' + size, `Text size: ${size}`, '', () => P.setTextSize(size), 'View');
  // the right-click menu of the text (menu.js) sends these
  command('bold', 'Bold', 'Ctrl+B', () => P.wrapSelection('*'), 'Edit', false);
  command('italic', 'Italic', 'Ctrl+I', () => P.wrapSelection('/'), 'Edit', false);
  command('link', 'Link', 'Ctrl+K', () => P.runSnippet('link'), 'Edit', false);
  command('change-all', 'Change all occurrences', P.CHANGE_ALL, () => P.startChangeAll(), 'Edit', false);
  command('scroll-sync', 'Scroll Write and Read together (on / off)', '', () => P.setScrollSync(!P.viewState().scrollSync), 'View');
  command('save', 'Save this page', 'Ctrl+S', () => P.saveNow(), 'File', false);   // the editor's own Ctrl+S
  command('autosave', 'Save automatically as you type (on / off)', '', () => P.setAutosave(!P.autosave()), 'File');
  const sendView = () => desktop.setViewState(P.viewState());
  addEventListener('verso:view', () => { barCommands(); sendView(); });
  sendView();

  // ------------------------------------------------------------ window title
  function setTitle() {
    const name = P.state.current === P.GUIDE ? 'Verso guide' : P.state.current;
    const dirty = P.state.current !== P.GUIDE && P.src.value !== P.state.saved;
    document.title = name ? `${dirty ? '• ' : ''}${name} — Verso` : 'Verso';
  }
  addEventListener('verso:doc', setTitle);
  addEventListener('verso:rename', setTitle);
  P.src.addEventListener('input', setTitle);
  new MutationObserver(setTitle).observe($('status'), { childList: true, characterData: true, subtree: true });

  // ------------------------------------------------- selection word count
  const selInfo = el('span', { className: 'dt-sel', id: 'selInfo' });
  $('wordCount').before(selInfo);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement !== P.src) { selInfo.textContent = ''; return; }
    const s = P.src.value.slice(P.src.selectionStart, P.src.selectionEnd);
    const n = s ? (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length : 0;
    selInfo.textContent = n ? `${n.toLocaleString()} ${n === 1 ? 'word' : 'words'} selected` : '';
  });

  // ----------------------------------------- the main process talks to us
  desktop.onCommand(id => run(id));
  // true when nothing typed is left unsaved. While the conflict bar shows, autosave is paused: any text
  // that differs from the last save counts as unsaved until the user picks Keep mine or Use the other version.
  desktop.onFlush(async () => {
    // saving by hand with changes not saved: ask first (the main process waits while we ask)
    if (!(await P.leavePage({ asking: () => desktop.flushAsking() }))) return 'cancel';
    await P.save();
    const s = P.state;
    return !s.current || s.current === P.GUIDE || P.src.value === s.saved;
  });
  // The bundled AI helper is up: static/ai.js shows the AI button.
  desktop.onAiReady(() => window.dispatchEvent(new CustomEvent('verso:ai-ready')));
  // Another program (or the web app) changed the library: refresh the list and the open page.
  let reloading = false;
  desktop.onLibraryChanged(async () => {
    if (reloading) return;
    reloading = true;
    try { await P.loadList(); await P.checkExternal(); window.dispatchEvent(new CustomEvent('verso:library')); } catch { /* next change retries */ }
    reloading = false;
  });
  // Exports: a save dialog, then a notification; clicking it opens the file in its usual program.
  // The main process only opens files this window just exported (desktop.openExported).
  function savedToast(file, what = 'Saved') {
    P.toast(`${what} ${file}.`, 10000, { label: 'Open', run: async () => {
      const err = await desktop.openExported(file);
      if (err) P.toast(`Could not open it: ${err}`, 6000);
    } });
  }
  P.exportHooks.saveFile = async (filename, text) => {
    try {
      const r = await desktop.saveFile(filename, text);
      if (r.ok) savedToast(r.path);
    } catch (e) { P.toast('Export failed: ' + e.message, 6000); }
  };
  // The web app's "download" exports go through a save dialog here; say so in the menu wording.
  const htmlBtn = document.querySelector('[data-export="html"]');
  if (htmlBtn) htmlBtn.textContent = 'Save as HTML file…';
  const docxBtn = document.querySelector('[data-export="docx"]');
  if (docxBtn) docxBtn.textContent = 'Save as Word file…';
  const mdBtn = document.querySelector('[data-export="md"]');
  if (mdBtn) mdBtn.textContent = 'Save as Markdown file…';
  const exportMenu = $('exportMenu');
  $('exportLabel').after(el('button', { textContent: 'Save as PDF…', onclick: () => { exportMenu.hidden = true; run('export-pdf'); } }));
  exportMenu.append(el('button', { textContent: 'Export pages as a website…', onclick: () => { exportMenu.hidden = true; run('export-site'); } }));

  document.documentElement.classList.add('is-desktop');
  window.Desktop = { P, $, el, commands, command, run, matches, pretty, setTitle, savedToast, menuItems };
})();
