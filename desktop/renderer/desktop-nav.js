/* Verso desktop - getting around: one picker used for
 *   Ctrl+P        quick open (type part of a name; Enter on no match creates the page; ">" = commands)
 *   Ctrl+Shift+P  command palette (every action, with its shortcut)
 *   Ctrl+Shift+N  new page from a template (built-in ones + your pages in a folder called "Templates")
 *   Ctrl+Shift+D  today's daily note (folder "Daily"; uses Templates/Daily if you have one)
 *   File > Export pages as a website (all pages or one folder) */
(() => {
  'use strict';
  const { P, el, command, commands, run, pretty } = window.Desktop;

  // ------------------------------------------------------------------ fuzzy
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
  function marked(text, at) {
    const span = el('span');
    const set = new Set(at);
    [...text].forEach((c, i) => span.append(set.has(i) ? el('b', { textContent: c }) : c));
    return span;
  }

  // ----------------------------------------------------------------- picker
  const pk = { items: [], sel: 0, source: null, restore: null };
  const input = el('input', { className: 'dt-pick-input', spellcheck: false, autocomplete: 'off' });
  const listEl = el('ul', { className: 'dt-pick-list', role: 'listbox' });
  const titleEl = el('p', { className: 'dt-pick-title' });
  const box = el('div', { className: 'dt-pick', role: 'dialog' }, titleEl, input, listEl);
  box.setAttribute('aria-modal', 'true');
  const back = el('div', { className: 'dt-backdrop', hidden: true }, box);
  document.body.append(back);

  /** source(query) -> [{ label, hint, detail, run, at }]; title shown above the box. */
  function openPicker({ title, placeholder, source, query = '' }) {
    pk.source = source; pk.restore = document.activeElement;
    titleEl.textContent = title; input.placeholder = placeholder; input.value = query;
    back.hidden = false; input.focus();
    refresh();
  }
  function closePicker(focusBack = true) {
    if (back.hidden) return;
    back.hidden = true;
    if (focusBack && pk.restore?.isConnected) pk.restore.focus();
  }
  function refresh() {
    pk.items = pk.source(input.value.trim()).slice(0, 60); pk.sel = 0; draw();
  }
  function draw() {
    listEl.replaceChildren(...pk.items.map((it, i) => {
      const li = el('li', { className: 'dt-pick-item' + (i === pk.sel ? ' on' : ''), role: 'option' },
        el('span', { className: 'dt-pick-label' }, it.at ? marked(it.label, it.at) : it.label));
      if (it.detail) li.append(el('small', { className: 'dt-pick-detail', textContent: it.detail }));
      if (it.hint) li.append(el('kbd', { textContent: it.hint }));
      li.onmousemove = () => { if (pk.sel !== i) { pk.sel = i; draw(); } };
      li.onclick = () => choose(i);
      return li;
    }));
    if (!pk.items.length) listEl.append(el('li', { className: 'dt-pick-empty', textContent: 'Nothing matches' }));
    listEl.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) {
    const it = pk.items[i];
    if (!it) return;
    closePicker(false);
    it.run();
  }
  input.addEventListener('input', refresh);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pk.sel = (pk.sel + (e.key === 'ArrowDown' ? 1 : -1) + pk.items.length) % Math.max(1, pk.items.length); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(pk.sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
  });
  back.addEventListener('mousedown', e => { if (e.target === back) closePicker(); });

  const rank = (q, list, text) => {
    if (!q) return list.map(x => ({ x, at: null }));
    return list.map(x => ({ x, m: fuzzy(q, text(x)) })).filter(r => r.m).sort((a, b) => b.m.score - a.m.score).map(r => ({ x: r.x, at: r.m.at }));
  };

  // -------------------------------------------------------------- sources
  function commandItems(q, onlyKeys = false) {
    const list = [...commands.values()].filter(c => !/^tab-\d$/.test(c.id) && (!onlyKeys || c.keys));
    return rank(q, list, c => c.label).map(({ x, at }) => ({ label: x.label, at, hint: pretty(x.keys), detail: x.group, run: () => x.run() }));
  }
  function pageItems(q) {
    if (q.startsWith('>')) return commandItems(q.slice(1).trim());
    const docs = P.state.docs;   // newest first
    const out = rank(q, docs, d => d.name).map(({ x, at }) => ({ label: x.name, at, detail: x.group, hint: x.name === P.state.current ? 'open' : '', run: () => P.openDoc(x.name) }));
    if (q && !docs.some(d => d.name.toLowerCase() === q.toLowerCase())) {
      out.push({ label: `Create page “${q}”`, detail: 'new', run: () => P.newDoc(q).then(() => P.toast(`Created “${q}”`)) });
    }
    if (!q || fuzzy(q, 'verso guide')) out.push({ label: 'Verso guide', detail: 'help', run: () => P.openGuide() });
    return out;
  }

  // ------------------------------------------------------------- templates
  const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  const longDate = () => new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const fill = (text, title) => text.replaceAll('{{date}}', longDate()).replaceAll('{{title}}', title);
  const BUILT_IN = [
    ['Meeting notes', 'title: {{title}}\nsubtitle: {{date}}\n\n# Who\n\n- \n\n# Agenda\n\n- \n\n# Notes\n\n\n\n# Actions\n\n- [ ] \n'],
    ['Project plan', 'title: {{title}}\n\nnote: What this is and why it matters, in two sentences.\n\n# Goals\n\n- \n\n# Steps\n\n- [ ] \n- [ ] \n\n# Risks\n\n- \n\n# Done when\n\n- \n'],
    ['Weekly review', 'title: {{title}}\nsubtitle: Week of {{date}}\n\n# Went well\n\n- \n\n# Could be better\n\n- \n\n# Next week\n\n- [ ] \n'],
    ['How-to', 'title: {{title}}\n\ntip: Who this is for and what they will have at the end.\n\n# Before you start\n\n- \n\n# Steps\n\nsteps:\n  step: First\n    \n  step: Then\n    \n\n# If it goes wrong\n\n- \n'],
  ];
  const templateFolder = () => P.state.groups.find(g => g.toLowerCase() === 'templates');
  async function fromTemplate(name, text, group = '') {
    const title = P.uniqueName(name);
    await P.newDoc(title, fill(text, title), group);
    const n = document.getElementById('docName');
    n.focus(); n.select();
    P.toast('Type a name for the new page, then Enter', 3500);
  }
  function templateItems(q) {
    const folder = templateFolder();
    const mine = folder ? P.state.docs.filter(d => d.group === folder).map(d => ({ name: d.name, mine: true })) : [];
    const list = [{ name: 'Blank page', blank: true }, ...mine, ...BUILT_IN.map(([name, text]) => ({ name, text }))];
    const out = rank(q, list, t => t.name).map(({ x, at }) => ({
      label: x.name, at, detail: x.blank ? '' : x.mine ? 'your template' : 'built in',
      run: async () => {
        if (x.blank) return fromTemplate('Untitled', 'title: {{title}}\n\n');
        if (x.mine) { const r = await P.api('GET', '/api/docs/' + encodeURIComponent(x.name)); return fromTemplate(`New ${x.name}`, await r.text()); }
        return fromTemplate(x.name, x.text);
      },
    }));
    if (!folder) out.push({ label: 'Make your own: put pages in a folder called “Templates”', detail: 'tip', run: () => P.toast('Make a folder called Templates and put pages in it. {{title}} and {{date}} get filled in.', 6000) });
    return out;
  }

  async function dailyNote() {
    const name = today();
    if (P.state.docs.some(d => d.name === name)) return P.openDoc(name);
    let text = 'title: {{date}}\n\n';
    const folder = templateFolder(), tpl = folder && P.state.docs.find(d => d.group === folder && d.name.toLowerCase() === 'daily');
    if (tpl) text = await (await P.api('GET', '/api/docs/' + encodeURIComponent(tpl.name))).text();
    await P.newDoc(name, fill(text, name), P.state.groups.find(g => g.toLowerCase() === 'daily') || 'Daily');
    P.src.focus(); P.src.setSelectionRange(P.src.value.length, P.src.value.length);
  }

  // ------------------------------------------------------------ site export
  async function exportSite(names, title) {
    await P.save();
    const r = await window.desktop.exportSite({ names, title, theme: P.renderOpts.theme, types: { ...P.renderOpts.types } });
    if (r.error) P.toast(r.error, 6000);
    else if (r.ok) Desktop.savedToast(r.index, `Exported ${r.pages} pages` + (r.missing.length ? ` (${r.missing.length} missing pictures)` : '') + ' to');
  }
  function siteItems(q) {
    const docs = P.state.docs, list = [{ label: `All pages (${docs.length})`, names: docs.map(d => d.name), title: 'Verso pages' }];
    for (const g of P.state.groups) {     // a folder brings its folders' pages too (folders nest: "Work/Projects")
      const names = docs.filter(d => d.group === g || d.group.startsWith(g + '/')).map(d => d.name);
      if (names.length) list.push({ label: `Folder: ${g.split('/').join(' › ')} (${names.length})`, names, title: g.slice(g.lastIndexOf('/') + 1) });
    }
    return rank(q, list, x => x.label).map(({ x, at }) => ({ label: x.label, at, run: () => exportSite(x.names, x.title) }));
  }

  // --------------------------------------------------------------- commands
  command('quick-open', 'Open a page…', 'Ctrl+P', () => openPicker({ title: 'Open a page', placeholder: 'Type part of a page name · > for commands', source: pageItems }), 'Go');
  command('palette', 'Command palette…', 'Ctrl+Shift+P', () => openPicker({ title: 'Commands', placeholder: 'What do you want to do?', source: q => commandItems(q) }), 'Go');
  command('shortcuts', 'Keyboard shortcuts', '', () => openPicker({ title: 'Keyboard shortcuts (Enter runs one)', placeholder: 'Filter', source: q => commandItems(q, true) }), 'Help');
  command('new-page', 'New page', 'Ctrl+N', () => P.newDoc(), 'File');
  command('new-template', 'New page from a template…', 'Ctrl+Shift+N', () => openPicker({ title: 'New page from a template', placeholder: 'Pick a template', source: templateItems }), 'File');
  command('new-daily', 'Today’s daily note', 'Ctrl+Shift+D', dailyNote, 'File');
  command('export-site', 'Export pages as a website…', '', () => openPicker({ title: 'Export as a website: which pages?', placeholder: 'All pages or one folder', source: siteItems }), 'File');

  Object.assign(window.Desktop, { openPicker, closePicker, fuzzy });
})();
