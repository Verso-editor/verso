'use strict';
// The Draw add-on's drawings (extensions/draw/drawing.js): node --test tests/draw.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../extensions/draw/drawing');
const Verso = require('../static/verso.js');

const pen = (pts, more = {}) => ({ tool: 'pen', size: 4, color: '#1f2937', pts, ...more });
const drawing = (strokes, more = {}) => ({ w: 1000, h: 640, paper: 'plain', strokes, ...more });

test('a drawing comes back exactly as it was drawn, on every paper', () => {
  for (const paper of D.PAPERS) {
    const d = drawing([pen([10, 20, 5, 30.5, 40.2, 7, 60, 41, 2]), pen([5, 5, 5]), pen([1, 2, 5, 300, 2, 5], { tool: 'marker', size: 8, color: '#facc15' })], { paper });
    assert.deepEqual(D.read(D.write(d)), d);
  }
});

test('many random drawings survive write and read', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 300; k++) {
    const strokes = Array.from({ length: 1 + rnd(6) }, () => pen(Array.from({ length: 1 + rnd(30) }, () => [rnd(10000) / 10, rnd(6400) / 10, rnd(10)]).flat(), { size: 1 + rnd(12) }));
    assert.deepEqual(D.read(D.write(drawing(strokes))), drawing(strokes));
  }
});

test('the picture is cut to the ink, keeps white paper, and holds nothing that runs', () => {
  const svg = D.write(drawing([pen([500, 300, 5, 600, 320, 5])]));
  const [, w, h] = /width="(\d+)" height="(\d+)"/.exec(svg);
  assert.ok(+w < 160 && +h < 80, `${w} x ${h}`);
  assert.match(svg, /<rect [^>]*fill="#ffffff"/);
  assert.doesNotMatch(svg, /script|on\w+=|href|foreignObject/i);
  assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
});

test('pressure changes the width; a mouse line has one width', () => {
  assert.equal(D.lines(pen([0, 0, 5, 10, 0, 5, 20, 0, 5])).length, 1);
  const w = D.lines(pen([0, 0, 1, 10, 0, 5, 20, 0, 9])).map(x => x.w);
  assert.ok(w[0] < w[1] && w[1] < w[2], w.join());
});

test('a file that is not ours, was changed or damaged is refused, never half read', () => {
  const ok = D.write(drawing([pen([10, 20, 5, 30, 40, 5]), pen([50, 60, 5])]));
  const bad = {
    'another svg': '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
    'script in the colour': ok.replace('stroke="#1f2937"', 'stroke="url(javascript:alert(1))"'),
    'a point missing': ok.replace('10 20 5 30', '10 20 5'),
    'not a number': ok.replace('10 20 5', '1-0 2.0.0 5'),
    'far outside': ok.replace('10 20 5', '99999 20 5'),
    'huge paper': ok.replace('data-size="1000 640"', 'data-size="99999 640"'),
    'unknown paper': ok.replace('data-paper="plain"', 'data-paper="constructor"'),
    'cut off': ok.slice(0, ok.lastIndexOf('<g ') + 12),
    'no strokes': D.write(drawing([pen([1, 1, 5])])).replace(/<g [\s\S]*<\/g>\n/, ''),
    'nothing': '',
  };
  for (const [why, text] of Object.entries(bad)) assert.equal(D.read(text), null, why);
  assert.equal(D.read(null), null);
});

test('the eraser takes what it crosses, also in one fast move, and leaves the rest', () => {
  const s = pen([100, 100, 5, 300, 100, 5]);
  assert.ok(D.touches(s, [200, 50], [200, 150], 6), 'straight across');
  assert.ok(D.touches(s, [200, 105], [200, 105], 6), 'a tap beside it');
  assert.ok(!D.touches(s, [200, 130], [260, 140], 6));
  assert.ok(D.touches(pen([10, 10, 5]), [0, 10], [40, 10], 6), 'a dot');
});

test('finding a drawing in the text: only where it is shown as a picture, by its whole name', () => {
  const n = 'drawing-2026-12-22-101500.svg';
  const text = `image: ${n}\nimage: ${n} | small | Caption\nsee [image: ${n}] and ${n}\nimage: ${n.replace('.svg', '-2.svg')}\nimage: x-${n}`;
  const at = D.places(text, n);
  assert.equal(at.length, 3);
  for (const [a, b] of at) assert.equal(text.slice(a, b), n);
  assert.match(Verso.render(`image: ${n}`, { mediaBase: '/media/' }).html, new RegExp(`src="/media/${n}"`));
});

// ------------------------------------------------------------------ handwritten notes (static/verso.js ink)
const ink = Verso.ink;
const half = s => ({ ...s, pts: s.pts.map((v, i) => (i % 3 === 2 || s.fine ? v : Math.round(v * 2) / 2)) });      // a note keeps half units, or tenths (fine)
const noteOf = (strokes, more = {}) => ink.write({ paper: 'lined', w: 1000, h: 1400, strokes, ...more });

test('a handwritten note comes back stroke by stroke, with the text around it as it was', () => {
  let seed = 11;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 300; k++) {
    const strokes = Array.from({ length: rnd(6) }, () => pen(Array.from({ length: 1 + rnd(30) }, () => [rnd(10000) / 10, rnd(140000) / 10, rnd(10)]).flat(),
      { size: 1 + rnd(12), ...(rnd(3) ? {} : { fine: true }), tool: rnd(2) ? 'pen' : 'marker', color: ['#1f2937', '#facc15', '#000000', '#ffffff'][rnd(4)] }));
    const paper = ink.PAPERS[rnd(3)], before = ['', 'title: A\ntags: x\n\n', '\n'][rnd(3)], after = ['', '\n', '\n\nTyped by hand.\n'][rnd(3)];
    const p = ink.page(before + noteOf(strokes, { paper, h: 14000 }) + after);
    assert.deepEqual(p, { before, after, paper, w: 1000, h: 14000, pics: [], strokes: strokes.map(half) });
    assert.equal(p.before + ink.write(p) + p.after, before + noteOf(strokes, { paper, h: 14000 }) + after);
  }
});

test('only a page that starts with handwriting is a note, and one that can not be read completely is left alone', () => {
  const ok = noteOf([pen([10, 20, 5, 30, 40, 5]), pen([50, 60, 5])]), last = ok.split('\n').at(-1);
  assert.ok(ink.page(ok));
  assert.equal(ink.page('Some text\n\n' + ok), null);
  assert.equal(ink.page('handwriting: is an art\n'), null);
  assert.equal(ink.page(''), null);
  assert.equal(ink.page(ok + 'x'), null, 'a damaged stroke');
  assert.equal(ink.page(ok + '\n  typed'), null, 'something else in the block');
  assert.equal(ink.page(ok.replace(last, last.slice(0, 5))), null, 'a stroke cut off');
  assert.equal(ink.page(ok.replace(last, '  ' + '\u28ff'.repeat(500))), null, 'nonsense numbers');
  // it still shows what can be read, and typed text that says "handwriting:" stays text
  assert.equal(Verso.render(ok + 'x').html.split('<g ').length - 1, 1);
  assert.match(Verso.render('handwriting: is an art').html, /<p[^>]*>handwriting: is an art<\/p>/);
});

test('words, tags, to-dos and links are never found in handwriting', () => {
  const lines = noteOf([pen(Array.from({ length: 900 }, (_, i) => [(i * 37) % 1000, (i * 91) % 1400, i % 10]).flat())]).split('\n');
  assert.match(lines[0], /^handwriting: [\u2800-\u28ff]+$/);
  assert.match(lines[1], /^ {2}[\u2800-\u28ff]+$/);
  assert.equal(Verso.highlightVerso(lines.join('\n')).replace(/<[^>]+>/g, ''), lines.join('\n'));
});

test('a note is shown as one picture that holds nothing that runs, and Markdown gets it as a file', () => {
  const text = noteOf([pen([10, 20, 5, 300, 400, 5])]);
  const { html } = Verso.render(text);
  assert.match(html, /<svg [^>]*class="drawing" viewBox="0 0 1000 440"/);
  assert.doesNotMatch(html, /script|on\w+=|href|foreignObject|NaN|undefined/i);
  const drawn = new Map();
  assert.equal(Verso.toMarkdown(text, { drawn }), '![Handwriting](media/handwriting-1.svg)\n');
  assert.match(drawn.get('handwriting-1.svg'), /^<svg /);
  assert.equal(Verso.toMarkdown(text), '*(handwriting)*\n');
});

test('drawings follow the light or dark of the page; other pictures do not', () => {
  const n = 'drawing-2026-12-22-101500.svg', all = Verso.render(`image: ${n}\n\ncards:\n  card: A | image: ${n}\n\nin [image: ${n}] text\n\nimage: drawing-plan.svg\n\nimage: photo.png`).html;
  assert.equal(all.split(/class="[^"]*\bdrawing\b[^"]*"/).length - 1, 3);
  const css = require('fs').readFileSync(require('path').join(__dirname, '../static/verso.css'), 'utf8');
  for (const mode of ['mode-dark', 'mode-auto']) assert.match(css, new RegExp(`\\.${mode} \\.drawing \\{ --ink-yellow: #ae841c; filter: invert`));
  // regression 2026-12-22: yellow turned brown in the dark. A page that shows a drawing carries the filter that spares it; a page
  // without the filter (the playground) still turns the paper dark
  const has = s => Verso.renderPage(s).includes('<filter id="verso-ink-dark"');
  assert.equal(has(`image: ${n}`), true); assert.equal(has('image: photo.png\n\na drawing'), false);
  assert.ok(!/filter: url\(#verso-ink-dark\)/.test(css.replace(/^.*:has\(.*$/gm, '')), 'only where the document has it');
});

// ------------------------------------------------------------------ pictures under the ink
const PAGE = { name: 'My-report-page-1.webp', page: true, x: 0, y: 0, w: 1000, h: 1414 }, PHOTO = { name: 'katze_ü.png', page: false, x: 40, y: 1500, w: 600, h: 400 };

test('pictures in a note come back as they lay, and only plain names of uploads are taken', () => {
  const text = noteOf([pen([10, 20, 5, 30, 40, 5])], { pics: [PAGE, PHOTO], h: 3000 });
  assert.match(text, /\n {2}image: My-report-page-1\.webp \| page \| 0 0 1000 1414\n {2}image: katze_ü\.png \| 40 1500 600 400\n/);
  const p = ink.page(text);
  assert.deepEqual(p.pics, [PAGE, PHOTO]);
  assert.equal(ink.write(p), text);
  for (const bad of ['https://example.com/a.png', '../secret.png', '/api/docs/x.png', 'a.png" onload="x', 'a.html', 'data:image/png']) {
    const t = text.replace(PHOTO.name, bad);
    assert.equal(ink.page(t), null, bad + ': the page is left alone');
    assert.doesNotMatch(Verso.render(t, { mediaBase: '/media/' }).html, /example|secret|api\/docs|onload|a\.html|data:/, bad);
  }
  assert.equal(ink.page(text.replace('600 400', '0 400')), null);
  assert.equal(ink.page(text + '\n  image: late.png | 0 0 10 10'), null, 'pictures lie under the ink, never on it');
});

test('a shown note has each picture where sharing, exports and Sync look for them; a photo lies over the paper with its ink', () => {
  const { html } = Verso.render(noteOf([pen([50, 1600, 5, 900, 1600, 5]), pen([10, 20, 5, 30, 40, 5])], { pics: [PAGE, PHOTO], h: 3000 }), { mediaBase: '/media/' });
  const [base, over] = html.split('class="ink-photos"');
  assert.deepEqual([...base.matchAll(/(?:src|href|poster)="\/media\/([^"]+)"/g)].map(m => decodeURIComponent(m[1])), [PAGE.name, PHOTO.name]);
  assert.deepEqual([...over.matchAll(/href="\/media\/([^"]+)"/g)].map(m => decodeURIComponent(m[1])), [PHOTO.name], 'a page of a PDF is paper: it follows the look');
  assert.equal(over.split('<g ').length - 1, 1, 'only the ink on the photo');
  assert.match(base, /viewBox="0 0 1000 1960"/);
  assert.match(over, /viewBox="0 0 1000 1960"/);
  assert.doesNotMatch(Verso.render(noteOf([], { pics: [PAGE] })).html, /ink-photos/);
});

test('a loop takes what is mostly in it, never the page of a PDF; a tap takes a picture with what is on it', () => {
  const on = pen([100, 100, 5, 200, 100, 5]), off = pen([100, 100, 5, 900, 100, 5]), low = pen([100, 1600, 5, 300, 1700, 5]);
  const d = { strokes: [on, off, low], pics: [PAGE, PHOTO] };
  assert.deepEqual(D.inside(d, [[80, 80], [260, 80], [260, 120], [80, 120]]), { strokes: [on], pics: [] });
  assert.deepEqual(D.inside(d, [[0, 0], [1000, 0], [1000, 3000], [0, 3000]]), { strokes: [on, off, low], pics: [PHOTO] });
  assert.deepEqual(D.pick(d, [150, 101], 8), { strokes: [off], pics: [] });
  assert.deepEqual(D.pick(d, [500, 1880], 8), { strokes: [low], pics: [PHOTO] });
  assert.deepEqual(D.pick(d, [500, 700], 8), { strokes: [on, off], pics: [PAGE] });
  assert.deepEqual(D.pick(d, [900, 1450], 8), { strokes: [], pics: [] });
});

test('moving and sizing makes new strokes and leaves the old ones, for Undo', () => {
  const s = pen([10, 20, 3, 30, 40, 7]), m = D.movedStroke(s, { k: 2, x: 5, y: -10 });
  assert.deepEqual(m, { ...s, size: 8, pts: [25, 30, 3, 65, 70, 7] });
  assert.deepEqual(s.pts, [10, 20, 3, 30, 40, 7]);
  assert.equal(D.movedStroke({ ...s, size: 90 }, { k: 5, x: 0, y: 0 }).size, 99);
  assert.equal(ink.page(noteOf([], { pics: [D.movedPic(PHOTO, { k: .001, x: -9999, y: 0 })] })).pics.length, 1, 'still a picture the note can hold');
});

test('shapes are ordinary strokes with sharp corners, also after saving', () => {
  for (const kind of D.SHAPES) {
    const s = pen(D.shape(kind, [100, 100], [300, 250]));
    assert.deepEqual(D.read(D.write(drawing([s]))).strokes, [s], kind);
    assert.deepEqual(ink.page(noteOf([s])).strokes, [half(s)], kind);
    const [l, t, r, b] = D.bounds([s]);
    assert.ok(l >= 94 && t >= 94 && r <= 318 && b <= 275, `${kind}: ${[l, t, r, b]}`);
  }
  assert.match(D.lines(pen(D.shape('box', [0, 0], [100, 50])))[0].d, /Q100 0 100 0Q/, 'the line goes through the corner itself');
  const up = D.shape('line', [0, 0], [100, 52], true);
  assert.ok(Math.abs(Math.atan2(up[4], up[3]) - Math.PI / 6) < 0.01, 'Shift: 30 degrees');
  const even = D.bounds([pen(D.shape('circle', [300, 300], [200, 280], true))]);
  assert.ok(Math.abs((even[2] - even[0]) - (even[3] - even[1])) < 1 && even[3] < 310, 'round, and on the side it was drawn');
});

// 2026-12-22: on a phone a handwritten note could open without its colours and Undo
test('a solid shape is filled with its colour, and comes back so from a note and from a drawing', () => {
  const box = pen(D.shape('box', [100, 100], [300, 250]), { solid: true }), fine = { ...box, fine: true }, open = pen(D.shape('box', [400, 100], [500, 250]));
  assert.deepEqual(D.read(D.write(drawing([box, open]))).strokes, [box, open]);
  assert.deepEqual(ink.page(noteOf([box, open, fine])).strokes, [half(box), half(open), fine]);
  const svg = D.write(drawing([box, open]));
  assert.equal(svg.split('fill="#1f2937"').length, 2, 'only the solid one');
  assert.match(Verso.render(noteOf([box])).html, /<g stroke="#1f2937" fill="#1f2937"/);
  // a tap in the middle picks it, unless something lies on it there
  const text = pen([190, 170, 5, 210, 170, 5]);
  assert.deepEqual(D.pick({ strokes: [box], pics: [] }, [200, 170], 5).strokes, [box]);
  assert.deepEqual(D.pick({ strokes: [box, text], pics: [] }, [200, 170], 5).strokes, [text]);
  assert.deepEqual(D.pick({ strokes: [open], pics: [] }, [450, 170], 5).strokes, []);
  // the eraser takes it by its edge; inside it only with solidAt (a rub that met nothing else), so writing on it can be rubbed out
  assert.ok(D.touches(box, [100, 160], [100, 180], 6) && !D.touches(box, [200, 160], [200, 180], 6));
  assert.equal(D.solidAt([box, text, open], [200, 180]), box);
  assert.equal(D.solidAt([box, text, open], [450, 180]), undefined);
});

// 2026-12-22: white ink for light, black ink for dark: one ink does both
test('white ink: kept in a note and in a drawing, and lies over what was drawn before it', () => {
  const dark = pen([100, 100, 5, 300, 100, 5]), white = { ...pen([200, 50, 5, 200, 150, 5]), color: '#ffffff' };
  assert.deepEqual(D.read(D.write(drawing([dark, white]))).strokes, [dark, white]);
  assert.deepEqual(ink.page(noteOf([dark, white])).strokes, [half(dark), half(white)]);
  const html = Verso.render(noteOf([dark, white])).html;
  assert.ok(html.indexOf('stroke="#ffffff"') > html.indexOf('stroke="#1f2937"'));
});

test('a note on a phone: opens on its paper whatever view pages open in, and nothing can hide its buttons', () => {
  const fs = require('fs'), read = f => fs.readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  const mobile = read('static/mobile.js'), css = read('extensions/draw/draw.css');
  assert.match(mobile, /viewFor = \(\) => \(note\(\) \? 'write' : phoneView\(\)\)/);
  assert.equal(mobile.match(/phoneView\(\)/g).length, 2, 'only viewFor and the start of the app (no page yet) ask for it');
  assert.match(css, /html\.hide-toolbar:not\(\.phone\) #inkTools/);
  assert.ok(!/#inkTools \{[^}]*(nowrap|overflow-x)/.test(css), 'no button off the side of the screen');
});
