'use strict';
// The Voice add-on in the real app, with a microphone that plays a sound. Turning speech into text needs the real speech model
// (not in the repo): VERSO_VOICE_MODEL=<ggml-small-q8_0.bin or ggml-base-q8_0.bin> VERSO_VOICE_SOUND=<speech.wav> runs that part too.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, sleep } = require('./driver');
const { MODELS } = require('../../core/voice');
const MODEL = process.env.VERSO_VOICE_MODEL, SPEECH = process.env.VERSO_VOICE_SOUND;

/** A .wav of tones that come and go like words. */
function hum(seconds = 6, rate = 16000) {
  const n = seconds * rate, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i / rate * 2 * Math.PI * 220) * (Math.sin(i / rate * 9) > 0 ? 1 : 0.05)), 44 + i * 2);
  return b;
}
const wav = SPEECH || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'verso-hum-')), 'hum.wav');
if (!SPEECH) fs.writeFileSync(wav, hum());
const args = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`];
const app0 = extra => launch({ docs: { Home: 'title: Home\n\nBefore after' }, args, ...extra });
const install = app => app.eval(`(async () => { const r = await VersoApp.jpost('/api/extensions', { action: 'install', id: 'voice' }); await VersoApp.activateExtension(r.extension); })()`);
const click = (app, id) => app.eval(`document.getElementById('${id}').click()`);
const mic = app => app.eval(`navigator.mediaDevices.getUserMedia({ audio: true }).then(s => { s.getTracks().forEach(t => t.stop()); return 'yes'; }, e => e.name)`);

test('Voice: the ways in, what is missing, recording, leaving', { timeout: 120000 }, async t => {
  // a "model" of the right size that is none: everything up to the engine works
  const app = await app0({ files: { [`voice/${MODELS.basic.file}`]: Buffer.alloc(MODELS.basic.size) } });
  try {
    await t.test('the microphone is refused until Voice is there, and the camera always', async () => {
      assert.equal(await mic(app), 'NotAllowedError');
      await install(app);
      await app.until('!!window.newVoice');
      assert.equal(await mic(app), 'yes');
      assert.equal(await app.eval(`navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => 'yes', e => e.name)`), 'NotAllowedError');
      assert.equal(await app.eval(`new Promise(r => navigator.geolocation.getCurrentPosition(() => r('yes'), e => r(e.code)))`), 1);
      await app.cmd('Emulation.setFocusEmulationEnabled', { enabled: true });       // the hidden screen has no window manager to give it the focus
      assert.equal(await app.eval(`navigator.clipboard.writeText('x').then(() => navigator.clipboard.readText())`), 'x', 'copying still works');
    });
    await t.test('it is in the + menu, the File menu, the buttons, the / menu and Preferences', async () => {
      assert.ok(await app.eval(`!!document.querySelector('#toolbar [data-snippet=voice]') && !!document.querySelector('#newMenu #newVoice') && !!document.getElementById('voiceLanguage')`));
      await app.until(`desktop.menuItems().then(m => m[0].sub.some(i => i.label === 'New voice note'))`);
    });
    await t.test('the precise model comes first; it is not here: one button to get it, one to use the other', async () => {
      assert.equal(await app.eval(`localStorage.getItem('verso.voiceModel')`), null);
      await app.eval(`document.querySelector('#toolbar [data-snippet=voice]').click()`);
      await app.until(`voiceMain.textContent === 'Download (252 MB)'`);
      assert.match(await app.eval('voiceSay.textContent'), /far fewer mistakes.*not sent to anyone/);
      assert.equal(await app.eval('voiceOther.textContent'), 'Use the quick one');
      assert.ok(await app.eval('voiceNow.hidden && voiceKeepRow.hidden'));
      await click(app, 'voiceOther');
      await app.until(`voiceMain.textContent === 'Done'`);
      assert.equal(await app.eval(`localStorage.getItem('verso.voiceModel')`), 'basic');
    });
    await t.test('someone who may not download uses the model the owner has', async () => {
      await click(app, 'voiceCancel'); await app.until('voiceModal.hidden');
      await app.eval(`(localStorage.removeItem('verso.voiceModel'), window.realApi = VersoApp.api, VersoApp.api = async (...a) => { const r = await realApi(...a); return a[1] === '/api/voice' ? { json: async () => ({ ...await r.json(), may: false }) } : r; }, 1)`);
      await app.eval(`document.querySelector('#toolbar [data-snippet=voice]').click()`);
      await app.until(`voiceMain.textContent === 'Done'`);
      await app.eval('(VersoApp.api = realApi, 1)');
    });
    await t.test('it records, rests and goes on; the page can not be left meanwhile', async () => {
      await app.until('parseInt(voiceLevel.style.width) > 10');
      assert.equal(await app.eval(`navigator.wakeLock.request('screen').then(l => { l.release(); return 'awake'; }, e => e.name)`), 'awake', 'the computer does not fall asleep meanwhile');
      await app.until(`voiceTime.textContent >= '0:01'`);
      assert.equal(await app.eval('VersoApp.extHooks.mayLeave()'), false);
      await app.eval('VersoApp.newDoc()'); await sleep(200);
      assert.equal(await app.eval('VersoApp.state.current'), 'Home');
      await click(app, 'voiceOther');
      assert.equal(await app.eval('voiceSay.textContent + voiceMain.textContent + voiceOther.textContent'), 'Paused.DoneGo on');
      const was = await app.eval('voiceTime.textContent'); await sleep(600);
      await app.cmd('HeapProfiler.collectGarbage');       // the browser once cleared the microphone's parts away in a pause: "recording", and nothing was heard any more
      await sleep(600);
      assert.equal(await app.eval('voiceTime.textContent'), was);
      await click(app, 'voiceOther');
      await app.until(`voiceTime.textContent >= '0:04'`, 8000);       // not ===: a busy computer can miss a second
    });
    await t.test('a model that is damaged: said so, the recording stays, Cancel asks first', async () => {
      await click(app, 'voiceMain');
      await app.until(`voiceMain.textContent === 'Try again' && /could not be turned into text/.test(voiceSay.textContent)`, 20000);
      assert.match(await app.eval('voiceSay.textContent'), /still here/);
      await click(app, 'voiceCancel');
      assert.equal(await app.eval('voiceCancel.textContent + voiceModal.hidden'), 'Throw it away?false');
      await click(app, 'voiceCancel');
      assert.equal(await app.eval('voiceModal.hidden && !document.querySelector("iframe[title=Voice]") && VersoApp.extHooks.mayLeave()'), true);
      assert.equal(await app.eval('VersoApp.src.value'), 'title: Home\n\nBefore after');
    });
    await t.test('removing Voice removes the model', async () => {
      await app.eval(`VersoApp.jpost('/api/extensions', { action: 'remove', id: 'voice' })`);
      assert.ok(!fs.existsSync(path.join(app.data, 'voice')));
      assert.equal(await mic(app), 'NotAllowedError');
    });
    assert.deepEqual(app.console.filter(l => l.startsWith('EXCEPTION')), []);
  } finally { await app.close(); }
});

test('Voice: speech becomes text', { timeout: 180000, skip: !MODEL || !SPEECH }, async t => {
  const app = await app0({ files: { [`voice/${path.basename(MODEL)}`]: fs.readFileSync(MODEL) } });     // under its own name: either model
  try {
    await install(app);
    await app.until('!!window.newVoice');
    if (path.basename(MODEL) === MODELS.basic.file) await app.eval(`localStorage.setItem('verso.voiceModel', 'basic')`);
    let had = '';
    await t.test('in a page, at the cursor, as one step to undo', async () => {
      await app.eval(`(src => { const at = src.value.indexOf(' after'); src.focus(); src.setSelectionRange(at, at); })(VersoApp.src)`);
      await app.eval(`document.querySelector('#toolbar [data-snippet=voice]').click()`);
      await app.until(`voiceTime.textContent === '0:12'`, 30000);
      await click(app, 'voiceMain');
      const t0 = Date.now();
      await app.until('voiceModal.hidden', 60000);
      console.log(`text ${Date.now() - t0} ms after Done; ${await app.eval('navigator.hardwareConcurrency')} cores`);
      had = await app.eval('VersoApp.src.value');
      assert.match(had, /^title: Home\n\nBefore \S.*country.* after$/i);
      await app.eval('VersoApp.undo()');
      assert.equal(await app.eval('VersoApp.src.value'), 'title: Home\n\nBefore after');
    });
    await t.test('a new note, with the recording: it has a length and plays', async () => {
      await click(app, 'newVoice');
      await app.until(`voiceMain.textContent === 'Done'`, 15000);
      await app.eval('voiceKeep.checked || voiceKeep.click()');
      await app.until(`voiceTime.textContent === '0:11'`, 30000);
      await click(app, 'voiceMain');
      await app.until(`voiceModal.hidden && /^Voice note \\d{4}-\\d\\d-\\d\\d$/.test(VersoApp.state.current)`, 60000);
      const text = await app.eval('VersoApp.src.value'), name = /\naudio: (recording-[\d-]+\.webm)\n$/.exec(text)?.[1];
      assert.ok(name, text);
      assert.ok(fs.statSync(path.join(app.data, 'media', name)).size > 10000);
      const len = await app.until(`(a => a && a.readyState > 0 && a.duration)(VersoApp.frame.contentDocument.querySelector('audio'))`);
      assert.ok(len > 9 && len < 14, String(len));
      assert.equal(await app.eval(`(async a => { a.muted = true; a.currentTime = 5; await new Promise(r => a.onseeked = r); return Math.round(a.currentTime); })(VersoApp.frame.contentDocument.querySelector('audio'))`), 5);
    });
    assert.deepEqual(app.console.filter(l => l.startsWith('EXCEPTION')), []);
  } finally { await app.close(); }
});
