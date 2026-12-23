/*
 * Keyboard shortcuts: the ONE table of what a key does, for the web app and the desktop app. A shortcut is written
 * 'Ctrl+Shift+K' (Ctrl is also ⌘). The rest of the code asks by id (`VersoKeys.hit('bold', event)`), so a shortcut the
 * user chose (Preferences > Keyboard shortcuts, static/shortcuts.js) counts everywhere at once.
 *   add(id, { label, keys, group, run, fixed, bare })   keys: the one Verso comes with, '' = none. run: this table's own
 *       listener in app.js runs it. fixed: only listed, can't be changed. bare: may also be Delete or Backspace alone
 *   hit(id, event)     is this what was pressed?        keys(id)   its shortcut now, '' = none
 *   text(words)        '(Ctrl+B)' in a description becomes the shortcut of now
 *   check(id, keys)    may it be this? { ok } | { why } | { taken: [ids] }
 *   set(id, keys)      choose ('' = none, null = as it came). Kept in this browser: localStorage verso.keys
 * No page needed: tests/keys.test.js runs it in Node.
 */
(() => {
  'use strict';
  const STORE = 'verso.keys';
  const isMac = typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform || '');
  const desktop = typeof window !== 'undefined' && !!window.desktop;
  const all = new Map();                 // id -> what add() got
  let own = {};                          // id -> what the user chose
  let now = new Map(), byDefault = new Map();      // worked out from the two above by count()

  /** What a browser keeps for itself: a page never gets these, or should not take them. */
  const BROWSER = new Set(['Ctrl+N', 'Ctrl+T', 'Ctrl+W', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Alt+F4']);
  const kept = new Map();                // more of them, with the reason (reserve)

  function load() {
    own = {};
    try {
      const got = JSON.parse(localStorage.getItem(STORE));
      for (const [id, k] of Object.entries(got || {})) if (typeof k === 'string' && k.length < 40) own[id] = k;
    } catch { /* none, or damaged: the ones Verso comes with */ }
  }
  /** A shortcut the user gave to something else no longer does what it came with. */
  function count() {
    now = new Map(); byDefault = new Map();
    const used = new Set([...all.keys()].filter(id => Object.hasOwn(own, id) && !all.get(id).fixed).map(id => own[id]));
    for (const [id, c] of all) {
      if (c.keys && !c.fixed) byDefault.set(c.keys, id);
      now.set(id, c.fixed ? c.keys : Object.hasOwn(own, id) ? own[id] : used.has(c.keys) ? '' : c.keys);
    }
  }
  function add(id, c) {
    if (all.has(id)) return;
    all.set(id, { id, keys: '', group: '', ...c });
    count();
  }

  /** What was pressed, as shortcuts; the first is how it is shown. Letters and digits also go by their place on the
   *  keyboard where the key gives another sign (Cyrillic, AZERTY digits); a sign that needs Shift counts without it too
   *  (/ is Shift+7 on a German keyboard). */
  function names(e) {
    const k = e.key || '', code = e.code || '';
    if (!k || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Unidentified'].includes(k)) return [];
    if (e.getModifierState?.('AltGraph')) return [];            // it types a sign
    const mods = (shift = e.shiftKey) => (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (shift ? 'Shift+' : '');
    const letter = /^Key([A-Z])$/.exec(code)?.[1], digit = /^Digit(\d)$/.exec(code)?.[1], out = [];
    if (/^[a-z]$/i.test(k)) out.push(mods() + k.toUpperCase());
    else if (/^\d$/.test(k)) out.push(mods() + k);
    else if (letter) out.push(mods() + letter);
    else if (digit) out.push(mods() + digit);
    else if (code === 'Backslash' && !e.shiftKey) out.push(mods() + '\\');
    else out.push(mods() + (k === ' ' ? 'Space' : k));
    if (k.length === 1 && !/[a-z0-9 ]/i.test(k)) for (const n of [mods() + k, mods(false) + k]) if (!out.includes(n)) out.push(n);
    return out;
  }
  let last = null, lastNames = [];
  function pressed(e) { if (e !== last) { last = e; lastNames = names(e); } return lastNames; }
  const keys = id => now.get(id) || '';
  function hit(id, e) { const k = now.get(id); return !!k && pressed(e).includes(k); }

  /** 'Ctrl+B' as the code writes it -> what it is now ('' = nothing any more). Others stay as they are. */
  const current = k => (byDefault.has(k) ? keys(byDefault.get(k)) : k || '');
  const SHOWN = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del' };
  const pretty = k => (k || '').replace(/(Arrow(?:Up|Down|Left|Right)|Delete)$/, w => SHOWN[w]).replace(/^Ctrl\+/, isMac ? '⌘+' : 'Ctrl+');
  const TOKEN = /( ?\()?((?:\b(?:Ctrl|Alt|Shift)\+)+(?:Space|Enter|Tab|Arrow\w+|F\d{1,2}\b|[^\s()])|\bF\d{1,2}\b)(\))?/g;
  function text(words) {
    if (!words || !Object.keys(own).length) return words;
    return words.replace(TOKEN, (m, open = '', k, close = '') => {
      const c = current(k);
      if (c === k) return m;
      return c ? open + pretty(c) + close : open && close ? '' : open + 'its shortcut (none now)' + close;
    });
  }
  /** The same for the title= descriptions inside root. */
  const titles = new WeakMap();
  function relabel(root = document) {
    for (const n of root.querySelectorAll('[title]')) {
      let t = titles.get(n);
      if (!t || t.shown !== n.title) { if (!Object.keys(own).length) continue; t = { from: n.title }; titles.set(n, t); }
      t.shown = text(t.from);
      if (t.shown !== n.title) n.title = t.shown;
    }
    for (const n of root.querySelectorAll('kbd[data-key]')) n.textContent = pretty(keys(n.dataset.key)) || 'no shortcut';
  }

  function check(id, k) {
    const c = all.get(id), key = k.replace(/^(?:(?:Ctrl|Alt|Shift)\+)+(?=.)/, ''), f = /^F\d{1,2}$/.test(key);
    if (!/^(Ctrl|Alt)\+/.test(k) && !f && !(c.bare && /^(Delete|Backspace)$/.test(k))) return { why: 'On its own this key is for typing. Hold Ctrl or Alt with it, or use F1 to F12.' };
    if (kept.has(k)) return { why: `${pretty(k)} ${kept.get(k)}. Choose another one.` };
    if (!desktop && BROWSER.has(k)) return { why: `Your browser keeps ${pretty(k)} for itself. Choose another one.` };
    const fixed = [...all.values()].find(x => x.fixed && x.keys === k);
    if (fixed) return { why: `${pretty(k)} is for “${fixed.label}”. Choose another one.` };
    const taken = [...all.keys()].filter(x => x !== id && keys(x) === k);
    return taken.length ? { taken } : { ok: true };
  }
  function set(id, k) {
    const c = all.get(id);
    if (!c || c.fixed) return;
    const want = k === null ? c.keys : k;
    // whoever had it loses it, also one that got it by choice
    if (want) for (const x of all.keys()) if (x !== id && own[x] === want) own[x] = '';
    if (want === c.keys) delete own[id]; else own[id] = want;
    save();
  }
  function reset() { own = {}; save(); }
  function save() {
    // what was chosen for a command that is not here now (an add-on, the other kind of app) stays
    if (Object.keys(own).length) localStorage.setItem(STORE, JSON.stringify(own)); else localStorage.removeItem(STORE);
    changed();
  }
  function changed() { count(); if (typeof document !== 'undefined') relabel(); window.dispatchEvent(new CustomEvent('verso:keys')); }

  load();
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', e => { if (e.key === STORE || e.key === null) { load(); changed(); } });      // chosen in another window
    window.VersoKeys = { add, has: id => all.has(id), list: () => [...all.values()], keys, hit, names, current, pretty, text, relabel, check, set, reset,
      chosen: id => Object.hasOwn(own, id) && !!all.get(id) && own[id] !== all.get(id).keys, anyChosen: () => Object.keys(own).length > 0,
      reserve: (k, why) => kept.set(k, why) };
  }
})();
