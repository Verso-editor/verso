/* Verso - locked pages: a page encrypted with a password, in the web app and the desktop app alike.
 * The text is locked and unlocked here in the editor (Web Crypto: PBKDF2-SHA-256, 600,000 rounds ->
 * AES-256-GCM), so the server, the library folder, backups, History and Sync only ever hold the locked form.
 * The password is never stored or sent anywhere. Forgotten = the page can't be read by anyone.
 *
 * On disk a locked page is:
 *   locked: verso 1
 *   This page is locked with a password. Open it in Verso to read it.
 *   data: <base64 of {"v":1,"n":rounds,"s":salt,"i":iv,"c":ciphertext}>
 * The page's NAME stays readable (it is the file name). Search, to-dos, links and tags skip locked pages.
 * Unlocked pages stay unlocked in this window until "Lock now" or the window closes (keys in memory only). */
(() => {
  'use strict';
  const P = window.VersoApp;
  if (!P) return;
  const $ = id => document.getElementById(id);
  const HEAD = 'locked: verso 1\n';
  const ROUNDS = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  const isLocked = raw => typeof raw === 'string' && raw.startsWith(HEAD);
  function parse(raw) {
    const line = raw.split('\n').find(l => l.startsWith('data: '));
    const j = JSON.parse(atob(line.slice(6).trim()));
    if (j.v !== 1 || !Number.isInteger(j.n) || j.n < 100000 || j.n > 10000000) throw new Error('unknown lock');
    return { n: j.n, salt: unb64(j.s), iv: unb64(j.i), ct: unb64(j.c), saltKey: j.s };
  }
  async function derive(password, salt, n) {
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: n }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(text, lk) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, lk.key, enc.encode(text)));
    const data = btoa(JSON.stringify({ v: 1, n: lk.n, s: b64(lk.salt), i: b64(iv), c: b64(ct) }));
    return `${HEAD}This page is locked with a password. Open it in Verso to read it.\ndata: ${data}\n`;
  }
  async function open(p, key) {
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: p.iv }, key, p.ct));
  }

  // keys by salt (one per lock, so a renamed or copied page needs no new password); which open page uses which
  const keys = new Map();          // salt (base64) -> { key, salt, n }
  const pages = new Map();         // page name -> salt (base64), for pages unlocked in this window
  const tried = [];                // passwords typed in this window, tried on the next locked page first (max 3)

  async function unlockWith(p, password) {
    const key = await derive(password, p.salt, p.n);
    const text = await open(p, key);           // throws on a wrong password (GCM tag)
    keys.set(p.saltKey, { key, salt: p.salt, n: p.n });
    return text;
  }

  // ------------------------------------------------------------- the window
  let ask = null;
  /** mode: 'unlock' | 'lock' | 'remove'. Resolves with { password, history } or null (closed). */
  function dialog(mode, name) {
    $('lockTitle').textContent = { unlock: `“${name}” is locked`, lock: `Lock “${name}”`, remove: `Remove the lock from “${name}”` }[mode];
    $('lockNote').textContent = {
      unlock: 'Type the password to read and edit this page here.',
      lock: 'Only someone with the password can read this page: it is locked here, before it is saved, so the library folder, backups and Sync only hold the locked form. Write the password down somewhere safe. If it is forgotten, nobody can get the page back, not even with a backup. The page’s name stays visible.',
      remove: 'The page will be saved as normal text again. Type its password to confirm.',
    }[mode];
    $('lockPw2Row').hidden = mode !== 'lock';
    $('lockHistRow').hidden = mode !== 'lock';
    $('lockGo').textContent = { unlock: 'Unlock', lock: 'Lock the page', remove: 'Remove the lock' }[mode];
    $('lockPw').value = ''; $('lockPw2').value = ''; $('lockErr').textContent = '';
    $('lockPw').autocomplete = mode === 'lock' ? 'new-password' : 'current-password';
    P.openModal('lockModal');
    $('lockPw').focus();
    return new Promise(resolve => { ask = { mode, resolve }; });
  }
  const watch = new MutationObserver(() => { if ($('lockModal').hidden && ask) { const a = ask; ask = null; a.resolve(null); } });
  watch.observe($('lockModal'), { attributes: true, attributeFilter: ['hidden'] });
  $('lockForm').addEventListener('submit', e => {
    e.preventDefault();
    if (!ask) return;
    const pw = $('lockPw').value;
    if (ask.mode === 'lock') {
      if (pw.length < 8) { $('lockErr').textContent = 'Use at least 8 characters. A few unrelated words are easy to remember and hard to guess.'; return; }
      if (pw !== $('lockPw2').value) { $('lockErr').textContent = 'The two passwords are not the same.'; return; }
    } else if (!pw) { $('lockErr').textContent = 'Type the password.'; return; }
    const a = ask; ask = null;
    a.resolve({ password: pw, history: $('lockHist').checked, fail: msg => { ask = a; $('lockErr').textContent = msg; } });
  });

  /** Ask until the password is right (or the window is closed): the page's text, or null. */
  async function askToUnlock(name, p) {
    for (const pw of tried) { try { return await unlockWith(p, pw); } catch { /* not this one */ } }
    let got = await dialog('unlock', name);
    while (got) {
      $('lockGo').disabled = true; $('lockErr').textContent = 'Unlocking…';
      try {
        const text = await unlockWith(p, got.password);
        remember(got.password);
        $('lockGo').disabled = false;
        P.closeModal('lockModal');
        return text;
      } catch {
        $('lockGo').disabled = false;
        got = await retry(got, 'That password is not right.');
      }
    }
    return null;
  }
  /** Show `msg` in the open window and wait for the next try (null = closed). */
  const retry = (got, msg) => { got.fail(msg); return new Promise(resolve => { ask.resolve = resolve; }); };
  const remember = pw => { if (!tried.includes(pw)) { tried.unshift(pw); tried.length = Math.min(tried.length, 3); } };

  // --------------------------------------------------------------- the codec
  // app.js reads and writes every page through these (docCodec): open, save, reload, History, conflicts.
  P.docCodec.read = async (name, raw, opts = {}) => {
    if (!isLocked(raw)) { if (!opts.quiet) pages.delete(name); return raw; }
    let p;
    try { p = parse(raw); } catch { P.toast('This locked page is damaged or from a newer Verso.', 6000); return null; }
    const known = keys.get(p.saltKey);
    if (known) {
      try { const text = await open(p, known.key); if (!opts.quiet) pages.set(name, p.saltKey); return text; } catch { /* changed password elsewhere */ }
    }
    if (opts.quiet) return null;          // History: never asks, shows "locked version" instead
    const text = await askToUnlock(name, p);
    if (text != null) pages.set(name, p.saltKey);
    return text;
  };
  P.docCodec.write = async (name, text) => {
    const salt = pages.get(name);
    const lk = salt && keys.get(salt);
    if (salt && !lk) throw new Error('this page is locked: unlock it again');
    return lk ? seal(text, lk) : text;
  };
  P.docCodec.plain = name => !pages.has(name);
  window.addEventListener('verso:rename', e => {
    const { from, to } = e.detail;
    if (pages.has(from)) { pages.set(to, pages.get(from)); pages.delete(from); }
  });

  // ------------------------------------------------------------- the button
  const btn = $('lockBtn');
  function paint() {
    const name = P.state.current, locked = pages.has(name);
    btn.hidden = !name || name === P.GUIDE || P.isShared(name);
    btn.textContent = locked ? '🔒 Locked' : 'Lock';
    btn.classList.toggle('on', locked);
    btn.setAttribute('aria-pressed', locked);
    btn.dataset.help = locked
      ? 'This page is locked with a password and unlocked in this window. Click to lock it now, change its password or remove the lock.'
      : 'Lock this page with a password: only someone who knows it can read the page, also in backups and on synced devices.';
  }
  window.addEventListener('verso:doc', paint);
  window.addEventListener('verso:rename', paint);

  /** Lock the open page, or give it a new password (it stays locked with the old one until the new one is saved). */
  async function lockPage() {
    const name = P.state.current, before = pages.get(name);
    await P.save();
    let got = await dialog('lock', name);
    while (got) {
      $('lockGo').disabled = true; $('lockErr').textContent = 'Locking…';
      try {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const lk = { key: await derive(got.password, salt, ROUNDS), salt, n: ROUNDS };
        const saltKey = b64(salt);
        keys.set(saltKey, lk);
        pages.set(name, saltKey);
        P.state.saved = null;                // save it now, locked
        await P.save();
        if (P.state.saved == null) throw new Error('it could not be saved');
        remember(got.password);
        if (got.history) {
          try { await P.jpost('/api/history/clear', { name }); } catch (e) { P.toast('Locked, but its earlier versions could not be deleted: ' + e.message, 7000); }
        }
        $('lockGo').disabled = false;
        P.closeModal('lockModal');
        P.toast(`“${name}” is locked. Keep the password safe: without it, nobody can open the page.`, 6000);
        paint();
        return;
      } catch (e) {
        if (before) pages.set(name, before); else pages.delete(name);
        $('lockGo').disabled = false;
        got = await retry(got, 'Could not lock it: ' + e.message);
      }
    }
    paint();
  }

  async function removeLock() {
    const name = P.state.current, saltKey = pages.get(name);
    let got = await dialog('remove', name);
    while (got) {
      try {
        const raw = await (await P.api('GET', '/api/docs/' + encodeURIComponent(name))).text();
        const p = parse(raw);
        await open(p, await derive(got.password, p.salt, p.n));          // the password really is right
      } catch { got = await retry(got, 'That password is not right.'); continue; }
      pages.delete(name);
      P.state.saved = null;
      await P.save();
      P.closeModal('lockModal');
      P.toast(`“${name}” is not locked any more. Earlier locked versions stay locked in its History.`, 6000);
      if (![...pages.values()].includes(saltKey)) keys.delete(saltKey);
      break;
    }
    paint();
  }

  /** Hide every unlocked page again: keys forgotten, the open page closed. */
  async function lockNow() {
    await P.save();
    keys.clear(); pages.clear(); tried.length = 0;
    const name = P.state.current;
    await P.openGuide();
    P.toast(`Locked again. Opening “${name}” asks for the password.`, 4000);
  }

  btn.addEventListener('click', e => {
    if (!pages.has(P.state.current)) { lockPage(); return; }
    P.contextMenu(e, [
      { label: 'Lock now (hide it again)', run: lockNow },
      { label: 'Change the password…', run: lockPage },
      { label: 'Remove the lock…', run: removeLock },
    ]);
  });
  paint();
  window.VersoLock = { isLocked, lockPage, removeLock, lockNow, HEAD };
})();
