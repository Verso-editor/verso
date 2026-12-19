'use strict';
// The desktop app's AI helper launcher (ai-helper.js), with the real ai/helper.py on a free port.
// Skipped where no Python 3 is installed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { startHelper, findPython, helperDir, portOpen } = require('../ai-helper');

const AI_DIR = path.join(__dirname, '..', '..', 'ai');

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
function status(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/status', headers: { Origin: 'verso://app', 'X-Verso-AI': '1' } }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ code: res.statusCode, data: JSON.parse(body) }));
    }).on('error', reject);
  });
}
async function waitFor(fn, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await new Promise(r => setTimeout(r, 100)); }
  return false;
}
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'verso-aih-')); }

test('starts the bundled helper for the app library, says when it is ready, stops it on quit', async t => {
  if (!await findPython()) return t.skip('no Python 3 here');
  const d = tmp(), port = await freePort();
  let ready = 0;
  const h = await startHelper({
    dir: AI_DIR, library: path.join(d, 'lib'), logFile: path.join(d, 'profile', 'ai-helper.log'), port,
    env: { ...process.env, VERSO_AI_DATA: path.join(d, 'ai-data') }, onReady: () => { ready++; }, log: () => {},
  });
  try {
    assert.ok(h, 'a helper was started');
    assert.ok(await waitFor(() => ready === 1), 'onReady ran once the helper answered');
    const s = await status(port);
    assert.strictEqual(s.code, 200);
    assert.strictEqual(s.data.enabled, false, 'AI stays off until turned on');
    assert.match(fs.readFileSync(path.join(d, 'profile', 'ai-helper.log'), 'utf8'), /verso-ai on .*lib/);
  } finally {
    h && h.stop();
  }
  assert.ok(await waitFor(async () => !await portOpen(port)), 'stopped with the app');
  fs.rmSync(d, { recursive: true, force: true });
});

test('uses a helper that is already running instead of starting another', async () => {
  const srv = net.createServer(s => s.end()).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  let ready = 0;
  const h = await startHelper({ dir: AI_DIR, library: 'x', logFile: 'x', port: srv.address().port, onReady: () => { ready++; } });
  srv.close();
  assert.strictEqual(h, null);
  assert.strictEqual(ready, 1);
});

test('VERSO_AI_AUTOSTART=0 starts nothing', async () => {
  const h = await startHelper({ dir: AI_DIR, library: 'x', logFile: 'x', port: await freePort(), env: { VERSO_AI_AUTOSTART: '0' } });
  assert.strictEqual(h, null);
});

test('helper files: resources/ai when packaged, ../ai in a checkout', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'ai'));
  fs.writeFileSync(path.join(d, 'ai', 'helper.py'), '');
  assert.strictEqual(helperDir(d), path.join(d, 'ai'));
  assert.strictEqual(helperDir(path.join(d, 'nowhere')), AI_DIR);
  fs.rmSync(d, { recursive: true, force: true });
});
