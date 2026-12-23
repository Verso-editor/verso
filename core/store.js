'use strict';
/*
 * Verso library on disk - the same layout as server.py, so the web app and the desktop app
 * can share one library (default ~/Appdata/verso, or $VERSO_DATA):
 *   docs/<name>.verso, media/, trash/ (+ trash/media/, trash/index.json),
 *   history/<name>/<ns>-<reason>.verso, groups.json
 * A page's version is its mtime in nanoseconds (same number Python's st_mtime_ns gives),
 * so 409 conflict checks work across both apps.
 * Everything is synchronous: one main process, so every change is naturally serialised.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const NAME_RE = /^[\p{L}\p{N}\p{M}_][\p{L}\p{N}\p{M}_ .,()&'+-]{0,99}$/u;
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.mp4', '.webm', '.ogg', '.mp3']);
const MEDIA_NAME_RE = /^[\p{L}\p{N}\p{M}_-]{1,100}\.[A-Za-z0-9]{2,5}$/u;   // a plain upload name, never a path
// Tests can shorten these through VERSO_TEST_* (tests/test_server.py runs the core as a child); unset in normal use.
const tune = (k, d) => (/^\d{1,9}$/.test(process.env[k] || '') ? Number(process.env[k]) : d);
const SNAP_GAP = tune('VERSO_TEST_SNAP_GAP', 10 * 60);
const MAX_VERSIONS = tune('VERSO_TEST_MAX_VERSIONS', 200);
const VERSION_RE = /^(\d{1,20})-([a-z]+)$/;
const REASONS = new Set(['auto', 'restore', 'replace', 'conflict', 'overwrite', 'ai', 'backup', 'sync']);
const MEDIA_GRACE = tune('VERSO_TEST_MEDIA_GRACE', 60);
const DOCLINK_RE = /\[\[([^\]\n]*)\]\]/g;
const TRASH_DOC_RE = /^(.*) \((\d{8}-\d{6})(?:-\d+)?\)\.verso$/;
const TRASH_STAMP_RE = / \((\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-\d+)?\)\.verso$/;
const BIN_DAYS = [0, 7, 30, 90, 365], DAY = 86400000, APART = 30 * DAY;       // after how many days the Bin may clear itself; 0 = never. APART: see clearOldBin
// Names Windows keeps for devices: "con.verso" cannot be a file there. Refused everywhere, so a
// library made on Linux still opens on Windows.
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const IS_WIN = process.platform === 'win32';

/** ~/Appdata/verso, as the web app uses. On Windows, Documents\\Verso: ~\\Appdata there is the hidden AppData folder. */
function defaultLibrary(documents) {
  if (IS_WIN) return path.join(documents || path.join(os.homedir(), 'Documents'), 'Verso');
  return path.join(os.homedir(), 'Appdata', 'verso');
}

// Verso was called Plume until 2026-12-16: library in ~/Appdata/plume, files *.plume.
const LEGACY = 'plume';

/** Carry an old library over once (same rules as server.py migrate_legacy). */
function migrateLegacy(dir, isDefault) {
  const old = path.join(os.homedir(), 'Appdata', LEGACY);
  if (isDefault && !fs.existsSync(dir) && fs.existsSync(old)) fs.renameSync(old, dir);
  const rename = folder => {
    if (!fs.existsSync(folder)) return;
    for (const f of fs.readdirSync(folder)) {
      if (!f.endsWith('.' + LEGACY)) continue;
      const to = path.join(folder, f.slice(0, -LEGACY.length) + 'verso');
      if (!fs.existsSync(to)) fs.renameSync(path.join(folder, f), to);
    }
  };
  rename(path.join(dir, 'docs'));
  rename(path.join(dir, 'trash'));
  const hist = path.join(dir, 'history');
  if (fs.existsSync(hist)) for (const d of fs.readdirSync(hist)) rename(path.join(hist, d));
}

/** Windows: a virus scanner or the search indexer can hold a file for a moment. Try again briefly. */
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (!IS_WIN || i >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
}
function sameDir(a, b) {
  try { const x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true }); return x.ino === y.ino && x.dev === y.dev; } catch { return false; }
}

class Store {
  constructor(dir) {
    const isDefault = !dir && !process.env.VERSO_DATA;
    this.dir = dir || process.env.VERSO_DATA || defaultLibrary();
    migrateLegacy(this.dir, isDefault);
    for (const d of ['docs', 'media', 'trash', 'trash/media', 'history']) fs.mkdirSync(path.join(this.dir, d), { recursive: true });
  }

  p(...parts) { return path.join(this.dir, ...parts); }
  docPath(name) { return this.p('docs', name + '.verso'); }
  exists(name) { return fs.existsSync(this.docPath(name)); }
  /** A page locked with a password (static/lock.js): its text is encrypted. */
  static isLocked(text) { return typeof text === 'string' && text.startsWith('locked: verso 1\n'); }
  static validName(n) { return typeof n === 'string' && NAME_RE.test(n) && !/[ .]$/.test(n) && !n.includes('..') && !RESERVED_RE.test(n); }
  versionOf(file) { return fs.statSync(file, { bigint: true }).mtimeNs.toString(); }
  mtime(file) { return fs.statSync(file).mtimeMs / 1000; }
  // A temporary name no other writer uses: the web server and the sync engine may write the same library.
  writeAtomic(file, data) { const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`; fs.writeFileSync(tmp, data); renameRetry(tmp, file); }
  liveNames() {
    return fs.readdirSync(this.p('docs')).filter(f => f.endsWith('.verso')).map(f => f.slice(0, -6))
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  read(name) { return fs.readFileSync(this.docPath(name), 'utf8'); }

  // ------------------------------------------------------------ groups
  // Folders nest: a path is "Work/Projects" (every part a valid name), and a folder's parents are always
  // listed too (server.py valid_group / add_group / tidy_groups).
  static validGroup(path) {
    const parts = typeof path === 'string' ? path.split('/') : [];
    return parts.length > 0 && parts.length <= Store.MAX_FOLDER_DEPTH && parts.every(p => Store.validName(p));
  }
  /** Add folder `path` and every folder above it; existing ones (any case) keep their spelling. Returns the stored path. */
  static addGroup(g, path) {
    let out = '';
    for (const part of path.split('/')) {
      const want = out ? `${out}/${part}` : part;
      let have = Store.findGroup(g, want);
      if (!have) { g.groups.push(want); have = want; }
      out = have;
    }
    return out;
  }
  static tidyGroups(groups, docs) {
    const g = { groups: [], docs: {} };
    for (const x of groups) if (Store.validGroup(x)) Store.addGroup(g, x);
    for (const [k, v] of Object.entries(docs)) {
      const have = typeof v === 'string' ? Store.findGroup(g, v) : null;
      if (have) g.docs[k] = have;
    }
    return g;
  }
  /** True for `folder` itself and every folder inside it. */
  static under(path, folder) { return path === folder || path.startsWith(folder + '/'); }
  loadGroups() {
    try {
      const g = JSON.parse(fs.readFileSync(this.p('groups.json'), 'utf8'));
      return Store.tidyGroups(Array.isArray(g.groups) ? g.groups : [], g.docs && typeof g.docs === 'object' ? g.docs : {});
    } catch { return { groups: [], docs: {} }; }
  }
  saveGroups(g) {
    const docs = {};
    for (const [k, v] of Object.entries(g.docs)) if (g.groups.includes(v) && this.exists(k)) docs[k] = v;
    g.docs = docs;
    this.writeAtomic(this.p('groups.json'), JSON.stringify(g, null, 1));
  }
  static findGroup(g, name) { return g.groups.find(x => x.toLowerCase() === name.toLowerCase()) || null; }

  // ------------------------------------------------- pins, tags, to-dos (server.py the same)
  loadPins() {
    try {
      const p = JSON.parse(fs.readFileSync(this.p('pins.json'), 'utf8')).pinned;
      return Array.isArray(p) ? p.filter(n => Store.validName(n)) : [];
    } catch { return []; }
  }
  savePins(pins) {
    const keep = [...new Set(pins)].filter(n => this.exists(n));
    this.writeAtomic(this.p('pins.json'), JSON.stringify({ pinned: keep }, null, 1));
  }
  /** `tags:` lines: commas separate tags (without a comma, spaces do); a leading # is dropped; unique, max 20. */
  static pageTags(text) {
    const out = [], seen = new Set();
    for (const m of String(text).matchAll(/^tags:[ \t]*(.*)$/gm)) {
      const raw = m[1].replace(/\r$/, '');
      for (let t of raw.includes(',') ? raw.split(',') : raw.split(/\s+/)) {
        t = t.trim().replace(/^#+/, '').split(/\s+/).filter(Boolean).join(' ').slice(0, 40).trim();
        const k = t.toLowerCase();
        if (t && !seen.has(k)) { seen.add(k); out.push(t); }
      }
    }
    return out.slice(0, 20);
  }
  /** [[line, text]] of the unticked [ ] lines, skipping fenced code and code/html/css/diagram blocks. */
  static openTodos(text) {
    const out = [];
    let fence = null, rawInd = null;
    String(text).split(/\r?\n/).forEach((line, i) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null; return; }
      if (f) { fence = f[1]; return; }
      const ind = line.length - line.trimStart().length;
      if (rawInd !== null) { if (!line.trim() || ind > rawInd) return; rawInd = null; }
      let m = /^(\s*)(?:code|html|css|diagram)(?::|\s*$)/.exec(line);
      if (m) { rawInd = m[1].length; return; }
      m = /^\s*(?:[-*+]\s+)?\[ \]\s+(\S.*)$/.exec(line);
      if (m) out.push([i + 1, m[1].trim().slice(0, 300)]);
    });
    return out;
  }

  // ----------------------------------------------------------- history
  histDir(name) { return this.p('history', name); }
  listVersions(name) {
    const d = this.histDir(name), out = [];
    if (!fs.existsSync(d)) return out;
    for (const f of fs.readdirSync(d)) {
      const m = f.endsWith('.verso') && VERSION_RE.exec(f.slice(0, -6));
      if (m) out.push({ id: f.slice(0, -6), ns: BigInt(m[1]), time: Number(m[1]) / 1e9, reason: m[2], size: fs.statSync(path.join(d, f)).size });
    }
    out.sort((a, b) => (b.ns > a.ns ? 1 : b.ns < a.ns ? -1 : 0));
    return out;
  }
  snapshot(name, data, reason) {
    const d = this.histDir(name);
    fs.mkdirSync(d, { recursive: true });
    const versions = this.listVersions(name), buf = Buffer.from(data);
    if (versions.length && fs.readFileSync(path.join(d, versions[0].id + '.verso')).equals(buf)) return versions[0].id;
    let ns = BigInt(Date.now()) * 1000000n;
    if (versions.length && ns <= versions[0].ns) ns = versions[0].ns + 1n;
    const vid = `${ns}-${reason}`;
    this.writeAtomic(path.join(d, vid + '.verso'), buf);
    for (const old of versions.slice(MAX_VERSIONS - 1)) fs.rmSync(path.join(d, old.id + '.verso'), { force: true });
    return vid;
  }
  snapshotBeforeWrite(name, old, force) {
    if (force) return this.snapshot(name, old, force);
    const v = this.listVersions(name);
    if (!v.length || Date.now() / 1000 - v[0].time >= SNAP_GAP) return this.snapshot(name, old, 'auto');
    return null;
  }
  moveHistory(from, to) {
    const src = this.histDir(from);
    if (!fs.existsSync(src) || from === to) return;
    const dst = this.histDir(to);
    if (from.toLowerCase() === to.toLowerCase() && (!fs.existsSync(dst) || sameDir(src, dst))) {
      // Only the case changed. On Windows and macOS src and dst are the same folder, so moving
      // file by file and then removing src would delete the history: rename the folder via a temporary name.
      const tmp = dst + '.renaming';
      fs.renameSync(src, tmp);
      fs.renameSync(tmp, dst);
      return;
    }
    fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src)) fs.renameSync(path.join(src, f), path.join(dst, f));
    fs.rmSync(src, { recursive: true, force: true });
  }

  // --------------------------------------------------------------- bin
  loadTrashIndex() {
    try { const i = JSON.parse(fs.readFileSync(this.p('trash', 'index.json'), 'utf8')); return i && typeof i === 'object' && !Array.isArray(i) ? i : {}; } catch { return {}; }
  }
  saveTrashIndex(idx) {
    const kept = {};
    for (const [k, v] of Object.entries(idx)) if (fs.existsSync(this.p('trash', k))) kept[k] = v;
    this.writeAtomic(this.p('trash', 'index.json'), JSON.stringify(kept, null, 1));
  }
  trashItems() {
    const idx = this.loadTrashIndex(), out = [];
    for (const f of fs.readdirSync(this.p('trash'))) {
      if (!f.endsWith('.verso')) continue;
      const st = fs.statSync(this.p('trash', f)), meta = idx[f] || {}, m = TRASH_DOC_RE.exec(f);
      out.push({ id: f, kind: 'page', name: meta.name || (m ? m[1] : f.slice(0, -6)), group: meta.group || '', deleted: meta.deleted || st.mtimeMs / 1000, size: st.size });
    }
    for (const f of fs.readdirSync(this.p('trash', 'media'))) {
      const st = fs.statSync(this.p('trash', 'media', f));
      if (!st.isFile()) continue;
      const meta = idx['media/' + f] || {};
      // the name Restore puts it back under: only a plain upload name (trash/index.json may come from another device)
      const name = typeof meta.name === 'string' && MEDIA_NAME_RE.test(meta.name) && MEDIA_EXT.has(path.extname(meta.name).toLowerCase()) ? meta.name : f;
      out.push({ id: 'media/' + f, kind: 'file', name, deleted: meta.deleted || st.mtimeMs / 1000, size: st.size });
    }
    return out.sort((a, b) => b.deleted - a.deleted);
  }
  /** Move a page to the Bin. Returns its id there (Undo restores exactly that one). */
  trashDoc(name) {
    const d = new Date(), z = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
    let k = 1, dest = this.p('trash', `${name} (${stamp}).verso`);
    while (fs.existsSync(dest)) dest = this.p('trash', `${name} (${stamp}-${++k}).verso`);
    const g = this.loadGroups(), group = g.docs[name];
    delete g.docs[name];
    fs.renameSync(this.docPath(name), dest);
    if (group !== undefined) this.saveGroups(g);
    const idx = this.loadTrashIndex();
    idx[path.basename(dest)] = { name, group: group || '', deleted: Date.now() / 1000 };
    this.saveTrashIndex(idx);
    return path.basename(dest);
  }
  /** Delete these Bin items ([{ id, kind, name }]) for good; a page with no other copy takes its History along. One that can't be
   *  deleted (another program holds it) stays and does not keep the others. Returns { done, failed: [error], over: [page names with no copy left] }. */
  purgeTrash(items, keepHistory = false) {
    const done = [], failed = [];
    for (const it of items) try { fs.rmSync(this.p('trash', it.id), { force: true }); done.push(it); } catch (e) { failed.push(e); }
    const left = new Set([...this.trashItems().filter(i => i.kind === 'page').map(i => i.name), ...this.liveNames()].map(n => n.toLowerCase()));
    const over = [...new Set(done.filter(it => it.kind === 'page' && !left.has(it.name.toLowerCase()) && Store.validName(it.name)).map(it => it.name))];
    if (!keepHistory) for (const n of over) try { fs.rmSync(this.histDir(n), { recursive: true, force: true }); } catch (e) { failed.push(e); }
    const idx = this.loadTrashIndex();
    for (const it of done) delete idx[it.id];
    this.writeAtomic(this.p('trash', 'index.json'), JSON.stringify(idx, null, 1));
    return { done: done.length, failed, over };
  }

  // The Bin can clear itself: bin.json = { days, since }. Off until chosen; a file that can't be read is off too.
  /** { days, since, history }: days 0 = never; since = when it was chosen (ms); history: page -> when its Bin copy went. */
  binClearing() {
    let days = 0, since = 0, history = {};
    try {
      const f = JSON.parse(fs.readFileSync(this.p('bin.json'), 'utf8'));
      if (f.days && BIN_DAYS.includes(f.days) && Number.isFinite(f.since) && f.since > 0) ({ days, since } = f);
      if (f.history && typeof f.history === 'object') history = Object.fromEntries(Object.entries(f.history).filter(([n, at]) => Store.validName(n) && Number.isFinite(at)));
    } catch { /* never chosen */ }
    return { days, since, history };
  }
  setBinClearing(days, now = Date.now()) {
    const how = this.binClearing();
    if (days !== how.days) this.writeAtomic(this.p('bin.json'), JSON.stringify({ ...how, days, since: now }));
  }
  /** Is this library paired with another device (Sync)? */
  isPaired() {
    try { return Object.keys(JSON.parse(fs.readFileSync(this.p('sync', 'config.json'), 'utf8')).devices || {}).length > 0; } catch (e) { return e.code !== 'ENOENT'; }     // can't tell: be careful
  }
  /** When this Bin item goes by itself (ms), or 0 for never. It counts from the last sign of life: the time in the Bin's list, the
   *  one in the file's name, and when the file came here (ctime), as the list may be missing or come from another device.
   *  Never within a day of the choice, so there is time to look in the Bin first. */
  binGoes(it, { days, since } = this.binClearing()) {
    if (!days) return 0;
    const m = it.kind === 'page' && TRASH_STAMP_RE.exec(it.id), at = [it.deleted * 1000, fs.statSync(this.p('trash', it.id)).ctimeMs];
    if (m) at.push(+new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    const last = Math.max(...at);
    return Number.isFinite(last) ? Math.max(last + days * DAY, since + DAY) : 0;
  }
  /** Delete for good what was in the Bin long enough. Returns how many. With Sync, the History of a page waits another 30 days
   *  (APART): the page may have been restored on a device that was offline, and Sync would take its History away there too. */
  clearOldBin(now = Date.now()) {
    const how = this.binClearing(), { history } = how, was = JSON.stringify(history);
    const old = how.days ? this.trashItems().filter(it => { const at = this.binGoes(it, how); return at > 0 && at <= now; }) : [];
    let done = 0;
    if (old.length) {
      const wait = this.isPaired(), r = this.purgeTrash(old, wait);
      done = r.done;
      if (wait) for (const n of r.over) history[n] = now;
      if (r.failed.length) console.error('bin:', r.failed[0].message);       // tried again the next time
    }
    if (Object.keys(history).length) {
      const used = new Set([...this.trashItems().filter(i => i.kind === 'page').map(i => i.name), ...this.liveNames()].map(n => n.toLowerCase()));
      for (const [n, at] of Object.entries(history)) {
        if (!used.has(n.toLowerCase())) {
          if (at + APART > now) continue;
          try { fs.rmSync(this.histDir(n), { recursive: true, force: true }); } catch (e) { console.error('bin:', e.message); continue; }
        }
        delete history[n];                 // gone, or the page is back: then its History is its own again
      }
    }
    if (JSON.stringify(history) !== was) this.writeAtomic(this.p('bin.json'), JSON.stringify({ ...how, history }));
    return done;
  }
  static freeName(base, taken, tag) {
    if (!taken.has(base.toLowerCase())) return base;
    base = base.slice(0, 85).replace(/[ .]+$/, '');
    let k = 1, n = `${base} (${tag})`;
    while (taken.has(n.toLowerCase())) n = `${base} (${tag} ${++k})`;
    return n;
  }

  // ------------------------------------------------------------- media
  safeMediaName(raw) {
    const base = path.basename(raw || 'file');
    let ext = path.extname(base).toLowerCase();
    if (ext === '.jpeg') ext = '.jpg';
    if (!MEDIA_EXT.has(ext)) return null;
    const stem = base.slice(0, base.length - path.extname(base).length).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 60) || 'image';
    let name = stem + ext, n = 2;
    while (fs.existsSync(this.p('media', name))) name = `${stem}-${n++}${ext}`;
    return name;
  }
  static mediaRefRe(fname) {
    return new RegExp('(?<![\\p{L}\\p{N}_.-])' + fname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_-])', 'u');
  }
  unusedMedia() {
    const live = this.liveNames().map(n => this.read(n));
    // a locked page's pictures can't be seen in its text: with one, nothing is called surely unused
    const anyLocked = live.some(t => Store.isLocked(t));
    let old = null;
    const out = [], now = Date.now() / 1000;
    for (const f of fs.readdirSync(this.p('media')).sort()) {
      const st = fs.statSync(this.p('media', f));
      if (!st.isFile() || now - st.mtimeMs / 1000 < MEDIA_GRACE) continue;
      const rx = Store.mediaRefRe(f);
      if (live.some(t => rx.test(t))) continue;
      if (old === null) {
        old = fs.readdirSync(this.p('trash')).filter(x => x.endsWith('.verso')).map(x => fs.readFileSync(this.p('trash', x), 'utf8'));
        for (const d of fs.readdirSync(this.p('history'))) {
          const hd = this.p('history', d);
          if (fs.statSync(hd).isDirectory()) for (const x of fs.readdirSync(hd)) if (x.endsWith('.verso')) old.push(fs.readFileSync(path.join(hd, x), 'utf8'));
        }
      }
      out.push({ name: f, size: st.size, modified: st.mtimeMs / 1000, old: old.some(t => rx.test(t)), locked: anyLocked });
    }
    return out;
  }

  // -------------------------------------------------------------- links
  /** Every [[link]] in every page: for backlinks, the graph and the link autocomplete. */
  static links(text) {
    const out = [];
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(DOCLINK_RE)) out.push({ target: m[1].split('|')[0].trim(), line: i + 1, at: m.index, text: line });
    });
    return out;
  }
}
Store.MAX_FOLDER_DEPTH = 8;

function snippet(line, at, width = 90) {
  const start = Math.max(0, at - Math.floor(width / 3));
  const s = line.slice(start, start + width).trim();
  return (start > 0 ? '…' : '') + s + (start + width < line.length ? '…' : '');
}

module.exports = { Store, defaultLibrary, snippet, REASONS, BIN_DAYS, MEDIA_GRACE, SNAP_GAP, MAX_VERSIONS, VERSION_RE };
