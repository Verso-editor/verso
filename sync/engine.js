'use strict';
/*
 * The sync engine: what this library has, what a paired device has, and how to bring them together.
 *
 * Each synced file has an entry in sync/index.json. Synced files ("keys", paths inside the library):
 *   docs/<page>.verso                 pages
 *   groups.json, pins.json            folders and pins
 *   media/<file>                      pictures and other uploads
 *   history/<page>/<ns>-<why>.verso   History versions (never change once written; only added and pruned)
 *   trash/<page> (<stamp>).verso      pages in the Bin       trash/media/<file>   uploads in the Bin
 *   trash/index.json                  where each Bin item came from (folder, time)
 * An entry:
 *   h  SHA-256 of the content (null when deleted)     d  true = deleted (a "tombstone", so the delete travels)
 *   v  version vector {device: count}: every device counts the changes it made
 *   t  when the change was made (ms)                  by which device made the latest change
 * Comparing two vectors says whether one side has seen everything the other has (just take the newer)
 * or both changed the file while apart (a conflict). Conflicts never lose text:
 *   - pages: the later change wins; the other text is kept in the page's History as "conflict"
 *   - pictures: the later one wins; the other goes to the Bin
 *   - a page or picture changed on one side and deleted on the other: the changed one wins (it comes back)
 *   - folders, pins and the Bin's list: both sides' are merged
 * Both devices make the same choice from the same facts, so they agree without another round.
 * Text replaced by a sync is first kept in History ("sync") when it was written on this device.
 *
 * Next to the entries the index keeps, for devices that sync only some pages (picks.js, peer.js):
 *   places {page: {g, t}}     the page's folder and since when; kept after a delete, so the delete still belongs somewhere
 *   seen   {device: {page: h}}  the text each device last said it has (for the marks in the page list)
 *
 * Moves are recognised by content: a page deleted on the other device whose text arrived in the Bin (or under
 * a new name) is moved here too, instead of being binned twice. Content this device already has under another
 * name is copied here instead of being sent again (localCopy).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { MAX_VERSIONS } = require('../core/store');

const META = ['groups.json', 'pins.json', 'trash/index.json'];
const MAX_DOC = 5 * 1024 * 1024;              // server.py MAX_DOC
const MAX_META = 2 * 1024 * 1024;
const MAX_MEDIA = 50 * 1024 * 1024;           // server.py MAX_MEDIA
const SNAP_GAP_MS = 10 * 60 * 1000;
const SETTLE_MS = 300;                       // a file this fresh may still be being written
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// Names a peer may send. Media as server.py/store.js name uploads (the Bin adds " (2)" on a clash).
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.mp4', '.webm', '.ogg', '.mp3']);
const MEDIA_RE = /^[\p{L}\p{N}\p{M}_-]{1,100}\.[A-Za-z0-9]{2,5}$/u;
const MEDIA_IN_TEXT = /[\p{L}\p{N}\p{M}_-]{1,100}\.[A-Za-z0-9]{2,5}(?![A-Za-z0-9])/gu;
const BIN_MEDIA_RE = /^[\p{L}\p{N}\p{M}_-]{1,100}(?: \(\d{1,5}\))?\.[A-Za-z0-9]{2,5}$/u;
const BIN_DOC_RE = /^(.*) \((\d{8}-\d{6})(?:-\d{1,5})?\)\.verso$/;     // store.js TRASH_DOC_RE
const VERSION_RE = /^(\d{1,20})-([a-z]+)$/;                            // store.js VERSION_RE
const REASONS = new Set(['auto', 'restore', 'replace', 'conflict', 'overwrite', 'ai', 'backup', 'sync']);
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;  // Windows device names
// an upload called con.png is fine on Linux and in the web app; only Windows can't hold such a file
const reserved = n => process.platform === 'win32' && RESERVED_RE.test(n);
// Kinds whose files never change once written: a present file with an entry needs no fresh look.
const FIXED = new Set(['hist', 'bin', 'binmedia']);
const SIZE = { doc: MAX_DOC, meta: MAX_META, media: MAX_MEDIA, hist: MAX_DOC, bin: MAX_DOC, binmedia: MAX_MEDIA };

/** 'equal' | 'newer' (a has seen all of b and more) | 'older' | 'conflict' */
function compare(a = {}, b = {}) {
  let more = false, less = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] || 0, y = b[k] || 0;
    if (x > y) more = true; else if (x < y) less = true;
  }
  return more && less ? 'conflict' : more ? 'newer' : less ? 'older' : 'equal';
}
const maxVec = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [k, n] of Object.entries(b)) out[k] = Math.max(out[k] || 0, n);
  return out;
};

/** Which of two conflicting entries wins: the existing one over a delete, else the later, else the larger hash. */
function winner(a, b) {
  if (a.d !== b.d) return a.d ? b : a;
  if (a.t !== b.t) return a.t > b.t ? a : b;
  return String(a.h) >= String(b.h) ? a : b;
}

const parseJson = b => { try { return JSON.parse(b.toString('utf8')); } catch { return {}; } };

/** Folders, pins or the Bin's list from both sides of a conflict, the winner's choices first. Same input, same bytes. */
function mergeMeta(key, win, lose) {
  const w = parseJson(win), l = parseJson(lose);
  if (key === 'pins.json') {
    const pins = [...new Set([...(w.pinned || []), ...(l.pinned || [])])];
    return Buffer.from(JSON.stringify({ pinned: pins }, null, 1));
  }
  if (key === 'trash/index.json') {
    const all = { ...l, ...w }, out = {};
    for (const k of Object.keys(all).sort()) out[k] = all[k];
    return Buffer.from(JSON.stringify(out, null, 1));
  }
  const groups = [...new Set([...(w.groups || []), ...(l.groups || [])])];
  const docs = { ...(l.docs || {}), ...(w.docs || {}) };
  return Buffer.from(JSON.stringify({ groups, docs }, null, 1));
}

/**
 * Does this JSON look like groups.json / pins.json / trash/index.json? Refuse anything else from a peer.
 * The Bin's list says under which name Restore puts an item back, so every name in it must be a safe
 * page or upload name (never a path).
 */
function validMeta(key, buf, validName = () => false) {
  if (buf.length > MAX_META) return false;
  let j;
  try { j = JSON.parse(buf.toString('utf8')); } catch { return false; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
  if (key === 'pins.json') return Array.isArray(j.pinned) && j.pinned.every(n => typeof n === 'string');
  if (key === 'trash/index.json') {
    // Only the shape is checked here: one odd entry (say an upload called con.png) must not stop the whole
    // Bin list from syncing. Every reader checks each name itself before using it: the Bin offers a
    // restore under a name only if it is a safe page or upload name (store.js trashItems, the restore).
    // (Types still are: Verso itself always writes strings and numbers there, and readers rely on it.)
    return Object.values(j).every(v => v && typeof v === 'object' && !Array.isArray(v)
      && ['name', 'group'].every(f => v[f] === undefined || typeof v[f] === 'string')
      && (v.deleted === undefined || Number.isFinite(v.deleted)));
  }
  return Array.isArray(j.groups) && j.groups.every(g => typeof g === 'string')
    && j.docs && typeof j.docs === 'object' && !Array.isArray(j.docs)
    && Object.values(j.docs).every(g => typeof g === 'string');
}

const VEC_KEY = /^[0-9A-HJKMNP-TV-Z]{16}$/;
/** A peer's entry, checked field by field (or null). */
function cleanEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const d = e.d === true;
  if (!d && !/^[0-9a-f]{64}$/.test(e.h || '')) return null;
  if (!e.v || typeof e.v !== 'object' || Array.isArray(e.v)) return null;
  const v = {};
  const ks = Object.keys(e.v);
  if (ks.length > 256) return null;
  for (const k of ks) {
    const n = e.v[k];
    if (!VEC_KEY.test(k) || !Number.isSafeInteger(n) || n < 0) return null;
    v[k] = n;
  }
  const t = Number.isSafeInteger(e.t) ? e.t : 0;
  const by = VEC_KEY.test(e.by || '') ? e.by : null;
  return { h: d ? null : e.h, v, t, d, by };
}
const wire = e => ({ h: e.h, v: e.v, t: e.t, d: e.d, by: e.by });
const lower = s => s.toLowerCase();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isMedia = n => MEDIA_RE.test(n) && MEDIA_EXT.has(path.extname(n).toLowerCase()) && !reserved(n);

class Library {
  /**
   * @param store a core/store.js Store on the library folder (pages, history and bin are written its way)
   * @param id    this device's ID; its first 16 characters name it in version vectors
   */
  constructor(store, id, { validName, log = () => {} } = {}) {
    this.store = store;
    this.me = id.slice(0, 16);
    this.validName = validName;
    this.log = log;
    this.file = store.p('sync', 'index.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try { this.index = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.index = {}; }
    if (!this.index || typeof this.index.files !== 'object') this.index = { files: {} };
    this.files = this.index.files;
    for (const f of ['places', 'seen', 'foreign', 'went']) if (!this.index[f] || typeof this.index[f] !== 'object') this.index[f] = {};
    this.places = this.index.places;
    this.seen = this.index.seen;
    this.foreign = this.index.foreign;     // page -> { picture: which device's text brought its name in } (share.js shown)
    this.went = this.index.went;           // device -> time of its last folder rename or removal done here
    this.remade = [];                      // pages made here with the name of one that is gone: a new page, for the agent
    this.gen = 0;                          // goes up when pages or their folders change (what each device gets may differ)
    this.placing = new Set();
    this.renames = [];                     // [from, to] of pages renamed by moving the file, for the agent
    this.shows = new Map();                // content hash -> the uploads that text names
    this.byHash = new Map();               // content hash -> keys with that content (for moves and local copies)
    for (const [k, e] of Object.entries(this.files)) this.hashAdd(k, e);
    this.dirs = new Map();                 // folder (relative) -> Map(lower-case name -> exact name)
    this.changed = new Set();
    this.dirty = false;
    this.tally = {};                       // what arrived since the agent last reported it: { kind: count }
    this.caseless = this.detectCaseless();
  }

  /** Windows (and macOS) treat Foo and foo as one file: then two such pages can't both live here. */
  detectCaseless() {
    const probe = this.store.p('sync', 'Case-Probe');
    try { fs.writeFileSync(probe, ''); return fs.existsSync(this.store.p('sync', 'case-probe')); }
    catch { return process.platform === 'win32'; } finally { fs.rmSync(probe, { force: true }); }
  }

  save() {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.index));
    fs.renameSync(tmp, this.file);
  }

  // ------------------------------------------------------------------ entries
  hashAdd(k, e) {
    if (!e || e.d || e.x || !e.h) return;
    let s = this.byHash.get(e.h);
    if (!s) this.byHash.set(e.h, (s = new Set()));
    s.add(k);
  }
  hashDrop(k) {
    const e = this.files[k], s = e && e.h && this.byHash.get(e.h);
    if (s) { s.delete(k); if (!s.size) this.byHash.delete(e.h); }
  }
  set(k, e) { this.hashDrop(k); this.files[k] = e; this.hashAdd(k, e); if (k.startsWith('docs/')) this.gen++; }
  unset(k) { this.hashDrop(k); delete this.files[k]; if (k.startsWith('docs/')) this.gen++; }
  /** Is this page here (and not deleted)? */
  live(name) { const e = this.files[`docs/${name}.verso`]; return !!e && !e.d && !e.x; }

  // ---------------------------------------------------------- pages' folders
  placeOf(name) { return own(this.places, name) ? this.places[name].g : ''; }
  /** Note which folder every page is in; a page that moved gets the time of now. */
  scanPlaces() {
    const docs = this.store.loadGroups().docs;
    for (const k of Object.keys(this.files)) {
      const name = this.pageName(k);
      // (a page renamed or deleted a moment ago may still have its entry: it keeps the folder it was in)
      if (!name || !this.live(name) || !this.present(k)) continue;
      this.notePlace(name, docs);
    }
  }
  notePlace(name, docs) {
    const g = own(docs, name) ? docs[name] : '', p = own(this.places, name) ? this.places[name] : null;
    if (p && p.g === g) return;
    this.places[name] = { g, t: p ? Date.now() : g ? 1 : 0 };
    this.gen++;
    this.dirty = true;
    if (p) this.touch(`docs/${name}.verso`);
  }
  /** A page another device renamed or deleted is not in its folder any more; the Bin keeps the folder's name for Restore. */
  unplace(name) {
    const all = this.store.loadGroups(), g = own(all.docs, name) ? all.docs[name] : '';
    if (!g) return;
    delete all.docs[name];
    this.store.saveGroups(all);
    this.forget('groups.json');
    if (this.binned && this.binned.name === name) {
      const idx = this.store.loadTrashIndex();
      idx[this.binned.file] = { name, group: g, deleted: Date.now() / 1000 };
      this.store.writeAtomic(this.store.p('trash', 'index.json'), JSON.stringify(idx, null, 1));
      this.forget('trash/index.json');
    }
  }
  /** Do here what another device did with a folder (picks.js cleanWent). Its pages keep the time of that change. */
  moveFolder(w) {
    const S = this.store.constructor, all = this.store.loadGroups(), have = S.findGroup(all, w.f);
    if (!have) return;
    let to = w.to;
    if (to) { const cut = to.lastIndexOf('/'), up = cut > 0 ? S.addGroup(all, to.slice(0, cut)) : ''; to = S.findGroup(all, to) || (up ? up + to.slice(cut) : to); }
    const at = g => (!S.under(g, have) ? g : w.k === 'folder' ? to + g.slice(have.length) : g === have ? to : (to ? to + '/' : '') + g.slice(have.length + 1));
    const docs = Object.fromEntries(Object.entries(all.docs).map(([n, g]) => [n, at(g)]));
    for (const [n, g] of Object.entries(docs)) if (g !== all.docs[n]) this.places[n] = { g, t: Math.max(Math.min(w.t, Date.now()), own(this.places, n) ? this.places[n].t : 0) };
    this.store.saveGroups(S.tidyGroups(all.groups.filter(g => w.k === 'folder' || g !== have).map(at), docs));
    this.forget('groups.json');
    this.gen++; this.dirty = true;
  }
  /** Pages that are gone but were in this folder: { page: folder }. Also one that went a moment ago: the index only says so once things are settled. */
  deadIn(from) {
    const S = this.store.constructor, f = lower(from);
    return Object.fromEntries(Object.entries(this.places).filter(([n, p]) => S.under(lower(p.g), f) && (!this.live(n) || !this.present(`docs/${n}.verso`))).map(([n, p]) => [n, p.g]));
  }
  /** These pages went to the Bin a moment ago: say so now, not once things are settled. (One that is not there may be half of a rename.) True = something is new. */
  noteBinned(names) {
    const bin = names.some(n => this.live(n)) ? new Set(this.store.trashItems().map(i => i.name)) : new Set();
    return names.filter(n => bin.has(n) && this.live(n) && this.scanKey(`docs/${n}.verso`)).length > 0;
  }
  /** The folder of pages that are gone was renamed or removed: they stay as shared or private as they were. With the time of that
   *  change, or another device that still has the page in the old folder would bring that folder back. */
  moveDead(w, dead) {
    const now = Date.now();
    for (const [n, g] of Object.entries(dead)) {
      this.places[n].t = Math.max(this.places[n].t, Math.min(w.t || now, now));
      this.places[n].g = w.k === 'folder' ? w.to + g.slice(w.f.length) : g.length === w.f.length ? w.to : (w.to ? w.to + '/' : '') + g.slice(w.f.length + 1);
      this.dirty = true;
    }
  }
  /** A page got another name here: which pictures are not its own goes along. */
  carry(from, to) {
    if (!own(this.foreign, from)) return;
    this.foreign[to] = this.foreign[from]; delete this.foreign[from];
    this.gen++; this.dirty = true;
  }
  /** The app renamed a page: note it now, so a new page with the old name is not taken for the old page. */
  renamed(from, to) {
    const a = `docs/${from}.verso`, b = `docs/${to}.verso`;
    this.forget(a); this.forget(b);
    if (from.toLowerCase() !== to.toLowerCase() || !this.present(a)) this.scanKey(a);
    this.scanKey(b);
    this.carry(from, to);
  }
  /** The folder another device says a page is in: the later word counts. */
  setPlace(name, p) {
    if (!p || typeof p.g !== 'string' || !Number.isSafeInteger(p.t) || p.t < 0 || (p.g && !this.store.constructor.validGroup(p.g))) return;
    const t = Math.min(p.t, Date.now()), mine = own(this.places, name) ? this.places[name] : null;
    if (!this.live(name)) this.placing.add(name);       // its text is still on the way
    if (mine && (mine.t > t || (mine.t === t && mine.g >= p.g))) return;
    this.places[name] = { g: p.g, t };
    this.gen++;
    this.dirty = true;
    if (this.live(name)) { this.putPlace(name); this.touch(`docs/${name}.verso`); }
  }
  /** Put a page in its noted folder in groups.json (made if it is not there yet). */
  putPlace(name) {
    const g = this.placeOf(name), all = this.store.loadGroups();
    if ((own(all.docs, name) ? all.docs[name] : '') === g) return;
    if (g) all.docs[name] = this.places[name].g = this.store.constructor.addGroup(all, g); else delete all.docs[name];
    this.store.saveGroups(all);
    this.forget('groups.json');
  }
  addFolder(g) {
    const all = this.store.loadGroups();
    if (this.store.constructor.findGroup(all, g)) return;
    this.store.constructor.addGroup(all, g);
    this.store.saveGroups(all);
    this.forget('groups.json');
  }
  /** The uploads a page's text names. (A locked page names none: its text can't be read.) */
  picturesOf(key) {
    const h = this.files[key].h;
    let s = this.shows.get(h);
    if (s) return s;
    s = new Set();
    try {
      for (const m of fs.readFileSync(this.pathOf(key), 'utf8').matchAll(MEDIA_IN_TEXT)) if (isMedia(m[0])) s.add('media/' + m[0]);
    } catch { return s; }               // gone this instant: the next scan sees it
    if (this.shows.size > 20000) this.shows.clear();
    this.shows.set(h, s);
    return s;
  }

  // ------------------------------------------------------------------- names
  /** What kind of file a key is ('doc', 'meta', 'media', 'hist', 'bin', 'binmedia'), or null if a peer may not send it. */
  kindOf(key) {
    if (typeof key !== 'string' || key.length > 400) return null;
    if (META.includes(key)) return 'meta';
    const p = key.split('/');
    if (p.length === 2 && p[0] === 'docs' && p[1].endsWith('.verso')) return this.validName(p[1].slice(0, -6)) ? 'doc' : null;
    if (p.length === 2 && p[0] === 'media') return isMedia(p[1]) ? 'media' : null;
    if (p.length === 3 && p[0] === 'history' && p[2].endsWith('.verso')) {
      const m = VERSION_RE.exec(p[2].slice(0, -6));
      return m && REASONS.has(m[2]) && this.validName(p[1]) ? 'hist' : null;
    }
    if (p.length === 2 && p[0] === 'trash') {
      const m = BIN_DOC_RE.exec(p[1]);
      return m && this.validName(m[1]) ? 'bin' : null;
    }
    if (p.length === 3 && p[0] === 'trash' && p[1] === 'media') {
      return BIN_MEDIA_RE.test(p[2]) && MEDIA_EXT.has(path.extname(p[2]).toLowerCase()) && !reserved(p[2]) ? 'binmedia' : null;
    }
    return null;
  }
  validKey(key) { return !!this.kindOf(key); }
  maxSize(key) { return SIZE[this.kindOf(key)] || 0; }
  pathOf(key) { return this.store.p(...key.split('/')); }
  pageName(key) { return key.startsWith('docs/') ? key.slice(5, -6) : null; }

  /** Exact names in a folder of the library, by lower-case name (so Foo and foo are told apart even on Windows). */
  names(dir, refresh) {
    let m = !refresh && this.dirs.get(dir);
    if (m) return m;
    m = new Map();
    try { for (const f of fs.readdirSync(dir ? this.store.p(...dir.split('/')) : this.store.dir)) m.set(lower(f), f); } catch { /* not there */ }
    this.dirs.set(dir, m);
    return m;
  }
  /** Forget what is known about the folders on the way to `key`, so the next look reads the disk. */
  forget(key) {
    const p = key.split('/');
    for (let i = 0; i < p.length; i++) this.dirs.delete(p.slice(0, i).join('/'));
  }
  /** Note in the name lists that `key` is now there (or gone). */
  noteName(key, there) {
    const p = key.split('/');
    for (let i = 0; i < p.length; i++) {
      const m = this.dirs.get(p.slice(0, i).join('/'));
      if (!m) continue;
      if (there) m.set(lower(p[i]), p[i]);
      else if (i === p.length - 1 && m.get(lower(p[i])) === p[i]) m.delete(lower(p[i]));
    }
  }
  /** Is the file for `key` here, with exactly this name (every folder on the way, too)? */
  present(key) {
    const p = key.split('/');
    for (let i = 0; i < p.length; i++) if (this.names(p.slice(0, i).join('/')).get(lower(p[i])) !== p[i]) return false;
    return true;
  }
  /** On a caseless disk: the key of what is here under a name that differs only in case. */
  clashOf(key) {
    if (!this.caseless || META.includes(key)) return null;
    const p = key.split('/');
    for (let i = 0; i < p.length; i++) {
      const have = this.names(p.slice(0, i).join('/')).get(lower(p[i]));
      if (have && have !== p[i]) return [...p.slice(0, i), have, ...p.slice(i + 1)].join('/');
      if (!have) return null;
    }
    return null;
  }
  /** A short name for messages: the page or file name. */
  label(key) {
    const p = key.split('/');
    if (p[0] === 'history') return p[1];
    return p[p.length - 1].replace(/\.verso$/, '');
  }

  /** The keys of everything here now. */
  localKeys() {
    const out = [];
    const add = (dir, prefix) => { for (const f of this.names(dir).values()) if (this.validKey(prefix + f)) out.push(prefix + f); };
    add('docs', 'docs/'); add('media', 'media/'); add('trash', 'trash/'); add('trash/media', 'trash/media/');
    for (const page of this.names('history').values()) add('history/' + page, `history/${page}/`);
    for (const m of META) if (this.present(m)) out.push(m);
    return out;
  }
  touch(key) { this.changed.add(key); this.dirty = true; }
  takeChanged() { const c = [...this.changed]; this.changed.clear(); return c; }

  /**
   * Look at one file again; a change made here gets this device's next count. True if its entry changed.
   * settle: leave a file that changed in the last moment for the next scan (it may still be being written).
   */
  scanKey(key, settle = false) {
    const L = this.files[key];
    if (L && L.x) {                                    // a clash: retry once the other name is gone
      if (L.x === 'clash' && !this.clashOf(key)) { this.unset(key); this.dirty = true; }
      return false;                                    // 'dup': the same version is here under another name
    }
    const here = this.present(key);
    if (here && L && !L.d && FIXED.has(this.kindOf(key))) return false;   // never changes once written
    let st = null;
    if (here) try { st = fs.statSync(this.pathOf(key), { bigint: true }); if (!st.isFile()) st = null; } catch { st = null; }
    if (!st) {
      if (!L || L.d) return false;
      this.set(key, { h: null, v: { ...L.v, [this.me]: (L.v[this.me] || 0) + 1 }, t: Date.now(), d: true, by: this.me, was: L.h });
      this.touch(key);
      return true;
    }
    const s = Number(st.size), m = st.mtimeNs.toString();
    if (L && !L.d && L.s === s && L.m === m) return false;
    if (settle && Date.now() - Number(st.mtimeNs / 1000000n) < SETTLE_MS) { this.unsettled = true; return false; }
    let h;
    try { h = sha(fs.readFileSync(this.pathOf(key))); } catch { return false; }   // gone this instant: next scan
    if (L && !L.d && L.h === h) { L.s = s; L.m = m; this.dirty = true; return false; }
    const v = { ...(L ? L.v : {}) };
    v[this.me] = (v[this.me] || 0) + 1;
    // t = when the file was changed (its mtime), not when this scan noticed: conflicts go to the later edit
    this.set(key, { h, v, t: Math.min(Number(st.mtimeNs / 1000000n), Date.now()), d: false, by: this.me, s, m });
    this.touch(key);
    const name = this.pageName(key);
    if (name) {
      if (L && L.d && L.was !== h) { this.remade.push(name); delete this.foreign[name]; }
      if (!settle || (L && L.d)) this.notePlace(name, this.store.loadGroups().docs);      // not with the folder of the page before it
      if (own(this.foreign, name)) {                    // taken out of the text here: putting it back is this device's own doing
        const now = this.picturesOf(key);
        for (const k of Object.keys(this.foreign[name])) if (!now.has(k)) delete this.foreign[name][k];
      }
    }
    return true;
  }

  /** Bring one key's entry up to date. A missing page or picture means a full scan: it may have been renamed. */
  refresh(key) {
    if (FIXED.has(this.kindOf(key))) {        // read just the file's own folder again (cheap; a Delete forever or prune shows)
      this.dirs.delete(key.slice(0, key.lastIndexOf('/')));
      return this.scanKey(key);
    }
    this.forget(key);
    if (this.present(key) || !this.files[key] || this.files[key].d) this.scanKey(key);
    else this.scan();
  }

  /** Look at everything. Returns the keys whose entries changed. */
  scan() {
    this.dirs.clear();
    this.unsettled = false;
    const out = [], gone = [], dups = [];
    for (const key of new Set([...this.localKeys(), ...Object.keys(this.files)])) {
      const L = this.files[key];
      if (L && L.x === 'dup') dups.push(key);
      if (L && !L.d && !L.x && !this.present(key)) gone.push(key);
      else if (this.scanKey(key, true)) out.push(key);
    }
    for (const key of gone) {                    // renamed by moving the file (known at once: what was chosen goes along)
      const h = this.files[key].h, name = this.pageName(key);
      const to = name && out.find(k => k !== key && this.pageName(k) && this.files[k].h === h && this.live(this.pageName(k)));
      if (to) { this.renames.push([name, this.pageName(to), this.placeOf(name)]); this.carry(name, this.pageName(to)); }
    }
    // A delete may be half of a rename whose new name is still settling: send both together, next scan.
    if (!this.unsettled) for (const key of gone) {
      if (this.scanKey(key)) out.push(key);
    }
    // A 'dup' stands for a version this device has under another name. When a page's History is cleared here (because it was locked),
    // that version goes as well, or the other device would keep the text. Not when the oldest version only made room for a new one:
    // then the folder is still full.
    if (!this.unsettled) for (const key of dups) {
      const L = this.files[key], dir = key.slice(0, key.lastIndexOf('/') + 1);
      if (!L || L.x !== 'dup' || [...(this.byHash.get(L.h) || [])].some(k => k !== key && k.startsWith(dir) && this.present(k))) continue;
      if (this.names(dir.slice(0, -1)).size >= MAX_VERSIONS - 1) continue;
      this.set(key, { h: null, v: { ...L.v, [this.me]: (L.v[this.me] || 0) + 1 }, t: Date.now(), d: true, by: this.me, was: L.h });
      this.touch(key);
      out.push(key);
    }
    this.scanPlaces();
    if (this.dirty) { this.save(); this.dirty = false; }
    return out;
  }

  /** Entries to send a peer (all of them, or just `keys`). */
  entries(keys) {
    const out = {};
    for (const k of keys || Object.keys(this.files)) if (this.files[k]) out[k] = wire(this.files[k]);
    return out;
  }

  /**
   * A peer's entry for `key`. Settles it here when no content is needed and returns null,
   * or returns 'get' when this device needs the content (try localCopy, else ask the peer; then applyData).
   */
  receive(key, entry, from = null) {
    const R = this.validKey(key) && cleanEntry(entry);
    if (!R) return null;
    this.refresh(key);
    const L = this.files[key];
    if (L && L.x) {
      if (L.x === 'dup' && compare(R.v, L.v) === 'newer') { this.set(key, R.d ? R : { ...R, x: 'dup' }); this.touch(key); }
      return null;
    }
    const c = compare(R.v, L ? L.v : {});
    if (c === 'older' || c === 'equal') return null;
    if (c === 'newer') {
      if (R.d) { this.applyDelete(key, R, from); return null; }
      if (L && !L.d && L.h === R.h) { this.set(key, { ...R, s: L.s, m: L.m, ...(L.via ? { via: L.via } : {}) }); this.touch(key); return null; }
      return 'get';
    }
    if (R.d || (L && !L.d && L.h === R.h)) {            // both deleted, same content, or deleted there but kept here
      if (!L) return null;
      const t = R.d ? L.t : Math.max(L.t, R.t);
      this.set(key, { ...L, v: maxVec(L.v, R.v), t });
      this.touch(key);
      return null;
    }
    return 'get';
  }

  /** The content of `entry` if this library already has it under another name (a move, a restore), else null. */
  localCopy(key, entry) {
    const R = cleanEntry(entry);
    if (!R || R.d) return null;
    for (const k of [...(this.byHash.get(R.h) || [])]) {
      if (k === key || !this.present(k)) continue;
      try { const b = fs.readFileSync(this.pathOf(k)); if (sha(b) === R.h) return b; } catch { /* gone meanwhile */ }
    }
    return null;
  }
  /** Is there a file with this content in the same folder as `key` (another name for the same History version)? */
  sameIn(key, h) {
    const dir = key.slice(0, key.lastIndexOf('/'));
    // read the folder itself: a version this device just made may not be in the index yet
    for (const f of this.names(dir, true).values()) {
      const k = `${dir}/${f}`, e = this.files[k];
      if (k === key || !this.validKey(k)) continue;
      if (e && !e.d && !e.x && e.s !== undefined) { if (e.h === h) return true; continue; }
      try { if (sha(fs.readFileSync(this.pathOf(k))) === h) return true; } catch { /* gone meanwhile */ }
    }
    return false;
  }

  /**
   * The peer's content for `key` (asked for after receive() said 'get'). True if anything changed.
   * from: the device it came from. Pictures its text names that the page here did not are noted as `foreign`.
   */
  applyData(key, entry, data, from = null) {
    const name = from && this.pageName(String(key)), L = this.files[key], via = from && from.slice(0, 16);
    const twin = name && !(L && !L.d) && entry && [...(this.byHash.get(entry.h) || [])].map(k => this.pageName(k)).find(n => n && (this.seen[from] || {})[n] === entry.h);
    const before = name && (L && !L.d && !L.x ? this.picturesOf(key) : twin ? this.picturesOf(`docs/${twin}.verso`) : new Set());
    const old = (name && own(this.foreign, twin || name) && this.foreign[twin || name]) || {};
    const h = L && L.h, did = this.takeData(key, entry, data), now = this.files[key];
    if (did && via && now && !now.d) {
      if (name && now.h !== h) {
        const f = {};
        for (const m of this.picturesOf(key)) if (own(old, m)) f[m] = old[m]; else if (!before.has(m)) f[m] = via;
        if (Object.keys(f).length) this.foreign[name] = f; else delete this.foreign[name];
        this.gen++;
      } else if (this.kindOf(key) === 'media' && now.h !== h) now.via = via;
    }
    return did;
  }
  takeData(key, entry, data) {
    const kind = this.kindOf(key), R = kind && cleanEntry(entry), name0 = this.pageName(String(key));
    if (!R || R.d || !Buffer.isBuffer(data) || sha(data) !== R.h) return false;
    const text = kind === 'doc' || kind === 'hist' || kind === 'bin';
    if (data.length > SIZE[kind] || (text && !isUtf8(data)) || (kind === 'meta' && !validMeta(key, data, this.validName))) {
      this.log(`refused ${this.label(key)}: not a valid ${kind === 'meta' ? key : kind === 'media' || kind === 'binmedia' ? 'file' : 'page'}`);
      return false;
    }
    this.refresh(key);
    const L = this.files[key];
    if (L && L.x) return false;
    const c = compare(R.v, L ? L.v : {});
    if (c === 'older' || c === 'equal') return false;
    if (c === 'conflict' && L && !L.d && L.h === R.h) return this.receive(key, entry) === null && false;
    const clash = this.clashOf(key);
    if (clash && (!L || L.d)) {
      this.set(key, { ...R, x: 'clash' });
      this.dirty = true;
      if (kind === 'doc' || kind === 'media') {
        this.log(`not added here: “${this.label(key)}” (this computer can't tell it apart from “${this.label(clash)}”)`, 'clash');
      }
      return false;
    }
    if (kind === 'hist' && (!L || L.d) && this.sameIn(key, R.h)) {   // e.g. both devices kept the same conflict text
      this.set(key, { ...R, x: 'dup' });
      this.touch(key);
      return false;
    }
    if (c === 'newer' || !L || L.d) {
      this.write(key, data, L, 'sync');
      this.set(key, { ...R, v: c === 'newer' ? R.v : maxVec(L.v, R.v), ...this.stat(key) });
      if (kind === 'doc' && this.placing.delete(name0)) this.putPlace(name0);
      this.touch(key);
      this.arrived(key, kind);
      return true;
    }
    const local = fs.readFileSync(this.pathOf(key));
    const win = winner(L, R), v = maxVec(L.v, R.v), name = this.label(key);
    if (kind === 'meta') {
      const merged = win === L ? mergeMeta(key, local, data) : mergeMeta(key, data, local);
      this.write(key, merged, L, null);
      this.set(key, { h: sha(merged), v, t: Math.max(L.t, R.t), d: false, by: win.by, ...this.stat(key) });
      this.log(`merged ${META_NAME[key]} changed on both devices`, 'merge');
    } else if (FIXED.has(kind)) {
      // a Bin item or History version that is different on the two devices (e.g. two libraries that each
      // had a trash/media/image.png before they were paired): keep both, the other under a free name
      if (win === L) this.keepBoth(key, data);
      else { this.keepBoth(key, local); this.write(key, data, L, null); }
      this.set(key, win === L ? { ...L, v } : { ...R, v, ...this.stat(key) });
    } else if (win === L) {
      if (kind === 'doc') this.store.snapshot(name, data, 'conflict');
      if (kind === 'media') this.binMedia(key, data);
      this.set(key, { ...L, v });
      if (kind === 'doc') this.log(`“${name}” was changed on both devices: kept the newer text here, the other is in its History`, 'conflict');
      if (kind === 'media') this.log(`“${name}” was changed on both devices: kept the newer one here, the other is in the Bin`, 'conflict');
    } else {
      if (kind === 'doc') this.store.snapshot(name, local, 'conflict');
      if (kind === 'media') this.binMedia(key, local);
      this.write(key, data, L, null);
      this.set(key, { ...R, v, ...this.stat(key) });
      if (kind === 'doc') this.log(`“${name}” was changed on both devices: took the newer text, this device's is in its History`, 'conflict');
      if (kind === 'media') this.log(`“${name}” was changed on both devices: took the newer one, this device's is in the Bin`, 'conflict');
    }
    this.touch(key);
    return true;
  }

  /** Something arrived: pages, folders and pins get their own line in the activity list, the rest is counted. */
  arrived(key, kind) {
    if (kind === 'doc') this.log(`updated “${this.label(key)}”`, 'got');
    else if (kind === 'meta') this.log(`updated ${META_NAME[key]}`, 'got');
    else this.tally[kind] = (this.tally[kind] || 0) + 1;
  }
  /** What arrived (or left the Bin) since the last call, as { kind: count }. */
  takeTally() { const t = this.tally; this.tally = {}; return t; }

  stat(key) {
    const st = fs.statSync(this.pathOf(key), { bigint: true });
    return { s: Number(st.size), m: st.mtimeNs.toString() };
  }

  /** Replace a file's content; the text a page had goes to History first when it was written on this device. */
  write(key, data, L, reason) {
    const p = this.pathOf(key), name = this.pageName(key);
    if (name && reason && this.present(key)) {
      const old = fs.readFileSync(p);
      const v = this.store.listVersions(name);
      const recent = v.length && Date.now() - v[0].time * 1000 < SNAP_GAP_MS;
      if (!old.equals(data) && (!L || L.by === this.me || !recent)) this.store.snapshot(name, old, reason);
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    this.store.writeAtomic(p, data);
    this.noteName(key, true);
  }

  /** (from: the device that says so. A page it does not have is not its new name for this one, but a copy made here.)
   *  Another key with this content, where a page (or upload) deleted as `key` may have moved: renamed or into the Bin. */
  twinOf(key, h, from = null) {
    const kind = this.kindOf(key);
    const ok = k => (kind === 'doc' ? (k.startsWith('docs/') && (!from || (this.seen[from] || {})[this.pageName(k)] === h)) || this.kindOf(k) === 'bin'
      : kind === 'media' ? k.startsWith('media/') || k.startsWith('trash/media/') : false);
    return [...(this.byHash.get(h) || [])].find(k => k !== key && ok(k) && this.present(k)) || null;
  }

  /** A peer deleted `key`. Pages and uploads go to the Bin unless they moved (renamed, or already in the Bin). */
  applyDelete(key, R, from = null) {
    const L = this.files[key], kind = this.kindOf(key), name = this.label(key);
    if (this.present(key)) {
      const twin = L && !L.d && L.h ? this.twinOf(key, L.h, from) : null;
      if (kind === 'doc' && twin && twin.startsWith('docs/')) {
        this.renames.push([name, this.label(twin), this.placeOf(name)]);
        this.carry(name, this.label(twin));
        this.store.moveHistory(name, this.label(twin));
        for (const d of ['history', `history/${name}`, `history/${this.label(twin)}`]) this.dirs.delete(d);
        fs.rmSync(this.pathOf(key), { force: true });
        this.log(`“${name}” was renamed to “${this.label(twin)}”`, 'got');
      } else if (kind === 'doc' || kind === 'media') {
        if (twin) fs.rmSync(this.pathOf(key), { force: true });
        else if (kind === 'doc') this.trashPage(name);
        else this.binMedia(key, null);
        // (an upload whose twin is another live upload was a duplicate: nothing went to the Bin)
        if (!twin || twin.startsWith('trash/')) this.log(`“${name}” was deleted on another device: it is in the Bin here`, 'got');
      } else {
        fs.rmSync(this.pathOf(key), { force: true });
        if (kind === 'hist') try { fs.rmdirSync(path.dirname(this.pathOf(key))); } catch { /* still has versions */ }
        // a restore on the other device also deletes the Bin file: then the same content is live here already
        const live = L && L.h && [...(this.byHash.get(L.h) || [])].some(k => (k.startsWith('docs/') || k.startsWith('media/')) && this.present(k));
        if ((kind === 'bin' || kind === 'binmedia') && !live) this.tally.binGone = (this.tally.binGone || 0) + 1;
      }
      this.noteName(key, false);
    }
    this.set(key, { h: null, v: R.v, t: R.t, d: true, by: R.by, ...(L && L.h ? { was: L.h } : {}) });
    this.touch(key);
  }

  /**
   * Like Store.trashDoc, but touches neither groups.json nor trash/index.json (they arrive from the peer by
   * themselves, and the web server may be changing them at this moment): the Bin reads this page's name and
   * time from its file name "Name (YYYYMMDD-HHMMSS).verso" instead.
   */
  trashPage(name) {
    const d = new Date(), z = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
    let k = 1, dest = this.store.p('trash', `${name} (${stamp}).verso`);
    while (fs.existsSync(dest)) dest = this.store.p('trash', `${name} (${stamp}-${++k}).verso`);
    fs.renameSync(this.store.docPath(name), dest);
    this.binned = { name, file: path.basename(dest) };
    const now = new Date();
    fs.utimesSync(dest, now, now);     // the Bin's "deleted" time when there is no index entry
    this.noteName('trash/' + path.basename(dest), true);
  }
  /** Save `data` beside `key` under a name nobody uses yet: History "<ns+1>-why", Bin "Name (stamp-2)" / "foo (2).png". */
  keepBoth(key, data) {
    const dir = key.slice(0, key.lastIndexOf('/')), file = key.slice(dir.length + 1), kind = this.kindOf(key);
    const taken = n => this.names(dir, true).has(lower(n));
    let n;
    if (kind === 'hist') {
      const m = VERSION_RE.exec(file.slice(0, -6));
      let ns = BigInt(m[1]);
      do { ns += 1n; n = `${ns}-${m[2]}.verso`; } while (taken(n));
    } else if (kind === 'bin') {
      const m = BIN_DOC_RE.exec(file);
      let k = 2;
      do { n = `${m[1]} (${m[2]}-${k++}).verso`; } while (taken(n));
    } else {
      const ext = path.extname(file), stem = file.slice(0, -ext.length).replace(/ \(\d{1,5}\)$/, '');
      let k = 2;
      do { n = `${stem} (${k++})${ext}`; } while (taken(n));
    }
    const dest = this.store.p(...dir.split('/'), n);
    this.store.writeAtomic(dest, data);
    this.noteName(`${dir}/${n}`, true);
  }
  /** Put an upload in the Bin: `data` (a copy) or, when null, the file of `key` itself. Same naming as the web app. */
  binMedia(key, data) {
    const file = key.split('/').pop(), ext = path.extname(file), stem = file.slice(0, -ext.length);
    fs.mkdirSync(this.store.p('trash', 'media'), { recursive: true });
    const bytes = data || fs.readFileSync(this.pathOf(key)), h = sha(bytes);
    let n = file, k = 2;
    while (fs.existsSync(this.store.p('trash', 'media', n))) {
      let same = false;
      try { same = sha(fs.readFileSync(this.store.p('trash', 'media', n))) === h; } catch { same = false; }
      if (same) { if (!data) fs.rmSync(this.pathOf(key), { force: true }); return; }    // already in the Bin
      n = `${stem} (${k++})${ext}`;
    }
    const dest = this.store.p('trash', 'media', n);
    if (data) this.store.writeAtomic(dest, data); else fs.renameSync(this.pathOf(key), dest);
    const now = new Date();
    fs.utimesSync(dest, now, now);
    this.noteName('trash/media/' + n, true);
    if (n !== file) {          // "foo (2).png": tell Restore the real name, or pages showing foo.png would lose it
      // Add the one entry and keep every other as it is: saveTrashIndex would drop entries whose Bin
      // files are still on their way from the peer, and that shorter list would then sync back.
      const idx = this.store.loadTrashIndex();
      idx['media/' + n] = { name: file, deleted: now.getTime() / 1000 };
      this.store.writeAtomic(this.store.p('trash', 'index.json'), JSON.stringify(idx, null, 1));
      this.forget('trash/index.json');
    }
  }

  flush() { if (this.dirty) { this.save(); this.dirty = false; } }
  counts() {
    const c = { pages: 0, pictures: 0, versions: 0, bin: 0, clashes: 0 };
    for (const [k, e] of Object.entries(this.files)) {
      if (e.d || (e.x && e.x !== 'clash')) continue;
      if (e.x) { if (k.startsWith('docs/')) c.clashes++; continue; }
      if (k.startsWith('docs/')) c.pages++;
      else if (k.startsWith('media/')) c.pictures++;
      else if (k.startsWith('history/')) c.versions++;
      else if (k.startsWith('trash/') && k !== 'trash/index.json') c.bin++;
    }
    return c;
  }
}
const META_NAME = { 'groups.json': 'folders', 'pins.json': 'pins', 'trash/index.json': 'the Bin list' };
function isUtf8(buf) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return true; } catch { return false; }
}

module.exports = { Library, compare, maxVec, winner, mergeMeta, validMeta, cleanEntry, sha, META, MAX_DOC, MAX_MEDIA };
