'use strict';
/*
 * The /api routes: ONE copy for the web app (core/serve.js, behind server.py's sign-in) and the desktop app.
 * handle({method, path, query, header(name), body, bodyFile?}) -> {status, body, type, headers} or
 * {status, type, headers, file, remove} for a file on disk (a backup).
 * GET /api/graph (pages + [[links]] between them), GET /api/names (for [[ autocomplete) are used by the desktop.
 * ext: the Store add-ons (extensions.js) for /api/extensions; optional.
 * Locked pages (static/lock.js) are encrypted text: search finds them by name only, and to-dos, links,
 * replace-in-all-pages and tags leave them out.
 */
const fs = require('fs');
const path = require('path');
const { Store, snippet, REASONS, BIN_DAYS, MAX_VERSIONS, VERSION_RE } = require('./store');
// static/zip.js: beside the app when installed (shared/), in the source tree otherwise
const os = require('os');
const crypto = require('crypto');
const { writeZip, readZip } = require('./zipfile');
const MAX_TODOS = 2000;
const MAX_BACKUP = 4 * 1024 ** 3 - 1;      // no zip64: one backup file is at most 4 GB
const MEDIA_FILE_RE = /^[\p{L}\p{N}\p{M}_-]{1,100}\.[A-Za-z0-9]{2,5}$/u;
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.mp4', '.webm', '.ogg', '.mp3']);

const MAX_DOC = 5 * 1024 * 1024;
const MAX_MEDIA = 50 * 1024 * 1024;
const json = (status, obj) => ({ status, body: JSON.stringify(obj), type: 'application/json' });
const err = (status, msg, extra = {}) => json(status, { error: msg, ...extra });
const valid = Store.validName;

function findPattern(find, cas, word) {
  let pat = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (word) pat = `(?<![\\p{L}\\p{N}_])${pat}(?![\\p{L}\\p{N}_])`;
  return new RegExp(pat, 'gu' + (cas ? '' : 'i'));
}

/** onMove({ kind: 'page' | 'folder' | 'gone', from, to, docs }), { kind: 'move', names, group } or { kind: 'back', name }: a page or folder was renamed, moved, removed or brought back by Undo (Sync follows it). */
function makeApi(store, ext = null, onMove = () => {}) {
  const S = store;

  function getRoutes(path, query) {
    if (path === '/api/docs') {
      const groups = S.loadGroups().docs, pins = new Set(S.loadPins());
      return json(200, S.liveNames().map(n => {
        const st = fs.statSync(S.docPath(n));
        return { name: n, modified: st.mtimeMs / 1000, size: st.size, group: groups[n] || '',
          tags: Store.pageTags(headText(S.docPath(n))), pinned: pins.has(n), locked: Store.isLocked(headText(S.docPath(n), 16)) };
      }).sort((a, b) => b.modified - a.modified));
    }
    if (path === '/api/groups') return json(200, { groups: [...S.loadGroups().groups].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())) });
    if (path.startsWith('/api/docs/')) {
      const name = path.slice(10);
      if (!valid(name)) return err(400, 'bad name');
      if (!S.exists(name)) return err(404, 'no such page');
      const f = S.docPath(name);
      return { status: 200, body: fs.readFileSync(f), type: 'text/plain; charset=utf-8', headers: { 'X-Modified': String(S.mtime(f)), 'X-Version': S.versionOf(f) } };
    }
    if (path === '/api/search') return search(query.get('q') || '');
    if (path === '/api/todos') return todos();
    if (path.startsWith('/api/backlinks/')) return backlinks(path.slice(15));
    if (path.startsWith('/api/history/')) return history(path.slice(13));
    if (path === '/api/trash') {
      const how = S.binClearing();
      return json(200, { days: how.days, items: S.trashItems().map(it => ({ ...it, ...(how.days ? { goes: S.binGoes(it, how) / 1000 } : {}) })) });
    }
    if (path === '/api/media/unused') return json(200, { files: S.unusedMedia() });
    if (path === '/api/graph') return graph();
    if (path === '/api/names') return json(200, { names: S.liveNames() });
    if (path === '/api/extensions' && ext) return json(200, { extensions: ext.list() });
    return err(404, 'not found');
  }

  function headText(f, size = 65536) {
    const fd = fs.openSync(f, 'r');
    try { const b = Buffer.alloc(size), n = fs.readSync(fd, b, 0, b.length, 0); return b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
  }
  /** A page's text, or null for a locked page (nothing in it can be searched or linked). */
  const openText = n => { const t = S.read(n); return Store.isLocked(t) ? null : t; };

  function todos() {
    const groups = S.loadGroups().docs, pins = S.loadPins(), out = [];
    const order = new Map(pins.map((n, k) => [n, k]));
    const names = S.liveNames().sort((a, b) => (order.get(a) ?? order.size) - (order.get(b) ?? order.size) || a.toLowerCase().localeCompare(b.toLowerCase()));
    for (const n of names) {
      for (const [line, text] of Store.openTodos(openText(n) || '')) {
        out.push({ name: n, group: groups[n] || '', line, text });
        if (out.length >= MAX_TODOS) return json(200, { items: out, more: true });
      }
    }
    return json(200, { items: out, more: false });
  }

  function pin(req) {
    const names = req.names, on = req.pinned;
    if (!Array.isArray(names) || !names.length || names.length > 500 || !names.every(valid) || typeof on !== 'boolean') return err(400, 'bad request');
    let pins = S.loadPins().filter(n => !names.includes(n));
    if (on) pins = pins.concat(names.filter(n => S.exists(n)));
    S.savePins(pins);
    return json(200, { ok: true, pinned: S.loadPins() });
  }

  /** A .zip of the library, as server.py backup(): pages, folders, pins, add-ons; media and history when asked. */
  function backup(req) {
    try { return makeBackup(req); } catch (e) {
      if (e.message !== 'too large') throw e;
      // a bigger one could be made but not read back in here (restore takes at most MAX_BACKUP)
      return err(413, 'The library is too big for one backup file (over 4 GB or 65,535 files). Untick History, or pictures and videos, and try again.');
    }
  }

  function makeBackup(req) {
    const files = [];
    let total = 0;
    const add = (name, f) => {
      const st = fs.statSync(f);
      total += st.size;
      if (total > MAX_BACKUP || files.length >= 0xFFFF) throw new Error('too large');
      files.push({ name, file: f, date: st.mtime });
    };
    const names = S.liveNames();
    for (const n of names) add(`docs/${n}.verso`, S.docPath(n));
    for (const f of ['groups.json', 'pins.json', 'extensions.json']) if (fs.existsSync(S.p(f))) add(f, S.p(f));
    if (req.media !== false) {
      for (const f of fs.readdirSync(S.p('media')).sort()) {
        if (f.startsWith('.') || !fs.statSync(S.p('media', f)).isFile()) continue;
        add(`media/${f}`, S.p('media', f));
        files[files.length - 1].compress = false;
      }
    }
    if (req.history === true) {
      for (const d of fs.readdirSync(S.p('history')).sort()) {
        if (!valid(d) || !fs.statSync(S.p('history', d)).isDirectory()) continue;
        for (const f of fs.readdirSync(S.p('history', d)).filter(x => x.endsWith('.verso')).sort()) add(`history/${d}/${f}`, S.p('history', d, f));
      }
    }
    files.push({ name: 'verso-backup.json', data: JSON.stringify({ verso_backup: 1, made: new Date().toISOString(), pages: names.length }) });
    // written to a temp file one entry at a time (a library with videos can be GBs), sent, then deleted
    const out = path.join(os.tmpdir(), `verso-backup-${process.pid}-${crypto.randomBytes(6).toString('hex')}.zip`);
    try { writeZip(out, files); } catch (e) { fs.rmSync(out, { force: true }); throw e; }
    const day = new Date().toISOString().slice(0, 10);
    return { status: 200, file: out, remove: true, type: 'application/zip', headers: { 'Content-Disposition': `attachment; filename="verso-backup-${day}.zip"` } };
  }

  /** Bring a backup back: never overwrites or deletes anything. `body`: the .zip (Buffer), or `file`: its path. */
  function restore(body, file) {
    let tmp = null;
    if (!file) {
      if (body.length > MAX_BACKUP) return err(413, 'This backup is too large to restore (over 4 GB).');
      tmp = file = path.join(os.tmpdir(), `verso-restore-${process.pid}-${crypto.randomBytes(6).toString('hex')}.zip`);
      fs.writeFileSync(file, body, { mode: 0o600 });
    }
    let entries;
    try {
      try { entries = readZip(file, { maxTotal: 8 * 1024 ** 3, maxFile: MAX_MEDIA }); } catch (e) {
        return err(400, e.message === 'too large' ? 'This backup is too large to restore here.' : 'This is not a Verso backup (.zip) file.');
      }
      try { return restoreEntries(entries); } finally { entries.close(); }
    } finally { if (tmp) fs.rmSync(tmp, { force: true }); }
  }
  function restoreEntries(entries) {
    // an entry is read when it is used (and a damaged one is skipped), so the backup never sits in memory whole
    const readOk = e => { try { return e.read(); } catch { return null; } };
    const by = new Map(entries.map(e => [e.name, e]));
    if (!by.has('verso-backup.json')) return err(400, 'This .zip is not a Verso backup: it has no verso-backup.json.');
    const jsonOf = n => { try { const v = JSON.parse(Buffer.from(by.has(n) ? by.get(n).read() : '{}').toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
    const added = [], kept = [], skipped = [];
    let same = 0, media = 0;
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    // one page whatever the case of its name (as copy, rename and the Bin): "lab notes" is the library's "Lab notes"
    const live = new Map(S.liveNames().map(x => [x.toLowerCase(), x]));
    for (const e of entries) {
      const n = e.name;
      if (n.startsWith('docs/') && n.endsWith('.verso') && n.split('/').length === 2) {
        let name = n.slice(5, -6);
        const data = e.size <= MAX_DOC && valid(name) ? readOk(e) : null;
        if (!data) { skipped.push(n); continue; }
        try { utf8.decode(data); } catch { skipped.push(n); continue; }
        const buf = Buffer.from(data);
        if (!live.has(name.toLowerCase())) { S.writeAtomic(S.docPath(name), buf); live.set(name.toLowerCase(), name); added.push(name); continue; }
        name = live.get(name.toLowerCase());
        if (fs.readFileSync(S.docPath(name)).equals(buf)) same++;
        else { S.snapshot(name, buf, 'backup'); kept.push(name); }
      } else if (n.startsWith('media/') && n.split('/').length === 2) {
        const f = n.slice(6);
        if (!MEDIA_FILE_RE.test(f) || !MEDIA_EXT.has(path.extname(f).toLowerCase())) { skipped.push(n); continue; }
        if (fs.existsSync(S.p('media', f))) continue;
        const data = readOk(e);
        if (!data) { skipped.push(n); continue; }
        fs.writeFileSync(S.p('media', f), data);
        media++;
      } else if (!(n.startsWith('history/') || ['groups.json', 'pins.json', 'extensions.json', 'verso-backup.json'].includes(n))) skipped.push(n);
    }
    // page history (backups made with "Page history" ticked), as server.py: earlier versions of every page the
    // library now has; an existing version id is left alone; each page keeps at most MAX_VERSIONS.
    let history = 0;
    const grew = new Set();
    for (const e of entries) {
      const n = e.name;
      if (!n.startsWith('history/')) continue;
      const parts = n.split('/');
      if (parts.length !== 3 || !parts[2].endsWith('.verso')) { skipped.push(n); continue; }
      const vid = parts[2].slice(0, -6);
      if (!valid(parts[1]) || !VERSION_RE.test(vid)) { skipped.push(n); continue; }
      const name = live.get(parts[1].toLowerCase());
      if (!name) continue;   // history of a page in neither the library nor the backup (e.g. one in the Bin)
      const target = path.join(S.histDir(name), vid + '.verso');
      if (fs.existsSync(target)) continue;
      const data = e.size <= MAX_DOC ? readOk(e) : null;
      if (!data) { skipped.push(n); continue; }
      try { utf8.decode(data); } catch { skipped.push(n); continue; }
      fs.mkdirSync(S.histDir(name), { recursive: true });
      S.writeAtomic(target, Buffer.from(data));
      history++;
      grew.add(name);
    }
    for (const name of grew) for (const old of S.listVersions(name).slice(MAX_VERSIONS)) fs.rmSync(path.join(S.histDir(name), old.id + '.verso'), { force: true });
    const bg = jsonOf('groups.json'), g = S.loadGroups();
    for (const x of Array.isArray(bg.groups) ? bg.groups : []) if (Store.validGroup(x)) Store.addGroup(g, x);
    const bdocs = bg.docs && typeof bg.docs === 'object' ? bg.docs : {};
    for (const n of added) if (typeof bdocs[n] === 'string' && Store.validGroup(bdocs[n])) g.docs[n] = Store.addGroup(g, bdocs[n]);
    S.saveGroups(g);
    const bp = jsonOf('pins.json').pinned;
    if (Array.isArray(bp)) S.savePins(S.loadPins().concat(bp.filter(n => added.includes(n))));
    return json(200, { ok: true, added, kept, same, media, history, skipped: skipped.slice(0, 50) });
  }

  function search(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
    if (!words.length) return json(200, { results: [] });
    const groups = S.loadGroups().docs, out = [];
    for (const n of S.liveNames()) {
      const text = openText(n) ?? '', low = text.toLowerCase(), nl = n.toLowerCase();
      const inName = words.every(w => nl.includes(w));
      if (!inName && !words.every(w => low.includes(w) || nl.includes(w))) continue;
      let count = 0;
      for (const w of words) count += low.split(w).length - 1;
      const lines = [];
      const all = text.split('\n');
      for (let i = 0; i < all.length && lines.length < 3; i++) {
        const ll = all[i].toLowerCase(), hits = words.map(w => ll.indexOf(w)).filter(x => x >= 0);
        if (hits.length) lines.push({ line: i + 1, text: snippet(all[i], Math.min(...hits)) });
      }
      out.push({ name: n, group: groups[n] || '', inName, count, lines });
    }
    out.sort((a, b) => (a.inName === b.inName ? 0 : a.inName ? -1 : 1) || b.count - a.count || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return json(200, { results: out.slice(0, 100) });
  }

  function backlinks(name) {
    if (!valid(name)) return err(400, 'bad name');
    const want = name.toLowerCase(), out = [];
    for (const n of S.liveNames()) {
      if (n === name) continue;
      const l = Store.links(openText(n) || '').find(x => x.target.toLowerCase() === want);
      if (l) out.push({ name: n, line: l.line, text: snippet(l.text, l.at) });
    }
    return json(200, { links: out });
  }

  function graph() {
    const names = S.liveNames(), lower = new Map(names.map(n => [n.toLowerCase(), n]));
    const groups = S.loadGroups().docs, edges = [], missing = new Set();
    for (const n of names) {
      const seen = new Set();
      for (const l of Store.links(openText(n) || '')) {
        const to = lower.get(l.target.toLowerCase()) || l.target;
        if (!to || seen.has(to) || to === n) continue;
        seen.add(to);
        if (!lower.has(to.toLowerCase())) missing.add(to);
        edges.push({ from: n, to });
      }
    }
    return json(200, { nodes: names.map(n => ({ name: n, group: groups[n] || '' })), missing: [...missing], edges });
  }

  function history(rest) {
    const at = rest.indexOf('/'), name = at < 0 ? rest : rest.slice(0, at), vid = at < 0 ? '' : rest.slice(at + 1);
    if (!valid(name)) return err(400, 'bad name');
    if (!vid) return json(200, { versions: S.listVersions(name).map(({ ns, ...v }) => v) });
    const f = S.p('history', name, vid + '.verso');
    if (!/^\d{1,20}-[a-z]+$/.test(vid) || !fs.existsSync(f)) return err(404, 'no such version');
    return { status: 200, body: fs.readFileSync(f), type: 'text/plain; charset=utf-8' };
  }

  /** POST /api/history/clear {name}: delete every earlier version of a page (after locking it). */
  function historyClear(req) {
    const name = req.name;
    if (!valid(name)) return err(400, 'bad name');
    if (!S.exists(name)) return err(404, 'no such page');
    const n = S.listVersions(name).length;
    fs.rmSync(S.histDir(name), { recursive: true, force: true });
    return json(200, { ok: true, removed: n });
  }

  function put(path, header, body) {
    if (!path.startsWith('/api/docs/')) return err(404, 'not found');
    const name = path.slice(10);
    if (!valid(name)) return err(400, 'bad name');
    if (body.length > MAX_DOC) return err(413, 'too large');
    const text = new TextDecoder('utf-8', { fatal: true });
    try { text.decode(body); } catch { return err(400, 'not utf-8'); }
    const base = header('x-base-version'), reason = header('x-snapshot'), f = S.docPath(name);
    const exists = fs.existsSync(f), old = exists ? fs.readFileSync(f) : null, current = exists ? S.versionOf(f) : '0';
    const ok = () => json(200, { ok: true, version: S.versionOf(f), modified: S.mtime(f) });
    if (base != null && base !== current) {
      if (old && old.equals(body)) return ok();
      const kept = base !== '0' ? S.snapshot(name, body, 'conflict') : null;
      return err(409, exists ? 'changed in another window' : 'deleted in another window', { version: current, kept });
    }
    if (exists) {
      if (old.equals(body)) return ok();
      S.snapshotBeforeWrite(name, old, REASONS.has(reason) ? reason : null);
    }
    S.writeAtomic(f, body);
    return ok();
  }

  function postRoutes(path, header, body, bodyFile) {
    if (path === '/api/backup/restore') return restore(body, bodyFile);
    if (path === '/api/media') {
      let name = S.safeMediaName(decodeURIComponent(header('x-filename') || ''));
      if (!name) return err(415, 'unsupported file type');
      if (body.length > MAX_MEDIA) return err(413, 'file too large');
      fs.writeFileSync(S.p('media', name), body);
      return json(200, { ok: true, name });
    }
    let req;
    try { req = JSON.parse(body.length ? body.toString('utf8') : '{}'); } catch { req = null; }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return err(400, 'bad json');
    const h = { '/api/rename': rename, '/api/copy': copyDocs, '/api/trash': trashPost, '/api/replace': replace,
      '/api/media/clean': mediaClean, '/api/groups': r => groupsPost(r, false), '/api/move': r => groupsPost(r, true),
      '/api/pin': pin, '/api/backup': backup, '/api/history/clear': historyClear,
      '/api/extensions': r => (ext ? json(...ext.post(r)) : err(404, 'not found')) }[path];
    return h ? h(req) : err(404, 'not found');
  }

  function rename(req) {
    const from = String(req.from ?? ''), to = String(req.to ?? '').trim();
    if (!valid(from) || !valid(to)) return err(400, 'bad name');
    if (!S.exists(from)) return err(404, 'no such page');
    if (S.exists(to) && from.toLowerCase() !== to.toLowerCase()) return err(409, 'a page with that name already exists');
    fs.renameSync(S.docPath(from), S.docPath(to));
    S.moveHistory(from, to);
    const g = S.loadGroups();
    if (from in g.docs) { g.docs[to] = g.docs[from]; delete g.docs[from]; S.saveGroups(g); }
    const pins = S.loadPins();
    if (pins.includes(from)) S.savePins(pins.map(n => (n === from ? to : n)));
    onMove({ kind: 'page', from, to });
    return json(200, { ok: true, name: to });
  }

  function copyDocs(req) {
    const names = req.names;
    if (!Array.isArray(names) || !names.length || names.length > 500 || !names.every(valid)) return err(400, 'bad names');
    const miss = names.find(n => !S.exists(n));
    if (miss) return err(404, 'no such page: ' + miss);
    const g = S.loadGroups(), taken = new Set(S.liveNames().map(n => n.toLowerCase())), made = [];
    for (const n of names) {
      const base = n.slice(0, 88).replace(/[ .]+$/, '');
      let k = 1, nw = `${base} (copy)`;
      while (taken.has(nw.toLowerCase())) nw = `${base} (copy ${++k})`;
      taken.add(nw.toLowerCase());
      S.writeAtomic(S.docPath(nw), fs.readFileSync(S.docPath(n)));
      if (g.docs[n]) g.docs[nw] = g.docs[n];
      made.push(nw);
    }
    S.saveGroups(g);
    return json(200, { ok: true, names: made });
  }

  function groupsPost(req, move) {
    const g = S.loadGroups();
    if (move) {
      const names = req.names;
      let group = String(req.group || '').trim();
      if (!Array.isArray(names) || !names.length || !names.every(valid)) return err(400, 'bad names');
      const miss = names.find(n => !S.exists(n));
      if (miss) return err(404, 'no such page: ' + miss);
      if (group) {
        if (!Store.validGroup(group)) return err(400, 'bad group name');
        group = Store.addGroup(g, group);
      }
      for (const n of names) { if (group) g.docs[n] = group; else delete g.docs[n]; }
      S.saveGroups(g);
      onMove({ kind: 'move', names, group });
      return json(200, { ok: true, group });
    }
    let name = String(req.name || '').trim();
    if (!Store.validGroup(name)) return err(400, 'bad group name');
    const have = Store.findGroup(g, name), folders = [...g.groups];
    let out = g;
    if (req.action === 'create') {
      name = Store.addGroup(g, name);
    } else if (req.action === 'rename') {   // also moves a folder (to = its new path), with everything inside it
      let to = String(req.to || '').trim();
      if (!have) return err(404, 'no such group');
      if (!Store.validGroup(to)) return err(400, 'bad group name');
      if (to.toLowerCase().startsWith(have.toLowerCase() + '/')) return err(400, 'a folder cannot go inside itself');
      const clash = Store.findGroup(g, to);
      if (clash && clash !== have) return err(409, 'a group with that name exists');
      const depth = x => x.split('/').length - 1;
      if (to.split('/').length + Math.max(...g.groups.filter(x => Store.under(x, have)).map(x => depth(x) - depth(have))) > Store.MAX_FOLDER_DEPTH) {
        return err(400, `folders go at most ${Store.MAX_FOLDER_DEPTH} deep`);
      }
      const cut = to.lastIndexOf('/');
      if (cut > 0) to = Store.addGroup(g, to.slice(0, cut)) + to.slice(cut);   // the new place's own spelling
      const moved = x => (Store.under(x, have) ? to + x.slice(have.length) : x);
      out = Store.tidyGroups(g.groups.map(moved), Object.fromEntries(Object.entries(g.docs).map(([k, v]) => [k, moved(v)])));
      name = to;
    } else if (req.action === 'delete') {   // its pages and folders move up one level
      if (!have) return err(404, 'no such group');
      const cut = have.lastIndexOf('/'), parent = cut > 0 ? have.slice(0, cut) : '';
      const up = x => (!Store.under(x, have) ? x : x === have ? parent : (parent ? parent + '/' : '') + x.slice(have.length + 1));
      out = Store.tidyGroups(g.groups.filter(x => x !== have).map(up), Object.fromEntries(Object.entries(g.docs).map(([k, v]) => [k, up(v)])));
      name = parent;
    } else return err(400, 'unknown action');
    const docs = req.action === 'delete' ? Object.fromEntries(Object.entries(g.docs).filter(([, x]) => Store.under(x, have))) : null;
    S.saveGroups(out);
    // Undo of a delete: the same folders again (also those above it that this made), the inner ones first
    if (req.action === 'create' && req.back === true) for (const x of g.groups.filter(x => !folders.includes(x)).reverse()) onMove({ kind: 'back', name: x });
    if (req.action === 'rename') onMove({ kind: 'folder', from: have, to: name });
    if (docs) onMove({ kind: 'gone', from: have, to: name, docs, folders });
    return json(200, { ok: true, group: name });
  }

  function trashPost(req) {
    if (req.action === 'keep') {                 // how long things stay in the Bin before it clears itself
      if (!BIN_DAYS.includes(req.days)) return err(400, 'bad number of days');
      S.setBinClearing(req.days);
      return json(200, { ok: true, days: req.days });
    }
    const items = new Map(S.trashItems().map(i => [i.id, i]));
    let ids;
    if (req.action === 'empty') ids = [...items.keys()];
    else {
      ids = req.ids;
      if (!Array.isArray(ids) || !ids.length || !ids.every(i => typeof i === 'string')) return err(400, 'bad ids');
      const miss = ids.find(i => !items.has(i));
      if (miss) return err(404, 'not in the bin: ' + miss);
    }
    const idx = S.loadTrashIndex();
    if (req.action === 'restore') {
      const files = ids.filter(i => items.get(i).kind === 'file').map(i => items.get(i).name);
      const clash = files.find(f => fs.existsSync(S.p('media', f)) || files.filter(x => x === f).length > 1);
      if (clash) return err(409, `a file called ${clash} already exists`);
      const g = S.loadGroups(), taken = new Set(S.liveNames().map(n => n.toLowerCase())), done = [];
      for (const i of ids) {
        const it = items.get(i);
        if (it.kind === 'file') { fs.renameSync(S.p('trash', i), S.p('media', it.name)); done.push({ kind: 'file', name: it.name }); continue; }
        const name = Store.freeName(valid(it.name) ? it.name : 'Restored page', taken, 'restored');
        taken.add(name.toLowerCase());
        fs.renameSync(S.p('trash', i), S.docPath(name));
        let group = it.group || '';
        if (group && Store.validGroup(group)) {
          group = Store.addGroup(g, group);
          g.docs[name] = group;
        }
        done.push({ kind: 'page', name, group });
      }
      S.saveGroups(g); S.saveTrashIndex(idx);
      return json(200, { ok: true, restored: done });
    }
    if (req.action === 'purge' || req.action === 'empty') {
      const { done, failed } = S.purgeTrash(ids.map(i => items.get(i)));
      if (failed.length) return err(500, `${done} of ${ids.length} deleted. ${failed[0].message}`);
      return json(200, { ok: true, purged: ids.length });
    }
    return err(400, 'unknown action');
  }

  /** Where the handwriting of a page is, [start, end): strokes and the names of its pictures, which are no words of the page. */
  const inkIn = text => [...text.matchAll(/^[ \t]*handwriting:[ \t]+[\u2800-\u28ff]+[ \t\r]*(?:\n[ \t]+(?:[\u2800-\u28ff]+|image:[^\n]*))*/gm)].map(m => [m.index, m.index + m[0].length]);
  function replace(req) {
    const { find } = req, repl = req.replace ?? '';
    if (typeof find !== 'string' || !find || typeof repl !== 'string' || find.length > 1000 || repl.length > 10000) return err(400, 'bad find / replace');
    const rx = findPattern(find, !!req.case, !!req.word), only = Array.isArray(req.names) ? req.names : null, skip = new Set(req.skip || []);
    const out = [];
    for (const n of S.liveNames()) {
      if ((only && !only.includes(n)) || skip.has(n)) continue;
      const text = openText(n);
      if (text === null) continue;          // a locked page: its text can't be searched or changed here
      let count = 0;
      const ink = inkIn(text);
      const next = text.replace(rx, (m, ...more) => {
        const at = more.find(x => typeof x === 'number');
        if (ink.some(([a, b]) => at < b && at + m.length > a)) return m;
        count++;
        return repl;
      });
      if (!count) continue;
      const item = { name: n, count };
      if (!req.dry) {
        S.snapshot(n, Buffer.from(text), 'replace');
        S.writeAtomic(S.docPath(n), next);
        item.version = S.versionOf(S.docPath(n));
      }
      out.push(item);
    }
    return json(200, { ok: true, pages: out, total: out.reduce((a, i) => a + i.count, 0) });
  }

  function mediaClean(req) {
    const names = req.names;
    if (!Array.isArray(names) || !names.length || !names.every(n => typeof n === 'string')) return err(400, 'bad names');
    const unused = new Set(S.unusedMedia().map(f => f.name)), idx = S.loadTrashIndex(), moved = [];
    for (const n of names) {
      if (!unused.has(n) || n.includes('/') || n.startsWith('.')) continue;
      const dot = n.lastIndexOf('.'), stem = dot > 0 ? n.slice(0, dot) : n, ext = dot > 0 ? n.slice(dot) : '';
      let dest = n, k = 2;
      while (fs.existsSync(S.p('trash', 'media', dest))) dest = `${stem} (${k++})${ext}`;
      fs.renameSync(S.p('media', n), S.p('trash', 'media', dest));
      idx['media/' + dest] = { name: n, deleted: Date.now() / 1000 };
      moved.push(n);
    }
    S.saveTrashIndex(idx);
    return json(200, { ok: true, moved });
  }

  return function handle({ method, path, query, header, body, bodyFile = null }) {
    try {
      if (method === 'GET' || method === 'HEAD') return getRoutes(path, query || new URLSearchParams());
      if (header('x-verso') !== '1') return err(403, 'missing X-Verso header');
      if (method === 'PUT') return put(path, header, body);
      if (method === 'DELETE') {
        const name = path.startsWith('/api/docs/') ? path.slice(10) : '';
        if (!valid(name) || !S.exists(name)) return err(404, 'no such page');
        return json(200, { ok: true, bin: S.trashDoc(name) });
      }
      if (method === 'POST') return postRoutes(path, header, body, bodyFile);
      return err(405, 'method not allowed');
    } catch (e) {
      return err(500, e.message);
    }
  };
}

module.exports = { MAX_DOC, makeApi, MAX_BACKUP };
