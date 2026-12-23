/*
 * Keyboard shortcuts (Preferences, and the Help menu): every shortcut in one list, and the window where the user chooses
 * their own. What a key does is decided in static/keys.js; this only shows that table and changes it.
 *   VersoShortcuts.open()
 */
(() => {
  'use strict';
  const V = window.VersoApp, K = window.VersoKeys, $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const GROUPS = ['File', 'Edit', 'View', 'Page', 'In the page list', 'Go', 'Tabs', 'Extensions', 'Help'];
  const modal = $('keysModal'), list = $('keysList'), filter = $('keysFilter');
  let asking = null;            // the shortcut being chosen: { id, why } or { id, want, taken }
  const label = id => K.list().find(c => c.id === id).label;

  function row(c) {
    const keys = K.keys(c.id), on = asking?.id === c.id, name = el('span', { textContent: c.label });
    const box = el('div', { className: 'key-row' }, name);
    if (c.fixed) { box.append(el('kbd', { textContent: c.shown || K.pretty(c.keys), title: 'This one can’t be changed' })); return box; }
    if (K.chosen(c.id) && !on) box.append(el('button', { className: 'pbtn', textContent: 'Put back', title: c.keys ? `Verso came with ${K.pretty(c.keys)}` : 'Verso came without one', onclick: () => choose(c.id, null) }));
    if (on && keys) box.append(el('button', { className: 'pbtn', textContent: 'No shortcut', onclick: () => choose(c.id, '') }));
    const b = el('button', { className: 'pbtn' + (on ? ' on' : keys ? '' : ' none'), textContent: on ? 'Press the keys…' : K.pretty(keys) || 'None',
      onclick: () => { asking = on ? null : { id: c.id }; draw(c.id); } });
    b.dataset.id = c.id;
    b.setAttribute('aria-label', on ? `Press the keys for ${c.label}. Escape stops` : `${c.label}: ${K.pretty(keys) || 'no shortcut'}. Change it`);
    box.append(b);
    if (on && (asking.why || asking.taken)) {
      const p = el('p', {}, asking.why || `${K.pretty(asking.want)} belongs to “${asking.taken.map(label).join('”, “')}”.`);
      p.setAttribute('role', 'alert');
      if (asking.taken) p.append(el('button', { className: 'pbtn primary', textContent: 'Use it here', onclick: () => put(c.id, asking.want, asking.back) }));
      box.append(p);
    }
    return box;
  }
  function draw(focus) {
    const words = filter.value.trim().toLowerCase(), scroll = list.scrollTop, all = K.list().filter(c => !c.hidden);
    const has = c => `${c.label} ${c.shown || K.pretty(K.keys(c.id))}`.toLowerCase().includes(words);
    const names = [...new Set([...GROUPS, ...all.map(c => c.group)])];
    list.replaceChildren(...names.flatMap(g => {
      const those = all.filter(c => c.group === g && (has(c) || asking?.id === c.id));
      return those.length ? [el('section', {}, el('h3', { textContent: g }), ...those.map(row))] : [];
    }));
    if (!list.firstChild) list.append(el('p', { className: 'bin-note', textContent: 'No shortcut with these words' }));
    list.scrollTop = scroll;
    $('keysReset').hidden = !K.anyChosen();
    if (focus) list.querySelector(`[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  function put(id, keys, back) { asking = null; K.set(id, back ? null : keys); draw(id); }
  /** keys: '' = none, null = the one Verso came with. */
  function choose(id, keys) {
    const back = keys === null, want = back ? K.list().find(c => c.id === id).keys : keys;
    if (!want || want === K.keys(id)) { put(id, want, back); return; }
    const c = K.check(id, want);
    if (c.ok) put(id, want, back); else { asking = { id, want, back, ...c }; draw(id); }
  }

  // While a shortcut is being chosen every key is for this, before anything else sees it.
  window.addEventListener('keydown', e => {
    if (!asking || modal.hidden) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (plain && (e.key === 'Tab' || (e.key === 'Enter' || e.key === ' ') && e.target.closest('#keysModal button:not(.on)'))) return;      // to the buttons beside it, and press them
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;
    if (plain && e.key === 'Escape') { const { id } = asking; asking = null; draw(id); return; }
    const [keys] = K.names(e);
    if (keys) choose(asking.id, keys);
  }, true);
  modal.addEventListener('mousedown', e => { if (asking && !e.target.closest('.key-row button')) { asking = null; draw(); } });

  filter.addEventListener('input', () => { asking = null; draw(); });
  $('keysReset').onclick = e => V.confirmClick(e.currentTarget, 'Put all back?', () => { asking = null; K.reset(); draw(); filter.focus(); });
  addEventListener('verso:keys', () => { if (!modal.hidden) draw(document.activeElement?.dataset?.id); });      // chosen in another window
  function open() { asking = null; filter.value = ''; $('prefsModal').hidden = true; V.openModal('keysModal'); draw(); list.scrollTop = 0; }
  $('keysBtn').onclick = open;
  window.VersoShortcuts = { open };
})();
