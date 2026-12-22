/*
 * Sign-in (web app): more than one person (server side = people.py and core/people.js). Three things:
 *   - the owner's and admins' "People and groups" window: add people (a one-time link by email), admin or member,
 *     what they may do, groups
 *   - "Share with people" in the Share window: who may read or edit this page
 *   - the "Shared with you" pages in the sidebar, kept fresh
 * The server checks every rule again; buttons that would only be refused are hidden here.
 */
(() => {
  'use strict';
  const V = window.VersoApp, T = V?.extHooks.signinTools;
  if (!T || document.getElementById('peopleModal')) return;
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const { toast } = V;
  const lastPage = localStorage.getItem('verso.last');     // read before the editor opens its first page
  const st = { me: null, people: [], groups: [], admin: null, mine: [], openRows: new Set() };

  const PERMS = {
    write: ['Make and change pages', 'Without this, someone can only read the pages people share with them, and make a backup.'],
    upload: ['Add pictures and files', 'Pictures, videos and sound in their pages. They take up space on this server.'],
    share_users: ['Share pages with people here', 'Let other people on this Verso read or edit a page of theirs.'],
    share_links: ['Make public links', 'A secret link shows a page, read-only, to anyone who has it, without signing in.'],
  };
  const ROLE_HELP = 'A member manages only their own pages and sign-in settings. An admin can do everything in their own pages, and also manages people, groups, extensions and the lockout rules. Admins can’t read other people’s pages. Only the owner can change or remove an admin.';
  const has = p => !st.me || st.me.perms.includes(p);

  let queue = Promise.resolve();          // changes to who may see a page, one after the other (setShare)

  // ------------------------------------------------------------- who am I
  async function load() {
    let r;
    try { r = await (await V.api('GET', '/api/people')).json(); } catch (e) { toast(`People: ${e.message}`); return; }
    st.me = r.me; st.people = r.people || []; st.groups = r.groups || []; st.admin = r.admin || null;
    const member = !!st.me && !st.me.admin;
    $('accountPeople').hidden = !st.me?.admin;
    $('storeBtn').hidden = member;                          // add-ons are the owner's and admins' choice, for everyone
    document.documentElement.classList.toggle('no-write', !has('write'));
    V.state.mayWrite = has('write'); V.state.mayUpload = has('upload');
    V.refreshAccess();
  }
  async function loadShared() {
    if (!st.me) return;
    await queue;
    let r;
    try { r = await (await V.api('GET', '/api/shared')).json(); } catch { return; }      // the next round tries again
    st.mine = r.mine;
    const before = JSON.stringify(V.state.shared);
    V.state.shared = r.withMe;
    V.refreshAccess();
    if (JSON.stringify(r.withMe) !== before) V.renderList();
    dispatchEvent(new Event('verso:sharing'));
  }

  $('accountOut').insertAdjacentHTML('beforebegin', '<button id="accountPeople" hidden>People and groups…</button>');
  T.addModal('peopleModal', 'People and groups', `
    <p>Everyone here has their own name, password and pages. Nobody sees another person's pages in Verso, not even you, unless that person shares them.</p>
    <div class="people-link" id="peopleLink" hidden>
      <p><b id="peopleLinkFor"></b></p>
      <div class="signin-row"><input id="peopleLinkUrl" readonly aria-label="One-time link"><button class="pbtn primary" id="peopleLinkCopy">Copy</button></div>
      <p class="signin-note" id="peopleLinkWhy"></p>
      <p class="signin-note">Send it to that person only. It works once, for 7 days: they pick their own password with it. It is shown only now.</p>
    </div>
    <section class="signin-sec"><h3>People</h3><div id="peopleList"></div>
      <form class="people-add" id="peopleAdd">
        <div class="signin-row"><input id="peopleName" maxlength="64" spellcheck="false" autocomplete="off" required placeholder="Name, e.g. sam" aria-label="Name of the new person" data-help="The name they will sign in with. Example: sam">
          <input id="peopleMail" type="email" maxlength="254" autocomplete="off" required placeholder="Email, e.g. sam@example.com" aria-label="Email address of the new person" data-help="Their link goes to this address, and later the codes for a forgotten password. Example: sam@example.com"></div>
        <div class="signin-row"><select id="peopleRole" aria-label="Member or admin" data-help="${ROLE_HELP}"><option value="member">Member</option><option value="admin">Admin</option></select>
          <span class="signin-note">A link to pick a password is emailed to them.</span><span class="spacer"></span><button class="pbtn primary" type="submit">Add person</button></div></form></section>
    <section class="signin-sec"><h3 class="help-mark" data-help="What you tick for a group counts for everyone in it, on top of their own ticks. Pages can be shared with a whole group. Example: Family">Groups</h3><div id="groupList"></div>
      <form class="signin-row" id="groupAdd"><input id="groupName" maxlength="64" spellcheck="false" autocomplete="off" placeholder="Name, e.g. Family" aria-label="Name of the new group"><button class="pbtn" type="submit">Add group</button></form></section>
    <p class="signin-note">Whoever runs this server can open the files on its disk. A page that must stay private even from them can be locked with a password (<b>Lock</b>, above the page): it is encrypted in the browser before it is saved.</p>`);

  // ----------------------------------------------------- the owner's window
  /** One change; the answer has the whole new list. */
  const change = body => T.busy(async () => {
    const r = await V.jpost('/api/people', body);
    st.admin = r.admin;
    await load();
    return r;
  }).then(r => { paint(); return r; });

  function tick(label, help, checked, onchange, { disabled = false } = {}) {
    const box = el('input', { type: 'checkbox', checked, disabled });
    box.onchange = () => onchange(box.checked);
    const l = el('label', { className: 'signin-check' }, box, label);
    if (help) l.dataset.help = help;
    return l;
  }
  const toggled = (list, x, on) => (on ? [...list.filter(y => y !== x), x] : list.filter(y => y !== x));
  function button(text, run, cls = '') { const b = el('button', { type: 'button', className: 'pbtn ' + cls, textContent: text }); b.onclick = () => run(b); return b; }
  function row(id, name, state, ...body) {
    const d = el('details', { className: 'signin-details people-row', open: st.openRows.has(id) },
      el('summary', {}, name, ' ', el('small', { className: 'signin-state', textContent: state })), el('div', { className: 'signin-panel' }, ...body));
    d.ontoggle = () => { if (d.open) st.openRows.add(id); else st.openRows.delete(id); };
    return d;
  }
  function permTicks(x, set, viaGroup = () => false) {
    return Object.entries(PERMS).map(([p, [label, help]]) => tick(label + (viaGroup(p) ? ' (from a group)' : ''), help, x.perms.includes(p), on => set(toggled(x.perms, p, on))));
  }
  function paint() {
    if (!st.admin) return;
    const { users, groups } = st.admin;
    $('peopleList').replaceChildren(...users.map(u => {
      const admin = u.role === 'admin', about = [admin ? 'admin' : 'member', u.email || 'no email address yet',
        u.disabled ? 'paused' : u.joined ? '' : u.invited ? 'has not used the link yet' : 'no working link: send a new one'].filter(Boolean).join(' · ');
      if (admin && !st.me.owner) return row(u.id, u.name, about, el('p', { className: 'signin-note', textContent: 'Only the owner of this Verso can change an admin.' }));
      const mine = !u.joined || st.me.owner;         // who may see a link, or change where it goes (people.py)
      return row(u.id, u.name, about,
      roleRow(u), ...(!u.confirmed && mine ? [mailRow(u)] : []),
      ...(admin ? [] : permTicks(u, perms => change({ action: 'user', id: u.id, perms }), p => !u.perms.includes(p) && u.allowed.includes(p))),
      ...(groups.length ? [el('b', { textContent: 'In groups' }), ...groups.map(g => tick(g.name, '', u.groups.includes(g.id), on => change({ action: 'user', id: u.id, groups: toggled(u.groups, g.id, on) })))] : []),
      el('div', { className: 'signin-row' },
        ...(!u.disabled && (mine || u.confirmed) ? [button(u.joined ? 'Email a new password link…' : 'Email the link again', () => newLink(u, {})),
          ...(u.joined ? [button('Lost their second step…', () => newLink(u, { fresh: true }))] : [])] : []),
        ...(!u.disabled && mine ? [button('Copy a link instead', () => newLink(u, { copy: true }))] : []),
        button(u.disabled ? 'Let them in again' : 'Pause', () => change({ action: 'user', id: u.id, disabled: !u.disabled })),
        button('Remove…', () => removePerson(u), 'danger')));
    }));
    if (!users.length) $('peopleList').replaceChildren(el('p', { className: 'signin-note', textContent: 'Only you, so far.' }));
    $('groupList').replaceChildren(...groups.map(g => row(g.id, g.name, V.plural(users.filter(u => u.groups.includes(g.id)).length, 'person', 'people'),
      ...permTicks(g, perms => change({ action: 'group', id: g.id, perms })),
      el('div', { className: 'signin-row' }, button('Remove group', b => V.confirmClick(b, 'Sure?', () => change({ action: 'remove-group', id: g.id })), 'danger')))));
    if (!groups.length) $('groupList').replaceChildren(el('p', { className: 'signin-note', textContent: 'No groups yet.' }));
  }
  function roleRow(u) {
    const pick = el('select', { ariaLabel: `${u.name}: member or admin` }, ...[['member', 'Member'], ['admin', 'Admin']].map(([value, textContent]) => el('option', { value, textContent, selected: u.role === value })));
    pick.dataset.help = ROLE_HELP;
    pick.onchange = async () => {
      const role = pick.value, password = role === 'admin' ? await askAdmin(u.name) : undefined;
      if (password === null || !await change({ action: 'user', id: u.id, role, password })) paint();     // back to what it was
    };
    return el('div', { className: 'signin-row' }, el('b', { textContent: 'Role' }), pick);
  }
  const askAdmin = name => T.askPassword(`Make ${name} an admin? They can then add and remove people, change groups, extensions and the lockout rules.`);
  function mailRow(u) {
    const box = el('input', { type: 'email', maxLength: 254, value: u.email, placeholder: 'Email address', ariaLabel: `Email address of ${u.name}` });
    return el('div', { className: 'signin-row' }, box, button('Save address', async () => {
      if (await change({ action: 'user', id: u.id, email: box.value.trim() })) toast(u.joined ? 'Address saved.' : 'Address saved. Now email the link again.');
    }));
  }
  /** After a link was made: it went out by email, or here it is to copy. */
  function linkMade(name, r) {
    $('peopleLink').hidden = true;
    if (r.sent) { toast(`The link for ${name} is on its way to ${r.sent}.`, 6000); return; }
    $('peopleLinkWhy').textContent = r.mail_error ? `It could not be emailed: ${r.mail_error}` : '';
    showLink(name, r.invite);
  }
  function showLink(name, token) {
    $('peopleLinkFor').textContent = `The link for ${name}`;
    $('peopleLinkUrl').value = `${location.origin}/#invite=${token}`;
    $('peopleLink').hidden = false;
    $('peopleLink').scrollIntoView({ block: 'nearest' });
    $('peopleLinkUrl').select();
  }
  async function newLink(u, { fresh = false, copy = false }) {
    let password;
    if (u.joined) {
      password = await T.askPassword(fresh ? `Make a link for ${u.name} that sets a new password and turns their second steps off?` : `Make a link for ${u.name} to pick a new password? Their second steps stay on.`);
      if (password === null) return;
    }
    const r = await change({ action: 'invite', id: u.id, fresh, copy, password });
    if (r) linkMade(u.name, r);
  }
  async function removePerson(u) {
    const password = await T.askPassword(`Remove ${u.name}? They can't sign in any more and pages they shared are no longer shared. Their pages are not deleted: they move to a folder on the server.`);
    if (password === null) return;
    const r = await change({ action: 'remove-user', id: u.id, password });
    if (r) { toast(r.kept ? `${u.name} is removed. Their pages are in ${r.kept} in the Verso data folder.` : `${u.name} is removed.`, 8000); loadShared(); }
  }
  $('peopleAdd').onsubmit = async e => {
    e.preventDefault();
    const name = $('peopleName').value.trim(), email = $('peopleMail').value.trim(), role = $('peopleRole').value;
    if (!name || !email) return;
    const password = role === 'admin' ? await askAdmin(name) : undefined;
    if (password === null) return;
    const r = await change({ action: 'add-user', name, email, role, password, perms: ['write', 'upload', 'share_users'] });
    if (!r) return;
    $('peopleName').value = $('peopleMail').value = ''; $('peopleRole').value = 'member';
    st.openRows.add(r.id); paint();
    linkMade(name, r);
  };
  $('groupAdd').onsubmit = async e => {
    e.preventDefault();
    const name = $('groupName').value.trim();
    const r = name && await change({ action: 'add-group', name });
    if (r) { $('groupName').value = ''; st.openRows.add(r.id); paint(); }
  };
  $('peopleLinkCopy').onclick = () => navigator.clipboard.writeText($('peopleLinkUrl').value)
    .then(() => toast('Link copied'), () => { $('peopleLinkUrl').select(); toast('Press Ctrl+C to copy the link'); });
  $('accountPeople').onclick = async () => {
    $('accountMenu').hidden = true;
    $('peopleLink').hidden = true; $('peopleLinkUrl').value = '';
    await load();
    paint();
    T.open('peopleModal');
  };

  // ------------------------------------------------------ the Share window
  const shareOf = name => st.mine.find(s => s.name === name) || { users: {}, groups: {} };
  V.extHooks.sharedWithPeople = name => st.mine.some(s => s.name === name);
  V.extHooks.paintSharing = async () => {
    const box = $('sharePeople'), name = V.state.current;
    box.hidden = true; box.replaceChildren();          // never the rows of the page it was opened for before
    $('shareLink').hidden = !has('share_links');
    await Promise.all([load(), loadShared()]);
    if (name !== V.state.current) return;
    const rows = [...st.groups.map(g => ['groups', g, `${g.name} (group)`]), ...st.people.map(p => ['users', p, p.name])];
    box.hidden = !st.me || !has('share_users') || !(rows.length || st.me.admin);
    if (box.hidden) return;
    const cur = shareOf(name);
    box.replaceChildren(el('h3', { textContent: 'People on this Verso' }), el('p', { className: 'bin-note', textContent: rows.length
      ? 'They find the page under “Shared with you”. Those who can edit change this same page; earlier versions stay in its History.'
      : 'Only you, so far. Add people with your name at the top > People and groups.' }),
    el('ul', { className: 'share-list' }, ...rows.map(([kind, x, label]) => {
      const pick = el('select', { ariaLabel: `What ${label} may do with this page` },
        ...[['', 'Not shared'], ['read', 'Can read'], ['edit', 'Can edit']].map(([value, textContent]) => el('option', { value, textContent, selected: (cur[kind][x.id] || '') === value })));
      pick.onchange = () => setShare(name, kind, x.id, pick.value);
      return el('li', {}, el('span', { textContent: label }), pick);
    })));
  };
  // One change after the other: each sends the whole list, so it must start from the answer to the one before
  const setShare = (...change) => { queue = queue.then(() => sendShare(...change)); };
  async function sendShare(name, kind, id, can) {
    const cur = shareOf(name), next = { users: { ...cur.users }, groups: { ...cur.groups } };
    if (can) next[kind][id] = can; else delete next[kind][id];
    try {
      await V.save();
      st.mine = (await V.jpost('/api/shared', { action: 'set', name, ...next })).mine;
      toast(can ? 'Shared' : 'Not shared any more');
    } catch (e) { toast(e.message, 6000); V.extHooks.paintSharing(); }
    dispatchEvent(new Event('verso:sharing'));
  }

  // ----------------------------------------------------------------- start
  (async () => {
    await load();
    await loadShared();
    if (lastPage && V.isShared(lastPage) && V.sharedInfo(lastPage)) await V.openDoc(lastPage);
    await V.restoreUnsaved();              // typing in a shared page, kept while signing in again
    if (st.me && sessionStorage.getItem('verso.confirmMail')) {
      sessionStorage.removeItem('verso.confirmMail');
      toast('One thing left: confirm your email address in Sign-in settings (your name, top right). Until then a forgotten password can’t be reset by email.', 12000);
    }
    if (st.me && location.hash.startsWith('#invite=')) toast('This link is for a new person. Sign out first, or open it in a private window.', 9000);
  })();
  const again = async () => { if (!document.hidden) { await load(); await loadShared(); } };
  addEventListener('focus', again);
  setInterval(again, 60000);
})();
