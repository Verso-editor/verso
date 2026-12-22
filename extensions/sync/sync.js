/*
 * Sync add-on, the editor part (extensions/sync/manifest.json; the engine is sync/agent.js, run by the
 * web server or the desktop app). A status dot and a Sync row in the account
 * menu (web app), or a round Sync button with the dot (no accounts: the desktop app), and the Sync dialog:
 * this device, paired devices, what syncs with each of them (Choose…), marks on the page list, pairing with a code (show one here, or type the other device's), the
 * relay, and what happened lately. Names of other devices come from them: shown as text only.
 */
(() => {
  'use strict';
  const V = window.VersoApp;
  if (!V || document.getElementById('syncBtn')) return;
  const $ = id => document.getElementById(id);
  const { toast } = V;
  const st = { s: null, busy: false, timer: 0, editing: false };
  const help = (text) => `data-help="${V.esc(text)}"`;

  // --------------------------------------------------------------- the markup
  const HELP = help('Sync: keep the pages you choose the same on your other devices. The dot: green = in step with another device, grey = your other devices are off, yellow = connecting or paused, red = a problem.');
  const DOT = '<span class="sync-dot" id="syncDot" aria-hidden="true"></span>';
  const me = $('accountBtn');
  if (me) {
    me.insertAdjacentHTML('beforeend', DOT);
    $('accountWho').insertAdjacentHTML('afterend', `<button id="syncBtn" ${HELP}><span>Sync…</span><small class="sync-state" id="syncState"></small></button>`);
  } else {
    $('exportBtn').closest('.menu-wrap').insertAdjacentHTML('afterend', `
      <button class="round-btn" id="syncBtn" aria-label="Sync" ${HELP}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4L20 15M20 20v-5h-5"/></svg>${DOT}</button>`);
  }
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-backdrop" id="syncModal" hidden>
      <div class="modal sync-modal" role="dialog" aria-modal="true" aria-labelledby="syncTitle">
        <header class="modal-head"><b id="syncTitle">Sync</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="sync-body">
          <p class="sync-banner" id="syncBanner" hidden></p>
          <section class="sync-sec" id="syncMain">
            <h3>This device</h3>
            <div class="sync-row">
              <input id="syncName" maxlength="60" aria-label="This device's name" ${help('The name your other devices see for this one. Example: Work laptop')}>
              <button class="pbtn" id="syncNameSave">Save name</button>
            </div>
            <p class="sync-small">Device ID <span class="sync-id" id="syncId"></span></p>
          </section>
          <section class="sync-sec">
            <h3>Your devices</h3>
            <ul class="sync-devices" id="syncDevices"></ul>
            <p class="sync-small" id="syncNone">No devices yet. Pair one below: on one device show a code, on the other type it in.</p>
          </section>
          <section class="sync-sec">
            <h3>Add a device</h3>
            <div class="sync-pair">
              <div>
                <b>Show a code on this device</b>
                <p class="sync-small">Then type it into Sync on the other device. It works once, for 10 minutes.</p>
                <div class="sync-code" id="syncCode" hidden></div>
                <p class="sync-small" id="syncCodeLeft" hidden></p>
                <div class="sync-row"><button class="pbtn primary" id="syncInvite">Show a code</button><button class="pbtn" id="syncCopy" hidden ${help('Copies the code, so you can paste it into Sync on the other device, for example in a note or chat to yourself.')}>Copy</button><button class="pbtn" id="syncCancel" hidden>Cancel</button></div>
              </div>
              <div>
                <b>Type a code from the other device</b>
                <p class="sync-small">On the other device: Sync → Show a code.</p>
                <div class="sync-row"><input id="syncCodeIn" class="sync-code-in" maxlength="40" autocomplete="off" spellcheck="false" placeholder="ABCDE-FGHJK-MNPQR-STVWX" aria-label="Pairing code"
                  ${help('The 20 letters and digits the other device shows. Dashes and capitals do not matter. Example: K7Q2M-9XMP4-RTAWC-8NB3D')}></div>
                <div class="sync-row"><button class="pbtn primary" id="syncJoin">Pair</button></div>
              </div>
            </div>
            <p class="sync-msg" id="syncMsg" role="status"></p>
          </section>
          <section class="sync-sec">
            <h3>Connection</h3>
            <p id="syncRelay"></p>
            <p class="sync-small" id="syncWhat" ${help('You choose what syncs with each device. Pictures and History go along with their page. Pins and the Bin only sync with a device that shares everything with this one. Settings such as looks and add-ons stay on each device.')}></p>
            <p class="sync-msg bad" id="syncSpent" role="status" hidden></p>
            <div class="sync-row">
              <button class="pbtn" id="syncPause" ${help('Pause stops syncing on this device until you press Resume. Your pages stay as they are.')}>Pause sync</button>
              <button class="pbtn" id="syncNow" ${help('Look for changes now and connect to devices that are on, instead of waiting a few seconds.')}>Sync now</button>
            </div>
            <p class="sync-small">Your pages and pictures travel encrypted between your devices. The relay in the middle passes them on but cannot read them. It does see this device's internet address and when it syncs, and keeps no logs of them.</p>
            <details class="sync-details"><summary>Use a different relay</summary>
              <div class="sync-row">
                <input id="syncRelayIn" maxlength="200" spellcheck="false" aria-label="Relay address" ${help('Only if you run your own Verso relay (sync/relay.js). Every device must use the same one. Example: wss://relay.example.org')}>
                <button class="pbtn" id="syncRelaySave">Use this relay</button><button class="pbtn" id="syncRelayReset">Back to the standard relay</button>
              </div>
            </details>
          </section>
          <section class="sync-sec">
            <h3>Lately</h3>
            <ul class="sync-log" id="syncLog"></ul>
            <p class="sync-small" id="syncLogNone">Nothing yet.</p>
          </section>
        </div>
      </div>
    </div>
    <div class="modal-backdrop" id="syncPick" hidden>
      <div class="modal sync-modal sync-pick" role="dialog" aria-modal="true" aria-labelledby="spTitle">
        <header class="modal-head"><b id="spTitle"></b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="sp-top">
          <label class="sp-row"><input type="checkbox" id="spAll"><span ${help('Ticks every page and folder there is now. A page you make later syncs when it is in a ticked folder.')}>Everything here now</span></label>
          <input id="spFilter" class="sp-filter" autocomplete="off" spellcheck="false" placeholder="Filter…" aria-label="Filter pages and folders">
        </div>
        <ul class="sp-list" id="spList" aria-label="Folders and pages"></ul>
        <div class="sp-foot">
          <p class="sync-small" id="spHeld" hidden></p>
          <label class="sp-row"><input type="checkbox" id="spNew"><span ${help('Off: a new page or folder outside the ticked folders stays on this device until you tick it. On: it syncs by itself. When both devices have everything and this ticked, pins and the Bin sync as well.')}>Also new pages and folders outside the ticked ones</span></label>
          <label class="sp-row"><input type="checkbox" id="spTake"><span id="spTakeText" ${help('When someone ticks a page or folder for this device on the other one, it arrives here by itself. Off: only what is ticked here syncs.')}></span></label>
          <p class="sync-small">Unticking never deletes anything: both devices keep their copy, and changes stop travelling.</p>
          <p class="sync-msg bad" id="spMsg" role="status"></p>
          <div class="sync-row"><span class="sync-small" id="spSum"></span><span class="spacer"></span><button class="pbtn" id="spCancel">Cancel</button><button class="pbtn primary" id="spSave">Save</button></div>
        </div>
      </div>
    </div>`);

  // ------------------------------------------------------------------ talking to the engine
  const modal = $('syncModal');
  const isOpen = () => !modal.hidden;
  async function refresh() {
    let s;
    try { s = await (await V.api('GET', '/api/sync')).json(); } catch (e) { s = { available: false, why: e.message }; }
    st.s = s;
    paintDot(s);
    drawMarks();
    if (isOpen()) paint(s);
    const p = s.pairing;                 // just paired: the next step is choosing
    if (isOpen() && p && p.state === 'done' && p.id && st.asked !== p.time && Date.now() - p.time < 60000) { st.asked = p.time; openPick(p.id); }
    clearTimeout(st.timer);
    const fast = isOpen() || (s.pairing && ['waiting', 'joining'].includes(s.pairing.state));
    st.timer = setTimeout(refresh, fast ? 1500 : 15000);
  }
  async function act(action, args = {}, done) {
    if (st.busy) return;
    st.busy = true;
    try {
      const r = await V.jpost('/api/sync', { action, ...args });
      if (done) done(r.result);
    } catch (e) { msg(e.message, 'bad'); } finally { st.busy = false; refresh(); }
  }
  function msg(text, kind = '') { const m = $('syncMsg'); m.textContent = text || ''; m.className = 'sync-msg ' + kind; }

  // ------------------------------------------------------------------------- painting
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  /** " Relay limits: 512 KB/s, 500 MB a day." for whichever limits the relay has for this device. */
  const limitsText = l => {
    const parts = [l && l.rateKb ? `${l.rateKb} KB/s` : '', l && l.dailyMb ? `${l.dailyMb} MB a day` : ''].filter(Boolean);
    return parts.length ? ` Relay limits: ${parts.join(', ')}.` : '';
  };
  const ago = t => {
    if (!t) return 'never';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 10) return 'just now';
    if (s < 60) return `${s} s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };
  const host = url => { try { return new URL(url).host; } catch { return url; } };

  function paintDot(s) {
    const d = $('syncDot');
    let cls = '', tip = 'Sync';
    if (!s || s.available === false || s.running === false) { cls = 'bad'; tip = 'Sync is not running'; }
    else if (s.owner === false) { cls = 'busy'; tip = 'Sync runs in the other Verso app on this computer'; }
    else if (s.paused) { cls = 'busy'; tip = 'Sync is paused'; }
    else if (!s.relay || s.relay.state !== 'online') { cls = s.relay && s.relay.state === 'offline' ? 'bad' : 'busy'; tip = 'Sync: not connected'; }
    else if ((s.devices || []).some(x => x.connected)) { cls = 'ok'; tip = Object.keys(s.marks || {}).length ? 'Sync: connected and in step' : 'Sync: connected, nothing chosen to sync yet'; }
    else tip = (s.devices || []).length ? 'Sync: your other devices are off' : 'Sync: no devices paired yet';
    d.className = 'sync-dot ' + cls;
    if (me) { $('syncState').textContent = tip.replace(/^Sync: /, ''); me.title = `${me.dataset.who || 'Your account'} · ${tip}`; }
    else $('syncBtn').title = tip;
  }

  function paint(s) {
    const banner = $('syncBanner');
    const off = !s || s.available === false || s.running === false;
    banner.hidden = !(off || s.owner === false);
    banner.className = 'sync-banner' + (off ? ' bad' : '');
    banner.textContent = off ? (s && s.why) || 'Sync is not running.' : s.owner === false ? s.message : '';
    const standby = !off && s.owner === false;
    modal.querySelectorAll('#syncInvite, #syncJoin, #syncPause, #syncNow, #syncRelaySave, #syncRelayReset, #syncCodeIn, #syncRelayIn')
      .forEach(b => { b.disabled = off || standby; });
    if (off) return;
    if (s.me) {
      if (!st.editing) $('syncName').value = s.me.name;
      if ($('syncId').textContent !== s.me.shown) $('syncId').textContent = s.me.shown;
    }
    // devices (names come from other devices: text only); left alone while a Rename box is open
    const list = $('syncDevices');
    if (!st.renaming) list.replaceChildren();
    for (const d of st.renaming ? [] : s.devices || []) {
      const li = document.createElement('li');
      const info = document.createElement('span');
      const b = document.createElement('b'); b.textContent = d.name;
      const small = document.createElement('small');
      small.textContent = d.connected ? 'Connected: changes go across straight away'
        : d.online ? 'On, connecting…' : `Off or away · last in step ${ago(d.lastSync)}`;
      const what = document.createElement('small');
      what.textContent = `Syncs: ${summary(d)}`;
      info.append(b, small, what);
      const pick = document.createElement('button');
      pick.className = 'pbtn primary'; pick.textContent = 'Choose…';
      pick.dataset.help = 'Pick the folders and pages that sync with this device.';
      pick.onclick = () => openPick(d.id);
      const ren = document.createElement('button');
      ren.className = 'pbtn'; ren.textContent = 'Rename';
      ren.onclick = () => {          // rename in place (no prompt(): the desktop app has none)
        st.renaming = true;
        const box = document.createElement('input');
        box.value = d.name; box.maxLength = 60; box.setAttribute('aria-label', 'New name for this device');
        const ok = document.createElement('button');
        ok.className = 'pbtn primary'; ok.textContent = 'Save';
        const done = save => {
          st.renaming = false;
          if (save && box.value.trim() && box.value.trim() !== d.name) act('renameDevice', { id: d.id, name: box.value.trim() });
          else refresh();
        };
        ok.onclick = () => done(true);
        box.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
        li.replaceChildren(box, ok);
        box.focus(); box.select();
      };
      const rm = document.createElement('button');
      rm.className = 'pbtn'; rm.textContent = 'Remove';
      rm.dataset.help = 'Stop syncing with this device. Pages already on it stay there. To sync again, pair it again.';
      rm.onclick = () => V.confirmClick(rm, 'Remove? Click again', () => act('remove', { id: d.id }, () => toast(`Removed ${d.name}`)));
      li.append(info, pick, ren, rm);
      list.append(li);
    }
    $('syncNone').hidden = !!(s.devices || []).length;
    // pairing
    const inv = s.invite;
    $('syncCode').hidden = !inv; $('syncCodeLeft').hidden = !inv; $('syncCopy').hidden = !inv; $('syncCancel').hidden = !inv && !(s.pairing && s.pairing.state === 'joining');
    $('syncInvite').textContent = inv ? 'New code' : 'Show a code';
    if (inv) {
      if ($('syncCode').textContent !== inv.code) $('syncCode').textContent = inv.code;   // same text: leave a selection alone
      const left = Math.max(0, Math.round((inv.expires - Date.now()) / 1000));
      $('syncCodeLeft').textContent = `Waiting for the other device · works for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} more`;
    }
    const p = s.pairing;
    if (p && p.state !== 'waiting' && Date.now() - p.time < 5 * 60 * 1000) msg(p.message, p.state === 'failed' ? 'bad' : p.state === 'done' ? 'ok' : '');
    else if (!st.localMsg) msg('');
    // relay
    const r = s.relay || {};
    const where = r.default ? 'the Verso relay' : host(r.url);
    $('syncRelay').textContent = s.paused ? 'Sync is paused on this device.'
      : r.state === 'online' ? `Connected to ${where}.${limitsText(r.limits)}`
      : r.state === 'connecting' ? `Connecting to ${where}…`
      : `Can't reach ${where}${r.error ? ` (${r.error})` : ''}. Trying again by itself.`;
    $('syncPause').textContent = s.paused ? 'Resume sync' : 'Pause sync';
    const c = s.counts;
    $('syncWhat').textContent = !c ? '' : [`This library: ${plural(c.pages, 'page')}`, plural(c.pictures, 'picture or file', 'pictures and files'),
      plural(c.versions, 'History version'), `${c.bin} in the Bin`].join(' · ')
      + (s.left ? `. Bringing over ${plural(s.left, 'more file')}…` : '');
    const sp = s.spent;
    $('syncSpent').hidden = !sp;
    if (sp) {
      const when = new Date(sp.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      const who = [sp.mine ? 'This device' : '', ...(sp.names || [])].filter(Boolean).join(' and ');
      $('syncSpent').textContent = `${who} sent as much as the relay allows in a day. Sync carries on by itself from ${when}.`;
    }
    if (document.activeElement !== $('syncRelayIn')) $('syncRelayIn').value = r.url || '';
    // activity
    const log = $('syncLog');
    log.replaceChildren();
    for (const a of (s.activity || []).slice(0, 15)) {
      const li = document.createElement('li');
      li.className = a.kind || '';
      const t = document.createElement('time');
      t.textContent = new Date(a.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const span = document.createElement('span'); span.textContent = a.text;
      li.append(t, span);
      log.append(li);
    }
    $('syncLogNone').hidden = !!(s.activity || []).length;
  }

  // ------------------------------------------------------------- choosing what syncs (the rules: sync/picks.js)
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k), low = s => s.toLowerCase();
  const inside = (f, g) => f === g || f.startsWith(g + '/');
  const parentOf = g => (g.includes('/') ? g.slice(0, g.lastIndexOf('/')) : '');
  const folderOn = (p, g) => { for (let f = low(g || ''); f; f = parentOf(f)) if (has(p.folders, f)) return p.folders[f]; return p.every || undefined; };
  const pageOn = (p, n, g) => (has(p.pages, n) ? p.pages[n] : folderOn(p, g));
  const pagesIn = g => V.state.docs.filter(d => d.group && inside(low(d.group), low(g)));
  function setPage(p, d, on) { delete p.pages[d.name]; if (pageOn(p, d.name, d.group) !== on) p.pages[d.name] = on; }
  function setFolder(p, g, on) {
    for (const k of Object.keys(p.folders)) if (inside(k, low(g))) delete p.folders[k];
    for (const d of pagesIn(g)) delete p.pages[d.name];
    if (folderOn(p, g) !== on) p.folders[low(g)] = on;
  }
  const ticked = p => ({ groups: V.state.groups.filter(g => folderOn(p, g) === true), docs: V.state.docs.filter(d => pageOn(p, d.name, d.group) === true) });
  /** Is every page and folder there is now ticked? */
  function allOn(p) {
    const on = ticked(p);
    return on.groups.length + on.docs.length > 0 && on.groups.length === V.state.groups.length && on.docs.length === V.state.docs.length;
  }
  /** Tick or untick every page and folder there is now. Unticked is "left out" when new pages sync (or did until now), else just not chosen. */
  function setAll(p, on) {
    const bare = !on && !p.every && !pk.base.every;
    if (on) for (const m of [p.folders, p.pages]) for (const k of Object.keys(m)) if (m[k] === false) delete m[k];      // also of pages that are gone: nothing is left out now
    for (const g of V.state.groups.filter(x => !parentOf(x))) { setFolder(p, g, on); if (bare) delete p.folders[low(g)]; }
    for (const d of V.state.docs) { if (!d.group) setPage(p, d, on); if (bare) delete p.pages[d.name]; }
  }
  /** New pages and folders too, or not: what is there now stays as it is (sync/picks.js setNew). */
  function setNew(p, on) {
    const was = ticked(p), off = pk.off;
    p.every = on;
    if (!on) for (const k of ['folders', 'pages']) for (const n of off[k]) if (p[k][n] === false) delete p[k][n];      // only written when it was switched on just now
    for (const g of [...V.state.groups].sort((a, b) => a.length - b.length)) { const v = was.groups.includes(g); if ((folderOn(p, g) === true) !== v) { p.folders[low(g)] = v; if (!v) off.folders.push(low(g)); } }
    const pages = new Set(was.docs.map(d => d.name));
    for (const d of V.state.docs) { const v = pages.has(d.name); if ((pageOn(p, d.name, d.group) === true) !== v) { p.pages[d.name] = v; if (!v) off.pages.push(d.name); } }
  }
  /** "everything here now", "2 folders and 3 pages, and what is new", "nothing yet". */
  function summary(d) {
    const p = d.pick, { groups, docs } = ticked(p);
    if (allOn(p)) return p.every ? 'everything, and what is new' : 'everything here now';
    const f = groups.filter(g => !parentOf(g) || folderOn(p, parentOf(g)) !== true).length;
    const n = docs.filter(x => !x.group || folderOn(p, x.group) !== true).length;
    return [[f && plural(f, 'folder'), n && plural(n, 'page')].filter(Boolean).join(' and '), p.every && 'what is new'].filter(Boolean).join(', and ') || 'nothing yet';
  }

  const pk = { id: null, pick: null, open: new Set() }, pickModal = $('syncPick');
  function openPick(id) {
    const d = (st.s && st.s.devices || []).find(x => x.id === id);
    if (!d) return;
    pk.id = id; pk.open.clear();
    pk.pick = { every: d.pick.every, take: d.pick.take !== false, folders: { ...d.pick.folders }, pages: { ...d.pick.pages } };
    pk.base = JSON.parse(JSON.stringify(pk.pick));
    pk.off = { folders: [], pages: [] };
    pk.held = new Set(d.held || []);
    $('spTitle').textContent = `What to sync with ${d.name}`;
    $('spTakeText').textContent = `Also take what ${d.name} shares with this device`;
    const held = d.held || [];
    $('spHeld').hidden = !held.length;
    $('spHeld').textContent = held.length ? `${d.name} also offers ${held.length === 1 ? 'a page' : `${held.length} pages`} you already have here: ${held.slice(0, 5).join(', ')}${held.length > 5 ? '…' : ''}. Tick ${held.length === 1 ? 'it' : 'them'} to join the two (the newer text wins, the other goes to History).` : '';
    $('spMsg').textContent = ''; $('spFilter').value = '';
    pickModal.hidden = false;
    drawPick();
    $('spAll').focus();
  }
  function closePick() { pickModal.hidden = true; if (isOpen()) modal.querySelector('[data-close]').focus(); else V.src.focus(); }
  function drawPick() {
    const p = pk.pick, q = low($('spFilter').value.trim()), list = $('spList'), at = list.scrollTop, rows = [];
    const focus = list.contains(document.activeElement) ? document.activeElement.closest('li').dataset.key + '|' + document.activeElement.tagName : '';
    const on = ticked(p), n = on.docs.length;
    $('spAll').checked = allOn(p); $('spAll').indeterminate = !allOn(p) && n + on.groups.length > 0;
    $('spNew').checked = !!p.every;
    $('spTake').checked = p.take;
    const line = (key, depth, name, on, mixed, set, fold) => {
      const li = document.createElement('li'); li.dataset.key = key; li.style.setProperty('--ind', depth * 20 + 'px');
      const f = document.createElement(fold ? 'button' : 'span'); f.className = 'sp-fold';
      if (fold) { f.textContent = fold.open ? '−' : '+'; f.setAttribute('aria-label', `${fold.open ? 'Fold away' : 'Show what is in'} ${name}`); f.setAttribute('aria-expanded', String(fold.open)); f.onclick = fold.run; }
      const label = document.createElement('label'), box = document.createElement('input'), span = document.createElement('span');
      box.type = 'checkbox'; box.checked = on === true; box.indeterminate = mixed;
      box.onchange = () => { set(mixed ? true : box.checked); drawPick(); };
      span.textContent = name; if (fold) span.className = 'sp-folder';
      label.append(box, span); li.append(f, label); rows.push(li);
    };
    const pageLine = (d, depth) => line('p:' + d.name, depth, d.name, pageOn(p, d.name, d.group), false, on => setPage(p, d, on));
    const byName = (a, b) => a.name.localeCompare(b.name);
    const walk = (parent, depth) => {
      for (const g of V.state.groups.filter(x => parentOf(x) === parent).sort((a, b) => a.localeCompare(b))) {
        const all = pagesIn(g), hit = low(g).includes(q), shown = hit ? all : all.filter(d => low(d.name).includes(q));
        if (q && !hit && !shown.length) continue;
        const on = folderOn(p, g), parts = [...all.map(d => pageOn(p, d.name, d.group)), ...V.state.groups.filter(x => x !== g && inside(x, g)).map(x => folderOn(p, x))];
        const mixed = parts.some(v => (v === true) !== (on === true));
        const open = !!q || pk.open.has(g);
        line('f:' + g, depth, g.split('/').pop(), on, mixed, v => setFolder(p, g, v), { open, run: () => { if (pk.open.has(g)) pk.open.delete(g); else pk.open.add(g); drawPick(); } });
        if (!open) continue;
        walk(g, depth + 1);
        for (const d of shown.filter(x => x.group === g).sort(byName)) pageLine(d, depth + 1);
      }
    };
    walk('', 0);
    for (const d of V.state.docs.filter(x => !x.group && low(x.name).includes(q)).sort(byName)) pageLine(d, 0);
    list.replaceChildren(...rows);
    if (!rows.length) { const li = document.createElement('li'); li.className = 'sp-none'; li.textContent = q ? 'No matches' : 'No pages yet'; list.append(li); }
    list.scrollTop = at;
    if (focus) { const i = focus.lastIndexOf('|'), li = rows.find(r => r.dataset.key === focus.slice(0, i)); if (li) li.querySelector(focus.slice(i + 1).toLowerCase())?.focus(); }
    $('spSum').textContent = `${n} of ${plural(V.state.docs.length, 'page')} chosen`;
  }
  $('spAll').onchange = () => { setAll(pk.pick, $('spAll').checked); drawPick(); };
  $('spNew').onchange = () => { setNew(pk.pick, $('spNew').checked); drawPick(); };
  $('spTake').onchange = () => { pk.pick.take = $('spTake').checked; };
  $('spFilter').oninput = drawPick;
  $('spCancel').onclick = closePick;
  pickModal.querySelector('[data-close]').onclick = closePick;
  pickModal.addEventListener('mousedown', e => { if (e.target === pickModal) closePick(); });
  pickModal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closePick(); } });
  $('spSave').onclick = async () => {
    try { await V.jpost('/api/sync', { action: 'choose', id: pk.id, pick: pk.pick, base: pk.base }); } catch (e) { $('spMsg').textContent = e.message; return; }
    closePick(); toast('Saved what syncs'); refresh();
  };

  // right-click a page or folder: on or off for each device
  const canMark = () => st.s && st.s.available !== false && st.s.owner !== false && (st.s.devices || []).length;
  async function mark(d, what, name, on) {
    try { await V.jpost('/api/sync', { action: 'mark', id: d.id, [what]: name, on }); } catch (e) { return toast(e.message, 5000); }
    toast(on ? `“${name.split('/').pop()}” now syncs with ${d.name}` : `“${name.split('/').pop()}” no longer syncs with ${d.name}. Both keep their copy.`, 4000);
    refresh();
  }
  const items = (what, name, isOn) => (canMark() ? ['-', ...st.s.devices.slice(0, 8).map(d => {
    const on = isOn(d.pick) === true;
    return { label: `Sync with ${d.name}`, checked: on, run: () => mark(d, what, name, !on) };
  })] : []);
  V.menuExtras.page.push(name => items('page', name, p => pageOn(p, name, (V.state.docs.find(d => d.name === name) || {}).group)));
  V.menuExtras.folder.push(g => items('folder', g, p => folderOn(p, g)));

  // the marks on the rows: ✓ = on every device it syncs with, arrows = on its way, – = not taken there
  const ICON = {
    s: '<path d="M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2zm3.9 5.2-4.6 4.8L4.2 8.3l1.1-1.2 2 1.9 3.5-3.7z"/>',
    w: '<path d="M8 2.5c1.6 0 3 .7 4 1.8V2.2h1.6v5H8.700V5.600h2.200A3.900 3.900 0 0 0 4.200 7H2.600A5.500 5.500 0 0 1 8 2.500zM13.400 9A5.500 5.500 0 0 1 4 11.700v2.100H2.400v-5h4.900v1.600H5.100A3.900 3.900 0 0 0 11.800 9z"/>',
    n: '<path d="M8 1.200a6.800 6.800 0 1 0 0 13.600A6.800 6.800 0 0 0 8 1.200zM4.300 7.100h7.400v1.800H4.300z"/>',
  };
  function markOf(letters, extra = '') {
    const k = letters.includes('w') ? 'w' : letters.includes('n') ? 'n' : 's', s = document.createElement('span');
    s.className = 'sync-mark ' + k;
    s.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${ICON[k]}</svg>`;
    const names = ch => st.s.devices.filter((d, i) => letters[i] === ch).map(d => d.name).join(', ');
    s.title = extra || [names('s') && `Synced: ${names('s')} has this text`, names('w') && `Waiting to reach ${names('w')}`, names('n') && `Not synced there: ${names('n')} has its own page of this name, or stopped taking it`].filter(Boolean).join('\n');
    s.setAttribute('role', 'img'); s.setAttribute('aria-label', s.title);
    return s;
  }
  function drawMarks() {
    document.querySelectorAll('#docList .sync-mark').forEach(m => m.remove());
    const s = st.s;
    if (!s || !s.marks || !(s.devices || []).length) return;
    for (const li of document.querySelectorAll('#docList li[data-name]:not(.shared-item)')) {
      if (has(s.marks, li.dataset.name)) li.querySelector('.dtime')?.append(markOf(s.marks[li.dataset.name]));
    }
    for (const li of document.querySelectorAll('#docList li[data-group]')) {
      const on = s.devices.filter(d => folderOn(d.pick, li.dataset.group) === true);
      if (!on.length) continue;
      const all = pagesIn(li.dataset.group).map(d => (has(s.marks, d.name) ? s.marks[d.name] : '')).join('');
      li.querySelector('.gcount')?.after(markOf(all.includes('w') ? 'w' : 's', `This folder syncs with ${on.map(d => d.name).join(', ')}${all.includes('w') ? ' (some pages are still on their way)' : ''}`));
    }
  }
  V.extHooks.listDrawn = drawMarks;

  // ------------------------------------------------------------------------- controls
  function open() {
    modal.hidden = false;
    st.localMsg = false;
    if (st.s) paint(st.s);
    refresh();
    modal.querySelector('[data-close]').focus();   // not the name box: its help bubble would pop up at once
  }
  function close() { modal.hidden = true; st.editing = false; st.renaming = false; V.src.focus(); }
  $('syncBtn').onclick = () => { if (me) $('accountMenu').hidden = true; open(); };
  modal.addEventListener('mousedown', e => { if (e.target === modal) close(); });
  modal.querySelector('[data-close]').onclick = close;
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

  $('syncName').addEventListener('focus', () => { st.editing = true; });
  $('syncName').addEventListener('blur', () => { st.editing = false; });
  const saveName = () => {
    const name = $('syncName').value.trim();
    if (!name) return msg('Give this device a name', 'bad');
    act('setName', { name }, () => toast('Name saved'));
  };
  $('syncNameSave').onclick = saveName;
  $('syncName').addEventListener('keydown', e => { if (e.key === 'Enter') saveName(); });

  // Copy the code: the clipboard API where the page is secure (https, localhost, the desktop app), else select + copy.
  $('syncCopy').onclick = async () => {
    const code = $('syncCode').textContent;
    if (!code) return;
    try { await navigator.clipboard.writeText(code); return toast('Code copied'); } catch { /* fall back below */ }
    const r = document.createRange(); r.selectNodeContents($('syncCode'));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    toast(ok ? 'Code copied' : 'Could not copy: the code is selected, press Ctrl+C');
  };
  $('syncInvite').onclick = () => { st.localMsg = false; act('invite', {}, () => msg('Type this code into Sync on the other device.')); };
  $('syncCancel').onclick = () => act('cancelInvite', {}, () => msg(''));
  const join = () => {
    const code = $('syncCodeIn').value.trim();
    if (!code) return msg('Type the code the other device shows', 'bad');
    act('join', { code }, () => { $('syncCodeIn').value = ''; msg('Connecting to the other device…'); });
  };
  $('syncJoin').onclick = join;
  $('syncCodeIn').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
  $('syncPause').onclick = () => act(st.s && st.s.paused ? 'resume' : 'pause');
  $('syncNow').onclick = () => act('syncNow', {}, () => toast('Looking for changes'));
  $('syncRelaySave').onclick = () => act('setRelay', { url: $('syncRelayIn').value.trim() }, () => toast('Relay changed'));
  $('syncRelayReset').onclick = () => act('setRelay', { url: '' }, () => toast('Back to the standard relay'));

  // tell the page about a sync that just changed the open page sooner than its 1-minute check
  let lastSeen = 0;
  setInterval(() => {
    const a = st.s && st.s.activity && st.s.activity[0];
    if (a && a.time > lastSeen) { if (lastSeen) { V.checkExternal(); V.loadList(); } lastSeen = a.time; }
  }, 2000);

  V.extHooks.sync = { refresh };
  refresh();
})();
