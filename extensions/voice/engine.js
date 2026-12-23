/* The speech engine (a worker): whisper.cpp as WebAssembly (whisper*.wasm, built by tools/voice). It is given the program, the
   speech model and the sound, and gives text back. Its page's rules let it load Verso's own scripts and ask for nothing else.
     { do: 'load', wasm, model, threads }                  -> { is: 'ready' }
     { do: 'text', id, sound, language, english }          -> { is: 'percent', id, percent }…, { is: 'text', id, parts: [{ text, from, to }], language }
     { do: 'language', id, sound }                         -> { is: 'language', id, language, sure }      sure: %
   sound: 16 kHz, one channel (Float32Array). language: 'auto' or a code. Anything that goes wrong: { is: 'broken', why }. */
'use strict';
let M = null, threads = 1, now = 0;
const fail = e => postMessage({ is: 'broken', why: String(e?.message || e) });

async function load(m) {
  threads = m.threads;
  importScripts(threads > 1 ? 'whisper-threads.js' : 'whisper.js');
  M = await self.VersoWhisper({ wasmBinary: m.wasm, mainScriptUrlOrBlob: 'whisper-threads.js', print() {}, printErr() {}, tell: percent => postMessage({ is: 'percent', id: now, percent }) });
  const at = M._malloc(m.model.byteLength);
  if (!at) throw new Error('not enough memory');
  M.HEAPU8.set(new Uint8Array(m.model), at);
  const ok = M._voice_load(at, m.model.byteLength);
  M._free(at);
  if (!ok) throw new Error('the speech model could not be read');
  for (let i = 0; i < 2; i++) await run(Float32Array.from({ length: 24000 }, () => Math.random() * 0.2 - 0.1), 'en', false, true);      // tools/voice/voice.cpp: warm
  postMessage({ is: 'ready' });
}

async function run(sound, language, english, warm = false) {
  const at = M._malloc(sound.length * 4), lang = M.stringToNewUTF8(language);
  if (!at) throw new Error('not enough memory');
  M.HEAPF32.set(sound, at / 4);
  const code = await new Promise(ok => { M.done = ok; M._voice_text(at, sound.length, lang, english ? 1 : 0, threads, warm ? 1 : 0); });
  M._free(at); M._free(lang);
  if (code) throw new Error('the speech model stopped (' + code + ')');
}
async function which({ id, sound }) {
  if (!M) throw new Error('not loaded');
  const at = M._malloc(sound.length * 4);
  if (!at) throw new Error('not enough memory');
  M.HEAPF32.set(sound, at / 4);
  const code = await new Promise(ok => { M.done = ok; M._voice_tongue(at, sound.length, threads); });
  M._free(at);
  if (code) throw new Error('the speech model stopped (' + code + ')');
  postMessage({ is: 'language', id, language: M.UTF8ToString(M._voice_found()), sure: M._voice_sure() });
}
async function text({ id, sound, language, english }) {
  if (!M) throw new Error('not loaded');
  now = id;
  await run(sound, language, english);
  const parts = [];
  for (let i = 0; i < M._voice_parts(); i++) parts.push({ text: M.UTF8ToString(M._voice_part(i)), from: M._voice_from(i) / 100, to: M._voice_to(i) / 100 });
  postMessage({ is: 'text', id, parts, language: M.UTF8ToString(M._voice_language()) });
}

onmessage = e => { ({ load, text, language: which })[e.data.do](e.data).catch(fail); };
