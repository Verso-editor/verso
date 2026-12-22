/* Verso on a phone: the web app's editor with a phone layout (mobile.css), in the spirit of a notes app on a
 * phone. html.phone is set by theme-boot.js; this file adds the phone's own buttons and gestures:
 *   top bar     ☰ pages · page name · Write/Read · ⋯ menu (Find, Insert, Rename, History, Look, Export…)
 *   bottom bar  back · forward · search pages · new page; while typing: formatting buttons above the keyboard
 *   page list   a drawer from the left: ☰, or swipe right; swipe left or tap outside to close
 *   back        the phone's back button/gesture closes a menu or the drawer first, then goes to the last page
 * It only calls the editor's own functions (window.VersoApp), so the phone writes and saves exactly like
 * the computer. Never in the desktop app. */
(() => {
  'use strict';
  const P = window.VersoApp;
  if (!P || location.protocol === 'verso:') return;
  const $ = id => document.getElementById(id);
  const root = document.documentElement, main = $('main'), src = P.src;
  const phone = window.matchMedia(window.VersoPhoneQuery || '(max-width: 700px)');
  const isPhone = () => root.classList.contains('phone');
  const isRead = () => main.classList.contains('view-read');

  // ------------------------------------------------------------- icons
  // Simple line icons drawn here (24 × 24, stroke = the text colour), so they follow every look.
  const ICONS = {
    pencil: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    book: 'M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3zM21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    back: 'M15 18l-6-6 6-6', forward: 'M9 18l6-6-6-6',
    search: 'M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM20 20l-4.3-4.3',
    plus: 'M12 5v14M5 12h14',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    page: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
    list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
    check: 'M4 4h16v16H4zM8 12l3 3 5-6',
    note: 'M4 5h16v11H9l-5 4z',
    table: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14M15 5v14',
    picture: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
    indent: 'M4 6h16M11 12h9M4 18h16M4 9l3 3-3 3', outdent: 'M4 6h16M11 12h9M4 18h16M7 9l-3 3 3 3',
    undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3', redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
    insert: 'M4 4h16v16H4zM12 8v8M8 12h8',
    find: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zM18 18l-3.5-3.5M14 20h6',
    rename: 'M4 20h4L19 9l-4-4L4 16zM14 20h6',
    history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
    lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
    save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7',
    share: 'M12 3v12M7 8l5-5 5 5M5 13v7h14v-7',
    look: 'M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.4-1.2-1.6-1.2-2.9 0-1 .8-1.5 1.8-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 11h.01M10 7.5h.01M15 7.5h.01',
    view: 'M4 7V5h16v2M9 19h6M12 5v14',
    export: 'M12 15V3M7 10l5 5 5-5M4 15v5h16v-5',
    extensions: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7',
    help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
    install: 'M7 3h10v18H7zM12 7v7M9.5 11.5L12 14l2.5-2.5M10.5 18h3',
    import: 'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5M4 3h4',
    backup: 'M4 7h16v13H4zM4 7l2-4h12l2 4M10 12h4',
  };
  const NS = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', ICONS[name]);
    if (name === 'more') path.setAttribute('stroke-width', '3');
    svg.append(path);
    return svg;
  }
  /** A round phone button with an icon (or a text label) and a spoken name. */
  function btn(iconName, label, run, cls = '') {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'phone-btn ' + cls; b.setAttribute('aria-label', label); b.title = label;
    if (ICONS[iconName]) b.append(icon(iconName)); else b.innerHTML = iconName;   // text labels are fixed strings in this file
    if (run) b.addEventListener('click', run);
    return b;
  }

  // ------------------------------------------------------------- top bar
  const top = document.querySelector('.topbar');
  const modeBtn = btn('pencil', 'Write', () => { setMode(isRead() ? 'write' : 'read', { remember: true }); }, 'phone-only');
  const moreBtn = btn('more', 'More', e => { e.stopPropagation(); toggleMore(); });
  moreBtn.setAttribute('aria-haspopup', 'true');
  const moreMenu = Object.assign(document.createElement('div'), { className: 'menu phone-menu', id: 'phoneMenu', hidden: true });
  moreMenu.setAttribute('role', 'menu');
  const moreWrap = Object.assign(document.createElement('div'), { className: 'menu-wrap phone-more phone-only' });
  moreWrap.append(moreBtn, moreMenu);
  top.append(modeBtn, moreWrap);

  const phoneView = () => (localStorage.getItem('verso.phoneView') === 'write' ? 'write' : 'read');   // Read first: no keyboard in the way
  /** Write or Read. Only the button changes the phone's remembered choice: pages open in it, new pages in Write. */
  function setMode(v, { remember = false, keyboard = false } = {}) {
    P.setView(v);
    if (remember) localStorage.setItem('verso.phoneView', v);
    if (v === 'write' && !keyboard) src.blur();   // tap where you want to type; the keyboard stays down until then
    syncMode();
  }
  function syncMode() {
    const read = isRead();
    modeBtn.replaceChildren(icon(read ? 'pencil' : 'book'));
    modeBtn.setAttribute('aria-label', read ? 'Write: change this page' : 'Read: see the finished page');
    modeBtn.title = modeBtn.getAttribute('aria-label');
  }
  new MutationObserver(syncMode).observe(main, { attributes: true, attributeFilter: ['class'] });

  // the ⋯ menu: built on each opening, so Lock/Unlock and Share show only when the page has them
  function toggleMore(open = moreMenu.hidden) {
    document.querySelectorAll('.menu').forEach(m => { if (m !== moreMenu) m.hidden = true; });
    moreMenu.hidden = !open;
    if (!open) return;
    const items = [
      !$('saveBtn').hidden && ['save', 'Save', () => P.saveNow()],   // only when saving automatically is off
      ['find', 'Find in this page', () => P.openFind(false)],
      ['insert', 'Insert a block…', () => P.openPalette()],
      '-',
      !$('renameBtn').hidden && ['rename', 'Rename this page', () => P.startRename()],
      !$('historyBtn').hidden && ['history', 'History', () => $('historyBtn').click()],
      !$('lockBtn').hidden && ['lock', $('lockBtn').textContent.trim() || 'Lock', () => $('lockBtn').click()],
      !$('shareBtn').hidden && ['share', 'Share', () => $('shareBtn').click()],
      '-',
      ['look', 'Look, text size and saving', () => $('viewBtn').click()],
      ['export', 'Export', () => $('exportBtn').click()],
      !$('storeBtn').hidden && ['extensions', 'Extensions', () => $('storeBtn').click()],
      '-',
      ['import', 'Import notes…', () => $('importBtn').click()],
      ['backup', 'Backup…', () => $('backupBtn').click()],
      installItem(),
      ['help', 'How to write in Verso', () => P.openGuide()],
    ].filter(Boolean);
    moreMenu.replaceChildren(...items.map(it => {
      if (it === '-') return document.createElement('hr');
      const [ic, label, run] = it, b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem');
      b.append(icon(ic), label);
      // let this click finish first: the menus it opens listen for clicks outside themselves
      b.onclick = () => { moreMenu.hidden = true; setTimeout(run); };
      return b;
    }).filter((n, i, a) => !(n.tagName === 'HR' && (i === 0 || a[i - 1].tagName === 'HR' || i === a.length - 1))));
  }
  function installItem() {
    if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return null;   // already an app
    if (installPrompt) return ['install', 'Add Verso to the home screen', async () => { installPrompt.prompt(); installPrompt = null; }];
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
      return ['install', 'Add Verso to the home screen', () => P.toast('Tap the Share button at the bottom of Safari, then “Add to Home Screen”.', 8000)];
    }
    return null;
  }
  let installPrompt = null;             // Chrome/Edge/Samsung offer it themselves; keep it for the ⋯ menu
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; });

  // ------------------------------------------------------------- bottom bar
  const fmt = (wrap, snippet) => () => { if (wrap) P.wrapSelection(wrap); else P.runSnippet(snippet); };
  const exec = cmd => () => { src.focus(); document.execCommand(cmd); };
  const backBtn = btn('back', 'Back', () => history.back());
  const fwdBtn = btn('forward', 'Forward', () => history.forward());
  const nav = Object.assign(document.createElement('div'), { className: 'phone-nav' });
  nav.append(backBtn, fwdBtn, btn('search', 'Search pages', openSearch), btn('plus', 'New page', () => $('newDoc').click()));
  const strip = Object.assign(document.createElement('div'), { className: 'phone-fmt', role: 'toolbar' });
  strip.setAttribute('aria-label', 'Formatting');
  strip.append(
    btn('B', 'Bold', fmt('*')), btn('<i>I</i>', 'Italic', fmt('/')), btn('H', 'Heading', fmt(null, 'h1')),
    btn('list', 'List', fmt(null, 'list')), btn('check', 'Checklist', fmt(null, 'check')),
    btn('indent', 'Indent (move in under the line above)', () => P.indentLines(false)),
    btn('outdent', 'Outdent', () => P.indentLines(true)),
    btn('link', 'Link', fmt(null, 'link')), btn('page', 'Link to another page', fmt(null, 'doclink')),
    btn('note', 'Note box', fmt(null, 'note')), btn('table', 'Table', fmt(null, 'table')),
    btn('picture', 'Picture', fmt(null, 'upload')), btn('insert', 'Insert a block…', () => P.openPalette()),
    btn('undo', 'Undo', exec('undo')), btn('redo', 'Redo', exec('redo')));
  const done = btn('Done', 'Done: put the keyboard away', () => src.blur(), 'fmt-done');   // outside the row: always in reach
  const bar = Object.assign(document.createElement('nav'), { className: 'phone-bar' });
  bar.setAttribute('aria-label', 'Phone bar');
  bar.append(nav, strip, done);
  // keep the text box focused (and the keyboard up) when a formatting button is pressed
  bar.addEventListener('mousedown', e => { if (e.target.closest('.phone-fmt button, .fmt-done')) e.preventDefault(); });
  document.body.insertBefore(bar, main.nextSibling);
  src.addEventListener('focus', () => root.classList.add('phone-typing'));
  src.addEventListener('blur', () => root.classList.remove('phone-typing'));

  /** Search box for page names (like the desktop app's quick open); Enter on no match makes the page. */
  function openSearch() {
    const { open, rank } = window.VersoPicker;
    open({ title: 'Go to a page', placeholder: 'Type part of a page name', source: q => {
      const out = rank(q, P.state.docs, d => d.name).map(({ x, at }) => ({ label: x.name, at, detail: x.group, run: () => P.openDoc(x.name) }));
      if (q.trim()) {
        out.push({ label: `Search inside pages for “${q}”`, detail: 'words', run: () => searchInside(q) });
        if (!P.state.docs.some(d => d.name.toLowerCase() === q.trim().toLowerCase())) {
          out.push({ label: `New page “${q.trim()}”`, detail: 'new', run: () => P.newDoc(q.trim()) });
        }
      }
      return out;
    } });
  }
  function searchInside(q) {
    const box = $('search');
    box.value = q;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    setDrawer(true);
  }

  // ------------------------------------------------------------- page list drawer
  const scrim = Object.assign(document.createElement('div'), { className: 'phone-scrim' });
  document.body.append(scrim);
  const side = $('sidebar');
  // pack the buttons under the list into two small grids on a phone (display: contents everywhere else)
  const wrapIn = (cls, ...els) => { const w = Object.assign(document.createElement('div'), { className: cls }); els[0].before(w); w.append(...els); };
  wrapIn('phone-new', $('newDoc'), $('newFolder'));
  wrapIn('phone-tools', document.querySelector('.new-row'), document.querySelector('.side-foot'));
  const drawerOpen = () => !main.classList.contains('no-sidebar');
  // straight on the class: the View menu's way (toggleBar) would also say "sidebar hidden, Ctrl+\\ shows it"
  function setDrawer(on) { main.classList.toggle('no-sidebar', !on); if (on) $('search').blur(); }
  new MutationObserver(() => root.classList.toggle('phone-drawer', isPhone() && drawerOpen()))
    .observe(main, { attributes: true, attributeFilter: ['class'] });
  scrim.addEventListener('click', () => setDrawer(false));

  // swipe right to open the page list, left to close it (only clearly sideways swipes count)
  function swipes(target, { fromEdge = false } = {}) {
    let x0 = null, y0 = 0;
    target.addEventListener('touchstart', e => {
      const t = e.touches[0];
      x0 = e.touches.length === 1 && (!fromEdge || t.clientX < 28) && !inScroller(e.target) ? t.clientX : null; y0 = t.clientY;
    }, { passive: true });
    target.addEventListener('touchend', e => {
      if (x0 === null || !isPhone()) return;
      const t = e.changedTouches[0], dx = t.clientX - x0, dy = Math.abs(t.clientY - y0);
      x0 = null;
      if (Math.abs(dx) < 70 || dy > Math.abs(dx) / 2) return;
      if (dx > 0 && !drawerOpen()) setDrawer(true);
      else if (dx < 0 && drawerOpen()) setDrawer(false);
    }, { passive: true });
  }
  /** A table or code block scrolled sideways: the swipe is for it, not for the drawer. */
  function inScroller(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) if (n.scrollLeft > 0) return true;
    return false;
  }
  swipes(side); swipes(scrim); swipes($('editorWrap'), { fromEdge: true }); swipes(bar);
  // the preview is a frame of its own: the same swipes on its page (it runs no scripts; these listeners are ours)
  const frame = P.frame;
  const hookFrame = () => { try { swipes(frame.contentDocument); } catch { /* not ready */ } };
  P.preview().then(hookFrame);
  frame.addEventListener('load', hookFrame);

  // ------------------------------------------------------------- back and forward
  // Each page opened gets a step in the browser's history, so the phone's back button/gesture goes to the
  // last page. When a menu, window or the page list is open, back closes that instead and stays on the page.
  let cur = null, popping = false;
  addEventListener('verso:doc', e => {
    const name = e.detail.name;
    if (isPhone()) setDrawer(false);
    const st = { vdoc: name }, same = cur && cur.vdoc === name;
    if (popping || !cur) history.replaceState(st, '');
    else if (cur.vdoc !== name) history.pushState(st, '');
    cur = st;
    syncNav();
    // pages open in the phone's chosen mode; a new page (empty, or only the title line New page writes) in Write
    if (isPhone() && !same) setMode(name !== P.GUIDE && /^\s*(title:[^\n]*)?\s*$/.test(src.value) ? 'write' : phoneView());
  });
  addEventListener('verso:rename', e => { if (cur && cur.vdoc === e.detail.from) { cur = { vdoc: e.detail.to }; history.replaceState(cur, ''); } });
  addEventListener('popstate', async e => {
    if (closeSomething()) { if (cur) history.pushState(cur, ''); syncNav(); return; }
    const name = e.state && e.state.vdoc;
    if (!name) return;
    popping = true;
    try {
      if (name === P.GUIDE) await P.openGuide();
      else if (P.state.docs.some(d => d.name === name) || P.sharedInfo(name)) await P.openDoc(name);
      else { P.toast(`“${name}” is not there any more`); history.replaceState(cur, ''); }
    } finally { popping = false; syncNav(); }
  });
  /** Close the top-most open thing (picker, window, menu, page list); true if there was one. */
  function closeSomething() {
    if (window.VersoPicker && window.VersoPicker.isOpen()) { window.VersoPicker.close(); return true; }
    const modal = [...document.querySelectorAll('.modal-backdrop, .palette-backdrop')].find(m => !m.hidden);
    if (modal) { const x = modal.querySelector('[data-close]'); if (x) x.click(); else modal.hidden = true; return true; }
    const menu = [...document.querySelectorAll('.menu')].find(m => !m.hidden);
    if (menu) { menu.hidden = true; return true; }
    if (isPhone() && drawerOpen()) { setDrawer(false); return true; }
    return false;
  }
  // there is no way to ask the browser whether forward exists, so: only after going back
  let backs = 0;
  function syncNav() {
    backBtn.disabled = history.length < 2;
    fwdBtn.disabled = backs <= 0;
  }
  backBtn.addEventListener('click', () => { backs++; });
  fwdBtn.addEventListener('click', () => { backs = Math.max(0, backs - 1); });
  addEventListener('verso:doc', () => { if (!popping) backs = 0; });

  // ------------------------------------------------------------- keyboard and status bar
  // Android shrinks the page for the keyboard (interactive-widget in index.html); an iPhone covers it, so the
  // page is sized to what is visible and kept from sliding up under the top bar.
  const vv = window.visualViewport;
  function fit() {
    if (!vv) return;
    root.style.setProperty('--vvh', Math.round(vv.height) + 'px');
    if (isPhone() && (scrollX || scrollY)) scrollTo(0, 0);
  }
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
  // the phone's status bar takes the colour of the top bar, for every look, light or dark
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  function tint() { if (themeMeta) themeMeta.content = getComputedStyle(top).backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : getComputedStyle(top).backgroundColor; }
  new MutationObserver(tint).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-dark'] });
  tint();

  // ------------------------------------------------------------- phone or not
  // Turning a phone sideways or resizing a browser window can cross the line: follow it.
  /** The page name: in the top bar on a phone, else on the page's index tab. */
  function placeName() {
    if (isPhone()) { $('toggleSidebar').after($('docHead')); $('docHead').prepend($('docTab')); }
    else { $('tabRow').append($('docHead')); $('tabRow').prepend($('docTab')); }
  }
  function follow() {
    const on = phone.matches;
    root.classList.toggle('phone', on);
    placeName();
    if (on) { setDrawer(false); setMode(phoneView()); } else root.classList.remove('phone-drawer', 'phone-typing');
  }
  phone.addEventListener('change', follow);
  if (isPhone()) {
    placeName();
    setDrawer(false);
    setMode(phoneView());
    src.placeholder = 'Start writing… the buttons above the keyboard add lists, boxes, tables and more.';
  }
  syncNav();
})();
