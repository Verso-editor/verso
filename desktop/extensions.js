'use strict';
/*
 * Store add-ons in the desktop app - a port of the "Store add-ons" part of server.py (same rules,
 * same files): the catalog is a folder of extensions/<id>/manifest.json, "installed" is the library's
 * extensions.json, so the web app and the desktop app always agree. Keep the two in step.
 */
const fs = require('fs');
const path = require('path');

const EXT_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const EXT_FILE_RE = /^[\w-]+(\/[\w-]+)*\.(css|js)$/;
const EXT_KINDS = new Set(['look', 'tool']);
const EXT_HEAD = '<!-- verso:extensions -->';
const EXT_BODY = '<!-- verso:extension-scripts -->';

/** The add-on in `folder`, or null if its manifest is missing or malformed. */
function readManifest(folder) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')); } catch { return null; }
  if (!m || typeof m !== 'object' || m.id !== path.basename(folder) || !EXT_KINDS.has(m.kind)) return null;
  // "platforms" (default both): Sign in is web-only - this app reads the files directly, on the user's own account
  if (!(Array.isArray(m.platforms) ? m.platforms : ['web', 'desktop']).includes('desktop')) return null;
  const files = [...(m.editorCss || []), ...(m.scripts || []), ...['documentCss', 'fontsCss'].filter(k => m[k]).map(k => m[k])];
  if (!files.every(f => typeof f === 'string' && EXT_FILE_RE.test(f))) return null;
  if (m.kind === 'look') {
    const faces = m.typefaces;
    if (!Array.isArray(faces) || !faces.length || !faces.every(t => t && EXT_ID_RE.test(String(t.id ?? '')) && t.families?.length)) return null;
  }
  return m;
}

/** dir: the catalog folder. store: the library (Store), for extensions.json. */
function makeExtensions(dir, store) {
  const stateFile = () => store.p('extensions.json');

  function catalog() {
    const out = {};
    let names = [];
    try { names = fs.readdirSync(dir).sort(); } catch { return out; }
    for (const n of names) {
      if (!EXT_ID_RE.test(n)) continue;
      const m = readManifest(path.join(dir, n));
      if (m) out[n] = m;
    }
    return out;
  }
  function loadInstalled() {
    try {
      const x = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
      if (x && x.installed && typeof x.installed === 'object' && !Array.isArray(x.installed)) return x;
    } catch { /* none yet */ }
    return { installed: {} };
  }
  function saveInstalled(x) {
    const sorted = { installed: Object.fromEntries(Object.keys(x.installed).sort().map(k => [k, x.installed[k]])) };
    store.writeAtomic(stateFile(), JSON.stringify(sorted, null, 1));
  }
  const isInstalled = id => EXT_ID_RE.test(id) && Object.hasOwn(loadInstalled().installed, id);

  function installed() {
    const cat = catalog(), inst = loadInstalled().installed;
    return Object.keys(inst).sort().filter(i => Object.hasOwn(cat, i)).map(i => cat[i]);
  }
  function list() {
    const inst = loadInstalled().installed;
    return Object.entries(catalog()).map(([i, m]) => ({ ...m, installed: Object.hasOwn(inst, i), installedVersion: inst[i]?.version ?? null }));
  }
  /** POST /api/extensions {action, id} -> [status, body] */
  function post(req) {
    const { action, id } = req;
    if (!['install', 'remove'].includes(action) || typeof id !== 'string' || !EXT_ID_RE.test(id)) return [400, { error: 'bad request' }];
    const m = catalog()[id] || null;
    const x = loadInstalled();
    if (action === 'install') {
      if (!m) return [404, { error: 'no such add-on' }];
      x.installed[id] = { version: m.version || '', at: Math.floor(Date.now() / 1000) };
    } else delete x.installed[id];
    saveInstalled(x);
    return [200, { ok: true, extension: m, extensions: list() }];
  }
  /** index.html with the installed add-ons (see server.py index_html). */
  function indexHtml(html) {
    const exts = installed();
    const head = [`<script type="application/json" id="versoExtensions">${JSON.stringify(exts).replace(/</g, '\\u003c')}</script>`];
    const body = [];
    for (const m of exts) {
      const base = `/ext/${m.id}/`;
      for (const f of [...(m.fontsCss ? [m.fontsCss] : []), ...(m.editorCss || [])]) head.push(`<link rel="stylesheet" href="${base}${f}" data-ext="${m.id}">`);
      for (const f of m.scripts || []) body.push(`<script src="${base}${f}" data-ext="${m.id}"></script>`);
    }
    return html.replace(EXT_HEAD, () => head.join('\n')).replace(EXT_BODY, () => body.join('\n'));
  }
  /** The installed looks with their stylesheets read in (for the website export). */
  function looks() {
    const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    return installed().filter(m => m.kind === 'look').map(m => ({
      id: m.id, typefaces: m.typefaces,
      docCss: m.documentCss ? read(path.join(dir, m.id, m.documentCss)) : '',
      fontsCss: m.fontsCss ? read(path.join(dir, m.id, m.fontsCss)) : '',
      fontsDir: m.fontsCss ? path.dirname(path.join(dir, m.id, m.fontsCss)) : '',
    }));
  }
  return { dir, catalog, installed, isInstalled, list, post, indexHtml, looks };
}

module.exports = { makeExtensions, readManifest, EXT_ID_RE };
