'use strict';
// The only bridge between the page and the main process: a handful of named calls, no Node access.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('info'),
  showLibrary: () => ipcRenderer.invoke('show-library'),
  exportPdf: (name, html) => ipcRenderer.invoke('export-pdf', { name, html }),
  exportSite: opts => ipcRenderer.invoke('export-site', opts),
  saveFile: (filename, text) => ipcRenderer.invoke('save-file', { filename, text }),   // HTML / .verso export
  openExported: file => ipcRenderer.invoke('open-exported', file),   // '' when it opened, else the error
  setViewState: state => ipcRenderer.send('view-state', state),   // View menu ticks + menu bar shown/hidden
  prefs: () => ipcRenderer.invoke('prefs'),   // Preferences: { autostart, updates, titlebar }, only what this system can do
  setPref: (id, on) => ipcRenderer.invoke('set-pref', id, on),
  onCommand: fn => ipcRenderer.on('cmd', (e, id) => fn(id)),
  onLibraryChanged: fn => ipcRenderer.on('lib-changed', () => fn()),
  // the bundled AI helper is up (it starts with the window, so it can be a moment behind the page)
  onAiReady: fn => ipcRenderer.on('ai-ready', () => fn()),
  // the window is closing (or the library moving): save, then say whether everything is saved (main waits up to 4 s,
  // or as long as the page asks "Save your changes?" after flushAsking). 'cancel' = the user chose to stay.
  onFlush: fn => ipcRenderer.on('flush', async () => {
    let ok = false;
    try { const r = await fn(); ok = r === 'cancel' ? 'cancel' : r !== false; } finally { ipcRenderer.send('flushed', ok); }
  }),
  flushAsking: () => ipcRenderer.send('flush-asking'),
  // The menus, drawn by the page (desktop-titlebar.js, desktop.js): what is in them, and which item was picked
  menuItems: () => ipcRenderer.invoke('menu-items'),
  pickMenu: (which, at, label) => ipcRenderer.send('menu-pick', which, at, label),   // which: 'app' | 'text'
  onTextMenu: fn => ipcRenderer.on('text-menu', (e, items, x, y) => fn(items, x, y)),
  // Verso's own title bar (main.js TITLEBAR): menus in the title bar, the window buttons drawn by Electron
  titleBar: process.argv.includes('--verso-titlebar'),
  setTitleBarColors: (color, symbolColor) => ipcRenderer.send('titlebar-colors', color, symbolColor),
});
