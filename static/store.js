/*
 * Extensions (was "the Store"): add-ons for Verso (looks and tools), from the catalog that ships with Verso
 * (extensions/<id>/manifest.json, served by server.py or the desktop app at /api/extensions).
 * Installing one records it in the library's extensions.json and loads it into this page at once
 * (app.js activateExtension); removing a look unloads it at once, a tool with a script reloads Verso.
 * Builds on window.VersoApp (static/app.js), like the desktop layer and the AI add-on.
 */
(() => {
  'use strict';
  const V = window.VersoApp;
  if (!V) return;
  const $ = id => document.getElementById(id);
  const { esc, toast } = V;
  const st = { list: [], filter: 'all', sel: '', busy: false };
  const KIND = { look: 'Look', tool: 'Tool' };

  async function open(filter = 'all') {
    st.filter = filter;
    V.openModal('storeModal');
    try {
      st.list = (await (await fetch('/api/extensions')).json()).extensions;
    } catch (e) {
      $('storeList').innerHTML = `<li class="store-empty">Extensions could not load: ${esc(e.message)}</li>`;
      return;
    }
    if (!st.list.some(x => x.id === st.sel)) st.sel = (shown()[0] || st.list[0] || {}).id || '';
    render();
  }

  const shown = () => st.list.filter(x => st.filter === 'all' || (st.filter === 'installed' ? x.installed : x.kind === st.filter));

  /** The picture on a card: a look's swatch, or a tool's icon. */
  const tile = (x, big = false) => x.kind === 'look'
    ? `<span class="store-tile${big ? ' big' : ''}" style="background:${esc(x.swatch || '')};border-radius:${esc(x.swatchRadius || '0')}" aria-hidden="true"></span>`
    : `<span class="store-tile tool${big ? ' big' : ''}" aria-hidden="true">${esc(x.icon || '◆')}</span>`;

  function render() {
    document.querySelectorAll('[data-sfilter]').forEach(b => b.classList.toggle('on', b.dataset.sfilter === st.filter));
    const items = shown();
    $('storeList').innerHTML = items.length ? items.map(x => `<li><button class="store-item${x.id === st.sel ? ' on' : ''}" data-sid="${esc(x.id)}" aria-current="${x.id === st.sel}">`
      + `${tile(x)}<span class="store-item-text"><b>${esc(x.name)}</b><small>${esc(x.summary || '')}</small></span>`
      + (x.installed ? '<span class="store-chip">Installed</span>' : '') + '</button></li>').join('')
      : `<li class="store-empty">${st.filter === 'installed' ? 'Nothing installed yet.' : 'Nothing here yet.'}</li>`;
    renderDetail();
  }

  function renderDetail() {
    const x = st.list.find(e => e.id === st.sel);
    const box = $('storeDetail');
    if (!x) { box.innerHTML = ''; return; }
    const active = x.kind === 'look' && V.renderOpts.theme === x.id;
    let html = `<div class="store-head">${tile(x, true)}<div><h3>${esc(x.name)}</h3>`
      + `<p class="store-meta">${KIND[x.kind] || x.kind} · version ${esc(x.version || '?')}${x.author ? ' · by ' + esc(x.author) : ''}${x.size ? ' · ' + esc(x.size) : ''}</p></div></div>`
      + `<div class="store-actions">`
      + (x.installed
        ? (x.kind === 'look' ? `<button class="pbtn primary" id="storeUse"${active ? ' disabled' : ''}>${active ? 'In use' : 'Use this look'}</button>` : '')
          + `<button class="pbtn danger" id="storeRemove">Remove</button>`
        : `<button class="pbtn primary" id="storeInstall">Install</button>`)
      + `</div><p class="store-desc">${esc(x.description || x.summary || '')}</p>`;
    if (x.kind === 'look' && x.typefaces) {
      html += `<h4>Typefaces</h4><p class="store-desc">Starts in ${esc(x.typefaces[0].label || x.typefaces[0].id)}. Every look can use all of Verso's typefaces: pick one under Theme once it is installed.</p>`;
    }
    if (x.permissions?.length) html += `<h4>What it does with your pages</h4><ul class="store-perms">${x.permissions.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`;
    if (x.requires) {
      html += `<h4>Needs</h4><p class="store-desc">${esc(x.requires.name)}: <span class="store-need" id="storeNeed">checking…</span></p>`
        + `<p class="store-howto" id="storeHowto" hidden>${esc(x.requires.howto || '')}</p>`;
    }
    box.innerHTML = html;
    if ($('storeInstall')) $('storeInstall').onclick = () => install(x);
    // an add-on may handle its own removal (Sign in asks for the password: extensions/signin/signin.js)
    const hook = V.extHooks?.[x.id]?.remove;
    if ($('storeRemove')) $('storeRemove').onclick = () => V.confirmClick($('storeRemove'), 'Remove it?', async () => { if (!hook || (await hook()) === null) remove(x); });
    if ($('storeUse')) $('storeUse').onclick = () => { V.applyTheme(x.id); renderDetail(); toast(`Now using ${x.name}.`); };
    if (x.requires?.check) checkNeed(x);
  }

  /** Is the thing an add-on needs (e.g. the AI helper) running? Any answer counts; no answer = not running. */
  async function checkNeed(x) {
    let ok = false;
    try { await fetch(x.requires.check, { headers: x.requires.headers || {} }); ok = true; } catch { /* not running */ }
    if (st.sel !== x.id || !$('storeNeed')) return;
    $('storeNeed').textContent = ok ? 'running on this computer.' : 'not found on this computer.';
    $('storeNeed').classList.toggle('bad', !ok);
    $('storeHowto').hidden = ok;
  }

  async function install(x) {
    if (st.busy) return;
    st.busy = true;
    try {
      const r = await V.jpost('/api/extensions', { action: 'install', id: x.id });
      st.list = r.extensions;
      await V.activateExtension(r.extension);
      toast(x.kind === 'look' ? `${x.name} installed: press “Use this look”, or pick it under Theme.` : `${x.name} installed.`, 4500);
    } catch (e) {
      toast(`Could not install ${x.name}: ${e.message}`, 6000);
    } finally { st.busy = false; render(); }
  }

  async function remove(x) {
    if (st.busy) return;
    st.busy = true;
    try {
      const r = await V.jpost('/api/extensions', { action: 'remove', id: x.id });
      st.list = r.extensions;
      if (!(await V.deactivateExtension(x.id))) {      // it had a script: only a reload takes it out
        toast(`${x.name} removed. Verso reloads to finish…`, 4000);
        await V.save();
        setTimeout(() => location.reload(), 900);
        return;
      }
      toast(`${x.name} removed.`);
    } catch (e) {
      toast(`Could not remove ${x.name}: ${e.message}`, 6000);
    } finally { st.busy = false; render(); }
  }

  $('storeList').addEventListener('click', e => {
    const b = e.target.closest('[data-sid]');
    if (!b) return;
    st.sel = b.dataset.sid;
    render();
    $('storeList').querySelector(`[data-sid="${CSS.escape(st.sel)}"]`)?.focus();
  });
  $('storeList').addEventListener('keydown', e => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...$('storeList').querySelectorAll('[data-sid]')], k = items.indexOf(document.activeElement);
    const n = items[k + (e.key === 'ArrowDown' ? 1 : -1)];
    if (n) { e.preventDefault(); n.click(); }
  });
  document.querySelectorAll('[data-sfilter]').forEach(b => { b.onclick = () => { st.filter = b.dataset.sfilter; render(); }; });
  $('storeBtn').onclick = () => open();

  window.VersoStore = { open };
})();
