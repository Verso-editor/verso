/*
 * Sync add-on, the editor part (extensions/sync/manifest.json; the engine is sync/agent.js, run by the
 * web server or the desktop app). A "Sync" button in the top bar with a status dot, and the Sync dialog:
 * this device, paired devices, pairing with a code (show one here, or type the other device's), the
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
  $('exportBtn').closest('.menu-wrap').insertAdjacentHTML('afterend', `
      <button class="btn sync-btn" id="syncBtn" ${help('Sync: keep your pages the same on your other devices. The dot: coloured = connected, yellow = connecting or paused, red = a problem.')}><span class="sync-dot" id="syncDot" aria-hidden="true"></span><span>Sync</span></button>`);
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
            <p class="sync-small" id="syncWhat" ${help('Pages, folders, pins, pictures, History and the Bin all sync. Settings such as looks and add-ons stay on each device.')}></p>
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
    </div>`);

  // ------------------------------------------------------------------ talking to the engine
  const modal = $('syncModal');
  const isOpen = () => !modal.hidden;
  async function refresh() {
    let s;
    try { s = await (await V.api('GET', '/api/sync')).json(); } catch (e) { s = { available: false, why: e.message }; }
    st.s = s;
    paintDot(s);
    if (isOpen()) paint(s);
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
    else if ((s.devices || []).some(x => x.connected)) { cls = 'ok'; tip = 'Sync: connected and in step'; }
    else tip = (s.devices || []).length ? 'Sync: your other devices are off' : 'Sync: no devices paired yet';
    d.className = 'sync-dot ' + cls;
    $('syncBtn').title = tip;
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
      info.append(b, small);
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
      li.append(info, ren, rm);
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

  // ------------------------------------------------------------------------- controls
  function open() {
    modal.hidden = false;
    st.localMsg = false;
    if (st.s) paint(st.s);
    refresh();
    modal.querySelector('[data-close]').focus();   // not the name box: its help bubble would pop up at once
  }
  function close() { modal.hidden = true; st.editing = false; st.renaming = false; V.src.focus(); }
  $('syncBtn').onclick = open;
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
