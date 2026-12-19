'use strict';
/*
 * Verso desktop - Electron main process.
 * The editor is the same one the web app uses (static/), served on verso://app/ with the API
 * answered in-process (api.js), plus a desktop layer (renderer/desktop.js).
 * Library: $VERSO_DATA or ~/Appdata/verso (shared with the web app). App state: $VERSO_PROFILE or
 * ~/Appdata/verso-desktop (window size, spelling dictionary, the editor's saved settings).
 * On Windows: library in Documents\Verso, app state in %APPDATA%\Verso (Electron's usual place).
 */
const { app, BrowserWindow, protocol, Menu, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, defaultLibrary } = require('./store');
const { makeApi } = require('./api');
const { makeHandler } = require('./protocol');
const { exportSite } = require('./site');
const { makeExtensions } = require('./extensions');
const { buildMenu, contextMenu } = require('./menu');
const { startHelper, helperDir } = require('./ai-helper');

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
let store, ext, win = null, watchers = [], aiHelper = null;
let view = { textSize: 'medium', bars: [] };   // the page's View state (preload setViewState)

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

function send(channel, ...args) { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); }

function createWindow() {
  const b = loadBounds();
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || 1360, height: b.height || 860, minWidth: 560, minHeight: 400,
    title: 'Verso', backgroundColor: '#f6f3ec', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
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
  wc.on('context-menu', (e, params) => contextMenu(wc, params, id => send('cmd', id), view));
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
    ipcMain.once('flushed', () => { clearTimeout(t); done(); });
    send('flush');
  });
  win.on('closed', () => { win = null; });
}

// ------------------------------------------------------------ live reload
// Changes made outside this window (the web app, a sync tool, an editor) show up straight away.
function watchLibrary() {
  let t = 0;
  const changed = (ev, file) => {
    if (file && (file.endsWith('.tmp') || file === 'index.json')) return;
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
      if (n.endsWith('.tmp') || n === 'index.json') continue;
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

// Files this window exported, so the "Open" in the notification can open them. Nothing else can be opened
// from the page: open-exported refuses any path that is not in here.
const exported = new Set();
const SAVE_TYPES = { '.html': ['HTML page', 'html'], '.verso': ['Verso source', 'verso'], '.docx': ['Word document', 'docx'], '.zip': ['Verso backup', 'zip'] };
ipcMain.handle('save-file', async (e, { filename, text }) => {
  const ext = path.extname(String(filename)).toLowerCase();
  const type = SAVE_TYPES[ext];
  // text: a string (HTML, .verso) or bytes (Word, backup .zip)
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

ipcMain.handle('export-site', async (e, { names, title, theme, types }) => {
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
  const res = exportSite({ store, Verso, staticDir: SHARED, outDir: out, names, title, theme, types, looks: ext.looks() });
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
  Menu.setApplicationMenu(buildMenu(id => send('cmd', id), view));
  if (win && !win.isDestroyed()) {
    const hide = view.bars.some(b => b.id === 'menubar' && !b.shown);
    win.setAutoHideMenuBar(hide);
    win.setMenuBarVisibility(!hide);
  }
});

ipcMain.on('flushed', () => {});   // the close handler listens with once(); this keeps a stray reply harmless

// ------------------------------------------------------------------- boot
app.whenReady().then(() => {
  store = new Store(process.env.VERSO_DATA ? undefined : IS_WIN ? defaultLibrary(app.getPath('documents')) : undefined);
  ext = makeExtensions(EXT_DIR, store);
  protocol.handle('verso', makeHandler({ staticDirs: STATIC_DIRS, api: makeApi(store, ext), store, ext }));
  Menu.setApplicationMenu(buildMenu(id => send('cmd', id)));
  createWindow();
  watchLibrary();
  // The AI helper starts alongside the window; the page shows the AI button once it answers.
  startHelper({
    dir: helperDir(process.resourcesPath), library: store.dir,
    logFile: path.join(app.getPath('userData'), 'ai-helper.log'),
    onReady: () => send('ai-ready'),   // a page that loads later finds it by itself (extensions/ai/ai.js)
  }).then(h => { aiHelper = h; }, e => console.error('AI helper:', e.message));
});
app.on('window-all-closed', () => { watchers.forEach(w => w.close()); app.quit(); });
app.on('will-quit', () => { if (aiHelper) aiHelper.stop(); });
