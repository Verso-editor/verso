/* Verso desktop - its own title bar (main.js TITLEBAR, on unless Preferences > Use the system title bar is ticked).
 * It holds the app menus (File, Edit, View…: what main.js has in them, drawn like Verso's other menus; Extensions opens
 * its window at once), a free area to drag the window by, and the tool buttons (desktop-tabs.js). Electron draws the
 * minimise / maximise / close buttons on the right in the look's colours. The tabs sit on the page itself.
 * Hiding the menus (View > Show) leaves one ☰ button with every menu in it.
 * Alt+letter opens a menu. */
(() => {
  'use strict';
  if (!window.desktop?.titleBar) return;
  const { $, el, run, menuItems } = window.Desktop, { wire } = window.VersoApp.menuBar;
  const root = document.documentElement;
  root.classList.add('dt-titlebar');

  const bar = el('div', { className: 'dt-title', id: 'dtTitle' });
  const menus = el('div', { className: 'dt-menus', role: 'menubar' });
  const all = el('button', { className: 'dt-menu dt-menu-all', textContent: '☰', title: 'Menu (File, Edit, View…)', ariaLabel: 'Menu' });
  bar.append(el('span', { className: 'dt-title-icon', ariaHidden: 'true' }), all, menus,
    el('span', { className: 'dt-title-name', id: 'dtTitleName' }));
  document.body.prepend(bar);

  // asked for at each opening: the ticks change
  const items = async () => menuItems('app', await desktop.menuItems()).map(m => ({ ...m, label: m.label.replace('&', '') }));
  // Extensions has one thing in it: no menu
  const opensAtOnce = label => label === 'Extensions';
  wire(all, async () => (await items()).map(m => (opensAtOnce(m.label) ? { label: m.label, run: () => run('store') } : m)));
  const keys = new Map();   // Alt+F -> File …
  desktop.menuItems().then(list => {
    menus.replaceChildren(...list.map(({ label: raw }, i) => {      // 'E&xtensions': & marks the letter for Alt
      const label = raw.replace('&', ''), key = raw[raw.indexOf('&') + 1].toLowerCase();
      const b = el('button', { className: 'dt-menu', textContent: label, role: 'menuitem' });
      if (opensAtOnce(label)) b.onclick = () => run('store'); else wire(b, async () => (await items())[i].sub);
      keys.set(key, b);
      VersoKeys.reserve(`Alt+${key.toUpperCase()}`, `opens the menu ${label}`);
      return b;
    }));
  });
  // The part you drag the window by swallows clicks: while a menu is open it does not, so a click there closes the menu.
  const ctx = $('ctxMenu');
  new MutationObserver(() => bar.classList.toggle('menu-open', !ctx.hidden)).observe(ctx, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('keydown', e => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    const b = keys.get(e.key.toLowerCase());
    if (!b) return;
    e.preventDefault();
    if (opensAtOnce(b.textContent)) b.click(); else b.openMenu(true, b.offsetParent ? b : all);   // hidden menus open under the ☰
  }, true);

  // Ctrl+Q here too: with no native menu bar the menu's own shortcut may not reach it. Closing the window runs
  // the usual save-before-closing (main.js), and the app quits with its last window.
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'q') { e.preventDefault(); window.close(); }
  }, true);

  // The page name in the free area; only seen when the tabs are hidden (desktop.css).
  const name = $('dtTitleName');
  new MutationObserver(() => { name.textContent = document.title; }).observe(document.querySelector('title'), { childList: true, characterData: true, subtree: true });
  name.textContent = document.title;

  // Keep clear of the window buttons: the overlay says where the free title bar area ends.
  const wco = navigator.windowControlsOverlay;
  function fit() {
    const r = wco?.visible ? wco.getTitlebarAreaRect() : null;
    bar.style.paddingRight = r && r.width ? Math.max(0, innerWidth - r.right) + 'px' : '';
  }
  wco?.addEventListener('geometrychange', fit);
  addEventListener('resize', fit);
  fit();

  // The window buttons take the title bar's colours (every look, light and dark).
  const hex = c => {
    const m = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
    return m ? '#' + m.slice(1, 4).map(v => Math.round(+v).toString(16).padStart(2, '0')).join('') : null;
  };
  let last = '';
  function colours() {
    const cs = getComputedStyle(bar), bg = hex(cs.backgroundColor), fg = hex(cs.color);
    if (bg && fg && bg + fg !== last) { last = bg + fg; desktop.setTitleBarColors(bg, fg); }
  }
  new MutationObserver(() => requestAnimationFrame(colours)).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-dark', 'data-type', 'class'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => requestAnimationFrame(colours));
  addEventListener('verso:theme', () => requestAnimationFrame(colours));
  requestAnimationFrame(colours);
  setTimeout(colours, 500);   // add-on looks load their CSS a moment later

  /** desktop-tabs.js: the tool buttons go at the end of the title bar. */
  window.Desktop.placeTools = tools => bar.append(tools);
})();
