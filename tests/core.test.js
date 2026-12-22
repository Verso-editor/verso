'use strict';
// The core shared by the web app and the desktop app (core/): node --test tests/core.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { Store } = require('../core/store');
const { makeApi } = require('../core/api');
const { makeExtensions, readManifest } = require('../core/extensions');
const { writeZip, readZip } = require('../core/zipfile');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verso-core-'));
function client(dir) {
  const store = new Store(dir), api = makeApi(store);
  const call = (method, p, body = '', headers = {}) => {
    const h = { 'x-verso': '1', ...headers };
    const [route, qs = ''] = p.split('?');
    const r = api({ method, path: route, query: new URLSearchParams(qs), header: n => h[n] ?? null,
      body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
    return { status: r.status, data: r.type === 'application/json' ? JSON.parse(r.body) : r.body, r };
  };
  return { store, call };
}
const LOCKED = 'locked: verso 1\nThis page is locked with a password. Open it in Verso to read it.\ndata: eyJ2IjoxfQ==\n';

test('add-on manifests: only well-formed ones; sign-in is part of the web app and never in the desktop app', () => {
  const d = tmp();
  const mk = (name, m) => { fs.mkdirSync(path.join(d, name)); fs.writeFileSync(path.join(d, name, 'manifest.json'), JSON.stringify(m)); return readManifest(path.join(d, name)); };
  const face = [{ id: 'f', families: ['F'] }];
  assert.ok(mk('good', { id: 'good', kind: 'look', typefaces: face, editorCss: ['a.css'] }));
  assert.strictEqual(mk('wrongid', { id: 'other', kind: 'look', typefaces: face }), null);
  assert.strictEqual(mk('kind', { id: 'kind', kind: 'virus' }), null);
  assert.strictEqual(mk('noface', { id: 'noface', kind: 'look' }), null);
  for (const [n, f] of [['escape', '../x.js'], ['abs', '/etc/x.js'], ['html', 'x.html']]) assert.strictEqual(mk(n, { id: n, kind: 'tool', scripts: [f] }), null, n);
  fs.mkdirSync(path.join(d, 'broken')); fs.writeFileSync(path.join(d, 'broken', 'manifest.json'), '{nope');
  assert.strictEqual(readManifest(path.join(d, 'broken')), null);
  const lib = new Store(tmp()), catalog = path.join(__dirname, '..', 'extensions');
  const page = '<!-- verso:extensions --><!-- verso:extension-scripts -->';
  assert.ok(!makeExtensions(catalog, lib, 'web').catalog().signin);
  assert.match(makeExtensions(catalog, lib, 'web').indexHtml(page), /signin\/signin\.js/);
  assert.doesNotMatch(makeExtensions(catalog, lib, 'desktop').indexHtml(page), /signin/);
  assert.strictEqual(mk('webonly', { id: 'webonly', kind: 'tool', platforms: ['web'] }), null, 'readManifest is for the desktop unless told');
  assert.ok(makeExtensions(catalog, lib, 'web').loginHtml().includes('login.js'));
});

test('backups on disk: written and read one entry at a time, readable by Python, zip bombs refused', () => {
  const d = tmp(), f = path.join(d, 'b.zip'), big = Buffer.alloc(200000, 'a');
  fs.writeFileSync(path.join(d, 'pic.png'), Buffer.from([1, 2, 3]));
  writeZip(f, [{ name: 'docs/Ä page.verso', data: 'hello' }, { name: 'media/pic.png', file: path.join(d, 'pic.png'), compress: false }, { name: 'big.txt', data: big }]);
  const z = readZip(f);
  assert.deepStrictEqual(z.map(e => e.name), ['docs/Ä page.verso', 'media/pic.png', 'big.txt']);
  assert.strictEqual(z[0].read().toString(), 'hello');
  assert.ok(z[2].read().equals(big));
  z.close();
  const python = process.platform === 'win32' ? 'python' : 'python3';
  assert.strictEqual(execFileSync(python, ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(len(z.namelist()))', f]).toString().trim(), '3');
  assert.throws(() => readZip(f, { maxFile: 1000 }), /too large/);
  fs.writeFileSync(path.join(d, 'x.zip'), 'not a zip at all, not even close');
  assert.throws(() => readZip(path.join(d, 'x.zip')), /not a zip/);
});

test('locked pages: found by name only, left out of to-dos, links and replace; their pictures are never "surely unused"', () => {
  const d = tmp(), { call } = client(d);
  call('PUT', '/api/docs/Diary', LOCKED);
  call('PUT', '/api/docs/Open', 'title: Open\n\n[ ] task eyJ2\n');
  const docs = Object.fromEntries(call('GET', '/api/docs').data.map(x => [x.name, x]));
  assert.deepStrictEqual([docs.Diary.locked, docs.Open.locked], [true, false]);
  assert.deepStrictEqual(call('GET', '/api/search?q=diary').data.results.map(r => [r.name, r.lines.length]), [['Diary', 0]]);
  assert.deepStrictEqual(call('GET', '/api/search?q=eyJ2').data.results.map(r => r.name), ['Open'], 'the locked text is not searched');
  assert.deepStrictEqual(call('GET', '/api/todos').data.items.map(t => t.name), ['Open']);
  const r = call('POST', '/api/replace', { find: 'eyJ2', replace: 'x' }).data;
  assert.deepStrictEqual(r.pages.map(p => p.name), ['Open']);
  assert.strictEqual(fs.readFileSync(path.join(d, 'docs', 'Diary.verso'), 'utf8'), LOCKED, 'never touched');
  const pic = path.join(d, 'media', 'only-in-diary.png');
  fs.writeFileSync(pic, 'png');
  fs.utimesSync(pic, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  const f = call('GET', '/api/media/unused').data.files.find(x => x.name === 'only-in-diary.png');
  assert.ok(f && f.locked, 'offered, but marked: a locked page may use it');
});

test('History of a page can be cleared (after locking it)', () => {
  const d = tmp(), { call, store } = client(d);
  call('PUT', '/api/docs/P', 'one');
  call('PUT', '/api/docs/P', 'two', { 'x-snapshot': 'restore' });
  assert.ok(store.listVersions('P').length >= 1);
  assert.strictEqual(call('POST', '/api/history/clear', { name: 'P' }).status, 200);
  assert.strictEqual(store.listVersions('P').length, 0);
  assert.strictEqual(call('POST', '/api/history/clear', { name: '../docs' }).status, 400);
  assert.strictEqual(call('POST', '/api/history/clear', { name: 'Nope' }).status, 404);
});

test('core/serve.js answers only with its token, and stops when its stdin closes', async () => {
  const d = tmp(), token = 'k'.repeat(64);
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'core', 'serve.js'), '--data', d], { env: { ...process.env, VERSO_CORE_TOKEN: token }, stdio: ['pipe', 'pipe', 'inherit'] });
  const port = await new Promise((resolve, reject) => {
    child.stdout.once('data', b => resolve(JSON.parse(b.toString().split('\n')[0]).port));
    child.once('exit', c => reject(new Error('core exited ' + c)));
  });
  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers }, res => { let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve([res.statusCode, b, res.headers])); }).on('error', reject);
  });
  assert.strictEqual((await get('/api/docs'))[0], 403);
  assert.strictEqual((await get('/api/docs', { 'X-Verso-Core': 'k'.repeat(63) + 'x' }))[0], 403);
  assert.strictEqual((await get('/api/docs', { 'X-Verso-Core': token }))[0], 401, 'nobody signed in');
  assert.strictEqual((await get('/api/docs', { 'X-Verso-Core': token, 'X-Verso-User': 'u0123456789ab' }))[0], 401, 'not on the list');
  assert.strictEqual((await get('/', { 'X-Verso-Core': token }))[0], 401);
  const mine = { 'X-Verso-Core': token, 'X-Verso-User': 'owner' };
  const [st, body] = await get('/api/docs', mine);
  assert.deepStrictEqual([st, JSON.parse(body)], [200, []]);
  for (const bad of ['/static/../api/docs', '/static/%2e%2e/api/docs', '/static\\..\\api/docs']) assert.strictEqual((await get(bad, { 'X-Verso-Core': token }))[0], 400, bad);
  const [st2, html, h] = await get('/', mine);
  assert.ok(st2 === 200 && html.includes('<html') && h['content-security-policy'].includes("frame-ancestors 'none'"));
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.stdin.end();
  assert.strictEqual(await exited, 0);
});

test('shared pages: a secret link shows one page and only its pictures; renames keep it, deletes and locks end it', async () => {
  const d = tmp(), store = new Store(d), { makeApp } = require('../core/app'), { makeShares, TOKEN_RE } = require('../core/share');
  const Verso = require('../static/verso.js');
  const shares = makeShares(store, null, Verso);
  const app = makeApp({ store, api: makeApi(store), shares, staticDirs: [path.join(__dirname, '..', 'static')] });
  const call = (method, p, body = '') => app({ method, path: p, query: new URLSearchParams(), header: n => (n === 'x-verso' ? '1' : null), body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
  const json = r => JSON.parse(r.body);
  fs.writeFileSync(path.join(d, 'media', 'shown.png'), 'png');
  fs.writeFileSync(path.join(d, 'media', 'secret.png'), 'png');
  await call('PUT', '/api/docs/Plan', 'title: Plan\n\nHello <b>\n\nimage: shown.png\n');
  await call('PUT', '/api/docs/Diary', LOCKED);
  const made = json(await call('POST', '/api/shares', { action: 'create', name: 'Plan' }));
  assert.ok(TOKEN_RE.test(made.token));
  assert.strictEqual(json(await call('POST', '/api/shares', { action: 'create', name: 'Plan' })).token, made.token, 'one link per page');
  assert.strictEqual((await call('POST', '/api/shares', { action: 'create', name: 'Diary' })).status, 400, 'locked pages are not shared');
  assert.strictEqual((await call('POST', '/api/shares', { action: 'create', name: '../x' })).status, 400);
  const page = await call('GET', '/s/' + made.token);
  assert.strictEqual(page.status, 200);
  assert.ok(page.headers['Content-Security-Policy'].startsWith('sandbox '), 'the page runs in an origin of its own');
  assert.ok(page.headers['X-Robots-Tag'].includes('noindex') && page.headers['Referrer-Policy'] === 'no-referrer');
  assert.ok(page.body.includes('Hello &lt;b&gt;') && page.body.includes(`/s/${made.token}/media/shown.png`));
  assert.ok(!/url\("\/[^"]+\.woff2"\)/.test(page.body), 'fonts are inside the page');
  assert.strictEqual((await call('GET', `/s/${made.token}/media/shown.png`)).status, 200);
  assert.strictEqual((await call('GET', `/s/${made.token}/media/secret.png`)).status, 404, 'only pictures the page shows');
  assert.strictEqual((await call('GET', `/s/${made.token}/media/..%2Fdocs%2FPlan.verso`)).status, 404);
  assert.strictEqual((await call('GET', '/s/' + 'A'.repeat(32))).status, 404);
  assert.strictEqual((await call('GET', '/s/short')).status, 404);
  // rename keeps the link
  assert.strictEqual((await call('POST', '/api/rename', { from: 'Plan', to: 'Plan 2' })).status, 200);
  assert.deepStrictEqual(json(await call('GET', '/api/shares')).shares.map(s => s.name), ['Plan 2']);
  assert.strictEqual((await call('GET', '/s/' + made.token)).status, 200);
  // a page locked behind the app's back (Sync) is not shown; locking it in the app ends the link
  fs.writeFileSync(path.join(d, 'docs', 'Plan 2.verso'), LOCKED);
  assert.strictEqual((await call('GET', '/s/' + made.token)).status, 404);
  fs.writeFileSync(path.join(d, 'docs', 'Plan 2.verso'), 'back');
  assert.strictEqual((await call('GET', '/s/' + made.token)).status, 200);
  assert.strictEqual((await call('PUT', '/api/docs/Plan 2', LOCKED)).status, 200);
  assert.deepStrictEqual(json(await call('GET', '/api/shares')).shares, []);
  await call('PUT', '/api/docs/Plan 2', 'back');
  assert.strictEqual((await call('GET', '/s/' + made.token)).status, 404, 'unlocking does not bring the old link back');
  // delete ends it: a new page with the old name is not shared by the old link
  assert.strictEqual((await call('DELETE', '/api/docs/Plan 2')).status, 200);
  await call('PUT', '/api/docs/Plan 2', 'new page');
  assert.strictEqual((await call('GET', '/s/' + made.token)).status, 404);
  // a page deleted behind the app's back (Sync) loses its link too
  const t2 = json(await call('POST', '/api/shares', { action: 'create', name: 'Plan 2' })).token;
  fs.unlinkSync(path.join(d, 'docs', 'Plan 2.verso'));
  assert.deepStrictEqual(json(await call('GET', '/api/shares')).shares, []);
  fs.writeFileSync(path.join(d, 'docs', 'Plan 2.verso'), 'someone else');
  assert.strictEqual((await call('GET', '/s/' + t2)).status, 404);
  const t3 = json(await call('POST', '/api/shares', { action: 'create', name: 'Plan 2' })).token;
  assert.notStrictEqual(t3, t2);
  assert.strictEqual((await call('POST', '/api/shares', { action: 'remove', token: t3 })).status, 200);
  assert.strictEqual((await call('GET', '/s/' + t3)).status, 404);
});

test('phone version: the home-screen manifest and icons are served, and the desktop app ships every file index.html loads', async () => {
  const d = tmp(), store = new Store(d), { makeApp } = require('../core/app');
  const staticDir = path.join(__dirname, '..', 'static');
  const app = makeApp({ store, api: makeApi(store), staticDirs: [staticDir] });
  const get = p => app({ method: 'GET', path: p, query: new URLSearchParams(), header: () => null, body: Buffer.alloc(0) });
  const r = await get('/static/manifest.webmanifest');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['Content-Type'], 'application/manifest+json');
  const man = JSON.parse(fs.readFileSync(path.join(staticDir, 'manifest.webmanifest'), 'utf8'));
  assert.strictEqual(man.display, 'standalone');
  assert.strictEqual(man.start_url, '/');
  for (const size of ['192x192', '512x512']) assert.ok(man.icons.some(i => i.sizes === size && i.type === 'image/png'), 'Android needs a ' + size + ' PNG');
  assert.ok(man.icons.some(i => i.purpose === 'maskable'));
  for (const icon of man.icons) assert.strictEqual((await get(icon.src)).status, 200, icon.src);
  // index.html: the phone files are linked, and the desktop copies (install.sh, package.json) list every /static/ file it loads
  const html = fs.readFileSync(path.join(staticDir, 'index.html'), 'utf8');
  for (const f of ['manifest.webmanifest', 'apple-touch-icon.png', 'mobile.css', 'mobile.js']) assert.ok(html.includes('/static/' + f), f);
  const install = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'install.sh'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8'));
  const shared = pkg.build.files.find(f => f.from === '../static').filter;
  for (const f of new Set(html.match(/\/static\/[^"]+/g).map(s => s.slice(8)))) {
    const top = f.split('/')[0];
    assert.ok(new RegExp(`[ (]${top.replace('.', '\\.')}[ )"]`).test(install), 'install.sh copies ' + f);
    assert.ok(shared.includes(top) || shared.includes(top + '/**'), 'package.json build.files has ' + f);
  }
});
