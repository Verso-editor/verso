'use strict';
// Verso sync: a real relay on this machine and real agents on two (or three) temporary libraries.
// Run: node --test tests/sync.test.js
process.env.VERSO_SYNC_SCAN_MS = '250';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createRelay } = require('../sync/relay');
const { Agent, relayBase } = require('../sync/agent');
const E = require('../sync/engine');
const I = require('../sync/identity');
const ws = require('../sync/ws');
const { Store, MAX_VERSIONS } = require('../core/store');
const { makeApi } = require('../core/api');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verso-sync-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for: ' + what);
    await sleep(50);
  }
}
const page = (dir, name) => { try { return fs.readFileSync(path.join(dir, 'docs', name + '.verso'), 'utf8'); } catch { return null; } };
const put = (dir, name, text) => fs.writeFileSync(path.join(dir, 'docs', name + '.verso'), text);
const history = (dir, name) => { try { return fs.readdirSync(path.join(dir, 'history', name)); } catch { return []; } };
const binNames = dir => new Store(dir).trashItems().map(x => x.name);

let relay, url;
const agents = [];
async function agent(name) {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sync', 'config.json'), JSON.stringify({ name, relay: url }));
  const a = new Agent(dir, 'desktop');
  if (process.env.SYNC_DEBUG) { const n = a.note.bind(a); a.note = (t, k) => { console.log(`[${name}] ${k || ''} ${t}`); n(t, k); }; }
  agents.push(a);
  await a.start();
  await until(() => a.relay.state === 'online', name + ' online');
  return a;
}
async function pairUp(a, b) {
  const { code } = await a.call('invite');
  assert.match(code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
  await b.call('join', { code: code.toLowerCase().replace(/-/g, ' ') });   // typed sloppily on purpose
  await until(() => a.device(b.identity.id) && b.device(a.identity.id), 'paired');
  await until(() => a.links.size && b.links.size, 'linked');
}
/** Pair and share everything both ways, as every pair did before there was a choice. */
async function pairAll(a, b) {
  await pairUp(a, b);
  await a.call('choose', { id: b.identity.id, pick: { every: true } });
  await b.call('choose', { id: a.identity.id, pick: { every: true } });
}

test.before(async () => {
  relay = createRelay({ owners: [], maxPerIp: 500 });      // (every library of this file is online until the end)
  await new Promise(r => relay.listen(0, '127.0.0.1', r));
  url = `ws://127.0.0.1:${relay.address().port}`;
});
test.after(() => { agents.forEach(a => a.stop()); relay.close(); });

test('identity: stable ID, certificate matches the key', () => {
  const d = tmp();
  const a = I.loadIdentity(d), b = I.loadIdentity(d);
  assert.strictEqual(a.id, b.id);
  assert.ok(I.isDeviceId(a.id));
  assert.strictEqual(I.deviceId(new crypto.X509Certificate(a.cert).publicKey), a.id);
  assert.strictEqual((fs.statSync(path.join(d, 'device.key')).mode & 0o777), 0o600);
  assert.strictEqual(I.cleanCode('abcde-fgh io l'), 'ABCDEFGH101');
});

test('relay address: wss only (ws:// just for this computer)', () => {
  assert.strictEqual(relayBase('wss://relay.example.org/v1/'), 'wss://relay.example.org');
  assert.strictEqual(relayBase('ws://127.0.0.1:9/'), 'ws://127.0.0.1:9');
  assert.throws(() => relayBase('ws://relay.example.org'));
  assert.throws(() => relayBase('https://relay.example.org'));
  assert.throws(() => relayBase('wss://user:pw@relay.example.org'));
});

test('engine: version vectors, winner, merging', () => {
  assert.strictEqual(E.compare({ a: 2 }, { a: 1 }), 'newer');
  assert.strictEqual(E.compare({ a: 1 }, { a: 1, b: 1 }), 'older');
  assert.strictEqual(E.compare({ a: 2 }, { a: 1, b: 1 }), 'conflict');
  assert.strictEqual(E.compare({}, {}), 'equal');
  const x = { d: false, t: 5, h: 'a' }, y = { d: false, t: 9, h: 'b' }, z = { d: true, t: 99, h: null };
  assert.strictEqual(E.winner(x, y), y);
  assert.strictEqual(E.winner(y, z), y, 'an edit beats a delete');
  const m1 = E.mergeMeta('groups.json', Buffer.from('{"groups":["A"],"docs":{"p":"A"}}'), Buffer.from('{"groups":["B"],"docs":{"p":"B","q":"B"}}'));
  assert.deepStrictEqual(JSON.parse(m1), { groups: ['A', 'B'], docs: { p: 'A', q: 'B' } });
  assert.ok(!E.validMeta('groups.json', Buffer.from('{"groups":"x"}')));
  assert.ok(!E.cleanEntry({ h: 'zz', v: {} }));
  assert.ok(!E.cleanEntry({ h: 'a'.repeat(64), v: { 'not-an-id': 1 } }));
});

test('engine: refuses keys and content that are not a page, folders or pins', () => {
  const d = tmp(), store = new Store(d);
  const lib = new E.Library(store, I.loadIdentity(path.join(d, 'sync')).id, { validName: Store.validName });
  for (const k of ['../x.verso', 'docs/../../x.verso', 'docs/a/b.verso', 'docs/con.verso', 'auth.json', 'sync/config.json', 'extensions.json', 'docs/.verso']) {
    assert.ok(!lib.validKey(k), k);
  }
  const data = Buffer.from([0xff, 0xfe]);
  const e = { h: E.sha(data), v: { ['A'.repeat(16)]: 1 }, t: 1, d: false };
  assert.strictEqual(lib.receive('docs/x.verso', e), 'get');
  assert.strictEqual(lib.applyData('docs/x.verso', e, data), false, 'not UTF-8');
  assert.strictEqual(lib.applyData('docs/x.verso', { ...e, h: E.sha(Buffer.from('other')) }, Buffer.from('hi')), false, 'hash mismatch');
  assert.strictEqual(page(d, 'x'), null);
});

test('the Bin list from another device: one odd entry does not block it, and a bad name is never used', () => {
  const ok = j => E.validMeta('trash/index.json', Buffer.from(JSON.stringify(j)), Store.validName);
  assert.ok(ok({ 'Note (20261219-101500).verso': { name: 'Note', group: 'Work', deleted: 1 }, 'media/cat (2).png': { name: 'cat.png' } }));
  assert.ok(ok({ 'media/con.png': { name: 'con.png' }, 'Note (20261219-101500).verso': { name: 'Note' } }), 'an upload called con.png');
  for (const bad of [{ 'media/x.png': 5 }, { 'media/x.png': [] }, { 'media/x.png': { name: 5 } }, { 'x (20261219-101500).verso': { group: {} } }, { 'media/x.png': { deleted: 'now' } }, [], 'x']) assert.ok(!ok(bad), JSON.stringify(bad));
  assert.ok(!E.validMeta('trash/index.json', Buffer.from('{nope'), Store.validName));
  // names that are paths or not uploads: the Bin falls back to the file's own name, a page restores as "Restored page"
  const d = tmp(), st = new Store(d);
  fs.writeFileSync(path.join(d, 'trash', 'media', 'x.png'), 'x');
  fs.writeFileSync(path.join(d, 'trash', 'Note (20261219-101500).verso'), 'text');
  fs.writeFileSync(path.join(d, 'trash', 'index.json'), JSON.stringify({ 'media/x.png': { name: '../../evil.png' }, 'Note (20261219-101500).verso': { name: '../Note', group: '../x' } }));
  assert.strictEqual(st.trashItems().find(i => i.kind === 'file').name, 'x.png');
  const api = makeApi(st);
  const r = api({ method: 'POST', path: '/api/trash', header: n => (n === 'x-verso' ? '1' : null), body: Buffer.from(JSON.stringify({ action: 'restore', ids: ['Note (20261219-101500).verso'] })) });
  assert.strictEqual(JSON.parse(r.body).restored[0].name, 'Restored page');
  assert.ok(!fs.existsSync(path.join(d, 'Note.verso')) && !fs.existsSync(path.join(d, 'x')));
});

test('a Bin item or History version that differs on two devices: both are kept', () => {
  const d = tmp(), store = new Store(d), other = 'ABCDEFGHJKMNPQRS';
  const lib = new E.Library(store, I.loadIdentity(path.join(d, 'sync')).id, { validName: Store.validName });
  const cases = [
    ['trash/media/image.png', 'trash/media/image (2).png'],
    ['trash/Plan (20261219-101500).verso', 'trash/Plan (20261219-101500-2).verso'],
    ['history/Plan/1766140000000000000-auto.verso', 'history/Plan/1766140000000000001-auto.verso'],
  ];
  for (const [key, twin] of cases) {
    fs.mkdirSync(path.dirname(path.join(d, key)), { recursive: true });
    fs.writeFileSync(path.join(d, key), 'mine ' + key);
    lib.refresh(key);
    const data = Buffer.from('theirs ' + key);
    // later on the other device: theirs wins the name, mine is kept beside it
    assert.ok(lib.applyData(key, { h: E.sha(data), v: { [other]: 1 }, t: Date.now() + 60000, d: false, by: other }, data), key);
    assert.strictEqual(fs.readFileSync(path.join(d, key), 'utf8'), 'theirs ' + key);
    assert.strictEqual(fs.readFileSync(path.join(d, twin), 'utf8'), 'mine ' + key, twin);
  }
});

test('a page restored from the Bin on another device is not called "deleted for good" here', () => {
  const d = tmp(), store = new Store(d), other = 'ABCDEFGHJKMNPQRS';
  const lib = new E.Library(store, I.loadIdentity(path.join(d, 'sync')).id, { validName: Store.validName });
  const bin = 'trash/Plan (20261219-101500).verso';
  fs.writeFileSync(path.join(d, bin), 'the plan');
  fs.writeFileSync(path.join(d, 'docs', 'Plan.verso'), 'the plan');       // the restored copy, already here
  lib.refresh(bin); lib.refresh('docs/Plan.verso');
  lib.applyDelete(bin, { v: { [other]: 5 }, t: Date.now(), by: other });
  assert.ok(!fs.existsSync(path.join(d, bin)));
  assert.strictEqual(lib.takeTally().binGone, undefined);
  fs.writeFileSync(path.join(d, 'trash', 'Old (20261219-101500).verso'), 'old');   // a real "delete forever" is still counted
  lib.refresh('trash/Old (20261219-101500).verso');
  lib.applyDelete('trash/Old (20261219-101500).verso', { v: { [other]: 6 }, t: Date.now(), by: other });
  assert.strictEqual(lib.takeTally().binGone, 1);
});

test('a picture binned under a clashing name is restored under its real name', () => {
  const d = tmp(), store = new Store(d);
  const lib = new E.Library(store, I.loadIdentity(path.join(d, 'sync')).id, { validName: Store.validName });
  fs.writeFileSync(path.join(d, 'trash', 'media', 'foo.png'), 'older foo');
  fs.writeFileSync(path.join(d, 'media', 'foo.png'), 'newer foo');
  // an entry whose Bin file is still on its way from the other device stays in the list
  fs.writeFileSync(path.join(d, 'trash', 'index.json'), JSON.stringify({ 'media/bar (2).png': { name: 'bar.png' } }));
  lib.binMedia('media/foo.png', null);
  assert.ok(store.loadTrashIndex()['media/bar (2).png'], 'kept the entry of a file not here yet');
  const it = store.trashItems().find(i => i.id === 'media/foo (2).png');
  assert.ok(it && it.name === 'foo.png', JSON.stringify(store.trashItems()));
  fs.writeFileSync(path.join(d, 'media', 'foo.png'), 'older foo');      // the same picture again: no third copy
  lib.binMedia('media/foo.png', null);
  assert.strictEqual(fs.readdirSync(path.join(d, 'trash', 'media')).length, 2);
  assert.ok(!fs.existsSync(path.join(d, 'media', 'foo.png')));
});

test('relay: a wrong signature is refused', async () => {
  const sock = await ws.connect(url + '/v1');
  const closed = new Promise(r => sock.on('close', r));
  sock.on('message', t => {
    const m = JSON.parse(t);
    if (m.op === 'challenge') {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const sig = crypto.sign(null, Buffer.from('something else'), privateKey);
      sock.sendJson({ op: 'hello', key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), sig: sig.toString('base64') });
    }
  });
  await closed;
  assert.strictEqual(relay.relay.clients.size, 0);
});

test('relay: behind a proxy, a faked X-Forwarded-For does not dodge the per-address limit', async () => {
  const r = createRelay({ trustProxy: true, maxPerIp: 2, pingMs: 0 });
  await new Promise(res => r.listen(0, '127.0.0.1', res));
  const u = `ws://127.0.0.1:${r.address().port}/v1`;
  const open = [];
  const tryOne = async n => {
    try { const s = await ws.connect(u, { headers: { 'X-Forwarded-For': `10.0.0.${n}, 198.51.100.7` } }); open.push(s); return true; }
    catch { return false; }
  };
  assert.deepStrictEqual([await tryOne(1), await tryOne(2), await tryOne(3)], [true, true, false]);
  open.forEach(s => s.destroy());
  r.close();
});

test('relay: what one device sends before the other reaches the session is kept, not dropped', async () => {
  // Over the internet one end of a session often arrives first, and the TLS client speaks at once.
  const { CHALLENGE_LABEL } = require('../sync/relay');
  const open = [];
  const control = async () => {
    const identity = I.loadIdentity(tmp());
    const sock = await ws.connect(url + '/v1');
    open.push(sock);
    const msgs = [];
    sock.on('message', (t, bin) => {
      if (bin) return;
      const m = JSON.parse(t);
      if (m.op === 'challenge') {
        const sig = crypto.sign(null, Buffer.concat([CHALLENGE_LABEL, Buffer.from(m.nonce, 'base64')]), identity.privateKey);
        sock.sendJson({ op: 'hello', key: identity.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), sig: sig.toString('base64') });
      } else msgs.push(m);
    });
    await until(() => msgs.some(m => m.op === 'ready'), 'ready');
    return { identity, sock, msgs };
  };
  try {
    const a = await control(), b = await control();
    a.sock.sendJson({ op: 'watch', ids: [b.identity.id] });
    b.sock.sendJson({ op: 'watch', ids: [a.identity.id] });
    await until(() => a.msgs.some(m => m.op === 'online'), 'online');
    a.sock.sendJson({ op: 'connect', to: b.identity.id });
    const ta = (await until(() => a.msgs.find(m => m.op === 'session'), 'a session')).token;
    const tb = (await until(() => b.msgs.find(m => m.op === 'session'), 'b session')).token;
    const ea = await ws.connect(`${url}/v1/session/${ta}`);
    open.push(ea);
    ea.send(Buffer.from('hello first'));          // b is not there yet
    ea.send(Buffer.from('and again'));
    await sleep(300);
    const eb = await ws.connect(`${url}/v1/session/${tb}`);
    open.push(eb);
    const got = [];
    eb.on('message', (m, bin) => bin && got.push(m.toString()));
    await until(() => got.length === 2, 'early messages delivered');
    assert.deepStrictEqual(got, ['hello first', 'and again']);
    const back = [];
    ea.on('message', (m, bin) => bin && back.push(m.toString()));
    eb.send(Buffer.from('reply'));
    await until(() => back.length === 1, 'reply delivered');
  } finally { open.forEach(s => s.destroy()); }
});

test('two libraries pair with a code and keep in step', async t => {
  const a = await agent('Laptop A'), b = await agent('Laptop B');
  const A = a.store.dir, B = b.store.dir;
  put(A, 'Shopping', 'title: Shopping\n- milk\n');
  put(B, 'Ideas', 'title: Ideas\n');
  await pairAll(a, b);
  assert.strictEqual(a.device(b.identity.id).name, 'Laptop B');
  assert.strictEqual(b.device(a.identity.id).name, 'Laptop A');

  await t.test('pages made before pairing go both ways', async () => {
    await until(() => page(B, 'Shopping') === 'title: Shopping\n- milk\n', 'Shopping on B');
    await until(() => page(A, 'Ideas') === 'title: Ideas\n', 'Ideas on A');
  });

  await t.test('edits travel while both are on', async () => {
    put(A, 'Shopping', 'title: Shopping\n- milk\n- eggs\n');
    await until(() => page(B, 'Shopping').includes('eggs'), 'edit on B');
    put(B, 'Shopping', 'title: Shopping\n- milk\n- eggs\n- bread\n');
    await until(() => page(A, 'Shopping').includes('bread'), 'edit back on A');
  });

  await t.test('a page changed on both while apart: newer wins, the other is in History', async () => {
    await a.call('pause'); await b.call('pause');
    put(A, 'Shopping', 'from A\n');
    a.scanNow();
    await sleep(30);
    put(B, 'Shopping', 'from B (later)\n');
    b.scanNow();
    await a.call('resume'); await b.call('resume');
    await until(() => page(A, 'Shopping') === 'from B (later)\n' && page(B, 'Shopping') === 'from B (later)\n', 'both on B text');
    const kept = history(A, 'Shopping').filter(f => f.endsWith('-conflict.verso'));
    assert.ok(kept.some(f => fs.readFileSync(path.join(A, 'history', 'Shopping', f), 'utf8') === 'from A\n'), 'A keeps its text in History');
    const same = () => JSON.stringify(a.lib.entries(['docs/Shopping.verso'])) === JSON.stringify(b.lib.entries(['docs/Shopping.verso']));
    await until(same, 'both devices agree on the entry');
  });

  await t.test('a delete goes to the Bin on the other device', async () => {
    put(A, 'Old note', 'bye\n');
    await until(() => page(B, 'Old note'), 'Old note on B');
    new Store(A).trashDoc('Old note');
    await until(() => page(B, 'Old note') === null, 'gone on B');
    await until(() => binNames(B).includes('Old note'), 'in the Bin on B');
  });

  await t.test('a rename moves the page (and its History), no Bin copy', async () => {
    put(A, 'Draft', 'draft text\n');
    await until(() => page(B, 'Draft'), 'Draft on B');
    fs.mkdirSync(path.join(B, 'history', 'Draft'), { recursive: true });
    fs.writeFileSync(path.join(B, 'history', 'Draft', '1000-auto.verso'), 'older draft');
    fs.renameSync(path.join(A, 'docs', 'Draft.verso'), path.join(A, 'docs', 'Final.verso'));
    await until(() => page(B, 'Final') === 'draft text\n' && page(B, 'Draft') === null, 'renamed on B');
    assert.ok(!binNames(B).includes('Draft'));
    assert.deepStrictEqual(history(B, 'Final'), ['1000-auto.verso']);
  });

  await t.test('an edit beats a delete made while apart', async () => {
    put(A, 'Keep me', 'v1\n');
    await until(() => page(B, 'Keep me'), 'on B');
    await a.call('pause'); await b.call('pause');
    new Store(A).trashDoc('Keep me'); a.scanNow();
    put(B, 'Keep me', 'v2 edited\n'); b.scanNow();
    await a.call('resume'); await b.call('resume');
    await until(() => page(A, 'Keep me') === 'v2 edited\n', 'back on A');
  });

  await t.test('folders and pins changed on both while apart are merged', async () => {
    put(A, 'P1', 'x'); put(A, 'P2', 'y');
    await until(() => page(B, 'P1') && page(B, 'P2'), 'pages on B');
    await a.call('pause'); await b.call('pause');
    fs.writeFileSync(path.join(A, 'groups.json'), JSON.stringify({ groups: ['Work'], docs: { P1: 'Work' } }));
    fs.writeFileSync(path.join(A, 'pins.json'), JSON.stringify({ pinned: ['P1'] }));
    a.scanNow();
    fs.writeFileSync(path.join(B, 'groups.json'), JSON.stringify({ groups: ['Home'], docs: { P2: 'Home' } }));
    fs.writeFileSync(path.join(B, 'pins.json'), JSON.stringify({ pinned: ['P2'] }));
    b.scanNow();
    await a.call('resume'); await b.call('resume');
    const want = g => g.groups.includes('Work') && g.groups.includes('Home') && g.docs.P1 === 'Work' && g.docs.P2 === 'Home';
    await until(() => want(JSON.parse(fs.readFileSync(path.join(A, 'groups.json')))) && want(JSON.parse(fs.readFileSync(path.join(B, 'groups.json')))), 'merged folders');
    await until(() => fs.readFileSync(path.join(A, 'pins.json'), 'utf8') === fs.readFileSync(path.join(B, 'pins.json'), 'utf8'), 'same pins');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(A, 'pins.json'))).pinned.sort(), ['P1', 'P2']);
  });

  await t.test('pictures travel, a big one in pieces, with nothing left over', async () => {
    const small = crypto.randomBytes(2000), big = crypto.randomBytes(3 * 1024 * 1024 + 123);
    fs.writeFileSync(path.join(A, 'media', 'cat.png'), small);
    fs.writeFileSync(path.join(A, 'media', 'clip.mp4'), big);
    const got = n => { try { return fs.readFileSync(path.join(B, 'media', n)); } catch { return null; } };
    await until(() => got('cat.png') && got('cat.png').equals(small), 'small picture on B');
    await until(() => got('clip.mp4') && got('clip.mp4').equals(big), 'big file on B', 30000);
    await until(() => !fs.existsSync(path.join(B, 'sync', 'incoming')) || !fs.readdirSync(path.join(B, 'sync', 'incoming')).length, 'no pieces left');
    fs.writeFileSync(path.join(A, 'media', 'note.txt'), 'not an upload');            // not a picture: stays put
    fs.writeFileSync(path.join(A, 'media', 'con.png'), 'a Windows device name');   // fine here, only Windows can't hold it
    if (process.platform === 'win32') await sleep(800);
    else await until(() => got('con.png'), 'con.png on B (not Windows)');
    assert.ok(!fs.existsSync(path.join(B, 'media', 'note.txt')));
    assert.strictEqual(fs.existsSync(path.join(B, 'media', 'con.png')), process.platform !== 'win32');
  });

  await t.test('History versions travel, the same text only once', async () => {
    fs.mkdirSync(path.join(A, 'history', 'Ideas'), { recursive: true });
    fs.writeFileSync(path.join(A, 'history', 'Ideas', '1700000000000000000-auto.verso'), 'first idea\n');
    await until(() => history(B, 'Ideas').includes('1700000000000000000-auto.verso'), 'version on B');
    // both kept the same conflict text earlier (under different names): each device keeps one copy
    await sleep(500);
    for (const dir of [A, B]) {
      const texts = history(dir, 'Shopping').map(f => fs.readFileSync(path.join(dir, 'history', 'Shopping', f), 'utf8'));
      assert.strictEqual(texts.filter(x => x === 'from A\n').length, 1, 'one copy of the conflict text');
    }
    fs.rmSync(path.join(A, 'history', 'Ideas', '1700000000000000000-auto.verso'));     // pruned on A
    await until(() => !history(B, 'Ideas').includes('1700000000000000000-auto.verso'), 'pruned on B');
  });

  await t.test('the Bin: one copy, Restore and Delete forever reach the other device', async () => {
    assert.strictEqual(binNames(B).filter(n => n === 'Old note').length, 1, 'not binned twice');
    assert.strictEqual(binNames(A).filter(n => n === 'Old note').length, 1);
    put(A, 'Bin me', 'binned\n');
    await until(() => page(B, 'Bin me'), 'on B');
    new Store(A).trashDoc('Bin me');
    const inBin = dir => new Store(dir).trashItems().find(i => i.name === 'Bin me');
    await until(() => page(B, 'Bin me') === null && inBin(B), 'in the Bin on B');
    assert.strictEqual(inBin(B).id, inBin(A).id, 'the same Bin item, not a second copy');
    fs.renameSync(path.join(A, 'trash', inBin(A).id), path.join(A, 'docs', 'Bin me.verso'));      // Restore on A
    await until(() => page(B, 'Bin me') === 'binned\n' && !inBin(B), 'restored on B');
    new Store(A).trashDoc('Bin me');
    // The page's delete is sent a moment after the Bin copy (deletes wait while a file is < 300 ms old): wait for both.
    await until(() => inBin(B) && page(B, 'Bin me') === null, 'binned again on B');
    fs.rmSync(path.join(A, 'trash', inBin(A).id));                                                 // Delete forever on A
    await until(() => !inBin(B), 'gone for good on B');
    assert.strictEqual(page(B, 'Bin me'), null);
  });

  await t.test('a picture cleaned up on one device goes to the Bin on the other', async () => {
    fs.mkdirSync(path.join(A, 'trash', 'media'), { recursive: true });
    fs.renameSync(path.join(A, 'media', 'cat.png'), path.join(A, 'trash', 'media', 'cat.png'));
    await until(() => !fs.existsSync(path.join(B, 'media', 'cat.png')) && fs.existsSync(path.join(B, 'trash', 'media', 'cat.png')), 'cat in the Bin on B');
    assert.deepStrictEqual(fs.readdirSync(path.join(B, 'trash', 'media')), ['cat.png'], 'one copy');
    const st = await b.call('state');
    assert.ok(st.counts.pictures >= 1 && st.counts.versions >= 1 && st.counts.bin >= 2, JSON.stringify(st.counts));
  });

  await t.test('nothing private travels', () => {
    for (const f of ['device.key', 'config.json', 'index.json']) assert.ok(!fs.existsSync(path.join(B, 'docs', f)));
    assert.notStrictEqual(fs.readFileSync(path.join(A, 'sync', 'device.key'), 'utf8'), fs.readFileSync(path.join(B, 'sync', 'device.key'), 'utf8'));
  });

  await t.test('a device that is not paired cannot reach them', async () => {
    const c = await agent('Stranger');
    c.config.devices.push({ id: a.identity.id, name: 'A', added: 1, lastSync: 0 });
    c.watch();
    c.relay.send({ op: 'connect', to: a.identity.id });
    await sleep(500);
    assert.strictEqual(c.links.size, 0);
    assert.ok(!a.links.has(c.identity.id));
  });

  await t.test('a wrong code does not pair', async () => {
    const c = await agent('Guesser');
    const { code } = await a.call('invite');
    const wrong = code.slice(0, -1) + (code.endsWith('0') ? '1' : '0');   // right invite, wrong secret
    await c.call('join', { code: wrong });
    await until(() => c.pairing && c.pairing.state === 'failed', 'pairing failed');
    assert.ok(!a.device(c.identity.id) && !c.device(a.identity.id));
    await until(() => a.pairing && a.pairing.state === 'failed', 'inviter saw the failure');
    // and the code is gone: a second try with the right code finds nothing
    await c.call('join', { code });
    await until(() => c.pairing && c.pairing.state === 'failed' && /expired|used/.test(c.pairing.message), 'used code refused');
  });

  await t.test('a code still works after the connection to the relay dropped', async () => {
    const c = await agent('Late joiner');
    const { code } = await a.call('invite');
    a.relay.ws.destroy();
    await until(() => a.relay.state !== 'online', 'a dropped');
    await until(() => a.relay.state === 'online', 'a back', 15000);
    await sleep(200);
    await c.call('join', { code });
    await until(() => a.device(c.identity.id) && c.device(a.identity.id), 'paired after reconnect');
    await a.call('remove', { id: c.identity.id });
  });

  await t.test('removing a device stops the sync', async () => {
    await a.call('remove', { id: b.identity.id });
    await until(() => !a.links.size && !b.links.has(a.identity.id), 'link closed');
    put(A, 'After removal', 'private');
    await sleep(800);
    assert.strictEqual(page(B, 'After removal'), null);
  });
});

test('an agent stopped while it starts stays stopped and leaves no owner.json', async () => {
  const a = await agent('Busy');
  const dir = a.store.dir;
  a.stop();                                   // the library is free again
  const b = new Agent(dir, 'desktop');
  agents.push(b);
  const starting = b.start();                 // still claiming (it waits 300 ms) ...
  b.stop();                                   // ... when it is stopped
  await starting;
  assert.strictEqual(b.owner, false);
  assert.ok(!fs.existsSync(path.join(dir, 'sync', 'owner.json')), 'owner.json given up');
  assert.ok(!b.relay.ws, 'no relay connection');
});

test('one agent per library: the second waits', async () => {
  const a = await agent('First');
  const second = new Agent(a.store.dir, 'web');
  agents.push(second);
  await second.start();
  assert.strictEqual(second.owner, false);
  const s = await second.call('state');
  assert.strictEqual(s.owner, false);
  await assert.rejects(second.call('invite'), /run by the Verso desktop app/);
  // a device removed in the standby app stops syncing in the app that runs sync
  const other = await agent('Other');
  await pairUp(a, other);
  await sleep(20);                 // config.json gets a new time stamp
  await second.call('remove', { id: other.identity.id });
  await a.tick();
  assert.ok(!a.device(other.identity.id));
  await until(() => !a.links.has(other.identity.id), 'link closed by the owner');
});

test('relay settings: every limit can be changed, 0 = no limit, nonsense is refused', () => {
  const keep = { ...process.env };
  try {
    Object.assign(process.env, { RELAY_RATE_KB: '0', RELAY_DAILY_MB: '0', RELAY_MAX_PER_IP: '0', RELAY_MAX_CLIENTS: '7', RELAY_MAX_SESSIONS: '0' });
    const c = createRelay().relay.cfg;
    assert.strictEqual(c.rate, 0); assert.strictEqual(c.daily, 0);
    assert.strictEqual(c.maxPerIp, Infinity); assert.strictEqual(c.maxClients, 7); assert.strictEqual(c.maxSessions, Infinity);
    process.env.RELAY_DAILY_MB = '2000';
    assert.strictEqual(createRelay().relay.cfg.daily, 2000 * 1024 * 1024);
    for (const bad of ['abc', '-5', '1.5', '10MB']) {
      process.env.RELAY_RATE_KB = bad;
      assert.throws(() => createRelay(), /RELAY_RATE_KB/, bad);
    }
    process.env.RELAY_RATE_KB = '512';
    process.env.RELAY_OWNER_IDS = 'not-an-id';
    assert.throws(() => createRelay(), /RELAY_OWNER_IDS/);
    const id = I.loadIdentity(tmp()).id;
    process.env.RELAY_OWNER_IDS = I.showId(id);               // as the Sync dialog shows it, dashes and all
    assert.ok(createRelay().relay.cfg.owners.has(id));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test('relay daily limit: both devices are told, and sync waits until it comes back', async () => {
  const r = createRelay({ owners: [], dailyMb: 0.03, pingMs: 0 });          // about 30 KB a day
  await new Promise(res => r.listen(0, '127.0.0.1', res));
  const u = `ws://127.0.0.1:${r.address().port}`;
  const mk = async name => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sync', 'config.json'), JSON.stringify({ name, relay: u }));
    const a = new Agent(dir, 'desktop');
    agents.push(a);
    await a.start();
    await until(() => a.relay.state === 'online', name + ' online');
    return a;
  };
  try {
    const a = await mk('Small A'), b = await mk('Small B');
    const st = await a.call('state');
    assert.deepStrictEqual(st.relay.limits, { rateKb: 512, dailyMb: 0.03 });
    await pairAll(a, b);
    put(a.store.dir, 'Big', 'x'.repeat(200 * 1024));
    await until(async () => (await a.call('state')).spent && (await b.call('state')).spent, 'both told', 15000);
    const sa = await a.call('state');
    assert.ok(sa.spent.until > Date.now() && sa.activity.some(x => /as much as the relay allows/.test(x.text)));
    assert.strictEqual(page(b.store.dir, 'Big'), null);
    const before = r.relay.stats.sessions;
    a.dialAll(); b.dialAll();
    await sleep(500);
    assert.strictEqual(r.relay.stats.sessions, before, 'no new link while the allowance is used up');
  } finally { r.close(); }
});

// regression 2026-12-22: both devices had kept the same earlier text under another name. Locking a page clears its History, but the
// other device's copy (known here only as a "dup") was never told, so a readable version stayed there.
test('clearing the History of a page also clears a version the other device keeps under another name', async () => {
  const a = await agent('dup-a'), b = await agent('dup-b');
  const v = (g, n) => path.join(g.lib.store.dir, 'history', 'Secret', n);
  for (const [g, n] of [[a, '1700000000000000001-auto.verso'], [b, '1700000000000000002-sync.verso']]) {
    fs.mkdirSync(path.join(g.lib.store.dir, 'history', 'Secret'), { recursive: true });
    fs.writeFileSync(v(g, n), 'my secret text');
    put(g.lib.store.dir, 'Secret', 'my secret text, now longer');
  }
  await pairAll(a, b);
  await until(() => [a, b].every(g => Object.values(g.lib.files).some(e => e.x === 'dup')), 'each knows the other one as a dup');
  assert.deepStrictEqual([history(a.lib.store.dir, 'Secret').length, history(b.lib.store.dir, 'Secret').length], [1, 1]);
  fs.rmSync(path.join(a.lib.store.dir, 'history', 'Secret'), { recursive: true });            // what /api/history/clear does
  await until(() => !history(b.lib.store.dir, 'Secret').length, 'gone on the other device too');
  // and it stays gone: nothing brings it back
  await sleep(800);
  assert.deepStrictEqual([history(a.lib.store.dir, 'Secret'), history(b.lib.store.dir, 'Secret')], [[], []]);
  assert.strictEqual(page(b.lib.store.dir, 'Secret'), 'my secret text, now longer');
});

// regression 2026-12-22 (review): an old version that only made room for a new one is not a cleared History
test('a full History that drops its oldest version leaves the same text on the other device alone', async () => {
  const a = await agent('full-a'), b = await agent('full-b');
  const dir = g => path.join(g.lib.store.dir, 'history', 'Long');
  for (const g of [a, b]) { fs.mkdirSync(dir(g), { recursive: true }); put(g.lib.store.dir, 'Long', 'now'); }
  fs.writeFileSync(path.join(dir(a), '1600000000000000001-auto.verso'), 'came back later');
  fs.writeFileSync(path.join(dir(b), '1700000000000000999-auto.verso'), 'came back later');
  for (let i = 1; i < MAX_VERSIONS; i++) fs.writeFileSync(path.join(dir(a), `1650000000000000${String(i).padStart(3, '0')}-auto.verso`), 'version ' + i);
  await pairAll(a, b);
  await until(() => Object.values(a.lib.files).some(e => e.x === 'dup'), 'known as a dup', 30000);
  a.lib.store.snapshot('Long', 'one more', 'auto');
  assert.ok(!history(a.lib.store.dir, 'Long').includes('1600000000000000001-auto.verso'), 'the oldest made room');
  await until(() => history(b.lib.store.dir, 'Long').length > MAX_VERSIONS - 5, 'the others arrived', 30000);
  await sleep(1000);
  assert.ok(history(b.lib.store.dir, 'Long').includes('1700000000000000999-auto.verso'), 'still in the History there');
});

test('a version kept under another name on the other device is left alone while this device still has the text', async () => {
  const a = await agent('dup-c'), b = await agent('dup-d');
  const dirs = [a, b].map(g => path.join(g.lib.store.dir, 'history', 'Plain'));
  dirs.forEach((d, i) => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `170000000000000000${i + 1}-auto.verso`), 'same'); put([a, b][i].lib.store.dir, 'Plain', 'now'); });
  await pairAll(a, b);
  await until(() => [a, b].every(g => Object.values(g.lib.files).some(e => e.x === 'dup')), 'dups known');
  // renamed here: the History moves along on both, and no version is lost
  fs.renameSync(path.join(a.lib.store.dir, 'docs', 'Plain.verso'), path.join(a.lib.store.dir, 'docs', 'Fancy.verso'));
  fs.renameSync(dirs[0], path.join(a.lib.store.dir, 'history', 'Fancy'));
  await until(() => page(b.lib.store.dir, 'Fancy') === 'now' && page(b.lib.store.dir, 'Plain') === null, 'renamed there');
  await sleep(1200);
  assert.ok(history(a.lib.store.dir, 'Fancy').length >= 1 && history(b.lib.store.dir, 'Fancy').length >= 1, 'the earlier text is still in the History on both');
});
