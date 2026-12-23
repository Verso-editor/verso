/*
 * Preferences (Library menu, File menu, Ctrl+,): the settings you choose once. What changes how things look or which
 * bars show stays in the View menu. The rows are in index.html (#prefsModal); each works at once, there is no Save.
 * Kept where they were: in this browser (localStorage), the Bin's days with the library (core/store.js bin.json), and
 * what only the desktop app can do (start with the computer…) by its main process (desktop.prefs).
 *   VersoPrefs.open()      show the window
 *   VersoPrefs.choice(o)   an add-on's own setting: { section, id, label, help, options: { value: label }, get, set }
 */
(() => {
  'use strict';
  const V = window.VersoApp, $ = id => document.getElementById(id);
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const body = $('prefsBody');

  $('autosaveBox').onchange = e => V.setAutosave(e.target.checked);
  $('scrollSyncBox').onchange = e => V.setScrollSync(e.target.checked);

  // ---------------------------------------------------------------- the Bin
  const days = $('binDays');
  let kept = 0;
  function showDays(n) { kept = n; days.value = String(n); $('binDaysNote').hidden = !n; }
  async function loadDays() {
    $('prefsBin').hidden = !V.state.mayWrite;
    days.disabled = true;
    try { showDays((await (await V.api('GET', '/api/trash')).json()).days || 0); days.disabled = false; } catch (e) { V.toast(e.message); }
  }
  days.onchange = async () => {
    days.disabled = true;
    try { showDays((await V.jpost('/api/trash', { action: 'keep', days: +days.value })).days); } catch (e) { showDays(kept); V.toast(e.message); }
    days.disabled = false;
  };

  // ---------------------------------------------------------------- the desktop app's own
  const boxes = [...body.querySelectorAll('[data-pref]')];
  function showOwn(now) {
    for (const b of boxes) { b.closest('label').hidden = !Object.hasOwn(now, b.dataset.pref); b.checked = !!now[b.dataset.pref]; }
    $('prefsComputer').hidden = !Object.keys(now).length;
  }
  for (const b of boxes) b.onchange = async () => { try { showOwn(await window.desktop.setPref(b.dataset.pref, b.checked)); } catch (e) { b.checked = !b.checked; V.toast(e.message); } };
  async function loadOwn() { if (window.desktop?.prefs) try { showOwn(await window.desktop.prefs()); } catch (e) { V.toast(e.message); } }

  // ---------------------------------------------------------------- add-ons
  const added = [];
  function choice({ section, id, label, help, options, get, set }) {
    if ($(id)) return;
    let box = [...body.children].find(s => s.querySelector('h3').textContent === section);
    if (!box) { box = el('section'); box.append(el('h3', { textContent: section })); $('prefsBin').before(box); }
    const row = el('label', { className: 'bar-row' }), pick = el('select', { id });
    row.dataset.help = help;
    pick.append(...Object.entries(options).map(([value, textContent]) => el('option', { value, textContent })));
    pick.onchange = () => set(pick.value);
    row.append(el('span', { textContent: label }), pick);
    box.append(row);
    added.push(() => { pick.value = get(); });
  }

  async function open() {
    $('binModal').hidden = true;           // it has a button to here
    added.forEach(f => f());
    V.openModal('prefsModal');             // at once; what has to be asked for follows
    await Promise.all([loadDays(), loadOwn()]);
  }
  $('prefsBtn').onclick = $('binPrefs').onclick = open;
  window.VersoKeys.add('preferences', { label: 'Preferences', keys: 'Ctrl+,', group: 'Verso' });
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || !window.VersoKeys.hit('preferences', e)) return;
    e.preventDefault();
    if (!document.querySelector('.modal-backdrop:not([hidden])')) open();      // not over a window with work in it
  });
  window.VersoPrefs = { open, choice };
})();
