'use strict';
/*
 * What a paired device gets: each device's "pick" in sync/config.json, chosen by the user (Sync > Choose…).
 *   all      true = every page (and folders, pins and the Bin), absent = only what is ticked
 *   take     false = don't take pages the other device shares that nobody chose here (absent = take them)
 *   folders  { "work/projects": true|false }   lower case; counts for everything inside
 *   pages    { "Page name": true|false }
 *   gone     { "Old name": true }   pages renamed here: only the news that the old name is gone is still sent
 *   went     [{ f, to, k, t }]      folders renamed (k 'folder') or removed (k 'gone') here, until the device knows
 * The closest choice wins: the page, its folder, the folders above that, then `all`. Without any: undefined.
 *
 * Each side decides for itself what leaves it. A page is only ever sent when it is chosen HERE; one that came
 * from the other device is chosen here from then on, so that changes to it go back.
 */
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const low = s => s.toLowerCase();
const MAX = 50000;

/** A pick from the disk or the editor, checked field by field. */
function clean(p, validName, validGroup) {
  const out = { folders: {}, pages: {} };
  if (!p || typeof p !== 'object') return out;
  if (p.all === true) out.all = true;
  if (p.take === false) out.take = false;
  for (const [field, ok, key] of [['folders', validGroup, low], ['pages', validName, s => s]]) {
    if (!p[field] || typeof p[field] !== 'object') continue;
    for (const [k, v] of Object.entries(p[field]).slice(0, MAX)) if (typeof v === 'boolean' && ok(k)) out[field][key(k)] = v;
  }
  if (p.gone && typeof p.gone === 'object') for (const k of Object.keys(p.gone).slice(-MAX)) if (p.gone[k] === true && validName(k)) (out.gone = out.gone || {})[k] = true;
  const went = cleanWent(p.went, validGroup);
  if (went.length) out.went = went;
  return out;
}
/** Folders that were renamed or removed, from the disk or another device: [{ f, to, k, t }], oldest first. */
function cleanWent(list, validGroup) {
  return (Array.isArray(list) ? list.slice(-200) : []).filter(w => w && typeof w === 'object' && validGroup(w.f) && (w.k === 'gone' ? w.to === '' || validGroup(w.to) : w.k === 'folder' && validGroup(w.to))
    && !inside(low(w.to), low(w.f)) && Number.isSafeInteger(w.t) && w.t > 0).map(w => ({ f: w.f, to: w.to, k: w.k, t: w.t })).sort((a, b) => a.t - b.t);
}
/** Is this folder ('' = no folder) chosen? true, false or undefined (nobody said). */
function folder(p, g) {
  let f = low(g || '');
  while (f) {
    if (own(p.folders, f)) return p.folders[f];
    f = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
  }
  return p.all;
}
const page = (p, name, g) => (own(p.pages, name) ? p.pages[name] : folder(p, g));
/** Everything, with nothing left out: then folders, pins and the Bin sync as well. */
const whole = p => p.all === true && !Object.values(p.folders).includes(false) && !Object.values(p.pages).includes(false);

const inside = (f, g) => f === g || f.startsWith(g + '/');
/** Tick or untick a page. */
function setPage(p, name, g, on) {
  delete p.pages[name];
  if (page(p, name, g) !== on) p.pages[name] = on;
}
/** Tick or untick a folder with everything in it. pages = the names inside it. */
function setFolder(p, g, on, pages = []) {
  const f = low(g);
  for (const k of Object.keys(p.folders)) if (inside(k, f)) delete p.folders[k];
  for (const n of pages) delete p.pages[n];
  if (folder(p, g) !== on) p.folders[f] = on;
}
/** A page was renamed here (g1, g2: its folder before and now): what was chosen for it goes along, also that it stays here. */
function pageRenamed(p, from, to, g1, g2) {
  const was = page(p, from, g1);
  delete p.pages[from]; delete p.pages[to];
  if (was !== undefined && page(p, to, g2) !== was) p.pages[to] = was;
  if (was === false) p.pages[from] = false;                 // its old name is not told either
  if (was === true) (p.gone = p.gone || {})[from] = true;
}
/** A folder was renamed or moved here. */
function folderRenamed(p, from, to) {
  const a = low(from), b = low(to), was = folder(p, from), next = {};
  for (const [k, v] of Object.entries(p.folders)) next[inside(k, a) ? b + k.slice(a.length) : k] = v;
  p.folders = next;
  if (was !== undefined && folder(p, to) !== was) p.folders[b] = was;   // it was chosen through a folder above it
}

/** A folder was removed here: what was in it moved up to `to`, and what was chosen in it stays chosen. docs: { page: its folder before }. folders: all there were: one that merges into another gives it no choice. */
function folderGone(p, from, to, docs, folders = []) {
  const a = low(from), up = f => (to ? to + '/' : '') + f.slice(from.length + 1);
  const was = Object.entries(docs).map(([n, g]) => [n, page(p, n, g), g.length > from.length ? up(g) : to]);
  const next = {}, there = folders.map(low).filter(f => !inside(f, a));
  const merged = f => { for (let x = f; x && x !== low(to); x = x.includes('/') ? x.slice(0, x.lastIndexOf('/')) : '') if (there.includes(x)) return true; return false; };
  for (const [k, v] of Object.entries(p.folders)) {
    if (!inside(k, a)) next[k] = v;
    else if (k !== a && !merged(low(up(k)))) next[low(up(k))] = v;
  }
  p.folders = next;
  for (const [n, on, g] of was) if (on !== undefined && page(p, n, g) !== on) p.pages[n] = on;
}

/**
 * Another device renamed or removed a folder (w), and so it was done here: every choice about it follows, but no page
 * becomes shared or private by it. docs: { page: its folder before }. existed: the new folder was here already.
 * keep: groups.json is still on its way, so the choices for the old name stay as well until it is here.
 */
function followed(p, w, docs, { existed = false, keep = false, folders = [] } = {}) {
  const a = low(w.f), b = low(w.to);
  if (keep) {
    for (const [k, v] of Object.entries(p.folders)) {
      const to = k === a && w.k === 'gone' ? '' : inside(k, a) ? (b ? b + k.slice(a.length) : k.slice(a.length + 1)) : '';
      if (to && !own(p.folders, to)) p.folders[to] = v;
    }
    return;
  }
  const at = g => (w.k === 'gone' ? (w.to && g.length > w.f.length ? w.to + '/' : w.to) + g.slice(w.f.length + 1) : w.to + g.slice(w.f.length));
  const was = Object.entries(docs).map(([n, g]) => [n, page(p, n, g), at(g)]);
  if (w.k === 'gone') folderGone(p, w.f, w.to, docs, folders);
  else if (!existed) folderRenamed(p, w.f, w.to);
  else for (const k of Object.keys(p.folders)) if (inside(k, a)) delete p.folders[k];
  for (const [n, on, g] of was) if ((page(p, n, g) === true) !== (on === true)) p.pages[n] = on === true;
}

/** The Choose window was opened with `base` and saved as `next`: only what the user changed is changed in p. */
function merge(p, base, next) {
  if ((next.all === true) !== (base.all === true)) { if (next.all) p.all = true; else delete p.all; }
  if ((next.take === false) !== (base.take === false)) { if (next.take === false) p.take = false; else delete p.take; }
  for (const f of ['folders', 'pages']) for (const k of new Set([...Object.keys(base[f]), ...Object.keys(next[f])])) {
    if (own(next[f], k) && next[f][k] !== base[f][k]) p[f][k] = next[f][k];
    else if (!own(next[f], k)) delete p[f][k];
  }
}

module.exports = { clean, cleanWent, followed, merge, folder, page, whole, setPage, setFolder, pageRenamed, folderRenamed, folderGone };
