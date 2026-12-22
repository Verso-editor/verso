'use strict';
/*
 * One encrypted link between two Verso devices, carried by the relay.
 *
 * TLS 1.3 runs end to end over the relay's byte pipe, both sides showing their own device certificate
 * (identity.js). Each side checks the other's device ID against the one it expects, so the relay (or
 * anyone between) can neither read the link nor pretend to be the other device.
 *
 * On top: messages of a 4-byte length + JSON.
 *   pairing   {t:'pair', role, proof, name} then {t:'ok'}: proof = HMAC(code secret, role + TLS exporter);
 *             the secret never travels, and a relay that intercepted the TLS couldn't produce a proof
 *   sync      {t:'hello', proto, name, entries}  {t:'update', entries}  {t:'get', k, at}  {t:'file', k, e, at, size, data|missing}
 *             a file travels in pieces: each get asks for the next CHUNK bytes from `at` (Verso 2.2.0 sent no `at`
 *             and got the whole file)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { EventEmitter } = require('events');
const { peerId, isDeviceId } = require('./identity');

const MAX_FRAME = 8 * 1024 * 1024;     // a 5 MB page in base64 + its entry
const PROTO = 1;

class Link extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket; this.buf = Buffer.alloc(0); this.open = true;
    socket.on('data', d => this.onData(d));
    socket.on('close', () => this.end());
    socket.on('error', () => this.end());
  }
  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.open && this.buf.length >= 4) {
      const n = this.buf.readUInt32BE(0);
      if (n > MAX_FRAME) return this.end();
      if (this.buf.length < 4 + n) return;
      const body = this.buf.subarray(4, 4 + n);
      this.buf = this.buf.subarray(4 + n);
      let msg;
      try { msg = JSON.parse(body.toString('utf8')); } catch { return this.end(); }
      if (!msg || typeof msg.t !== 'string') return this.end();
      try { this.emit('message', msg); } catch (e) { this.emit('problem', e); this.end(); }
    }
  }
  send(obj) {
    if (!this.open) return false;
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    if (body.length > MAX_FRAME) throw new Error('message too large');
    const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
    this.socket.write(head);
    return this.socket.write(body);
  }
  end() {
    if (!this.open) return;
    this.open = false;
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.emit('close');
  }
}

/** TLS over `stream` as `role` ('client' | 'server'). Resolves to the TLS socket once the other side's ID is checked. */
function secure(stream, role, identity, expect, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    // sigalgs: Electron's TLS (BoringSSL) does not offer Ed25519 unless asked, and then desktop <-> web either fails
    // the handshake or never sends its certificate. Device keys are always Ed25519, so ask for exactly that.
    const opts = { key: identity.key, cert: identity.cert, minVersion: 'TLSv1.3', rejectUnauthorized: false, sigalgs: 'ed25519' };
    let s;
    const timer = setTimeout(() => { fail(new Error('the other device did not answer')); }, timeoutMs);
    const fail = e => { clearTimeout(timer); if (s) s.destroy(); stream.destroy(); reject(e); };
    const done = () => {
      clearTimeout(timer);
      const id = peerId(s);
      if (!id || (expect && id !== expect)) return fail(new Error('the other side is not the device it should be'));
      // Keep the checked ID: Node 22 no longer hands out the peer certificate once data has flowed.
      Object.defineProperty(s, 'versoPeerId', { value: id });
      resolve(s);
    };
    if (role === 'client') {
      s = tls.connect({ ...opts, socket: stream, servername: 'verso', checkServerIdentity: () => undefined }, done);
    } else {
      s = new tls.TLSSocket(stream, { ...opts, isServer: true, requestCert: true, secureContext: tls.createSecureContext(opts) });
      s.once('secure', done);
    }
    s.once('error', fail);
  });
}

const proofOf = (secret, role, tlsSocket) => crypto.createHmac('sha256', secret)
  .update(`verso-pair-v1|${role}|`).update(tlsSocket.exportKeyingMaterial(32, 'EXPORTER-verso-pair', Buffer.alloc(0)))
  .digest('base64');

/** Run the pairing check on a fresh TLS link. Resolves to { id, name } of the other device, or rejects. */
function pair(tlsSocket, role, secret, myName, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const link = new Link(tlsSocket);
    const other = role === 'client' ? 'server' : 'client';
    let theirs = null, okSent = false, okGot = false, settled = false;
    const timer = setTimeout(() => finish(new Error('pairing timed out')), timeoutMs);
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      link.removeAllListeners('message');
      if (err) { link.end(); reject(err); } else { setTimeout(() => link.end(), 200).unref(); resolve(val); }
    };
    link.on('close', () => finish(new Error('the other device left before pairing finished')));
    link.on('message', m => {
      if (m.t === 'pair' && !theirs) {
        const want = Buffer.from(proofOf(secret, other, tlsSocket)), got = Buffer.from(String(m.proof || ''));
        if (!isDeviceId(tlsSocket.versoPeerId)) return finish(new Error('the other side is not the device it should be'));
        if (m.role !== other || want.length !== got.length || !crypto.timingSafeEqual(want, got)) {
          return finish(new Error('the code did not match'));
        }
        theirs = { id: tlsSocket.versoPeerId, name: cleanName(m.name) || 'Verso device' };
        link.send({ t: 'ok' }); okSent = true;
      } else if (m.t === 'ok') okGot = true;
      if (okSent && okGot) finish(null, theirs);
    });
    link.send({ t: 'pair', role, proof: proofOf(secret, role, tlsSocket), name: myName });
  });
}

const cleanName = n => String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 60);

const CHUNK = 1024 * 1024;          // bytes per piece of a file (a few pieces of a big picture travel in turn)
const BATCH = 2000;                 // entries per hello/update message (a big History would pass MAX_FRAME)
const IN_FLIGHT = 4;                // files asked for at once: the sender reads only what is asked
const LEGACY_MAX = 6 * 1024 * 1024; // a whole file for a peer that does not ask in pieces (Verso 2.2.0: pages only)
const KIND_ORDER = { docs: 0, 'groups.json': 1, 'pins.json': 1, trash: 2, history: 3, media: 4 };
const orderOf = k => KIND_ORDER[k.split('/')[0]] ?? 5;

/** Entries in messages of at most BATCH: everything still there first, deletes last (so a rename's new name is asked for first). */
function batches(entries) {
  const keys = Object.keys(entries);
  const live = keys.filter(k => !entries[k].d).sort((a, b) => orderOf(a) - orderOf(b));
  const all = [...live, ...keys.filter(k => entries[k].d)];
  const out = [];
  for (let i = 0; i < all.length; i += BATCH) {
    const part = {};
    for (const k of all.slice(i, i + BATCH)) part[k] = entries[k];
    out.push(part);
  }
  return out.length ? out : [{}];
}

/** Read `len` bytes of `file` from `at` (and its size). Null if it can't be read. */
function readPart(file, at, len) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, n = Math.max(0, Math.min(len, size - at));
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) { const r = fs.readSync(fd, buf, got, n - got, at + got); if (!r) break; got += r; }
    return { size, data: buf.subarray(0, got) };
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * Keep `lib` (engine.js Library) in step with the other device over `link`.
 * pick: what the two share (share.js Share); without it everything syncs, as Verso 2.2 did. With it, hello also
 * carries pick {whole, folders} (what this side shares) and hello/update carry places {page: {g, t}} (the pages'
 * folders); two more messages: "pick" (the choice changed) and "skip" {k} (offered files this side doesn't take).
 * An older Verso ignores all of these: it gets only what is chosen here, and what it sends is taken or left.
 * onChange() is called after this side's index changed, so the agent can tell every peer.
 * Files arrive in pieces of CHUNK, IN_FLIGHT files at a time; pieces of a big file go to `tmpDir`.
 */
function syncOver(link, lib, { myName, onHello, onChange, log, tmpDir, pick = null }) {
  const queue = new Map();           // key -> entry still to ask for (in order)
  const inflight = new Map();        // key -> { at, size, e, tmp, restarts }
  let later = [];                    // deletes held back until asked-for content arrived (renames, moves to the Bin)
  const busy = () => queue.size > 0 || inflight.size > 0;
  const from = pick ? pick.id : null;
  const wait = new Map();            // pictures offered that no page taken so far shows: looked at again as pages arrive
  let waitGen = -1;
  const settle = (k, e) => {         // a delete; of a page: its folder is not news that arrives by itself, unless all of groups.json does
    const n = pick && !pick.whole() && lib.pageName(k), was = n && lib.live(n);
    lib.receive(k, e, from);
    if (was && !lib.live(n)) lib.unplace(n);
  };
  const want = (k, e) => {
    if (inflight.has(k)) return;     // its reply carries the newest entry anyway
    queue.delete(k);                 // asked again: keep the order of the newest list
    queue.set(k, e);
  };
  // the choice may have changed since a file was offered: ask again before fetching and before writing it
  const still = (k, e) => !pick || !e || pick.takes(k, e);
  const apply = (k, e, buf) => still(k, e) && lib.applyData(k, e, buf, from);
  const pump = () => {
    const no = [];
    if (wait.size && pick.gen() !== waitGen) {
      waitGen = pick.gen();
      for (const [k, e] of wait) if (pick.takes(k, e)) { wait.delete(k); want(k, e); }
    }
    for (const [k, e] of queue) {
      if (inflight.size >= IN_FLIGHT) break;
      queue.delete(k);
      if (!link.open) return;
      if (!still(k, e)) { no.push(k); continue; }
      // the entry may have been settled meanwhile (a later update, a local copy)
      if (lib.receive(k, e) !== 'get') continue;
      const copy = lib.localCopy(k, e);
      if (copy) { lib.applyData(k, e, copy, from); continue; }
      inflight.set(k, { at: 0, size: -1, e: null, tmp: null, restarts: 0 });
      link.send({ t: 'get', k, at: 0 });
    }
    if (no.length) link.send({ t: 'skip', k: no });
    runLater();
    onChange();
  };
  const takeIn = (entries, places) => {
    if (!entries || typeof entries !== 'object') return;
    const keys = Object.keys(entries).slice(0, 200000);
    let live = keys.filter(k => !(entries[k] && entries[k].d === true)).sort((a, b) => orderOf(a) - orderOf(b));
    let dead = keys.filter(k => entries[k] && entries[k].d === true);
    if (pick) {
      const no = [];
      live = live.filter(k => pick.takes(k, entries[k], places) || (k.startsWith('media/') ? wait.set(k, entries[k]) : no.push(k), false));
      waitGen = -1;
      dead = dead.filter(k => pick.takes(k, entries[k], places));
      for (let i = 0; i < no.length; i += 5000) link.send({ t: 'skip', k: no.slice(i, i + 5000) });
    }
    for (const k of live) {
      if (lib.receive(k, entries[k]) !== 'get') continue;
      const copy = lib.localCopy(k, entries[k]);     // already here under another name: no need to send it
      if (copy) lib.applyData(k, entries[k], copy, from); else want(k, entries[k]);
    }
    if (busy()) later.push(...dead.map(k => [k, entries[k]]));
    else for (const k of dead) settle(k, entries[k]);
    pump();
  };
  const runLater = () => {
    if (busy() || !later.length) return;
    const todo = later; later = [];
    for (const [k, e] of todo) settle(k, e);
  };
  const drop = st => { if (st && st.tmp) fs.rmSync(st.tmp, { force: true }); };
  const done = k => { drop(inflight.get(k)); inflight.delete(k); pump(); };

  const onGet = m => {
    if (!lib.validKey(m.k)) return;
    if (pick && !pick.offers(m.k)) return link.send({ t: 'file', k: m.k, missing: true });   // not chosen for this device
    lib.refresh(m.k);       // gone? then everything is looked at, so a rename's new name travels with the delete
    if (lib.changed.size) onChange();              // ... right now, not at the next scan
    if (pick && !pick.offers(m.k)) return link.send({ t: 'file', k: m.k, missing: true });   // it is another page by now
    const e = lib.files[m.k];
    const missing = () => link.send({ t: 'file', k: m.k, missing: true });
    if (!e || e.d || e.x || !lib.present(m.k)) return missing();
    const pieces = Number.isSafeInteger(m.at) && m.at >= 0;
    const part = readPart(lib.pathOf(m.k), pieces ? m.at : 0, pieces ? CHUNK : LEGACY_MAX + 1);
    if (!part || (!pieces && part.size > LEGACY_MAX)) return missing();
    const msg = { t: 'file', k: m.k, e: lib.entries([m.k])[m.k], data: part.data.toString('base64') };
    if (pieces) { msg.at = m.at; msg.size = part.size; }
    link.send(msg);
  };
  const onFile = m => {
    const st = inflight.get(m.k);
    if (!st) return;
    if (m.missing || typeof m.data !== 'string') return done(m.k);
    const buf = Buffer.from(m.data, 'base64');
    const max = lib.maxSize(m.k);
    if (m.at === undefined && st.at === 0) {                  // an older Verso: the whole file at once
      if (buf.length <= max) apply(m.k, m.e, buf);
      return done(m.k);
    }
    if (m.at !== st.at || !Number.isSafeInteger(m.size) || m.size < 0) return done(m.k);
    if (m.size > max) { log(`not taken: ${lib.label(m.k)} is larger than Verso allows`); return done(m.k); }
    if (st.at === 0) { st.e = m.e; st.size = m.size; }
    else if (!m.e || !st.e || m.e.h !== st.e.h || m.size !== st.size) {   // it changed on the other side: start over
      drop(st);
      if (++st.restarts > 3) return done(m.k);
      Object.assign(st, { at: 0, size: -1, e: null, tmp: null });
      return link.send({ t: 'get', k: m.k, at: 0 });
    }
    if (st.at + buf.length > st.size || (!buf.length && st.at < st.size)) return done(m.k);
    if (st.at === 0 && buf.length === st.size) { apply(m.k, st.e, buf); return done(m.k); }
    if (!st.tmp) {
      fs.mkdirSync(tmpDir, { recursive: true });
      st.tmp = path.join(tmpDir, crypto.randomBytes(9).toString('hex') + '.part');
    }
    fs.appendFileSync(st.tmp, buf);
    st.at += buf.length;
    if (st.at < st.size) return link.send({ t: 'get', k: m.k, at: st.at });
    apply(m.k, st.e, fs.readFileSync(st.tmp));
    done(m.k);
  };

  link.on('message', m => {
    if (m.t === 'hello') {
      if (m.proto !== PROTO) { log('the other device runs a different Verso sync version: update both'); return link.end(); }
      onHello(cleanName(m.name));
      if (pick) pick.hello(m.pick);
      takeIn(m.entries, m.places);
      widen();
    } else if (m.t === 'update') takeIn(m.entries, m.places);
    else if (m.t === 'pick' && pick) { pick.hello(m.pick); again(pick.refused); widen(); }
    else if (m.t === 'skip' && pick) { if (Array.isArray(m.k)) pick.skipped(m.k); }
    else if (m.t === 'get') onGet(m);
    else if (m.t === 'file') onFile(m);
  });
  link.on('close', () => { for (const st of inflight.values()) drop(st); inflight.clear(); queue.clear(); wait.clear(); later = []; });
  const told = new Set();            // keys the other device has heard of (with a pick only)
  const again = keys => { for (const k of keys) told.delete(k); keys.clear(); };
  const placed = entries => (pick ? { places: pick.places(entries) } : {});
  const chosen = keys => {
    if (!pick) return keys;
    const out = keys.filter(k => pick.offers(k));
    for (const k of out) told.add(k);
    return out;
  };
  const update = keys => { if (keys.length) for (const p of batches(lib.entries(keys))) link.send({ t: 'update', entries: p, ...placed(p) }); };
  /** What the other device gets may have changed (a choice, a page moved, a new picture in a page): tell it the rest. */
  let seenGen = -1;
  function widen() {
    if (!pick || !link.open || pick.gen() === seenGen) return;
    seenGen = pick.gen();
    if (wait.size) pump();
    const out = [...told].filter(k => !pick.offers(k)), off = out.filter(k => k.startsWith('docs/'));
    for (const k of out) told.delete(k);
    if (off.length) link.send({ t: 'skip', k: off });
    update(chosen(Object.keys(lib.files).filter(k => !told.has(k))));
  }
  if (pick) seenGen = pick.gen();
  const parts = batches(lib.entries(chosen(Object.keys(lib.files))));
  link.send({ t: 'hello', proto: PROTO, name: myName, entries: parts[0], ...(pick ? { pick: pick.mine() } : {}), ...placed(parts[0]) });
  for (const p of parts.slice(1)) link.send({ t: 'update', entries: p, ...placed(p) });
  return {
    update: keys => update(chosen(keys)),
    widen,
    /** The choice changed here: tell the other side, then what it now gets. */
    picked: () => { link.send({ t: 'pick', pick: pick.mine() }); again(pick.refused); widen(); },
    left: () => queue.size + inflight.size,
  };
}

module.exports = { Link, secure, pair, syncOver, cleanName, PROTO };
