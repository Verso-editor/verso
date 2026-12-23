'use strict';
// The Voice add-on without a page: its arithmetic (extensions/voice/sound.js) and the speech models (core/voice.js).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const S = require('../extensions/voice/sound.js');
const { makeVoice, MODELS } = require('../core/voice');
const { makeApp } = require('../core/app');
const { makeExtensions } = require('../core/extensions');
const { makeApi } = require('../core/api');
const { Store } = require('../core/store');
const Verso = require('../static/verso.js');
const ROOT = path.join(__dirname, '..');

const loud = n => Array(n).fill(0.1), still = n => Array(n).fill(0.001);

test('a recording is cut in a pause, never before 12 s and always before 30 s', () => {
  assert.equal(S.cut([...loud(50), ...still(10)], 0.1), -1, 'too short');
  const n = S.cut([...loud(150), ...still(6)], 0.1);
  assert.ok(n >= 150 && n <= 156, String(n));
  assert.equal(S.cut([...loud(150), ...still(6)], 0.1, true), -1, 'the engine is busy: no hurry');
  assert.ok(S.cut([...loud(220), ...still(6)], 0.1, true) > 0);
  assert.equal(S.cut(loud(200), 0.1), -1, 'someone is still talking');
  assert.equal(S.cut([...loud(150), ...still(3), ...loud(20)], 0.1), -1, 'a breath is not a pause');
  const forced = S.cut([...loud(200), 0.01, 0.01, 0.01, ...loud(77)], 0.1);
  assert.ok(forced >= 200 && forced <= 203, 'talking on and on: at the quietest moment, ' + forced);
  assert.ok(S.cut(loud(280), 0.1) > 0);
  // a noisy room: quiet is what is quiet there
  assert.ok(S.cut([...Array(150).fill(0.2), ...Array(6).fill(0.015)], 0.1) > 0);
});

test('pieces become text one at a time; a quiet start, a passing fault and a lasting one', async () => {
  const done = [], bad = new Set(['b']), now = () => Promise.resolve();
  const l = S.line(async x => { await now(); if (bad.has(x)) { bad.delete(x); throw new Error('hiccup'); } done.push(x); });
  assert.equal(await l.empty(), '', 'nothing to do is done at once');
  assert.equal(l.busy, false, 'and does not keep it from working later');
  l.add('a'); assert.equal(l.busy, true); assert.equal(await l.empty(), '');
  assert.equal(l.busy, false);
  l.add('b'); await new Promise(r => setTimeout(r, 5)); assert.equal(l.left, 1, 'it stays in line');
  l.add('c'); assert.equal(await l.empty(), '', 'the next one took it along: no trouble left to report');
  assert.deepEqual(done, ['a', 'b', 'c']);
  let ok = false;
  const m = S.line(async x => { await now(); if (!ok) throw new Error('gone'); done.push(x); });
  m.add('d'); assert.equal(await m.empty(), 'gone'); assert.equal(m.left, 1);
  ok = true; assert.equal(await m.empty(), '', 'tried again'); assert.equal(done.pop(), 'd');
  ok = false; m.add('e'); await m.empty(); m.drop(); assert.equal(m.left, 0); assert.equal(await m.empty(), '');
});

test('which language: what was heard early only counts when someone waits, and only when it was sure', () => {
  assert.equal(S.tongue('auto', { language: 'en', sure: 97 }, true), 'en');
  assert.equal(S.tongue('auto', { language: 'cy', sure: 62 }, true), 'auto');
  assert.equal(S.tongue('auto', { language: 'nl', sure: 97 }, false), 'auto', 'still speaking: the whole piece says more');
  assert.equal(S.tongue('auto', null, true), 'auto');
  assert.equal(S.tongue('af', { language: 'nl', sure: 99 }, true), 'af', 'the choice stays');
  assert.equal(S.loud([...still(25), ...loud(3)]), 3, 'a cough is not two seconds of speech');
});

test('nothing said is nothing to listen to', () => {
  assert.equal(S.silent(still(100)), true);
  assert.equal(S.silent([...still(50), 0.05]), false);
  assert.equal(S.level(new Float32Array(100)), 0);
  assert.ok(Math.abs(S.level(new Float32Array(100).fill(-0.5)) - 0.5) < 1e-6);
});

test('text: pieces become sentences, a long silence a new paragraph, noises nothing', () => {
  const p = (text, from, to) => ({ text, from, to });
  assert.equal(S.write([p(' Buy milk.', 0, 2), p(' And bread.', 2.2, 4), p(' Call Ann.', 7, 9)]), 'Buy milk. And bread.\n\nCall Ann.');
  assert.equal(S.write([p(' [BLANK_AUDIO]', 0, 2), p('(music)', 2, 3), p(' ...', 3, 4)]), '');
  assert.equal(S.write([p('你好。', 0, 1), p('再见。', 1, 2)]), '你好。再见。');
});

test('what is said is never read as Verso’s own signs', () => {
  const { escLine } = require('../static/convert.js');
  for (const said of ['note: buy milk', '1. first', 'a *star* and [red: x]', '# one', 'set x = 5', '5 / 6 and /that/']) {
    const html = Verso.render(S.write([{ text: said, from: 0, to: 1 }], escLine)).html;
    assert.equal(html.replace(/<[^>]+>/g, '').replace(/\u200b/g, '').trim(), said);
    assert.doesNotMatch(html, /<(aside|ol|strong|em|h1|span)/);
  }
});

test('.webm: the length is written in, and anything else is left as it is', () => {
  const el = (id, body, unknown) => Buffer.concat([Buffer.from(id, 'hex'), unknown ? Buffer.from('01ffffffffffffff', 'hex') : Buffer.from([0x80 | body.length]), body]);
  const info = el('1549a966', Buffer.concat([el('2ad7b1', Buffer.from([15, 66, 64])), el('4d80', Buffer.from('Chrome'))]));
  const head = el('1a45dfa3', Buffer.from('4282847765626d', 'hex')), rest = Buffer.from('1654ae6b83ffffff', 'hex');
  const file = new Uint8Array(Buffer.concat([head, el('18538067', Buffer.concat([info, rest]), true)]));
  const out = Buffer.from(S.withLength(file, 12345));
  assert.equal(out.length, file.length + 7 + 11);
  const at = out.indexOf(Buffer.from('448988', 'hex'));
  assert.equal(out.readDoubleBE(at + 3), 12345);
  assert.deepEqual(out.subarray(at + 11), rest, 'and the sound follows');
  assert.deepEqual(S.withLength(new Uint8Array(out), 1), new Uint8Array(out), 'not twice');
  // Firefox leaves room for it: a length of 0, to be filled in
  const room = new Uint8Array(Buffer.concat([head, el('18538067', Buffer.concat([el('1549a966', Buffer.concat([el('2ad7b1', Buffer.from([15, 66, 64])), el('4489', Buffer.alloc(8))])), rest]), true)]));
  const full = Buffer.from(S.withLength(room, 12345));
  assert.equal(full.length, room.length);
  assert.equal(full.readDoubleBE(full.indexOf(Buffer.from('448988', 'hex')) + 3), 12345);
  for (const odd of [new Uint8Array(0), new Uint8Array([1, 2, 3]), file.slice(0, 20), new Uint8Array(Buffer.from('RIFF....WAVE'))]) assert.equal(S.withLength(odd, 5), odd);
});

// ------------------------------------------------------------- the speech models
const body = crypto.randomBytes(300000), sha256 = crypto.createHash('sha256').update(body).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verso-voice-'));
async function site(answer) {
  const s = http.createServer(answer);
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { from: `http://127.0.0.1:${s.address().port}/`, stop: () => { s.closeAllConnections(); s.close(); } };
}
const post = q => ({ method: 'POST', path: '/api/voice', body: Buffer.from(JSON.stringify(q)) }), ask = { method: 'GET', path: '/api/voice' };
const said = r => JSON.parse(r.body);
async function settled(v) { for (let i = 0; i < 200; i++) { const m = said(v.handle(ask)).models[0]; if (m.got === null) return m; await new Promise(r => setTimeout(r, 20)); } throw new Error('still downloading'); }

test('a speech model: downloaded when asked, only the right file is kept, and it goes with the add-on', async () => {
  let give = body;
  const s = await site((q, r) => r.end(give)), dir = tmp(), models = { basic: { file: 'm.bin', size: body.length, sha256 } };
  let on = true;
  const v = makeVoice({ dir, isInstalled: () => on, models, from: s.from });
  assert.equal(said(v.handle(ask)).models[0].there, false);
  assert.equal(v.handle({ method: 'GET', path: '/api/voice/model/basic' }).status, 404);
  assert.ok(!fs.existsSync(path.join(dir, 'voice')), 'looking downloads nothing');

  for (const wrong of [Buffer.concat([body, Buffer.from('x')]), body.subarray(1), Buffer.from(body).fill(0, 5, 6)]) {
    give = wrong;
    v.handle(post({ action: 'get', model: 'basic' }));
    assert.equal((await settled(v)).there, false);
    assert.match(said(v.handle(ask)).error, /not the file that was expected/);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'voice')), []);
  }
  give = body;
  assert.equal(v.handle(post({ action: 'get', model: 'basic' }), false).status, 403, 'someone who may not');
  assert.equal(said(v.handle(ask, false)).may, false);
  v.handle(post({ action: 'get', model: 'basic' }));
  assert.equal((await settled(v)).there, true);
  assert.equal(said(v.handle(ask)).error, '');
  assert.deepEqual(fs.readFileSync(v.handle({ method: 'GET', path: '/api/voice/model/basic' }).file), body);

  for (const q of [{ action: 'get', model: '../x' }, { action: 'get', model: 'constructor' }, { action: 'get' }, { action: 'other', model: 'basic' }]) assert.equal(v.handle(post(q)).status, 400);
  assert.equal(v.handle({ method: 'GET', path: '/api/voice/model/../../docs/x' }).status, 404);
  on = false;
  assert.equal(v.handle(ask).status, 404, 'not installed');
  await v.clear();
  assert.ok(!fs.existsSync(path.join(dir, 'voice')));
  s.stop();
});

test('a download that is stopped or breaks leaves nothing behind', async () => {
  const s = await site((q, r) => { r.writeHead(200, { 'Content-Length': body.length }); r.write(body.subarray(0, 100000)); }), dir = tmp();
  const v = makeVoice({ dir, isInstalled: () => true, models: { basic: { file: 'm.bin', size: body.length, sha256 } }, from: s.from });
  v.handle(post({ action: 'get', model: 'basic' }));
  while (!said(v.handle(ask)).models[0].got) await new Promise(r => setTimeout(r, 10));
  v.handle(post({ action: 'stop', model: 'basic' }));
  assert.equal((await settled(v)).there, false);
  assert.equal(said(v.handle(ask)).error, '', 'stopping is not an error');
  v.handle(post({ action: 'get', model: 'basic' }));
  while (!said(v.handle(ask)).models[0].got) await new Promise(r => setTimeout(r, 10));
  s.stop();
  assert.equal((await settled(v)).there, false);
  assert.match(said(v.handle(ask)).error, /connection/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'voice')), []);
});

test('the real models: a fixed version at a safe address', () => {
  const src = fs.readFileSync(path.join(ROOT, 'core/voice.js'), 'utf8');
  assert.match(src, /https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\//);
  for (const m of Object.values(MODELS)) assert.match(m.sha256, /^[0-9a-f]{64}$/);
});

test('the engine’s files say what it may do: run its program, reach nobody', async () => {
  const store = new Store(tmp()), ext = makeExtensions(path.join(ROOT, 'extensions'), store);
  const app = makeApp({ store, api: makeApi(store, ext), ext, staticDirs: [path.join(ROOT, 'static')] });
  const get = p => app({ method: 'GET', path: p, header: () => null });
  assert.equal((await get('/ext/voice/engine.js')).status, 404, 'not before it is installed');
  ext.post({ action: 'install', id: 'voice' });
  for (const f of ['engine.html', 'engine.js', 'whisper.js', 'whisper-threads.js']) {
    const r = await get('/ext/voice/' + f), csp = r.headers['Content-Security-Policy'];
    assert.equal(r.status, 200, f);
    assert.match(csp, /default-src 'none'/); assert.match(csp, /'wasm-unsafe-eval'/); assert.doesNotMatch(csp, /connect-src|unsafe-inline|https?:/);
    assert.match(r.headers['Document-Isolation-Policy'], /^isolate-and-credentialless$/);
  }
  assert.doesNotMatch((await get('/ext/voice/voice.js')).headers['Content-Security-Policy'], /wasm/);
  assert.doesNotMatch((await get('/')).headers['Content-Security-Policy'], /wasm/, 'the editor itself may not');
});

test('the speech engine is the one its page and its build script name', () => {
  const dir = path.join(ROOT, 'extensions/voice'), page = fs.readFileSync(path.join(dir, 'README.txt'), 'utf8'), build = fs.readFileSync(path.join(ROOT, 'tools/voice/build.sh'), 'utf8');
  for (const f of ['whisper.js', 'whisper.wasm', 'whisper-threads.js', 'whisper-threads.wasm']) {
    const sum = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
    assert.ok(page.includes(`${sum}  ${f}\n`), f);
  }
  const [, tag, commit] = build.match(/^TAG=(\S+) COMMIT=(\w{40})$/m);
  assert.ok(page.includes(tag) && page.includes(commit));
});

test('audio: a player, also in Markdown', () => {
  assert.match(Verso.render('audio: talk.webm | Tuesday').html, /<figure [^>]*class="figure figure-audio"><audio controls preload="metadata" src="[^"]*talk\.webm"><\/audio><figcaption>Tuesday<\/figcaption>/);
  assert.match(Verso.render('audio: javascript:alert(1)').html, /src="(#|[^"]*media[^"]*)"/);
  assert.match(Verso.toMarkdown('audio: talk.webm'), /^\[Listen to the recording\]\(media\/talk\.webm\)/);
});
