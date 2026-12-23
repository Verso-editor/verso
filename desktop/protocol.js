'use strict';
/*
 * verso://app/ - the desktop app's side of core/app.js (the same answers the web app's core gives):
 * this file only turns Electron's Request into the core's request and its answer into a Response.
 * The desktop layer (desktop*.js/css from desktop/renderer) is added to the editor page.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const CORE = fs.existsSync(path.join(__dirname, 'core')) ? './core' : '../core';
const { makeApp, ranged, inside, APP_CSP, MEDIA_CSP } = require(`${CORE}/app`);
const { MAX_BACKUP } = require(`${CORE}/api`);

// The desktop layer: loaded after app.js, so window.VersoApp exists when it runs.
const INJECT = '<link rel="stylesheet" href="/static/desktop.css">\n'
  + ['desktop', 'desktop-titlebar', 'desktop-tabs', 'desktop-nav', 'desktop-write', 'desktop-graph'].map(f => `<script src="/static/${f}.js"></script>\n`).join('');
const notFound = () => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });

/** A backup to restore goes to a temp file, not into memory. */
async function bodyToFile(request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BACKUP) throw Object.assign(new Error('too large'), { status: 413 });
  const file = path.join(os.tmpdir(), `verso-restore-${process.pid}-${crypto.randomBytes(6).toString('hex')}.zip`);
  let got = 0;
  const count = async function* (src) { for await (const c of src) { got += c.length; if (got > MAX_BACKUP) throw Object.assign(new Error('too large'), { status: 413 }); yield c; } };
  try { await pipeline(Readable.fromWeb(request.body), count, fs.createWriteStream(file, { mode: 0o600 })); } catch (e) { fs.rmSync(file, { force: true }); throw e; }
  return file;
}

/**
 * staticDirs: folders searched in order for /static/ files (desktop/renderer, then the shared static).
 * api: the handle() function from core/api.js. store: the library. ext, sync: core/extensions + core/sync-host.
 */
function makeHandler({ staticDirs, api, store, ext = null, sync = null, voice = null }) {
  const app = makeApp({ store, api, ext, sync, voice, staticDirs, inject: INJECT });

  return async function handle(request) {
    const url = new URL(request.url);
    if (url.host !== 'app') return notFound();
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { return notFound(); }
    const method = request.method.toUpperCase();
    let body = Buffer.alloc(0), bodyFile = null;
    try {
      if (method !== 'GET' && method !== 'HEAD') {
        if (p === '/api/backup/restore' && request.body) bodyFile = await bodyToFile(request);
        else body = Buffer.from(await request.arrayBuffer());
      }
      const header = n => request.headers.get(n);
      const r = ranged(await app({ method, path: p, query: url.searchParams, header, body, bodyFile }), method, header);
      if (r.file) {
        const rs = fs.createReadStream(r.file, { start: r.start, end: r.end });
        if (r.remove) rs.once('close', () => fs.rm(r.file, { force: true }, () => {}));   // once it was sent
        if (method === 'HEAD') rs.destroy();
        const stream = Readable.toWeb(rs);
        return new Response(method === 'HEAD' ? null : stream, { status: r.status, headers: { ...r.headers, 'Content-Length': String(r.size) } });
      }
      return new Response(r.status === 304 || method === 'HEAD' ? null : r.body, { status: r.status, headers: r.headers });
    } catch (e) {
      const status = e.status === 413 ? 413 : 500;
      return new Response(JSON.stringify({ error: status === 413 ? 'This backup is too large to restore (over 4 GB).' : e.message }), { status, headers: { 'Content-Type': 'application/json' } });
    } finally {
      if (bodyFile) fs.rm(bodyFile, { force: true }, () => {});
    }
  };
}

module.exports = { makeHandler, inside, APP_CSP, MEDIA_CSP, CORE };
