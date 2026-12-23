'use strict';
/*
 * Where the library lives (desktop app only). The choice is kept in the app's profile as library.json;
 * $VERSO_DATA still wins over it. "Move" copies the library to the new folder, checks the copy file by
 * file, and only then switches. The old folder keeps every page, picture and setting as a backup until
 * the user removes it; only its Sync identity (sync/) is set aside, so the two folders never run Sync
 * as the same device.
 */
const fs = require('fs');
const path = require('path');

/** Everything that belongs to a library. Other files in the folder are not ours: they are never copied. */
const ENTRIES = ['docs', 'media', 'trash', 'history', 'groups.json', 'pins.json', 'bin.json', 'extensions.json', 'auth.json', 'sync', 'voice'];
// Live state of a running Sync agent, not part of the library: the new place starts its own.
const SKIP = new Set([path.join('sync', 'owner.json'), path.join('sync', 'status.json')]);
const skipFile = rel => SKIP.has(rel) || rel.endsWith('.tmp');

const settingsFile = profile => path.join(profile, 'library.json');

/** The folder chosen earlier, or null for the standard one. */
function savedLibrary(profile) {
  try {
    const dir = JSON.parse(fs.readFileSync(settingsFile(profile), 'utf8')).dir;
    return typeof dir === 'string' && path.isAbsolute(dir) ? dir : null;
  } catch { return null; }
}

/** Remember `dir` (null = back to the standard folder). */
function saveLibrary(profile, dir) {
  fs.mkdirSync(profile, { recursive: true });
  const f = settingsFile(profile);
  if (!dir) { fs.rmSync(f, { force: true }); return; }
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ dir }, null, 1));
  fs.renameSync(tmp, f);
}

/** Number of pages in a library folder's docs/, or -1 when it has no docs/ folder (used at start-up). */
function pagesIn(dir) {
  try { return fs.readdirSync(path.join(dir, 'docs')).filter(n => n.endsWith('.verso')).length; } catch { return -1; }
}
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** Number of pages when `dir` really is a Verso library, else -1. A docs/ folder alone is not enough
 *  (plenty of projects have one): it needs .verso pages or something only Verso makes. */
function libraryIn(dir) {
  const pages = pagesIn(dir);
  if (pages > 0) return pages;
  if (pages < 0) return -1;
  const own = ['groups.json', 'pins.json', 'extensions.json'].some(f => fs.existsSync(path.join(dir, f)))
    || isDir(path.join(dir, 'trash', 'media')) || isDir(path.join(dir, 'sync'));
  return own ? 0 : -1;
}
/** Make an empty library in `dir`: the folders the Store makes, so the next start knows it as one. */
function makeLibrary(dir) {
  for (const d of ['docs', 'media', 'trash/media', 'history']) fs.mkdirSync(path.join(dir, d), { recursive: true });
}
const emptyDir = p => { try { return fs.statSync(p).isDirectory() && fs.readdirSync(p).length === 0; } catch { return false; } };
/** Verso's own names already in `dir` (a move never writes over them). An empty folder holds nothing to keep. */
const oursIn = dir => ENTRIES.filter(e => fs.existsSync(path.join(dir, e)) && !emptyDir(path.join(dir, e)));

/** The other Verso app on this computer (e.g. the web app) runs Sync for `dir` right now: its name, else ''.
 *  owner.json is refreshed every 10 s by the app that runs Sync; 35 s = sync/agent.js OWNER_FRESH_MS. */
function syncRunningIn(dir) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(dir, 'sync', 'owner.json'), 'utf8'));
    return Date.now() - Number(o.ts) < 35000 ? String(o.app || 'other') : '';
  } catch { return ''; }
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** Why `target` can't be the library, in plain words ('' = it can). */
function checkTarget(current, target) {
  if (!target || !path.isAbsolute(target)) return 'Pick a folder.';
  const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const cur = real(current), tgt = real(target);
  if (cur === tgt) return 'That is the folder Verso uses now.';
  if (inside(tgt, cur)) return 'That folder is inside your current library. Pick one outside it.';
  if (inside(cur, tgt)) return 'Your current library is inside that folder. Pick an empty folder, or make a new one.';
  return usable(tgt);
}

/** Why Verso can't keep a library in `dir` ('' = it can): it must be a folder Verso may write in. */
function usable(dir) {
  let st;
  try { st = fs.statSync(dir); } catch { return 'That folder does not exist.'; }
  if (!st.isDirectory()) return 'That is a file, not a folder.';
  // the folders inside too: a drive mounted read-only, or one folder that lost its write permission
  for (const d of ['', 'docs', 'media', 'trash', 'history', 'sync']) {
    const p = path.join(dir, d);
    if (d && !isDir(p)) continue;
    try { fs.accessSync(p, fs.constants.W_OK | fs.constants.X_OK); }
    catch { return d ? `Verso is not allowed to write in the ${d} folder inside it.` : 'Verso is not allowed to write in that folder.'; }
  }
  return '';
}

/** After a move: set the old folder's Sync identity aside, so only the new folder is this device.
 *  Returns a function that puts it back (if switching to the new folder fails after all). */
function retireSync(from, now = new Date()) {
  const src = path.join(from, 'sync');
  if (!fs.existsSync(src)) return () => {};
  const dst = path.join(from, `sync-moved-${now.toISOString().slice(0, 10)}-${now.getTime()}`);
  fs.renameSync(src, dst);
  return () => { if (!fs.existsSync(src)) fs.renameSync(dst, src); };
}

/** Relative paths + sizes of every file under the library entries of `dir`. */
function listFiles(dir) {
  const out = new Map();
  const walk = rel => {
    const abs = path.join(dir, rel);
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return;               // a library has none; never follow one out of it
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs)) walk(path.join(rel, n)); return; }
    if (st.isFile() && !skipFile(rel)) out.set(rel, st.size);
  };
  for (const e of ENTRIES) if (fs.existsSync(path.join(dir, e))) walk(e);
  return out;
}

/**
 * Copy the library in `from` to `to` and check every file arrived with its size. File times are kept
 * (Sync tells edits apart by them). On any failure, what was copied is removed again and it throws;
 * `from` is only read. Returns { files, bytes }.
 */
function copyLibrary(from, to) {
  const clash = oursIn(to);
  if (clash.length) throw new Error(`that folder already has Verso files in it (${clash.join(', ')})`);
  for (const e of ENTRIES) if (emptyDir(path.join(to, e))) fs.rmdirSync(path.join(to, e));   // empty: nothing to keep
  const made = [];
  try {
    for (const e of ENTRIES) {
      const src = path.join(from, e);
      if (!fs.existsSync(src)) continue;
      made.push(path.join(to, e));
      fs.cpSync(src, path.join(to, e), {
        recursive: true, preserveTimestamps: true, errorOnExist: true, force: false, verbatimSymlinks: true,
        filter: s => !skipFile(path.relative(from, s)) && !fs.lstatSync(s).isSymbolicLink(),
      });
    }
    const want = listFiles(from), got = listFiles(to);
    let bytes = 0;
    for (const [rel, size] of want) {
      if (got.get(rel) !== size) throw new Error(`the copy of ${rel} is not complete`);
      bytes += size;
    }
    return { files: want.size, bytes };
  } catch (e) {
    for (const m of made) fs.rmSync(m, { recursive: true, force: true });
    throw e;
  }
}

module.exports = { savedLibrary, saveLibrary, pagesIn, libraryIn, makeLibrary, syncRunningIn, oursIn, checkTarget, usable, retireSync, copyLibrary, listFiles, ENTRIES };
