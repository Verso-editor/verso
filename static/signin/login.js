/*
 * The Verso sign-in page (static/signin/login.html), shown by server.py instead of the editor while
 * sign-in is on and this browser has no session. Step 1: name + password. Step 2 (if any is on): an
 * authenticator-app code, an emailed code, a passkey, or a backup code. Success sets an HttpOnly
 * session cookie (the page never sees it) and reloads into the editor.
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const WAYS = { totp: 'App code', email: 'Email code', passkey: 'Passkey', backup: 'Backup code' };
  const st = { ticket: '', busy: false };

  async function post(path, body) {
    const res = await fetch('/api/auth/' + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'X-Verso': '1', 'Content-Type': 'application/json' },
    });
    let data = {};
    try { data = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { data });
    return data;
  }
  function say(text, good = false) { $('msg').textContent = text; $('msg').classList.toggle('good', good); }
  /** Run one request at a time; errors show under the form. */
  async function busy(fn) {
    if (st.busy) return;
    st.busy = true;
    document.body.classList.add('busy');
    try { await fn(); } catch (e) {
      say(e.message);
      if (e.data?.restart) restart(false);
    } finally { st.busy = false; document.body.classList.remove('busy'); }
  }
  const done = () => { say('Signed in. Opening Verso…', true); location.replace('/'); };

  $('pwForm').addEventListener('submit', e => {
    e.preventDefault();
    const user = $('user').value.trim(), password = $('password').value;
    if (!user || !password) { say('Fill in your name and password.'); return; }
    busy(async () => {
      const r = await post('login', { user, password });
      $('password').value = '';
      if (r.step !== 'second') { done(); return; }
      st.ticket = r.ticket;
      second(r);
    });
  });

  // Opened from another app, a link or the home screen, the browser leaves the (SameSite=Strict) cookie out of that first
  // request, so a signed-in device lands here too. Asked from this page the cookie does go along: then open Verso.
  (async () => {
    const KEY = 'verso.reopened', last = +sessionStorage.getItem(KEY) || 0;
    if (location.hash.startsWith('#invite=') || Date.now() - last < 10000) return;      // never round in circles
    const s = await (await fetch('/api/auth/state')).json();
    if (!s.signedIn || st.busy || st.ticket) return;
    sessionStorage.setItem(KEY, Date.now());
    done();
  })().catch(() => { /* no answer: the form is there */ });

  function second(r) {
    const ways = [...r.methods, ...(r.backup ? ['backup'] : [])];
    $('pwForm').hidden = true;
    $('second').hidden = false;
    $('signinTitle').textContent = 'Two-step sign-in';
    $('emailTo').textContent = r.email || '';
    $('ways').replaceChildren(...ways.map(w => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.way = w; b.textContent = WAYS[w]; b.setAttribute('role', 'tab');
      b.onclick = () => pick(w);
      return b;
    }));
    // a passkey that was added at another address (e.g. a proxy name) cannot work here: start with another way
    const first = ways.find(w => w !== 'passkey' || r.passkeyHere) || ways[0];
    say(r.methods.includes('passkey') && !r.passkeyHere ? 'Your passkeys were added at another address, so they cannot be used here.' : '');
    pick(first);
  }
  function pick(w) {
    document.querySelectorAll('#ways button').forEach(b => { b.classList.toggle('on', b.dataset.way === w); b.setAttribute('aria-selected', b.dataset.way === w); });
    document.querySelectorAll('.signin-way').forEach(f => { f.hidden = f.dataset.way !== w; });
    const box = document.querySelector(`.signin-way[data-way="${w}"] input`);
    if (box) box.focus(); else $('passkeyGo').focus();
  }
  function restart(clear = true) {
    st.ticket = '';
    $('second').hidden = true;
    $('pwForm').hidden = false;
    $('signinTitle').textContent = 'Sign in';
    document.querySelectorAll('.signin-way input').forEach(i => { i.value = ''; });
    if (clear) say('');
    $('password').focus();
  }
  $('restart').onclick = () => restart();

  const verify = (method, extra) => busy(async () => { await post('verify', { ticket: st.ticket, method, ...extra }); done(); });
  $('totpForm').addEventListener('submit', e => { e.preventDefault(); verify('totp', { code: $('totpCode').value }); });
  $('emailForm').addEventListener('submit', e => { e.preventDefault(); verify('email', { code: $('emailCode').value }); });
  $('backupForm').addEventListener('submit', e => { e.preventDefault(); verify('backup', { code: $('backupCode').value }); });
  $('emailSend').onclick = () => busy(async () => {
    const r = await post('email-code', { ticket: st.ticket });
    say(`Sent to ${r.to}. It can take a minute to arrive.`, true);
    $('emailCode').focus();
  });

  // ---------------------------------------------------------------- forgotten password
  function forgot(show) {
    $('forgotForm').hidden = !show;
    $('pwForm').hidden = show;
    $('signinTitle').textContent = show ? 'New password' : 'Sign in';
    say('');
    if (show) {
      $('fUser').value = $('user').value.trim();
      ($('fUser').value ? $('fSend') : $('fUser')).focus();
    } else {
      ['fCode', 'fSecond', 'fPw', 'fPw2'].forEach(i => { $(i).value = ''; });
      $('fSecondRow').hidden = true;
      $('password').focus();
    }
  }
  $('forgotGo').onclick = () => forgot(true);
  $('forgotBack').onclick = () => forgot(false);
  $('fSend').onclick = () => {
    const user = $('fUser').value.trim();
    if (!user) { say('Fill in your name.'); $('fUser').focus(); return; }
    busy(async () => {
      await post('forgot', { user });
      say('If that name is right, a code is on its way to your email. It can take a minute, and works for 10 minutes. Nothing after a few minutes? Check the spam folder, or wait 30 seconds and ask again.', true);
      $('fCode').focus();
    });
  };
  $('forgotForm').addEventListener('submit', e => {
    e.preventDefault();
    const user = $('fUser').value.trim(), code = $('fCode').value.trim(), password = $('fPw').value;
    if (!user || !code) { say('Fill in your name and the code from the email.'); return; }
    if (password !== $('fPw2').value) { say('The two new passwords are not the same.'); return; }
    busy(async () => {
      try {
        await post('reset', { user, code, password, second: $('fSecond').value.trim() });
      } catch (err) {
        if (err.data?.second) { $('fSecondRow').hidden = false; $('fSecond').focus(); }
        throw err;
      }
      forgot(false);
      $('user').value = user;
      say('Your password is changed and every device is signed out. Sign in with the new one.', true);
    });
  });

  // ---------------------------------------------------------------- one-time link (#invite=…)
  // From the owner or an admin of this Verso (People and groups), mostly by email. It is after the #, so it never reaches a log.
  const invite = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (invite) busy(async () => {
    history.replaceState(null, '', '/');
    const { name, ask } = await post('invite-info', { token: invite });
    $('iName').textContent = name;
    $('iMailRow').hidden = !ask;
    $('pwForm').hidden = true; $('inviteForm').hidden = false;
    $('signinTitle').textContent = 'Welcome to Verso';
    $(ask ? 'iMail' : 'iPw').focus();
    $('inviteForm').addEventListener('submit', e => {
      e.preventDefault();
      if ($('iPw').value !== $('iPw2').value) { say('The two passwords are not the same.'); return; }
      busy(async () => {
        const r = await post('invite', { token: invite, password: $('iPw').value, email: $('iMail').value.trim() });
        // the editor says it once it is open (people.js)
        if (r.confirm) sessionStorage.setItem('verso.confirmMail', '1');
        ['iPw', 'iPw2'].forEach(i => { $(i).value = ''; });
        if (!r.signin) { done(); return; }
        $('inviteForm').hidden = true; $('pwForm').hidden = false;
        $('signinTitle').textContent = 'Sign in';
        $('user').value = name;
        say('Your password is changed. Sign in with it, and your second step.', true);
      });
    });
  });

  // ---------------------------------------------------------------- passkey
  const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  $('passkeyGo').onclick = () => busy(async () => {
    if (!window.PublicKeyCredential) throw new Error('This browser cannot use passkeys. Pick another way.');
    const { publicKey: o } = await post('passkey-options', { ticket: st.ticket });
    let cred;
    try {
      cred = await navigator.credentials.get({ publicKey: {
        ...o, challenge: fromB64u(o.challenge),
        allowCredentials: o.allowCredentials.map(c => ({ ...c, id: fromB64u(c.id) })),
      } });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'The passkey was not used (cancelled, or it timed out).' : `Passkey: ${e.message}`);
    }
    const r = cred.response;
    await post('verify', { ticket: st.ticket, method: 'passkey', credential: {
      id: toB64u(cred.rawId), clientDataJSON: toB64u(r.clientDataJSON),
      authenticatorData: toB64u(r.authenticatorData), signature: toB64u(r.signature),
    } });
    done();
  });
})();
