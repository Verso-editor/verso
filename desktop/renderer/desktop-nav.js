/* Verso desktop - getting around: one picker used for
 *   Ctrl+P        quick open (type part of a name; Enter on no match creates the page; ">" = commands)
 *   Ctrl+Shift+P  command palette (every action, with its shortcut)
 *   Ctrl+Shift+N  new note from a template (built-in ones + your pages in a folder called "Templates")
 *   Ctrl+Shift+D  today's daily note (folder "Daily"; uses Templates/Daily if you have one)
 *   File > Export pages as a website (all pages or one folder) */
(() => {
  'use strict';
  const { P, el, command, commands, run, pretty } = window.Desktop;

  // the pick-from-a-list box and the templates are shared with the web app (static/picker.js, templates.js)
  const { open: openPicker, close: closePicker, fuzzy, rank } = window.VersoPicker;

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
      out.push({ label: `New note “${q}”`, detail: 'new', run: () => P.newDoc(q).then(() => P.toast(`Created “${q}”`)) });
    }
    if (!q || fuzzy(q, 'verso guide')) out.push({ label: 'Verso guide', detail: 'help', run: () => P.openGuide() });
    return out;
  }

  // ------------------------------------------------------------ site export
  async function exportSite(names, title) {
    await P.save();
    const r = await window.desktop.exportSite({ names, title, theme: P.renderOpts.theme, types: { ...P.renderOpts.types }, colors: { ...P.renderOpts.colors } });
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
  const inkCommand = () => { if (P.menuExtras.new.length) command('new-ink', 'New handwritten note', '', () => P.menuExtras.new[0]('')[0].run(), 'File'); };
  inkCommand();
  addEventListener('verso:newkinds', inkCommand);      // the Draw add-on came later
  command('new-page', 'New note', 'Ctrl+N', () => P.newDoc(), 'File');
  command('new-template', 'New note from a template…', 'Ctrl+Shift+N', () => window.VersoTemplates.pick(), 'File');
  command('new-daily', 'Today’s note', 'Ctrl+Shift+D', () => window.VersoTemplates.today(), 'File');
  command('export-site', 'Export pages as a website…', '', () => openPicker({ title: 'Export as a website: which pages?', placeholder: 'All pages or one folder', source: siteItems }), 'File');

  Object.assign(window.Desktop, { openPicker, closePicker, fuzzy });
})();
