'use strict';
// Sync pairs the desktop app (Electron: BoringSSL) with the web app (Node: OpenSSL). The two TLS libraries
// once disagreed on Ed25519, so pairing failed only between the two apps. Run every mix for real.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// From plain Node, require('electron') is the path of the Electron program on this platform.
let ELECTRON = null;
try { ELECTRON = require('electron'); } catch { ELECTRON = null; }
const NO_ELECTRON = typeof ELECTRON !== 'string' || !fs.existsSync(ELECTRON) ? 'Electron is not installed here (npm install in desktop/)' : false;
const SIDE = path.join(__dirname, 'tls-side.js');
const RUNTIMES = { node: process.execPath, desktop: ELECTRON };

function side(runtime, args) {
  const p = spawn(RUNTIMES[runtime], [SIDE, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  const lines = [];
  let buf = '', waiters = [];
  let failed = null;
  p.on('error', e => { failed = e; waiters.forEach(w => w()); });
  p.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); waiters.forEach(w => w()); }
  });
  const next = n => new Promise((resolve, reject) => {
    const check = () => {
      if (lines.length > n) resolve(lines[n]);
      else if (failed) reject(new Error(`could not start the ${runtime} side: ${failed.message}`));
    };
    waiters.push(check); check();
    p.on('exit', () => setTimeout(() => reject(new Error(`${runtime} side exited without answering`)), 50));
  });
  return { next };
}

for (const [srv, cli] of [['desktop', 'node'], ['node', 'desktop'], ['desktop', 'desktop'], ['node', 'node']]) {
  const skip = (srv === 'desktop' || cli === 'desktop') && NO_ELECTRON;
  test(`pairing works: ${srv} shows the code, ${cli} types it`, { timeout: 30000, skip }, async () => {
    const s = side(srv, ['server']);
    const { port } = await s.next(0);
    const c = side(cli, ['client', String(port)]);
    const [a, b] = await Promise.all([s.next(1), c.next(0)]);
    assert.ok(!a.error && !b.error, `server: ${a.error || 'ok'}, client: ${b.error || 'ok'}`);
    assert.strictEqual(a.them, b.me);
    assert.strictEqual(b.them, a.me);
  });
}
