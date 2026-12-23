'use strict';
/*
 * Several people, one Verso web app (web only; the desktop app has one library and never loads this).
 * server.py signs people in and says who is asking (X-Verso-User); this file decides what that person gets:
 *   - their own library: the owner's is the data folder itself, everyone else's is DATA/users/<id>/
 *   - only what the owner allows them (DATA/users.json, written by people.py, only read here); admins may do
 *     everything in their own library and choose the add-ons (not Sync: that is the owner's library)
 *   - pages other people share with them, one page at a time, to read or to edit
 *
 * Shares between people are DATA/shared.json: { "<whose>": { "<page>": { users: {id: read|edit}, groups: {id: ...},
 * seen, uploads, blocked } } }. In the editor such a page is called "@<whose>/<page>" ("/" is never part of a
 * page name, so it can't be mistaken for one of your own):
 *   GET, HEAD, PUT  /api/docs/@<whose>/<page>              the page (PUT: only with "edit", never a new page)
 *   GET             /shared-media/<whose>/<page>/<file>    a picture that page shows, nothing else of theirs
 *   POST            /api/media + X-Shared-Page             a picture added while editing it: goes to its owner
 *   GET, POST       /api/shared                            what I share, what is shared with me; {action: set}
 * Someone who may edit a page could type the name of another picture of its owner to see it. So pictures an
 * editor adds count only if they uploaded them there or the page showed them before (`blocked` = the others).
 * `seen` and `uploads` hold "name|which file", so a name used again for another picture does not count.
 * `blocked` outlives the share itself (also for the page's public link) until the owner saves the page without them.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { MAX_DOC } = require('./api');
const { inside, MEDIA_CSP, TYPES } = require('./app');

const OWNER = 'owner';
const UID_RE = /^(?:owner|u[0-9a-f]{12})$/;
const GID_RE = /^g[0-9a-f]{12}$/;
const PERMS = ['write', 'upload', 'share_users', 'share_links'];
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
const json = (status, obj) => ({ status, headers: { ...HEADERS, 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
const err = (status, error) => json(status, { error });
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const own = (o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined);

/** What each change needs. A request that is not listed here is refused for everyone but the owner. */
const NEEDS = {
  '/api/rename': ['write'], '/api/copy': ['write'], '/api/trash': ['write'], '/api/replace': ['write'],
  '/api/media/clean': ['write'], '/api/groups': ['write'], '/api/move': ['write'], '/api/pin': ['write'],
  '/api/history/clear': ['write'], '/api/media': ['write', 'upload'], '/api/backup': [],
  '/api/backup/restore': ['write', 'upload'], '/api/shares': ['share_links'], '/api/shared': ['share_users'],
};

/** openLibrary(uid, dir) -> { store, app, shares } for one person. */
function makePeople({ dir, verso, openLibrary }) {
  const libs = new Map();
  let users = { key: '', x: null };

  // ------------------------------------------------------------ who may do what
  function list() {
    let key;
    try { const st = fs.statSync(path.join(dir, 'users.json'), { bigint: true }); key = `${st.ino}-${st.mtimeNs}-${st.size}`; } catch { return { owner: '', users: {}, groups: {} }; }
    if (users.key !== key) {
      let x = null;
      try { x = JSON.parse(fs.readFileSync(path.join(dir, 'users.json'), 'utf8')); } catch { /* unreadable: only the owner gets in */ }
      users = { key, x: isObj(x) && isObj(x.users) && isObj(x.groups) ? x : { owner: '', users: {}, groups: {} } };
    }
    return users.x;
  }
  const person = uid => { const u = own(list().users, uid); return isObj(u) && u.disabled === false ? u : null; };
  const active = uid => uid === OWNER || (UID_RE.test(uid) && !!person(uid));
  const groupsOf = uid => (uid === OWNER ? [] : person(uid)?.groups || []);
  const nameOf = uid => (uid === OWNER ? list().owner || 'the owner' : own(list().users, uid)?.name || 'someone');
  const isAdmin = uid => uid === OWNER || person(uid)?.role === 'admin';
  function perms(uid) {
    if (uid === OWNER) return new Set(PERMS);
    const u = person(uid);
    if (isAdmin(uid)) return new Set(PERMS);
    return new Set(!u ? [] : [...u.perms, ...u.groups.flatMap(g => own(list().groups, g)?.perms || [])].filter(p => PERMS.includes(p)));
  }
  function library(uid) {
    if (!active(uid)) { libs.delete(uid); return null; }
    if (!libs.has(uid)) libs.set(uid, openLibrary(uid, uid === OWNER ? dir : path.join(dir, 'users', uid)));
    return libs.get(uid);
  }

  // ----------------------------------------------------------------- shares
  const file = () => path.join(dir, 'shared.json');
  function load() {
    let text;
    try { text = fs.readFileSync(file(), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
    const x = JSON.parse(text);          // damaged: refuse (500), never write an empty list over it
    if (!isObj(x)) throw new Error('shared.json is damaged');
    return x;
  }
  const save = x => library(OWNER).store.writeAtomic(file(), JSON.stringify(x, null, 1));

  /** Shares of pages that are gone or got locked end, so a new page with that name is not shared by an old share. */
  function prune(x) {
    let changed = false;
    for (const whose of Object.keys(x)) {
      if (!UID_RE.test(whose) || (whose !== OWNER && !own(list().users, whose))) { delete x[whose]; changed = true; continue; }
      const lib = library(whose);
      if (!lib) continue;                // paused person: their shares wait
      for (const page of Object.keys(x[whose])) {
        if (Store.validName(page) && lib.store.exists(page) && !lockedPage(lib.store, page)) continue;
        delete x[whose][page]; changed = true;
      }
      if (!Object.keys(x[whose]).length) { delete x[whose]; changed = true; }
    }
    if (changed) save(x);
    return x;
  }
  function lockedPage(store, page) {
    const fd = fs.openSync(store.docPath(page), 'r');
    try { const b = Buffer.alloc(64); return Store.isLocked(b.toString('utf8', 0, fs.readSync(fd, b, 0, 64, 0))); } finally { fs.closeSync(fd); }
  }
  /** 'edit', 'read' or null: what `uid` may do with this share. */
  function access(uid, whose, share) {
    if (!isObj(share) || uid === whose || !active(uid) || !perms(whose).has('share_users')) return null;
    const got = [own(share.users, uid), ...groupsOf(uid).map(g => own(share.groups, g))];
    if (got.includes('edit') && perms(uid).has('write')) return 'edit';
    return got.includes('edit') || got.includes('read') ? 'read' : null;
  }
  function sharedWith(uid, x) {
    const out = [];
    for (const [whose, pages] of Object.entries(x)) {
      const lib = whose !== uid && library(whose);
      if (!lib) continue;
      for (const [page, share] of Object.entries(pages)) {
        const can = access(uid, whose, share);
        if (!can) continue;
        const st = fs.statSync(lib.store.docPath(page));
        out.push({ id: `@${whose}/${page}`, name: page, owner: nameOf(whose), can, modified: st.mtimeMs / 1000 });
      }
    }
    return out;
  }
  const isShared = s => !!Object.keys(s.users).length || !!Object.keys(s.groups).length;
  const mine = (uid, x) => Object.entries(own(x, uid) || {}).filter(([, s]) => isShared(s)).map(([name, s]) => ({ name, users: s.users, groups: s.groups }));

  /** {action: 'set', name, users: {id: 'read'|'edit'}, groups: {...}}: exactly these from now on (none = stop). */
  function setShare(uid, req) {
    const lib = library(uid), { name } = req, x = prune(load());
    if (req.action !== 'set' || !Store.validName(name)) return err(400, 'bad request');
    if (!lib.store.exists(name)) return err(404, 'no such page');
    x[uid] = own(x, uid) || {};
    const old = own(x[uid], name);
    // anyone new on the list must be here now; paused people already on it stay, removed ones drop off
    const pick = (v, was, ok, there) => {
      if (v === undefined) return {};
      if (!isObj(v) || !Object.entries(v).every(([k, can]) => (can === 'read' || can === 'edit') && (ok(k) || own(was, k)))) return null;
      return Object.fromEntries(Object.entries(v).filter(([k]) => there(k)));
    };
    const to = pick(req.users, old?.users, k => UID_RE.test(k) && k !== uid && active(k), k => k === OWNER || !!own(list().users, k));
    const isGroup = k => GID_RE.test(k) && !!own(list().groups, k), groups = pick(req.groups, old?.groups, isGroup, isGroup);
    if (!to || !groups) return err(400, 'Someone on that list is not here any more. Open the window again.');
    const none = !Object.keys(to).length && !Object.keys(groups).length;
    if (!none && !perms(uid).has('share_users')) return err(403, 'You are not allowed to share pages with other people.');
    if (!none && lockedPage(lib.store, name)) return err(400, 'A locked page can’t be shared: remove its lock first.');
    if (none && !old?.blocked.length) delete x[uid][name];
    else x[uid][name] = { seen: [], uploads: [], blocked: [], ...old, users: to, groups };
    if (!Object.keys(x[uid]).length) delete x[uid];
    save(x);
    return json(200, { ok: true, mine: mine(uid, x) });
  }

  /** Keep a share when its page is renamed; end it when the page is deleted. */
  function pageMoved(uid, from, to) {
    const x = load(), s = own(own(x, uid), from);
    if (!s) return;
    delete x[uid][from];
    if (to) x[uid][to] = s;
    save(x);
  }

  // ---------------------------------------------------------- one shared page
  const mediaBase = (whose, page) => `/shared-media/${whose}/${encodeURIComponent(page)}/`;
  const refsCache = new Map();
  /** The uploads a text shows, read from its rendered page (so the language alone decides what is a picture). */
  function refs(text) {
    const key = crypto.createHash('sha256').update(text).digest('hex');
    if (refsCache.has(key)) return refsCache.get(key);
    const out = new Set(), base = '/shared-media/x/';
    for (const m of verso.render(text, { mediaBase: base }).html.matchAll(/(?:src|href|poster)="\/shared-media\/x\/([^"/?#]+)"/g)) {
      try { out.add(decodeURIComponent(m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'"))); } catch { /* odd name */ }
    }
    if (refsCache.size >= 50) refsCache.delete(refsCache.keys().next().value);
    refsCache.set(key, out);
    return out;
  }
  /** "name|inode-time" of an upload, or null when there is no such file. */
  function fileKey(store, f) {
    const full = inside(store.p('media'), f);
    try { const st = full && fs.statSync(full, { bigint: true }); return st && st.isFile() ? `${f}|${st.ino}-${st.mtimeNs}` : null; } catch { return null; }
  }
  /** Remember the pictures the page shows now: someone who may edit it has seen them. True if any is new. */
  function noteSeen(s, shown) {
    const add = [...shown].filter(f => !s.share.blocked.includes(f)).map(f => fileKey(s.lib.store, f)).filter(k => k && !s.share.seen.includes(k));
    s.share.seen.push(...add);
    return add.length > 0;
  }
  /** "<whose>/<page>" -> { whose, page, lib, share, can, x }, or null when this person may not see it. */
  function find(uid, rest) {
    const at = rest.indexOf('/'), whose = rest.slice(0, at), page = rest.slice(at + 1);
    if (at < 0 || !UID_RE.test(whose) || !Store.validName(page)) return null;
    const x = prune(load()), share = own(own(x, whose), page), lib = library(whose);
    const can = lib && access(uid, whose, share);
    return can ? { whose, page, lib, share, can, x } : null;
  }
  const NOT_SHARED = () => err(404, 'This page is not shared with you (any more).');

  async function sharedDoc(uid, req) {
    const s = find(uid, req.path.slice('/api/docs/@'.length));
    if (!s) return NOT_SHARED();
    const pass = () => s.lib.app({ ...req, path: `/api/docs/${s.page}` });
    const store = s.lib.store;
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (s.can === 'edit' && req.method === 'GET' && noteSeen(s, refs(store.read(s.page)))) save(s.x);
      return pass();
    }
    if (req.method !== 'PUT') return err(403, 'Only the person whose page it is can do that.');
    if (s.can !== 'edit') return err(403, 'You can read this page, but not change it.');
    if (req.body.length > MAX_DOC) return err(413, 'too large');         // before anything reads through it
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(req.body); } catch { return err(400, 'not utf-8'); }
    const base = req.header('x-base-version');
    if (base !== null && base !== store.versionOf(store.docPath(s.page))) return pass();     // refused there: nothing changes
    if (Store.isLocked(text)) return err(400, 'Only the person whose page it is can lock it.');
    const before = refs(store.read(s.page)), noted = noteSeen(s, before);
    const known = f => { const k = fileKey(store, f); return before.has(f) || (k && (s.share.seen.includes(k) || s.share.uploads.includes(k))); };
    const fresh = [...refs(text)].filter(f => !s.share.blocked.includes(f) && !known(f));
    s.share.blocked.push(...fresh);
    if (noted || fresh.length) save(s.x);          // written before the page: never a moment too open
    return pass();
  }
  function sharedMedia(uid, p) {
    const at = p.lastIndexOf('/'), s = find(uid, p.slice('/shared-media/'.length, at)), f = p.slice(at + 1);
    if (!s) return NOT_SHARED();
    // a picture just added by an editor is asked for before the page that shows it is saved
    const justAdded = s.can === 'edit' && s.share.uploads.includes(fileKey(s.lib.store, f));
    if (s.share.blocked.includes(f) || !(justAdded || refs(s.lib.store.read(s.page)).has(f))) return NOT_SHARED();
    const full = inside(s.lib.store.p('media'), f);
    let st = null;
    try { st = full && fs.statSync(full); } catch { /* gone */ }
    if (!st || !st.isFile()) return NOT_SHARED();
    return { status: 200, file: full, size: st.size, headers: { ...HEADERS, 'Content-Security-Policy': MEDIA_CSP,
      'Content-Type': TYPES[path.extname(full).toLowerCase()] || 'application/octet-stream' } };
  }
  async function sharedUpload(uid, req, id) {
    const s = id.startsWith('@') ? find(uid, id.slice(1)) : null;
    if (!s) return NOT_SHARED();
    if (s.can !== 'edit') return err(403, 'You can read this page, but not change it.');
    const r = await s.lib.app(req);
    if (r.status === 200) { s.share.uploads.push(fileKey(s.lib.store, JSON.parse(r.body).name)); save(s.x); }
    return r;
  }

  /** The page's own person saved it: pictures it does not show any more need no blocking (they may add them later). */
  function ownSave(uid, page, text) {
    const x = load(), s = own(own(x, uid), page);
    if (!s || !s.blocked.length) return;
    const left = s.blocked.filter(f => refs(text).has(f));
    if (left.length === s.blocked.length) return;
    s.blocked = left;
    if (!left.length && !isShared(s)) delete x[uid][page];
    save(x);
  }

  // ------------------------------------------------------------------ routes
  /** May this person do this? null = yes, else the refusal. Everything in their own library may be read. */
  function refuse(uid, req) {
    const { method, path: p } = req;
    if (uid === OWNER || method === 'GET' || method === 'HEAD') return null;
    const have = perms(uid);
    let needs = own(NEEDS, p);
    if ((method === 'PUT' || method === 'DELETE') && p.startsWith('/api/docs/')) needs = ['write'];
    else if (method !== 'POST') needs = undefined;
    if (p === '/api/replace' || p === '/api/shares' || p === '/api/shared') {
      let q = null;
      try { q = JSON.parse(req.body.toString('utf8')); } catch { /* refused below or by the route */ }
      if (p === '/api/replace' ? q?.dry === true : p === '/api/shares' ? q?.action === 'remove' : true) needs = [];   // only counting; ending a link; setShare() checks itself
    }
    if ((p === '/api/extensions' || p === '/api/voice') && method === 'POST' && isAdmin(uid)) needs = [];
    if (!needs) return err(403, 'Only the owner of this Verso can do that.');
    const miss = needs.find(n => !have.has(n));
    return !miss ? null : err(403, { write: 'You can read here, but not make or change pages.', upload: 'You are not allowed to add pictures and files.',
      share_links: 'You are not allowed to make public links.' }[miss]);
  }

  /** A public link (/s/<token>...), whoever made it; links of paused people, or without the permission, rest. */
  function publicLink(req) {
    const [, , token, , pic] = req.path.split('/');
    for (const uid of [OWNER, ...Object.keys(list().users)]) {
      if (!active(uid) || !perms(uid).has('share_links')) continue;
      const dirOf = uid === OWNER ? dir : path.join(dir, 'users', uid);
      let x = null;
      try { x = JSON.parse(fs.readFileSync(path.join(dirOf, 'shares.json'), 'utf8')); } catch { continue; }
      const link = own(x, token);
      if (!link) continue;
      const share = pic ? own(own(load(), uid), link.name) : null;
      const lib = library(uid);
      // only what the language itself shows as a picture: a typed /s/<token>/media/… address in raw html is not enough
      if (pic && (share?.blocked.includes(pic) || !lib.store.exists(link.name) || !refs(lib.store.read(link.name)).has(pic))) return NOT_SHARED();
      return lib.app(req);
    }
    return library(OWNER).app({ ...req, path: '/s/-' });               // "this link doesn't work"
  }

  /** The Bins that clear themselves (store.js clearOldBin): everyone's own library, except of someone who is paused or
   *  may not change pages (any more): they could not restore anything or change the setting. */
  function clearBins() {
    for (const uid of [OWNER, ...Object.keys(list().users)]) {
      try {
        if (UID_RE.test(uid) && active(uid) && perms(uid).has('write') && (uid === OWNER || fs.existsSync(path.join(dir, 'users', uid, 'bin.json')))) library(uid).store.clearOldBin();
      } catch (e) { console.error('bin:', e.message); }
    }
  }
  return Object.assign(handle, { clearBins, isAdmin });

  /** One request. uid: who server.py says is asking; null = nobody is signed in (public paths only). */
  async function handle(req, uid) {
    const { method, path: p } = req, read = method === 'GET' || method === 'HEAD';
    if (p.startsWith('/s/')) return publicLink(req);
    if (uid === null) {
      const open = read && (p === '/__login' || p === '/favicon.ico' || p.startsWith('/static/') || p.startsWith('/ext/')) && p !== '/static/index.html';
      return open ? library(OWNER).app(req) : err(401, 'Sign in first.');
    }
    const lib = library(uid);
    if (!lib) return err(401, 'Sign in first.');
    const no = refuse(uid, req);
    if (no) return no;
    if (p.startsWith('/api/docs/@')) return sharedDoc(uid, req);
    if (p.startsWith('/shared-media/') && read) return sharedMedia(uid, p);
    if (p === '/api/shared') {
      if (read) { const x = prune(load()); return json(200, { mine: mine(uid, x), withMe: sharedWith(uid, x) }); }
      let q = null;
      try { q = JSON.parse(req.body.toString('utf8')); } catch { /* below */ }
      return method === 'POST' && isObj(q) ? setShare(uid, q) : err(400, 'bad request');
    }
    if (p === '/api/media' && method === 'POST' && req.header('x-shared-page')) {
      let id = '';
      try { id = decodeURIComponent(req.header('x-shared-page')); } catch { /* not shared */ }
      return sharedUpload(uid, req, id);
    }
    const r = await lib.app(req);
    if (r.status !== 200) return r;
    // it is done: trouble with the list of shares (a damaged shared.json) must not make it look refused
    try {
      if (method === 'PUT' && p.startsWith('/api/docs/')) ownSave(uid, p.slice(10), req.body.toString('utf8'));
      if (method === 'DELETE' && p.startsWith('/api/docs/')) pageMoved(uid, p.slice(10), null);
      if (p === '/api/rename') { const q = JSON.parse(req.body.toString('utf8')); pageMoved(uid, String(q.from), String(q.to).trim()); }
    } catch (e) { console.error('shares:', e.message); }
    return r;
  }
}

module.exports = { makePeople, NEEDS, PERMS };
