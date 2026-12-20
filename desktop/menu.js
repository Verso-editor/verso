'use strict';
/*
 * The app menu and the right-click menu.
 * Shortcuts are handled by the page (desktop.js), so menu items only *show* them
 * (registerAccelerator: false): one place decides what a key does, and keys never fire twice.
 */
const { Menu, shell } = require('electron');

/** Where Verso's source code is published (the AGPL asks that users can get it). static/index.html links here too. */
const SOURCE_URL = 'https://github.com/Verso-editor/verso';

/** id -> [label, accelerator]. desktop.js has the same ids in its COMMANDS table. */
const ITEMS = {
  'new-page': ['New page', 'CmdOrCtrl+N'],
  'new-daily': ['Today’s daily note', 'CmdOrCtrl+Shift+D'],
  'new-template': ['New page from a template…', 'CmdOrCtrl+Shift+N'],
  'quick-open': ['Open page…', 'CmdOrCtrl+P'],
  'close-tab': ['Close tab', 'CmdOrCtrl+W'],
  'reopen-tab': ['Reopen closed tab', 'CmdOrCtrl+Shift+T'],
  'next-tab': ['Next tab', 'CmdOrCtrl+Tab'],
  'prev-tab': ['Previous tab', 'CmdOrCtrl+Shift+Tab'],
  'export-html': ['Export page as HTML…', ''],
  'export-pdf': ['Export page as PDF…', 'CmdOrCtrl+Shift+E'],
  'export-site': ['Export pages as a website…', ''],
  'print': ['Print…', ''],
  'import': ['Import Markdown or text files…', ''],
  'show-library': ['Show library folder', ''],
  'palette': ['Command palette…', 'CmdOrCtrl+Shift+P'],
  'find': ['Find', 'CmdOrCtrl+F'],
  'save': ['Save', 'CmdOrCtrl+S'],
  'replace': ['Replace', 'CmdOrCtrl+H'],
  'insert': ['Insert block…', 'CmdOrCtrl+/'],
  'change-all': ['Change all occurrences', 'CmdOrCtrl+Shift+K'],
  'view-write': ['Write only', 'CmdOrCtrl+1'],
  'view-split': ['Write and read', 'CmdOrCtrl+2'],
  'view-read': ['Read only', 'CmdOrCtrl+3'],
  'toggle-sidebar': ['Pages sidebar', 'CmdOrCtrl+\\'],
  'outline': ['Outline', 'CmdOrCtrl+Shift+O'],
  'graph': ['Link map', 'CmdOrCtrl+Shift+G'],
  'focus': ['Focus mode', 'F9'],
  'rename': ['Rename page…', 'F2'],
  'history': ['Page history', ''],
  'bin': ['Bin', ''],
  'guide': ['How to write in Verso', 'F1'],
  'shortcuts': ['Keyboard shortcuts', ''],
  'store': ['Extensions…', 'CmdOrCtrl+Shift+X'],
};

/** 'Ctrl+Shift+M' (the page's spelling) -> 'CmdOrCtrl+Shift+M' */
const accel = keys => (keys ? keys.replace(/^Ctrl\b/, 'CmdOrCtrl') : undefined);
const SIZES = { small: 'Small', medium: 'Medium', large: 'Large' };

/** view: the page's View state ({ textSize, scrollSync, bars: [{ id, label, keys, shown }] }, from preload setViewState).
 *  actions: jobs main.js does itself ({ changeLibrary, checkUpdates, autoUpdates, setAutoUpdates }); missing ones are greyed out. */
function buildMenu(send, view = { textSize: 'medium', bars: [] }, actions = {}) {
  const item = id => ({ label: ITEMS[id][0], accelerator: ITEMS[id][1] || undefined, registerAccelerator: false, click: () => send(id) });
  const sep = { type: 'separator' };
  const textSize = { label: 'Text size', submenu: Object.entries(SIZES).map(([id, label]) =>
    ({ label, type: 'radio', checked: view.textSize === id, click: () => send('text-' + id) })) };
  const show = { label: 'Show', submenu: [
    ...view.bars.map(b => ({ label: b.label, type: 'checkbox', checked: b.shown, accelerator: accel(b.keys), registerAccelerator: false,
      click: () => send(b.id === 'sidebar' ? 'toggle-sidebar' : 'bar-' + b.id) })),
    sep, { label: 'Show all bars', accelerator: 'CmdOrCtrl+Shift+A', registerAccelerator: false, enabled: view.bars.some(b => !b.shown), click: () => send('show-all-bars') },
    { label: 'Hide all bars', accelerator: 'CmdOrCtrl+Shift+H', registerAccelerator: false, enabled: view.bars.some(b => b.shown), click: () => send('hide-all-bars') }] };
  const scrollSync = { label: 'Scroll Write and Read together', type: 'checkbox', checked: view.scrollSync !== false, click: () => send('scroll-sync') };
  const autosave = { label: 'Save automatically', type: 'checkbox', checked: view.autosave !== false, click: () => send('autosave') };
  return Menu.buildFromTemplate([
    { label: '&File', submenu: [item('new-page'), item('new-daily'), item('new-template'), sep, item('save'), autosave, sep, item('quick-open'),
      item('close-tab'), item('reopen-tab'), sep, item('export-html'), item('export-pdf'), item('export-site'), item('print'), sep,
      item('import'), item('show-library'),
      { label: 'Change library folder…', enabled: !!actions.changeLibrary, click: () => actions.changeLibrary() }, sep, { role: 'quit', label: 'Quit', accelerator: 'CmdOrCtrl+Q' }] },
    { label: '&Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { role: 'selectAll' }, sep, item('find'), item('replace'), item('change-all'), item('insert'), sep, item('palette')] },
    { label: '&View', submenu: [item('view-write'), item('view-split'), item('view-read'), scrollSync, sep, textSize, show, sep,
      item('outline'), item('graph'), item('focus'), sep, item('next-tab'), item('prev-tab'), sep,
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] },
    { label: '&Page', submenu: [item('rename'), item('history'), sep, item('bin')] },
    { label: '&Tools', submenu: [item('store')] },
    { label: '&Help', submenu: [item('guide'), item('shortcuts'), sep,
      { label: 'Check for updates…', enabled: !!actions.checkUpdates, click: () => actions.checkUpdates() },
      { label: 'Check for updates when Verso starts', type: 'checkbox', checked: !!actions.autoUpdates,
        enabled: !!actions.setAutoUpdates, click: m => actions.setAutoUpdates(m.checked) }, sep,
      { label: 'Source code (AGPL v3)', click: () => shell.openExternal(SOURCE_URL) }, sep, { role: 'toggleDevTools' }] },
  ]);
}

/** Right-click (only where the page has no menu of its own: the editor and other text boxes):
 *  spelling suggestions + add to dictionary, the usual edit actions, and in the editor (#src) the
 *  formatting commands. send(id) runs a page command. */
async function contextMenu(wc, params, send, view = { bars: [] }) {
  let inEditor = false;
  if (params.isEditable && params.formControlType === 'text-area') {
    try { inEditor = await wc.executeJavaScript('document.activeElement && document.activeElement.id === "src"'); } catch { /* page busy */ }
  }
  const t = [];
  if (params.misspelledWord) {
    for (const s of params.dictionarySuggestions.slice(0, 6)) t.push({ label: s, click: () => wc.replaceMisspelling(s) });
    if (!params.dictionarySuggestions.length) t.push({ label: 'No suggestions', enabled: false });
    t.push({ label: `Add “${params.misspelledWord}” to the dictionary`, click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    t.push({ type: 'separator' });
  }
  const f = params.editFlags;
  if (params.isEditable) t.push({ role: 'cut', enabled: f.canCut }, { role: 'copy', enabled: f.canCopy }, { role: 'paste', enabled: f.canPaste }, { role: 'selectAll' });
  else if (params.selectionText) t.push({ role: 'copy' });
  if (inEditor) {
    const cmd = (label, id, keys) => ({ label, accelerator: keys, registerAccelerator: false, click: () => send(id) });
    t.push({ type: 'separator' }, cmd('Bold', 'bold', 'CmdOrCtrl+B'), cmd('Italic', 'italic', 'CmdOrCtrl+I'), cmd('Link…', 'link', 'CmdOrCtrl+K'),
      cmd('Insert a block…', 'insert', 'CmdOrCtrl+/'), { type: 'separator' }, cmd('Find…', 'find', 'CmdOrCtrl+F'), cmd('Replace…', 'replace', 'CmdOrCtrl+H'),
      cmd('Change all occurrences', 'change-all', 'CmdOrCtrl+Shift+K'));
    if (view.bars.some(b => !b.shown)) t.push({ type: 'separator' }, cmd('Show all bars', 'show-all-bars', 'CmdOrCtrl+Shift+A'));
  }
  if (/^https?:/.test(params.linkURL)) t.push({ type: 'separator' }, { label: 'Open link in browser', click: () => shell.openExternal(params.linkURL) });
  if (t.length) Menu.buildFromTemplate(t).popup();
}

module.exports = { buildMenu, contextMenu, ITEMS };
