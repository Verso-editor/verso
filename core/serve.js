'use strict';
/*
 * The web app's core: answers everything except sign-in for server.py, which runs it as a child and
 * passes on each request after its own checks (Host, X-Verso, the sign-in lock). The same code the
 * desktop app runs (core/app.js), so the two apps can't drift apart.
 *
 *   node core/serve.js --data <library>       (VERSO_CORE_TOKEN in the environment)
 *
 * Listens on 127.0.0.1, a free port, printed as the first stdout line: {"port": N}. Every request must
 * carry X-Verso-Core: <token>, so nothing else on the machine can skip server.py's sign-in. Stops when
 * its stdin closes (server.py went away) or on SIGTERM.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Store } = require('./store');
const { makeApi, MAX_BACKUP } = require('./api');
const { makeApp, ranged } = require('./app');
const { makeExtensions } = require('./extensions');
const { makeSyncHost } = require('./sync-host');
const { makeShares } = require('./share');
const { makeVoice } = require('./voice');
const { makePeople } = require('./people');
const { STATIC, EXTENSIONS, verso } = require('./paths');

const MAX_BODY = 60 * 1024 * 1024;          // pages (5 MB), uploads (50 MB), JSON requests
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };

const token = Buffer.from(process.env.VERSO_CORE_TOKEN || '');
if (token.length < 32) { console.error('core: VERSO_CORE_TOKEN missing'); process.exit(2); }
delete process.env.VERSO_CORE_TOKEN;

const store = new Store(arg('--data') || process.env.VERSO_DATA);
const ext = makeExtensions(EXTENSIONS, store, 'web');
const sync = makeSyncHost({ dir: store.dir, app: 'web', isInstalled: () => ext.isInstalled('sync') });
const voice = makeVoice({ dir: store.dir, isInstalled: () => ext.isInstalled('voice') });      // one speech model for everyone
const shares = makeShares(store, ext, verso());
// One library per person (core/people.js). Add-ons are the owner's choice for everyone; Sync runs for the owner only.
const memberExt = makeExtensions(EXTENSIONS, store, 'web', ['sync']);
const app = makePeople({ dir: store.dir, verso: verso(), openLibrary(uid, dir) {
  const me = uid === 'owner', st = me ? store : new Store(dir), sh = me ? shares : makeShares(st, memberExt, verso()), ex = me ? ext : memberExt;
  return { store: st, shares: sh, app: makeApp({ store: st, api: makeApi(st, ex, me ? sync.moved : undefined), ext: ex, sync: me ? sync : null, voice: Object.assign(req => voice.handle(req, app.isAdmin(uid)), { clear: voice.clear }), shares: sh, staticDirs: [STATIC], user: uid }) };
} });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-core-'));

function tokenOk(v) {
  const b = Buffer.from(String(v || ''));
  return b.length === token.length && crypto.timingSafeEqual(b, token);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const n = Number(req.headers['content-length'] || 0);
    if (n > limit) return reject(Object.assign(new Error('too large'), { status: 413 }));
    const parts = [];
    let got = 0;
    req.on('data', c => { got += c.length; if (got > limit) { req.destroy(); reject(Object.assign(new Error('too large'), { status: 413 })); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

/** A big upload (a backup to restore) goes to a temp file, never into memory. */
function bodyToFile(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] || 0) > limit) return reject(Object.assign(new Error('too large'), { status: 413 }));
    const file = path.join(tmpRoot, crypto.randomBytes(8).toString('hex') + '.zip');
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let got = 0;
    const fail = e => { out.destroy(); fs.rm(file, { force: true }, () => {}); reject(e); };
    req.on('data', c => { got += c.length; if (got > limit) { req.destroy(); fail(Object.assign(new Error('too large'), { status: 413 })); } });
    req.on('error', fail);
    req.pipe(out);
    out.on('finish', () => resolve(file));
    out.on('error', fail);
  });
}

const server = http.createServer(async (req, res) => {
  const send = (status, headers, body) => {
    const b = Buffer.isBuffer(body) ? body : Buffer.from(body || '');
    res.writeHead(status, { ...headers, 'Content-Length': b.length });
    res.end(req.method === 'HEAD' ? undefined : b);
  };
  if (!tokenOk(req.headers['x-verso-core'])) return send(403, { 'Content-Type': 'application/json' }, '{"error":"forbidden"}');
  let bodyFile = null;
  try {
    const url = new URL(req.url, 'http://core');
    // the front door checked the path as it was sent: refuse one the URL parser rewrote ("..", "\\")
    const sent = req.url.startsWith('/') ? req.url.split(/[?#]/)[0] : null;
    if (sent !== url.pathname) return send(400, { 'Content-Type': 'application/json' }, '{"error":"bad path"}');
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { return send(400, { 'Content-Type': 'application/json' }, '{"error":"bad path"}'); }
    let body = Buffer.alloc(0);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (p === '/api/backup/restore') bodyFile = await bodyToFile(req, MAX_BACKUP);
      else body = await readBody(req, MAX_BODY);
    }
    const header = n => req.headers[n.toLowerCase()] ?? null;
    const r = ranged(await app({ method: req.method, path: p, query: url.searchParams, header, body, bodyFile }, req.headers['x-verso-user'] ?? null), req.method, header);
    if (r.file) {
      res.writeHead(r.status, { ...r.headers, 'Content-Length': r.size });
      if (req.method === 'HEAD') { res.end(); if (r.remove) fs.rm(r.file, { force: true }, () => {}); return; }
      const s = fs.createReadStream(r.file, { start: r.start, end: r.end });
      s.pipe(res);
      const done = () => { if (r.remove) fs.rm(r.file, { force: true }, () => {}); };
      s.on('close', done);
      s.on('error', () => res.destroy());
      return;
    }
    send(r.status, r.headers, r.body);
  } catch (e) {
    if (e.status === 413) return send(413, { 'Content-Type': 'application/json', Connection: 'close' }, JSON.stringify({ error: 'too large' }));
    console.error('core:', e);
    send(500, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'something went wrong' }));
  } finally {
    if (bodyFile) fs.rm(bodyFile, { force: true }, () => {});
  }
});
server.requestTimeout = 0;      // a multi-GB restore can take a while; server.py has its own timeouts
server.headersTimeout = 30000;

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  voice.stop();
  Promise.resolve(sync.stop && sync.stop()).catch(() => {}).finally(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.stdin.on('end', stop);
process.stdin.on('error', stop);
process.stdin.resume();

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(JSON.stringify({ port: server.address().port }) + '\n');
  sync.ensure();
  setInterval(() => sync.ensure(), 30000).unref();
  setTimeout(app.clearBins, 60000).unref();                 // a minute after the start, then every hour
  setInterval(app.clearBins, 3600000).unref();
});
