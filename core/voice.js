'use strict';
/*
 * The Voice add-on's speech models (extensions/voice): fetched once, when the user presses Download, and kept in the
 * library's voice/ folder. The page reads the model from here and does the listening itself, so no sound ever comes here.
 *   GET  /api/voice                 { models: [{ id, size, there, got }], may, error }     got: bytes so far while it downloads
 *   GET  /api/voice/model/<id>      the model file
 *   POST /api/voice                 { action: 'get' | 'stop' | 'remove', model }
 * Only the files listed here can be fetched: a fixed version from a fixed address, kept only when its size and SHA-256 are
 * right. One folder for everyone in a web app with several people (the owner's); only the owner and admins may change it.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// OpenAI's Whisper models (MIT) as whisper.cpp reads them; the address names one version for good
const FROM = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
const MODELS = {
  basic: { file: 'ggml-base-q8_0.bin', size: 81768585, sha256: 'c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9' },
  better: { file: 'ggml-small-q8_0.bin', size: 264464607, sha256: '49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f' },
};
const STALL = 60000;                // no data for this long = the connection is gone
const json = (status, obj) => ({ status, body: JSON.stringify(obj), type: 'application/json' });
const err = (status, error) => json(status, { error });

/** dir: the library folder. isInstalled: is the add-on there? models, get: for the tests. */
function makeVoice({ dir, isInstalled, models = MODELS, from = FROM, get = fetch }) {
  const folder = path.join(dir, 'voice'), file = id => path.join(folder, models[id].file);
  let job = null, error = '';
  const there = id => { try { return fs.statSync(file(id)).size === models[id].size; } catch { return false; } };
  const known = id => typeof id === 'string' && Object.hasOwn(models, id);
  const state = may => ({ may, error, models: Object.keys(models).map(id => ({ id, size: models[id].size, sha256: models[id].sha256, there: there(id), got: job?.id === id ? job.got : null })) });

  async function download(j) {
    const m = models[j.id], part = file(j.id) + '.part', hash = crypto.createHash('sha256');
    let out = null, timer = null;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => j.abort.abort(new Error('The download stopped halfway. Try again.')), STALL); };
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      alive();
      const r = await get(from + m.file, { signal: j.abort.signal, redirect: 'follow' });
      if (!r.ok || !r.body) throw new Error(`The download did not work (the server said ${r.status}). Try again later.`);
      if (r.url && !r.url.startsWith('https://') && from.startsWith('https://')) throw new Error('The download was sent to an address that is not safe.');
      out = await fs.promises.open(part, 'w', 0o600);
      for await (const c of r.body) {
        alive();
        j.got += c.length;
        if (j.got > m.size) break;
        hash.update(c);
        await out.writeFile(c);
      }
      j.abort.signal.throwIfAborted();
      await out.sync(); await out.close(); out = null;
      if (j.got !== m.size || hash.digest('hex') !== m.sha256) throw new Error('What was downloaded is not the file that was expected, so it was thrown away. Try again.');
      fs.renameSync(part, file(j.id));
    } catch (e) {
      if (!j.stopped) error = e.code === 'ENOSPC' ? 'There is not enough room on the disk for the speech model.' : /^(The|What) /.test(e.message) ? e.message : 'The speech model could not be downloaded. Is there a connection to the internet?';
    } finally {
      clearTimeout(timer);
      j.abort.abort();                       // nothing more is fetched
      if (out) await out.close().catch(() => {});
      fs.rmSync(part, { force: true });
      if (job === j) job = null;
    }
  }
  const stop = () => { if (job) { job.stopped = true; job.abort.abort(); } return job?.done; };

  /** req: core/app.js's request. may: may this person download and remove models? */
  function handle(req, may = true) {
    if (!isInstalled()) return err(404, 'not found');
    const { method, path: p } = req;
    if (method === 'GET' || method === 'HEAD') {
      if (p === '/api/voice') return json(200, state(may));
      const id = p.startsWith('/api/voice/model/') ? p.slice(17) : '';
      return known(id) && there(id) ? { status: 200, type: 'application/octet-stream', headers: {}, file: file(id) } : err(404, 'That speech model is not downloaded.');
    }
    if (method !== 'POST' || p !== '/api/voice') return err(404, 'not found');
    if (!may) return err(403, 'Only the owner of this Verso, or an admin, can do that.');
    let q = null;
    try { q = JSON.parse(req.body.toString('utf8')); } catch { /* refused below */ }
    if (!q || !known(q.model)) return err(400, 'bad request');
    if (q.action === 'get') {
      if (job && job.id !== q.model) return err(409, 'Another speech model is being downloaded. Wait until it is done.');
      if (!job && !there(q.model)) {
        error = '';
        const j = job = { id: q.model, got: 0, abort: new AbortController(), stopped: false };
        j.done = download(j);
      }
    } else if (q.action === 'stop') { if (job?.id === q.model) stop(); } else if (q.action === 'remove') fs.rmSync(file(q.model), { force: true });
    else return err(400, 'bad request');
    return json(200, state(may));
  }
  /** The add-on was removed: its models go too (they can be downloaded again). */
  async function clear() {
    await stop();
    for (const id of Object.keys(models)) for (const f of [file(id), file(id) + '.part']) fs.rmSync(f, { force: true });
    try { fs.rmdirSync(folder); } catch { /* not there, or something else is in it */ }
  }
  return { handle, clear, stop };
}

module.exports = { makeVoice, MODELS };
