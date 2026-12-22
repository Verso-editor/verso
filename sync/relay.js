#!/usr/bin/env node
'use strict';
/*
 * Verso sync relay: the meeting point that lets two Verso devices reach each other over the internet.
 *
 *   node sync/relay.js            (listens on $RELAY_PORT, default 8490; put TLS in front, e.g. Cloudflare)
 *
 * What it does: each device connects out to it and proves which device it is (signs a challenge with its
 * key). Two devices that BOTH list each other can ask to be joined; the relay then passes bytes between
 * them. Those bytes are TLS between the two devices, with keys only they hold: the relay cannot read
 * pages, names or pictures, and cannot pose as either device. Pairing uses one-time invites.
 *
 * What it keeps: nothing on disk. In memory only who is online now and per-device byte counters for the
 * limits. It logs counts, never IP addresses or device IDs.
 *
 * Settings (environment):
 *   RELAY_PORT=8490  RELAY_HOST=0.0.0.0
 *   RELAY_TRUST_PROXY=1        take the visitor's address from the LAST X-Forwarded-For entry, the one your
 *                              own proxy adds (only when the relay can be reached solely through that proxy;
 *                              behind Cloudflare, have the proxy set it from CF-Connecting-IP, see docs/relay.md)
 *   RELAY_OWNER_IDS=ID,ID      devices exempt from the limits below (the relay owner's own)
 *   RELAY_RATE_KB=512          speed per joined pair, KB/s       RELAY_DAILY_MB=500   sent per device per day
 *   RELAY_MAX_PER_IP=20        connections per address           RELAY_MAX_CLIENTS=5000  devices online at once
 *   RELAY_MAX_SESSIONS=8       links one device may have open at once
 *   0 = no limit, for each of these. A value that is not a number stops the relay from starting.
 */
const http = require('http');
const crypto = require('crypto');
const ws = require('./ws');
const { deviceId, isDeviceId } = require('./identity');

const VERSION = '1';
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const INVITE_RE = /^[0-9A-HJKMNP-TV-Z]{6,16}$/;
const CHALLENGE_LABEL = Buffer.from('verso-relay-v1:');
const EARLY_MAX = 256 * 1024;   // bytes one end of a session may send before the other end arrives

/** A limit from the environment: a whole number >= 0, where 0 means no limit. Anything else is refused. */
function setting(name, dflt) {
  const raw = env(name, String(dflt)).trim();
  if (!/^\d{1,12}$/.test(raw)) throw new Error(`${name} must be a whole number (0 = no limit), not "${raw}"`);
  return Number(raw);
}
const cap = n => (n > 0 ? n : Infinity);      // 0 = no limit

function createRelay(opts = {}) {
  const owners = (opts.owners ?? env('RELAY_OWNER_IDS', '').split(',')).map(s => String(s).replace(/[\s-]/g, '')).filter(Boolean);
  const bad = owners.find(id => !isDeviceId(id));
  if (bad) throw new Error(`RELAY_OWNER_IDS: "${bad}" is not a device ID (Sync dialog > Device ID, dashes may stay)`);
  const cfg = {
    trustProxy: opts.trustProxy ?? env('RELAY_TRUST_PROXY', '') === '1',
    owners: new Set(owners),
    rate: (opts.rateKb ?? setting('RELAY_RATE_KB', 512)) * 1024,                 // bytes/s per pair, 0 = no limit
    daily: (opts.dailyMb ?? setting('RELAY_DAILY_MB', 500)) * 1024 * 1024,      // bytes per device per day, 0 = no limit
    maxPerIp: cap(opts.maxPerIp ?? setting('RELAY_MAX_PER_IP', 20)),
    maxClients: cap(opts.maxClients ?? setting('RELAY_MAX_CLIENTS', 5000)),
    maxSessions: cap(opts.maxSessions ?? setting('RELAY_MAX_SESSIONS', 8)),
    maxWatch: 200, maxInvites: 3, inviteMs: 10 * 60 * 1000, joinsPerMin: opts.joinsPerMin ?? 10,
    helloMs: 10000, sessionWaitMs: 30000, pingMs: opts.pingMs ?? 30000,
  };
  const clients = new Map();     // device id -> client
  const invites = new Map();     // invite -> { id, expires }
  const tokens = new Map();      // session token -> { session, side }
  const usage = new Map();       // device id -> { day, bytes }
  const perIp = new Map();       // address -> open connections
  const joins = new Map();       // address -> { minute, n }
  const stats = { sessions: 0, bytes: 0 };

  const today = () => Math.floor(Date.now() / 86400000);
  const limited = id => !cfg.owners.has(id);
  function used(id, n) {
    let u = usage.get(id);
    if (!u || u.day !== today()) { u = { day: today(), bytes: 0 }; usage.set(id, u); }
    u.bytes += n;
    return u.bytes;
  }
  /** Has this device sent its day's allowance? (Never for owner devices, or with no daily limit.) */
  const spent = id => cfg.daily > 0 && limited(id) && used(id, 0) >= cfg.daily;
  const tomorrow = () => (today() + 1) * 86400000;
  /** Tell both ends that `id` has used up today's data, and until when. */
  const tellSpent = (s, id) => s.ids.forEach(x => send(clients.get(x), { op: 'error', error: 'daily-limit', device: id, until: tomorrow() }));
  /** What a device is told about the limits that apply to it (null: none). */
  const limitsFor = id => (limited(id) && (cfg.rate || cfg.daily)
    ? { rateKb: cfg.rate ? cfg.rate / 1024 : null, dailyMb: cfg.daily ? cfg.daily / 1048576 : null } : null);
  const addressOf = req => {
    if (cfg.trustProxy) {
      // the right-most entry is the one our own proxy wrote; anything left of it came from the visitor
      const h = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean).pop();
      if (h) return h;
    }
    return req.socket.remoteAddress || '?';
  };
  const mutual = (a, b) => a && b && a.watch.has(b.id) && b.watch.has(a.id);
  const send = (c, msg) => c && c.ws.open && c.ws.sendJson(msg);

  function onControl(sock, ip) {
    const nonce = crypto.randomBytes(32);
    const c = { ws: sock, ip, id: null, watch: new Set(), sessions: 0 };
    const helloTimer = setTimeout(() => sock.close(4000), cfg.helloMs);
    sock.sendJson({ op: 'challenge', nonce: nonce.toString('base64'), relay: 'verso', proto: 1 });
    sock.on('message', (text, binary) => {
      let m;
      try { m = binary ? null : JSON.parse(text); } catch { m = null; }
      if (!m || typeof m.op !== 'string') return sock.close(4001);
      if (!c.id) {
        if (m.op !== 'hello') return sock.close(4001);
        try {
          const key = Buffer.from(String(m.key), 'base64');
          const pub = crypto.createPublicKey({ key, format: 'der', type: 'spki' });
          if (pub.asymmetricKeyType !== 'ed25519') throw new Error('key type');
          if (!crypto.verify(null, Buffer.concat([CHALLENGE_LABEL, nonce]), pub, Buffer.from(String(m.sig), 'base64'))) throw new Error('sig');
          c.id = deviceId(key);
        } catch { return sock.close(4003); }
        clearTimeout(helloTimer);
        const old = clients.get(c.id);
        if (old) { old.replaced = true; old.ws.close(4004); }
        clients.set(c.id, c);
        return sock.sendJson({ op: 'ready', id: c.id, version: VERSION,
          limits: limitsFor(c.id) });
      }
      handle(c, m);
    });
    sock.on('close', () => {
      clearTimeout(helloTimer);
      if (c.id && clients.get(c.id) === c) {
        clients.delete(c.id);
        for (const id of c.watch) { const o = clients.get(id); if (mutual(c, o)) send(o, { op: 'offline', id: c.id }); }
        for (const [k, v] of invites) if (v.id === c.id) invites.delete(k);
      }
    });
  }

  function handle(c, m) {
    if (m.op === 'watch') {
      const ids = Array.isArray(m.ids) ? m.ids.filter(isDeviceId).slice(0, cfg.maxWatch) : [];
      const before = c.watch;
      c.watch = new Set(ids);
      for (const id of new Set([...before, ...c.watch])) {
        const o = clients.get(id);
        if (!o || !o.watch.has(c.id)) continue;
        const now = c.watch.has(id), was = before.has(id);
        if (now && !was) { send(c, { op: 'online', id }); send(o, { op: 'online', id: c.id }); }
        if (!now && was) send(o, { op: 'offline', id: c.id });
      }
      return;
    }
    if (m.op === 'connect') {
      const o = clients.get(m.to);
      if (!isDeviceId(m.to) || !mutual(c, o)) return send(c, { op: 'error', error: 'offline', to: m.to });
      return startSession(c, o, 'sync');
    }
    if (m.op === 'invite') {
      if (!INVITE_RE.test(m.invite || '')) return send(c, { op: 'error', error: 'bad-invite' });
      const mine = [...invites.values()].filter(v => v.id === c.id).length;
      if (mine >= cfg.maxInvites || (invites.has(m.invite) && invites.get(m.invite).id !== c.id)) return send(c, { op: 'error', error: 'invite-busy' });
      invites.set(m.invite, { id: c.id, expires: Date.now() + cfg.inviteMs });
      return send(c, { op: 'invited', invite: m.invite, expires: Date.now() + cfg.inviteMs });
    }
    if (m.op === 'uninvite') { const v = invites.get(m.invite); if (v && v.id === c.id) invites.delete(m.invite); return; }
    if (m.op === 'join') {
      const minute = Math.floor(Date.now() / 60000);
      let j = joins.get(c.ip);
      if (!j || j.minute !== minute) { j = { minute, n: 0 }; joins.set(c.ip, j); }
      if (++j.n > cfg.joinsPerMin) return send(c, { op: 'error', error: 'slow-down', invite: m.invite });
      const v = invites.get(m.invite);
      const o = v && v.expires > Date.now() && clients.get(v.id);
      if (!o || o.id === c.id) return send(c, { op: 'error', error: 'no-invite', invite: m.invite });
      invites.delete(m.invite);       // one use, right or wrong code
      return startSession(c, o, 'pair', m.invite);
    }
    send(c, { op: 'error', error: 'unknown-op' });
  }

  /** Join client `a` (asked) and `b`: each gets its own one-time token for /v1/session/<token>. */
  function startSession(a, b, kind, invite) {
    if (a.sessions >= cfg.maxSessions || b.sessions >= cfg.maxSessions) return send(a, { op: 'error', error: 'busy', to: b.id });
    const free = !limited(a.id) || !limited(b.id);
    const over = !free && [a.id, b.id].find(spent);
    if (over) return send(a, { op: 'error', error: 'daily-limit', device: over, until: tomorrow(), to: b.id });
    const s = { ends: [null, null], ids: [a.id, b.id], free, tokens: [] };
    s.timer = setTimeout(() => endSession(s), cfg.sessionWaitMs);
    a.sessions++; b.sessions++;
    s.release = () => { a.sessions--; b.sessions--; };
    for (const [side, c, peer, role] of [[0, a, b, 'client'], [1, b, a, 'server']]) {
      const token = crypto.randomBytes(24).toString('base64url');
      tokens.set(token, { session: s, side });
      s.tokens.push(token);
      send(c, { op: 'session', token, peer: peer.id, role, kind, invite });
    }
  }

  function endSession(s) {
    if (s.done) return;
    s.done = true;
    clearTimeout(s.timer);
    s.tokens.forEach(t => tokens.delete(t));
    s.release();
    s.ends.forEach(e => e && e.close(4005));
  }

  function onSession(sock, token) {
    const t = tokens.get(token);
    if (!t || t.session.done || t.session.ends[t.side]) return sock.close(4006);
    tokens.delete(token);
    const s = t.session;
    s.ends[t.side] = sock;
    sock.on('close', () => endSession(s));
    // Until the other end arrives, keep what this one sends (the TLS client speaks first, and over the
    // internet its end is often there first): dropping it left both devices waiting for each other.
    const early = [];
    let earlyBytes = 0;
    const hold = (m, binary) => {
      earlyBytes += m.length;
      if (!binary || earlyBytes > EARLY_MAX) return endSession(s);
      early.push(m);
    };
    sock.on('message', hold);
    s.early = s.early || [];
    s.early[t.side] = { early, hold };
    if (!s.ends[0] || !s.ends[1]) return;
    clearTimeout(s.timer);
    stats.sessions++;
    const bucket = { tokens: cfg.rate, at: Date.now() };
    for (const side of [0, 1]) {
      const from = s.ends[side], to = s.ends[1 - side], sender = s.ids[side];
      from.off('message', s.early[side].hold);
      const pass = (m, binary) => {
        if (s.done) return;
        if (!binary) return endSession(s);
        stats.bytes += m.length;
        if (!s.free && cfg.daily > 0 && used(sender, m.length) > cfg.daily) { tellSpent(s, sender); endSession(s); return; }
        if (!s.free && cfg.rate > 0) {
          const now = Date.now();
          bucket.tokens = Math.min(cfg.rate, bucket.tokens + (now - bucket.at) * cfg.rate / 1000);
          bucket.at = now;
          bucket.tokens -= m.length;
          if (bucket.tokens < 0) {                     // over the speed limit: stop reading for a moment
            from.socket.pause();
            setTimeout(() => from.socket.resume(), Math.ceil(-bucket.tokens * 1000 / cfg.rate)).unref();
          }
        }
        if (!to.send(m)) { from.socket.pause(); to.once('drain', () => from.socket.resume()); }
      };
      from.on('message', pass);
      for (const m of s.early[side].early) pass(m, true);
    }
  }

  const server = http.createServer((req, res) => {
    const body = req.url === '/health' ? 'ok\n' : `Verso sync relay ${VERSION}. Nothing to see in a browser: Verso connects here by itself.\n`;
    res.writeHead(req.url === '/' || req.url === '/health' ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const ip = addressOf(req);
    const open = perIp.get(ip) || 0;
    const path = (req.url || '').split('?')[0];
    const session = path.match(/^\/v1\/session\/([A-Za-z0-9_-]{32})$/);
    if ((path !== '/v1' && !session) || open >= cfg.maxPerIp || (!session && clients.size >= cfg.maxClients)) {
      return socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    }
    const sock = ws.acceptUpgrade(req, socket, head, { maxMessage: session ? 256 * 1024 : 16 * 1024, pingMs: cfg.pingMs });
    if (!sock) return;
    perIp.set(ip, open + 1);
    sock.on('close', () => { const n = (perIp.get(ip) || 1) - 1; if (n > 0) perIp.set(ip, n); else perIp.delete(ip); });
    if (session) onSession(sock, session[1]); else onControl(sock, ip);
  });
  const sweep = setInterval(() => {
    const now = Date.now(), day = today();
    for (const [k, v] of invites) if (v.expires < now) invites.delete(k);
    for (const [k, v] of usage) if (v.day !== day) usage.delete(k);
    joins.clear();
  }, 60000);
  sweep.unref();
  server.on('close', () => clearInterval(sweep));
  server.relay = { clients, invites, tokens, stats, cfg };
  return server;
}

if (require.main === module) {
  let server;
  try { server = createRelay(); } catch (e) { console.error(`Verso relay: ${e.message}`); process.exit(2); }
  const port = Number(env('RELAY_PORT', 8490)), host = env('RELAY_HOST', '0.0.0.0');
  const c = server.relay.cfg, show = (n, unit) => (n > 0 && n !== Infinity ? `${n}${unit}` : 'no limit');
  server.listen(port, host, () => console.log(`Verso relay ${VERSION} listening on ${host}:${port}`
    + (c.trustProxy ? ' (behind a proxy)' : '') + `, ${c.owners.size} owner device(s); limits: speed ${show(c.rate / 1024, ' KB/s')},`
    + ` daily ${show(c.daily / 1048576, ' MB')}, per address ${show(c.maxPerIp, '')}, devices ${show(c.maxClients, '')}, links ${show(c.maxSessions, '')}`));
  setInterval(() => {
    const r = server.relay;
    console.log(`online ${r.clients.size}, sessions so far ${r.stats.sessions}, data so far ${(r.stats.bytes / 1048576).toFixed(1)} MB`);
  }, 3600000).unref();
  const stop = () => server.close(() => process.exit(0)) && setTimeout(() => process.exit(0), 3000).unref();
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

module.exports = { createRelay, CHALLENGE_LABEL };
