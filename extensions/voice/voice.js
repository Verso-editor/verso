/*
 * Voice add-on: speak, and the words are typed into the page (extensions/voice/manifest.json).
 *   microphone -> ear.js (pieces of 0.1 s) -> cut at a pause every 12-28 s (sound.js) -> the engine -> text
 * so most of the text is there before you press Done. The engine (engine.html, engine.js, whisper*.wasm) works in a frame that
 * can ask nothing of anyone; the speech model comes from the library (core/voice.js). The text goes in through the normal edit
 * path, so Ctrl+Z, History, Sync and locking work as for typed text. Builds on window.VersoApp (static/app.js).
 */
(() => {
  'use strict';
  const V = window.VersoApp, S = window.VersoSound, C = window.VersoConvert;
  if (!V || !S || !C || document.getElementById('voiceModal')) return;
  const $ = id => document.getElementById(id), { src, toast } = V, NEW = 'New voice note';
  const HOME = '/ext/voice/', STEP = 0.1, LONGEST = 2 * 3600;      // seconds; then it stops by itself
  const mb = n => `${Math.round(n / 1048576)} MB`;

  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-backdrop" id="voiceModal" hidden>
      <div class="modal voice-modal" id="voiceBox" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="voiceTitle">
        <header class="modal-head"><b id="voiceTitle">Voice</b><button class="find-close" id="voiceClose" data-close aria-label="Close">✕</button></header>
        <div class="voice-body">
          <div class="voice-now" id="voiceNow"><span class="voice-dot" aria-hidden="true"></span><span class="voice-time" id="voiceTime">0:00</span><span class="voice-bar" aria-hidden="true"><i id="voiceLevel"></i></span></div>
          <p id="voiceSay" role="status"></p>
          <div class="voice-text" id="voiceText" data-empty="Your words appear here while you speak, a little later than you say them."></div>
          <label class="check-row" id="voiceKeepRow"><input type="checkbox" id="voiceKeep"><span><b>Keep the recording too</b><small id="voiceKeepNote">With a player, under the text</small></span></label>
        </div>
        <footer class="voice-foot"><button class="pbtn" id="voiceCancel">Cancel</button><button class="pbtn" id="voiceOther"></button><button class="pbtn primary" id="voiceMain"></button></footer>
      </div>
    </div>`);
  const modal = $('voiceModal'), isOpen = () => !modal.hidden;

  // ------------------------------------------------------------- choices (this browser's, as in Preferences)
  const LANGUAGES = { auto: 'The one I speak (Voice hears which)', af: 'Afrikaans', ar: 'Arabic', zh: 'Chinese', cs: 'Czech', da: 'Danish', nl: 'Dutch', en: 'English', fi: 'Finnish', fr: 'French', de: 'German', el: 'Greek', he: 'Hebrew',
    hi: 'Hindi', hu: 'Hungarian', id: 'Indonesian', it: 'Italian', ja: 'Japanese', ko: 'Korean', no: 'Norwegian', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', es: 'Spanish', sw: 'Swahili', sv: 'Swedish', tr: 'Turkish', uk: 'Ukrainian', vi: 'Vietnamese' };
  const MODELS = { better: 'Precise (252 MB)', basic: 'Quick, more mistakes (78 MB)' };
  const kept = (key, list, first) => ({ get: () => { const v = localStorage.getItem(key); return Object.hasOwn(list, v ?? '') ? v : first; }, set: v => localStorage.setItem(key, v) });
  const INTO = { same: 'The language I speak', en: 'English (translated)' };
  const spoken = kept('verso.voiceLanguage', LANGUAGES, 'auto'), into = kept('verso.voiceInto', INTO, 'same'), precise = kept('verso.voiceModel', MODELS, 'better');
  window.VersoPrefs?.choice({ section: 'Voice', id: 'voiceLanguage', label: 'Language you speak', options: LANGUAGES, ...spoken, help: 'Voice hears by itself which language you speak. If it gets that wrong, for example with short notes, choose yours here.' });
  window.VersoPrefs?.choice({ section: 'Voice', id: 'voiceInto', label: 'Write it in', options: INTO, ...into, help: 'English: speak any language, and the text is in English. The translation is made on this device too, and is rougher than a real translator’s.' });
  window.VersoPrefs?.choice({ section: 'Voice', id: 'voiceModel', label: 'Speech model', options: MODELS, ...precise, help: 'The precise one makes far fewer mistakes. The quick one is for a slow computer, an older phone or a browser where the text takes too long. Each is downloaded when you first use it.' });

  // ------------------------------------------------------------- the engine
  /** The model's bytes. A web app keeps them in this browser, so they come over the network once. */
  async function modelBytes(m) {
    const url = `/api/voice/model/${m.id}?${m.sha256.slice(0, 16)}`;
    const box = window.desktop || !self.caches ? null : await caches.open('verso-voice').catch(() => null);
    let r = await box?.match(url);
    if (!r) {
      r = await V.api('GET', url);
      if (box) {
        for (const old of await box.keys()) if (old.url.includes(`/${m.id}?`)) await box.delete(old);
        await box.put(url, r.clone()).catch(() => {});       // no room: it is asked for again next time
      }
    }
    const bytes = await r.arrayBuffer();
    if (bytes.byteLength !== m.size) { await box?.delete(url); throw new Error('the speech model did not arrive completely'); }
    return bytes;
  }
  /** A running engine: { text(sound, language, english, percent) -> { parts, language }, language(sound) -> { language, sure }, close() }. */
  function startEngine(model) {
    const frame = Object.assign(document.createElement('iframe'), { src: HOME + 'engine.html', hidden: true, title: 'Voice' });
    let threads = 0, n = 0, turn = null, wait = null, ready = null, closed = false;
    const tell = (m, list) => frame.contentWindow.postMessage(m, location.origin, list);
    const load = async () => {
      const [wasm, bytes] = await Promise.all([fetch(`${HOME}whisper${threads > 1 ? '-threads' : ''}.wasm`).then(r => { if (!r.ok) throw new Error('a part of Voice is missing'); return r.arrayBuffer(); }), modelBytes(model)]);
      if (!closed) tell({ do: 'load', wasm, model: bytes, threads }, [wasm, bytes]);
    };
    const up = new Promise((ok, no) => { ready = { ok, no }; });
    up.catch(() => {});                                      // heard when the first text is asked for
    const broke = why => { ready.no(new Error(why)); wait?.no(new Error(why)); wait = null; };
    function hear(e) {
      if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
      const m = e.data;
      if (m.is === 'up') { threads = Math.max(1, Math.min(4, Math.floor(m.cores / 2))); load().catch(x => broke(x.message)); }
      else if (m.is === 'ready') ready.ok();
      else if (m.is === 'percent' && wait?.id === m.id) wait.percent?.(m.percent);
      else if ((m.is === 'text' || m.is === 'language') && wait?.id === m.id) { const w = wait; wait = null; w.ok(m); }
      else if (m.is === 'broken') broke(m.why);
    }
    addEventListener('message', hear);
    document.body.append(frame);
    /** One question at a time. */
    const ask = (q, percent) => {
      const mine = Promise.resolve(turn).catch(() => {}).then(() => up).then(() => new Promise((ok, no) => { wait = { id: ++n, ok, no, percent }; tell({ ...q, id: n }, [q.sound.buffer]); }));
      return turn = mine;
    };
    return {
      text: (sound, language, english, percent) => ask({ do: 'text', sound, language, english }, percent),
      language: sound => ask({ do: 'language', sound }),
      close() { closed = true; removeEventListener('message', hear); frame.remove(); broke('closed'); },
    };
  }
  /** What the microphone gave, as the model wants it: 16 kHz. */
  async function toModel(pieces, rate) {
    const n = pieces.reduce((a, p) => a + p.length, 0), c = new OfflineAudioContext(1, Math.max(1, Math.ceil(n * 16000 / rate)), 16000), b = c.createBuffer(1, n, rate);
    let at = 0;
    for (const p of pieces) { b.copyToChannel(p, 0, at); at += p.length; }
    const s = c.createBufferSource();
    s.buffer = b; s.connect(c.destination); s.start();
    return new Float32Array((await c.startRendering()).getChannelData(0));
  }

  // ------------------------------------------------------------- one recording
  // page: where the text goes ('' = a new note in `group`). steps: tenths of a second heard. parts: the text so far.
  let job = null;
  const at = { say: '', state: '' };
  const busy = () => !!job && isOpen() && (job.steps > 0 || !!job.parts.length) && !job.over;

  function show(state, say = '', main = '', other = '') {
    at.state = state;
    const live = state === 'record' || state === 'rest';
    $('voiceNow').hidden = !live;
    $('voiceNow').classList.toggle('rests', state === 'rest');
    $('voiceText').hidden = !(live || state === 'finish' || job?.parts.length);
    $('voiceKeepRow').hidden = !(live && job.canKeep !== 'no');
    $('voiceSay').textContent = say; $('voiceSay').hidden = !say;
    for (const [id, text] of [['voiceMain', main], ['voiceOther', other]]) { $(id).textContent = text; $(id).hidden = !text; $(id).classList.remove('confirm'); }
    $('voiceCancel').textContent = 'Cancel'; $('voiceCancel').classList.remove('confirm');
  }
  const EARLY = 20;                                       // tenths of a second with a voice in them: enough to hear a language
  const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const textSoFar = (escape = s => s) => S.write(job.parts, escape);

  function mayStart(page) {
    if (!page) { if (V.state.mayWrite) return true; toast('You can read here, but not make pages.', 5000); return false; }
    if (page === V.GUIDE) { toast('The guide cannot be changed: save a copy first'); return false; }
    return !V.noTyping();
  }
  async function open(page, group = '') {
    if (isOpen() || !mayStart(page)) return;
    const j = job = { page, group, line: S.line(q => hearOne(j, q)), fresh: !page, steps: 0, levels: [], pieces: [], parts: [], loudest: 0, language: spoken.get(), over: false,
      canKeep: !V.state.mayUpload || !window.MediaRecorder?.isTypeSupported('audio/webm;codecs=opus') ? 'no' : page && !V.docCodec.plain(page) ? 'locked' : 'yes' };
    $('voiceTitle').textContent = job.fresh ? NEW : 'Voice';
    $('voiceText').textContent = ''; $('voiceTime').textContent = '0:00'; $('voiceLevel').style.width = '0';
    $('voiceKeep').checked = job.canKeep === 'yes' && localStorage.getItem('verso.voiceKeep') === '1';
    $('voiceKeep').disabled = job.canKeep === 'locked';
    $('voiceKeepNote').textContent = job.canKeep === 'locked' ? 'Not on a locked page: a recording would not be encrypted' : 'With a player, under the text';
    show('wait', 'One moment…');
    modal.hidden = false;
    $('voiceClose').focus();
    await begin(job);
  }

  /** The one thing that is missing, or recording. */
  async function begin(j) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return show('stop', window.isSecureContext ? 'This browser can’t record sound. Try a newer one.' : 'A browser only lets a page use the microphone at a safe address: one that starts with https://');
    }
    let info;
    try { info = await (await V.api('GET', '/api/voice')).json(); } catch (e) { if (job === j) show('stuck', 'Voice could not start: ' + e.message, 'Try again'); return; }
    if (job !== j) return;
    const want = info.models.find(m => m.id === precise.get());
    if (!want.there) return setUp(j, info, want);
    j.model = want;
    await record(j);
  }
  function setUp(j, info, want) {
    const other = info.models.find(m => m.there);
    if (other && !info.may) { j.model = other; return record(j); }       // the owner chose for everyone
    if (want.got !== null) {
      show('fetch', `Downloading the speech model: ${mb(want.got)} of ${mb(want.size)}`, '', 'Stop');
      j.timer = setTimeout(() => { if (job === j) begin(j); }, 700);
    } else if (!info.may) show('stop', 'Voice needs a speech model, and it is not here yet. Ask the owner of this Verso to press Voice once and download it.');
    else {
      show('need', (info.error ? info.error + '\n\n' : '') + `To turn speech into text, Voice needs a speech model. It is downloaded once (${mb(want.size)}, from huggingface.co). ${other?.id === 'basic' ? 'It makes far fewer mistakes than the quick one you have. ' : ''}After that everything happens on this device: your voice is not sent to anyone.`,
        `Download (${mb(want.size)})`, other ? `Use the ${other.id === 'basic' ? 'quick' : 'precise'} one` : '');
      j.other = other?.id;
    }
  }
  async function fetchModel(action) {
    const j = job;
    clearTimeout(j.timer);
    try { await V.jpost('/api/voice', { action, model: precise.get() }); } catch (e) { toast(e.message, 5000); }
    if (job === j) begin(j);
  }

  const MIC = {
    NotAllowedError: window.desktop ? 'The microphone is blocked. Allow it in your system’s settings for sound or privacy, then try again.' : 'The microphone is blocked. Allow it for this page (the icon beside the address), then try again.',
    NotFoundError: 'No microphone was found. Connect one, then try again.',
    NotReadableError: 'The microphone could not be used. Perhaps another program has it: close that and try again.',
  };
  async function record(j) {
    j.engine ||= startEngine(j.model);               // gets ready while you speak
    show('wait', 'Waiting for the microphone…');
    try {
      j.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (job !== j || j.over) return hush(j);
      const c = j.sound = new AudioContext();
      await c.audioWorklet.addModule(HOME + 'ear.js');
      if (job !== j || j.over) return hush(j);
      j.rate = c.sampleRate;
      const ear = new AudioWorkletNode(c, 'verso-ear', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
      ear.port.onmessage = e => heard(j, e.data);
      const from = c.createMediaStreamSource(j.stream);
      from.connect(ear);
      j.wires = [from, ear];           // held on to: the browser clears away parts nobody holds, also in a pause, and then nothing is heard any more
      await c.resume();
      if (j.canKeep === 'yes') {
        j.tape = []; j.recorder = new MediaRecorder(j.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
        j.recorder.ondataavailable = e => j.tape.push(e.data);
        j.recorder.start(5000);
      }
      j.stream.getTracks()[0].onended = () => { if (job === j && at.state === 'record') gone(); };
      navigator.wakeLock?.request('screen').then(l => { if (j.stream) j.awake = l; else l.release(); }, () => {});      // a phone would stop listening
    } catch (e) {
      hush(j);
      if (job === j) show('stuck', MIC[e.name] || 'The microphone could not be used: ' + e.message, 'Try again');
      return;
    }
    show('record', '', 'Done', 'Pause');
    $('voiceMain').focus();
  }
  const gone = () => { toast('The microphone was disconnected. This is what you said until then.', 6000); finish(); };
  /** The microphone off. */
  function hush(j) {
    j.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    j.sound?.close().catch(() => {});
    j.awake?.release().catch(() => {});
    j.stream = j.sound = j.awake = j.wires = null;
  }
  function heard(j, piece) {
    if (job !== j || at.state !== 'record') return;
    const l = S.level(piece);
    j.steps++; j.pieces.push(piece); j.levels.push(l); j.loudest = Math.max(j.loudest, l);
    $('voiceLevel').style.width = `${Math.min(100, Math.round(Math.sqrt(l) * 180))}%`;
    if (j.steps % 5 === 0) $('voiceTime').textContent = clock(j.steps * STEP);
    const deaf = j.steps * STEP > 4 && S.silent([j.loudest]) ? 'I hear nothing. Is the microphone muted, or its volume at zero?' : '';
    if ($('voiceSay').textContent !== deaf) { $('voiceSay').textContent = deaf; $('voiceSay').hidden = !deaf; }
    const n = S.cut(j.levels, STEP, j.line.busy);
    if (n > 0) take(j, n);
    else if (j.language === 'auto' && !j.early && S.loud(j.levels) >= EARLY) j.early = whichLanguage(j, [...j.pieces]);
    if (j.steps * STEP >= LONGEST) { toast('Voice stops after two hours. Start another one to go on.', 8000); finish(); }
  }
  /** The first n steps are ready to be turned into text. */
  function take(j, n) {
    const levels = j.levels.splice(0, n), pieces = j.pieces.splice(0, n);
    if (n && !S.silent(levels)) j.line.add({ pieces, from: (j.steps - j.levels.length - n) * STEP });
  }
  /** Hearing which language it is takes as long as the text itself, so for a short note that starts while you speak. */
  async function whichLanguage(j, pieces) {
    try { return await j.engine.language(await toModel(pieces, j.rate)); } catch { return null; }       // the text will say what is wrong
  }
  async function hearOne(j, q) {
    const language = S.tongue(j.language, await j.early, at.state === 'finish');
    const r = await j.engine.text(await toModel(q.pieces, j.rate), language, into.get() === 'en', p => { j.percent = p; progress(j); });
    if (j.over || job !== j) return;
    if (j.language === 'auto' && r.parts.length) j.language = r.language;       // heard once, for the whole recording
    j.parts.push(...r.parts.map(p => ({ text: p.text, from: q.from + p.from, to: q.from + p.to })));
    $('voiceText').textContent = textSoFar();
    $('voiceText').scrollTop = 1e6;
  }
  function progress(j) { if (job === j && at.state === 'finish') $('voiceSay').textContent = j.line.left > 1 ? `Writing… ${j.line.left} parts to go` : `Writing the last part… ${j.percent} %`; }

  function pause() {
    const j = job, rest = at.state === 'record';
    if (!rest && j.stream.getTracks()[0].readyState === 'ended') return gone();       // unplugged while it was resting
    if (rest) { j.sound.suspend(); if (j.recorder?.state === 'recording') j.recorder.pause(); } else { j.sound.resume(); if (j.recorder?.state === 'paused') j.recorder.resume(); }
    j.stream.getTracks().forEach(t => { t.enabled = !rest; });
    $('voiceLevel').style.width = '0';
    if (rest) show('rest', 'Paused.', 'Done', 'Go on'); else show('record', '', 'Done', 'Pause');
  }
  async function finish() {
    const j = job;
    if (at.state === 'finish') return;
    show('finish', 'Writing…');
    if (j.recorder && j.recorder.state !== 'inactive') await new Promise(ok => { j.recorder.onstop = ok; j.recorder.stop(); });
    hush(j);
    take(j, j.levels.length);
    await listen(j);
  }
  /** Until everything is text; then it goes into the page. */
  async function listen(j) {
    const why = await j.line.empty();
    if (j.over || job !== j) return;
    if (why) {
      j.engine.close(); j.engine = null;
      return show('retry', `Your speech could not be turned into text (${why}). The recording is still here.`, 'Try again', j.parts.length ? 'Use the text there is' : '');
    }
    if (!textSoFar()) return show('stuck', 'I did not hear any words. Check the microphone and try again.', 'Try again');
    await put(j);
  }

  // ------------------------------------------------------------- into the page
  const stamp = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  async function put(j) {
    if (!j.fresh && (V.state.current !== j.page || src.readOnly)) return show('text', 'The page you started on is not open any more. Your text is still here.', 'Make a new note of it', 'Copy');
    show('finish', 'Putting it in the page…');
    let sound = '';
    const locked = !j.fresh && !V.docCodec.plain(j.page);          // asked again: it may have been locked since
    if ($('voiceKeep').checked && j.tape?.length && !j.noSound && !locked) {
      try {
        const bytes = S.withLength(new Uint8Array(await new Blob(j.tape).arrayBuffer()), Math.round(j.steps * STEP * 1000)), d = new Date();
        j.saved ||= await V.uploadMedia(new Blob([bytes], { type: 'audio/webm' }), `recording-${stamp(d)}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.webm`, j.page);
        sound = j.saved;
      } catch (e) { return job === j && show('upload', `The recording could not be saved: ${e.message}`, 'Try again', 'Only the text'); }
      if (job !== j || j.over) return;
      if (!j.fresh && V.state.current !== j.page) return put(j);
    }
    const text = textSoFar(C.escLine);
    j.over = true;                                                  // nothing is left to lose: the page may change now
    try {
      if (j.fresh) {
        const name = V.uniqueName(`Voice note ${stamp(new Date())}`);
        if (await V.newDoc(name, `title: ${name}\n\n${text}\n${sound ? `\naudio: ${sound}\n` : ''}`, j.group) === false) throw new Error('the page you have open is not saved yet');
        close();
      } else { close(); type(text, sound); }
      toast(j.fresh ? 'Your voice note is ready.' : 'Your words are in the page. Ctrl+Z takes them out again.', 4000);
    } catch (e) {
      if (e.made) { close(); return toast(`Your voice note is saved as “${e.made}”, but could not be opened: ${e.message}`, 8000); }
      j.over = false; if (job === j) show('text', `A new note could not be made: ${e.message}`, 'Try again', 'Copy');
    }
  }
  /** Where the cursor is, with the spaces and empty lines it needs there. */
  function type(text, sound) {
    const v = src.value, a = src.selectionEnd, line = v.lastIndexOf('\n', a - 1) + 1, before = v.slice(line, a), stop = v.indexOf('\n', a), after = v.slice(a, stop < 0 ? v.length : stop);
    const ind = before.match(/^\s*/)[0];
    let t = text.replace(/\n(?!\n|$)/g, '\n' + ind);
    if (before.trim() && !/\s$/.test(before)) t = ' ' + t;
    if (sound) t += `\n\n${ind}audio: ${sound}\n${after.trim() ? '\n' + ind : ''}`;
    else if (after && !/^[\s.,;:!?)]/.test(after)) t += ' ';
    V.replaceRange(a, a, t, a + t.length, a + t.length);
  }

  // ------------------------------------------------------------- the window
  function close() {
    const j = job;
    if (!j) return;
    j.over = true; job = null;
    clearTimeout(j.timer);
    if (j.recorder && j.recorder.state !== 'inactive') j.recorder.stop();
    hush(j);
    j.engine?.close();
    modal.hidden = true;
    if (src.offsetParent) src.focus();
  }
  function cancel() {
    if (at.state === 'fetch') return close();                       // the download goes on; it is there next time
    if (job && (job.steps * STEP > 3 || job.parts.length)) V.confirmClick($('voiceCancel'), 'Throw it away?', close); else close();
  }
  async function copy() {
    try { await navigator.clipboard.writeText(textSoFar()); toast('Text copied'); } catch { toast('Select the text and copy it with Ctrl+C.', 5000); }
  }
  /** From the start, in the same window. */
  function again() { const { page, group } = job; const engine = job.engine; job.engine = null; close(); open(page, group); if (job) job.engine = engine; else engine?.close(); }
  $('voiceMain').onclick = () => {
    const j = job;
    ({ need: () => fetchModel('get'), record: finish, rest: finish, stuck: again, upload: () => put(j),
      retry: () => { show('finish', 'Writing…'); j.engine = startEngine(j.model); listen(j); }, text: () => { j.fresh = true; j.page = ''; j.saved = ''; put(j); } })[at.state]?.();
  };
  $('voiceOther').onclick = () => {
    const j = job;
    ({ need: () => { precise.set(j.other); begin(j); }, fetch: () => fetchModel('stop'), record: pause, rest: pause, text: copy,
      upload: () => { j.noSound = true; put(j); }, retry: () => { j.line.drop(); put(j); } })[at.state]?.();
  };
  $('voiceKeep').onchange = e => localStorage.setItem('verso.voiceKeep', e.target.checked ? '1' : '0');
  $('voiceCancel').onclick = $('voiceClose').onclick = cancel;
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) cancel(); } });

  // another page, or closing Verso, waits until the words are in the page or thrown away
  const H = V.extHooks, { mayLeave, keepWork, restoreWork } = H;
  H.mayLeave = () => {
    if (busy()) { toast('Your words are not in the page yet: press Done or Cancel first.', 5000); return false; }
    return mayLeave?.() ?? true;
  };
  // signed out while speaking: the page reloads. The text there is waits in this tab, like typed text (app.js keepUnsaved)
  const KEPT = 'verso.voice', WHO = document.querySelector('meta[name="verso-user"]')?.content || '';
  H.keepWork = () => {
    keepWork?.();
    if (!busy() || !job.parts.length) return;
    try { sessionStorage.setItem(KEPT, JSON.stringify({ who: WHO, parts: job.parts })); job.over = true; } catch { /* full: the browser asks before it leaves */ }
  };
  H.restoreWork = async () => {
    await restoreWork?.();
    let k = null;
    try { k = JSON.parse(sessionStorage.getItem(KEPT)); } catch { /* none */ }
    if (!k || k.who !== WHO || isOpen()) return;
    sessionStorage.removeItem(KEPT);
    job = { page: '', group: '', fresh: true, steps: 0, parts: k.parts, canKeep: 'no', over: false };
    $('voiceTitle').textContent = 'Voice';
    $('voiceText').textContent = textSoFar();
    modal.hidden = false;
    show('text', 'This is what you said before you had to sign in again.', 'Make a new note of it', 'Copy');
  };
  addEventListener('verso:rename', e => { if (job?.page === e.detail.from) job.page = e.detail.to; });

  // ------------------------------------------------------------- the ways in
  const TIP = 'Speak, and your words are typed here';
  V.addSnippet(['Media', '🎙', 'Voice', 'voice', '', TIP], () => open(V.state.current));
  (document.querySelector('#toolbar [data-snippet="draw"]') || document.querySelector('#toolbar [data-snippet="upload"]')).insertAdjacentHTML('afterend', `<button data-snippet="voice" title="${TIP}">Voice</button>`);
  const btn = Object.assign(document.createElement('button'), { id: 'newVoice', textContent: NEW, onclick: () => open('') });
  btn.dataset.help = 'Speak, and your words become a new page. It is a page like any other: you can change the text and add to it.';
  $('newDoc').before(btn);
  V.menuExtras.new.push(group => [{ cmd: 'new-voice', label: group ? NEW + ' in this folder' : NEW, run: () => open('', group) }]);
  dispatchEvent(new CustomEvent('verso:newkinds'));
  if (V.state.current && sessionStorage.getItem(KEPT)) H.restoreWork();      // the editor was up before this file
})();
