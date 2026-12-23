/*
 * Sign-in, the editor part (web app only, core/extensions.js puts it in the page; server side = auth.py).
 * Adds the round account button (first letter of your name) to the top bar (Sign-in settings…, Sign out) and the dialogs: make the
 * account, the settings (password, the three second steps each with its own
 * tick box, backup codes, devices), a password check for anything that weakens sign-in, and the
 * backup codes, shown once. The server enforces every rule; this page only asks.
 */
(() => {
  'use strict';
  sessionStorage.removeItem('verso.reopened');      // the editor opened: login.js may open it by itself again
  const V = window.VersoApp;
  if (!V || document.getElementById('accountBtn')) return;
  const $ = id => document.getElementById(id);
  const { esc, toast } = V;
  const st = { s: null, busy: false };

  // --------------------------------------------------------------- the markup
  $('exportBtn').closest('.menu-wrap').insertAdjacentHTML('afterend', `
      <div class="menu-wrap">
        <button class="round-btn" id="accountBtn" aria-haspopup="true" aria-label="Your account"><span id="accountName" aria-hidden="true"></span></button>
        <div class="menu account-menu" id="accountMenu" hidden>
          <p class="menu-note" id="accountWho"></p>
          <button id="accountSettings">Sign-in settings…</button>
          <button id="accountOut">Sign out</button>
        </div>
      </div>`);
  const modal = (id, title, body, cls = '') => `
    <div class="modal-backdrop" id="${id}" hidden>
      <div class="modal signin-modal ${cls}" role="dialog" aria-modal="true" aria-labelledby="${id}Title">
        <header class="modal-head"><b id="${id}Title">${title}</b><button class="find-close" data-close aria-label="Close">✕</button></header>
        <div class="signin-body">${body}</div>
      </div>
    </div>`;
  document.body.insertAdjacentHTML('beforeend',
    modal('signinSetup', 'Set up sign-in', `
      <p>From now on, Verso asks for this name and password in every browser. Pick a password you do not use anywhere else.</p>
      <form id="setupForm" class="signin-grid" novalidate>
        <label for="setupUser" class="help-mark" data-help="The name you sign in with. Only you see it.
Example: sam">Name</label><input id="setupUser" autocomplete="username" maxlength="64" spellcheck="false" data-help="Example: sam">
        <label for="setupPw" class="help-mark" data-help="At least 10 characters. A few unrelated words are easy to remember and hard to guess.
Example: lantern river toast cable">Password</label><input id="setupPw" type="password" autocomplete="new-password" maxlength="1024" data-help="At least 10 characters. Example: lantern river toast cable">
        <label for="setupPw2">Password again</label><input id="setupPw2" type="password" autocomplete="new-password" maxlength="1024">
        <label for="setupEmail" class="help-mark" data-help="If you forget the password, 'Forgot password?' on the sign-in page sends a code here. Verso emails a code to it right away to check the address. You can change it later in Sign-in settings.
Example: sam@example.com">Recovery email</label><input id="setupEmail" type="email" autocomplete="email" maxlength="254" spellcheck="false" data-help="Example: sam@example.com">
        <span></span><div class="signin-row"><button class="pbtn primary" type="submit">Make account</button></div>
      </form>
      <p class="signin-note">Until you make the account, Verso stays open without a password. You can add an app code, email code or passkey afterwards, in Sign-in settings.</p>`)
    + modal('signinSettings', 'Sign-in settings', `
      <section class="signin-sec">
        <h3>Account</h3>
        <p>Signed in as <b id="setUser"></b> · <span id="setDevices"></span>
          <button class="pbtn" id="logoutOthers" data-help="Signs out every other browser and device that is signed in. This one stays signed in.">Sign out other devices</button></p>
        <details class="signin-details"><summary>Change password</summary>
          <form id="pwChange" class="signin-grid" novalidate>
            <label for="pwOld">Current password</label><input id="pwOld" type="password" autocomplete="current-password" maxlength="1024">
            <label for="pwNew" class="help-mark" data-help="At least 10 characters. Changing it signs out every other device.
Example: lantern river toast cable">New password</label><input id="pwNew" type="password" autocomplete="new-password" maxlength="1024">
            <label for="pwNew2">New password again</label><input id="pwNew2" type="password" autocomplete="new-password" maxlength="1024">
            <span></span><div class="signin-row"><button class="pbtn primary" type="submit">Change password</button></div>
          </form>
        </details>
        <details class="signin-details"><summary>Recovery email: <span id="recAddr"></span></summary>
          <p class="signin-note">Where the code goes when you use “Forgot password?” on the sign-in page. Changing it asks your password, then a code sent to the new address.</p>
          <form id="recForm" class="signin-grid" novalidate>
            <label for="recNew">New address</label><input id="recNew" type="email" autocomplete="email" maxlength="254" spellcheck="false" placeholder="you@example.com" data-help="Example: you@example.com">
            <span></span><div class="signin-row"><button class="pbtn" type="button" id="recSend">Send a code</button></div>
            <label for="recCode">Code from the email</label><div class="signin-row"><input id="recCode" inputmode="numeric" maxlength="7" placeholder="123456" data-help="The 6 digits from the email Verso just sent."><button class="pbtn primary" type="submit">Save address</button></div>
          </form>
        </details>
        <label class="signin-check" id="emResetRow" data-help="On the sign-in page, 'Forgot password?' emails a code to your recovery address so you can choose a new password. With an authenticator app or passkey on as well, it also asks for an app code or a backup code. Leave it off if someone else can read that mailbox."><input type="checkbox" id="emReset"> Let me reset a forgotten password by email</label>
      </section>

      <section class="signin-sec">
        <h3 class="help-mark" data-help="After the password, Verso asks for one more proof. Someone who learns your password still cannot get in. Tick the ways you want: you can use any ticked one when you sign in.">Two-step sign-in</h3>

        <label class="signin-check" data-help="An app on your phone shows a new 6-digit code every 30 seconds, e.g. Google Authenticator, Microsoft Authenticator, Aegis, 2FAS or a password manager. Works without the internet."><input type="checkbox" id="mTotp"> <b>Authenticator app</b> <small class="signin-state" id="sTotp"></small></label>
        <div class="signin-panel" id="pTotp" hidden>
          <p>1. In your authenticator app, add an account and scan this code (or type the key).</p>
          <div class="signin-qr"><img id="totpQr" alt="QR code for your authenticator app" width="190" height="190" hidden>
            <div><span class="signin-small">Key</span><code id="totpKey" class="signin-key"></code><button class="pbtn" id="totpCopy">Copy key</button></div></div>
          <p>2. Type the 6-digit code the app shows.</p>
          <div class="signin-row"><input id="totpCode" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456" data-help="The 6 digits the app shows now for Verso. Example: 492 018"><button class="pbtn primary" id="totpOn">Turn on</button><button class="pbtn" data-cancel="totp">Cancel</button></div>
        </div>

        <label class="signin-check" data-help="Verso emails you a 6-digit code each time you sign in. Verso's free mail service sends it, or your own mail account (below)."><input type="checkbox" id="mEmail"> <b>Code by email</b> <small class="signin-state" id="sEmail"></small></label>
        <div class="signin-panel" id="pEmail" hidden>
          <div class="signin-grid">
            <label for="smVia">Send codes through</label><select id="smVia" data-help="Verso's mail service: free, nothing to set up; the codes come from no-reply@versoeditor.co.za (it sees the address and the code, keeps neither). Your own mail server: the codes come from your own account, e.g. Gmail."><option value="service">Verso's mail service (nothing to set up)</option><option value="own">My own mail server</option></select>
          </div>
          <div class="signin-row" id="smViaRow"><span class="spacer"></span><button class="pbtn" id="smTest2" data-help="Sends a test email to the address below.">Send a test</button><button class="pbtn primary" id="smSave2">Save</button></div>
          <fieldset id="smOwn"><legend class="help-mark" data-help="The mail account Verso sends the codes from. Gmail: smtp.gmail.com, port 587, STARTTLS, your Gmail address as user, and an app password (Google account > Security > App passwords), not your normal password.">Mail server (sends the codes)</legend>
            <div class="signin-grid">
              <label for="smHost">Server</label><input id="smHost" placeholder="smtp.gmail.com" spellcheck="false" data-help="Your mail provider's outgoing (SMTP) server. Example: smtp.gmail.com">
              <label for="smPort">Port</label><input id="smPort" inputmode="numeric" placeholder="587" maxlength="5" data-help="587 for STARTTLS (most providers), 465 for SSL.">
              <label for="smSec">Connection</label><select id="smSec" data-help="STARTTLS on port 587 or SSL on port 465. Both encrypt the mail on its way to the server."><option value="starttls">STARTTLS (port 587)</option><option value="ssl">SSL (port 465)</option><option value="none">None (a mail server on this computer only)</option></select>
              <label for="smUser">User</label><input id="smUser" autocomplete="off" spellcheck="false" placeholder="you@example.com" data-help="The account you sign in to the mail server with, usually your email address. Example: you@example.com">
              <label for="smPass">Password</label><input id="smPass" type="password" autocomplete="new-password" placeholder="app password" data-help="The mail account's password. For Gmail, an app password (16 letters). Leave empty to keep the saved one. It is kept in auth.json in your Verso data folder.">
              <label for="smFrom">From</label><input id="smFrom" spellcheck="false" placeholder="same as User" data-help="The address the codes come from. Leave empty to use User. Example: you@example.com">
            </div>
            <div class="signin-row"><span class="spacer"></span><button class="pbtn" id="smTest" data-help="Sends a test email to the address below, to check the settings.">Send a test</button><button class="pbtn primary" id="smSave">Save mail server</button></div>
          </fieldset>
          <div class="signin-grid">
            <label for="emAddr">Send codes to</label><input id="emAddr" type="email" autocomplete="email" spellcheck="false" placeholder="you@example.com" data-help="Where your sign-in codes go. Use an address you can read on your phone. Example: you@example.com">
            <span></span><div class="signin-row"><button class="pbtn" id="emSend">Send a code</button></div>
            <label for="emCode">Code from the email</label><div class="signin-row"><input id="emCode" inputmode="numeric" maxlength="7" placeholder="123456" data-help="The 6 digits from the email Verso just sent."><button class="pbtn primary" id="emOn">Turn on</button><button class="pbtn" data-cancel="email">Close</button></div>
          </div>
        </div>

        <label class="signin-check" data-help="Sign in with your fingerprint, face or PIN: on this computer, on your phone (scan a QR code), or with a security key. Nothing to type, and it cannot be phished."><input type="checkbox" id="mPasskey"> <b>Passkey</b> <small class="signin-state" id="sPasskey"></small></label>
        <div class="signin-panel" id="pPasskey" hidden>
          <ul class="signin-keys" id="pkList"></ul>
          <div class="signin-row"><input id="pkName" maxlength="40" placeholder="e.g. My phone" data-help="A name so you know which passkey is which. Example: Pixel phone, YubiKey, This laptop"><button class="pbtn primary" id="pkPhone" data-help="Shows a QR code. Scan it with the phone's camera and confirm with your fingerprint, face or PIN. Bluetooth must be on for both, so they know they are close to each other. When you sign in here later, pick your phone the same way.">Use my phone</button><button class="pbtn" id="pkAdd" data-help="Makes the passkey on this device, or on a security key you plug in. On your phone, open Verso there and use this button.">This device or a key</button><button class="pbtn" data-cancel="passkey">Close</button></div>
          <p class="signin-note" id="pkNote"></p>
        </div>

        <p class="signin-backup"><span class="help-mark" data-help="One-time codes for when you cannot use your app, email or passkey. Each works once. Keep them somewhere safe, away from this computer: printed, or in a password manager.">Backup codes</span> <span id="bkLeft"></span>
          <button class="pbtn" id="bkNew" data-help="Makes 10 new codes. The old ones stop working.">Make new codes</button></p>
      </section>

      <section class="signin-sec">
        <h3 class="help-mark" data-help="What happens after wrong passwords or codes, and how long a device you stop using stays signed in.">Lockout</h3>
        <div class="signin-grid">
          <label for="lkTries">Lock after</label><select id="lkTries" data-help="How many wrong passwords or codes in a row are allowed before Verso makes everyone wait. Fewer is safer. Example: 5 wrong tries"></select>
          <label for="lkWait">Lockout time</label><select id="lkWait" data-help="How long nobody can try again after that. Automatic starts at 30 seconds and doubles with each wrong try, up to 15 minutes. Longer is safer, but you wait too: anyone who can reach this page can set it off with wrong tries, so a very long time can also keep you out. Example: 15 minutes"></select>
          <label for="lkIdle">Sign out a device after</label><select id="lkIdle" data-help="A browser you stop using is signed out after this long without opening Verso. Shorter is safer on shared computers. Example: 1 day"></select>
          <span></span><div class="signin-row"><button class="pbtn primary" id="lkSave" data-help="Saves the lockout settings. Making any of them easier to get past asks for your password.">Save lockout settings</button></div>
        </div>
      </section>`)
    + modal('signinPw', 'Confirm with your password', `
      <form id="pwAskForm" class="signin-grid" novalidate>
        <p class="signin-wide" id="pwAskWhy"></p>
        <label for="pwAsk">Password</label><input id="pwAsk" type="password" autocomplete="current-password" maxlength="1024">
        <span></span><div class="signin-row"><button class="pbtn primary" type="submit" id="pwAskGo">Confirm</button></div>
      </form>`, 'signin-narrow')
    + modal('signinCodes', 'Your backup codes', `
      <p>Each code gets you in once, if you cannot use your app, email or passkey. <b>They are shown only now.</b> Save them somewhere safe, away from this computer.</p>
      <ol class="signin-codes" id="codeList"></ol>
      <div class="signin-row"><button class="pbtn" id="codesCopy">Copy</button><button class="pbtn" id="codesSave">Download .txt</button><span class="spacer"></span><button class="pbtn primary" id="codesDone">I have saved them</button></div>`, 'signin-narrow'));

  // ------------------------------------------------------------- dialogs
  const MODALS = ['signinSetup', 'signinSettings', 'signinPw', 'signinCodes'];
  const closers = {};
  function setUpModal(id) {
    const m = $(id);
    m.addEventListener('mousedown', e => { if (e.target === m) close(id); });
    m.querySelector('[data-close]').onclick = () => close(id);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(id); } });
  }
  function open(id) {
    $(id).hidden = false;
    ($(id).querySelector('input:not([type=checkbox]):not([hidden])') || $(id).querySelector('[data-close]')).focus();
  }
  function close(id) {
    $(id).hidden = true;
    closers[id]?.();
    if (MODALS.every(m => $(m).hidden)) V.src.focus();
  }
  MODALS.forEach(setUpModal);

  const post = (path, body = {}) => V.jpost('/api/auth/' + path, body);
  /** One request at a time; a failure is shown as a message and returns undefined. */
  async function busy(fn) {
    if (st.busy) return undefined;
    st.busy = true;
    try { return await fn(); } catch (e) { toast(e.message, 6000); return undefined; } finally { st.busy = false; }
  }

  /** Ask for the password (for anything that weakens sign-in). Resolves to it, or null if closed. */
  function askPassword(why) {
    return new Promise(resolve => {
      $('pwAskWhy').textContent = why;
      $('pwAsk').value = '';
      let answered = false;
      $('pwAskForm').onsubmit = e => {
        e.preventDefault();
        if (!$('pwAsk').value) return;
        answered = true;
        const pw = $('pwAsk').value;
        $('pwAsk').value = '';
        close('signinPw');
        resolve(pw);
      };
      closers.signinPw = () => { closers.signinPw = null; if (!answered) resolve(null); };
      open('signinPw');
    });
  }

  /** For people.js: a window in the same style, and the password question. */
  V.extHooks.signinTools = { askPassword, busy, open, close,
    addModal(id, title, body) { document.body.insertAdjacentHTML('beforeend', modal(id, title, body)); MODALS.push(id); setUpModal(id); } };

  function showCodes(codes) {
    if (!codes?.length) return;
    $('codeList').replaceChildren(...codes.map(c => Object.assign(document.createElement('li'), { textContent: c })));
    const text = 'Verso backup codes (each works once)\n\n' + codes.join('\n') + '\n';
    $('codesCopy').onclick = () => navigator.clipboard.writeText(text).then(() => toast('Copied.'), () => toast('Could not copy: select them instead.'));
    $('codesSave').onclick = () => {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'verso-backup-codes.txt' });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $('codesDone').onclick = () => close('signinCodes');
    open('signinCodes');
  }

  // --------------------------------------------------------------- state
  async function load() {
    try { st.s = await (await V.api('GET', '/api/auth/state')).json(); } catch (e) { toast(`Sign in: ${e.message}`); return; }
    const s = st.s;
    $('accountName').replaceChildren(s.signedIn ? [...s.user.trim()][0].toUpperCase() : window.VersoIcons.svg('person'));      // the first letter of your name
    $('accountBtn').dataset.who = s.signedIn ? s.user : 'Set up sign-in';
    if (!$('syncDot')) $('accountBtn').title = $('accountBtn').dataset.who;                        // Sync adds its state (extensions/sync/sync.js)
    $('accountSettings').textContent = s.signedIn ? 'Sign-in settings…' : 'Set up sign-in…';
    $('accountWho').textContent = s.signedIn ? `Signed in as ${s.user}` : 'Sign-in is not set up yet: Verso opens without a password.';
    $('accountOut').hidden = !s.signedIn;
    if (s.signedIn) renderSettings();
  }

  function renderSettings() {
    const s = st.s;
    $('setUser').textContent = s.user;
    // the mail server and turning sign-in off are the owner's; admins have the lockout rules too
    $('lkSave').closest('.signin-sec').hidden = !s.admin;
    $('smVia').closest('.signin-grid').hidden = !s.owner;
    $('setDevices').textContent = s.sessions === 1 ? 'only this device is signed in' : `${s.sessions} devices signed in`;
    $('logoutOthers').hidden = s.sessions < 2;
    $('mTotp').checked = s.totp.on;
    $('sTotp').textContent = s.totp.on ? 'On' : 'Off';
    $('mEmail').checked = s.email.on;
    $('sEmail').textContent = s.email.on ? `On: codes go to ${s.email.address}` : 'Off';
    $('recAddr').textContent = !s.email.recovery ? 'none' : s.email.recoveryOk ? s.email.recovery : `${s.email.recovery} (not confirmed yet)`;
    $('emResetRow').hidden = !s.email.recoveryOk;
    $('emReset').checked = s.email.reset;
    $('mPasskey').checked = s.passkey.on;
    $('mPasskey').disabled = !s.passkeysPossible && !s.passkey.on;
    $('sPasskey').textContent = s.passkey.on ? `On: ${s.passkey.keys.length} passkey${s.passkey.keys.length === 1 ? '' : 's'}`
      : s.passkeysPossible ? 'Off' : !s.crypto ? 'Not available: the server lacks the cryptography package' : 'Open Verso at http://localhost:8470 to use passkeys';
    const sm = s.email.smtp || {};
    $('smVia').querySelector('[value=service]').hidden = $('smVia').querySelector('[value=service]').disabled = !s.email.service;
    $('smVia').value = s.email.smtp || !s.email.service ? 'own' : 'service';
    showVia();
    $('smHost').value = sm.host || ''; $('smPort').value = sm.port || ''; $('smSec').value = sm.security || 'starttls';
    $('smUser').value = sm.user || ''; $('smFrom').value = sm.from || ''; $('smPass').value = '';
    $('smPass').placeholder = sm.passwordSet ? 'saved (leave empty to keep)' : 'app password';
    if (!$('emAddr').value) $('emAddr').value = s.email.address || '';
    $('pkList').innerHTML = s.passkey.keys.map(k => `<li><span><b>${esc(k.name)}</b><small>added ${esc(new Date(k.added * 1000).toLocaleDateString())}`
      + `${k.used ? ', last used ' + esc(new Date(k.used * 1000).toLocaleDateString()) : ''}${k.here ? '' : ` · works only at ${esc(k.rp)}`}</small></span>`
      + `<button class="pbtn danger" data-pk="${esc(k.id)}">Remove</button></li>`).join('') || '<li class="signin-note">No passkeys yet.</li>';
    $('pkNote').textContent = s.rpId ? `A passkey works at the address it was added at (here: ${s.rpId}).` : '';
    const lk = s.lockout, ch = s.lockoutChoices;
    if (lk && ch) {
      const opts = (id, list, label, cur) => { $(id).replaceChildren(...list.map(v => Object.assign(document.createElement('option'), { value: v, textContent: label(v), selected: v === cur }))); };
      opts('lkTries', ch.tries, v => `${v} wrong tries${v === 5 ? ' (normal)' : ''}`, lk.tries);
      opts('lkWait', ch.wait, v => (v ? duration(v) : 'Automatic: 30 s, doubling (normal)'), lk.wait);
      opts('lkIdle', ch.idle, v => duration(v) + (v === 7 * 86400 ? ' unused (normal)' : ' unused'), lk.idle);
    }
    const anyOn = s.totp.on || s.email.on || s.passkey.on;
    $('bkLeft').textContent = !anyOn ? 'made when you turn on a second step' : `${s.backupLeft} left`;
    $('bkNew').hidden = !anyOn;
  }
  const panel = (id, show) => { $(id).hidden = !show; };
  function duration(sec) {
    if (sec % 86400 === 0) return sec === 86400 ? '1 day' : `${sec / 86400} days`;
    if (sec % 3600 === 0) return sec === 3600 ? '1 hour' : `${sec / 3600} hours`;
    return sec === 60 ? '1 minute' : `${sec / 60} minutes`;
  }
  $('lkSave').onclick = () => busy(async () => {
    const cur = st.s.lockout, want = { tries: +$('lkTries').value, wait: +$('lkWait').value, idle: +$('lkIdle').value };
    // as auth.py wait_weaker: automatic climbs to 15 minutes, so a fixed wait under that is weaker than it,
    // and automatic (30 s at first) is weaker than any fixed wait
    const waitWeaker = (n, c) => n !== c && (c === 0 ? n < 900 : n === 0 || n < c);
    const weaker = want.tries > cur.tries || waitWeaker(want.wait, cur.wait) || want.idle > cur.idle;
    if (weaker) {
      const password = await askPassword('These settings make sign-in easier to get past, so they need your password.');
      if (password === null) { renderSettings(); return; }
      want.password = password;
    }
    await post('lockout', want);
    toast('Lockout settings saved.');
    await load();
  });
  document.querySelectorAll('[data-cancel]').forEach(b => {
    b.onclick = () => { panel({ totp: 'pTotp', email: 'pEmail', passkey: 'pPasskey' }[b.dataset.cancel], false); renderSettings(); };
  });

  // -------------------------------------------------------------- actions
  $('accountSettings').onclick = async () => {
    $('accountMenu').hidden = true;
    await load();
    if (!st.s.account) { open('signinSetup'); return; }
    ['pTotp', 'pEmail', 'pPasskey'].forEach(p => panel(p, false));
    $('signinSettings').hidden = false;
    $('signinSettings').querySelector('[data-close]').focus();
  };
  $('accountOut').onclick = () => busy(async () => {
    $('accountMenu').hidden = true;
    await V.save?.();
    await post('logout');
    location.reload();
  });

  $('setupForm').onsubmit = e => {
    e.preventDefault();
    const user = $('setupUser').value.trim(), pw = $('setupPw').value, email = $('setupEmail').value.trim();
    if (pw !== $('setupPw2').value) { toast('The two passwords are not the same.'); return; }
    busy(async () => {
      await post('setup', { user, password: pw, email });
      ['setupPw', 'setupPw2'].forEach(i => { $(i).value = ''; });
      close('signinSetup');
      // The recovery address only works once its code is typed (a typo must not send reset codes elsewhere).
      let sent = true;
      try { await post('recovery', { action: 'start', address: email, password: pw }); } catch (err) { sent = false; toast(err.message, 6000); }
      await load();
      if (!sent) return;
      ['pTotp', 'pEmail', 'pPasskey'].forEach(p => panel(p, false));
      $('signinSettings').hidden = false;
      $('recNew').value = email;
      $('recForm').closest('details').open = true;
      $('recCode').focus();
      toast(`Sign-in is on. To confirm your recovery email, type the code Verso sent to ${email}.`, 8000);
    });
  };

  $('pwChange').onsubmit = e => {
    e.preventDefault();
    if ($('pwNew').value !== $('pwNew2').value) { toast('The two new passwords are not the same.'); return; }
    busy(async () => {
      const r = await post('password', { current: $('pwOld').value, new: $('pwNew').value });
      ['pwOld', 'pwNew', 'pwNew2'].forEach(i => { $(i).value = ''; });
      $('pwChange').closest('details').open = false;
      toast(r.ended ? `Password changed. ${r.ended} other device${r.ended === 1 ? ' was' : 's were'} signed out.` : 'Password changed.', 5000);
      await load();
    });
  };
  $('logoutOthers').onclick = () => busy(async () => {
    const r = await post('logout-others');
    toast(`${r.ended} other device${r.ended === 1 ? '' : 's'} signed out.`);
    await load();
  });

  /** Turn a second step off (needs the password). Puts the tick back if that does not happen. */
  async function turnOff(box, path, body, what) {
    box.checked = true;
    const password = await askPassword(`Turn off ${what}?`);
    if (password === null) return;
    const r = await busy(() => post(path, { ...body, password }));
    if (r) { toast(`${what[0].toUpperCase() + what.slice(1)} is off.`); await load(); }
  }
  async function turnedOn(r, what) {
    toast(`${what} is on.`, 4000);
    await load();
    showCodes(r.backup);
  }

  // authenticator app
  $('mTotp').onchange = async () => {
    const box = $('mTotp');
    if (!box.checked) return turnOff(box, 'totp', { action: 'off' }, 'authenticator app codes');
    box.checked = false;                     // ticked only once a code from the app has been checked
    const r = await busy(() => post('totp', { action: 'start' }));
    if (!r) return;
    $('totpQr').hidden = !r.qr;
    if (r.qr) $('totpQr').src = r.qr;
    $('totpKey').textContent = r.secret.match(/.{1,4}/g).join(' ');
    $('totpCopy').onclick = () => navigator.clipboard.writeText(r.secret).then(() => toast('Key copied.'));
    $('totpCode').value = '';
    panel('pTotp', true);
    $('totpCode').focus();
  };
  $('totpOn').onclick = () => busy(async () => {
    const r = await post('totp', { action: 'confirm', code: $('totpCode').value });
    panel('pTotp', false);
    $('totpKey').textContent = ''; $('totpQr').removeAttribute('src');
    await turnedOn(r, 'Authenticator app');
  });
  $('totpCode').onkeydown = e => { if (e.key === 'Enter') $('totpOn').click(); };

  $('recSend').onclick = async () => {
    const address = $('recNew').value.trim();
    if (!address) { toast('Type the new address first.'); $('recNew').focus(); return; }
    const password = await askPassword('Change the address that password reset codes go to?');
    if (password === null) return;
    const r = await busy(() => post('recovery', { action: 'start', address, password }));
    if (r) { toast(`Code sent to ${address}. It can take a minute to arrive.`, 5000); $('recCode').focus(); }
  };
  $('recForm').onsubmit = async e => {
    e.preventDefault();
    const r = await busy(() => post('recovery', { action: 'confirm', code: $('recCode').value.trim() }));
    if (!r) return;
    ['recNew', 'recCode'].forEach(i => { $(i).value = ''; });
    toast('Recovery email saved.');
    await load();
  };
  $('emReset').onchange = async () => {
    const box = $('emReset'), on = box.checked;
    let password;
    if (on) {
      box.checked = false;
      if ((password = await askPassword('Let a forgotten password be reset with a code sent to your email?')) === null) return;
    }
    const r = await busy(() => post('email', { action: 'reset', on, password }));
    if (r) toast(on ? 'A forgotten password can now be reset by email.' : 'Resetting a password by email is off.');
    await load();
  };

  // email
  $('mEmail').onchange = () => {
    const box = $('mEmail');
    if (!box.checked) return turnOff(box, 'email', { action: 'off' }, 'email codes');
    box.checked = false;                     // ticked only once a code sent to the address has come back
    panel('pEmail', true);
    (viaService() || $('smHost').value ? $('emAddr') : $('smHost')).focus();
  };
  const viaService = () => !st.s.owner || $('smVia').value === 'service';
  // saving is needed when the choice differs from what is saved (or own settings were never saved)
  const viaUnsaved = () => !st.s.owner ? false : viaService() ? !!st.s.email.smtp : !st.s.email.smtp;
  function showVia() {
    if (!st.s.owner) { $('smOwn').hidden = $('smViaRow').hidden = true; return; }
    $('smOwn').hidden = viaService(); $('smViaRow').hidden = !viaService(); $('smSave2').hidden = !viaUnsaved(); }
  $('smVia').onchange = showVia;
  const smtpForm = () => viaService() ? { service: true } : ({ host: $('smHost').value.trim(), port: $('smPort').value.trim() || ($('smSec').value === 'ssl' ? 465 : 587),
    security: $('smSec').value, user: $('smUser').value.trim(), password: $('smPass').value, from: $('smFrom').value.trim() });
  async function saveSmtp() {
    let password;
    if (st.s.email.on && (password = await askPassword('Email codes are on, so changing how they are sent needs your password.')) === null) return false;
    return !!(await busy(() => post('email', { action: 'smtp', smtp: smtpForm(), password })));
  }
  $('smSec').onchange = () => { $('smPort').value = { starttls: 587, ssl: 465, none: 25 }[$('smSec').value]; };
  $('smSave').onclick = $('smSave2').onclick = async () => {
    if (await saveSmtp()) { toast(viaService() ? 'Saved: codes go through Verso’s mail service.' : 'Mail server saved.'); await load(); }
  };
  $('smTest').onclick = $('smTest2').onclick = async () => {
    if (!$('emAddr').value.trim()) { toast('Fill in “Send codes to” first: the test goes there.'); $('emAddr').focus(); return; }
    if ((!viaService() || viaUnsaved()) && !(await saveSmtp())) return;
    const r = await busy(() => post('email', { action: 'test', address: $('emAddr').value.trim() }));
    if (r) toast('Test email sent. If it does not arrive, check the spam folder and the settings.', 6000);
    await load();
  };
  $('emSend').onclick = async () => {
    if (viaUnsaved() && !(await saveSmtp())) return;
    const r = await busy(() => post('email', { action: 'start', address: $('emAddr').value.trim() }));
    if (r) { toast('Code sent. It can take a minute to arrive.', 5000); $('emCode').focus(); }
  };
  $('emOn').onclick = () => busy(async () => {
    const r = await post('email', { action: 'confirm', code: $('emCode').value.trim() });
    $('emCode').value = '';
    panel('pEmail', false);
    await turnedOn(r, 'Code by email');
  });
  $('emCode').onkeydown = e => { if (e.key === 'Enter') $('emOn').click(); };

  // passkeys
  const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  $('mPasskey').onchange = async () => {
    const box = $('mPasskey');
    if (!box.checked) return turnOff(box, 'passkey', { action: 'off' }, 'passkeys');
    box.checked = false;
    if (st.s.passkey.keys.length) {
      const r = await busy(() => post('passkey', { action: 'on' }));
      if (r) await turnedOn(r, 'Passkey sign-in');
      return;
    }
    panel('pPasskey', true);              // no passkey yet: add one, and it goes on with it
    $('pkName').focus();
  };
  // phone: go straight to the QR code (hints: newer browsers; the attachment: the rest)
  const addPasskey = phone => busy(async () => {
    if (!window.PublicKeyCredential) throw new Error('This browser cannot make passkeys.');
    const { publicKey: o } = await post('passkey', { action: 'options' });
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        ...o, ...(phone ? { hints: ['hybrid'], authenticatorSelection: { ...o.authenticatorSelection, authenticatorAttachment: 'cross-platform' } } : {}),
        challenge: fromB64u(o.challenge), user: { ...o.user, id: fromB64u(o.user.id) },
        excludeCredentials: o.excludeCredentials.map(c => ({ ...c, id: fromB64u(c.id) })),
      } });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'No passkey was made (cancelled, or it timed out).'
        : e.name === 'InvalidStateError' ? 'That device already has a passkey for Verso.' : `Passkey: ${e.message}`);
    }
    const res = cred.response;
    if (!res.getPublicKey || !res.getPublicKey()) throw new Error('This browser is too old for passkeys here: update it.');
    const turnOn = !st.s.passkey.on;
    const r = await post('passkey', { action: 'add', on: turnOn, name: $('pkName').value.trim() || (phone ? 'My phone' : ''), credential: {
      id: toB64u(cred.rawId), clientDataJSON: toB64u(res.clientDataJSON), authenticatorData: toB64u(res.getAuthenticatorData()),
      publicKey: toB64u(res.getPublicKey()), alg: res.getPublicKeyAlgorithm(), transports: res.getTransports?.() || [],
    } });
    $('pkName').value = '';
    if (turnOn) await turnedOn(r, 'Passkey sign-in');
    else { toast('Passkey added.'); await load(); }
  });
  if (matchMedia('(pointer: coarse)').matches) {            // this IS the phone: its own fingerprint or face, no QR code
    $('pkPhone').remove();
    $('pkAdd').classList.add('primary');
  } else $('pkPhone').onclick = () => addPasskey(true);
  $('pkAdd').onclick = () => addPasskey(false);
  $('pkList').addEventListener('click', async e => {
    const b = e.target.closest('[data-pk]');
    if (!b) return;
    const k = st.s.passkey.keys.find(x => x.id === b.dataset.pk);
    const password = await askPassword(`Remove the passkey “${k?.name || ''}”?` + (st.s.passkey.keys.length === 1 && st.s.passkey.on ? ' It is the last one, so passkey sign-in goes off.' : ''));
    if (password === null) return;
    if (await busy(() => post('passkey', { action: 'remove', id: b.dataset.pk, password }))) { toast('Passkey removed.'); await load(); }
  });

  // backup codes
  $('bkNew').onclick = async () => {
    const password = await askPassword('Make 10 new backup codes? The old ones stop working.');
    if (password === null) return;
    const r = await busy(() => post('backup', { password }));
    if (r) { await load(); showCodes(r.backup); }
  };

  $('accountBtn').onclick = async e => {
    e.stopPropagation();
    const menu = $('accountMenu'), opening = menu.hidden;
    document.querySelectorAll('.menu').forEach(m => { m.hidden = true; });
    if (opening) { menu.hidden = false; await load(); }
  };
  load();
})();
