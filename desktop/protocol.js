'use strict';
/*
 * verso://app/ - what server.py serves over HTTP, answered inside the desktop app:
 *   /                 the shared editor (static/index.html) with the desktop layer added
 *   /static/<file>    desktop/renderer first, then the shared static folder
 *   /api/...          api.js (the same routes and rules as server.py)
 *   /media/<file>, /trash-media/<file>   uploads, with the same locked-down CSP as the server
 *   /ext/<id>/<file>  an installed Store add-on (extensions.js); index.html gets their links
 */
const fs = require('fs');
const path = require('path');

const APP_CSP = "default-src 'self'; img-src * data: blob:; media-src * blob:; frame-src *; "
  + "connect-src 'self' http://127.0.0.1:8472; "   // the local AI helper (verso/ai/helper.py)
  + "style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'";
const MEDIA_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'";
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.verso': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg',
};
// The desktop layer: loaded after app.js, so window.VersoApp exists when it runs.
const INJECT = '<link rel="stylesheet" href="/static/desktop.css">\n'
  + ['desktop', 'desktop-tabs', 'desktop-nav', 'desktop-write', 'desktop-graph'].map(f => `<script src="/static/${f}.js"></script>\n`).join('');

/** A file inside `base`, or null if `rel` tries to leave it (../, absolute paths, NUL). */
function inside(base, rel) {
  if (!rel || rel.includes('\0')) return null;
  const full = path.resolve(base, rel);
  return full.startsWith(path.resolve(base) + path.sep) ? full : null;
}

function fileResponse(file, headers = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return notFound(); }
  if (!st.isFile()) return notFound();
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return new Response(fs.readFileSync(file), { status: 200, headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...headers } });
}
const notFound = () => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });

/**
 * staticDirs: folders searched in order for /static/ files (desktop/renderer, then the shared static).
 * api: the handle() function from api.js. store: the Store (for the media folders).
 */
function makeHandler({ staticDirs, api, store, ext = null }) {
  function index() {   // built on every load: the installed add-ons may have changed
    let html = fs.readFileSync(path.join(staticDirs[staticDirs.length - 1], 'index.html'), 'utf8');
    if (ext) html = ext.indexHtml(html);
    const at = html.lastIndexOf('</body>');
    const indexHtml = html.slice(0, at) + INJECT + html.slice(at);
    return new Response(indexHtml, { status: 200, headers: { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': APP_CSP } });
  }

  return async function handle(request) {
    const url = new URL(request.url);
    if (url.host !== 'app') return notFound();
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { return notFound(); }
    const method = request.method.toUpperCase();

    if (p.startsWith('/api/')) {
      const body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await request.arrayBuffer());
      const r = api({ method, path: p, query: url.searchParams, header: n => request.headers.get(n), body });
      const headers = { 'Content-Type': r.type, 'Cache-Control': 'no-store', ...(r.headers || {}) };
      return new Response(method === 'HEAD' ? null : r.body, { status: r.status, headers });
    }
    if (method !== 'GET' && method !== 'HEAD') return new Response('method not allowed', { status: 405 });
    if (p === '/' || p === '/index.html') return index();
    if (p.startsWith('/media/')) {
      const f = inside(store.p('media'), p.slice(7));
      return f ? fileResponse(f, { 'Content-Security-Policy': MEDIA_CSP }) : notFound();
    }
    if (p.startsWith('/trash-media/')) {
      const f = inside(store.p('trash', 'media'), p.slice(13));
      return f ? fileResponse(f, { 'Content-Security-Policy': MEDIA_CSP }) : notFound();
    }
    if (p.startsWith('/ext/') && ext) {
      const at = p.indexOf('/', 5), id = at < 0 ? '' : p.slice(5, at);
      if (!ext.isInstalled(id)) return notFound();
      const f = inside(path.join(ext.dir, id), p.slice(at + 1));
      return f ? fileResponse(f) : notFound();
    }
    if (p.startsWith('/static/')) {
      const rel = p.slice(8);
      for (const dir of staticDirs) {
        const f = inside(dir, rel);
        if (f && fs.existsSync(f)) return fileResponse(f, rel.endsWith('.html') ? { 'Content-Security-Policy': APP_CSP } : {});
      }
    }
    return notFound();
  };
}

module.exports = { makeHandler, inside, APP_CSP, MEDIA_CSP };
