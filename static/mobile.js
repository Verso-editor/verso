/* Verso on a phone: the web app's editor with a phone layout (mobile.css), in the spirit of a notes app on a
 * phone. html.phone is set by theme-boot.js; this file adds the phone's own buttons and gestures:
 *   top bar     ☰ pages · page name · Write/Read · ⋯ menu (Find, Insert, Rename, History, Look, Preferences, Export…)
 *   bottom bar  back · forward · search pages · new note; while typing: formatting buttons above the keyboard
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

  const { has: isIcon, svg: icon } = window.VersoIcons;
  /** A round phone button with an icon (or a text label) and a spoken name. */
  function btn(iconName, label, run, cls = '') {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'phone-btn ' + cls; b.setAttribute('aria-label', label); b.title = label;
    if (isIcon(iconName)) b.append(icon(iconName)); else b.innerHTML = iconName;   // text labels are fixed strings in this file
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
  const note = () => !!P.extHooks.handwritten?.();      // paper, not text: always opens on Write, where its pens are
  const viewFor = () => (note() ? 'write' : phoneView());
  /** Write or Read. Only the button changes the phone's remembered choice: pages open in it, new notes in Write. */
  function setMode(v, { remember = false, keyboard = false } = {}) {
    P.setView(v);
    if (remember && !note()) localStorage.setItem('verso.phoneView', v);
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
      root.classList.contains('manual-save') && !$('saveBtn').hidden && ['save', 'Save', () => P.saveNow()],   // only when saving automatically is off
      ...(P.extHooks.phoneMenu?.() || []),
      !note() && ['find', 'Find in this page', () => P.openFind(false)],
      !note() && ['insert', 'Insert a block…', () => P.openPalette()],
      '-',
      !$('renameBtn').hidden && ['rename', 'Rename this page', () => P.startRename()],
      !$('historyBtn').hidden && ['history', 'History', () => $('historyBtn').click()],
      !$('lockBtn').hidden && ['lock', P.nameOf($('lockBtn')), () => $('lockBtn').click()],
      !$('shareBtn').hidden && ['share', P.nameOf($('shareBtn')), () => $('shareBtn').click()],
      '-',
      ['look', 'Look and text size', () => $('viewBtn').click()],
      ['export', 'Export', () => $('exportBtn').click()],
      ['prefs', 'Preferences', () => window.VersoPrefs.open()],
      !$('storeBtn').hidden && ['extensions', 'Extensions', () => $('storeBtn').click()],
      '-',
      ['import', 'Import notes…', () => $('importBtn').click()],
      ['backup', 'Backup and restore…', () => $('backupBtn').click()],
      ['bin', 'Bin', () => $('binBtn').click()],
      installItem(),
      ['help', 'How to write in Verso', () => P.openGuide()],
      ['about', 'About Verso', () => $('aboutBtn').click()],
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
  nav.append(backBtn, fwdBtn, btn('search', 'Search pages', openSearch), btn('plus', 'New note', () => $('newDoc').click()));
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
          out.push({ label: `New note “${q.trim()}”`, detail: 'new', run: () => P.newDoc(q.trim()) });
        }
      }
      return out;
    } });
  }
  function searchInside(q) {
    setDrawer(true);
    P.openSearch(q);
  }

  // ------------------------------------------------------------- page list drawer
  const scrim = Object.assign(document.createElement('div'), { className: 'phone-scrim' });
  document.body.append(scrim);
  const side = $('sidebar');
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
    // pages open in the phone's chosen mode; a new note (empty, or only the title line it starts with) in Write
    if (isPhone() && !same) setMode(name !== P.GUIDE && /^\s*(title:[^\n]*)?\s*(handwriting:[^\n]*)?\s*$/.test(src.value) ? 'write' : viewFor());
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
  function follow() {
    const on = phone.matches;
    root.classList.toggle('phone', on);
    P.placeHead();
    if (on) { setDrawer(false); setMode(viewFor()); } else root.classList.remove('phone-drawer', 'phone-typing');
  }
  phone.addEventListener('change', follow);
  if (isPhone()) {
    P.placeHead();
    setDrawer(false);
    setMode(phoneView());
    src.placeholder = 'Start writing… the buttons above the keyboard add lists, boxes, tables and more.';
  }
  syncNav();
})();
