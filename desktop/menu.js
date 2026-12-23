'use strict';
/*
 * The app menu and the right-click menu: what is in them. The page draws them in the look of Verso's other menus
 * (describe() turns a menu into plain data, runItem() runs what was picked); only with the system title bar does
 * the system draw the app menu.
 * Shortcuts are handled by the page (desktop.js), so menu items only *show* them
 * (registerAccelerator: false): one place decides what a key does, and keys never fire twice.
 */
const { Menu, shell } = require('electron');

/** Where Verso's source code is published (the AGPL asks that users can get it). static/index.html links here too. */
const SOURCE_URL = 'https://github.com/Verso-editor/verso';

/** id -> [label, accelerator]. desktop.js has the same ids in its COMMANDS table. */
const ITEMS = {
  'new-page': ['New note', 'CmdOrCtrl+N'],
  'new-daily': ['Today’s note', 'CmdOrCtrl+Shift+D'],
  'new-template': ['New note from a template…', 'CmdOrCtrl+Shift+N'],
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
  'view-split': ['Side by side', 'CmdOrCtrl+2'],
  'view-read': ['Read only', 'CmdOrCtrl+3'],
  'toggle-sidebar': ['Pages sidebar', 'CmdOrCtrl+\\'],
  'outline': ['Outline', 'CmdOrCtrl+Shift+O'],
  'graph': ['Link map', 'CmdOrCtrl+Shift+G'],
  'focus': ['Focus mode', 'F9'],
  'rename': ['Rename page…', 'F2'],
  'history': ['Page history', ''],
  'bin': ['Bin', ''],
  'guide': ['How to write in Verso', 'F1'],
  'about': ['About Verso', ''],
  'shortcuts': ['Keyboard shortcuts', ''],
  'preferences': ['Preferences…', 'CmdOrCtrl+,'],
  'store': ['Extensions…', 'CmdOrCtrl+Shift+X'],
};

/** What Electron does itself, in the app's own words ("Select all", not "Select All"). */
const ROLES = { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select all', zoomIn: 'Zoom in',
  zoomOut: 'Zoom out', resetZoom: 'Normal size', togglefullscreen: 'Full screen', toggleDevTools: 'Developer tools' };
const role = (id, more = {}) => ({ role: id, label: ROLES[id], ...more });

/** 'Ctrl+Shift+M' (the page's spelling) -> 'CmdOrCtrl+Shift+M'. Electron throws on a key it does not know, and the
 *  user chooses these: one that has no name there is not shown. */
const accel = keys => (/^(?:(?:Ctrl|Alt|Shift)\+)*(?:[A-Z0-9]|F(?:1\d|2[0-4]|[1-9])|Space|Enter|Tab|Delete|Backspace|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|[-=/\\,.;'`[\]])$/.test(keys || '')
  ? keys.replace(/^Ctrl\b/, 'CmdOrCtrl').replace(/Arrow(?=\w+$)/, '') : undefined);
/** The shortcut of command id: what the page says it is now (view.keys), or the one Verso comes with. */
const keysOf = (view, id, first) => (typeof view.keys?.[id] === 'string' ? accel(view.keys[id]) : first || undefined);
const SIZES = { small: 'Small', medium: 'Medium', large: 'Large' };

/** view: the page's View state ({ textSize, bars: [{ id, label, shown }], keys: { id: shortcut } }, from preload setViewState).
 *  actions: jobs main.js does itself ({ changeLibrary, checkUpdates }); missing ones are greyed out. */
function buildMenu(send, view = { textSize: 'medium', bars: [] }, actions = {}) {
  const item = id => ({ label: ITEMS[id][0], accelerator: keysOf(view, id, ITEMS[id][1]), registerAccelerator: false, click: () => send(id) });
  const sep = { type: 'separator' };
  // on the paper of a handwritten note the page undoes a stroke; anywhere else it is the text box's own undo
  const undo = back => ({ label: back ? 'Undo' : 'Redo', accelerator: back ? 'CmdOrCtrl+Z' : 'CmdOrCtrl+Shift+Z', registerAccelerator: false, click: async (item, win) => {
    if (!win) return;
    const wc = win.webContents;
    if (await wc.executeJavaScript(`window.VersoApp?.extHooks.undo?.(${back}) === true`).catch(() => false)) return;
    if (back) wc.undo(); else wc.redo();
  } });
  const textSize = { label: 'Text size', submenu: Object.entries(SIZES).map(([id, label]) =>
    ({ label, type: 'radio', checked: view.textSize === id, click: () => send('text-' + id) })) };
  const show = { label: 'Show', submenu: [
    ...view.bars.map(b => [b, b.id === 'sidebar' ? 'toggle-sidebar' : 'bar-' + b.id]).map(([b, id]) => ({ label: b.label, type: 'checkbox', checked: b.shown, accelerator: keysOf(view, id), registerAccelerator: false,
      click: () => send(id) })),
    sep, { label: 'Show all bars', accelerator: keysOf(view, 'show-all-bars'), registerAccelerator: false, enabled: view.bars.some(b => !b.shown), click: () => send('show-all-bars') },
    { label: 'Hide all bars', accelerator: keysOf(view, 'hide-all-bars'), registerAccelerator: false, enabled: view.bars.some(b => b.shown), click: () => send('hide-all-bars') }] };
  return Menu.buildFromTemplate([
    { label: '&File', submenu: [...(view.kinds || []).map(k => ({ label: k.label, click: () => send(k.cmd) })), item('new-page'), item('new-daily'), item('new-template'), sep, item('save'), sep, item('quick-open'),
      item('close-tab'), item('reopen-tab'), sep, item('export-html'), item('export-pdf'), item('export-site'), item('print'), sep,
      item('import'), item('show-library'),
      { label: 'Change library folder…', enabled: !!actions.changeLibrary, click: () => actions.changeLibrary() }, sep,
      item('preferences'), sep, { role: 'quit', label: 'Quit', accelerator: 'CmdOrCtrl+Q' }] },
    { label: '&Edit', submenu: [undo(true), undo(false), sep, role('cut'), role('copy'), role('paste'),
      role('selectAll'), sep, item('find'), item('replace'), item('change-all'), item('insert'), sep, item('palette')] },
    { label: '&View', submenu: [item('view-write'), item('view-split'), item('view-read'), sep, textSize, show, sep,
      item('outline'), item('graph'), item('focus'), sep, item('next-tab'), item('prev-tab'), sep,
      role('zoomIn'), role('zoomOut'), role('resetZoom'), role('togglefullscreen')] },
    { label: '&Page', submenu: [item('rename'), item('history'), sep, item('bin')] },
    { label: 'E&xtensions', submenu: [item('store')] },
    { label: '&Help', submenu: [item('guide'), item('shortcuts'), sep,
      { label: 'Check for updates…', enabled: !!actions.checkUpdates, click: () => actions.checkUpdates() }, sep,
      { label: 'Source code (AGPL v3)', click: () => shell.openExternal(SOURCE_URL) }, sep, role('toggleDevTools'), sep, item('about')] },
  ]);
}

/** Right-click (only where the page has no menu of its own: the editor and other text boxes), as a Menu or null:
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
  if (params.isEditable) t.push(role('cut', { enabled: f.canCut }), role('copy', { enabled: f.canCopy }), role('paste', { enabled: f.canPaste }), role('selectAll'));
  else if (params.selectionText) t.push(role('copy'));
  if (inEditor) {
    const cmd = (label, id, keys) => ({ label, accelerator: keysOf(view, id, keys), registerAccelerator: false, click: () => send(id) });
    t.push({ type: 'separator' }, cmd('Bold', 'bold', 'CmdOrCtrl+B'), cmd('Italic', 'italic', 'CmdOrCtrl+I'), cmd('Link…', 'link', 'CmdOrCtrl+K'),
      cmd('Insert a block…', 'insert', 'CmdOrCtrl+/'), { type: 'separator' }, cmd('Find…', 'find', 'CmdOrCtrl+F'), cmd('Replace…', 'replace', 'CmdOrCtrl+H'),
      cmd('Change all occurrences', 'change-all', 'CmdOrCtrl+Shift+K'));
    if (view.bars.some(b => !b.shown)) t.push({ type: 'separator' }, cmd('Show all bars', 'show-all-bars', 'CmdOrCtrl+Shift+A'));
  }
  if (/^https?:/.test(params.linkURL)) t.push({ type: 'separator' }, { label: 'Open link in browser', click: () => shell.openExternal(params.linkURL) });
  return t.length ? Menu.buildFromTemplate(t) : null;
}

/** A Menu as plain data for the page: [{ label, keys, checked, disabled, sub }] with '-' for a line; places stay the same
 *  as in the Menu, so a place says which item was picked. */
function describe(menu) {
  return menu.items.map(i => {
    if (i.type === 'separator') return '-';
    const keys = i.accelerator || i.getDefaultRoleAccelerator?.() || '';
    return { label: i.label, keys: String(keys).replace(/^(CmdOrCtrl|CommandOrControl|Control)\b/, 'Ctrl').replace(/(^|\+)(Up|Down|Left|Right)$/, '$1Arrow$2'), disabled: !i.enabled,
      ...(i.type === 'checkbox' || i.type === 'radio' ? { checked: i.checked } : {}), ...(i.submenu ? { sub: describe(i.submenu) } : {}) };
  });
}
/** Run the item at `at` ([1, 4] = the fifth item of the second menu). The menu can have been rebuilt since the page
 *  got it, so the label must still be the same; anything else is ignored. */
function runItem(menu, at, label, win) {
  if (!menu || !Array.isArray(at)) return false;
  let item = null;
  for (const i of at) {
    item = Number.isInteger(i) && menu ? menu.items[i] : null;
    if (!item) return false;
    menu = item.submenu;
  }
  if (!item || item.submenu || item.type === 'separator' || !item.enabled || item.label !== label) return false;
  item.click({}, win, win.webContents);     // also flips a tick box and does the role items (copy, zoom…)
  return true;
}

module.exports = { buildMenu, contextMenu, describe, runItem, ITEMS };
