'use strict';
// Verso sync: the messages two devices send each other, frozen. Any change that makes this version
// refuse what an older (or newer) Verso sends, or send something an older Verso can't read, fails here.
// The messages below are written out by hand on purpose: never regenerate them from the current code.
// Run: node --test tests/sync-protocol.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Link, syncOver, PROTO } = require('../sync/peer');
const E = require('../sync/engine');
const I = require('../sync/identity');
const { Store } = require('../core/store');

const OTHER = 'QRSTVWXYZ0123456';     // the other device in version vectors (16 characters of its ID)
const HELLO = 'title: Hello\n\nfrom the other device\n';
const HELLO_SHA = '8e9cabcfdf00c33aca417ef02bec2e60e9fdecb12a44eb3c7cdbeb1c7a57237f';   // sha256 of HELLO

function library() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-proto-'));
  const store = new Store(d);
  const lib = new E.Library(store, I.loadIdentity(path.join(d, 'sync')).id, { validName: Store.validName });
  return { d, lib };
}
// A link that records what this side sends; `feed` plays a message from the other device.
function fakeLink() {
  const link = new EventEmitter();
  link.open = true; link.sent = [];
  link.send = m => { link.sent.push(JSON.parse(JSON.stringify(m))); return true; };
  link.end = () => { link.open = false; };
  link.feed = m => link.emit('message', m);
  return link;
}
function start(lib, link, log = () => {}) {
  return syncOver(link, lib, { myName: 'Here', onHello: () => {}, onChange: () => {}, log, tmpDir: path.join(lib.store.dir, 'sync', 'incoming') });
}
// write a page as if saved a while ago (the scan leaves files under 300 ms old alone: they may still be being written)
function putOld(d, name, text) {
  const f = path.join(d, 'docs', name + '.verso');
  fs.writeFileSync(f, text);
  const then = new Date(Date.now() - 60000);
  fs.utimesSync(f, then, then);
}
const page = (d, n) => { try { return fs.readFileSync(path.join(d, 'docs', n + '.verso'), 'utf8'); } catch { return null; } };

test('the frozen page text matches its frozen hash', () => {
  // the wire hash is plain sha256 of the file's bytes: an older device compares against exactly this
  assert.strictEqual(E.sha(Buffer.from(HELLO)), HELLO_SHA);
});

const SHA = HELLO_SHA;
// What Verso 2.2.0 and later send (protocol 1): one page, one deleted page.
const V1_HELLO = {
  t: 'hello', proto: 1, name: 'Other laptop',
  entries: {
    'docs/Hello.verso': { h: SHA, v: { [OTHER]: 3 }, t: 1766000000000, d: false, by: OTHER },
    'docs/Gone.verso': { h: null, v: { [OTHER]: 2 }, t: 1766000000001, d: true, by: OTHER },
  },
};

test('protocol number is still 1 (a change here means older devices stop syncing: say so in the changelog)', () => {
  assert.strictEqual(PROTO, 1);
});

test('this side opens with hello {t, proto, name, entries} and entries carry only h, v, t, d, by', () => {
  const { d, lib } = library();
  putOld(d, 'Mine', 'title: Mine\n');
  lib.scan();
  const link = fakeLink();
  start(lib, link);
  const hello = link.sent[0];
  assert.deepStrictEqual(Object.keys(hello).sort(), ['entries', 'name', 'proto', 't']);
  assert.strictEqual(hello.t, 'hello');
  assert.strictEqual(hello.proto, 1);
  assert.strictEqual(hello.name, 'Here');
  const e = hello.entries['docs/Mine.verso'];
  assert.ok(e, 'the page is listed');
  for (const k of Object.keys(e)) assert.ok(['h', 'v', 't', 'd', 'by'].includes(k), `no private field "${k}" on the wire`);
  assert.match(e.h, /^[0-9a-f]{64}$/);
  assert.strictEqual(e.d, false);
});

test('a hello from protocol 1 is taken: the page is asked for in pieces from 0', () => {
  const { lib } = library();
  const link = fakeLink();
  start(lib, link);
  link.feed(V1_HELLO);
  assert.ok(link.open);
  assert.deepStrictEqual(link.sent.filter(m => m.t === 'get'), [{ t: 'get', k: 'docs/Hello.verso', at: 0 }]);
});

test('a reply in pieces (after 2.2.0: at + size) is written', () => {
  const { d, lib } = library();
  const link = fakeLink();
  start(lib, link);
  link.feed(V1_HELLO);
  const data = Buffer.from(HELLO).toString('base64');
  link.feed({ t: 'file', k: 'docs/Hello.verso', e: V1_HELLO.entries['docs/Hello.verso'], at: 0, size: Buffer.byteLength(HELLO), data });
  assert.strictEqual(page(d, 'Hello'), HELLO);
});

test('a whole-file reply from Verso 2.2.0 (no at, no size) is still written', () => {
  const { d, lib } = library();
  const link = fakeLink();
  start(lib, link);
  link.feed(V1_HELLO);
  link.feed({ t: 'file', k: 'docs/Hello.verso', e: V1_HELLO.entries['docs/Hello.verso'], data: Buffer.from(HELLO).toString('base64') });
  assert.strictEqual(page(d, 'Hello'), HELLO);
});

test('a big file arrives in two pieces and the second get asks from where the first ended', () => {
  const { d, lib } = library();
  const big = Buffer.alloc(1024 * 1024 + 10, 0x61);   // CHUNK + 10 bytes of "a"
  big.write('title: Big\n');
  const e = { h: E.sha(big), v: { [OTHER]: 1 }, t: 1, d: false, by: OTHER };
  const link = fakeLink();
  start(lib, link);
  link.feed({ t: 'hello', proto: 1, name: 'x', entries: { 'docs/Big.verso': e } });
  link.feed({ t: 'file', k: 'docs/Big.verso', e, at: 0, size: big.length, data: big.subarray(0, 1024 * 1024).toString('base64') });
  assert.deepStrictEqual(link.sent.filter(m => m.t === 'get').pop(), { t: 'get', k: 'docs/Big.verso', at: 1024 * 1024 });
  link.feed({ t: 'file', k: 'docs/Big.verso', e, at: 1024 * 1024, size: big.length, data: big.subarray(1024 * 1024).toString('base64') });
  assert.ok(fs.readFileSync(path.join(d, 'docs', 'Big.verso')).equals(big));
});

test('a get from Verso 2.2.0 (no at) gets the whole file back, without at/size', () => {
  const { d, lib } = library();
  putOld(d, 'Mine', HELLO);
  lib.scan();
  const link = fakeLink();
  start(lib, link);
  link.feed({ t: 'get', k: 'docs/Mine.verso' });
  const reply = link.sent.find(m => m.t === 'file');
  assert.deepStrictEqual(Object.keys(reply).sort(), ['data', 'e', 'k', 't']);
  assert.strictEqual(Buffer.from(reply.data, 'base64').toString(), HELLO);
  assert.strictEqual(reply.e.h, SHA);
});

test('a get in pieces gets {t, k, e, at, size, data}', () => {
  const { d, lib } = library();
  putOld(d, 'Mine', HELLO);
  lib.scan();
  const link = fakeLink();
  start(lib, link);
  link.feed({ t: 'get', k: 'docs/Mine.verso', at: 0 });
  const reply = link.sent.find(m => m.t === 'file');
  assert.deepStrictEqual(Object.keys(reply).sort(), ['at', 'data', 'e', 'k', 'size', 't']);
  assert.strictEqual(reply.at, 0);
  assert.strictEqual(reply.size, Buffer.byteLength(HELLO));
});

test('a get for a file this side lacks, or a key no peer may ask for, is answered "missing" or ignored', () => {
  const { lib } = library();
  const link = fakeLink();
  start(lib, link);
  link.feed({ t: 'get', k: 'docs/Nope.verso', at: 0 });
  assert.deepStrictEqual(link.sent.find(m => m.t === 'file'), { t: 'file', k: 'docs/Nope.verso', missing: true });
  const n = link.sent.length;
  link.feed({ t: 'get', k: 'sync/device.key', at: 0 });
  link.feed({ t: 'get', k: '../etc/passwd', at: 0 });
  assert.strictEqual(link.sent.length, n, 'nothing sent for keys outside the library');
});

test('a newer Verso: extra fields and unknown message types are ignored, the link stays up', () => {
  const { d, lib } = library();
  const link = fakeLink();
  start(lib, link);
  const e = { ...V1_HELLO.entries['docs/Hello.verso'], zz: 'from the future' };
  link.feed({ ...V1_HELLO, extra: [1, 2], entries: { 'docs/Hello.verso': e } });
  link.feed({ t: 'something-new', anything: true });
  assert.ok(link.open);
  link.feed({ t: 'file', k: 'docs/Hello.verso', e, at: 0, size: Buffer.byteLength(HELLO), data: Buffer.from(HELLO).toString('base64'), more: 1 });
  assert.strictEqual(page(d, 'Hello'), HELLO);
});

test('a different protocol number ends the link with a plain message', () => {
  const { lib } = library();
  const link = fakeLink(), said = [];
  start(lib, link, m => said.push(m));
  link.feed({ ...V1_HELLO, proto: 2 });
  assert.strictEqual(link.open, false);
  assert.ok(said.some(m => /different Verso sync version/.test(m)));
});

test('an update after the hello is taken like the hello', () => {
  const { lib } = library();
  const link = fakeLink();
  start(lib, link);
  link.feed({ t: 'hello', proto: 1, name: 'x', entries: {} });
  link.feed({ t: 'update', entries: { 'docs/Hello.verso': V1_HELLO.entries['docs/Hello.verso'] } });
  assert.deepStrictEqual(link.sent.filter(m => m.t === 'get'), [{ t: 'get', k: 'docs/Hello.verso', at: 0 }]);
});

// ------------------------------------------------------------------ framing: 4-byte length + JSON
function socketPair() {
  const s = new EventEmitter();
  s.written = []; s.ended = false;
  s.write = b => { s.written.push(Buffer.from(b)); return true; };
  s.end = () => { s.ended = true; };
  s.destroy = () => {};
  return s;
}
const frame = obj => { const b = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };

test('framing: length (4 bytes, big-endian) then UTF-8 JSON; split and joined frames both read', () => {
  const s = socketPair(), link = new Link(s), got = [];
  link.on('message', m => got.push(m));
  const two = Buffer.concat([frame({ t: 'a' }), frame({ t: 'b', x: 'é' })]);
  s.emit('data', two.subarray(0, 3));
  s.emit('data', two.subarray(3, 9));
  s.emit('data', two.subarray(9));
  assert.deepStrictEqual(got, [{ t: 'a' }, { t: 'b', x: 'é' }]);
  link.send({ t: 'hello', proto: 1 });
  const out = Buffer.concat(s.written);
  assert.strictEqual(out.readUInt32BE(0), out.length - 4);
  assert.deepStrictEqual(JSON.parse(out.subarray(4).toString('utf8')), { t: 'hello', proto: 1 });
});

test('framing: not JSON, no "t", or a frame over 8 MB ends the link', () => {
  for (const bad of [frame('not json'), frame({ x: 1 }), frame('null')]) {
    const s = socketPair(), link = new Link(s);
    s.emit('data', bad);
    assert.strictEqual(link.open, false, bad.toString());
  }
  const s = socketPair(), link = new Link(s), h = Buffer.alloc(4);
  h.writeUInt32BE(8 * 1024 * 1024 + 1);
  s.emit('data', h);
  assert.strictEqual(link.open, false);
});

// ------------------------------------------------------------- choosing what syncs (unreleased, after 2.2.1)
const { Share } = require('../sync/share');
const PEER_ID = OTHER + 'ABCDEFGHJKMNPQRSTVWXYZ0123456789ABCD';
function chosen(pick) {
  const { d, lib } = library();
  for (const n of ['Work note', 'Secret']) putOld(d, n, n + '\n');
  fs.writeFileSync(path.join(d, 'groups.json'), JSON.stringify({ groups: ['Work'], docs: { 'Work note': 'Work' } }));
  lib.scan();
  const link = fakeLink();
  syncOver(link, lib, { myName: 'Here', onHello: () => {}, onChange: () => {}, log: () => {}, tmpDir: path.join(d, 'sync', 'incoming'),
    pick: new Share(lib, PEER_ID, { pick: () => pick, onPick: () => {} }) });
  return { d, lib, link, pick };
}

test('with a choice: hello lists only what is chosen, with pick {whole, folders} and places {page: {g, t}}', () => {
  const { link } = chosen({ folders: { work: true }, pages: {} });
  const hello = link.sent[0];
  assert.strictEqual(hello.proto, 1);
  assert.deepStrictEqual(Object.keys(hello.entries), ['docs/Work note.verso']);
  assert.deepStrictEqual(hello.pick, { whole: false, folders: ['Work'] });
  assert.deepStrictEqual(hello.places, { 'Work note': { g: 'Work', t: 1 } });
  assert.ok(!JSON.stringify(link.sent).includes('Secret'));
});

test('an older Verso (no pick in its hello) gets nothing that was not chosen, and its new pages are taken', () => {
  const { d, link, pick } = chosen({ folders: {}, pages: {} });
  link.feed(V1_HELLO);
  assert.ok(!JSON.stringify(link.sent).includes('Secret'));
  assert.deepStrictEqual(link.sent.filter(m => m.t === 'get').map(m => m.k), ['docs/Hello.verso']);
  link.feed({ t: 'file', k: 'docs/Hello.verso', e: V1_HELLO.entries['docs/Hello.verso'], at: 0, size: Buffer.byteLength(HELLO), data: Buffer.from(HELLO).toString('base64') });
  assert.strictEqual(page(d, 'Hello'), HELLO);
  assert.strictEqual(pick.pages.Hello, true, 'and changes to it go back');
  link.feed({ t: 'get', k: 'docs/Secret.verso', at: 0 });
  assert.deepStrictEqual(link.sent.at(-1), { t: 'file', k: 'docs/Secret.verso', missing: true });
});

test('odd pick, places and skip messages are survived', () => {
  const { link, lib } = chosen({ folders: { work: true }, pages: {} });
  link.feed({ t: 'hello', proto: 1, name: 'x', entries: V1_HELLO.entries, pick: { whole: 'yes', folders: ['../x', 5, null, '__proto__'] }, places: { Hello: { g: '../../etc', t: 1 }, 'docs/x': 5 } });
  link.feed({ t: 'pick', pick: 7 }); link.feed({ t: 'pick' });
  link.feed({ t: 'skip', k: 'docs/x' }); link.feed({ t: 'skip', k: [5, null, '../x', 'docs/Work note.verso'] });
  assert.ok(link.open);
  assert.ok(!lib.store.loadGroups().groups.some(g => g.includes('..')));
});
