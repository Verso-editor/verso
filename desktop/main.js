'use strict';
/*
 * Verso desktop - Electron main process.
 * The editor is the same one the web app uses (static/), served on verso://app/ with the API
 * answered in-process (api.js), plus a desktop layer (renderer/desktop.js).
 * Library: $VERSO_DATA, else the folder picked in File > Change library folder (library.json in the app
 * state), else ~/Appdata/verso (shared with the web app). App state: $VERSO_PROFILE or
 * ~/Appdata/verso-desktop (window size, spelling dictionary, the editor's saved settings).
 * On Windows: library in Documents\Verso, app state in %APPDATA%\Verso (Electron's usual place).
 */
const { app, BrowserWindow, protocol, Menu, ipcMain, dialog, shell, net, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
// the library code shared with the web app: app/core when installed, ../core in the source tree
const { makeHandler, CORE } = require('./protocol');
const { Store, defaultLibrary } = require(`${CORE}/store`);
const { makeApi } = require(`${CORE}/api`);
const { exportSite } = require('./site');
const { makeExtensions } = require(`${CORE}/extensions`);
const { makeSyncHost } = require(`${CORE}/sync-host`);
const { makeVoice } = require(`${CORE}/voice`);
const { buildMenu, contextMenu, describe, runItem } = require('./menu');
const { startHelper, helperDir } = require('./ai-helper');
const lib = require('./library');
const updates = require('./updates');
const { makeAutostart } = require('./autostart');

const IS_WIN = process.platform === 'win32';
const PROFILE = process.env.VERSO_PROFILE || (IS_WIN ? path.join(app.getPath('appData'), 'Verso') : path.join(os.homedir(), 'Appdata', 'verso-desktop'));
// Renamed from Plume (2026-12-16): keep the old profile (window size, dictionary) by moving it once.
const OLD_PROFILE = path.join(os.homedir(), 'Appdata', 'plume-desktop');
if (!IS_WIN && !process.env.VERSO_PROFILE && !fs.existsSync(PROFILE) && fs.existsSync(OLD_PROFILE)) {
  try { fs.renameSync(OLD_PROFILE, PROFILE); } catch { /* a fresh profile is fine */ }
}
app.setPath('userData', PROFILE);
if (IS_WIN) app.setAppUserModelId('app.verso.desktop');   // taskbar grouping and pinning
protocol.registerSchemesAsPrivileged([{ scheme: 'verso', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const SHARED = fs.existsSync(path.join(__dirname, 'shared', 'index.html')) ? path.join(__dirname, 'shared') : path.join(__dirname, '..', 'static');
const STATIC_DIRS = [path.join(__dirname, 'renderer'), SHARED];
// the Store's catalog: copied in by install.sh, or ../extensions when run from the source tree
const EXT_DIR = fs.existsSync(path.join(__dirname, 'extensions')) ? path.join(__dirname, 'extensions') : path.join(__dirname, '..', 'extensions');
const START = 'verso://app/';
let store, ext, sync = null, win = null, watchers = [], aiHelper = null, aiShared = false;   // aiShared: an AI helper installed on its own was already running
let view = { textSize: 'medium', bars: [] };   // the page's View state (preload setViewState)
let upd = { auto: false, last: 0 };            // update-check settings (updates.json)
const autostart = makeAutostart({ app, profile: PROFILE }); // Preferences > Start Verso with the computer (kept by the system)

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// ------------------------------------------------------------- window state
const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function loadBounds() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { width: 1360, height: 860 }; }
}
function saveBounds() {
  if (!win || win.isDestroyed()) return;
  const b = { ...(win.isMaximized() || win.isFullScreen() ? loadBounds() : win.getBounds()), maximized: win.isMaximized() };
  try { fs.writeFileSync(stateFile(), JSON.stringify(b)); } catch { /* not worth failing a close over */ }
}

// ------------------------------------------------------------- title bar
// Verso's own title bar (default): the tabs sit in the window's title bar, like a web browser's, and the File,
// Edit, View… menus in the row under it. Preferences > Use the system title bar goes back to the usual frame + menu bar.
// titlebar.json in the app state; read once at start (a window can't change its frame while open).
const titleBarFile = () => path.join(app.getPath('userData'), 'titlebar.json');
function loadTitleBar() {
  try { return JSON.parse(fs.readFileSync(titleBarFile(), 'utf8')).system === true ? 'system' : 'verso'; } catch { return 'verso'; }
}
const TITLEBAR = loadTitleBar();
const TITLEBAR_HEIGHT = 38;   // desktop-titlebar.js / desktop.css use the same

function send(channel, ...args) { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); }

function createWindow() {
  const b = loadBounds();
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || 1360, height: b.height || 860, minWidth: 560, minHeight: 400,
    title: 'Verso', backgroundColor: '#f6f3ec', show: false,
    ...(TITLEBAR === 'verso' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#f6f3ec', symbolColor: '#2b2b2b', height: TITLEBAR_HEIGHT } } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true,
      additionalArguments: TITLEBAR === 'verso' ? ['--verso-titlebar'] : [] },
  });
  if (b.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadURL(START);
  const wc = win.webContents;

  // Only the app itself lives in the window: web links open in the browser, everything else is refused.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (url !== START) e.preventDefault(); });
  wc.on('context-menu', async (e, params) => {
    const menu = await contextMenu(wc, params, id => send('cmd', id), view);
    if (!menu || wc.isDestroyed()) return;
    textMenu = menu;
    const z = wc.getZoomFactor();            // params are window pixels, the page counts in its own
    send('text-menu', describe(menu), params.x / z, params.y / z);
  });
  wc.on('will-prevent-unload', e => e.preventDefault());   // closing is handled below, with a real save

  // Closing: ask the page to save, wait for it (at most 4 s), then close for real.
  let closing = false;
  win.on('close', e => {
    if (closing) return;
    e.preventDefault();
    closing = true;
    saveBounds();
    const done = () => { if (!win.isDestroyed()) win.destroy(); };
    const t = setTimeout(done, 4000);
    const asking = () => clearTimeout(t);   // the page asks "Save your changes?": no time limit while it does
    ipcMain.once('flush-asking', asking);
    ipcMain.once('flushed', (ev, ok) => {
      clearTimeout(t); ipcMain.removeListener('flush-asking', asking);
      if (ok === 'cancel') { closing = false; return; }   // the user chose Cancel: the window stays open
      done();
    });
    send('flush');
  });
  win.on('closed', () => { win = null; });
}

// ------------------------------------------------------------ live reload
// Changes made outside this window (the web app, a sync tool, an editor) show up straight away.
function watchLibrary() {
  let t = 0;
  const changed = (ev, file) => {
    if (file && (file.endsWith('.tmp') || file === 'index.json' || file === 'sync')) return;   // sync/: the Sync add-on's own state
    clearTimeout(t);
    t = setTimeout(() => send('lib-changed'), 250);
  };
  const dirs = [store.dir, store.p('docs')];
  try {
    for (const d of dirs) watchers.push(fs.watch(d, changed));
  } catch (e) {
    // inotify can run out (the limit is per user and shared with the whole desktop: EMFILE). Then look
    // at the folders every 1.5 s instead, so changes made elsewhere still show up.
    watchers.forEach(w => w.close());
    console.error(`live reload: file watching unavailable (${e.code}), checking every 1.5 s instead`);
    let last = folderSignature(dirs);
    const timer = setInterval(() => {
      const now = folderSignature(dirs);
      if (now !== last) { last = now; send('lib-changed'); }
    }, 1500);
    watchers = [{ close: () => clearInterval(timer) }];
  }
}
/** Names, sizes and times of everything in `dirs` (what fs.watch would have reported a change to). */
function folderSignature(dirs) {
  const parts = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names.sort()) {
      if (n.endsWith('.tmp') || n === 'index.json' || n === 'sync') continue;
      try { const st = fs.statSync(path.join(d, n)); parts.push(`${n}:${st.size}:${st.mtimeMs}`); } catch { /* removed meanwhile */ }
    }
  }
  return parts.join('|');
}

// -------------------------------------------------------------------- IPC
// VERSO_SAVE_TO (tests only): skip the save dialog and save into that folder.
const askSave = opts => (process.env.VERSO_SAVE_TO
  ? Promise.resolve({ canceled: false, filePath: path.join(process.env.VERSO_SAVE_TO, path.basename(opts.defaultPath)) })
  : dialog.showSaveDialog(win, opts));
ipcMain.handle('info', () => ({ version: app.getVersion(), library: store.dir, electron: process.versions.electron }));
ipcMain.handle('show-library', () => shell.openPath(store.dir));

// The page draws the menus: it asks what is in them and says which item was picked. 'app' = File, Edit, View…
// (Verso's own title bar), 'text' = the last right-click menu of a text box.
let textMenu = null;
ipcMain.handle('menu-items', () => { setMenu(); const m = Menu.getApplicationMenu(); return m ? describe(m) : []; });
ipcMain.on('menu-pick', (e, which, at, label) => {
  if (win && !win.isDestroyed()) runItem(which === 'text' ? textMenu : Menu.getApplicationMenu(), at, label, win);
});
// The colours of the window buttons follow the look and dark mode.
const HEX = /^#[0-9a-f]{6}$/i;
ipcMain.on('titlebar-colors', (e, color, symbolColor) => {
  if (TITLEBAR !== 'verso' || !win || win.isDestroyed() || !HEX.test(color) || !HEX.test(symbolColor)) return;
  try { win.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT }); } catch { /* not supported here */ }
});
async function setSystemTitleBar(on) {
  try { fs.writeFileSync(titleBarFile(), JSON.stringify({ system: !!on })); } catch (e) { console.error('titlebar.json:', e.message); }
  const r = await dialog.showMessageBox(win, { type: 'question', title: 'Verso', message: 'Restart Verso to change the title bar?',
    detail: on ? 'The window gets your system’s usual title bar, with the menu bar under it.'
      : 'The tabs move into the title bar, and the menus take the row under it.',
    buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1, noLink: true });
  if (r.response !== 0) return;
  if (!(await flushPage())) { dialog.showMessageBox(win, { type: 'warning', message: 'Your page is not saved yet', detail: 'Save it, then restart Verso.' }); return; }
  restart();
}

// Files this window exported, so the "Open" in the notification can open them. Nothing else can be opened
// from the page: open-exported refuses any path that is not in here.
const exported = new Set();
const SAVE_TYPES = { '.html': ['HTML page', 'html'], '.verso': ['Verso source', 'verso'], '.docx': ['Word document', 'docx'], '.md': ['Markdown file', 'md'], '.zip': ['Zip file', 'zip'] };
ipcMain.handle('save-file', async (e, { filename, text }) => {
  const ext = path.extname(String(filename)).toLowerCase();
  const type = SAVE_TYPES[ext];
  // text: a string (HTML, .verso, .md) or bytes (Word, backup .zip, Markdown with its pictures .zip)
  if (!type || !(typeof text === 'string' || text instanceof Uint8Array)) return { ok: false };
  const base = path.basename(String(filename)).replace(/[/\\]/g, '-');
  const r = await askSave({ title: `Export as ${type[0]}`, defaultPath: path.join(app.getPath('documents'), base), filters: [{ name: type[0], extensions: [type[1]] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.writeFileSync(r.filePath, typeof text === 'string' ? text : Buffer.from(text));
  exported.add(r.filePath);
  return { ok: true, path: r.filePath };
});
// Opens with the file's usual program; a file nothing is set up to open (.verso) is shown in its folder.
ipcMain.handle('open-exported', async (e, file) => {
  if (!exported.has(file)) return 'not a file Verso exported';
  if (!fs.existsSync(file)) return 'the file is gone';
  if (process.env.VERSO_SAVE_TO) return '';    // tests: never launch programs on the real desktop
  const err = await shell.openPath(file);
  if (err) { shell.showItemInFolder(file); return ''; }
  return '';
});

ipcMain.handle('export-pdf', async (e, { name, html }) => {
  const r = await askSave({ title: 'Export as PDF', defaultPath: path.join(app.getPath('documents'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-pdf-'));
  const file = path.join(tmp, 'page.html');
  fs.writeFileSync(file, html);
  const pw = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, offscreen: true } });
  try {
    await pw.loadFile(file);
    const pdf = await pw.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
    fs.writeFileSync(r.filePath, pdf);
    exported.add(r.filePath);
    return { ok: true, path: r.filePath };
  } finally {
    pw.destroy();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

ipcMain.handle('export-site', async (e, { names, title, theme, types, colors }) => {
  const r = await askSave({ title: 'Export as a website: name the new folder', buttonLabel: 'Export',
    defaultPath: path.join(app.getPath('documents'), (title || 'Verso site').replace(/[/\\]/g, '-')) });
  if (r.canceled || !r.filePath) return { ok: false };
  const out = r.filePath;
  // Never write into a folder that holds anything but an earlier Verso export.
  if (fs.existsSync(out)) {
    const files = fs.readdirSync(out);
    const ours = files.includes('index.html') && fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes('<meta name="generator" content="Verso">');
    if (files.length && !ours) return { ok: false, error: 'That folder already has other files in it. Pick a new folder name.' };
  }
  const Verso = require(path.join(SHARED, 'verso.js'));
  const res = exportSite({ store, Verso, staticDir: SHARED, outDir: out, names, title, theme, types, colors, looks: ext.looks() });
  // Tests (VERSO_SAVE_TO) must not open a file manager on the real desktop.
  const index = path.join(out, 'index.html');
  exported.add(index);
  if (!process.env.VERSO_SAVE_TO) shell.showItemInFolder(index);
  return { ok: true, path: out, index, ...res };
});

// View menu: tick the text size and the shown bars; the menu bar itself can be hidden (Alt shows it for a moment).
ipcMain.on('view-state', (e, state) => {
  if (!state || !Array.isArray(state.bars)) return;
  view = state;
  setMenu();
  if (win && !win.isDestroyed()) {
    const hide = view.bars.some(b => b.id === 'menubar' && !b.shown);
    win.setAutoHideMenuBar(hide);
    win.setMenuBarVisibility(!hide);
  }
});

// The settings in Preferences that this process keeps (static/prefs.js); a missing one is not possible on this system.
const PREFS = {
  autostart: { get: () => autostart.isOn(), set: setAutostart, can: () => autostart.supported },
  updates: { get: () => upd.auto, set: setAutoUpdates },
  titlebar: { get: () => loadTitleBar() === 'system', set: setSystemTitleBar },
};
const prefs = () => Object.fromEntries(Object.entries(PREFS).filter(([, p]) => !p.can || p.can()).map(([id, p]) => [id, p.get()]));
ipcMain.handle('prefs', prefs);
ipcMain.handle('set-pref', async (e, id, on) => {
  const p = Object.hasOwn(PREFS, id) && PREFS[id];
  if (p && typeof on === 'boolean' && (!p.can || p.can())) await p.set(on);
  return prefs();                        // what counts now: the system may have refused
});

// the close handler listens with once(); these keep a stray reply harmless
ipcMain.on('flushed', () => {});
ipcMain.on('flush-asking', () => {});

// ---------------------------------------------------------------- the menu
function setMenu() {
  Menu.setApplicationMenu(buildMenu(id => send('cmd', id), view, {
    changeLibrary, checkUpdates: () => checkUpdates(true),
  }));
}

/** Ask the page to save what is typed. Resolves true once it says everything is saved; false when the save
 *  failed or the page did not answer within `ms`. */
function flushPage(ms = 4000) {
  return new Promise(resolve => {
    if (!win || win.isDestroyed()) return resolve(true);
    const asking = () => clearTimeout(t);   // the page asks "Save your changes?": wait for the answer
    const done = (e, ok) => { clearTimeout(t); ipcMain.removeListener('flushed', done); ipcMain.removeListener('flush-asking', asking); resolve(ok === true); };
    const t = setTimeout(() => done(null, false), ms);
    ipcMain.on('flushed', done);
    ipcMain.on('flush-asking', asking);
    send('flush');
  });
}
/** An error message as the start of a sentence. */
const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : 'Something went wrong');

// ----------------------------------------------------------- library folder
/** undefined = the standard folder (on Linux the Store then also carries over an old Plume library). */
const standardLibrary = () => (IS_WIN ? defaultLibrary(app.getPath('documents')) : undefined);
const standardPath = () => standardLibrary() || defaultLibrary();
const samePath = (a, b) => { const r = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }; return r(a) === r(b); };

/** The folder to open at start. A chosen folder that is gone - or empty, as the mount point of a drive that
 *  isn't plugged in is - is never quietly made into a new library: the user decides. false = they chose Quit. */
function libraryAtStart() {
  if (process.env.VERSO_DATA) return undefined;   // the Store reads it
  let dir = lib.savedLibrary(PROFILE);
  for (;;) {
    if (!dir) return standardLibrary();
    const problem = lib.pagesIn(dir) < 0 ? 'missing' : lib.usable(dir) ? 'locked' : '';
    if (!problem) return dir;
    const r = dialog.showMessageBoxSync({
      type: 'warning', title: 'Verso',
      message: problem === 'missing' ? 'Verso can’t find your library folder' : 'Verso can’t write in your library folder',
      detail: problem === 'missing'
        ? `${dir}\n\nIf it is on a drive that isn’t plugged in, plug it in and choose Try again.`
        : `${dir}\n\n${lib.usable(dir)} Check the drive is not read-only, then choose Try again.`,
      buttons: ['Try again', 'Choose another folder…', 'Use the standard folder', 'Quit'], defaultId: 0, cancelId: 3, noLink: true,
    });
    if (r === 1) {
      const picked = dialog.showOpenDialogSync({ title: 'Choose the folder that holds your notes', properties: ['openDirectory', 'createDirectory'] });
      const why = picked && picked[0] ? lib.usable(picked[0]) : 'none';
      if (why === 'none') continue;
      if (why) { dialog.showMessageBoxSync({ type: 'warning', title: 'Verso', message: 'Verso can’t use that folder', detail: why }); continue; }
      try {
        fs.mkdirSync(path.join(picked[0], 'docs'), { recursive: true });   // an empty folder becomes a new library
        lib.saveLibrary(PROFILE, picked[0]);
        dir = picked[0];
      } catch (e) { dialog.showMessageBoxSync({ type: 'warning', title: 'Verso', message: 'Verso can’t use that folder', detail: cap(e.message) }); }
    } else if (r === 2) {
      try { lib.saveLibrary(PROFILE, null); } catch { /* used for this start anyway */ }
      return standardLibrary();
    } else if (r === 3) return false;
  }
}

function restart() {
  saveBounds();
  if (aiHelper) aiHelper.stop();
  if (sync) sync.stop();
  watchers.forEach(w => w.close());
  app.releaseSingleInstanceLock();    // the new copy must not find this one still holding it
  // the Windows portable .exe runs from a temp folder that is gone once it quits: start the .exe itself
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE;
  app.relaunch(exe ? { execPath: exe, args: process.argv.slice(1) } : undefined);
  app.exit(0);
}

let changing = false;
/** File > Change library folder…: open a folder that has notes, or move these notes / start a new library there. */
async function changeLibrary() {
  if (changing || !win || win.isDestroyed()) return;
  if (process.env.VERSO_DATA) {
    return dialog.showMessageBox(win, { type: 'info', message: 'The library folder is set when Verso starts',
      detail: `Verso was started with VERSO_DATA=${process.env.VERSO_DATA}, which decides the folder. Start Verso without it to choose one here.` });
  }
  changing = true;
  try {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder for your notes', buttonLabel: 'Use this folder',
      defaultPath: path.dirname(store.dir), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return;
    const target = r.filePaths[0];
    const why = lib.checkTarget(store.dir, target);
    if (why) return dialog.showMessageBox(win, { type: 'warning', message: 'Verso can’t use that folder', detail: why });
    const pages = lib.libraryIn(target);
    const clash = pages < 0 ? lib.oursIn(target) : [];
    if (clash.length) {
      return dialog.showMessageBox(win, { type: 'warning', message: 'Verso can’t use that folder',
        detail: `It already has ${clash.join(', ')} in it, which are not Verso notes, and Verso would mix its own files in with them. Pick an empty folder, or make a new one.` });
    }
    // Ask your notes: a separately installed AI helper keeps the folder it was installed with
    const aiNote = aiShared && !samePath(target, standardPath())
      ? `\n\nAsk your notes (AI) will still read ${standardPath()}: the AI helper you installed on its own uses the folder it was installed with, not this one.` : '';
    let move = false;
    if (pages >= 0) {
      const a = await dialog.showMessageBox(win, { type: 'question', message: 'That folder already has Verso notes',
        detail: `It holds ${pages} ${pages === 1 ? 'page' : 'pages'}. Open it as your library?\n\nThe notes you have now stay where they are, in ${store.dir}. To go back to them, change the library folder again.${aiNote}`,
        buttons: ['Open it', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
      if (a.response !== 0) return;
    } else {
      const a = await dialog.showMessageBox(win, { type: 'question', message: 'Move your notes to this folder?',
        detail: `Move my notes there: your pages, folders, pictures, history, Bin and settings are copied to ${target}, checked, and Verso uses them from there. The old folder keeps them as a backup: delete it yourself once you are happy. (If you use Sync, this device's Sync moves along: the old folder would pair as a new device.)\n\nStart a new library there: Verso starts empty in that folder. Your notes stay in the old one, and you can switch back any time.${aiNote}`,
        buttons: ['Move my notes there', 'Start a new library there', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true });
      if (a.response === 2) return;
      move = a.response === 0;
    }
    win.setEnabled(false);        // no typing between the last save and the switch
    let copied = false, undoSync = null, paused = false;
    try {
      if (!(await flushPage())) throw new Error('the page you are writing is not saved yet (if the bar about another window or device shows, choose Keep mine or Use the other version first)');
      // From here to restart() nothing awaits: no save, scan or Sync message can run in between.
      if (move) {
        if (sync) { sync.pause(); paused = true; }
        const other = lib.syncRunningIn(store.dir);    // ours is paused: this is the other app (the web app)
        if (other) throw new Error(`the Verso ${other === 'web' ? 'web app' : 'app'} on this computer runs Sync for these notes right now. Stop it (or remove its Sync add-on), then try again`);
        lib.copyLibrary(store.dir, target);
        copied = true;
        undoSync = lib.retireSync(store.dir);
      } else if (pages < 0) {
        lib.makeLibrary(target);    // so the next start knows it as a library
      }
      lib.saveLibrary(PROFILE, samePath(target, standardPath()) ? null : target);
    } catch (e) {
      if (undoSync) { try { undoSync(); } catch (u) { console.error('sync folder:', u.message); } }
      if (copied) for (const n of lib.ENTRIES) fs.rmSync(path.join(target, n), { recursive: true, force: true });
      if (paused) sync.resume();
      win.setEnabled(true);
      return dialog.showMessageBox(win, { type: 'error', message: move ? 'Your notes were not moved' : 'The library folder was not changed',
        detail: `${cap(e.message)}. Nothing changed: Verso keeps using ${store.dir}.` });
    }
    restart();
  } finally { changing = false; }
}

// ------------------------------------------------------------------ updates
/** manual: from Help > Check for updates (says so either way); else the start-up check (speaks only for news). */
async function checkUpdates(manual) {
  let r;
  try { r = await updates.check({ current: app.getVersion(), fetch: (u, o) => net.fetch(u, o) }); } catch (e) {
    if (manual && win) dialog.showMessageBox(win, { type: 'warning', message: 'Verso could not check for updates', detail: `${cap(e.message)}.` });
    else console.error('update check:', e.message);
    return;
  }
  upd.last = Date.now();
  try { updates.saveSettings(PROFILE, upd); } catch { /* checked again next start */ }
  if (!win || win.isDestroyed()) return;
  if (r.status === 'newer') {
    const a = await dialog.showMessageBox(win, { type: 'info', message: `Verso ${r.latest} is out`,
      detail: `You have ${app.getVersion()}.${r.notes ? `\n\nWhat’s new:\n${r.notes}` : ''}\n\nDownload opens the release page in your browser.`,
      buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1, noLink: true });
    if (a.response === 0) shell.openExternal(r.url);
  } else if (manual) {
    dialog.showMessageBox(win, { type: 'info', message: 'You have the newest Verso',
      detail: r.status === 'none' ? `This is ${app.getVersion()}. No releases have been published yet.` : `This is ${app.getVersion()}, the newest version.` });
  }
}
function setAutoUpdates(on) {
  upd.auto = !!on;
  try { updates.saveSettings(PROFILE, upd); } catch (e) { console.error('updates.json:', e.message); }
  if (upd.auto && updates.dueAtStart(upd)) checkUpdates(false);
}

function setAutostart(on) {
  try { autostart.set(on); } catch (e) {
    dialog.showMessageBox(win, { type: 'warning', message: on ? 'Verso could not be set to start with the computer' : 'Verso could not be taken off the start-up list', detail: `${cap(e.message)}.` });
  }
}

// ------------------------------------------------------------------- boot
app.whenReady().then(() => {
  const dir = libraryAtStart();
  if (dir === false) return app.exit(0);
  upd = updates.loadSettings(PROFILE);
  try { autostart.repair(); } catch (e) { console.error('autostart:', e.message); }
  try { store = new Store(dir); } catch (e) {
    // e.g. the folder became read-only: say so, and use the standard folder this time (the choice is kept)
    if (!dir) throw e;
    dialog.showMessageBoxSync({ type: 'warning', title: 'Verso', message: 'Verso can’t open your library folder',
      detail: `${dir}\n\n${cap(e.message)}.\n\nVerso opens the standard folder this time. Change it back with File > Change library folder.` });
    store = new Store(standardLibrary());
  }
  ext = makeExtensions(EXT_DIR, store);
  const speech = makeVoice({ dir: store.dir, isInstalled: () => ext.isInstalled('voice') });
  const voice = Object.assign(req => speech.handle(req), { clear: speech.clear });
  sync = makeSyncHost({ dir: store.dir, isInstalled: () => ext.isInstalled('sync') });
  sync.ensure();
  // What a page may use of this computer: Verso itself the clipboard, and the microphone (never the camera) and staying awake while the
  // Voice add-on is there; a video in a page the full screen. Everything else is refused, also for web pages shown inside a page.
  const mayUse = (what, url, sound) => {
    if (what === 'fullscreen') return true;
    if (!String(url).startsWith('verso://app/')) return false;
    return what === 'clipboard-read' || what === 'clipboard-sanitized-write' || (ext.isInstalled('voice') && ((what === 'media' && sound) || what === 'screen-wake-lock'));
  };
  session.defaultSession.setPermissionRequestHandler((wc, what, done, d) => done(mayUse(what, d.requestingUrl, d.mediaTypes?.length === 1 && d.mediaTypes[0] === 'audio')));
  session.defaultSession.setPermissionCheckHandler((wc, what, origin, d) => mayUse(what, `${origin.replace(/\/$/, '')}/`, d.mediaType === 'audio'));
  protocol.handle('verso', makeHandler({ staticDirs: STATIC_DIRS, api: makeApi(store, ext, sync.moved), store, ext, sync, voice }));
  setMenu();
  createWindow();
  watchLibrary();
  // The AI helper starts alongside the window; the page shows the AI button once it answers.
  startHelper({
    dir: helperDir(process.resourcesPath), library: store.dir,
    logFile: path.join(app.getPath('userData'), 'ai-helper.log'),
    onReady: () => send('ai-ready'),   // a page that loads later finds it by itself (extensions/ai/ai.js)
    onShared: () => { aiShared = true; },
  }).then(h => { aiHelper = h; }, e => console.error('AI helper:', e.message));
  // the Bin may clear itself (Preferences, off until chosen): a minute after the start, then every hour
  const clearBin = () => { try { if (store.clearOldBin()) send('lib-changed'); } catch (e) { console.error('bin:', e.message); } };
  setTimeout(clearBin, 60000).unref();
  setInterval(clearBin, 3600000).unref();
  // the start-up update check: only when the user turned it on, at most once a day, never in tests
  if (updates.dueAtStart(upd) && !process.env.VERSO_SAVE_TO) setTimeout(() => checkUpdates(false), 8000).unref();
});
app.on('window-all-closed', () => { watchers.forEach(w => w.close()); app.quit(); });
app.on('will-quit', () => { if (aiHelper) aiHelper.stop(); if (sync) sync.stop(); });
