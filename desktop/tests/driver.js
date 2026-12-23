'use strict';
/*
 * Test driver: starts the real desktop app on a virtual display (xvfb-run) with a throwaway library
 * and profile, and talks to the page over the Chrome DevTools Protocol.
 *   const app = await launch({ docs: { Home: 'title: Home\n' } });
 *   await app.eval('VersoApp.state.current'); await app.key('p', { ctrl: true }); await app.close();
 * Never point it at the real library: VERSO_DATA is always a fresh temp folder.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// CI's job image has Electron in /opt/electron (VERSO_ELECTRON); here it is the npm one
const ELECTRON = process.env.VERSO_ELECTRON || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
const sleep = ms => new Promise(r => setTimeout(r, ms));

let started = 0;
/** args: more switches for Electron. files: { 'extensions.json': '…' } to put in the library first. */
async function launch({ docs = {}, groups = null, args = [], files = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-e2e-'));
  const saveTo = path.join(tmp, 'saved');
  fs.mkdirSync(saveTo);
  const data = path.join(tmp, 'lib'), profile = path.join(tmp, 'profile');
  fs.mkdirSync(path.join(data, 'docs'), { recursive: true });
  for (const [n, t] of Object.entries(docs)) fs.writeFileSync(path.join(data, 'docs', n + '.verso'), t);
  for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(data, n)), { recursive: true }); fs.writeFileSync(path.join(data, n), t); }
  if (groups) fs.writeFileSync(path.join(data, 'groups.json'), JSON.stringify(groups));
  const port = 9300 + Math.floor(Math.random() * 500);
  // (a display of its own for every app: files start at the same moment, and the display of an app that just closed may still be going down)
  const proc = spawn('xvfb-run', ['-a', '-n', String(100 + process.pid % 5000 * 10 + started++ % 10), '-s', '-screen 0 1400x900x24', ELECTRON, ROOT, `--remote-debugging-port=${port}`, '--no-sandbox', '--ozone-platform=x11', ...args], {
    // X11 on the virtual display: with WAYLAND_DISPLAY set, Electron would open real windows on the desktop
    env: { ...process.env, WAYLAND_DISPLAY: '', VERSO_DATA: data, VERSO_PROFILE: profile, VERSO_SAVE_TO: saveTo, VERSO_AUTOSTART_DIR: path.join(tmp, 'autostart'), VERSO_AI_AUTOSTART: '0', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });

  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(150);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page' && t.url.startsWith('verso://')); } catch { /* not up yet */ }
  }
  if (!target) { kill(proc); throw new Error('app did not start\n' + log); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map(), consoleLines = [];
  ws.onmessage = m => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.consoleAPICalled') consoleLines.push(msg.params.args.map(a => a.value ?? a.description).join(' '));
    if (msg.method === 'Runtime.exceptionThrown') consoleLines.push('EXCEPTION ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 600));
  };
  const cmd = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await cmd('Runtime.enable');

  const app = {
    data, tmp, saveTo, console: consoleLines, log: () => log, cmd,
    async eval(expr) {
      const r = await cmd('Runtime.evaluate', { expression: `(async () => (${expr}))()`, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('eval failed: ' + expr + '\n' + JSON.stringify(r.result.exceptionDetails).slice(0, 800));
      return r.result.result.value;
    },
    /** Wait until `expr` is truthy (polls every 50 ms). */
    async until(expr, ms = 5000) {
      const end = Date.now() + ms;
      for (;;) {
        const v = await app.eval(expr).catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting for: ' + expr + '\nconsole: ' + consoleLines.join('\n'));
        await sleep(50);
      }
    },
    /** A real key press. key: 'a', 'Enter', 'Escape', 'ArrowDown', 'Tab', 'F9'... */
    async key(key, { ctrl = false, shift = false, alt = false } = {}) {
      const named = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, F9: 120, F1: 112, F2: 113, Delete: 46, Home: 36, End: 35, ' ': 32 };
      const code = named[key] ?? (key.length === 1 && /[a-z0-9]/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
      const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
      const text = key.length === 1 && !ctrl && !alt ? (shift ? key.toUpperCase() : key) : key === 'Enter' ? '\r' : '';
      const base = { key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
      await cmd('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text: text || undefined, ...base });
      await cmd('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
    async type(s) { for (const ch of s) await app.key(ch); },
    async close() {
      try { ws.close(); } catch { /* gone */ }
      kill(proc);
      await sleep(200);
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
  await app.until('window.VersoApp && VersoApp.state.current');
  return app;
}

function kill(proc) { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* already gone */ } }

module.exports = { launch, sleep };
