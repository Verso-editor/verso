'use strict';
/*
 * Takes every picture in docs/screenshots again (README and website), from a library with made-up pages, so they always
 * show the Verso that is in this folder.   node tools/screenshots.js [FOLDER [quick]]      (quick = without demo.gif and the phone)
 * Needs Chromium, Python 3 and ffmpeg (for demo.gif). Look at the pictures before you commit them.
 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs/screenshots'));
const Verso = require('../static/verso.js'), Drawing = require('../extensions/draw/drawing.js'), { MODELS } = require('../core/voice.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-shots-')), PORT = 8491, DEBUG = 9791;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const DOCS = {
  'Ideas': 'title: Ideas\n',
  'Meeting notes': 'title: Meeting notes\ntags: work, planning\n\n[ ] Send the agenda\n',
  'Reading list': 'title: Reading list\ntags: personal\n\n[ ] Finish the novel\n',
  'Pancakes': 'title: Pancakes\ntags: recipes, personal\n\n[ ] Buy eggs\n',
  'Launch status': `title: Launch status
tags: work

table: Who does what | striped
  Name | Role | Open tasks
  Ann | Product | 12
  Ben | Design | 8
  Cleo | Engineering | 21

diagram: Release flow | right
  Code -> Tests
  Tests -> Build: nightly
  Build -> Beta users
  Build ..> Store: on launch day
  Build | blue round
  Store | purple

cards:
  card: On track | green
    Beta feedback is in.
  card: At risk | orange
    Store review takes a week.
`,
  'Product launch': `title: Product launch
subtitle: Everything we need for the spring release
tags: work, planning

tip: The launch date is fixed. Scope is not: cut features before you cut testing.

# Plan

steps:
  step: Beta
    Invite 200 early users and collect feedback.
  step: Polish
    Fix the top ten issues from the beta.
  step: Launch
    Publish the release notes and the blog post.

# Team

table: Who does what | striped
  Name | Role | Tasks
  Ann | Product | 12
  Ben | Design | 8
  Cleo | Engineering | 21

# How it fits together

diagram: Release flow | right
  Code -> Tests -> Build: nightly
  Build -> Beta users
`,
  'Weekend in the mountains': `# Weekend in the mountains

Two nights at the cabin, back on Sunday.

note: Check the road is open before we leave.

## Packing

[x] Hiking boots
[x] Rain jackets
[ ] Camera and charger
[ ] Snacks for the trail

## Plan

table:
  Day | What
  Fri | Drive up, dinner by the fire
  Sat | Hike to the falls
  Sun | Slow breakfast, drive home
`,
  'Trail map': trailMap(),
};
const GROUPS = { groups: ['Home', 'Work'], docs: { 'Pancakes': 'Home', 'Reading list': 'Home', 'Weekend in the mountains': 'Home', 'Trail map': 'Home', 'Meeting notes': 'Work', 'Product launch': 'Work', 'Launch status': 'Work' } };
const SPOKEN = 'For the cabin: we take two cars, and Ben brings the tent. Ask Cleo about the maps, and buy snacks for the trail on Thursday.';
const TYPED = `title: Weekend trip

tip: Leave before five.

# The plan

steps:
  step: Friday
    Drive up to the cabin.
  step: Saturday
    Walk to the lake.

table: Packing | striped
  Who | Brings
  Ann | Food
  Ben | Tent
`;

/** A handwritten note: a little map. Letters are pen lines through points on a box one letter wide and high (y 0 = top of a tall letter). */
function trailMap() {
  const L = {
    a: [[[.6, .5], [.3, .42], [.05, .7], [.2, 1], [.5, .85], [.62, .5], [.6, .85], [.8, 1]]], b: [[[.1, 0], [.1, .5], [.1, 1], [.45, .95], [.6, .7], [.35, .5], [.12, .7]]],
    c: [[[.6, .55], [.35, .42], [.05, .72], [.25, 1], [.65, .9]]], e: [[[.08, .74], [.55, .66], [.4, .42], [.1, .55], [.12, .92], [.6, .95]]],
    f: [[[.6, .08], [.38, 0], [.28, .3], [.28, 1]], [[.05, .48], [.55, .44]]], h: [[[.1, 0], [.1, .5], [.1, 1], [.15, .65], [.4, .45], [.55, .65], [.6, 1]]],
    i: [[[.2, .48], [.2, .8], [.35, 1]], [[.22, .22], [.23, .24]]], k: [[[.1, 0], [.1, .5], [.1, 1]], [[.55, .45], [.13, .72], [.35, .8], [.6, 1]]], l: [[[.2, 0], [.18, .5], [.2, .9], [.4, 1]]],
    m: [[[.05, .48], [.08, 1], [.15, .55], [.35, .48], [.4, 1], [.48, .55], [.7, .48], [.75, 1]]], n: [[[.1, .48], [.12, 1], [.2, .6], [.45, .45], [.55, .7], [.6, 1]]],
    o: [[[.35, .45], [.05, .7], [.3, 1], [.6, .72], [.35, .45], [.45, .47]]], r: [[[.12, .48], [.14, 1], [.2, .62], [.5, .46]]], s: [[[.5, .52], [.25, .44], [.15, .6], [.5, .82], [.35, 1], [.05, .92]]],
    t: [[[.3, .1], [.27, .6], [.32, .95], [.55, .97]], [[.05, .42], [.58, .38]]], u: [[[.1, .48], [.12, .9], [.4, .98], [.55, .5], [.56, .85], [.72, 1]]],
    w: [[[.05, .48], [.2, 1], [.38, .55], [.55, 1], [.75, .46]]], 4: [[[.4, 0], [.05, .65], [.7, .62]], [[.5, .35], [.5, 1]]], T: [[[.0, .06], [.75, 0]], [[.38, .03], [.36, 1]]], ' ': [],
  };
  const strokes = [], ink = '#1f2937';
  const line = (pts, color = ink, size = 4, extra = {}) => strokes.push({ tool: 'pen', size, color, pts: pts.flatMap(([x, y], i) => [x, y, 4 + Math.round(2 * Math.sin(i * 1.7))]), ...extra });
  const write = (text, x, y, h, color, size) => {
    for (const ch of text) { for (const s of L[ch]) line(s.map(([a, b]) => [x + a * h * .62 + (1 - b) * h * .1, y + b * h]), color, size); x += h * (ch === 'm' ? .56 : ' i'.includes(ch) ? .3 : 'lrt'.includes(ch) ? .36 : .5); }
  };
  const shape = (kind, a, b, color, size, solid) => strokes.push({ tool: 'pen', size, color, pts: Drawing.shape(kind, a, b), ...(solid ? { solid: true } : {}) });
  write('Trail to the falls', 90, 60, 74, ink, 6);
  strokes.push({ tool: 'marker', size: 6, color: '#facc15', pts: [92, 158, 4, 330, 152, 4, 590, 156, 4] });
  shape('triangle', [560, 260], [760, 440], '#16a34a', 4, true); shape('triangle', [690, 220], [920, 440], '#16a34a', 4, true);
  shape('circle', [330, 470], [610, 590], '#2563eb', 4, true); write('lake', 420, 500, 56, '#ffffff', 5);
  shape('box', [110, 380], [220, 470], '#dc2626', 5); line([[92, 384], [165, 318], [238, 382]], '#dc2626', 5); shape('box', [150, 415], [182, 470], '#dc2626', 4);
  write('cabin', 110, 490, 52, '#dc2626', 5);
  for (let i = 0; i < 11; i++) { const t = i / 11, q = t + .05, at = k => [240 + 560 * k, 415 - 60 * Math.sin(k * 5) - 30 * k]; line([at(t), at(q)], ink, 5); }
  shape('arrow', [790, 425], [850, 470], ink, 5); write('falls', 850, 480, 56, '#2563eb', 5);
  write('4 km', 330, 268, 52, ink, 5); write('lunch here', 655, 560, 48, '#dc2626', 5); shape('arrow', [645, 598], [605, 575], '#dc2626', 5);
  for (const s of strokes) if (s.pts[1] > 210) for (let i = 1; i < s.pts.length; i += 3) s.pts[i] -= 60;      // the map, closer to its title
  return `title: Trail map\n\n${Verso.ink.write({ paper: 'squared', w: 1000, h: 900, pics: [], strokes: strokes.map(s => ({ ...s, pts: s.pts.map(n => Math.round(n * 2) / 2) })) })}\n`;
}

(async () => {
  fs.mkdirSync(path.join(TMP, 'lib/docs'), { recursive: true });
  Object.entries(DOCS).forEach(([n, t], i) => {      // a second apart, so the page list has the same order every time
    const f = path.join(TMP, 'lib/docs', n + '.verso'), when = Date.now() / 1000 - 20 + i;
    fs.writeFileSync(f, t); fs.utimesSync(f, when, when);
  });
  fs.writeFileSync(path.join(TMP, 'lib/groups.json'), JSON.stringify(GROUPS));
  const server = spawn('python3', [path.join(ROOT, 'server.py')], { env: { ...process.env, VERSO_PORT: PORT, VERSO_DATA: path.join(TMP, 'lib') }, stdio: 'ignore' });
  const chrome = spawn('chromium-browser', ['--headless', '--user-data-dir=' + path.join(TMP, 'chrome'), '--remote-debugging-port=' + DEBUG, '--hide-scrollbars', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', 'about:blank'], { stdio: 'ignore', detached: true });
  try {
    let page;
    for (let i = 0; i < 80 && !page; i++) { await sleep(250); try { page = (await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json()).find(x => x.type === 'page'); } catch { /* not up yet */ } }
    const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map();
    await new Promise(r => { ws.onopen = r; });
    let id = 0;
    ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
    const cmd = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const run = async e => {
      const r = (await cmd('Runtime.evaluate', { expression: `(async () => (${e}))()`, awaitPromise: true, returnByValue: true })).result;
      if (r.exceptionDetails) throw new Error(e + '\n' + JSON.stringify(r.exceptionDetails).slice(0, 500));
      return r.result.value;
    };
    const until = async e => { for (let i = 0; i < 80; i++) { if (await run(e).catch(() => 0)) return; await sleep(100); } throw new Error('waited too long for ' + e); };
    const picture = async file => fs.writeFileSync(file, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    const shot = async name => { await sleep(900); await picture(path.join(OUT, name + '.png')); console.log(name); };
    const size = (width, height, deviceScaleFactor, mobile) => cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
    const dark = on => cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: on ? 'dark' : 'light' }] });
    const go = async () => { await cmd('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }); await sleep(500); await until('window.VersoApp && VersoApp.state.current'); };
    const look = async (id_, face) => { await run(`VersoApp.pickLook('${id_}')`); await run(`document.querySelector('[data-type-pick=${face}]').click()`); };
    const top = () => run(`(() => { VersoApp.src.scrollTop = 0; document.getElementById('preview').contentDocument.scrollingElement.scrollTo({ top: 0, behavior: 'instant' }); })()`);
    const pair = async name => { await sleep(500); await top(); await shot(name); };      // Write and Read, both from the start of the page
    const open = async (name, view) => { await run(`VersoApp.openDoc('${name}')`); await run(`VersoApp.setView('${view}')`); };

    await size(1440, 900, 1, false); await dark(false); await go();
    for (const x of ['draw', 'manuscript', 'letterpress']) await run(`VersoApp.jpost('/api/extensions', { id: '${x}', action: 'install' }).then(() => 1)`);
    await go();
    // the same page in every look, light and dark (the website shows them in pairs)
    await open('Product launch', 'split'); await pair('editor'); await dark(true); await pair('notebook-dark');
    await look('manuscript', 'newsreader'); await pair('dark'); await dark(false); await pair('manuscript-light');
    await look('letterpress', 'bricolage'); await pair('letterpress-light'); await dark(true); await pair('letterpress-dark');
    await dark(false); await open('Launch status', 'read'); await shot('read');
    await look('notebook', 'nunito');
    await open('Trail map', 'write'); await sleep(500); await shot('handwritten');

    // Voice while it records. The microphone is the browser's test one and the speech model an empty file of the right size, so the words are put there by hand.
    fs.mkdirSync(path.join(TMP, 'lib/voice'), { recursive: true });
    const model = path.join(TMP, 'lib/voice', MODELS.better.file); fs.writeFileSync(model, ''); fs.truncateSync(model, MODELS.better.size);
    const voice = action => run(`VersoApp.jpost('/api/extensions', { id: 'voice', action: '${action}' }).then(() => 1)`);
    await voice('install'); await size(960, 600, 1.5, false); await go(); await open('Weekend in the mountains', 'split');
    await run(`document.getElementById('newVoice').click()`); await until(`document.getElementById('voiceMain').textContent === 'Done'`);
    await run(`document.getElementById('voiceText').textContent = ${JSON.stringify(SPOKEN)}`);
    await sleep(8000); await until(`parseInt(document.getElementById('voiceLevel').style.width) > 30`); await picture(path.join(OUT, 'voice.png')); console.log('voice');
    await run(`document.getElementById('voiceCancel').click()`); await run(`document.getElementById('voiceCancel').click()`);
    await voice('remove');
    if (process.argv[3] === 'quick') return;
    await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });

    // demo.gif: the page builds itself while you type
    const frames = path.join(TMP, 'frames'); fs.mkdirSync(frames);
    let n = 0;
    const frame = async (times = 1) => { const f = path.join(frames, String(n++).padStart(4, '0') + '.png'); await picture(f); while (--times > 0) fs.copyFileSync(f, path.join(frames, String(n++).padStart(4, '0') + '.png')); };
    await size(1120, 640, 1, false);
    fs.writeFileSync(path.join(TMP, 'lib/docs/Trip.verso'), ''); await go(); await open('Trip', 'split');
    await run(`VersoApp.toggleBar('sidebar', false)`); await run(`VersoApp.toggleBar('toolbar', false)`);
    await run(`document.getElementById('toast').hidden = true`); await run(`document.getElementById('toast').style.display = 'none'`);
    await run('VersoApp.src.focus()'); await frame(6);
    for (let i = 0; i < TYPED.length;) {
      let part = TYPED.slice(i, i + 4); const nl = part.indexOf('\n'); if (nl > 0) part = part.slice(0, nl);
      i += part.length;
      await run(`(() => { const s = VersoApp.src; s.setRangeText(${JSON.stringify(part)}, s.value.length, s.value.length, 'end'); s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(140); await frame();
    }
    await sleep(600); await frame(16);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '9', '-i', path.join(frames, '%04d.png'), '-vf', 'split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', path.join(OUT, 'demo.gif')]);
    console.log('demo.gif', n, 'frames');

    await run(`VersoApp.toggleBar('sidebar', true)`); await run(`VersoApp.toggleBar('toolbar', true)`);
    await size(390, 844, 2, true); await cmd('Emulation.setTouchEmulationEnabled', { enabled: true }); await go();
    await open('Weekend in the mountains', 'read'); await shot('phone-read');
    await run(`VersoApp.setView('write')`);
    await run(`(() => { const s = VersoApp.src, at = s.value.indexOf('trail') + 5; s.focus(); s.setSelectionRange(at, at); })()`); await shot('phone-write');
  } catch (e) { console.error(e); process.exitCode = 1; } finally {
    server.kill(); process.kill(-chrome.pid);
    await sleep(500); fs.rmSync(TMP, { recursive: true, force: true });
    process.exit();
  }
})();
