/* Verso - the icons, one set for the whole app (computer, phone, desktop app, add-ons), and the buttons that are only an icon.
 * Simple line icons (24 x 24, stroke = the text colour), so they follow every look.
 *   <button class="ib" data-ic="history" data-tip="History">     an icon button in the page's html
 *   VersoIcons.svg('history')                                    just the drawing
 *   VersoIcons.set(button, 'lock', 'Lock this page')             another icon and description for a button
 *   VersoIcons.fill(element)                                     draw the icons of html that was added later
 * data-tip is what the button is for: shown when the pointer rests on it (app.js), and its name for screen readers. */
(() => {
  'use strict';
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
    rename: 'M13 4v16M10.5 4h5M10.5 20h5M9 8H3v8h6M17 8h4v8h-4',
    history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
    lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 7.5-2',
    locked: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4M12 15v2.5',
    save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7',
    share: 'M12 3v12M7 8l5-5 5 5M5 13v7h14v-7',
    look: 'M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.4-1.2-1.6-1.2-2.9 0-1 .8-1.5 1.8-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8zM7.5 11h.01M10 7.5h.01M15 7.5h.01',
    eye: 'M2.5 12C5 7.5 8.3 5.5 12 5.5s7 2 9.5 6.5c-2.5 4.5-5.8 6.5-9.5 6.500S5 16.5 2.5 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
    prefs: 'M4 7h9M19 7h1M16 4v6M4 17h1M11 17h9M8 14v6',
    export: 'M12 15V3M7 10l5 5 5-5M4 15v5h16v-5',
    extensions: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.5 13v7M13 16.5h7',
    help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
    install: 'M7 3h10v18H7zM12 7v7M9.5 11.5L12 14l2.5-2.5M10.5 18h3',
    import: 'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5M4 3h4',
    backup: 'M4 7h16v13H4zM4 7l2-4h12l2 4M10 12h4',
    saved: 'M5 3h11l3 3v15H5zM8.5 12.5l2.7 2.7 4.8-5.2',
    warn: 'M12 4l9.5 16h-19zM12 10v4.5M12 17.5h.01',
    todos: 'M3.5 6.5L5 8l3-3.5M3.5 12.5L5 14l3-3.5M3.5 18.5L5 20l3-3.5M12 6.5h9M12 12.5h9M12 18.5h9',
    sort: 'M7 5v14M3.5 15.5L7 19l3.5-3.5M14 6h7M14 12h5M14 18h3',
    split: 'M3 5h18v14H3zM12 5v14',
    library: 'M5 4v16M9.5 4v16M14 4.5l5 15',
    transfer: 'M7.5 20V5M4 8.5l3.5-3.5 3.5 3.5M16.5 4v15M13 15.5l3.5 3.5 3.5-3.5',
    ai: 'M11 4l1.9 5.1L18 11l-5.1 1.9L11 18l-1.9-5.1L4 11l5.1-1.9zM18.5 16v5M16 18.5h5',
    open: 'M3 19V5h6l2 2.5h8V11M3 19l3-8h16l-3 8z',
    today: 'M4 6h16v14H4zM4 10.5h16M8 3.5v4M16 3.5v4M12 15.5h.01',
    outline: 'M4 6h16M8 12h12M12 18h8M4 12h.01M8 18h.01',
    graph: 'M8.5 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20.5 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM12.5 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM8.4 6.5l7.2 2M7 8.3l2.2 7.3M16.5 11l-5 5.2',
    focus: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M9.5 12h5',
    commands: 'M4 5h16v14H4zM8 9.5l3 2.5-3 2.5M13 15h3.5',
    person: 'M12 11.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c.6-4 3.6-6 7.5-6s6.9 2 7.5 6',
    video: 'M3 5h18v14H3zM10 9l5 3-5 3z',
    bin: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
    about: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.5h.01',
  };
  const NS = 'http://www.w3.org/2000/svg';
  function svg(name) {
    const s = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ic');
    path.setAttribute('d', ICONS[name]);
    if (name === 'more') path.setAttribute('stroke-width', '3');
    s.append(path);
    return s;
  }
  /** Give button b an icon and what it is for. "Rename (F2)" is called "Rename" by a screen reader. */
  function set(b, name, tip = b.dataset.tip) {
    if (b.dataset.ic !== name || !b.querySelector(':scope > .ic')) {
      b.dataset.ic = name;
      const old = b.querySelector(':scope > .ic');
      if (old) old.replaceWith(svg(name)); else b.prepend(svg(name));
    }
    if (tip) { b.dataset.tip = tip; b.setAttribute('aria-label', tip.split('\n')[0].replace(/ \([^()]*\)$/, '')); }
    return b;
  }
  const fill = root => { for (const b of root.querySelectorAll('[data-ic]')) set(b, b.dataset.ic); };
  window.VersoIcons = { has: name => Object.hasOwn(ICONS, name), svg, set, fill };
  fill(document);
})();
