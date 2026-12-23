/* About Verso (Help and Library menu, ⋯ on a phone): which version this is and where it comes from.
 * The version stands in index.html (<meta name="verso-version">); a test keeps it the same as the desktop app's. */
(() => {
  'use strict';
  const V = window.VersoApp, $ = id => document.getElementById(id);
  const el = (tag, textContent) => Object.assign(document.createElement(tag), { textContent });
  async function open() {
    const site = Object.assign(el('a', 'versoeditor.co.za'), { href: 'https://versoeditor.co.za', target: '_blank', rel: 'noopener' });
    const rows = [['Version', document.querySelector('meta[name="verso-version"]').content], ['This is', 'The web app'], ['Website', site]];
    if (window.desktop) {
      const i = await window.desktop.info();
      rows[1][1] = 'The desktop app';
      rows.push(['Your library', i.library], ['Built on', `Electron ${i.electron}`]);
    }
    $('aboutList').replaceChildren(...rows.flatMap(([k, v]) => { const dd = el('dd', ''); dd.append(v); return [el('dt', k), dd]; }));
    V.openModal('aboutModal');
  }
  $('aboutBtn').onclick = open;
  window.VersoAbout = { open };
})();
