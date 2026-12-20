'use strict';
// Help > Check for updates: version comparison, what GitHub's answers turn into, and the start-up rule.
// GitHub is faked: no test talks to the internet.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const u = require('../updates');

const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('versions compare as numbers; odd tags never count as newer', () => {
  assert.ok(u.isNewer('2.10.0', '2.9.9'));
  assert.ok(u.isNewer('v3.0.0', '2.99.99'));
  assert.ok(!u.isNewer('2.2.0', '2.2.0'));
  assert.ok(!u.isNewer('v2.2.0', '2.2.1'));
  assert.ok(!u.isNewer('2.3.0-beta', '2.2.0'));
  assert.ok(!u.isNewer('latest', '2.2.0'));
});

test('a newer release: version, plain notes, and only Verso’s own release page', async () => {
  const r = await u.check({ current: '2.2.0', fetch: reply(200, {
    tag_name: 'v2.3.0', html_url: 'https://github.com/Verso-editor/verso/releases/tag/v2.3.0',
    body: '## New\r\n- **Copy** button\n- [Docs](https://example.com)\u202e',
  }) });
  assert.strictEqual(r.status, 'newer');
  assert.strictEqual(r.latest, '2.3.0');
  assert.strictEqual(r.url, 'https://github.com/Verso-editor/verso/releases/tag/v2.3.0');
  assert.strictEqual(r.notes, 'New\n- Copy button\n- Docs');
  // a link anywhere else is replaced by the releases page
  const odd = await u.check({ current: '2.2.0', fetch: reply(200, { tag_name: '2.3.0', html_url: 'https://evil.example/x' }) });
  assert.strictEqual(odd.url, u.RELEASES);
  const sneaky = await u.check({ current: '2.2.0', fetch: reply(200, { tag_name: '2.3.0', html_url: 'https://github.com/Verso-editor/verso/releases.evil.example/' }) });
  assert.strictEqual(sneaky.url, u.RELEASES);
  for (const bad of ['https://github.com/Verso-editor/verso/releases/../../../evil/repo', 'https://x@github.com/Verso-editor/verso/releases/tag/v2', 'http://github.com/Verso-editor/verso/releases/tag/v2', 'javascript:alert(1)']) {
    const r2 = await u.check({ current: '2.2.0', fetch: reply(200, { tag_name: '2.3.0', html_url: bad }) });
    assert.strictEqual(r2.url, u.RELEASES, bad);
  }
});

test('same version, nothing published, and long notes', async () => {
  assert.strictEqual((await u.check({ current: '2.3.0', fetch: reply(200, { tag_name: 'v2.3.0' }) })).status, 'current');
  assert.strictEqual((await u.check({ current: '2.2.0', fetch: reply(404, {}) })).status, 'none');
  const long = await u.check({ current: '1.0.0', fetch: reply(200, { tag_name: 'v2.0.0', body: 'word '.repeat(1000) }) });
  assert.ok(long.notes.length <= 1202 && long.notes.endsWith(' …'));
});

test('failures come back in plain words', async () => {
  await assert.rejects(u.check({ current: '2.2.0', fetch: async () => { throw new Error('ENOTFOUND'); } }), /could not reach GitHub/);
  await assert.rejects(u.check({ current: '2.2.0', fetch: reply(403, {}) }), /try again later/);
  await assert.rejects(u.check({ current: '2.2.0', fetch: reply(500, {}) }), /GitHub answered 500/);
  await assert.rejects(u.check({ current: '2.2.0', fetch: reply(200, { tag_name: 'nonsense' }) }), /unexpected/);
  const hang = (url, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(u.check({ current: '2.2.0', fetch: hang, timeoutMs: 50 }), /did not answer in time/);
  // headers arrive, then the body stalls: the time limit still ends the check
  const stall = async () => ({ status: 200, ok: true, json: () => new Promise(() => {}) });
  await assert.rejects(u.check({ current: '2.2.0', fetch: stall, timeoutMs: 50 }), /did not answer in time/);
});

test('the request names no person: a generic app name only', async () => {
  let seen;
  await u.check({ current: '2.2.0', fetch: async (url, o) => { seen = { url, o }; return { status: 404, ok: false }; } });
  assert.strictEqual(seen.url, u.API);
  assert.strictEqual(seen.o.headers['User-Agent'], 'Verso-desktop');
});

test('start-up check: off until turned on, then at most once a day', () => {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-upd-'));
  const s = u.loadSettings(p);
  assert.deepStrictEqual(s, { auto: false, last: 0 });
  assert.ok(!u.dueAtStart(s));
  u.saveSettings(p, { auto: true, last: 0 });
  const on = u.loadSettings(p);
  assert.ok(u.dueAtStart(on));
  const now = Date.now();
  assert.ok(!u.dueAtStart({ auto: true, last: now - 60 * 60 * 1000 }, now));
  assert.ok(u.dueAtStart({ auto: true, last: now - 25 * 60 * 60 * 1000 }, now));
  assert.ok(u.dueAtStart({ auto: true, last: now + 10 * 24 * 60 * 60 * 1000 }, now), 'a clock that went back does not block it forever');
  fs.writeFileSync(path.join(p, 'updates.json'), '{"auto":"yes"}');
  assert.strictEqual(u.loadSettings(p).auto, false);
});
