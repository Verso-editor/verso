'use strict';
// File > Change library folder: which folders are refused, and that a move copies everything (with its
// file times, which Sync relies on), checks it, and never touches the old folder.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../library');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verso-lib-'));
const write = (dir, rel, text, mtime) => {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mtime) fs.utimesSync(f, mtime, mtime);
};
function library() {
  const d = tmp();
  const old = new Date('2026-01-02T03:04:05Z');
  write(d, 'docs/Home.verso', 'title: Home\n', old);
  write(d, 'docs/Notes.verso', 'title: Notes\n');
  write(d, 'media/pic.png', Buffer.alloc(3000, 7));
  write(d, 'trash/Old.verso', 'gone\n');
  write(d, 'history/Home/1-edit.verso', 'title: Hom\n');
  write(d, 'groups.json', '{"groups":["Work"],"docs":{}}');
  write(d, 'pins.json', '["Home"]');
  write(d, 'sync/device.key', 'KEY');
  write(d, 'sync/owner.json', '{"pid":1}');            // live state: not copied
  write(d, 'docs/Home.verso.123.tmp', 'half');          // half-written: not copied
  write(d, 'not-ours.txt', 'someone else’s file');      // not part of the library: not copied
  return d;
}

test('settings: remembered folder, back to standard, junk ignored', () => {
  const p = tmp();
  assert.strictEqual(lib.savedLibrary(p), null);
  lib.saveLibrary(p, '/media/usb/Notes');
  assert.strictEqual(lib.savedLibrary(p), '/media/usb/Notes');
  lib.saveLibrary(p, null);
  assert.strictEqual(lib.savedLibrary(p), null);
  fs.writeFileSync(path.join(p, 'library.json'), '{"dir":"relative/path"}');
  assert.strictEqual(lib.savedLibrary(p), null);
  fs.writeFileSync(path.join(p, 'library.json'), 'not json');
  assert.strictEqual(lib.savedLibrary(p), null);
});

test('refuses the same folder, nested folders, files and missing folders', () => {
  const cur = library(), other = tmp();
  assert.match(lib.checkTarget(cur, cur), /uses now/);
  fs.mkdirSync(path.join(cur, 'docs', 'inner'));
  assert.match(lib.checkTarget(cur, path.join(cur, 'docs', 'inner')), /inside your current library/);
  assert.match(lib.checkTarget(cur, path.dirname(cur)), /current library is inside/);
  assert.match(lib.checkTarget(cur, path.join(other, 'nope')), /does not exist/);
  write(other, 'f.txt', 'x');
  assert.match(lib.checkTarget(cur, path.join(other, 'f.txt')), /not a folder/);
  assert.match(lib.checkTarget(cur, 'relative'), /Pick a folder/);
  assert.strictEqual(lib.checkTarget(cur, other), '');
  // a link to the current library is the current library
  const link = path.join(other, 'link');
  fs.symlinkSync(cur, link);
  assert.match(lib.checkTarget(cur, link), /uses now/);
});

test('pagesIn tells a library from an empty folder', () => {
  assert.strictEqual(lib.pagesIn(library()), 2);
  assert.strictEqual(lib.pagesIn(tmp()), -1);
});

test('a move copies the whole library with its times, checks it, and leaves the old one alone', () => {
  const from = library(), to = tmp();
  const before = lib.listFiles(from);
  const r = lib.copyLibrary(from, to);
  assert.strictEqual(r.files, before.size);
  assert.deepStrictEqual([...lib.listFiles(to)], [...before]);
  assert.strictEqual(fs.readFileSync(path.join(to, 'docs/Home.verso'), 'utf8'), 'title: Home\n');
  assert.strictEqual(fs.statSync(path.join(to, 'docs/Home.verso')).mtime.toISOString(), '2026-01-02T03:04:05.000Z');
  assert.ok(fs.existsSync(path.join(to, 'sync/device.key')), 'Sync keeps its device');
  for (const gone of ['sync/owner.json', 'docs/Home.verso.123.tmp', 'not-ours.txt']) assert.ok(!fs.existsSync(path.join(to, gone)), gone);
  // the old folder is exactly as it was
  assert.deepStrictEqual([...lib.listFiles(from)], [...before]);
  assert.ok(fs.existsSync(path.join(from, 'not-ours.txt')) && fs.existsSync(path.join(from, 'sync/owner.json')));
});

test('a move never writes over Verso files already in the target', () => {
  const from = library(), to = tmp();
  write(to, 'media/keep.png', 'theirs');
  assert.throws(() => lib.copyLibrary(from, to), /already has Verso files in it \(media\)/);
  assert.deepStrictEqual(fs.readdirSync(to), ['media']);
  assert.strictEqual(fs.readFileSync(path.join(to, 'media/keep.png'), 'utf8'), 'theirs');
});

test('a failed move removes what it copied', () => {
  const from = library(), to = tmp();
  fs.chmodSync(path.join(from, 'history', 'Home', '1-edit.verso'), 0o000);   // unreadable: the copy fails part-way
  try {
    if (process.getuid && process.getuid() === 0) return;   // root reads it anyway
    assert.throws(() => lib.copyLibrary(from, to));
    assert.deepStrictEqual(fs.readdirSync(to), []);
    assert.ok(fs.existsSync(path.join(from, 'docs/Home.verso')));
  } finally { fs.chmodSync(path.join(from, 'history', 'Home', '1-edit.verso'), 0o644); }
});

test('usable: a folder Verso may write in', () => {
  const d = tmp();
  assert.strictEqual(lib.usable(d), '');
  write(d, 'f.txt', 'x');
  assert.match(lib.usable(path.join(d, 'f.txt')), /not a folder/);
  assert.match(lib.usable(path.join(d, 'gone')), /does not exist/);
  if (!(process.getuid && process.getuid() === 0)) {
    const ro = path.join(d, 'ro'); fs.mkdirSync(ro); fs.chmodSync(ro, 0o555);
    try { assert.match(lib.usable(ro), /not allowed to write/); } finally { fs.chmodSync(ro, 0o755); }
  }
});

test('after a move the old folder is set aside as a Sync device, and it can be put back', () => {
  const from = library(), to = tmp();
  lib.copyLibrary(from, to);
  const undo = lib.retireSync(from, new Date('2026-12-19T10:00:00Z'));
  assert.ok(!fs.existsSync(path.join(from, 'sync')), 'the old folder is no longer this device');
  assert.ok(fs.existsSync(path.join(from, 'sync-moved-2026-12-19-' + Date.parse('2026-12-19T10:00:00Z'), 'device.key')));
  assert.ok(fs.existsSync(path.join(to, 'sync', 'device.key')), 'the new folder is');
  assert.ok(fs.existsSync(path.join(from, 'docs', 'Home.verso')), 'pages stay as a backup');
  undo();
  assert.ok(fs.existsSync(path.join(from, 'sync', 'device.key')));
  assert.doesNotThrow(() => lib.retireSync(tmp())());   // no Sync: nothing to do
});

test('links inside a library are not followed out of it', () => {
  const from = library(), to = tmp(), outside = tmp();
  write(outside, 'secret.txt', 'private');
  fs.symlinkSync(outside, path.join(from, 'media', 'escape'));
  lib.copyLibrary(from, to);
  assert.ok(!fs.existsSync(path.join(to, 'media', 'escape')));
});

test('a docs folder alone is not a library; Verso’s own files or pages make one', () => {
  const project = tmp();
  write(project, 'docs/readme.md', '# not Verso');
  assert.strictEqual(lib.libraryIn(project), -1);
  assert.deepStrictEqual(lib.oursIn(project), ['docs']);       // so Change library folder refuses it
  const empty = tmp(); fs.mkdirSync(path.join(empty, 'docs'));
  assert.strictEqual(lib.libraryIn(empty), -1);
  assert.deepStrictEqual(lib.oursIn(empty), []);               // an empty docs/ holds nothing: a move may use it
  const made = tmp(); lib.makeLibrary(made);
  assert.strictEqual(lib.libraryIn(made), 0);                  // a new, empty library is still a library
  assert.strictEqual(lib.pagesIn(made), 0);
  assert.strictEqual(lib.libraryIn(library()), 2);
});

test('a move may go into a folder with an empty docs folder', () => {
  const from = library(), to = tmp();
  fs.mkdirSync(path.join(to, 'docs'));
  lib.copyLibrary(from, to);
  assert.strictEqual(lib.pagesIn(to), 2);
});

test('syncRunningIn: only a fresh owner.json counts', () => {
  const d = tmp();
  assert.strictEqual(lib.syncRunningIn(d), '');
  write(d, 'sync/owner.json', JSON.stringify({ token: 'x', app: 'web', ts: Date.now() }));
  assert.strictEqual(lib.syncRunningIn(d), 'web');
  write(d, 'sync/owner.json', JSON.stringify({ token: 'x', app: 'web', ts: Date.now() - 60000 }));
  assert.strictEqual(lib.syncRunningIn(d), '');               // left behind by an app that has quit
});

test('usable: a read-only folder inside the library is found too', { skip: !!(process.getuid && process.getuid() === 0) }, () => {
  const d = tmp(); lib.makeLibrary(d);
  const docs = path.join(d, 'docs');
  fs.chmodSync(docs, 0o555);
  try { assert.match(lib.usable(d), /docs folder inside it/); } finally { fs.chmodSync(docs, 0o755); }
});
