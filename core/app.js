'use strict';
/*
 * Everything the editor asks for, in ONE place for the web app (core/serve.js, behind server.py's sign-in
 * gate) and the desktop app (desktop/protocol.js on verso://app/):
 *   /, /index.html     the editor (static/index.html) with the installed add-ons (+ `inject`, the desktop layer)
 *   /__login           the sign-in page in the saved look (web; server.py sends it while signed out)
 *   /static/<file>     staticDirs in order (desktop: its renderer folder first)
 *   /api/...           api.js, /api/sync via the Sync host
 *   /media/<file>, /trash-media/<file>   uploads, with a locked-down CSP
 *   /ext/<id>/<file>   an installed add-on
 *   /s/<token>...      a shared page (web; core/share.js), /api/shares to make and end links
 * handle({ method, path, query, header(name), body: Buffer, bodyFile? }) ->
 *   { status, headers, body } or { status, headers, file, size, remove? } (a file on disk to send)
 */
const fs = require('fs');
const path = require('path');

// connect-src: the editor may also call the local AI helper (ai/helper.py), which checks Origin itself.
const APP_CSP = "default-src 'self'; img-src * data: blob:; media-src * blob:; frame-src *; "
  + "connect-src 'self' http://127.0.0.1:8472; "
  + "style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const LOGIN_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
  + "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MEDIA_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'";
// an add-on's worker (Draw reads PDFs in one) has the rules of its own file: it may load its own parts, nothing else
const EXT_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'";
// the Voice add-on turns speech into text in a worker of its own: it may run WebAssembly, but it can ask nothing of anyone (no
// connect-src), so a recording can't leave it. Its little frame (engine.html) is on its own, so the work can use more than one core.
const ENGINE_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const ENGINE = { 'Content-Security-Policy': ENGINE_CSP, 'Document-Isolation-Policy': 'isolate-and-credentialless' };
const ENGINE_FILES = new Set(['voice/engine.html', 'voice/engine.js', 'voice/whisper.js', 'voice/whisper-threads.js']);
const SAFE = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' };
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.verso': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.md': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
};

/** A file inside `base`, or null if `rel` tries to leave it (../, absolute paths, NUL). */
function inside(base, rel) {
  if (!rel || rel.includes('\0')) return null;
  const full = path.resolve(base, rel);
  return full.startsWith(path.resolve(base) + path.sep) ? full : null;
}

const notFound = () => ({ status: 404, headers: { ...SAFE, 'Content-Type': 'application/json' }, body: '{"error":"not found"}' });

/** A file answer with an ETag: "no-cache" makes the browser ask every time, an unchanged file is a bodyless 304. */
function fileAnswer(file, header, extra = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return notFound(); }
  if (!st.isFile()) return notFound();
  const etag = `"${st.mtimeMs.toString(16).replace('.', '')}-${st.size.toString(16)}"`;
  const headers = { ...SAFE, ...extra, ETag: etag };
  if ((header('if-none-match') || '').includes(etag)) return { status: 304, headers };
  headers['Content-Type'] = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return { status: 200, headers, file, size: st.size };
}

/** The part of a file a player asked for (Range), so it can jump in a recording; Safari plays nothing without it. Else r itself. */
function ranged(r, method, header) {
  if (!r.file || r.status !== 200 || r.remove) return r;
  const headers = { ...r.headers, 'Accept-Ranges': 'bytes' }, m = /^bytes=(\d*)-(\d*)$/.exec(header('range') || ''), known = header('if-range');
  if (method !== 'GET' || !m || !(m[1] || m[2]) || (known && known !== r.headers.ETag)) return { ...r, headers };
  const start = m[1] ? Number(m[1]) : Math.max(0, r.size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), r.size - 1) : r.size - 1;
  if (start >= r.size) return { status: 416, headers: { ...headers, 'Content-Range': `bytes */${r.size}` }, body: '' };
  if (end < start) return { ...r, headers };
  return { ...r, status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${r.size}` }, start, end, size: end - start + 1 };
}

function makeApp({ store, api, ext = null, sync = null, voice = null, shares = null, staticDirs, inject = '', user = '' }) {
  const base = staticDirs[staticDirs.length - 1];

  function index() {   // built on every load: the installed add-ons may have changed
    let html = fs.readFileSync(path.join(base, 'index.html'), 'utf8');
    if (ext) html = ext.indexHtml(html);
    if (user) html = html.replace('</head>', () => `<meta name="verso-user" content="${user}">\n</head>`);   // whose library this is (people.js ids only)
    if (inject) { const at = html.lastIndexOf('</body>'); html = html.slice(0, at) + inject + html.slice(at); }
    return { status: 200, headers: { ...SAFE, 'Content-Type': TYPES['.html'], 'Content-Security-Policy': APP_CSP }, body: html };
  }

  function login() {
    const html = ext && ext.loginHtml();
    if (!html) return notFound();
    return { status: 200, headers: { ...SAFE, 'Content-Type': TYPES['.html'], 'Content-Security-Policy': LOGIN_CSP }, body: html };
  }

  return async function handle(req) {
    const { method, path: p, header } = req;
    if (p.startsWith('/s/') && shares && (method === 'GET' || method === 'HEAD')) {
      const r = shares.serve(p, inside);
      if (r.file) { const size = fs.statSync(r.file).size; r.headers['Content-Type'] = TYPES[path.extname(r.file).toLowerCase()] || 'application/octet-stream'; return { ...r, size }; }
      return r;
    }
    if (p === '/api/shares' && shares) {
      const json = (status, obj) => ({ status, headers: { ...SAFE, 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
      if (method === 'GET') return json(200, { shares: shares.list() });
      if (method !== 'POST' || header('x-verso') !== '1') return json(405, { error: 'method not allowed' });
      let q;
      try { q = JSON.parse(req.body.toString('utf8') || '{}'); } catch { q = null; }
      if (!q || typeof q !== 'object') return json(400, { error: 'bad json' });
      return json(...shares.post(q));
    }
    if (p.startsWith('/api/')) {
      let r;
      if (p === '/api/sync') r = sync ? await sync.handle(method, req.body, header) : { status: 404, body: '{"error":"not installed"}', type: 'application/json' };
      else if ((p === '/api/voice' || p.startsWith('/api/voice/')) && voice) r = voice(req);
      else r = api(req);
      if (p === '/api/extensions' && method === 'POST' && r.status === 200) {   // something was added or removed
        if (sync) sync.ensure();
        if (voice?.clear && !ext.isInstalled('voice')) await voice.clear();
      }
      if (shares && r.status === 200) {          // a shared page keeps its link when renamed, loses it when deleted
        if (p === '/api/rename') { try { const q = JSON.parse(req.body.toString('utf8')); shares.renamed(String(q.from), String(q.to).trim()); } catch { /* nothing shared */ } }
        if (method === 'DELETE' && p.startsWith('/api/docs/')) shares.removed(p.slice(10));
        // locking a page ends its link (a locked page is never shown, so the link would only look alive)
        if (method === 'PUT' && p.startsWith('/api/docs/') && store.constructor.isLocked(req.body.toString('utf8', 0, 64))) shares.removed(p.slice(10));
      }
      const headers = { ...SAFE, 'Cache-Control': 'no-store', 'Content-Type': r.type || 'application/json', ...(r.headers || {}) };
      if (r.file) return { status: r.status, headers, file: r.file, size: fs.statSync(r.file).size, remove: !!r.remove };
      return { status: r.status, headers, body: method === 'HEAD' ? '' : r.body };
    }
    if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers: { ...SAFE, 'Content-Type': 'application/json' }, body: '{"error":"method not allowed"}' };
    if (p === '/' || p === '/index.html' || p === '/static/index.html') return index();
    if (p === '/__login') return login();
    if (p === '/favicon.ico') return fileAnswer(path.join(base, 'favicon.svg'), header);
    if (p.startsWith('/media/')) {
      const f = inside(store.p('media'), p.slice(7));
      return f ? fileAnswer(f, header, { 'Content-Security-Policy': MEDIA_CSP }) : notFound();
    }
    if (p.startsWith('/trash-media/')) {
      const f = inside(store.p('trash', 'media'), p.slice(13));
      return f ? fileAnswer(f, header, { 'Content-Security-Policy': MEDIA_CSP }) : notFound();
    }
    if (p.startsWith('/ext/') && ext) {
      const at = p.indexOf('/', 5), id = at < 0 ? '' : p.slice(5, at);
      if (!ext.isInstalled(id)) return notFound();
      const f = inside(path.join(ext.dir, id), p.slice(at + 1));
      return f ? fileAnswer(f, header, ENGINE_FILES.has(p.slice(5)) ? ENGINE : { 'Content-Security-Policy': EXT_CSP }) : notFound();
    }
    if (p.startsWith('/static/')) {
      const rel = p.slice(8);
      for (const dir of staticDirs) {
        const f = inside(dir, rel);
        if (f && fs.existsSync(f)) return fileAnswer(f, header, rel.endsWith('.html') ? { 'Content-Security-Policy': APP_CSP } : {});
      }
    }
    return notFound();
  };
}

module.exports = { makeApp, ranged, inside, APP_CSP, LOGIN_CSP, MEDIA_CSP, TYPES };
