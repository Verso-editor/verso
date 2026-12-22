'use strict';
// The storage + API port (same rules as server.py), the verso:// handler and the website export.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../../core/store');
const { makeApi } = require('../../core/api');
const { makeHandler } = require('../protocol');
const { exportSite } = require('../site');

const STATIC = path.join(__dirname, '..', '..', 'static');
const Verso = require(path.join(STATIC, 'verso.js'));
let dir, store, api;

function call(method, p, { body = '', headers = {}, query = '' } = {}) {
  const h = Object.fromEntries(Object.entries({ 'x-verso': '1', ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
  const r = api({ method, path: p, query: new URLSearchParams(query), header: n => h[n] ?? null, body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
  let data = r.body;
  if (r.type === 'application/json') data = JSON.parse(r.body);
  else if (Buffer.isBuffer(data)) data = data.toString('utf8');
  return { status: r.status, data, headers: r.headers || {} };
}
const put = (n, text, headers = {}) => call('PUT', '/api/docs/' + n, { body: text, headers });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-api-'));
  store = new Store(dir);
  api = makeApi(store);
});

test('pages: create, read, list, version checks (409) and the X-Verso guard', () => {
  assert.strictEqual(put('A', 'one', { 'x-base-version': '0' }).status, 200);
  const r = call('GET', '/api/docs/A');
  assert.strictEqual(r.data, 'one');
  const v = r.headers['X-Version'];
  assert.match(v, /^\d+$/);
  assert.strictEqual(put('A', 'two', { 'x-base-version': v }).status, 200);
  const stale = put('A', 'three', { 'x-base-version': v });
  assert.strictEqual(stale.status, 409);
  assert.ok(stale.data.kept, 'the refused text is kept as a conflict version');
  assert.strictEqual(call('GET', '/api/docs/A').data, 'two');
  assert.strictEqual(call('PUT', '/api/docs/B', { body: 'x', headers: { 'x-verso': null } }).status, 403);
  assert.strictEqual(put('../evil', 'x').status, 400);
  assert.deepStrictEqual(call('GET', '/api/docs').data.map(d => d.name), ['A']);
});

test('history keeps the old text before a forced snapshot; restore reads it back', () => {
  put('A', 'first');
  put('A', 'second', { 'x-snapshot': 'restore' });
  const versions = call('GET', '/api/history/A').data.versions;
  assert.strictEqual(versions.length, 1);
  assert.strictEqual(versions[0].reason, 'restore');
  assert.strictEqual(call('GET', `/api/history/A/${versions[0].id}`).data, 'first');
});

test('rename moves the page, its folder and its history', () => {
  put('A', 'x');
  put('A', 'y', { 'x-snapshot': 'restore' });
  call('POST', '/api/move', { body: { names: ['A'], group: 'Work' } });
  assert.strictEqual(call('POST', '/api/rename', { body: { from: 'A', to: 'B' } }).status, 200);
  assert.strictEqual(call('GET', '/api/docs').data[0].group, 'Work');
  assert.strictEqual(call('GET', '/api/history/B').data.versions.length, 1);
  put('C', 'z');
  assert.strictEqual(call('POST', '/api/rename', { body: { from: 'B', to: 'C' } }).status, 409);
});

test('a case-only rename keeps the history (Windows and macOS disks ignore case)', () => {
  put('notes', 'x');
  put('notes', 'y', { 'x-snapshot': 'restore' });
  assert.strictEqual(call('POST', '/api/rename', { body: { from: 'notes', to: 'Notes' } }).status, 200);
  assert.strictEqual(call('GET', '/api/history/Notes').data.versions.length, 1);
  assert.strictEqual(call('GET', '/api/docs/Notes').data, 'y');
});

test('names Windows keeps for devices are refused', () => {
  for (const bad of ['con', 'CON', 'Nul', 'aux.txt', 'com1', 'LPT9', 'prn.notes']) assert.strictEqual(put(bad, 'x').status, 400, bad);
  for (const ok of ['Console', 'contact', 'com10', 'auxiliary']) assert.strictEqual(put(ok, 'x').status, 200, ok);
});

test('delete goes to the bin and restores into its folder', () => {
  put('A', 'x');
  call('POST', '/api/move', { body: { names: ['A'], group: 'Work' } });
  assert.strictEqual(call('DELETE', '/api/docs/A').status, 200);
  const items = call('GET', '/api/trash').data.items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].group, 'Work');
  const r = call('POST', '/api/trash', { body: { action: 'restore', ids: [items[0].id] } });
  assert.deepStrictEqual(r.data.restored, [{ kind: 'page', name: 'A', group: 'Work' }]);
});

test('search, backlinks, graph and replace across pages', () => {
  put('Home', 'see [[Garden]] and [[Nowhere]]\ntomatoes');
  put('Garden', 'tomatoes and [[Home|back]]');
  assert.deepStrictEqual(call('GET', '/api/search', { query: 'q=tomatoes' }).data.results.map(r => r.name).sort(), ['Garden', 'Home']);
  assert.deepStrictEqual(call('GET', '/api/backlinks/Home').data.links.map(l => l.name), ['Garden']);
  const g = call('GET', '/api/graph').data;
  assert.strictEqual(g.edges.length, 3);
  assert.deepStrictEqual(g.missing, ['Nowhere']);
  const r = call('POST', '/api/replace', { body: { find: 'tomatoes', replace: 'beans' } });
  assert.strictEqual(r.data.total, 2);
  assert.match(call('GET', '/api/docs/Garden').data, /^beans/);
});

test('versions match what Python reports for the same file (mtime in ns)', () => {
  put('A', 'x');
  const f = store.docPath('A');
  // Windows has no real python3 (only a Microsoft Store stub): use python there.
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const py = require('child_process').execFileSync(python, ['-c', 'import os,sys;print(os.stat(sys.argv[1]).st_mtime_ns)', f]).toString().trim();
  assert.strictEqual(store.versionOf(f), py);
});

test('verso:// serves the editor with the desktop layer, media with a locked CSP, nothing outside', async () => {
  fs.writeFileSync(store.p('media', 'pic.png'), 'png');
  const h = makeHandler({ staticDirs: [path.join(__dirname, '..', 'renderer'), STATIC], api, store });
  const get = u => h(new Request('verso://app' + u));
  const index = await get('/');
  assert.strictEqual(index.status, 200);
  const html = await index.text();
  assert.ok(html.indexOf('/static/app.js') < html.indexOf('/static/desktop.js'), 'desktop layer loads after the editor');
  assert.match(index.headers.get('content-security-policy'), /script-src 'self'/);
  const media = await get('/media/pic.png');
  assert.match(media.headers.get('content-security-policy'), /^sandbox/);
  for (const bad of ['/static/../package.json', '/static/..%2F..%2Fdesktop%2Fpackage.json', '/media/..%2Fgroups.json', '/media/%00x']) {
    assert.strictEqual((await get(bad)).status, 404, bad);
  }
  assert.strictEqual((await h(new Request('verso://other/'))).status, 404);
  assert.strictEqual((await get('/static/desktop.css')).status, 200);
});

test('website export: one file per page, working links, used media, contents page', () => {
  put('Recipes', 'title: Recipes\n\n[[Bread]] and [[Elsewhere]]\n\nimage: loaf.png\n');
  put('Bread', 'title: Bread\n\n[[Recipes]]\n');
  fs.writeFileSync(store.p('media', 'loaf.png'), 'png');
  fs.writeFileSync(store.p('media', 'unused.png'), 'png');
  const out = path.join(dir, 'site');
  const r = exportSite({ store, Verso, staticDir: STATIC, outDir: out, names: ['Recipes', 'Bread'], title: 'Food', theme: 'notebook', types: {} });
  assert.strictEqual(r.pages, 2);
  assert.deepStrictEqual(fs.readdirSync(out).filter(f => f.endsWith('.html')).sort(), ['bread.html', 'index.html', 'recipes.html']);
  const recipes = fs.readFileSync(path.join(out, 'recipes.html'), 'utf8');
  assert.match(recipes, /href="bread\.html"/);
  assert.match(recipes, /href="index\.html"/, 'a link to a page outside the export goes to the index');
  assert.deepStrictEqual(fs.readdirSync(path.join(out, 'media')), ['loaf.png']);
  assert.match(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), /href="recipes\.html"/);
  if (r.fonts) assert.ok(fs.readdirSync(path.join(out, 'fonts')).every(f => f.endsWith('.woff2')));
});

test('a library from before the rename (*.plume) is renamed to *.verso on open', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-legacy-'));
  for (const [rel, text] of [['docs/Old.plume', 'title: Old'], ['trash/Gone (20261201-101010).plume', 'x'],
    ['history/Old/123-auto.plume', 'v1']]) {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), text);
  }
  const s = new Store(d);
  assert.deepEqual(s.liveNames(), ['Old']);
  assert.equal(s.read('Old'), 'title: Old');
  assert.ok(fs.existsSync(path.join(d, 'trash', 'Gone (20261201-101010).verso')));
  assert.ok(fs.existsSync(path.join(d, 'history', 'Old', '123-auto.verso')));
  assert.ok(!fs.existsSync(path.join(d, 'docs', 'Old.plume')));
  fs.rmSync(d, { recursive: true, force: true });
});

test('nested folders: paths, parents, moving a folder with its contents, removing moves things up (as server.py)', () => {
  for (const n of ['N1', 'N2', 'N3']) put(n, 'x');
  const post = (p, body) => call('POST', p, { body });
  const docs = () => Object.fromEntries(call('GET', '/api/docs').data.map(d => [d.name, d.group]));
  const groups = () => call('GET', '/api/groups').data.groups;
  post('/api/groups', { action: 'create', name: 'Nest' });
  assert.strictEqual(post('/api/move', { names: ['N1'], group: 'nest/Inner/Deep' }).data.group, 'Nest/Inner/Deep');
  assert.deepStrictEqual(groups(), ['Nest', 'Nest/Inner', 'Nest/Inner/Deep']);
  post('/api/move', { names: ['N2'], group: 'Nest/Inner' });
  post('/api/groups', { action: 'create', name: 'Other' });
  assert.strictEqual(post('/api/groups', { action: 'rename', name: 'Nest/Inner', to: 'other/Inner' }).status, 200);
  assert.deepStrictEqual([docs().N1, docs().N2], ['Other/Inner/Deep', 'Other/Inner']);
  assert.strictEqual(post('/api/groups', { action: 'rename', name: 'Other', to: 'Other/Inner/Other' }).status, 400);
  post('/api/groups', { action: 'create', name: 'Other/Taken' });
  assert.strictEqual(post('/api/groups', { action: 'rename', name: 'Other/Inner', to: 'Other/taken' }).status, 409);
  assert.strictEqual(post('/api/groups', { action: 'create', name: Array(9).fill('D').join('/') }).status, 400);
  assert.strictEqual(post('/api/groups', { action: 'rename', name: 'Other', to: Array(7).fill('E').join('/') }).status, 400);
  assert.strictEqual(post('/api/move', { names: ['N3'], group: 'A//B' }).status, 400);
  assert.strictEqual(post('/api/groups', { action: 'rename', name: 'Other/Inner', to: 'Inner' }).status, 200);
  assert.strictEqual(docs().N1, 'Inner/Deep');
  const r = post('/api/groups', { action: 'delete', name: 'Inner' });
  assert.deepStrictEqual([r.status, r.data.group], [200, '']);
  assert.deepStrictEqual([docs().N1, docs().N2], ['Deep', '']);
  post('/api/move', { names: ['N3'], group: 'Other/Taken/Sub' });
  post('/api/move', { names: ['N2'], group: 'Other/Taken' });
  post('/api/groups', { action: 'delete', name: 'Other/Taken' });
  assert.deepStrictEqual([docs().N3, docs().N2], ['Other/Sub', 'Other']);
  call('DELETE', '/api/docs/N3');
  post('/api/groups', { action: 'delete', name: 'Other/Sub' });
  post('/api/groups', { action: 'delete', name: 'Other' });
  const item = call('GET', '/api/trash').data.items.find(i => i.name === 'N3');
  assert.strictEqual(post('/api/trash', { action: 'restore', ids: [item.id] }).status, 200);
  assert.strictEqual(docs().N3, 'Other/Sub');
  assert.ok(groups().includes('Other'));
});

test('an extension this version does not have (Sign in, once one) is not offered, and its entry in the list is left alone', () => {
  const { makeExtensions } = require('../../core/extensions');
  const ext = makeExtensions(path.join(__dirname, '..', '..', 'extensions'), store);
  const ids = ext.list().map(x => x.id);
  assert.ok(ids.includes('manuscript') && ids.includes('ai'));
  assert.ok(!ids.includes('signin'));
  fs.writeFileSync(path.join(dir, 'extensions.json'), JSON.stringify({ installed: { signin: { version: '1.0.0' } } }));
  const r = makeApi(store, ext)({ method: 'POST', path: '/api/extensions', query: new URLSearchParams(), header: n => (n === 'x-verso' ? '1' : null),
    body: Buffer.from(JSON.stringify({ action: 'install', id: 'manuscript' })) });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'extensions.json'), 'utf8')).installed).sort(), ['manuscript', 'signin']);
  assert.strictEqual(ext.isInstalled('signin'), true);
  assert.ok(!ext.installed().some(m => m.id === 'signin'));      // never loaded into the desktop editor
});

test('pins, tags, to-dos and backup/restore (as server.py; a server-made backup restores here too)', () => {
  put('Alpha', 'title: A\ntags: work, lab\n\n[ ] one\n```\n[ ] not\n```\n');
  put('Beta', 'two');
  assert.strictEqual(call('POST', '/api/pin', { body: { names: ['Alpha'], pinned: true } }).status, 200);
  const docs = Object.fromEntries(call('GET', '/api/docs').data.map(d => [d.name, d]));
  assert.deepStrictEqual([docs.Alpha.tags, docs.Alpha.pinned, docs.Beta.pinned], [['work', 'lab'], true, false]);
  assert.deepStrictEqual(call('GET', '/api/todos').data.items.map(t => [t.name, t.line, t.text]), [['Alpha', 4, 'one']]);
  call('POST', '/api/rename', { body: { from: 'Alpha', to: 'Alpha 2' } });
  assert.ok(call('GET', '/api/docs').data.find(d => d.name === 'Alpha 2').pinned);
  fs.writeFileSync(path.join(dir, 'media', 'p.png'), 'png');
  const r = api({ method: 'POST', path: '/api/backup', query: new URLSearchParams(), header: n => ({ 'x-verso': '1' })[n] ?? null, body: Buffer.from('{}') });
  assert.strictEqual(r.type, 'application/zip');
  const zipBytes = fs.readFileSync(r.file);         // made on disk (a library with videos can be GBs)
  fs.rmSync(r.file);
  // restore into an empty library
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-api-'));
  const api2 = makeApi(new Store(dir2));
  const res = api2({ method: 'POST', path: '/api/backup/restore', query: new URLSearchParams(), header: n => ({ 'x-verso': '1' })[n] ?? null, body: zipBytes });
  const out = JSON.parse(res.body);
  assert.deepStrictEqual([res.status, out.added.sort(), out.media], [200, ['Alpha 2', 'Beta'], 1]);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir2, 'pins.json'), 'utf8')).pinned.includes('Alpha 2'));
  // Python's zipfile reads the desktop's backup, and a Python-made (deflated) backup restores here
  const zipFile = path.join(dir2, 'b.zip');
  fs.writeFileSync(zipFile, zipBytes);
  const python = process.platform === 'win32' ? 'python' : 'python3';   // no real python3 on Windows
  const py = require('child_process').execFileSync(python, ['-c', `
import sys, zipfile, io
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
out = io.BytesIO()
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as w:
    w.writestr("verso-backup.json", "{}"); w.writestr("docs/From py.verso", "hello " * 50)
    w.writestr("docs/beta.verso", "other text")         # "Beta" in another case: the same page
sys.stdout.buffer.write(out.getvalue())`, zipFile]);
  const res2 = JSON.parse(api2({ method: 'POST', path: '/api/backup/restore', query: new URLSearchParams(), header: n => ({ 'x-verso': '1' })[n] ?? null, body: py }).body);
  assert.deepStrictEqual([res2.added, res2.kept], [['From py'], ['Beta']]);
  // list the folder rather than ask for the file: on Windows and macOS, beta.verso "exists" as Beta.verso
  assert.ok(!fs.readdirSync(path.join(dir2, 'docs')).includes('beta.verso'));
  // page history comes back too (backup made with "Page history" ticked)
  put('Beta', 'two v2', { 'x-snapshot': 'restore' });
  const ids = call('GET', '/api/history/Beta').data.versions.map(v => v.id);
  assert.ok(ids.length >= 1);
  const hb = api({ method: 'POST', path: '/api/backup', query: new URLSearchParams(), header: n => ({ 'x-verso': '1' })[n] ?? null, body: Buffer.from('{"history":true}') });
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-api-'));
  const api3 = makeApi(new Store(dir3));
  const res3 = JSON.parse(api3({ method: 'POST', path: '/api/backup/restore', query: new URLSearchParams(), header: n => ({ 'x-verso': '1' })[n] ?? null, body: fs.readFileSync(hb.file) }).body);
  assert.deepStrictEqual([res3.history, res3.skipped], [ids.length, []]);
  assert.deepStrictEqual(new Store(dir3).listVersions('Beta').map(v => v.id), ids);
});
