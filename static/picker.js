/* Verso - one "pick from a list" box for the web app and the desktop app: type to narrow it down, arrows
 * to choose, Enter to run, Esc to close. Used for templates (templates.js) and, in the desktop app, for
 * quick open and the command palette (desktop-nav.js).
 *   VersoPicker.open({ title, placeholder, source(query) -> [{ label, at, detail, hint, run }], query })
 *   VersoPicker.fuzzy(q, text) -> { score, at } or null       VersoPicker.rank(q, list, text) */
(() => {
  'use strict';
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

  /** Score how well `q` matches `text` as a subsequence (null = no match) + the matched positions. */
  function fuzzy(q, text) {
    if (!q) return { score: 0, at: [] };
    const t = text.toLowerCase(), at = [];
    let score = 0, j = 0, prev = -2;
    for (const ch of q.toLowerCase()) {
      if (ch === ' ') continue;
      const k = t.indexOf(ch, j);
      if (k < 0) return null;
      score += 1 + (k === prev + 1 ? 3 : 0) + (k === 0 || /[\s\-_(./]/.test(t[k - 1]) ? 2 : 0) - Math.min(k - j, 3) * 0.1;
      at.push(k); prev = k; j = k + 1;
    }
    if (t.startsWith(q.toLowerCase())) score += 5;
    return { score, at };
  }
  const rank = (q, list, text) => {
    if (!q) return list.map(x => ({ x, at: null }));
    return list.map(x => ({ x, m: fuzzy(q, text(x)) })).filter(r => r.m).sort((a, b) => b.m.score - a.m.score).map(r => ({ x: r.x, at: r.m.at }));
  };
  function marked(text, at) {
    const span = el('span'), set = new Set(at);
    [...text].forEach((c, i) => span.append(set.has(i) ? el('b', { textContent: c }) : c));
    return span;
  }

  const pk = { items: [], sel: 0, source: null, restore: null };
  const input = el('input', { className: 'pick-input', spellcheck: false, autocomplete: 'off' });
  const listEl = el('ul', { className: 'pick-list', role: 'listbox' });
  const titleEl = el('p', { className: 'pick-title' });
  const box = el('div', { className: 'pick', role: 'dialog' }, titleEl, input, listEl);
  box.setAttribute('aria-modal', 'true');
  input.setAttribute('aria-label', 'Filter');
  const back = el('div', { className: 'pick-backdrop', hidden: true }, box);
  document.body.append(back);

  function open({ title, placeholder, source, query = '' }) {
    pk.source = source; pk.restore = document.activeElement;
    titleEl.textContent = title; input.placeholder = placeholder || ''; input.value = query;
    back.hidden = false; input.focus();
    refresh();
  }
  function close(focusBack = true) {
    if (back.hidden) return;
    back.hidden = true;
    if (focusBack && pk.restore?.isConnected) pk.restore.focus();
  }
  function refresh() { pk.items = pk.source(input.value.trim()).slice(0, 60); pk.sel = 0; draw(); }
  function draw() {
    listEl.replaceChildren(...pk.items.map((it, i) => {
      const li = el('li', { className: 'pick-item' + (i === pk.sel ? ' on' : ''), role: 'option' },
        el('span', { className: 'pick-label' }, it.at ? marked(it.label, it.at) : it.label));
      li.setAttribute('aria-selected', i === pk.sel);
      if (it.detail) li.append(el('small', { className: 'pick-detail', textContent: it.detail }));
      if (it.hint) li.append(el('kbd', { textContent: it.hint }));
      li.onmousemove = () => { if (pk.sel !== i) { pk.sel = i; draw(); } };
      li.onclick = () => choose(i);
      return li;
    }));
    if (!pk.items.length) listEl.append(el('li', { className: 'pick-empty', textContent: 'Nothing matches' }));
    listEl.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) {
    const it = pk.items[i];
    if (!it) return;
    close(false);
    it.run();
  }
  input.addEventListener('input', refresh);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pk.sel = (pk.sel + (e.key === 'ArrowDown' ? 1 : -1) + pk.items.length) % Math.max(1, pk.items.length); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(pk.sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });

  window.VersoPicker = { open, close, fuzzy, rank, isOpen: () => !back.hidden };
})();
