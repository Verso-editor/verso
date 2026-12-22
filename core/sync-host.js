'use strict';
/*
 * The Sync add-on: runs the sync engine (sync/agent.js) inside this process while the add-on is installed,
 * and answers GET/POST /api/sync for the editor. The desktop app and the web app's core (core/serve.js)
 * both use it, so both run the engine the same way.
 */
const path = require('path');

const AGENT = path.join(require('./paths').SYNC, 'agent.js');
const OPS = new Set(['setName', 'renameDevice', 'remove', 'setRelay', 'pause', 'resume', 'invite', 'cancelInvite',
  'join', 'clearPairing', 'syncNow', 'choose', 'mark']);
const json = (status, obj) => ({ status, body: JSON.stringify(obj), type: 'application/json' });

/** app: 'desktop' or 'web' (the engine tells other devices what this one is). */
function makeSyncHost({ dir, isInstalled, app = 'desktop' }) {
  let agent = null, failed = '', paused = false;
  try { require(AGENT).Agent.upgrade(dir); } catch (e) { console.error('sync:', e.message); }
  function ensure() {
    if (paused) return;
    const want = isInstalled();
    if (want && !agent) {
      try {
        const { Agent } = require(AGENT);
        const a = new Agent(dir, app);
        agent = a;
        failed = '';
        a.start().catch(e => {        // e.g. the sync folder can't be written: try again on the next ensure()
          console.error('sync:', e);
          failed = e.message;
          if (agent === a) { a.stop(); agent = null; }
        });
      } catch (e) { failed = e.message; agent = null; console.error('sync:', e); }
    } else if (!want && agent) { agent.stop(); agent = null; }
  }
  const timer = setInterval(ensure, 10000);
  timer.unref();

  /** /api/sync for the editor. */
  async function handle(method, body, header) {
    if (!isInstalled()) return json(404, { error: 'not installed' });
    ensure();
    if (!agent) return json(200, { available: false, why: `The sync engine could not start: ${failed || 'unknown problem'}` });
    if (method === 'GET') {
      try { return json(200, { available: true, ...(await agent.call('state')), marks: await agent.call('marks') }); }
      catch (e) { return json(200, { available: true, running: false, why: e.message }); }
    }
    if (method !== 'POST' || header('X-Verso') !== '1') return json(405, { error: 'method not allowed' });
    let req;
    try { req = JSON.parse(body.toString('utf8') || '{}'); } catch { return json(400, { error: 'bad json' }); }
    if (!req || !OPS.has(req.action)) return json(400, { error: 'bad request' });
    const args = {};
    if (req.pick && typeof req.pick === 'object') args.pick = req.pick;      // checked field by field in sync/picks.js
    if (req.base && typeof req.base === 'object') args.base = req.base;      // the choice as it was when the window opened
    if (typeof req.on === 'boolean') args.on = req.on;
    for (const k of ['name', 'id', 'url', 'code', 'page', 'folder']) if (typeof req[k] === 'string') args[k] = req[k].slice(0, 1000);
    try { return json(200, { ok: true, result: await agent.call(req.action, args) }); }
    catch (e) { return json(400, { error: e.message }); }
  }
  /** A page or folder was renamed, moved or removed in the app: what syncs follows it. */
  function moved(m) {
    try { if (agent) agent.moved(m); else require(AGENT).Agent.movedWithout(dir, m); } catch (e) { console.error('sync:', e.message); }   // never in the way of the rename itself
  }
  function stop() { clearInterval(timer); if (agent) agent.stop(); agent = null; }
  /** Stop the engine for a while (the library is being copied); resume() starts it again if still installed. */
  function pause() { paused = true; if (agent) agent.stop(); agent = null; }
  function resume() { paused = false; ensure(); }
  return { ensure, handle, moved, stop, pause, resume };
}

module.exports = { makeSyncHost };
