'use strict';
/*
 * Shared pages: a secret link that shows one page, read-only, to anyone who has it (no sign-in needed).
 * Web app only (the desktop app has no server others can reach). DATA/shares.json = { token: { name, made } };
 * it never syncs and is not in backups. A page keeps its link when renamed; deleting the page ends the link.
 *   GET  /s/<token>                 the page, rendered like an HTML export
 *   GET  /s/<token>/media/<file>    a picture or video THAT PAGE shows (nothing else from the library)
 *   GET  /api/shares, POST /api/shares {action: create|remove, name|token}   (signed in)
 * The page is sent with a CSP `sandbox` (an origin of its own): its own scripts (copy buttons, or raw html:
 * blocks) can't reach the editor, its cookie or the API. No search engines (noindex), no referrer.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { STATIC } = require('./paths');

const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const SHARE_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; "
  + "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' https:; "
  + "font-src data:; frame-src https:; base-uri 'none'; form-action 'none'";
const MEDIA_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'";
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' };

function makeShares(store, ext, Verso) {
  const file = () => store.p('shares.json');
  function load() {
    try { const x = JSON.parse(fs.readFileSync(file(), 'utf8')); if (x && typeof x === 'object' && !Array.isArray(x)) return x; } catch { /* none yet */ }
    return {};
  }
  const save = x => store.writeAtomic(file(), JSON.stringify(x, null, 1));
  const tokenOf = (x, name) => Object.keys(x).find(t => x[t].name === name);

  /** Links of pages that are gone (deleted on another device, by Sync) end, so a new page with that name is never shared by an old link. */
  function prune(x) {
    const dead = Object.keys(x).filter(t => !x[t] || typeof x[t].name !== 'string' || !store.exists(x[t].name));
    for (const t of dead) delete x[t];
    if (dead.length) save(x);
    return x;
  }
  function list() {
    return Object.entries(prune(load())).map(([token, v]) => ({ token, name: v.name, made: v.made }));
  }
  /** POST /api/shares -> [status, body] */
  function post(req) {
    const x = prune(load());
    if (req.action === 'create') {
      const name = req.name;
      if (!store.constructor.validName(name)) return [400, { error: 'bad name' }];
      if (!store.exists(name)) return [404, { error: 'no such document' }];
      if (store.constructor.isLocked(store.read(name))) return [400, { error: 'A locked page can’t be shared: remove its lock first.' }];
      let token = tokenOf(x, name);
      if (!token) {
        token = crypto.randomBytes(24).toString('base64url');
        x[token] = { name, made: Math.floor(Date.now() / 1000) };
        save(x);
      }
      return [200, { ok: true, token, shares: list() }];
    }
    if (req.action === 'remove') {
      if (typeof req.token !== 'string' || !x[req.token]) return [404, { error: 'no such link' }];
      delete x[req.token];
      save(x);
      return [200, { ok: true, shares: list() }];
    }
    return [400, { error: 'bad request' }];
  }
  /** Keep links working when a page is renamed; end them when it is deleted. */
  function renamed(from, to) {
    const x = load(); let changed = false;
    for (const v of Object.values(x)) if (v.name === from) { v.name = to; changed = true; }
    if (changed) save(x);
  }
  function removed(name) {
    const x = load(), t = tokenOf(x, name);
    if (t) { delete x[t]; save(x); }
  }

  // ------------------------------------------------------------- rendering
  const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  function assets() {
    const css = read(path.join(STATIC, 'verso.css'));
    let fontsCss = Verso.rebaseFonts(read(path.join(STATIC, 'fonts', 'fonts.css')), path.join(STATIC, 'fonts') + path.sep);
    const lookCss = {};
    for (const m of ext ? ext.installed().filter(m => m.kind === 'look') : []) {
      if (!Verso.registerTheme(m.id, m.typefaces)) continue;
      lookCss[m.id] = read(path.join(ext.dir, m.id, m.documentCss || 'doc.css'));
      if (m.fontsCss) fontsCss += '\n' + Verso.rebaseFonts(read(path.join(ext.dir, m.id, m.fontsCss)), path.dirname(path.join(ext.dir, m.id, m.fontsCss)) + path.sep);
    }
    return { css, fontsCss, lookCss };
  }
  /** The shared page as HTML (fonts inside, pictures from /s/<token>/media/), and the uploads it may show. */
  function render(token, name) {
    const a = assets(), base = `/s/${token}/media/`;
    let html = Verso.renderPage(store.read(name), a.css, { mediaBase: base, docLink: () => '#', mode: 'auto', fontsCss: a.fontsCss, lookCss: a.lookCss });
    const cut = html.indexOf('</style>');      // fonts go inline in the page's own stylesheet only
    let head = html.slice(0, cut);
    for (const f of new Set([...head.matchAll(/url\("([^"]+\.woff2)"\)/g)].map(m => m[1]))) {
      try { head = head.split(`url("${f}")`).join(`url("data:font/woff2;base64,${fs.readFileSync(f).toString('base64')}")`); } catch { /* system fonts */ }
    }
    html = head.replace('<meta name="generator" content="Verso">', '<meta name="generator" content="Verso">\n<meta name="robots" content="noindex, nofollow">') + html.slice(cut);
    const media = new Set();
    const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const m of html.matchAll(new RegExp(`(?:src|href|poster)="${esc}([^"/?#]+)"`, 'g'))) {
      try { media.add(decodeURIComponent(m[1].replace(/&amp;/g, '&'))); } catch { /* odd name */ }
    }
    return { html, media };
  }

  /** GET /s/... -> an answer for core/app.js, or null when it is not a share path. */
  function serve(p, inside) {
    const m = /^\/s\/([^/]+)(?:\/media\/([^/]+))?$/.exec(p);
    if (!m) return null;
    const gone = { status: 404, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }, body: '<!doctype html><meta charset="utf-8"><title>Not shared</title><p style="font:16px system-ui;margin:3em auto;max-width:30em">This link doesn’t work (any more). Ask the person who sent it for a new one.</p>' };
    if (!TOKEN_RE.test(m[1])) return gone;
    const share = prune(load())[m[1]];
    if (!share || store.constructor.isLocked(store.read(share.name))) return gone;
    const r = render(m[1], share.name);
    if (!m[2]) return { status: 200, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': SHARE_CSP }, body: r.html };
    const f = r.media.has(m[2]) ? inside(store.p('media'), m[2]) : null;
    if (!f || !fs.existsSync(f)) return { status: 404, headers: HEADERS, body: '' };
    return { status: 200, headers: { ...HEADERS, 'Content-Security-Policy': MEDIA_CSP }, file: f };
  }

  return { list, post, renamed, removed, serve };
}

module.exports = { makeShares, TOKEN_RE, SHARE_CSP };
