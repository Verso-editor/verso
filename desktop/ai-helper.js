'use strict';
/*
 * The AI helper (ai/helper.py), started by the desktop app so the AI features work without a
 * separate install. The installer bundles ai/*.py and the language guide as plain files in
 * resources/ai (Python cannot read inside app.asar); a source checkout uses ../ai.
 *
 * - If something already answers on 127.0.0.1:8472 (a helper installed with ai/install.sh or
 *   ai/install.ps1), that one is used and nothing is started.
 * - Python 3.8+ comes from $VERSO_PYTHON, else `py -3` / `python` on Windows (pythonw.exe, so
 *   no console window), else `python3`. Without Python the AI button simply stays hidden.
 * - The helper reads the same library as the app (VERSO_DATA), keeps its settings where it
 *   always does, and logs to ai-helper.log in the app's profile folder.
 * - It is stopped when the app quits. VERSO_AI_AUTOSTART=0 turns all of this off (tests).
 */
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const PORT = 8472;
const PY_CHECK = 'import sys; sys.version_info >= (3, 8) and print(sys.executable)';

/** True when something accepts connections on 127.0.0.1:port. */
function portOpen(port, timeout = 400) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = ok => { s.destroy(); resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

function run(cmd, args) {
  return new Promise(resolve => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true }, (err, out) => resolve(err ? '' : String(out).trim()));
  });
}

/** Path of a Python 3.8+ to run the helper with, or null. On Windows the windowless pythonw.exe. */
async function findPython(env = process.env) {
  if (env.VERSO_PYTHON) return fs.existsSync(env.VERSO_PYTHON) ? env.VERSO_PYTHON : null;
  // The Microsoft Store "python" stub prints nothing and fails, so it is skipped by itself.
  // An app started from the Start menu can have a shorter PATH than a terminal, so the py
  // launcher's usual places come too (per-user and all-users installs from python.org).
  const launchers = IS_WIN ? [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Launcher', 'py.exe'),
    path.join(process.env.SystemRoot || 'C:\\Windows', 'py.exe'),
  ].filter(p => fs.existsSync(p)).map(p => [p, ['-3']]) : [];
  const tries = IS_WIN ? [['py', ['-3']], ...launchers, ['python', []]] : [['python3', []]];
  for (const [cmd, pre] of tries) {
    const exe = (await run(cmd, [...pre, '-c', PY_CHECK])).split(/\r?\n/)[0];
    if (!exe || !fs.existsSync(exe)) continue;
    if (IS_WIN) {
      const w = path.join(path.dirname(exe), 'pythonw.exe');
      if (fs.existsSync(w)) return w;
    }
    return exe;
  }
  return null;
}

/** Where the helper's files are: resources/ai when packaged, ../ai in a source checkout. */
function helperDir(resourcesPath) {
  const packed = resourcesPath && path.join(resourcesPath, 'ai');
  if (packed && fs.existsSync(path.join(packed, 'helper.py'))) return packed;
  return path.join(__dirname, '..', 'ai');
}

/**
 * Start the helper unless one is running already. Resolves to a handle with stop(), or null when
 * nothing was started. onReady() runs once the helper answers (also for one that was running).
 */
async function startHelper({ dir, library, logFile, port = PORT, env = process.env, onReady = () => {}, onShared = () => {}, log = console.error }) {
  if (env.VERSO_AI_AUTOSTART === '0') return null;
  // a helper installed on its own reads the library it was installed with, not necessarily `library`
  if (await portOpen(port)) { onShared(); onReady(); return null; }
  const helper = path.join(dir, 'helper.py');
  if (!fs.existsSync(helper)) { log(`AI helper: ${helper} not found`); return null; }
  const py = await findPython(env);
  if (!py) { log('AI helper: Python 3 not found, so the AI features stay hidden'); return null; }

  let out = 'ignore';
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); out = fs.openSync(logFile, 'w'); } catch { /* run without a log */ }
  // -I: ignore PYTHON* variables and user site-packages; -B: no __pycache__ next to the app.
  const child = spawn(py, ['-I', '-B', helper], {
    cwd: dir, windowsHide: true, stdio: ['ignore', out, out],
    env: { ...env, VERSO_DATA: library, VERSO_AI_PORT: String(port) },
  });
  if (typeof out === 'number') fs.closeSync(out);
  child.on('error', e => log(`AI helper: could not start ${py}: ${e.message}`));

  let stopped = false;
  (async () => {   // tell the page once it answers (it usually takes well under a second)
    for (let i = 0; i < 100 && !stopped && child.exitCode === null; i++) {
      if (await portOpen(port)) { onReady(); return; }
      await new Promise(r => setTimeout(r, 200));
    }
    if (!stopped) log(`AI helper did not start; see ${logFile}`);
  })();

  return {
    child,
    /** Stop the helper and anything it started (a running Claude Code request). */
    stop() {
      stopped = true;
      if (child.exitCode !== null || !child.pid) return;
      try {
        if (IS_WIN) execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true, timeout: 10000 });
        else child.kill('SIGTERM');
      } catch { /* already gone */ }
    },
  };
}

module.exports = { startHelper, findPython, helperDir, portOpen, PORT };
