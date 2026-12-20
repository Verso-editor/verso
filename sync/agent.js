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
class Agent {
  constructor(dir, app = 'desktop') {
    const Store = loadStore();
    this.app = app;
    this.store = new Store(dir);
    this.dir = this.store.p('sync');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.identity = I.loadIdentity(this.dir);
    this.config = this.loadConfig();
    this.configMtime = this.configStamp();
    this.activity = [];
    this.lib = new Library(this.store, this.identity.id, { validName: Store.validName, log: (t, k) => this.note(t, k) });
    this.relay = new Relay(this.identity);
    this.links = new Map();      // device id -> { link, sync, since }
    this.spent = new Map();      // device id -> time its daily relay allowance comes back
    this.online = new Set();     // paired devices the relay says are online
    this.invite = null;          // { code, invite, secret, expires }
    this.joining = null;         // { invite, secret, until }
    this.pairing = null;         // { state, message, time }
    this.token = crypto.randomBytes(12).toString('hex');
    this.owner = false;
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
      .map(d => ({ id: d.id, name: cleanName(d.name) || 'Verso device', added: Number(d.added) || Date.now(), lastSync: Number(d.lastSync) || 0,
        ...(d.renamed === true ? { renamed: true } : {}) }));     // named here: the device's own name no longer replaces it
    return { name, relay, devices, paused: c.paused === true };
  }
  saveConfig() {
    const tmp = `${this.configFile()}.${process.pid}.tmp`;   // the standby app may save it too
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.configFile());
    this.configMtime = fs.statSync(this.configFile()).mtimeMs;
  }
  configStamp() { try { return fs.statSync(this.configFile()).mtimeMs; } catch { return 0; } }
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
    const m = this.configStamp();
    if (m === this.configMtime) return;
    this.configMtime = m;
    const before = new Set(this.config.devices.map(d => d.id));
    this.config = this.loadConfig();
    const now = new Set(this.config.devices.map(d => d.id));
    for (const id of before) if (!now.has(id)) { const l = this.links.get(id); if (l) l.link.end(); this.online.delete(id); }
    this.watch();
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
    this.relay.stop();
    for (const l of this.links.values()) l.link.end();
    this.unwatchFiles();
    this.lib.flush();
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
    try { this.lib.scan(); } catch (e) { console.error('scan:', e.message); }
    if (this.lib.unsettled) { clearTimeout(this.kickTimer); this.kickTimer = setTimeout(() => this.scanNow(), 400); }
    this.spread();
  }
  /** Tell every connected device what changed here. */
  spread() {
    const keys = this.lib.takeChanged();
    if (this.lib.dirty && !this.flushTimer) {          // a first sync brings thousands of files: save the index now and then
      this.flushTimer = setTimeout(() => { this.flushTimer = null; this.lib.flush(); }, 2000);
      this.flushTimer.unref && this.flushTimer.unref();
    }
    if (keys.length) for (const l of this.links.values()) l.sync.update(keys);
    if (!this.left()) this.noteArrivals();
    this.writeStatus();
  }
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
    const link = new Link(tlsSock);
    const entry = { link, since: Date.now(), sync: null };
    this.links.set(id, entry);
    const dev = this.device(id);
    link.on('close', () => {
      if (this.links.get(id) === entry) this.links.delete(id);
      if (dev) { dev.lastSync = Date.now(); this.saveConfig(); }
      this.writeStatus();
    });
    entry.sync = syncOver(link, this.lib, {
      myName: this.config.name,
      onHello: name => { if (dev && name && name !== dev.name && !dev.renamed) { dev.name = name; this.saveConfig(); } },
      onChange: () => { if (dev) dev.lastSync = Date.now(); this.spread(); },
      log: t => this.note(t, 'error'),
      tmpDir: this.tmpDir(),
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
      if (!this.device(other.id)) this.config.devices.push({ id: other.id, name: other.name, added: Date.now(), lastSync: 0 });
      this.saveConfig();
      if (role === 'server') this.invite = null; else this.joining = null;
      this.pairing = { state: 'done', message: `Paired with ${other.name}. Your pages now sync whenever both are on.`, time: Date.now(), device: other.name };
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
      })),
      invite: this.invite ? { code: formatCode(this.invite.code), expires: this.invite.expires } : null,
      pairing: this.pairing, counts: this.lib.counts(), left: this.left(), activity: this.activity.slice(0, 20), time: Date.now(),
      spent: this.spentState(),
    };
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
    const fresh = () => { if (!this.owner) this.config = this.loadConfig(); };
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
      case 'remove': {
        fresh();
        const d = this.device(a.id);
        if (!d) throw new Error('No such device');
        this.config.devices = this.config.devices.filter(x => x.id !== a.id);
        this.saveConfig();
        const l = this.links.get(a.id);
        if (l) l.link.end();
        this.online.delete(a.id);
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
