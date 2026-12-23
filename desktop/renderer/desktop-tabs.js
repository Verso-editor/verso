/* Verso desktop - tabs: every page you open gets a tab; they come back when the app starts again.
 * Click to switch, middle-click or × to close, drag to reorder, Ctrl+Tab / Ctrl+Shift+Tab to cycle,
 * Ctrl+W closes, Ctrl+Shift+T reopens. The open page's tab is the shared editor's own index tab (#docTab, with the
 * page name in it: double-click or F2 renames); the others stand behind it. The strip also holds the buttons for the desktop features. */
(() => {
  'use strict';
  const { P, $, el, command, run, commands } = window.Desktop;
  const KEY = 'verso.desktop.tabs';
  const t = { tabs: [], active: null, closed: [] };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(s.tabs)) t.tabs = s.tabs.filter(x => typeof x === 'string'); } catch { /* fresh */ }
  const persist = () => localStorage.setItem(KEY, JSON.stringify({ tabs: t.tabs, active: t.active }));
  const label = n => (n === P.GUIDE ? 'Verso guide' : n);

  const strip = $('tabRow'), docTab = $('docTab'), docName = $('docName');
  strip.classList.add('dt-strip');
  const list = el('div', { className: 'dt-tabs', role: 'tablist', id: 'dtTabs' });
  const newBtn = el('button', { className: 'dt-new', textContent: '+', onclick: () => run('new-page') });
  const tools = el('div', { className: 'dt-tools' });
  list.append(docTab);
  strip.prepend(list, newBtn);
  list.addEventListener('scroll', P.joinPanes, { passive: true });
  new ResizeObserver(P.joinPanes).observe(list);
  // Verso's own title bar holds the tool buttons (desktop-titlebar.js); with the system's they end the tab row
  if (window.Desktop.placeTools) window.Desktop.placeTools(tools);
  else strip.append(tools);
  // Renaming happens in the tab itself. Until then the name lets the mouse through, so the tab can be dragged.
  docTab.ondblclick = e => { if (!e.target.closest('.dt-x')) P.startRename(); };
  docName.addEventListener('focus', () => { docTab.draggable = false; docTab.classList.add('naming'); });
  docName.addEventListener('blur', () => { docTab.draggable = true; docTab.classList.remove('naming'); });
  const docX = el('button', { className: 'dt-x', title: 'Close tab (Ctrl+W)', textContent: '×' });
  docTab.append(docX);

  newBtn.dataset.tip = 'New note (Ctrl+N)'; newBtn.ariaLabel = 'New note';
  /** A tool button's description ends in its shortcut of now. */
  function toolTip(b) { const c = commands.get(b.dataset.cmd), k = VersoKeys.keys(c.id); b.dataset.tip = c.label.replace(/…$/, '') + (k ? ` (${VersoKeys.pretty(k)})` : ''); }
  addEventListener('verso:keys', () => { tools.querySelectorAll('.dt-tool').forEach(toolTip); render(); });
  /** Buttons for the desktop features (filled in by the other files through Desktop.tool). */
  function tool(id, icon) {
    const c = commands.get(id);
    const b = el('button', { className: 'ib dt-tool', onclick: () => run(id) });
    VersoIcons.set(b, icon, c.label.replace(/…$/, ''));
    b.dataset.cmd = id;
    toolTip(b);
    tools.append(b);
    return b;
  }

  function render() {
    docX.title = VersoKeys.text('Close tab (Ctrl+W)');
    // The open page's tab stays where it is in the document (moving it would end a rename): the others go around it.
    const at = t.tabs.indexOf(t.active);
    docTab.hidden = at < 0;
    const made = t.tabs.map((n, i) => {
      const on = n === t.active;
      const dirty = on && n !== P.GUIDE && P.src.value !== P.state.saved;
      const tab = on ? docTab : el('div');
      tab.className = 'dt-tab' + (on ? ' page-tab on' : '') + (dirty ? ' dirty' : '') + (n === P.GUIDE ? ' guide' : '') + (on && document.activeElement === docName ? ' naming' : '');
      Object.assign(tab, { role: 'tab', title: label(n), draggable: !tab.classList.contains('naming') });
      tab.setAttribute('aria-selected', on);
      if (!on) tab.append(el('span', { className: 'dt-tab-name', textContent: label(n) }), el('button', { className: 'dt-x', title: VersoKeys.text('Close tab (Ctrl+W)'), textContent: '×' }));
      tab.querySelector('.dt-x').onclick = e => { e.stopPropagation(); close(i); };
      tab.onclick = () => activate(n);
      // (in the name box, while renaming, the mouse belongs to the text: middle-click pastes, right-click is the text menu)
      tab.onauxclick = e => { if (e.button === 1 && e.target !== docName) { e.preventDefault(); close(i); } };
      tab.oncontextmenu = e => e.target === docName || P.contextMenu(e, () => [
        { label: 'Close tab', keys: n === t.active ? 'Ctrl+W' : '', run: () => close(t.tabs.indexOf(n)) },
        { label: 'Close the other tabs', disabled: t.tabs.length < 2, run: () => { t.tabs = [n]; activate(n); persist(); render(); } },
        { label: 'Close the tabs to the right', disabled: t.tabs.indexOf(n) === t.tabs.length - 1, run: () => {
          t.tabs = t.tabs.slice(0, t.tabs.indexOf(n) + 1);
          if (!t.tabs.includes(t.active)) activate(n);
          persist(); render();
        } },
        { label: 'Reopen the last closed tab', keys: 'Ctrl+Shift+T', disabled: !t.closed.length, run: () => run('reopen-tab') },
      ]);
      tab.ondragstart = e => { e.dataTransfer.setData('text/x-verso-tab', String(i)); e.dataTransfer.effectAllowed = 'move'; };
      tab.ondragover = e => { if (e.dataTransfer.types.includes('text/x-verso-tab')) { e.preventDefault(); tab.classList.add('drop'); } };
      tab.ondragleave = () => tab.classList.remove('drop');
      tab.ondrop = e => {
        e.preventDefault(); tab.classList.remove('drop');
        const from = +e.dataTransfer.getData('text/x-verso-tab');
        if (Number.isNaN(from) || from === i) return;
        const [moved] = t.tabs.splice(from, 1);
        t.tabs.splice(i, 0, moved);
        persist(); render();
      };
      return tab;
    });
    for (const old of [...list.children]) if (old !== docTab) old.remove();
    if (at < 0) list.append(...made);
    else { docTab.before(...made.slice(0, at)); docTab.after(...made.slice(at + 1)); }
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    P.joinPanes();
  }

  // Tab actions run one after another: a quick Ctrl+W then Ctrl+Shift+T must not see a half-finished switch.
  t.queue = Promise.resolve();
  const serial = fn => (...args) => (t.queue = t.queue.then(() => fn(...args)).catch(e => P.toast(e.message)));
  async function show(n) {
    if (n === P.state.current) return;
    if (n === P.GUIDE) await P.openGuide(); else await P.openDoc(n);
  }
  const activate = serial(show);

  const close = serial(async i => {
    const n = t.tabs[i];
    if (n === undefined) return;
    if (n === P.state.current && !(await P.leavePage())) return;   // saving by hand: Save / Don't save / Cancel
    t.tabs.splice(i, 1);
    t.closed.push(n); if (t.closed.length > 30) t.closed.shift();
    if (n === t.active) {
      const next = t.tabs[Math.min(i, t.tabs.length - 1)];
      if (next !== undefined) await show(next);
      else { t.active = null; await P.openGuide(); }
    }
    persist(); render();
  });

  // The editor opened a page (from the sidebar, a link, search, the guide button…): give it a tab.
  addEventListener('verso:doc', e => {
    const n = e.detail.name;
    if (!t.booted) {     // first page of the session: the page list is loaded now, drop tabs of deleted pages
      t.booted = true;
      const live = new Set(P.state.docs.map(d => d.name));
      t.tabs = t.tabs.filter(x => x === P.GUIDE || live.has(x));
    }
    if (!t.tabs.includes(n)) {
      const at = t.tabs.indexOf(t.active);
      t.tabs.splice(at < 0 ? t.tabs.length : at + 1, 0, n);
    }
    t.active = n; persist(); render();
  });
  addEventListener('verso:rename', e => {
    t.tabs = t.tabs.map(n => (n === e.detail.from ? e.detail.to : n));
    t.closed = t.closed.map(n => (n === e.detail.from ? e.detail.to : n));
    if (t.active === e.detail.from) t.active = e.detail.to;
    persist(); render();
  });
  // Pages deleted (here, in the web app or on disk) lose their tabs.
  function prune() {
    const live = new Set(P.state.docs.map(d => d.name));
    const keep = t.tabs.filter(n => n === P.GUIDE || live.has(n) || n === P.state.current || P.state.renaming.has(n));
    if (keep.length !== t.tabs.length) { t.tabs = keep; persist(); render(); }
  }
  addEventListener('verso:library', prune);
  new MutationObserver(prune).observe($('docList'), { childList: true });
  P.src.addEventListener('input', () => list.querySelector('.on')?.classList.toggle('dirty', P.state.current !== P.GUIDE && P.src.value !== P.state.saved));
  new MutationObserver(render).observe($('status'), { childList: true, characterData: true, subtree: true });

  const step = d => {
    if (t.tabs.length < 2) return;
    const i = t.tabs.indexOf(t.active);
    activate(t.tabs[(i + d + t.tabs.length) % t.tabs.length]);
  };
  command('close-tab', 'Close tab', 'Ctrl+W', () => close(t.tabs.indexOf(t.active)), 'Tabs');
  command('next-tab', 'Next tab', 'Ctrl+Tab', () => step(1), 'Tabs');
  command('prev-tab', 'Previous tab', 'Ctrl+Shift+Tab', () => step(-1), 'Tabs');
  command('reopen-tab', 'Reopen the last closed tab', 'Ctrl+Shift+T', () => {
    const live = new Set(P.state.docs.map(d => d.name));
    while (t.closed.length) { const n = t.closed.pop(); if (n === P.GUIDE || live.has(n)) { activate(n); return; } }
    P.toast('No closed tabs to reopen');
  }, 'Tabs');
  command('close-others', 'Close the other tabs', '', () => { t.tabs = t.tabs.filter(n => n === t.active); persist(); render(); }, 'Tabs');
  VersoKeys.add('tabs', { label: 'Go to a tab', shown: 'Alt+1 to Alt+9', group: 'Tabs', fixed: true });
  for (let k = 1; k <= 9; k++) command(`tab-${k}`, `Go to tab ${k}`, `Alt+${k}`, () => { const n = k === 9 ? t.tabs[t.tabs.length - 1] : t.tabs[k - 1]; if (n !== undefined) activate(n); }, 'Tabs');

  // Start-up: the shared editor opens the last page by itself (verso:doc above restores the rest).
  if (P.state.current) window.dispatchEvent(new CustomEvent('verso:doc', { detail: { name: P.state.current } }));
  render();

  window.Desktop.tool = tool;
  window.Desktop.tabs = t;
})();
