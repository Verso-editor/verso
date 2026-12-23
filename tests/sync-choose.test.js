'use strict';
// Verso sync: choosing what syncs with which device. A real relay on this machine and real agents on temporary libraries.
// Run: node --test tests/sync-choose.test.js
process.env.VERSO_SYNC_SCAN_MS = '250';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRelay } = require('../sync/relay');
const { Agent } = require('../sync/agent');
const P = require('../sync/picks');
const { Store } = require('../core/store');
const { makeApi } = require('../core/api');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verso-pick-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for: ' + what);
    await sleep(40);
  }
}
let relay, url;
const agents = [];
/** A library with an engine and the app's own API on it. pages: { name: [folder, text] } */
async function device(name, pages = {}) {
  const dir = tmp(), store = new Store(dir);
  fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sync', 'config.json'), JSON.stringify({ name, relay: url }));
  const groups = { groups: [], docs: {} };
  for (const [n, [g, text]] of Object.entries(pages)) {
    fs.writeFileSync(store.docPath(n), text);
    if (g) groups.docs[n] = Store.addGroup(groups, g);
  }
  if (groups.groups.length) store.saveGroups(groups);
  const a = new Agent(dir, 'desktop');
  agents.push(a);
  await a.start();
  await until(() => a.relay.state === 'online', name + ' online');
  const api = makeApi(store, null, m => a.moved(m));
  return {
    a, dir, store, id: a.identity.id,
    post: (p, body) => { const r = api({ method: 'POST', path: p, query: new URLSearchParams(), header: n => (n.toLowerCase() === 'x-verso' ? '1' : null), body: Buffer.from(JSON.stringify(body)) }); assert.strictEqual(r.status, 200, r.body); return JSON.parse(r.body); },
    has: n => store.exists(n), text: n => (store.exists(n) ? store.read(n) : null),
    put: (n, t) => fs.writeFileSync(store.docPath(n), t),
    folder: n => store.loadGroups().docs[n] || '',
    bin: () => store.trashItems().map(x => x.name),
    pick: d => a.device(d.id).pick,
    choose: (d, pick) => a.call('choose', { id: d.id, pick }),
    mark: (d, what, on) => a.call('mark', { id: d.id, ...what, on }),
    marks: () => a.call('marks'),
  };
}
async function pair(x, y) {
  const { code } = await x.a.call('invite');
  await y.a.call('join', { code });
  await until(() => x.a.links.size && y.a.links.size && [...x.a.links.values()].every(l => l.share.peer) && [...y.a.links.values()].every(l => l.share.peer), 'linked');
}
const settle = () => sleep(900);      // long enough for a scan and a round trip: what should not travel would have

test.before(async () => { relay = createRelay({ owners: [], maxSessions: 0, maxPerIp: 0, joinsPerMin: 1000 }); await new Promise(r => relay.listen(0, '127.0.0.1', r)); url = `ws://127.0.0.1:${relay.address().port}`; });
test.after(() => { agents.forEach(a => a.stop()); relay.close(); });

test('rules: the closest choice wins; ticking a folder clears what was chosen inside it', () => {
  const p = P.clean({ folders: { Work: true, 'Work/Private': false }, pages: { Diary: true, Odd: 'yes', '../x': true } }, Store.validName, Store.validGroup);
  assert.deepStrictEqual(p, { folders: { work: true, 'work/private': false }, pages: { Diary: true } });
  assert.strictEqual(P.page(p, 'A', 'Work/Projects'), true);
  assert.strictEqual(P.page(p, 'A', 'Work/Private/Deep'), false);
  assert.strictEqual(P.page(p, 'A', 'Workshop'), undefined);
  assert.strictEqual(P.page(p, 'Diary', 'Work/Private'), true);
  assert.strictEqual(P.page(p, 'constructor', ''), undefined);
  P.setFolder(p, 'Work', true, ['A']);
  assert.deepStrictEqual(p.folders, { work: true });
  P.setPage(p, 'A', 'Work', false); assert.deepStrictEqual(p.pages, { Diary: true, A: false });
  P.setPage(p, 'A', 'Work', true); assert.deepStrictEqual(p.pages, { Diary: true });
  assert.ok(P.whole({ every: true, folders: {}, pages: {} }) && !P.whole({ every: true, folders: { x: false }, pages: {} }));
  P.folderRenamed(p, 'Work', 'Job'); assert.deepStrictEqual(p.folders, { job: true });
  P.folderGone(p, 'Job', '', { A: 'Job' }); assert.deepStrictEqual(p, { folders: {}, pages: { Diary: true, A: true } });
});

test('an older choice of "everything" becomes a tick for all there is now: what is new stays private', async t => {
  const id = require('../sync/identity').loadIdentity(tmp()).id;
  const old = async (pick, pages) => {
    const dir = tmp(), store = new Store(dir), groups = { groups: [], docs: {} };
    for (const [n, g] of Object.entries(pages)) { fs.writeFileSync(store.docPath(n), n + '\n'); if (g) groups.docs[n] = Store.addGroup(groups, g); }
    store.saveGroups(groups);
    fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sync', 'config.json'), JSON.stringify({ relay: url, devices: [{ id, name: 'Old', ...(pick ? { pick } : {}) }] }));
    const a = new Agent(dir); agents.push(a); await a.start();
    const on = (n, g = '') => P.page(a.config.devices[0].pick, n, g) === true;
    return { a, dir, store, on, saved: () => JSON.parse(fs.readFileSync(path.join(dir, 'sync', 'config.json'), 'utf8')).devices[0].pick };
  };
  const pages = { Loose: '', Plan: 'Work/Deep', Diary: 'Private', Kept: 'Private', Out: '' };
  await t.test('with things left out', async () => {
    const d = await old({ all: true, folders: { private: false }, pages: { Kept: true, Out: false } }, pages);
    assert.ok(d.on('Loose') && d.on('Plan', 'Work/Deep') && d.on('Kept', 'Private') && d.on('Made later', 'Work'));
    assert.ok(!d.on('Diary', 'Private') && !d.on('Out') && !d.on('Made later') && !d.on('Made later', 'New folder'));
    assert.deepStrictEqual(d.saved(), { folders: { private: false, work: true }, pages: { Kept: true, Out: false, Loose: true }, every: false }, 'saved at once: read again later, a page made meanwhile would count as old');
  });
  await t.test('paired before there was a choice', async () => {
    const d = await old(null, pages);
    assert.ok(Object.entries(pages).every(([n, g]) => d.on(n, g)) && !d.on('Made later'));
  });
  await t.test('a page deleted or renamed while Verso was closed is still told', async () => {
    const dir = tmp(), store = new Store(dir);
    for (const n of ['Gone', 'Before']) fs.writeFileSync(store.docPath(n), n + '\n');
    fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
    const cfg = path.join(dir, 'sync', 'config.json');
    fs.writeFileSync(cfg, JSON.stringify({ relay: url, devices: [] }));
    const first = new Agent(dir); await first.start(); first.stop();
    fs.writeFileSync(cfg, JSON.stringify({ relay: url, devices: [{ id, name: 'Old', pick: { all: true, folders: {}, pages: {} } }] }));
    fs.rmSync(store.docPath('Gone')); fs.renameSync(store.docPath('Before'), store.docPath('After'));
    const a = new Agent(dir); agents.push(a); await a.start();
    await until(() => { a.scanNow(); return a.lib.files['docs/Gone.verso'].d && a.lib.files['docs/Before.verso'].d; }, 'noticed');
    const { Share } = require('../sync/share'), s = new Share(a.lib, id, { pick: () => a.config.devices[0].pick, onPick() {} });
    assert.ok(s.offers('docs/Gone.verso') && s.offers('docs/Before.verso') && s.offers('docs/After.verso'));
    fs.writeFileSync(store.docPath('Gone'), 'another page\n');
    await until(() => { a.scanNow(); return a.lib.live('Gone'); }, 'the new page');
    assert.ok(!s.offers('docs/Gone.verso'), 'a new page of that name is not the old one');
  });
});

test('an older choice is taken over when the app starts, also while the Sync add-on is out', () => {
  const dir = tmp(), store = new Store(dir), id = require('../sync/identity').loadIdentity(tmp()).id, cfg = path.join(dir, 'sync', 'config.json');
  fs.mkdirSync(path.join(dir, 'sync'), { recursive: true });
  for (const n of ['Loose', 'Diary']) fs.writeFileSync(store.docPath(n), n);
  store.saveGroups({ groups: ['Private'], docs: { Diary: 'Private' } });
  fs.writeFileSync(cfg, JSON.stringify({ devices: [{ id, name: 'Old', pick: { all: true, folders: { private: false }, pages: {} } }] }));
  const pick = () => JSON.parse(fs.readFileSync(cfg, 'utf8')).devices[0].pick;
  const { makeSyncHost } = require('../core/sync-host'), sync = makeSyncHost({ dir, isInstalled: () => false });
  try {
    fs.writeFileSync(store.docPath('Later'), 'private');
    assert.deepStrictEqual(pick(), { folders: { private: false }, pages: { Loose: true }, every: false });
    const api = makeApi(store, null, m => sync.moved(m));
    api({ method: 'POST', path: '/api/groups', query: new URLSearchParams(), header: () => '1', body: Buffer.from(JSON.stringify({ action: 'delete', name: 'Private' })) });
    assert.ok(!store.loadGroups().groups.length, 'the folder is gone');
    assert.notStrictEqual(P.page(pick(), 'Diary', ''), true, 'its page is not shared by that');
    assert.notStrictEqual(P.page(pick(), 'Later', ''), true);
  } finally { sync.stop(); }
});

test('the Choose window: a window from before the update is refused; "new pages too" off still tells of a deleted page', async () => {
  const a = await device('WinA', { Old: ['', 'o\n'], Kept: ['', 'k\n'] }), b = await device('WinB');
  await pair(a, b);
  await a.choose(b, { every: true });
  await until(() => b.has('Old') && b.has('Kept'), 'there');
  const base = JSON.parse(JSON.stringify(a.pick(b)));
  await assert.rejects(a.a.call('choose', { id: b.id, base, pick: { all: true, folders: {}, pages: {} } }), /[Rr]eload/);
  await assert.rejects(a.a.call('choose', { id: b.id, base: { all: true, folders: {}, pages: {} }, pick: { folders: { work: true }, pages: {} } }), /[Rr]eload/);
  assert.deepStrictEqual(a.pick(b), base, 'nothing changed');
  await b.a.call('pause');
  a.store.trashDoc('Old'); await sleep(400); a.a.scanNow();
  await a.a.call('choose', { id: b.id, base, pick: { every: false, folders: {}, pages: { Kept: true } } });
  assert.ok(P.page(a.pick(b), 'Kept', '') && !P.page(a.pick(b), 'New', ''));
  await b.a.call('resume');
  await until(() => !b.has('Old'), 'the delete arrives', 20000);
  assert.ok(b.has('Kept'));
});

test('"new pages too" switched on does not name a private page that was deleted before', async () => {
  const a = await device('HushA', { Secret: ['', 's\n'], Mine: ['', 'm\n'], Open: ['', 'o\n'] }), b = await device('HushB', { Own: ['', 'x\n'] });
  await pair(a, b);
  await a.mark(b, { page: 'Open' }, true);
  await until(() => b.has('Open'), 'there');
  a.store.trashDoc('Secret'); await until(() => { a.a.scanNow(); return a.a.lib.files['docs/Secret.verso'].d; }, 'noticed');
  const base = JSON.parse(JSON.stringify(a.pick(b)));
  await a.a.call('choose', { id: b.id, base, pick: { every: true, folders: {}, pages: { Open: true, Mine: false } } });
  a.put('Later', 'new\n');
  await until(() => b.has('Later'), 'new pages go');
  await settle();
  assert.ok(!/Secret|Mine/.test(JSON.stringify(b.a.lib.index)), 'no private names');
  // everything ticked: nothing is left out, also not by a page that is gone, so pins and the Bin sync
  await a.a.call('choose', { id: b.id, base: JSON.parse(JSON.stringify(a.pick(b))), pick: { every: true, folders: {}, pages: { Open: true } } });
  assert.ok(P.whole(a.pick(b)));
});

test('a page moved into a folder that is left out stays here from then on, also with a tick of its own', async () => {
  const a = await device('MoveA', { Diary: ['', 'd\n'], Own: ['Private', 'ticked\n'], In: ['Work', 'w\n'] }), b = await device('MoveB');
  await pair(a, b);
  await a.choose(b, { folders: { private: false, work: true }, pages: { Diary: true, Own: true } });
  await until(() => b.has('Diary') && b.has('Own') && b.has('In'), 'there');
  a.post('/api/move', { names: ['Diary', 'In'], group: 'Private' });
  a.put('Diary', 'private now\n'); a.put('In', 'private now\n'); a.put('Own', 'still shared\n');
  await until(() => b.text('Own') === 'still shared\n', 'the one that was ticked in there goes on');
  await settle();
  assert.ok(b.text('Diary') === 'd\n' && b.text('In') === 'w\n');
});

test('an empty library where "new pages too" was unticked does not switch it on again', async () => {
  const a = await device('EmptyA', { }), b = await device('EmptyB');
  await pair(a, b);
  await a.choose(b, { every: true });
  await until(() => b.pick(a).every === true, 'a copy');
  await b.a.call('choose', { id: a.id, base: { every: true, folders: {}, pages: {} }, pick: { every: false, folders: {}, pages: {} } });
  await a.a.call('pause'); await a.a.call('resume');
  await until(() => b.a.links.size && [...b.a.links.values()].every(l => l.share.peer && l.share.peer.whole), 'linked again', 20000);
  assert.notStrictEqual(b.pick(a).every, true);
});

test('with everything ticked, a new page outside the ticked folders stays here; in one it syncs', async () => {
  const a = await device('NowA', { P: ['Work', 'p\n'], Q: ['', 'q\n'] }), b = await device('NowB');
  await pair(a, b);
  await a.choose(b, { folders: { work: true }, pages: { Q: true } });
  await until(() => b.has('P') && b.has('Q'), 'what is ticked');
  // the other device still runs an older Verso that shares everything: that must not switch this one over
  const link = [...a.a.links.values()][0]; link.share.hello({ whole: true, folders: ['Work'] });
  for (const d of [a, b]) {
    const n = d === a ? 'A' : 'B';
    d.put('Loose' + n, 'private\n'); d.put('In' + n, 'shared\n'); d.put('Other' + n, 'private\n');
    d.post('/api/move', { names: ['In' + n], group: 'Work' });
    d.post('/api/groups', { action: 'create', name: 'Mine' + n }); d.post('/api/move', { names: ['Other' + n], group: 'Mine' + n });
  }
  await until(() => a.has('InB') && b.has('InA'), 'new pages in the shared folder');
  await settle();
  assert.deepStrictEqual(b.store.liveNames().sort(), ['InA', 'InB', 'LooseB', 'OtherB', 'P', 'Q']);
  assert.deepStrictEqual(a.store.liveNames().sort(), ['InA', 'InB', 'LooseA', 'OtherA', 'P', 'Q']);
  assert.ok(!a.pick(b).every && !b.pick(a).every);
});

test('"new pages too" on or off changes nothing about the pages there are', () => {
  const groups = ['Work', 'Work/Deep', 'Private'], docs = { P: 'Work', D: 'Work/Deep', X: 'Private', Q: '', R: '' };
  const p = { folders: { work: true, 'work/deep': false }, pages: { X: true, Q: true } };
  const ticks = () => Object.entries(docs).filter(([n, g]) => P.page(p, n, g) === true).map(([n]) => n).join('');
  assert.strictEqual(ticks(), 'PXQ');
  P.setNew(p, true, groups, docs); assert.strictEqual(ticks(), 'PXQ'); assert.ok(P.page(p, 'New', '') && P.page(p, 'New', 'Work') && !P.page(p, 'New', 'Private'));
  P.setNew(p, false, groups, docs); assert.strictEqual(ticks(), 'PXQ'); assert.ok(!P.page(p, 'New', '') && P.page(p, 'New', 'Work') && !P.page(p, 'New', 'Private'));
});

test('pairing alone sends nothing; a ticked folder goes both ways, the rest stays private', async t => {
  const a = await device('Laptop', {
    Plan: ['Work', 'title: Plan\nimage: plan.png\n'], Notes: ['Work/Deep', 'deep\n'], Diary: ['Private', 'secret\nimage: me.png\n'], Loose: ['', 'loose\n'] });
  for (const f of ['plan.png', 'me.png']) fs.writeFileSync(path.join(a.dir, 'media', f), f);
  const b = await device('Server', { Own: ['', 'server page\n'] });
  await pair(a, b);
  await settle();
  assert.deepStrictEqual(b.store.liveNames(), ['Own'], 'nothing travels before something is chosen');
  assert.deepStrictEqual(a.store.liveNames().length, 4);
  assert.ok(!JSON.stringify(b.a.lib.files).includes('Diary'), 'not even names');

  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.text('Plan') && b.text('Notes') === 'deep\n', 'the folder arrives');
  await until(() => b.folder('Plan') === 'Work' && b.folder('Notes') === 'Work/Deep', 'in its folders');
  await until(() => fs.existsSync(path.join(b.dir, 'media', 'plan.png')), 'with its picture');
  await settle();
  assert.deepStrictEqual(b.store.liveNames(), ['Notes', 'Own', 'Plan']);
  assert.ok(!fs.existsSync(path.join(b.dir, 'media', 'me.png')));
  assert.ok(!/Diary|Private|Loose|me\.png/.test(JSON.stringify(b.a.lib.index) + fs.readFileSync(path.join(b.dir, 'groups.json'), 'utf8')), 'no private names');
  assert.ok(!a.has('Own'), 'what the other device did not choose stays there');

  await t.test('marks: on its way, there, not synced', async () => {
    await until(async () => (await a.marks()).Plan === 's', 'Plan is there');
    assert.deepStrictEqual(Object.keys(await a.marks()).sort(), ['Notes', 'Plan']);
    assert.strictEqual((await b.marks()).Own, undefined);
    await a.a.call('pause'); a.put('Plan', 'title: Plan\nchanged offline\n'); a.a.scanNow();
    await until(async () => (await a.marks()).Plan === 'w', 'waits');
    await a.a.call('resume');
    await until(async () => b.text('Plan').includes('offline') && (await a.marks()).Plan === 's', 'there again');
  });
  await t.test('edits and new pages in the shared folder come back', async () => {
    b.put('Plan', 'title: Plan\nfrom the server\n');
    await until(() => a.text('Plan').includes('from the server'), 'edit back');
    b.put('New there', 'made on the server\n');
    b.post('/api/move', { names: ['New there'], group: 'Work' });
    await until(() => a.text('New there') && a.folder('New there') === 'Work', 'new page in the shared folder');
  });
  await t.test('a device can not ask for a page that was not chosen for it', async () => {
    const link = [...b.a.links.values()][0].link, got = [];
    link.on('message', m => { if (m.t === 'file') got.push(m); });
    for (const k of ['docs/Diary.verso', 'media/me.png', 'groups.json', 'pins.json', 'trash/index.json']) link.send({ t: 'get', k, at: 0 });
    await until(() => got.length === 5, 'answers');
    assert.ok(got.every(m => m.missing && !m.data && !m.e), JSON.stringify(got));
    // a page of theirs that names a private picture does not fetch it either
    b.put('Plan', 'title: Plan\nimage: me.png\n');
    await until(() => a.text('Plan').includes('me.png'), 'the page');
    await settle();
    assert.ok(!fs.existsSync(path.join(b.dir, 'media', 'me.png')));
  });
  await t.test('a rename and a delete travel, also of a page that came from the other device', async () => {
    b.post('/api/rename', { from: 'New there', to: 'Renamed there' });
    await until(() => a.has('Renamed there') && !a.has('New there'), 'renamed');
    assert.ok(!a.bin().includes('New there'));
    a.store.trashDoc('Renamed there');
    await until(() => !b.has('Renamed there') && b.bin().includes('Renamed there'), 'deleted');
  });
  await t.test('a page moved out of the folder stops syncing; both keep their copy', async () => {
    a.post('/api/move', { names: ['Plan'], group: 'Private' });
    await until(async () => (await b.marks()).Plan === 'n', 'the other device knows');
    a.put('Plan', 'title: Plan\nnow private\n');
    await settle();
    assert.ok(b.has('Plan') && !b.text('Plan').includes('now private'));
    assert.strictEqual((await a.marks()).Plan, undefined);
    b.put('Plan', 'title: Plan\nserver goes on\n');
    await settle();
    assert.ok(a.text('Plan').includes('now private'), 'and nothing comes in');
  });
  await t.test('a folder renamed here keeps syncing', async () => {
    a.post('/api/groups', { action: 'rename', name: 'Work', to: 'Job' });
    await until(() => b.folder('Notes') === 'Job/Deep', 'moved there too');
    a.put('Fresh', 'x\n'); a.post('/api/move', { names: ['Fresh'], group: 'Job' });
    await until(() => b.has('Fresh') && b.folder('Fresh') === 'Job', 'new page in it');
    b.put('Notes', 'still two ways\n');
    await until(() => a.text('Notes') === 'still two ways\n', 'and back');
  });
  await t.test('unticked: nothing is deleted, nothing travels', async () => {
    await a.mark(b, { folder: 'Job' }, false);
    a.put('Fresh', 'only here\n'); b.put('Notes', 'only there\n');
    await settle();
    assert.strictEqual(b.text('Fresh'), 'x\n'); assert.strictEqual(a.text('Notes'), 'still two ways\n');
    await a.mark(b, { folder: 'Job' }, true);
    await until(() => b.text('Fresh') === 'only here\n' && a.text('Notes') === 'only there\n', 'ticked again: both catch up without a new connection');
  });
});

test('a page of the same name on both is only joined when both chose it', async () => {
  const a = await device('A', { Ideas: ['', 'ideas of A\n'] }), b = await device('B', { Ideas: ['', 'ideas of B\n'], More: ['', 'm\n'] });
  await pair(a, b);
  await a.mark(b, { page: 'Ideas' }, true);
  await settle();
  assert.strictEqual(b.text('Ideas'), 'ideas of B\n');
  assert.deepStrictEqual((await b.a.call('state')).devices[0].held, ['Ideas'], 'and the user is told');
  assert.strictEqual((await a.marks()).Ideas, 'n');
  await b.mark(a, { page: 'Ideas' }, true);
  await until(() => a.text('Ideas') === b.text('Ideas'), 'joined');
  const other = a.text('Ideas') === 'ideas of A\n' ? 'ideas of B\n' : 'ideas of A\n';
  const kept = d => { try { return fs.readdirSync(path.join(d.dir, 'history', 'Ideas')).some(f => fs.readFileSync(path.join(d.dir, 'history', 'Ideas', f), 'utf8') === other); } catch { return false; } };
  await until(() => kept(a) || kept(b), 'the other text is in History');
});

test('three devices: each gets its own choice; "don\'t take" is kept to', async () => {
  const a = await device('Hub', { W: ['Work', 'w\n'], H: ['Home', 'h\n'] }), b = await device('Office', { OwnB: ['', 'b\n'] }), c = await device('Phone', { OwnC: ['', 'c\n'] });
  await pair(a, b);
  const { code } = await a.a.call('invite'); await c.a.call('join', { code });
  await until(() => a.a.links.size === 2 && c.a.links.size === 1, 'all linked');
  await a.mark(b, { folder: 'Work' }, true); await a.mark(c, { folder: 'Home' }, true);
  await until(() => b.has('W') && c.has('H'), 'each its folder');
  await settle();
  assert.ok(!b.has('H') && !c.has('W'));
  await c.choose(a, { take: false, folders: { home: true } });
  a.put('X', 'x\n'); await a.mark(c, { page: 'X' }, true);
  await settle();
  assert.ok(!c.has('X'));
});

test('an empty library joins one that shares everything and what is new: folders, pins and the Bin too', async () => {
  const a = await device('Full', { P: ['Work', 'p\n'], Q: ['', 'q\n'] }), b = await device('Empty');
  fs.writeFileSync(path.join(a.dir, 'pins.json'), JSON.stringify({ pinned: ['P'] }));
  await pair(a, b);
  await a.choose(b, { every: true });
  await until(() => b.has('P') && b.has('Q') && b.folder('P') === 'Work', 'pages');
  await until(() => b.store.loadPins().includes('P'), 'pins');
  assert.strictEqual(b.pick(a).every, true);
  b.put('R', 'r\n');
  await until(() => a.has('R'), 'its new pages go back');
});

// ------------------------------------------------------- found by the review of 2026-12-22, each seen failing first
const noScanYet = () => sleep(1600);

test('a new page with the name of a shared page that was renamed or deleted stays private', async t => {
  const a = await device('NameA', { Untitled: ['', 'one\n'], Gone: ['', 'two\n'], Back: ['', 'three\n'] }), b = await device('NameB');
  await pair(a, b);
  for (const p of ['Untitled', 'Gone', 'Back']) await a.mark(b, { page: p }, true);
  await until(() => b.has('Untitled') && b.has('Gone') && b.has('Back'), 'there');
  a.post('/api/rename', { from: 'Untitled', to: 'Real' }); a.put('Untitled', 'PRIVATE 1\n');      // at once, before any scan
  await until(() => b.has('Real'), 'renamed');
  a.store.trashDoc('Gone'); a.store.trashDoc('Back');
  await until(() => !b.has('Gone') && !b.has('Back'), 'deleted there');
  a.put('Gone', 'PRIVATE 2\n'); a.put('Back', 'three\n');
  await noScanYet();
  assert.ok(!b.has('Untitled') && !b.has('Gone'), 'not chosen, not sent');
  await until(() => b.text('Back') === 'three\n', 'the same text back from the Bin is the same page');
  b.put('Real', 'edited\n'); await until(() => a.text('Real') === 'edited\n', 'the renamed page still syncs both ways');
});

test('after a rename or delete there, a new page here with the old name is not in the shared folder', async () => {
  const a = await device('FolA', { Untitled: ['Work', 'one\n'], Gone: ['Work', 'two\n'] }), b = await device('FolB');
  await pair(a, b);
  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.folder('Untitled') === 'Work' && b.folder('Gone') === 'Work', 'there');
  a.post('/api/rename', { from: 'Untitled', to: 'Real' }); a.store.trashDoc('Gone');
  await until(() => b.has('Real') && !b.has('Untitled') && !b.has('Gone'), 'both travelled');
  assert.strictEqual(b.store.trashItems().find(x => x.name === 'Gone').group, 'Work', 'the Bin still knows its folder');
  b.put('Untitled', 'PRIVATE\n'); b.put('Gone', 'PRIVATE\n');
  await noScanYet();
  assert.strictEqual(b.folder('Untitled') + b.folder('Gone'), '');
  assert.ok(!a.has('Untitled') && !a.has('Gone'));
});

test('a page or folder left out of Everything stays out when it is renamed', async () => {
  const a = await device('OutA', { Secret: ['', 'secret text\n'], Diary: ['Private', 'dear diary\n'], In: ['Private', 'in private\n'], Open: ['', 'o\n'] }), b = await device('OutB');
  await pair(a, b);
  await a.choose(b, { every: true, folders: { private: false }, pages: { Secret: false } });
  await until(() => b.has('Open'), 'the rest');
  fs.renameSync(a.store.docPath('Secret'), a.store.docPath('Secret2'));      // in a file manager
  fs.renameSync(a.store.docPath('In'), a.store.docPath('In2'));
  a.post('/api/groups', { action: 'rename', name: 'Private', to: 'Personal' });
  await noScanYet();
  assert.deepStrictEqual(b.store.liveNames(), ['Open']);
  assert.ok(!/Secret|Diary|In2/.test(JSON.stringify(b.a.lib.files)));
});

test('a private picture named by the other device stays private when the page is edited here', async () => {
  const a = await device('PicA', { Plan: ['Work', 'plan\n'], Mine: ['', 'image: me.png\n'] }), b = await device('PicB');
  fs.writeFileSync(path.join(a.dir, 'media', 'me.png'), 'me'); fs.writeFileSync(path.join(a.dir, 'media', 'ok.png'), 'ok');
  await pair(a, b);
  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.has('Plan'), 'there');
  b.put('Plan', 'plan\nimage: me.png\n');
  await until(() => a.text('Plan').includes('me.png'), 'its edit');
  a.put('Plan', 'plan, typo fixed\nimage: me.png\nimage: ok.png\n');
  await until(() => fs.existsSync(path.join(b.dir, 'media', 'ok.png')), 'a picture added here goes');
  a.post('/api/rename', { from: 'Plan', to: 'Plan B' });
  await until(() => b.has('Plan B'), 'renamed');
  await noScanYet();
  assert.ok(!fs.existsSync(path.join(b.dir, 'media', 'me.png')));
});

test('saving the Choose window keeps what sync chose while it was open', async () => {
  const cur = { folders: { work: true }, pages: { P: true, Old: true }, gone: { X: true } };
  P.merge(cur, { folders: {}, pages: { Old: true } }, { take: false, folders: { home: true }, pages: {} });
  assert.deepStrictEqual(cur, { folders: { work: true, home: true }, pages: { P: true }, gone: { X: true }, take: false });
  const a = await device('SaveA', { W: ['Work', 'w\n'] }), b = await device('SaveB', { Own: ['', 'x\n'] });
  await pair(a, b);
  const base = JSON.parse(JSON.stringify(b.pick(a)));
  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.has('W'), 'there');
  await b.a.call('choose', { id: a.id, pick: base, base });
  b.put('W', 'edited\n');
  await until(() => a.text('W') === 'edited\n', 'still both ways');
});

test('three devices: a rename of a page or a folder passes through the one in the middle', async () => {
  const a = await device('EndA', { Plan: ['', 'plan\n'], W: ['Work', 'w\n'], S: ['Work', 'not for C\n'] }), b = await device('Mid'), c = await device('EndC');
  await pair(a, b);
  const { code } = await b.a.call('invite'); await c.a.call('join', { code });
  await until(() => b.a.links.size === 2 && c.a.links.size === 1, 'all linked');
  await a.mark(b, { page: 'Plan' }, true); await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.has('Plan') && b.has('W') && b.has('S'), 'in the middle');
  await b.mark(c, { page: 'Plan' }, true); await b.mark(c, { folder: 'Work' }, true); await b.mark(c, { page: 'S' }, false);
  await until(() => c.has('Plan') && c.has('W'), 'at the end');
  a.post('/api/rename', { from: 'Plan', to: 'Plan2' });
  a.post('/api/groups', { action: 'rename', name: 'Work', to: 'Job' });
  await until(() => c.has('Plan2') && !c.has('Plan'), 'the page');
  assert.ok(!c.bin().includes('Plan'));
  await until(() => c.folder('W') === 'Job', 'the folder');
  a.put('W', 'later\n'); a.put('S', 'still not for C\n');
  await until(() => c.text('W') === 'later\n', 'still syncs');
  assert.ok(!c.has('S'));
  for (const d of [a, b, c]) assert.deepStrictEqual(d.store.loadGroups().groups, ['Job']);
});

test('a page brought back from the Bin goes in its folder on the other device', async () => {
  const a = await device('BackA', { Plan: ['Work', 'plan\n'], Other: ['Work', 'o\n'] }), b = await device('BackB');
  await pair(a, b);
  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.folder('Plan') === 'Work', 'there');
  b.store.trashDoc('Plan');
  await until(() => !a.has('Plan'), 'deleted here too');
  a.post('/api/trash', { action: 'restore', ids: a.store.trashItems().map(x => x.id) });
  await until(() => a.has('Plan') && b.has('Plan'), 'back');
  await until(() => b.folder('Plan') === 'Work', 'in its folder');
  a.put('Plan', 'more\n'); await until(() => b.text('Plan') === 'more\n', 'and syncing');
});

test('a shared folder that was renamed or removed does not come back', async () => {
  const a = await device('RenA', { P: ['Work', 'p\n'], Q: ['Old', 'q\n'] }), b = await device('RenB', { Own: ['', 'x\n'] });
  a.post('/api/groups', { action: 'create', name: 'Empty' });
  await pair(a, b);
  for (const f of ['Work', 'Old', 'Empty']) await a.mark(b, { folder: f }, true);
  await until(() => b.folder('P') === 'Work' && b.folder('Q') === 'Old' && b.store.loadGroups().groups.length === 3, 'there');
  await b.a.call('pause');
  a.post('/api/groups', { action: 'rename', name: 'Work', to: 'Job' });
  a.post('/api/groups', { action: 'delete', name: 'Old' });
  a.post('/api/groups', { action: 'rename', name: 'Empty', to: 'Bare' });
  await b.a.call('resume');
  await until(() => b.folder('P') === 'Job' && b.folder('Q') === '', 'followed');
  await noScanYet();
  for (const d of [a, b]) assert.deepStrictEqual(d.store.loadGroups().groups.sort(), ['Bare', 'Job']);
  a.put('Q', 'q2\n'); await until(() => b.text('Q') === 'q2\n', 'what was in it still syncs');
  b.post('/api/groups', { action: 'create', name: 'Work' }); b.put('Again', 'a\n'); b.post('/api/move', { names: ['Again'], group: 'Work' });
  await b.mark(a, { folder: 'Work' }, true);
  await until(() => a.folder('Again') === 'Work', 'the old name can be used again');
});

test('a folder renamed there to the name of a private folder here does not share that one', async () => {
  const a = await device('PrivA', { P: ['Work', 'p\n'] }), b = await device('PrivB', { Mine: ['Job', 'private\n'] });
  await pair(a, b);
  await a.mark(b, { folder: 'Work' }, true);
  await until(() => b.folder('P') === 'Work', 'there');
  a.post('/api/groups', { action: 'rename', name: 'Work', to: 'Job' });
  await until(() => b.folder('P') === 'Job', 'followed');
  await noScanYet();
  assert.ok(!a.has('Mine'));
});

test('pictures come only with a page that is taken', async () => {
  const a = await device('ShowA', { Z: ['', 'image: z.png\n'], Y: ['Work', 'image: y.png\n'] }), b = await device('ShowB', { Own: ['', 'x\n'] });
  for (const f of ['z.png', 'y.png', 'loose.png']) fs.writeFileSync(path.join(a.dir, 'media', f), f);
  await pair(a, b);
  await b.choose(a, { take: false, folders: { work: true } });
  await a.choose(b, { every: true });
  await until(() => b.has('Y') && fs.existsSync(path.join(b.dir, 'media', 'y.png')), 'the chosen folder and its picture');
  await noScanYet();
  assert.deepStrictEqual(fs.readdirSync(path.join(b.dir, 'media')), ['y.png']);
  await b.mark(a, { page: 'Z' }, true);
  await until(() => b.has('Z') && fs.existsSync(path.join(b.dir, 'media', 'z.png')), 'and the other once it is chosen');
});

// ------------------------------------------------------- the second review of 2026-12-22
test('a ticked subfolder that merges into a private folder of that name does not share that one', async () => {
  const docs = { New: 'Work/Projects' }, folders = ['Work', 'Work/Projects', 'Projects'];
  for (const f of [p => P.folderGone(p, 'Work', '', docs, folders), p => P.followed(p, { f: 'Work', to: '', k: 'gone', t: 1 }, docs, { folders })]) {
    const p = { folders: { 'work/projects': true }, pages: {} };
    f(p);
    assert.deepStrictEqual(p, { folders: {}, pages: { New: true } });
  }
  const a = await device('MergeA', { New: ['Work/Projects', 'n\n'], Mine: ['Projects', 'private\n'] }), b = await device('MergeB');
  await pair(a, b);
  await a.mark(b, { folder: 'Work/Projects' }, true);
  await until(() => b.has('New'), 'there');
  a.post('/api/groups', { action: 'delete', name: 'Work' });
  await noScanYet();
  assert.ok(!b.has('Mine') && P.page(a.pick(b), 'New', 'Projects') === true);
});

test('a folder deleted with what is in it goes to the Bin on the other device too, also when that one was off; a private page in it is not named', async () => {
  const a = await device('FoldA', { Plan: ['Trip', 'p\n'], Maps: ['Trip/Hike', 'm\n'], Secret: ['Trip/Own', 's\n'], Rest: ['', 'r\n'] }), b = await device('FoldB', { Mine: ['', 'x\n'] });
  await pair(a, b);
  await a.choose(b, { folders: { trip: true, 'trip/own': false } });
  await until(() => b.folder('Plan') === 'Trip' && b.folder('Maps') === 'Trip/Hike', 'there');
  await b.a.call('pause');
  for (const n of ['Plan', 'Maps', 'Secret']) a.store.trashDoc(n);          // as app.js deletePages(names, folder) does it
  for (const g of ['Trip/Hike', 'Trip/Own', 'Trip']) a.post('/api/groups', { action: 'delete', name: g });
  await b.a.call('resume');
  await until(() => !b.has('Plan') && !b.has('Maps') && !b.store.loadGroups().groups.length, 'the pages and the folders are gone there', 20000);
  assert.deepStrictEqual(b.bin().filter(n => n !== 'Mine').sort(), ['Maps', 'Plan']);
  assert.ok(b.has('Mine') && !a.store.loadGroups().groups.length && !/Secret/.test(JSON.stringify(b.a.lib.index)));
});

test('Undo of a deleted folder: it syncs again, a folder in it that stays here still does, and the Bin on the other device knows the folder', async () => {
  const a = await device('BackA', { Plan: ['Trip', 'p\n'], Secret: ['Trip/Own', 's\n'] }), b = await device('BackB', { Mine: ['', 'x\n'] });
  await pair(a, b);
  await a.choose(b, { folders: { trip: true, 'trip/own': false } });
  await until(() => b.folder('Plan') === 'Trip', 'there');
  const ids = ['Plan', 'Secret'].map(n => a.store.trashDoc(n));
  for (const g of ['Trip/Own', 'Trip']) a.post('/api/groups', { action: 'delete', name: g });
  await until(() => !b.has('Plan') && !b.store.loadGroups().groups.length, 'gone there');
  assert.strictEqual(b.store.trashItems().find(i => i.name === 'Plan').group, 'Trip');
  for (const g of ['Trip/Own', 'Trip']) a.post('/api/groups', { action: 'create', name: g, back: true });
  a.post('/api/trash', { action: 'restore', ids });
  assert.deepStrictEqual(a.pick(b).folders, { trip: true, 'trip/own': false });
  await until(() => b.folder('Plan') === 'Trip', 'back there');
  a.put('New', 'n\n'); a.put('Hidden', 'h\n');
  a.post('/api/move', { names: ['New'], group: 'Trip' }); a.post('/api/move', { names: ['Hidden'], group: 'Trip/Own' });
  await until(() => b.folder('New') === 'Trip', 'a new page in it goes along');
  await settle();
  assert.ok(!/Secret|Hidden/.test(JSON.stringify(b.a.lib.index)));
  // a new folder that only has the name is not that folder
  a.post('/api/groups', { action: 'delete', name: 'Trip/Own' }); a.post('/api/groups', { action: 'delete', name: 'Trip' });
  a.post('/api/groups', { action: 'create', name: 'Trip' });
  assert.deepStrictEqual(a.pick(b).folders, {});
});

test('the same when the other Verso app on this computer runs sync: a page deleted before its folder is still told', async () => {
  const a = await device('StandA', { Plan: ['Trip', 'p\n'], Rest: ['', 'r\n'] }), b = await device('StandB', { Mine: ['', 'x\n'] });
  await pair(a, b);
  await a.mark(b, { folder: 'Trip' }, true);
  await until(() => b.folder('Plan') === 'Trip', 'there');
  a.a.lib.save(); await sleep(50);
  const second = new Agent(a.dir, 'web'), api = makeApi(new Store(a.dir), null, m => second.moved(m));
  agents.push(second);
  await second.start();
  assert.strictEqual(second.owner, false);
  a.store.trashDoc('Plan');
  assert.strictEqual(api({ method: 'POST', path: '/api/groups', query: new URLSearchParams(), header: () => '1', body: Buffer.from(JSON.stringify({ action: 'delete', name: 'Trip' })) }).status, 200);
  await a.a.tick();
  await until(() => !b.has('Plan') && !b.store.loadGroups().groups.length, 'gone there', 20000);
  assert.deepStrictEqual(a.store.loadGroups().groups, []);
});

test('a private copy of a shared page stays private when the other device deletes the page', async () => {
  const a = await device('CopyA', { Doc: ['', 'text\n'] }), b = await device('CopyB');
  await pair(a, b);
  await a.mark(b, { page: 'Doc' }, true);
  await until(async () => b.has('Doc') && (await a.marks()).Doc === 's', 'there');
  a.post('/api/copy', { names: ['Doc'] }); await sleep(700);
  b.store.trashDoc('Doc');
  await until(() => !a.has('Doc'), 'deleted here');
  assert.ok(a.bin().includes('Doc'), 'in the Bin');
  a.put('Doc (copy)', 'PRIVATE\n'); await noScanYet();
  assert.ok(!b.has('Doc (copy)'));
});

test('two Verso apps on one library: choices of the one that waits are not lost, and it starts with the newest', async () => {
  const a = await device('Main', { Diary: ['', 'd\n'], X: ['', 'x\n'] }), b = await device('Peer');
  await pair(a, b);
  await a.mark(b, { page: 'Diary' }, true); await until(() => b.has('Diary'), 'there');
  const other = new Agent(a.dir, 'web'); agents.push(other);
  await other.start(); assert.strictEqual(other.owner, false);
  await other.call('mark', { id: b.id, page: 'Diary', on: false });
  a.a.device(b.id).pick.pages.X = true;                      // the running one saves its own news before it has looked
  a.a.saveConfig();
  for (const p of [a.pick(b), a.a.loadConfig().devices[0].pick]) { assert.notStrictEqual(p.pages.Diary, true); assert.strictEqual(p.pages.X, true); }
  a.put('Diary', 'PRIVATE\n'); await noScanYet();
  assert.strictEqual(b.text('Diary'), 'd\n');
  await a.mark(b, { page: 'X' }, false);
  const n = JSON.parse(fs.readFileSync(path.join(a.dir, 'sync', 'index.json'), 'utf8')).files['docs/Diary.verso'].v;
  a.a.stop();
  await other.tick();
  assert.ok(other.owner);
  assert.notStrictEqual(other.device(b.id).pick.pages.X, true);
  assert.deepStrictEqual(other.lib.files['docs/Diary.verso'].v, n, 'and with the newest index');
  other.stop();
});

test('the app that waits never writes the sync index', async () => {
  const a = await device('Idx', { P: ['', 'p\n'] }), b = await device('IdxB');
  await pair(a, b);
  const other = new Agent(a.dir, 'web'); await other.start();
  a.put('P', 'later\n'); a.a.scanNow(); await sleep(500); a.a.scanNow(); a.a.lib.flush();
  const f = path.join(a.dir, 'sync', 'index.json'), was = fs.readFileSync(f, 'utf8');
  await other.call('remove', { id: b.id }); other.stop();
  assert.strictEqual(fs.readFileSync(f, 'utf8'), was);
  a.a.scanNow();
  assert.ok(!a.a.device(b.id) && !a.a.lib.seen[b.id], 'the running one forgets the device');
});

test('a folder renamed while the Sync add-on is out keeps its choice', async () => {
  const { makeSyncHost } = require('../core/sync-host');
  const a = await device('Off', { P: ['Work', 'p\n'] }), b = await device('OffB');
  await pair(a, b); await a.mark(b, { folder: 'Work' }, true); await until(() => b.has('P'), 'there');
  a.a.stop();
  const host = makeSyncHost({ dir: a.dir, isInstalled: () => false });
  const api = makeApi(a.store, null, m => host.moved(m));
  api({ method: 'POST', path: '/api/groups', query: new URLSearchParams(), header: () => '1', body: Buffer.from(JSON.stringify({ action: 'rename', name: 'Work', to: 'Old' })) });
  host.stop();
  assert.deepStrictEqual(new Agent(a.dir).device(b.id).pick.folders, { old: true });
});

test('unticked while files are still coming: the rest is not asked for or written', async () => {
  const { syncOver } = require('../sync/peer'), { Share } = require('../sync/share'), { Library } = require('../sync/engine');
  const dir = tmp(), store = new Store(dir), lib = new Library(store, 'A'.repeat(52), { validName: Store.validName });
  const pick = { folders: {}, pages: {} }, sent = [], link = Object.assign(new (require('events'))(), { open: true, send: m => sent.push(m) });
  const s = syncOver(link, lib, { myName: 'x', onHello() {}, onChange() {}, log() {}, tmpDir: path.join(dir, 't'), pick: new Share(lib, 'B'.repeat(52), { pick: () => pick, onPick() {} }) });
  const text = Buffer.from('t\n'), h = require('crypto').createHash('sha256').update(text).digest('hex'), entries = {}, places = {};
  for (let i = 0; i < 9; i++) { const t = Buffer.from('t' + i), k = `docs/N${i}.verso`; entries[k] = { h: require('crypto').createHash('sha256').update(t).digest('hex'), v: { ['B'.repeat(16)]: 1 }, t: 5, d: false, by: 'B'.repeat(16) }; places['N' + i] = { g: 'Big', t: 1 }; }
  assert.ok(h);
  link.emit('message', { t: 'hello', proto: 1, name: 'y', entries, places, pick: { whole: false, folders: ['Big'] } });
  const asked = () => sent.filter(m => m.t === 'get').length;
  assert.strictEqual(asked(), 4);
  P.setFolder(pick, 'Big', false, Object.keys(places)); s.picked();
  for (let i = 0; i < 4; i++) { const t = Buffer.from('t' + i), k = `docs/N${i}.verso`; link.emit('message', { t: 'file', k, e: entries[k], at: 0, size: t.length, data: t.toString('base64') }); }
  assert.strictEqual(asked(), 4); assert.deepStrictEqual(store.liveNames(), []);
});

test('a picture replaced while its page was unticked arrives when it is ticked again', async () => {
  const a = await device('RepA', { P: ['', 'image: p.png\n'] }), b = await device('RepB');
  const f = d => path.join(d.dir, 'media', 'p.png'); fs.writeFileSync(f(a), 'one');
  await pair(a, b);
  await a.mark(b, { page: 'P' }, true); await until(() => fs.existsSync(f(b)), 'there');
  await a.mark(b, { page: 'P' }, false); await settle();
  fs.writeFileSync(f(a), 'two'); await settle();
  await a.mark(b, { page: 'P' }, true);
  await until(() => fs.readFileSync(f(b), 'utf8') === 'two', 'the new picture');
});
