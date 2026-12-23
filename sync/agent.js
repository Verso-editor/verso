#!/usr/bin/env node
'use strict';
/*
 * Verso sync agent: keeps one library in step with the devices it is paired with.
 *
 *   node sync/agent.js --data <library folder> [--app web|desktop]
 *
 * The web server (server.py) and the desktop app each start it as a child and talk to it over
 * stdin/stdout, one JSON object per line: {id, op, args} -> {id, ok, result | error}. It stops when stdin
 * closes. Only one agent works on a library at a time (sync/owner.json); a second one waits and shows
 * what the first is doing.
 *
 * Everything sync keeps lives in <library>/sync/: device.key + device.crt (this library's identity,
 * private), config.json (name, relay, paired devices), index.json (engine.js), owner.json, status.json,
 * incoming/ (pieces of big files on their way here; emptied at start).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { EventEmitter } = require('events');
const ws = require('./ws');
const I = require('./identity');
const { Library } = require('./engine');
const { Link, secure, pair, syncOver, cleanName } = require('./peer');
const { CHALLENGE_LABEL } = require('./relay');
const P = require('./picks');
const { Share } = require('./share');

function loadStore() {
  for (const p of [path.join(__dirname, '..', 'core', 'store.js')]) {
    if (fs.existsSync(p)) return require(p).Store;
  }
  throw new Error('core/store.js not found next to the sync folder');
}

const DEFAULT_RELAY = process.env.VERSO_RELAY || 'wss://relay.versoeditor.co.za';
const OWNER_FRESH_MS = 35000;
const INVITE_LEN = 6, SECRET_LEN = 14;

/** "wss://host[:port][/v1]" -> "wss://host[:port]"; ws:// only to this computer (tests). Throws if unusable. */
function relayBase(url) {
  const u = new URL(String(url || '').trim());
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && local)) throw new Error('the relay address must start with wss://');
  if (u.username || u.password || u.search || u.hash) throw new Error('the relay address should be just wss://name');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}

const formatCode = c => c.match(/.{1,5}/g).join('-');

// ------------------------------------------------------------------------------ relay connection
class Relay extends EventEmitter {
  constructor(identity) { super(); this.identity = identity; this.state = 'off'; this.error = ''; this.ws = null; this.retry = 1000; }
  start(base) {
    this.base = base; this.stopped = false;
    if (!this.ws && !this.connecting) this.connect();
  }
  stop() { this.stopped = true; clearTimeout(this.timer); if (this.ws) this.ws.close(); this.ws = null; this.set('off'); }
  set(state, error = '') { this.state = state; this.error = error; this.emit('state'); }
  async connect() {
    this.connecting = true;
    this.set('connecting');
    let sock;
    try { sock = await ws.connect(this.base + '/v1', { maxMessage: 64 * 1024 }); } catch (e) {
      this.connecting = false;
      return this.again(e.message);
    }
    this.connecting = false;
    if (this.stopped) return sock.close();
    this.ws = sock;
    sock.on('message', (text, binary) => {
      let m;
      try { m = binary ? null : JSON.parse(text); } catch { m = null; }
      if (!m) return;
      if (m.op === 'challenge') {
        const sig = crypto.sign(null, Buffer.concat([CHALLENGE_LABEL, Buffer.from(m.nonce, 'base64')]), this.identity.privateKey);
        sock.sendJson({ op: 'hello', key: this.identity.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), sig: sig.toString('base64') });
      } else if (m.op === 'ready') {
        this.retry = 1000; this.limits = m.limits || null;
        this.set('online');
        this.emit('ready');
      } else this.emit('msg', m);
    });
    sock.on('close', () => {
      if (this.ws === sock) this.ws = null;
      if (!this.stopped) this.again(this.state === 'online' ? 'lost the connection' : 'the relay closed the connection');
    });
  }
  again(why) {
    if (this.stopped) return;
    this.set('offline', why);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 60000);
  }
  send(m) { return !!(this.ws && this.state === 'online' && this.ws.sendJson(m)); }
}

// ------------------------------------------------------------------------------------- the agent
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** Is a device's choice still the one of Verso 2.7 or older, that meant everything? */
const old = d => !d.pick || d.pick.all === true;
class Agent {
  constructor(dir, app = 'desktop') {
    const Store = loadStore();
    this.app = app;
    this.store = new Store(dir);
    this.dir = this.store.p('sync');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.identity = I.loadIdentity(this.dir);
    this.Store = Store;
    this.readConfig();
    this.activity = [];
    this.library = () => new Library(this.store, this.identity.id, { validName: Store.validName, log: (t, k) => this.note(t, k) });
    this.lib = this.library();
    this.relay = new Relay(this.identity);
    this.links = new Map();      // device id -> { link, sync, since }
    this.spent = new Map();      // device id -> time its daily relay allowance comes back
    this.online = new Set();     // paired devices the relay says are online
    this.invite = null;          // { code, invite, secret, expires }
    this.joining = null;         // { invite, secret, until }
    this.pairing = null;         // { state, message, time }
    this.token = crypto.randomBytes(12).toString('hex');
    this.owner = false;
    this.dropped = new Map();    // removed folder -> { device id: what was chosen for it }, for Undo
    this.relay.on('ready', () => {
      this.watch();
      // the relay forgets a device's codes when its connection drops: hand a still-valid one in again
      if (this.invite && this.invite.until > Date.now()) this.relay.send({ op: 'invite', invite: this.invite.invite });
    });
    this.relay.on('msg', m => this.onRelay(m));
    this.relay.on('state', () => this.writeStatus());
  }

  // ---------------------------------------------------------------- config
  configFile() { return path.join(this.dir, 'config.json'); }
  tmpDir() { return path.join(this.dir, 'incoming'); }
  loadConfig() {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(this.configFile(), 'utf8')); } catch { c = {}; }
    const name = cleanName(c.name) || (this.app === 'web' ? 'Verso web app' : cleanName(os.hostname())) || 'Verso device';
    let relay = DEFAULT_RELAY;
    try { relay = relayBase(c.relay || DEFAULT_RELAY); } catch { relay = DEFAULT_RELAY; }
    const devices = (Array.isArray(c.devices) ? c.devices : []).filter(d => d && I.isDeviceId(d.id) && d.id !== this.identity.id)
      .map(d => { this.upgraded = this.upgraded || old(d); return { id: d.id, name: cleanName(d.name) || 'Verso device', added: Number(d.added) || Date.now(), lastSync: Number(d.lastSync) || 0,
        ...(d.renamed === true ? { renamed: true } : {}),      // named here: the device's own name no longer replaces it
        pick: old(d) ? this.ticked(d.pick) : this.cleanPick(d.pick) }; });
    return { name, relay, devices, paused: c.paused === true };
  }
  /**
   * The choice of Verso 2.7 and older for "everything", or from before there was a choice: every folder and page there
   * is now gets a tick: a new page outside the ticked folders must not sync by itself.
   * Pages the index still knows count as well: one deleted or renamed while Verso was closed has yet to be told.
   */
  ticked(pick) {
    const { groups, docs } = this.known(), p = this.cleanPick({ ...pick, every: true });
    P.setNew(p, false, groups, docs);
    return p;
  }
  /** Take over an older choice when the app starts, also without the add-on: a page made or moved from then on is not one that was there. */
  static upgrade(dir) {
    let c;
    try { c = JSON.parse(fs.readFileSync(path.join(dir, 'sync', 'config.json'), 'utf8')); } catch { return; }
    if (!c || !Array.isArray(c.devices) || !c.devices.some(d => d && old(d))) return;
    const a = new Agent(dir);
    if (a.upgraded) a.writeConfig();
  }
  /** Every folder, and every page with its folder: { groups, docs }. Also pages the index (else: the one on the disk) still has that are gone. */
  known(index) {
    const { groups, docs } = this.store.loadGroups(), pages = {};
    if (!index) try { index = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) || {}; } catch { index = {}; }
    const places = index.places || {};
    for (const k of Object.keys(index.files || {})) {
      const n = k.startsWith('docs/') && k.endsWith('.verso') ? k.slice(5, -6) : '';
      if (this.Store.validName(n)) pages[n] = own(places, n) && typeof places[n].g === 'string' ? places[n].g : '';
    }
    for (const n of this.store.liveNames()) pages[n] = own(docs, n) ? docs[n] : '';
    return { groups, docs: pages };
  }
  /** Take the settings from the disk as they are. `saved`: what the disk had then, to tell this app's changes from another's. */
  readConfig() {
    this.configMtime = this.configStamp();
    this.config = this.loadConfig();
    this.saved = JSON.parse(JSON.stringify(this.config));
  }
  /**
   * The other Verso app may have changed the settings since: bring its changes in and keep this app's own.
   * Returns { gone, changed }: the ids of devices it removed, and of those whose choice it changed.
   */
  mergeConfig() {
    const out = { gone: [], changed: [] };
    if (this.configStamp() === this.configMtime) return out;
    const mine = this.config, base = this.saved, of = (c, id) => c.devices.find(d => d.id === id);
    this.readConfig();
    const now = this.config;
    for (const k of ['name', 'relay', 'paused']) if (mine[k] !== base[k]) now[k] = mine[k];
    now.devices = now.devices.filter(d => of(mine, d.id) || !of(base, d.id));                       // removed here
    for (const d of mine.devices) {
      const b = of(base, d.id), n = of(now, d.id);
      if (!n) { if (b) out.gone.push(d.id); else now.devices.push(d); continue; }                     // removed there, or new here
      const was = JSON.stringify(d.pick);
      if (b && d.name !== b.name && !n.renamed) n.name = d.name;
      n.lastSync = Math.max(n.lastSync, d.lastSync);
      P.merge(n.pick, b ? b.pick : { folders: {}, pages: {} }, d.pick);
      if (d.pick.gone) n.pick.gone = { ...n.pick.gone, ...d.pick.gone };
      const known = new Set(((b && b.pick.went) || []).map(w => w.t)), left = new Set((d.pick.went || []).map(w => w.t));
      const went = [...(n.pick.went || []).filter(w => left.has(w.t) || !known.has(w.t)), ...(d.pick.went || []).filter(w => !known.has(w.t))].sort((x, y) => x.t - y.t);
      if (went.length) n.pick.went = went; else delete n.pick.went;
      if (JSON.stringify(n.pick) !== was) out.changed.push(d.id);
    }
    return out;
  }
  /** Act on what the other app changed. */
  heed({ gone, changed }) {
    if (!this.owner || !(gone.length || changed.length)) return;
    for (const id of gone) this.forget(id);
    for (const id of changed) this.tell(id);
    this.watch();
  }
  /** A device was removed. Only the app that runs sync may touch the index: the other one has an old copy of it. */
  forget(id) {
    const l = this.links.get(id);
    if (l) l.link.end();
    this.online.delete(id);
    for (const was of this.dropped.values()) delete was[id];      // paired again, it starts with nothing: Undo gives it no folder
    if (!this.owner) return;
    delete this.lib.seen[id]; delete this.lib.went[id]; this.lib.dirty = true;
  }
  saveConfig() {
    const news = this.mergeConfig();
    this.writeConfig();
    this.heed(news);
  }
  writeConfig() {
    const tmp = `${this.configFile()}.${process.pid}.tmp`;   // the standby app may save it too
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.configFile());
    this.configMtime = this.configStamp();
    this.saved = JSON.parse(JSON.stringify(this.config));
  }
  configStamp() { try { return fs.statSync(this.configFile()).mtimeMs; } catch { return 0; } }
  cleanPick(p) { return P.clean(p, n => this.Store.validName(n), g => this.Store.validGroup(g)); }
  /** Save a changed choice and act on it: the other device hears of it at once. */
  picked(d) {
    this.saveConfig();
    this.tell(d.id);
  }
  tell(id) {
    if (this.owner) this.lib.scanPlaces();      // a renamed folder: look where the pages are now before anything is offered
    const l = this.links.get(id);
    if (l && l.sync) {
      l.share.bump();
      l.sync.picked();
      if (l.share.peer && l.share.peer.old) l.link.end();     // an older Verso only compares pages when it connects
    }
    this.writeStatus();
  }
  /** A page or folder was renamed, moved or removed in the app (core/api.js): the choices follow it. */
  moved(m) {
    const runs = this.owner || this.alone;
    if (!this.owner) this.readConfig();
    if (m.kind === 'move') {
      const less = this.config.devices.filter(d => { const was = JSON.stringify(d.pick); P.pagesMoved(d.pick, m.names, m.group); return JSON.stringify(d.pick) !== was; });
      if (!this.owner) { if (less.length) this.saveConfig(); } else for (const d of less) this.picked(d);
      return;
    }
    if (m.kind === 'back') return this.folderBack(m.name.toLowerCase());
    if (runs) {                                // first what else was renamed, by the choices as they were; nothing is sent before all is done
      if (m.kind === 'page') this.lib.renamed(m.from, m.to); else try { this.lib.scan(); } catch (e) { console.error('scan:', e.message); }
    }
    // (the other app runs sync: its index, as it is on the disk, knows which pages were in the folder)
    const dead = m.kind === 'page' ? {} : (runs ? this.lib : this.library()).deadIn(m.from);
    if (m.kind === 'gone') {
      const f = m.from.toLowerCase();
      this.dropped.set(f, Object.fromEntries(this.config.devices.filter(d => own(d.pick.folders, f)).map(d => [d.id, d.pick.folders[f]])));
      if (this.owner && this.lib.noteBinned(Object.keys(dead))) this.spread();      // before the folder, or the Bin there would not know it
    }
    const before = runs ? this.followed() : [];
    const grew = this.config.devices.filter(d => {
      const was = JSON.stringify(d.pick);
      if (m.kind === 'page') P.pageRenamed(d.pick, m.from, m.to, this.folderOf(m.to), this.folderOf(m.to));
      else {
        this.tellWent(d, { f: m.from, to: m.to, k: m.kind, t: Date.now() });
        if (m.kind === 'folder') P.folderRenamed(d.pick, m.from, m.to); else P.folderGone(d.pick, m.from, m.to, { ...dead, ...m.docs }, m.folders);
      }
      return JSON.stringify(d.pick) !== was || before.includes(d);
    });
    if (runs) this.lib.moveDead({ f: m.from, to: m.to, k: m.kind }, dead);
    if (!this.owner) { if (grew.length) this.saveConfig(); } else for (const d of grew) this.picked(d);
    if (this.owner && m.kind === 'page') this.spread();
  }
  /** Undo made a removed folder again: what was chosen for it counts again, also that it stays here. */
  folderBack(f) {
    const was = this.dropped.get(f) || {};
    this.dropped.delete(f);
    const back = this.config.devices.filter(d => own(was, d.id) && !own(d.pick.folders, f));
    for (const d of back) d.pick.folders[f] = was[d.id];
    if (!this.owner) { if (back.length) this.saveConfig(); } else for (const d of back) this.picked(d);
  }
  /** No agent runs (the add-on is out, or sync is paused for a moment): the choices and the index follow the change all the same. */
  static movedWithout(dir, m) {
    if (!fs.existsSync(path.join(dir, 'sync', 'config.json'))) return;
    const a = new Agent(dir), o = a.readOwner();
    a.alone = !(o && Date.now() - Number(o.ts) < OWNER_FRESH_MS);
    a.moved(m);
    if (a.alone) a.lib.save();
  }
  /** A folder shared with this device was renamed or removed: it is told (now, or when it connects). */
  tellWent(d, w) {
    if (P.folder(d.pick, w.f) !== true) return;
    const last = d.pick.went && d.pick.went.length ? d.pick.went[d.pick.went.length - 1].t : 0;
    d.pick.went = [...(d.pick.went || []), { ...w, t: Math.max(w.t, last + 1) }].slice(-200);
  }
  /** A paired device renamed or removed folders it shares: do the same here, and let the choices for every device follow. */
  went(id, list) {
    const from = this.device(id), S = this.Store;
    for (const w of from ? list : []) {
      const all = this.store.loadGroups(), have = S.findGroup(all, w.f);
      if (have && P.folder(from.pick, w.f) === true) {
        const l = this.links.get(id), keep = !!l && !!l.share && l.share.whole();      // then groups.json itself is on its way
        const dead = this.lib.deadIn(have), docs = { ...dead, ...Object.fromEntries(Object.entries(all.docs).filter(([, g]) => S.under(g, have))) };
        const existed = !!w.to && !!S.findGroup(all, w.to);
        for (const d of this.config.devices) {
          if (d !== from && !keep) this.tellWent(d, { ...w, t: Date.now() });
          P.followed(d.pick, w, docs, { existed, keep, folders: all.groups });
        }
        if (!keep) { this.lib.moveFolder(w); this.lib.moveDead({ ...w, f: have }, dead); }
      }
      this.lib.went[id] = w.t; this.lib.dirty = true;
    }
    this.saveConfig();
    for (const [other, l] of this.links) if (other !== id && l.sync) { l.share.bump(); l.sync.picked(); }
  }
  device(id) { return this.config.devices.find(d => d.id === id); }

  note(text, kind = 'info') {
    this.activity.unshift({ time: Date.now(), text, kind });
    this.activity.length = Math.min(this.activity.length, 40);
    this.writeStatus();
  }

  // ------------------------------------------------------- one agent per library
  ownerFile() { return path.join(this.dir, 'owner.json'); }
  readOwner() { try { return JSON.parse(fs.readFileSync(this.ownerFile(), 'utf8')); } catch { return null; } }
  writeOwner() {
    const tmp = this.ownerFile() + '.' + this.token;
    fs.writeFileSync(tmp, JSON.stringify({ token: this.token, app: this.app, ts: Date.now() }));
    fs.renameSync(tmp, this.ownerFile());
  }
  async claim() {
    const o = this.readOwner();
    if (o && o.token !== this.token && Date.now() - Number(o.ts) < OWNER_FRESH_MS) { this.other = o.app; return false; }
    this.writeOwner();
    await new Promise(r => setTimeout(r, 300));       // two starting at once: the last write wins
    const now = this.readOwner();
    return !!now && now.token === this.token;
  }
  async tick() {
    if (this.halted) return;
    if (this.owner) {
      const o = this.readOwner();
      if (o && o.token !== this.token) { this.note('another Verso app took over sync for this library'); return this.becomeStandby(o.app); }
      this.writeOwner();
      this.reloadConfigIfChanged();
      return;
    }
    const won = await this.claim();
    if (this.halted) return this.dropOwner();     // stopped while claiming: start nothing
    if (won) this.becomeOwner();
    else this.writeStatus();
  }
  becomeOwner() {
    this.readConfig();              // another app ran sync until now: its choices and its index are the newest
    if (this.upgraded) { this.writeConfig(); this.upgraded = false; }      // now: pages made from here on are new
    this.lib = this.library();
    this.owner = true;
    this.other = null;
    fs.rmSync(this.tmpDir(), { recursive: true, force: true });   // pieces of files a stopped agent never finished
    this.lib.scan();
    this.watchFiles();
    if (!this.config.paused) this.relay.start(this.config.relay);
    this.writeStatus();
  }
  becomeStandby(app) {
    this.owner = false; this.other = app;
    this.relay.stop();
    for (const l of this.links.values()) l.link.end();
    this.unwatchFiles();
  }
  /** The standby app (the other Verso app on this computer) may have renamed or removed a device. */
  reloadConfigIfChanged() {
    if (this.configStamp() !== this.configMtime) this.saveConfig();
  }

  start() { return (this.ready = this.ready || this.boot()); }
  async boot() {
    if (this.halted) return;
    this.tickTimer = setInterval(() => this.tick().catch(e => console.error(e)), 10000);
    this.scanTimer = setInterval(() => this.owner && this.scanNow(), Number(process.env.VERSO_SYNC_SCAN_MS) || 15000);
    this.peerTimer = setInterval(() => this.dialAll(), 60000);
    await this.tick();
  }
  stop() {
    this.halted = true;     // for good: a start() still claiming the library gives up (see tick)
    clearInterval(this.tickTimer); clearInterval(this.scanTimer); clearInterval(this.peerTimer);
    clearTimeout(this.kickTimer); clearTimeout(this.flushTimer);
    if (this.pickTimer) { clearTimeout(this.pickTimer); this.pickTimer = null; if (this.owner) this.saveConfig(); }
    this.relay.stop();
    for (const l of this.links.values()) l.link.end();
    this.unwatchFiles();
    if (this.owner) this.lib.flush();
    this.dropOwner();
  }
  /** Give up owner.json if it is ours (also right after a claim this agent was stopped during). */
  dropOwner() {
    this.owner = false;
    const o = this.readOwner();
    if (o && o.token === this.token) fs.rmSync(this.ownerFile(), { force: true });
  }

  // ------------------------------------------------------------- local changes
  watchFiles() {
    this.unwatchFiles();
    const kick = () => { clearTimeout(this.kickTimer); this.kickTimer = setTimeout(() => this.scanNow(), 600); };
    this.watchers = [];
    for (const d of [this.store.p('docs'), this.store.dir, this.store.p('media'), this.store.p('trash'), this.store.p('trash', 'media')]) {
      try { this.watchers.push(fs.watch(d, kick)); } catch { /* the timer scans anyway */ }
    }
  }
  unwatchFiles() { (this.watchers || []).forEach(w => w.close()); this.watchers = []; }
  scanNow() {
    this.reloadConfigIfChanged();         // the other app may have renamed a folder: its new name in the choices comes first
    try { this.lib.scan(); } catch (e) { console.error('scan:', e.message); }
    if (this.lib.unsettled) { clearTimeout(this.kickTimer); this.kickTimer = setTimeout(() => this.scanNow(), 400); }
    this.spread();
    for (const l of this.links.values()) if (l.sync) l.sync.widen();
  }
  /**
   * Pages renamed by moving the file, or by another device, stay chosen (or left out) under their new name. A new page
   * with the name of one that is gone is not that page: a tick for the old one does not count for it.
   */
  follow() { for (const d of this.followed()) this.picked(d); }
  /** The same without telling anyone yet: the devices whose choice changed. */
  followed() {
    const made = this.lib.remade.splice(0), todo = this.lib.renames.splice(0);
    if (!made.length && !todo.length) return [];
    return this.config.devices.filter(d => {
      const was = JSON.stringify(d.pick);
      for (const n of made) if (d.pick.pages[n] === true) delete d.pick.pages[n];
      for (const [from, to, g] of todo) {
        const on = P.page(d.pick, from, g), now = P.page(d.pick, to, this.lib.placeOf(to));
        if (on !== undefined && !(on === true && now === true)) P.pageRenamed(d.pick, from, to, g, this.lib.placeOf(to));
        else if (on === true) { delete d.pick.pages[from]; (d.pick.gone = d.pick.gone || {})[from] = true; }
      }
      return JSON.stringify(d.pick) !== was;
    });
  }
  /** Tell every connected device what changed here. */
  spread() {
    this.follow();
    const keys = this.lib.takeChanged();
    if (this.lib.dirty && !this.flushTimer) {          // a first sync brings thousands of files: save the index now and then
      this.flushTimer = setTimeout(() => { this.flushTimer = null; this.lib.flush(); }, 2000);
      this.flushTimer.unref && this.flushTimer.unref();
    }
    if (keys.length) for (const l of this.links.values()) l.sync.update(keys);
    if (!this.left()) this.noteArrivals();
    this.writeStatus();
  }
  folderOf(name) { const docs = this.store.loadGroups().docs; return Object.prototype.hasOwnProperty.call(docs, name) ? docs[name] : ''; }
  /** Files still to come from connected devices. */
  left() { let n = 0; for (const l of this.links.values()) n += l.sync ? l.sync.left() : 0; return n; }
  /** One line for the pictures, History versions and Bin items that arrived, instead of one per file. */
  noteArrivals() {
    const t = this.lib.takeTally(), parts = [];
    const n = (k, one, many) => { if (t[k]) parts.push(`${t[k]} ${t[k] === 1 ? one : many}`); };
    n('media', 'picture or file', 'pictures and files'); n('hist', 'History version', 'History versions');
    n('bin', 'page in the Bin', 'pages in the Bin'); n('binmedia', 'file in the Bin', 'files in the Bin');
    if (parts.length) this.note(`got ${parts.join(', ')}`, 'got');
    if (t.binGone) this.note(`${t.binGone} ${t.binGone === 1 ? 'item was' : 'items were'} deleted for good from the Bin on another device`, 'got');
  }

  // --------------------------------------------------------------- the relay
  watch() { this.relay.send({ op: 'watch', ids: this.config.devices.map(d => d.id) }); }
  /** Has `id` (or this device) used up the relay's data for today? */
  isSpent(id) { const now = Date.now(); return (this.spent.get(id) || 0) > now || (this.spent.get(this.identity.id) || 0) > now; }
  dial(id) {
    // one side calls: the one with the smaller ID (both calling at once would make two links)
    if (this.isSpent(id)) return;
    if (this.owner && !this.config.paused && this.device(id) && !this.links.has(id) && this.identity.id < id) {
      this.relay.send({ op: 'connect', to: id });
    }
  }
  dialAll() { for (const id of this.online) this.dial(id); }

  onRelay(m) {
    if (m.op === 'online' && this.device(m.id)) { this.online.add(m.id); this.dial(m.id); this.writeStatus(); }
    else if (m.op === 'offline') { this.online.delete(m.id); this.writeStatus(); }
    else if (m.op === 'session') this.onSession(m).catch(e => this.note(`connection failed: ${e.message}`, 'error'));
    else if (m.op === 'invited' && this.invite && m.invite === this.invite.invite) this.invite.expires = m.expires;
    else if (m.op === 'error') {
      if (m.error === 'no-invite' && this.joining && m.invite === this.joining.invite) {
        this.joining = null;
        this.pairing = { state: 'failed', message: 'That code is not waiting on the relay: it may have expired or been used. Make a new one on the other device.', time: Date.now() };
      } else if (m.error === 'slow-down' && this.joining) {
        this.joining = null;
        this.pairing = { state: 'failed', message: 'Too many tries: wait a minute and try again.', time: Date.now() };
      } else if (m.error === 'daily-limit' && I.isDeviceId(m.device)) {
        const until = Number.isSafeInteger(m.until) && m.until > Date.now() ? Math.min(m.until, Date.now() + 86400000) : Date.now() + 3600000;
        if (this.spent.get(m.device) !== until) {
          const when = new Date(until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
          const who = m.device === this.identity.id ? 'This device has' : `${(this.device(m.device) || {}).name || 'The other device'} has`;
          this.note(`${who} sent as much as the relay allows in a day. Sync carries on by itself from ${when}.`, 'error');
        }
        this.spent.set(m.device, until);
      } else if (m.error === 'invite-busy' && this.invite) {
        this.invite = null;
        this.pairing = { state: 'failed', message: 'The relay could not hold the code: try again.', time: Date.now() };
      }
      this.writeStatus();
    }
  }

  async onSession(m) {
    if (!I.isDeviceId(m.peer) || !/^[A-Za-z0-9_-]{32}$/.test(m.token || '')) return;
    const role = m.role === 'client' ? 'client' : 'server';
    let secret = null;
    if (m.kind === 'pair') {
      if (role === 'server' && this.invite && m.invite === this.invite.invite && this.invite.until > Date.now()) secret = this.invite.secret;
      else if (role === 'client' && this.joining && m.invite === this.joining.invite) secret = this.joining.secret;
      if (!secret) return;
    } else if (!this.device(m.peer) || this.links.has(m.peer)) return;
    const sock = await ws.connect(`${this.config.relay}/v1/session/${m.token}`, { maxMessage: 256 * 1024 });
    const tlsSock = await secure(ws.stream(sock), role, this.identity, m.kind === 'pair' ? null : m.peer);
    if (m.kind === 'pair') return this.finishPair(tlsSock, role, secret, role === 'server' ? this.invite : this.joining);
    // the device may have been removed (or paused) while the connection was being set up
    if (this.links.has(m.peer) || !this.device(m.peer) || !this.owner || this.config.paused) return tlsSock.destroy();
    this.startLink(m.peer, tlsSock);
  }

  startLink(id, tlsSock) {
    try { this.lib.scan(); } catch (e) { console.error('scan:', e.message); }   // send the other device today's facts
    this.follow();
    const link = new Link(tlsSock);
    const entry = { link, since: Date.now(), sync: null };
    this.links.set(id, entry);
    const dev = this.device(id);
    entry.share = new Share(this.lib, id, {
      pick: () => (this.device(id) || dev).pick,
      onPick: wider => {
        clearTimeout(this.pickTimer);                     // many pages may arrive at once: save when it calms down
        this.pickTimer = setTimeout(() => { this.pickTimer = null; this.saveConfig(); }, 300);
        if (wider && entry.sync) entry.sync.picked();
      },
      onWent: list => this.went(id, list),
    });
    link.on('close', () => {
      if (this.links.get(id) === entry) this.links.delete(id);
      const now = this.device(id);         // (the settings may have been read again meanwhile)
      if (now) { now.lastSync = Date.now(); if (!this.halted) this.saveConfig(); }
      this.writeStatus();
    });
    entry.sync = syncOver(link, this.lib, {
      myName: this.config.name,
      onHello: name => { const d = this.device(id); if (d && name && name !== d.name && !d.renamed) { d.name = name; this.saveConfig(); } },
      onChange: () => { const d = this.device(id); if (d) d.lastSync = Date.now(); this.spread(); },
      log: t => this.note(t, 'error'),
      tmpDir: this.tmpDir(),
      pick: entry.share,
    });
    this.note(`connected to ${dev ? dev.name : 'a device'}`, 'link');
  }

  // ------------------------------------------------------------------ pairing
  makeInvite() {
    if (!this.owner) throw new Error(this.standbyText());
    if (this.relay.state !== 'online') throw new Error(`Can't reach the relay (${this.relay.error || 'connecting'}). Check the internet connection and try again.`);
    if (this.invite) this.relay.send({ op: 'uninvite', invite: this.invite.invite });
    const invite = I.randomCode(INVITE_LEN), secret = I.randomCode(SECRET_LEN);
    this.invite = { invite, secret, code: invite + secret, until: Date.now() + 10 * 60 * 1000, expires: Date.now() + 10 * 60 * 1000 };
    this.pairing = { state: 'waiting', message: 'Waiting for the other device to enter the code', time: Date.now() };
    this.relay.send({ op: 'invite', invite });
    this.writeStatus();
    return { code: formatCode(this.invite.code), expires: this.invite.expires };
  }
  cancelInvite() {
    if (this.invite) this.relay.send({ op: 'uninvite', invite: this.invite.invite });
    this.invite = null; this.joining = null; this.pairing = null;
    this.writeStatus();
  }
  join(code) {
    if (!this.owner) throw new Error(this.standbyText());
    const c = I.cleanCode(code);
    if (c.length !== INVITE_LEN + SECRET_LEN || [...c].some(ch => !I.B32.includes(ch))) throw new Error('That is not a pairing code: it has 20 letters and digits, like ABCDE-FGHJK-MNPQR-STVWX.');
    if (this.relay.state !== 'online') throw new Error(`Can't reach the relay (${this.relay.error || 'connecting'}). Check the internet connection and try again.`);
    this.joining = { invite: c.slice(0, INVITE_LEN), secret: c.slice(INVITE_LEN), until: Date.now() + 30000 };
    this.pairing = { state: 'joining', message: 'Connecting to the other device…', time: Date.now() };
    this.relay.send({ op: 'join', invite: this.joining.invite });
    setTimeout(() => {
      if (this.joining && this.joining.until <= Date.now()) {
        this.joining = null;
        this.pairing = { state: 'failed', message: 'The other device did not answer. Is Verso open there, with the code still showing?', time: Date.now() };
        this.writeStatus();
      }
    }, 31000).unref();
    this.writeStatus();
    return { ok: true };
  }
  async finishPair(tlsSock, role, secret, code) {
    // still wanted? the code may have been cancelled, sync paused or the library handed to another app meanwhile
    const wanted = () => this.owner && !this.config.paused && code && (role === 'server' ? this.invite : this.joining) === code;
    if (!wanted()) return tlsSock.destroy();
    try {
      const other = await pair(tlsSock, role, secret, this.config.name);
      if (!wanted()) { tlsSock.destroy(); return; }
      if (!I.isDeviceId(other.id)) throw new Error('the other device did not prove who it is');
      if (other.id === this.identity.id) throw new Error('that code came from this same library');
      if (!this.device(other.id)) this.config.devices.push({ id: other.id, name: other.name, added: Date.now(), lastSync: 0, pick: this.cleanPick({}) });
      this.saveConfig();
      if (role === 'server') this.invite = null; else this.joining = null;
      this.pairing = { state: 'done', message: `Paired with ${other.name}. Now choose what to sync with it.`, time: Date.now(), device: other.name, id: other.id };
      this.note(`paired with ${other.name}`, 'link');
      this.watch();
    } catch (e) {
      if (role === 'server') this.invite = null; else this.joining = null;
      this.pairing = { state: 'failed', message: `Pairing failed: ${e.message}. Make a new code and try again.`, time: Date.now() };
    }
    this.writeStatus();
  }

  /** The daily relay limit, while it holds back this device or a paired one: { until, mine, names }. */
  spentState() {
    const now = Date.now(), ids = [...this.spent].filter(([, t]) => t > now);
    if (!ids.length) return null;
    return { until: Math.max(...ids.map(([, t]) => t)), mine: ids.some(([id]) => id === this.identity.id),
      names: ids.filter(([id]) => id !== this.identity.id).map(([id]) => (this.device(id) || {}).name || 'another device') };
  }

  standbyText() {
    return `Sync for this library is run by the Verso ${this.other === 'web' ? 'web app' : 'desktop app'} on this computer: use it there.`;
  }

  // --------------------------------------------------------------------- status
  state() {
    const me = { id: this.identity.id, shown: I.showId(this.identity.id), name: this.config.name };
    if (!this.owner) {
      let s = null;
      try { s = JSON.parse(fs.readFileSync(path.join(this.dir, 'status.json'), 'utf8')); } catch { s = null; }
      if (s && Date.now() - s.time > OWNER_FRESH_MS) s = null;
      return { ...(s || {}), owner: false, standby: this.other || 'other', message: this.standbyText(), me };
    }
    return {
      owner: true, app: this.app, me, paused: this.config.paused,
      relay: { url: this.config.relay, default: this.config.relay === relayBase(DEFAULT_RELAY), state: this.relay.state, error: this.relay.error, limits: this.relay.limits || null },
      devices: this.config.devices.map(d => ({
        id: d.id, shown: I.showId(d.id), name: d.name, added: d.added,
        online: this.online.has(d.id) || this.links.has(d.id), connected: this.links.has(d.id),
        lastSync: this.links.has(d.id) ? Date.now() : d.lastSync,
        pick: d.pick, whole: P.whole(d.pick), ...this.shareState(d.id),
      })),
      invite: this.invite ? { code: formatCode(this.invite.code), expires: this.invite.expires } : null,
      pairing: this.pairing, counts: this.lib.counts(), left: this.left(), activity: this.activity.slice(0, 20), time: Date.now(),
      spent: this.spentState(),
    };
  }
  /** What a connected device says it shares, and the pages both have that are not chosen here. */
  shareState(id) {
    const l = this.links.get(id), s = l && l.share;
    if (!s || !s.peer) return {};
    return { theirs: { whole: s.peer.whole, folders: s.peer.folders.filter(g => this.Store.validGroup(g)).slice(0, 200), old: s.peer.old }, held: [...s.held].slice(0, 200) };
  }
  /**
   * The marks in the page list: per page one letter for each device, in the order of `devices`:
   * s = it has this text, w = still on its way, n = it does not take the page, - = not synced with it.
   */
  marks() {
    const out = {}, devs = this.config.devices;
    if (!devs.length) return out;
    const refused = devs.map(d => { const l = this.links.get(d.id); return l && l.share ? l.share.refused : new Set(); });
    for (const [k, e] of Object.entries(this.lib.files)) {
      const name = this.lib.pageName(k);
      if (!name || e.d || e.x) continue;
      const g = this.lib.placeOf(name);
      const m = devs.map((d, i) => (P.page(d.pick, name, g) !== true ? '-' : refused[i].has(k) ? 'n' : (this.lib.seen[d.id] || {})[name] === e.h ? 's' : 'w')).join('');
      if (/[^-]/.test(m)) out[name] = m;
    }
    return out;
  }
  writeStatus() {
    if (!this.owner || this.statusTimer) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      try {
        const tmp = path.join(this.dir, `status.json.${process.pid}.tmp`);
        fs.writeFileSync(tmp, JSON.stringify(this.state()));
        fs.renameSync(tmp, path.join(this.dir, 'status.json'));
      } catch (e) { console.error('status:', e.message); }
    }, 500);
    this.statusTimer.unref && this.statusTimer.unref();
  }

  // ---------------------------------------------------------------------- the API
  async call(op, a = {}) {
    await this.start();             // first answer only once this agent knows whether it runs the library
    const ownerOnly = () => { if (!this.owner) throw new Error(this.standbyText()); };
    const fresh = () => { if (!this.owner) this.readConfig(); };
    switch (op) {
      case 'state': return this.state();
      case 'setName': {
        const name = cleanName(a.name);
        if (!name) throw new Error('Give this device a name');
        fresh(); this.config.name = name; this.saveConfig(); return this.state();
      }
      case 'renameDevice': {
        fresh();
        const d = this.device(a.id), name = cleanName(a.name);
        if (!d || !name) throw new Error('No such device');
        d.name = name; d.renamed = true; this.saveConfig(); return this.state();
      }
      case 'choose': {                 // the whole choice for a device, from the Choose window
        fresh();
        const d = this.device(a.id);
        if (!d) throw new Error('No such device');
        if (!a.pick) throw new Error('Nothing was chosen');
        if ('all' in a.pick || (a.base && 'all' in a.base)) throw new Error('Verso was updated while this window was open. Reload the page and choose again.');
        if (a.base) {                                                                    // only what was changed in the window
          const base = this.cleanPick(a.base), next = this.cleanPick(a.pick);
          // "new pages too" on or off: what the window did not show stays as it is as well, like a deleted page (one that was
          // shared is still told, a private one is not named). Not when everything was ticked: then nothing is left out.
          const all = next.every && ![...Object.values(next.folders), ...Object.values(next.pages)].includes(false);
          if (!!base.every !== !!next.every && !!d.pick.every === !!base.every && !all) {
            const { groups, docs } = this.known(this.owner ? this.lib.index : null);
            P.setNew(d.pick, !!next.every, groups, docs);
          }
          P.merge(d.pick, base, next);
        } else d.pick = { ...this.cleanPick(a.pick), ...(d.pick.gone ? { gone: d.pick.gone } : {}), ...(d.pick.went ? { went: d.pick.went } : {}) };
        this.picked(d);
        return this.state();
      }
      case 'mark': {                   // one page or folder on or off, from the right-click menu
        fresh();
        const d = this.device(a.id);
        if (!d) throw new Error('No such device');
        if (this.Store.validName(a.page)) P.setPage(d.pick, a.page, this.folderOf(a.page), a.on === true);
        else if (this.Store.validGroup(a.folder)) {
          const f = a.folder.toLowerCase();
          P.setFolder(d.pick, a.folder, a.on === true, Object.entries(this.store.loadGroups().docs).filter(([, g]) => (g.toLowerCase() + '/').startsWith(f + '/')).map(([n]) => n));
        } else throw new Error('Nothing was chosen');
        this.picked(d);
        return this.state();
      }
      case 'marks': return this.owner ? this.marks() : {};
      case 'remove': {
        fresh();
        const d = this.device(a.id);
        if (!d) throw new Error('No such device');
        this.config.devices = this.config.devices.filter(x => x.id !== a.id);
        this.saveConfig();
        this.forget(a.id);
        this.watch();
        this.note(`removed ${d.name}: it no longer syncs with this library`);
        return this.state();
      }
      case 'setRelay': {
        ownerOnly();
        this.config.relay = relayBase(a.url || DEFAULT_RELAY);
        this.saveConfig();
        this.relay.stop();
        for (const l of this.links.values()) l.link.end();
        if (!this.config.paused) this.relay.start(this.config.relay);
        return this.state();
      }
      case 'pause': case 'resume': {
        ownerOnly();
        this.config.paused = op === 'pause';
        this.saveConfig();
        if (this.config.paused) { this.relay.stop(); for (const l of this.links.values()) l.link.end(); }
        else this.relay.start(this.config.relay);
        return this.state();
      }
      case 'invite': return this.makeInvite();
      case 'cancelInvite': this.cancelInvite(); return this.state();
      case 'join': return this.join(a.code);
      case 'clearPairing': this.pairing = null; return this.state();
      case 'syncNow': ownerOnly(); this.scanNow(); this.dialAll(); return this.state();
      default: throw new Error('unknown request');
    }
  }
}

function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const dir = arg('--data') || process.env.VERSO_DATA;
  if (!dir) { console.error('usage: agent.js --data <library folder> [--app web|desktop]'); process.exit(2); }
  const agent = new Agent(path.resolve(dir), arg('--app') === 'web' ? 'web' : 'desktop');
  const out = obj => process.stdout.write(JSON.stringify(obj) + '\n');
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async line => {
    let req;
    try { req = JSON.parse(line); } catch { return; }
    if (!req || typeof req !== 'object') return;
    const args = req.args && typeof req.args === 'object' ? req.args : {};   // never mix with req.id
    try { out({ id: req.id, ok: true, result: await agent.call(String(req.op), args) }); }
    catch (e) { out({ id: req.id, ok: false, error: e.message }); }
  });
  const quit = () => { try { agent.stop(); } finally { process.exit(0); } };
  rl.on('close', quit);
  process.on('SIGTERM', quit);
  process.on('SIGINT', quit);
  process.on('uncaughtException', e => console.error('sync agent:', e && e.stack || e));
  agent.start().catch(e => console.error('sync agent:', e));
}

if (require.main === module) main();

module.exports = { Agent, relayBase, formatCode };
