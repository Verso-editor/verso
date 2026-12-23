// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../static/verso.js');

const html = src => P.render(src).html;
const inl = src => P.inline(src);
const has = (h, ...parts) => parts.forEach(p => assert.ok(h.includes(p), `expected ${JSON.stringify(p)} in:\n${h}`));
const lacks = (h, ...parts) => parts.forEach(p => assert.ok(!h.includes(p), `did not expect ${JSON.stringify(p)} in:\n${h}`));

// Fuzz tests: on every push each one uses its fixed seed (the same documents every run). The nightly CI job sets
// VERSO_FUZZ_SEED=random (or a number) for fresh documents and VERSO_FUZZ_SCALE=5 for more of them; a failure
// there prints the seed, and VERSO_FUZZ_SEED=<that number> repeats it on any machine.
const FUZZ_BASE = (() => {
  const v = process.env.VERSO_FUZZ_SEED;
  if (!v) return null;
  const n = v === 'random' ? 1 + Math.floor(Math.random() * 2147483645) : Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('VERSO_FUZZ_SEED must be "random" or a whole number above 0');
  console.log(`# fuzz seed: ${n} (repeat with VERSO_FUZZ_SEED=${n})`);
  return n;
})();
const FUZZ_SCALE = Math.max(1, Math.min(100, Number(process.env.VERSO_FUZZ_SCALE) || 1));
/** The seed for one fuzz test: its own fixed number, or mixed with VERSO_FUZZ_SEED (1 .. 2^31-2 for Park-Miller). */
const fuzzSeed = fixed => FUZZ_BASE === null ? fixed : 1 + ((FUZZ_BASE + fixed * 7919) % 2147483646);
const fuzzRuns = n => n * FUZZ_SCALE;

// Manuscript and Letterpress are Store add-ons: register them from the catalog, as the app does once installed.
const EXT = path.join(__dirname, '../extensions');
const manifest = id => JSON.parse(fs.readFileSync(path.join(EXT, id, 'manifest.json'), 'utf8'));
const LOOKS = ['manuscript', 'letterpress'];
for (const id of LOOKS) assert.ok(P.registerTheme(id, manifest(id).typefaces), id);

test('emphasis marks', () => {
  assert.equal(inl('*b* /i/ _u_ ~s~ ==m== `c`'),
    '<strong>b</strong> <em>i</em> <u>u</u> <s>s</s> <mark>m</mark> <code>c</code>');
  assert.equal(inl('a *bold /and italic/* b'), 'a <strong>bold <em>and italic</em></strong> b');
});

test('marks leave ordinary text alone', () => {
  for (const s of ['/etc/hosts', 'and/or', '5 * 3 * 2', 'snake_case_name', '__init__', '~5 and ~6', 'a*b*c', '1/2 cup']) {
    assert.equal(inl(s), s.replace(/&/g, '&amp;'), s);
  }
});

test('escapes and HTML safety', () => {
  assert.equal(inl('\\*not bold\\*'), '*not bold*');
  assert.equal(inl('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  has(inl('[x -> javascript:alert(1)]'), 'href="#"');
  lacks(inl('[x -> " onmouseover="y]'), '" onmouseover');
  lacks(html('title: <img src=x onerror=alert(1)>'), '<img src=x');
});

test('links', () => {
  has(inl('[the docs -> https://example.com]'), '<a href="https://example.com" class="ext">the docs</a>');
  has(inl('see https://x.org/a/b.'), '<a href="https://x.org/a/b" class="ext">https://x.org/a/b</a>.');
  has(inl('[jump -> #Getting Started]'), 'href="#getting-started"');
  has(inl('[[Shopping list]]'), 'data-doc="Shopping list"', '>Shopping list</a>');
  has(inl('[[Shopping list | the list]]'), '>the list</a>');
  has(inl('/see [x -> http://a.com/b] now/'), '<em>see <a href="http://a.com/b"');
  assert.equal(inl('[sic]'), '[sic]');
});

test('inline keywords', () => {
  has(inl('[red: hi]'), '<span class="c-red">hi</span>');
  has(inl('[badge: Done | green]'), '<span class="badge badge-green">Done</span>');
  has(inl('[kbd: Ctrl+C]'), '<kbd>Ctrl</kbd>', '<kbd>C</kbd>');
  has(inl('[button: Go -> https://x.org | outline]'), 'class="button button-outline"', 'href="https://x.org"');
  has(inl('[progress: 70 | green]'), 'width:70%', 'bg-green');
  has(inl('[color: x | red;background:url(evil)]'), 'color:inherit');
  has(inl('[tip: word | the meaning]'), 'title="the meaning"');
  assert.equal(inl('[Note: plain text]'), '[Note: plain text]');
});

test('typography', () => {
  assert.equal(inl('a -> b <- c <-> d -- e (c)'), 'a → b ← c ↔ d — e ©');
  assert.equal(inl('`a -> b`'), '<code>a -&gt; b</code>');
});

test('line breaks and paragraphs', () => {
  const h = html('one\ntwo\n\nthree');
  has(h, '<p data-line="1">one<br>two</p>', '<p data-line="4">three</p>');
});

test('headings get unique ids and feed the toc', () => {
  const h = html('toc:\n# Intro\n## Intro\n### Deep *one*');
  has(h, 'id="intro"', 'id="intro-2"', 'id="deep-one"', 'href="#intro-2"', '<nav');
});

test('lists, nesting and checklists', () => {
  const h = html('- a\n- b\n  - c\n\n3. x\n4. y\n\n[x] done\n[ ] todo\n- [ ] md style');
  has(h, '<ul data-line="1"><li>a</li><li>b<ul', '<ol data-line="5" start="3">', 'class="checklist"', '<li class="done">', '<li class="todo">');
  assert.equal((h.match(/class="checklist"/g) || []).length, 1); // md-style [ ] joins the same list
});

test('callouts: one-liner vs titled body', () => {
  const one = html('note: Just this.');
  has(one, 'callout-note', '<p>Just this.</p>');
  lacks(one, 'callout-title');
  const titled = html('warning: Careful\n  Body here.');
  has(titled, '<p class="callout-title">Careful</p>', 'Body here.');
  lacks(html('Note: prose that starts with a capital'), 'callout');
  lacks(html('\\note: escaped'), 'callout');
});

test('columns, cards, tabs, steps', () => {
  has(html('columns: 2:1\n  column:\n    L\n  column:\n    R'), 'grid-template-columns:2fr 1fr', '<div data-line="2" class="column">');
  has(html('columns:\n  - a\n  - b'), 'repeat(2, 1fr)');
  has(html('cards:\n  card: A | green\n    x\n  card: B | image: p.png'), 'card card-green', 'src="media/p.png"');
  const t = html('tabs:\n  tab: One\n    1\n  tab: Two\n    2');
  has(t, 'type="radio"', '<label for="tabs-1-0">One</label>', 'checked');
  assert.equal((t.match(/class="tab-panel"/g) || []).length, 2);
  has(html('steps:\n  step: First\n    a\n  step: Second\n    b'), 'class="steps"', '<p class="step-title">Second</p>');
  has(html('steps:\n  - First\n  - Second'), '<p class="step-title">First</p>');
});

test('tables', () => {
  const h = html('table: People | striped\n  Name | Age\n  Ann | 30\n  [b: Bo] | 4,000');
  has(h, '<caption>People</caption>', 'class="table striped"', '<th>Name</th>', '<td class="num">30</td>', '<strong>Bo</strong>');
  has(html('| a | b |\n|---|---|\n| 1 | 2 |'), '<th>a</th>', '<td class="num">2</td>');
  lacks(html('| a | b |\n|---|---|\n| 1 | 2 |'), '---');
  has(html('table:\n  x | [badge: y | red]'), 'badge-red');
});

test('table column alignment: a | :-- | :--: | --: | row', () => {
  const h = html('table:\n  Name | Mark | Price | Code\n  --- | :--: | --: | :--\n  Ann | ✓ | 30 | 0042');
  has(h, '<th>Name</th>', '<th class="al-center">Mark</th>', '<th class="al-right">Price</th>', '<th class="al-left">Code</th>',
    '<td>Ann</td>', '<td class="al-center">✓</td>', '<td class="num al-right">30</td>', '<td class="num al-left">0042</td>');
  lacks(h, ':--', '---');
  has(html('| a | b |\n| :--: | --- |\n| 1 | 2 |'), '<th class="al-center">a</th>', '<th>b</th>', '<td class="num">2</td>');
  // no alignment row, or one with only dashes: the output is exactly as before
  lacks(html('| a | b |\n|---|---|\n| 1 | 2 |'), 'al-');
  assert.deepEqual(P.tableAlign('| :-- | :--: | --: | --- |'), ['left', 'center', 'right', '']);
  assert.deepEqual(P.tableAlign(':- | -: | :-:'), ['left', 'right', 'center']);       // Markdown's one-dash forms
  assert.deepEqual(P.tableAlign(P.tableAlignRow(['', 'left', 'center', 'right']).join(' | ')), ['', 'left', 'center', 'right']);
  for (const c of P.tableAlignRow(['', 'left', 'center', 'right'])) assert.match(c, /^:?-{2,}:?$/);   // still a row of dashes to the parser
  const css = require('fs').readFileSync(require('path').join(__dirname, '../static/verso.css'), 'utf8');
  assert.ok(css.indexOf('td.al-left') > css.indexOf('td.num'), 'alignment rules come after the numbers rule, so they win');
});

test('images and video', () => {
  const h = html('image: cat.png | small right round | A sleepy cat');
  has(h, 'src="media/cat.png"', 'width:30%', 'align-right', 'img-round', '<figcaption>A sleepy cat</figcaption>', 'alt="A sleepy cat"');
  has(P.render('image: a b.png', { mediaBase: '/media/' }).html, 'src="/media/a%20b.png"');
  has(html('image: https://x.org/a.png | width: 300'), 'src="https://x.org/a.png"', 'width:300px');
  has(html('video: https://youtu.be/dQw4w9WgXcQ'), 'youtube-nocookie.com/embed/dQw4w9WgXcQ');
  has(html('video: clip.mp4'), '<video controls', 'media/clip.mp4');
});

test('code blocks keep text verbatim', () => {
  const h = html('code: python | app.py\n  def f():\n      return "<b>"\n\n  x = 1\nafter');
  has(h, '<figcaption>app.py</figcaption>', '<span class="tok-kw">def</span>', '&quot;&lt;b&gt;&quot;', '\n\nx', '<p data-line="6">after</p>');
  has(html('```js\nconst a = `x`;\n```'), 'lang-js', '<span class="tok-kw">const</span>');
  has(html('code: verso | numbers\n  note: hi'), 'class="ln"');
});

test('code blocks get a copy button unless nocopy', () => {
  has(html('code: js\n  x()'), 'class="copy-code"');
  has(html('```\nx\n```'), 'class="copy-code"');
  lacks(html('code: js | nocopy\n  x()'), 'copy-code');
  has(html('code: js | app.js | nocopy numbers\n  x()'), '<figcaption>app.js</figcaption>', 'class="ln"');
  has(P.renderPage('code: js\n  x()'), '<script>', '.copy-code');
  lacks(P.renderPage('just text'), '<script>');
  // pastejacking guard: copies the visible text (innerText) and flags hidden text
  has(P.COPY_SCRIPT, 'innerText', 'textContent', 'copy-warn');
  lacks(P.COPY_SCRIPT.replace(/hidden = text !== code\.textContent/, ''), 'code.textContent');
});

test('variables, meta and comments', () => {
  const r = P.render('set who = *World*\ntitle: Hi {who}\ntheme: manuscript\n// secret\nHello {who} {missing}');
  assert.equal(r.title, 'Hi World');
  has(r.html, 'theme-manuscript type-newsreader mode-auto', '<h1 data-line="2" class="doc-title">Hi <strong>World</strong></h1>', 'Hello <strong>World</strong> {missing}');
  lacks(r.html, 'secret');
  assert.equal(P.render('# First heading\ntext').title, 'First heading');
});

test('themes: document wins, then options, then defaults', () => {
  assert.equal(P.render('x').classes, 'theme-notebook type-nunito mode-auto');
  assert.equal(P.render('x', { theme: 'letterpress', mode: 'dark' }).classes, 'theme-letterpress type-bricolage mode-dark');
  assert.equal(P.render('theme: manuscript light wide\nx', { theme: 'letterpress', mode: 'dark' }).classes, 'theme-manuscript type-newsreader mode-light wide');
  assert.equal(P.render('theme: dark\nx', { theme: 'letterpress' }).classes, 'theme-letterpress type-bricolage mode-dark');
  assert.equal(P.render('theme: bogus\nx', { theme: 'nope', mode: 'nope' }).classes, 'theme-notebook type-nunito mode-auto');
  has(P.renderPage('theme: letterpress\nx'), '<body class="verso-page theme-letterpress type-bricolage mode-auto">');
});

test('typefaces: per-theme choice, document can pick, every look offers all six', () => {
  const types = { notebook: 'lexend', manuscript: 'crimson', letterpress: 'anton' };
  assert.equal(P.render('x', { theme: 'manuscript', types }).classes, 'theme-manuscript type-crimson mode-auto');
  assert.equal(P.render('theme: letterpress\nx', { types }).classes, 'theme-letterpress type-anton mode-auto');
  assert.equal(P.render('theme: manuscript newsreader\nx', { types }).classes, 'theme-manuscript type-newsreader mode-auto');
  assert.equal(P.render('theme: crimson dark\nx').classes, 'theme-manuscript type-crimson mode-dark');      // typeface implies its theme
  assert.equal(P.render('theme: notebook anton\nx').classes, 'theme-notebook type-anton mode-auto');       // any face in any look
  assert.equal(P.render('x', { types: { notebook: 'crimson' } }).classes, 'theme-notebook type-crimson mode-auto');
  assert.equal(P.render('x', { types: { notebook: 'comic' } }).classes, 'theme-notebook type-nunito mode-auto');   // unknown: default
  const six = ['nunito', 'lexend', 'newsreader', 'crimson', 'bricolage', 'anton'];
  for (const look of P.THEMES) {
    assert.deepEqual([...P.TYPES[look]].sort(), [...six].sort(), look);
    assert.deepEqual(P.TYPES[look].slice(0, 2), look === 'notebook' ? six.slice(0, 2) : manifest(look).typefaces.map(t => t.id), look);
  }
});

test('exports carry only the fonts they use', () => {
  const fontsCss = fs.readFileSync(path.join(__dirname, '../static/fonts/fonts.css'), 'utf8');   // all six typefaces
  const fams = page => [...new Set([...page.matchAll(/font-family: "([^"]+)"; src/g)].map(m => m[1]))].sort();
  assert.deepEqual(fams(P.renderPage('theme: letterpress anton\nHello', '', { fontsCss })), ['Anton', 'Archivo']);
  assert.deepEqual(fams(P.renderPage('Hello `x`', '', { fontsCss })), ['Caveat', 'JetBrains Mono', 'Nunito']);
  assert.deepEqual(fams(P.renderPage('theme: manuscript\ncode: python\n  x = 1', '', { fontsCss })), ['JetBrains Mono', 'Newsreader']);
  assert.deepEqual(fams(P.renderPage('theme: notebook crimson\nHello', '', { fontsCss })), ['Crimson Pro']);
  for (const f of new Set([...fontsCss.matchAll(/url\("([^"]+)"\)/g)].map(m => m[1])))
    assert.ok(fs.existsSync(path.join(__dirname, '../static/fonts', f)), f);
  assert.equal(P.renderPage('Hello').includes('@font-face'), false);
});

test('add-on looks: catalog manifests, fallback when not installed, register/unregister', () => {
  for (const id of LOOKS) {
    const m = manifest(id);
    assert.equal(m.id, id);
    assert.equal(m.kind, 'look');
    for (const f of [m.documentCss, ...m.editorCss]) assert.ok(fs.existsSync(path.join(EXT, id, f)), `${id}/${f}`);
    for (const t of m.typefaces) assert.ok(P.TYPEFACES[t.id], `${id}: ${t.id} is one of the core typefaces`);
  }
  assert.deepEqual(P.THEMES, ['notebook', ...LOOKS]);
  // not installed: the document's look and its typefaces are ignored, Notebook is used
  assert.ok(P.unregisterTheme('manuscript'));
  assert.equal(P.THEMES.includes('manuscript'), false);
  assert.deepEqual(P.TYPE_FAMILIES.crimson, ['Crimson Pro']);     // the core typefaces stay
  assert.equal(P.TYPES.manuscript, undefined);
  assert.equal(P.render('theme: manuscript dark\nx').classes, 'theme-notebook type-nunito mode-dark');
  assert.equal(P.render('theme: crimson\nx').classes, 'theme-notebook type-crimson mode-auto');
  assert.equal(P.render('x', { theme: 'manuscript' }).classes, 'theme-notebook type-nunito mode-auto');
  assert.equal(P.unregisterTheme('notebook'), false);      // the built-in look stays
  assert.equal(P.unregisterTheme('manuscript'), false);
  // bad ids / typefaces are refused and leave nothing behind
  assert.equal(P.registerTheme('Bad Id', [{ id: 'x', families: ['X'] }]), false);
  assert.equal(P.registerTheme('ok', []), false);
  assert.equal(P.registerTheme('ok', [{ id: 'fine', families: ['F'] }, { id: '../no', families: ['N'] }]), false);
  assert.equal(P.THEMES.includes('ok'), false);
  // a look may bring a face of its own: every look offers it while that look is installed
  assert.ok(P.registerTheme('extra', [{ id: 'zface', label: 'Z', families: ['Zed'] }, { id: 'crimson', families: ['Crimson Pro'] }]));
  assert.ok(P.TYPES.notebook.includes('zface'));
  assert.deepEqual(P.TYPES.extra.slice(0, 2), ['zface', 'crimson']);
  assert.ok(P.unregisterTheme('extra'));
  assert.equal(P.TYPES.notebook.includes('zface'), false);
  assert.ok(P.TYPES.notebook.includes('crimson'));
  // installed again: back to normal
  assert.ok(P.registerTheme('manuscript', manifest('manuscript').typefaces));
  assert.ok(P.registerTheme('manuscript', manifest('manuscript').typefaces));   // twice is harmless
  assert.equal(P.THEMES.filter(t => t === 'manuscript').length, 1);
  assert.equal(P.render('theme: crimson\nx').classes, 'theme-manuscript type-crimson mode-auto');
  P.unregisterTheme('manuscript'); P.unregisterTheme('letterpress');
  for (const id of LOOKS) P.registerTheme(id, manifest(id).typefaces);        // keep the original order
});

test('add-on looks: export adds the look stylesheet and rebased fonts', () => {
  assert.equal(P.rebaseFonts('src: url("a.woff2") format("woff2"); src: url("b-c.woff2")', '/ext/x/fonts/'),
    'src: url("/ext/x/fonts/a.woff2") format("woff2"); src: url("/ext/x/fonts/b-c.woff2")');
  assert.equal(P.rebaseFonts('url("../evil.woff2") url("x.ttf")', '/b/'), 'url("../evil.woff2") url("x.ttf")');
  const lookCss = { manuscript: '.MS{}', letterpress: '.LP{}' };
  has(P.renderPage('theme: manuscript\nx', 'BASE', { lookCss }), 'BASE\n.MS{}');
  lacks(P.renderPage('theme: manuscript\nx', 'BASE', { lookCss }), '.LP{}');
  lacks(P.renderPage('x', 'BASE', { lookCss }), '.MS{}', '.LP{}');
});

test('command line: renders an add-on look with its stylesheet and inlined fonts', () => {
  const { execFileSync } = require('node:child_process');
  const out = execFileSync(process.execPath, [path.join(__dirname, '../static/verso.js'), '-'],
    { input: 'theme: letterpress anton\n# Hi', encoding: 'utf8' });
  has(out, 'theme-letterpress type-anton', 'font-family: "Anton"', 'data:font/woff2;base64,');
  has(out, fs.readFileSync(path.join(EXT, 'letterpress', 'doc.css'), 'utf8').trim().split('\n').find(l => l.trim()));
  lacks(out, 'url("anton.woff2")', 'font-family: "Newsreader"');
});

test('languages: list is unique, every name highlights, comment styles', () => {
  const names = P.LANGUAGES.map(l => l[0]);
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.equal(typeof P.highlight('x = 1 # c', n), 'string', n);
  assert.match(P.highlight('-- c', 'sql'), /tok-com/);
  assert.match(P.highlight('% c', 'latex'), /tok-com/);
  assert.match(P.highlight('; c', 'clojure'), /tok-com/);
  assert.match(P.highlight('# c', 'elixir'), /tok-com/);
  assert.equal(P.highlight('a,b', 'csv'), 'a,b');
});

test('footnotes', () => {
  const h = html('A[footnote: one] B[footnote: two | with pipe]');
  has(h, 'href="#fn-2"', '<section class="footnotes">', '<li id="fn-2">two | with pipe');
});

test('quotes', () => {
  has(html('> hello\n> -- Ann'), '<blockquote data-line="1"><p data-line="1">hello</p><cite>Ann</cite>');
  has(html('quote: Be kind. | Someone'), 'big-quote', '<cite>Someone</cite>');
});

test('raw html and css pass through', () => {
  has(html('html:\n  <div class="x">hi</div>'), '<div class="x">hi</div>');
  has(html('css:\n  h1 { color: red }'), 'h1 { color: red }</style>');
});

test('deep nesting and odd input do not crash', () => {
  const deep = Array.from({ length: 40 }, (_, k) => '  '.repeat(k) + 'note:').join('\n');
  assert.ok(html(deep).length > 0);
  assert.ok(html('['.repeat(500) + '*'.repeat(500)).length > 0);
  for (const s of ['', '\n\n', 'table:', 'columns:', 'tabs:', 'image:', '```', '- ', '>', '|', '[[', '{', '\t\tx']) assert.ok(typeof html(s) === 'string', s);
});

test('editor highlighter preserves the text exactly', () => {
  const guide = fs.readFileSync(path.join(__dirname, '..', 'static', 'guide.verso'), 'utf8');
  const unesc = s => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  assert.equal(unesc(P.highlightVerso(guide)), guide);
});

test('the guide renders every feature without leftovers', () => {
  const guide = fs.readFileSync(path.join(__dirname, '..', 'static', 'guide.verso'), 'utf8');
  const h = html(guide);
  for (const cls of ['callout-warning', 'class="columns"', 'class="cards"', 'class="tabs"', 'class="steps"', 'class="table', 'class="toc"', 'footnotes', 'class="badge', 'big-quote', 'class="more"']) has(h, cls);
  // no keyword should leak through as literal text outside code boxes
  const text = h.replace(/<figure[^>]*class="code"[\s\S]*?<\/figure>/g, '').replace(/<code>[\s\S]*?<\/code>/g, '');
  assert.ok(!/>\s*(columns|cards|tabs|steps|table|image|card|tab|step):/.test(text), 'leaked keyword');
});

test('renderPage wraps a full document', () => {
  const page = P.renderPage('title: T & U', 'body{}');
  has(page, '<!doctype html>', '<title>T &amp; U</title>', '<style>\nbody{}');
});

test('video: real player in pages, a card that opens it in the script-free preview', () => {
  const src = 'video: https://www.youtube.com/watch?v=YL3iHhERWJw&list=RDYL3iHhERWJw&start_radio=1';
  has(P.render(src).html, 'src="https://www.youtube-nocookie.com/embed/YL3iHhERWJw"');
  const card = P.render(src, { preview: true }).html;
  has(card, 'class="embed-16x9 video-card" href="https://www.youtube.com/watch?v=YL3iHhERWJw"', 'i.ytimg.com/vi/YL3iHhERWJw/hqdefault.jpg');
  assert.equal(card.includes('<iframe'), false);
  has(P.render('video: https://vimeo.com/76979871', { preview: true }).html, 'href="https://vimeo.com/76979871"');
  has(P.render('video: clip.mp4', { preview: true }).html, '<video controls');      // own files still play in the preview
});

test('badges: colours, either spelling of grey, default', () => {
  has(P.render('[badge: Done | green]').html, '<span class="badge badge-green">Done</span>');
  has(P.render('[badge: Old | grey]').html, '<span class="badge badge-gray">Old</span>');
  has(P.render('[badge: Old | Gray]').html, '<span class="badge badge-gray">Old</span>');
  has(P.render('[badge: New]').html, '<span class="badge">New</span>');
  has(P.render('[badge: Odd | teal]').html, '<span class="badge">Odd</span>');      // unknown colour: plain badge
  has(P.render('[mark: x | grey]').html, '<mark class="hl-gray">x</mark>');
});

test('stray content inside tabs/cards/columns/steps is shown after them, never crashes', () => {
  // the user's document: a badge line indented by one space ended up under `tabs:`
  const doc = 'title: Testing Waters\n\nsuccess: test\n\nsteps:\n  run\n\n  python\n\ntabs:\n  tab: First tab\n    One.\n  tab: Second tab\n    Two.\n\n\n [badge: New | green]\n';
  const r = P.render(doc).html;
  has(r, '<div class="tab-panel"><p data-line="14">Two.</p></div></div><p data-line="17"><span class="badge badge-green">New</span></p>');
  has(P.render('cards:\n  card: A\n    x\n  stray\n').html, '</div></div><p data-line="4">stray</p>');
  has(P.render('columns:\n  column:\n    x\n  stray\n').html, '<p data-line="4">stray</p>');
  has(P.render('steps:\n  step: A\n    x\n  stray\n').html, '</ol><p data-line="4">stray</p>');
});

test('fuzz: 20000 random documents render without throwing', () => {
  let seed = fuzzSeed(12345);   // mulberry32: a small seeded generator, so every run tests the same documents
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const KW = [...P.BLOCK_KW];
  const bits = ['- item', '1. x', '[ ] t', '# H', '---', 'a | b', '```', 'text [badge: x | grey] *e* [[D]] {v}', '[', '| |', '[x -> y]'];
  for (let k = 0; k < fuzzRuns(20000); k++) {
    const lines = [];
    for (let i = 0, n = 1 + Math.floor(rnd() * 10); i < n; i++) {
      const body = rnd() < .5 ? pick(KW) + ':' + (rnd() < .5 ? ' ' + pick(['A', 'x | blue', '2:1', 'py | f', '', '| |']) : '') : pick(bits);
      lines.push(' '.repeat(pick([0, 0, 1, 2, 4, 3])) + (rnd() < .1 ? '' : body));
    }
    const src = lines.join('\n');
    assert.doesNotThrow(() => { P.render(src); P.render(src, { preview: true }); P.highlightVerso(src); }, src);
  }
});

test('checklist boxes are clickable (tied to their source line) only in the app preview', () => {
  const src = 'title: T\n\n[ ] a\nnote: N\n  [x] b\n- [ ] c\n';
  const prev = P.render(src, { preview: true }).html;
  has(prev, 'role="checkbox" tabindex="0" aria-checked="false" data-check="3"', 'aria-checked="true" data-check="5"', 'data-check="6"');
  const page = P.render(src).html;
  assert.equal(page.includes('data-check'), false);
  has(page, '<span class="box" aria-hidden="true"></span>a');
});

test('diagrams: boxes, arrows, labels, styles, chains', () => {
  const d = P.parseDiagram('Laptop -> Router: Wi-Fi\nRouter -> Server -> Box 7\nPi <- Router\nA <-> B\nA -- C\nA ..> D\nBox-7 | blue round\nE - F\n// comment');
  const names = d.nodes.map(n => n.label);
  assert.deepEqual(names, ['Laptop', 'Router', 'Server', 'Box 7', 'Pi', 'A', 'B', 'C', 'D', 'Box-7', 'E - F']);   // "E - F": a lone dash is a hyphen
  const e = (a, b) => d.edges.find(x => d.nodes[x.from].label === a && d.nodes[x.to].label === b);
  assert.equal(e('Laptop', 'Router').label, 'Wi-Fi');
  assert.equal(e('Router', 'Pi').dir, 'fwd');                 // "Pi <- Router" points at Pi
  assert.equal(e('A', 'B').dir, 'both');
  assert.equal(e('A', 'C').dir, 'none');
  assert.ok(e('A', 'D').dashed);
  assert.equal(e('Server', 'Box 7').label, '');            // only the last link of a chain gets the label
  const n = d.nodes.find(x => x.label === 'Box-7');
  assert.deepEqual([n.shape, n.color], ['round', 'blue']);
  const h = html('diagram: Home lab | right\n  Laptop -> Router: Wi-Fi\n  Router | green diamond\n  Router -> Router');
  has(h, '<figure data-line="1" class="diagram"><svg class="dg"', 'aria-label="Home lab"', '<figcaption>Home lab</figcaption>',
    'class="dg-node dg-green"><polygon', '>Wi-Fi</text>', 'marker-end="url(#dg1-a)"');
  lacks(h, '<script', 'NaN', 'undefined', 'Infinity');
  has(html('diagram:\n  <b>x</b> -> "y"'), '&lt;b&gt;x&lt;/b&gt;', '&quot;y&quot;');            // labels are escaped
  has(html('diagram: right\n  A -> B'), 'aria-label="Diagram: A, B"');                                 // bare flag, no caption
  has(html('diagram: Nothing yet'), 'diagram-empty');
});

test('diagrams: a link back (A -> B, B -> A) does not draw on top of the link there', () => {
  for (const dir of ['', ' | right']) {
    const h = html('diagram: x' + dir + '\n  Start -> Check: go\n  Check -> Start: retry');
    const paths = [...h.matchAll(/<path class="dg-edge" d="([^"]+)"/g)].map(m => m[1]);
    assert.equal(paths.length, 2);
    assert.notEqual(paths[0], paths[1], 'the two links share one line' + dir);
    const lx = [...h.matchAll(/<g class="dg-elabel"><rect x="([\d.-]+)" y="([\d.-]+)"/g)].map(m => [+m[1], +m[2]]);
    assert.equal(lx.length, 2);
    assert.ok(Math.abs(lx[0][0] - lx[1][0]) + Math.abs(lx[0][1] - lx[1][1]) > 20, 'labels overlap' + dir);
  }
});

test('diagrams: cycles, long links and big inputs lay out without NaN or crashing', () => {
  const cyc = html('diagram:\n  A -> B -> C -> A\n  A -> D -> E -> F -> G\n  A -> G: skip\n  G -> A');
  lacks(cyc, 'NaN', 'Infinity');
  has(cyc, 'marker-start=');                                  // a link laid out backwards still points the right way
  const big = Array.from({ length: 400 }, (_, k) => `  n${k % 170} -> n${(k * 7) % 170}`).join('\n');
  const t = Date.now();
  const out = html('diagram:\n' + big);
  assert.ok(Date.now() - t < 3000, 'big diagram took too long');
  lacks(out, 'NaN');
  assert.equal((out.match(/class="dg-node[ "]/g) || []).length, 150);   // capped
  let seed = fuzzSeed(7);
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const bits = ['A', 'B', 'c d', '->', '<-', '<->', '--', '..>', '..', '-', '|', 'blue', 'round', ':', ': x', '//', ''];
  for (let k = 0; k < fuzzRuns(3000); k++) {
    const src = 'diagram: ' + (rnd() < .5 ? 'right' : 'x') + '\n' + Array.from({ length: 1 + Math.floor(rnd() * 6) },
      () => '  ' + Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => bits[Math.floor(rnd() * bits.length)]).join(' ')).join('\n');
    assert.doesNotThrow(() => { const r = html(src); assert.ok(!r.includes('NaN'), src); }, src);
  }
});

test('markdown import: blocks', () => {
  const md = P.fromMarkdown;
  assert.equal(md('# Only heading\n\ntext'), 'title: Only heading\n\ntext\n');            // a single H1 becomes the title
  assert.equal(md('---\ntitle: "From YAML"\ntags: [a]\n---\n# One\n# Two'), 'title: From YAML\n\n# One\n# Two\n');
  assert.equal(md('Setext\n===\n\nSub\n---'), 'title: Setext\n\n## Sub\n');
  assert.equal(md('a\nb'), 'a b\n');                                                   // soft wrap joins
  assert.equal(md('a  \nb'), 'a\nb\n');                                                // hard break kept
  assert.equal(md('- a\n- [ ] t\n- [x] d\n\n3. x\n4. y'), '- a\n[ ] t\n[x] d\n\n3. x\n4. y\n');
  assert.equal(md('> [!TIP]\n> Use it'), 'tip:\n  Use it\n');
  assert.equal(md('> [!IMPORTANT] Heads up\n> body'), 'info: Heads up\n  body\n');
  assert.equal(md('> q1\n> q2'), '> q1 q2\n');
  assert.equal(md('| a | b |\n|---|:-:|\n| 1 | `x|y` |'), '| a | b |\n| --- | :--: |\n| 1 | `x|y` |\n');   // alignment kept
  assert.equal(md('h1 | h2\n--- | ---\nv1 | v2'), '| h1 | h2 |\n| v1 | v2 |\n');   // tables without outer pipes
  assert.equal(md('```js title="x"\nconst a = **1**;\n```'), '```js\nconst a = **1**;\n```\n');
  assert.equal(md('para\n\n    code line\n    more'), 'para\n\n```\ncode line\nmore\n```\n');
  assert.equal(md('***'), '---\n');
  assert.equal(md('<div align="center">\n  <b>hi</b>\n</div>'), 'html:\n  <div align="center">\n    <b>hi</b>\n  </div>\n');
  assert.equal(md('![Network map](net.png)'), 'image: net.png | Network map\n');
  assert.equal(md('![image](shot.png)'), 'image: shot.png\n');                                   // generic alt: no caption
});

test('markdown import: inline marks and escaping', () => {
  const md = s => P.fromMarkdown(s).trim();
  assert.equal(md('**b** *i* _i_ ***bi*** ~~s~~ `c`'), '*b* /i/ /i/ */bi/* ~s~ `c`');
  assert.equal(md('[t](https://x.y) [d](Other%20Page.md) [s](Same.md#part) <https://a.b>'),
    '[t -> https://x.y] [[Other Page|d]] [[Same|s]] [https://a.b -> https://a.b]');
  assert.equal(md('x[^1]\n\n[^1]: note'), 'x[footnote: note]');
  assert.equal(md('[r][1] and [r2]\n\n[1]: https://one\n[r2]: https://two'), '[r -> https://one] and [r2 -> https://two]');
  assert.equal(md('<kbd>Ctrl</kbd> <sup>2</sup> <mark>m</mark> a<br>b &amp; &lt;'), '[kbd: Ctrl] [sup: 2] ==m== a\nb & <');
  // what Verso would read differently is escaped, and renders exactly like the Markdown did
  const cases = { 'use --force': 'use --force', 'edit /etc/hosts now': 'edit /etc/hosts now', 'snake_case and a_b_c': 'snake_case and a_b_c',
    'C:\\Users\\me': 'C:\\Users\\me', 'set x = 1': 'set x = 1', 'note: not a box': 'note: not a box', '// not a comment': '// not a comment',
    'see [[x]] and [red: y]': 'see [[x]] and [red: y]', 'a {var} b': 'a {var} b', '2 * 3 * 4': '2 * 3 * 4', 'a ==b== c': 'a ==b== c' };
  for (const [src, shown] of Object.entries(cases)) {
    const out = P.render(P.fromMarkdown(src)).html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
    assert.equal(out, shown, `${src} -> ${P.fromMarkdown(src)}`);
  }
  assert.equal(md('https://example.com/a_b_/c'), 'https://example.com/a_b_/c');           // URLs are left whole
  assert.equal(md('*a \\* b* **c \\*\\* d**'), '/a \\* b/ *c \\*\\* d*');                          // an escaped mark never ends one
  assert.equal(md('*see `a*b` here*'), '/see `a*b` here/');                                // nor does one inside `code`
  assert.equal(md('**a ` b** c'), '*a \\` b* c');                                        // a lone backtick is just a character
  const t0 = Date.now();                                                                     // and odd input stays fast (once took 48 s)
  for (const x of ['**x', '***x', '*x', '_x', '~~x']) P.fromMarkdown(x + '`a`'.repeat(40) + ' end ' + '` '.repeat(40));
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});

test('markdown import: odd input never throws', () => {
  let seed = fuzzSeed(99);
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const bits = ['# ', '- ', '1. ', '> ', '[!NOTE]', '```', '    ', '|', '---', '**', '*', '_', '~~', '`', '[', '](', ')', '![', '<b>', '</b>', '<div>', '\\', '&amp;', 'text', ' ', '\n', '[^1]', '[^1]: x', '[r]: http://x', '==', '--'];
  for (let k = 0; k < fuzzRuns(5000); k++) {
    const src = Array.from({ length: 1 + Math.floor(rnd() * 25) }, () => bits[Math.floor(rnd() * bits.length)]).join('');
    assert.doesNotThrow(() => P.render(P.fromMarkdown(src)), JSON.stringify(src));
  }
});

test('markdown export: blocks', () => {
  const md = s => P.toMarkdown(s, { today: '2026-12-20' }).trim();
  assert.equal(md('title: Report\nsubtitle: Q1\nauthor: Sam\ndate:\ntheme: manuscript dark\ntags: work, big ideas'),
    '# Report\n\n*Q1*\n\nSam\n\n2026-12-20\n\n#work #big-ideas');
  assert.equal(md('a\nb\n\n## H'), 'a  \nb\n\n## H');                                     // a Verso line break is a real break
  assert.equal(md('- a\n  - b\n1. x\n2. y\n[ ] t\n[x] d'), '- a\n  - b\n\n1. x\n2. y\n\n- [ ] t\n- [x] d');
  assert.equal(md('3. x\n  more text'), '3. x\n\n   more text');
  assert.equal(md('> q\n> -- Ann\n\nquote: Short. | Bo'), '> q\n>\n> — Ann\n\n> Short.\n>\n> — Bo');
  assert.equal(md('note: Hi'), '> [!NOTE]\n> Hi');
  assert.equal(md('warning: Mind\n  body'), '> [!WARNING]\n> **Mind**\n>\n> body');
  assert.equal(md('success: Done'), '> [!TIP]\n> **Success**\n>\n> Done');               // no GitHub box of its own: says what it was
  assert.equal(md('- item\n  tip: inside'), '- item\n\n  > 💡 **Tip**\n  >\n  > inside');   // GitHub draws boxes only at the top
  assert.equal(md('more: Why? | open\n  Because.'), '<details open>\n<summary>Why?</summary>\n\nBecause.\n\n</details>');
  assert.equal(md('columns:\n  column:\n    L\n  column:\n    R'), 'L\n\nR');
  assert.equal(md('tabs:\n  tab: Linux\n    a\n  tab: Mac\n    b'), '**Linux**\n\na\n\n**Mac**\n\nb');
  assert.equal(md('cards:\n  card: Fast | green | image: p.png | link: https://x.y\n    Body'), '![](media/p.png)\n\n**[Fast](https://x.y)**\n\nBody');
  assert.equal(md('steps:\n  step: One\n    Do it.\n  step: Two'), '1. **One**\n\n   Do it.\n\n2. **Two**');
  assert.equal(md('center:\n  mid\nspace: 2\npagebreak:\ncss:\n  .a{}\n---'), 'mid\n\n---');
  assert.equal(md('table: Prices | striped\n  Item | Price\n  :-- | ---\n  Tea | 3.50\n  Cake | 12'),
    '**Prices**\n\n| Item | Price |\n| :-- | --: |\n| Tea | 3.50 |\n| Cake | 12 |');      // numbers line up right, as in Verso
  assert.equal(md('| a\\|b | `x|y` |\n| 1 | 2 |'), '| a\\|b | `x\\|y` |\n| --: | --: |\n| 1 | 2 |');
  assert.equal(md('table: | noheader\n  a | b'), '|  |  |\n| --- | --- |\n| a | b |');
  assert.equal(md('code: python | hi.py | numbers\n  print("```")\n\n\n  x'), '**hi.py**\n\n```python\nprint("```")\n\n\nx\n```');
  assert.equal(md('```\na *b*\n```'), '```\na *b*\n```');
  assert.equal(md('image: p 1.png | small right | A *cat* | link: https://x.y'), '[![A cat](media/p%201.png)](https://x.y)\n\n*A **cat***');
  assert.equal(md('video: https://youtu.be/dQw4w9WgXcQ | Song\nembed: https://x.y'), '[Song](https://youtu.be/dQw4w9WgXcQ)\n\n<https://x.y>');
  assert.equal(md('html:\n  <b>raw</b>'), '<b>raw</b>');
  assert.equal(md('button: Get -> https://x.y | Docs -> #Code\n# Code'), '[Get](https://x.y) · [Docs](#code)\n\n# Code');
  assert.equal(md('toc: On this page\n# A b\n## C!\n# A b'), '**On this page**\n\n- [A b](#a-b)\n  - [C!](#c)\n- [A b](#a-b-1)\n\n# A b\n\n## C!\n\n# A b');
  assert.equal(md('diagram: Net | right\n  A -> B: "x"\n  B ..> C\n  C | blue round'),
    '**Net**\n\n```mermaid\nflowchart LR\n  n0["A"]\n  n1["B"]\n  n2("C")\n  n0 -->|"#quot;x#quot;"| n1\n  n1 -.-> n2\n  style n2 fill:#dbe4ff,color:#1f2328\n```');
  assert.equal(md('x[footnote: one] y[footnote: *two*]'), 'x[^1] y[^2]\n\n[^1]: one\n[^2]: **two**');
  assert.equal(md('// a comment\nset v = 2\nv is {v}'), 'v is 2');
  assert.equal(P.toMarkdown(''), '');
});

test('markdown export: inline marks and escaping', () => {
  const md = s => P.toMarkdown(s, { today: '2026-12-20' }).trim();
  assert.equal(md('*b* /i/ _u_ ~s~ ==m== `c` [b: B] [i: I] [s: S] [u: U]'), '**b** *i* u ~~s~~ m `c` **B** *I* ~~S~~ U');
  assert.equal(md('*bold [b: again]* `a`b`'), '**bold again** `a`b\\`');                  // no ****, a lone backtick shows as one
  assert.equal(md('[red: r] [color: c | #f00] [mark: m | green] [big: B] [small: s] [badge: New | red] [progress: 70]'), 'r c m B s New 70%');
  assert.equal(md('H[sub: 2]O mc[sup: 2] [kbd: Ctrl+K] [tip: Hover | the tip]'), 'H<sub>2</sub>O mc<sup>2</sup> <kbd>Ctrl</kbd>+<kbd>K</kbd> Hover (the tip)');
  assert.equal(md('[Site -> https://x.y/a(b)] [[My page]] [[P|label]] [jump -> #Big Heading] [button: Go -> www.x.y]'),
    '[Site](https://x.y/a%28b%29) [My page](My%20page.md) [label](P.md) [jump](#big-heading) [Go](https://www.x.y)');
  assert.equal(md('see https://x.y/a_b and www.x.y, [https://q.r]'), 'see <https://x.y/a_b> and [www.x.y](https://www.x.y), <https://q.r>');
  assert.equal(md('[see https://x.y -> https://z.z]'), '[see https://x.y](https://z.z)');   // never a link inside a link
  assert.equal(md('a -> b <- c <-> d -- e (c) (tm)'), 'a → b ← c ↔ d — e © ™');
  assert.equal(md('[image: i.png] [link -> javascript:alert(1)]'), '![](media/i.png) [link](#)');
  assert.equal(md('[[javascript:alert(1)]] [[/etc/x]] image: a#b?.png'), '[javascript:alert(1)](./javascript:alert%281%29.md) [/etc/x](.//etc/x.md) image: a#b?.png');
  assert.equal(md('image: a#b?.png'), '![](media/a%23b%3F.png)');
  assert.equal(md('wow![x -> https://x.y]'), 'wow\\![x](https://x.y)');                     // ! before a link is not a picture
  // plain text that Markdown would read as marks shows exactly as written
  assert.equal(md('5 * 3 snake_case _lead a<b> &amp; #tag C# x~y~z $5 and $6 [x] back\\\\slash'),
    '5 \\* 3 snake_case \\_lead a\\<b> \\&amp; \\#tag C# x\\~y\\~z \\$5 and \\$6 \\[x\\] back\\\\slash');
  assert.equal(md('\\# not a heading\n\\- not a list\n1. still a list'), '\\# not a heading  \n\\- not a list\n\n1. still a list');
  assert.equal(md('\\2026. A year\n\\+ 1'), '2026\\. A year  \n\\+ 1');
  assert.equal(md('\\note: plain'), 'note: plain');
});

test('markdown export: picture names are collected for packing', () => {
  const media = new Set();
  const out = P.toMarkdown('image: a b.png\n[image: c.gif]\ncard: T | image: d.jpg\nvideo: clip.mp4\nimage: https://x.y/e.png', { media });
  assert.deepEqual([...media].sort(), ['a b.png', 'c.gif', 'clip.mp4', 'd.jpg']);
  has(out, '](media/a%20b.png)', '](media/clip.mp4)', '](https://x.y/e.png)');
});

test('markdown export: what Markdown shows is what Verso shows (read back with the importer)', () => {
  // Round trip through Verso's own Markdown importer: the words and marks a reader sees must match.
  const shown = src => P.render(src, { today: '2026-12-20' }).html.replace(/<sup class="fn">[\s\S]*?<\/sup>|<section class="footnotes">[\s\S]*$/g, '')
    .replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  let seed = fuzzSeed(7);
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const bits = ['word', 'snake_case', '/etc/hosts', '5 * 3', '_x', 'a<b', '&amp;', '#tag', 'C#', '$5', '~/x', '[x]', '-', '+', '1.', '2)', '>', '#',
    '\\*', '\\[red: no]', '*bold*', '/it/', '~gone~', '`co*de`', '[red: col]', '[Lk -> https://x.y]', '==hi==', '_u_', '(c)', '->', '--', 'é', '{v}'];
  for (let k = 0; k < fuzzRuns(3000); k++) {
    const src = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => bits[Math.floor(rnd() * bits.length)]).join([' ', ', ', ' ('][Math.floor(rnd() * 3)]);   // (marks glued to letters: the importer can't say that; markdown-it checked)
    const back = P.fromMarkdown(P.toMarkdown(src));
    assert.equal(shown(back), shown(src), `${JSON.stringify(src)}\n -> ${JSON.stringify(P.toMarkdown(src))}\n -> ${JSON.stringify(back)}`);
  }
});

test('markdown import: marks that hold other marks, and a heading that ends in # (regression 2026-12-22)', () => {
  const im = s => P.fromMarkdown(s).trim();
  assert.equal(im('An *italic snake_case word* here'), 'An /italic snake_case word/ here');          // was not italic at all
  assert.equal(im('*one **two** three*'), '/one *two* three/');
  assert.equal(im('**one *two* three**'), '*one /two/ three*');
  assert.equal(im('~~/x, ~gone~~'), '~\\/x, \\~gone~');
  assert.equal(im('*a/ b*'), '/a\\/ b/');                                                            // a / inside must not end the italics
  assert.equal(im('2 * 3 * 4 and snake_case_name'), '2 * 3 * 4 and snake_case_name');
  // a pair that is no mark stays as it is written, and a mark never ends up inside the same one
  assert.equal(P.render(im('**Note:**text')).html.includes('<p data-line="1">**Note:**text</p>'), true);
  assert.equal(im('*a *b* c*'), '/a b c/'); assert.equal(im('**a* b**'), '/a b/*');
  // where Verso's own mark can't stand, its word can
  assert.equal(im('un**believ**able, _/_ and ~~a~b~~'), 'un[b: believ]able, [i: /] and ~a~b~');
  assert.equal(im('``x ` y`` and `` alone'), 'x \\` y and \\`\\` alone');
  has(html('# C#'), '>C#</h1>'); has(html('# Closed #'), '>Closed</h1>');
  assert.equal(P.toMarkdown('intro\n\n## Learn C #\n').includes('#\n'), false);
  const t0 = process.hrtime.bigint();
  P.fromMarkdown('*a '.repeat(20000) + '\n\n' + '**b '.repeat(20000));                              // never closed: still quick
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 3000);
});

test('markdown export: odd pages never throw', () => {
  let seed = fuzzSeed(4242);
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const bits = ['note:', 'more:', 'columns:', 'column:', 'tabs:', 'tab:', 'steps:', 'step:', 'table:', 'diagram:', 'code:', 'image:', 'toc:', '|', '- ', '1. ',
    '[ ] ', '> ', '# ', '```', '*', '/', '_', '~', '==', '`', '[', ']', '->', '[[', ']]', '[footnote:', '[kbd:', '[tip:', '{v}', 'set v = x', '\\', 'text', '\n', '\n  ', '\n    '];
  for (let k = 0; k < fuzzRuns(5000); k++) {
    const src = Array.from({ length: 1 + Math.floor(rnd() * 30) }, () => bits[Math.floor(rnd() * bits.length)]).join(rnd() < 0.5 ? ' ' : '');
    assert.doesNotThrow(() => P.toMarkdown(src), JSON.stringify(src));
  }
  const guide = fs.readFileSync(path.join(__dirname, '..', 'static', 'guide.verso'), 'utf8');
  assert.ok(P.toMarkdown(guide).length > 10000);
});

// regression: Letterpress and Manuscript wrote "Warning" or "Note" in a box, a word nobody typed, 2026-12-23
test('callouts: a box holds only what was typed, in every look', () => {
  for (const f of ['static/verso.css', 'extensions/letterpress/doc.css', 'extensions/manuscript/doc.css']) {
    const css = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    lacks(css, '--label');
    for (const m of css.matchAll(/\.callout[^{},]*::(?:before|after)[^{]*\{([^}]*)\}/g)) assert.match(m[1], /content: "";/, `${f}: ${m[0]}`);
  }
  for (const kw of ['note', 'tip', 'info', 'warning', 'danger', 'success', 'question']) {
    lacks(html(`${kw}:\n  Text below.`), 'callout-title');
    assert.match(html(`${kw}: x`), /<aside[^>]* role="note" aria-label="\w+">/);      // a screen reader can't see the colour or the icon
    has(html(`${kw}: Mine\n  Text below.`), '<p class="callout-title">Mine</p>');
  }
});

// regression: a tab in the word, or a control character before it, hid javascript: from the check; a browser skips both, 2026-12-23
test('links: javascript: is refused however it is spelled', () => {
  for (const u of ['java\tscript:alert(1)', 'java\t\tscr\tipt:alert(1)', '\x01javascript:alert(1)', '\x01 \x1fJavaScript:alert(1)', 'vb\tscript:x', '\x01data:text/html,x', 'da\tta:text/html,x', '\x01\u00a0\x01javascript:x', '\ufeff\x01javascript:x', 'data:image/svg+xml,<svg/onload=alert(1)>'])
    for (const t of [`[x -> ${u}]`, `button: [x -> ${u}]`, `button: x | ${u}`, `card: A | link: ${u}`, `card: A | link=${u}`, `image: a.png | link: ${u}`, `image: a.png | link=${u}`, `embed: ${u}`]) {
      for (const m of html(t).matchAll(/<(?:a|iframe)\b[^>]*?\b(?:href|src)="([^"]*)"/g)) assert.doesNotMatch(new URL(m[1], 'https://x.test/').protocol, /script|data/, JSON.stringify(t));
      for (const m of P.toMarkdown(t).matchAll(/\]\(<?([^)>]*)/g)) assert.doesNotMatch(new URL(m[1], 'https://x.test/').protocol, /script|data/, 'Markdown: ' + JSON.stringify(t));
    }
  // Markdown reads entities and backslashes in an address too
  for (const u of ['javascript&colon;x', 'javascript\\:x', 'java&#115;cript:x', '&#x6a;avascript:x', 'java&Tab;script:x'])
    assert.doesNotMatch(P.toMarkdown(`[x -> ${u}]`), /\\|&(?!amp;)#?\w+;/, u);
  assert.equal(P.toMarkdown('[x -> https://example.com/?a=1&b=2]').trim(), '[x](https://example.com/?a=1&b=2)');
  has(html('image: data:image/png;base64,AAAA'), 'src="data:image/png;base64,AAAA"');
  has(inl('[x -> https://example.com/a?b=c]'), 'href="https://example.com/a?b=c"');
  has(inl('[x -> mailto:a@example.com]'), 'href="mailto:a@example.com"');
});

test('callouts: every type has an icon in manuscript + letterpress, tip is not the success green', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'verso.css'), 'utf8');
  for (const kw of ['note', 'tip', 'info', 'warning', 'danger', 'success', 'question']) {
    assert.match(css, new RegExp(`\\.verso \\.callout-${kw} \\{ --icon: url\\("data:image/svg\\+xml,<svg [^"]+</svg>"\\); \\}`), kw);
    has(html(`${kw}: x`), `callout-${kw}`, 'callout-icon');
  }
  lacks(css, '.theme-manuscript .callout-icon { display: none', '.theme-letterpress .callout-icon { display: none');
  has(css, '.verso .callout-tip { --c: var(--tip);');
  const st = name => [...css.matchAll(new RegExp(`--st-${name}: (#[0-9a-f]{6})`, 'g'))].map(m => m[1]);
  st('tip').forEach((c, i) => assert.notEqual(c, st('success')[i], 'notebook tip sticky differs from success'));
});

test('striped tables: one shared rule for every look, and a look never paints over it', () => {
  const css = fs.readFileSync(path.join(__dirname, '../static/verso.css'), 'utf8');
  assert.match(css, /^\.verso table\.striped tbody tr:nth-child\(even\) \{ background:/m);
  assert.equal(/\.theme-[\w-]+ table\.striped tbody/.test(css), false);
  for (const id of LOOKS) {
    const doc = fs.readFileSync(path.join(EXT, id, 'doc.css'), 'utf8');
    assert.equal(/\b(tr|td)\b[^{]*\{[^}]*background/.test(doc), false, id);
  }
});

test('speed paths give the same output: render parts, per-line highlight, plain-text runs', () => {
  const guide = fs.readFileSync(path.join(__dirname, '..', 'static', 'guide.verso'), 'utf8');
  const r = P.render(guide + '\nA note[footnote: here].\n');
  // parts = the top-level blocks the preview patches one by one; together they are the article
  // (the footnotes section follows the last block with no newline between)
  const notes = r.parts[r.parts.length - 1];
  assert.ok(notes.startsWith('<section class="footnotes">'));
  assert.equal(r.html, `<article class="verso ${r.classes}">${r.parts.slice(0, -1).join('\n')}${notes}</article>`);
  assert.equal(P.highlightVersoLines(guide).length, guide.split('\n').length);
  assert.equal(P.highlightVersoLines(guide).join('\n'), P.highlightVerso(guide));
  // the plain-run fast path must not swallow anything a rule starts on
  assert.equal(inl('ab\\😀c'), 'ab😀c');                  // escape before an emoji: no doubled half
  assert.equal(inl('a<b & "c"'), 'a&lt;b &amp; &quot;c&quot;');
  has(inl('see http://x.org now'), '<a href="http://x.org" class="ext">');
  has(inl('(www.x.org)'), '<a href="https://www.x.org"');
  assert.equal(inl('thewww.x.org'), 'thewww.x.org');     // mid-word: not a link
  has(inl('so *bold* and /it/ (c) -> x'), '<strong>bold</strong>', '<em>it</em>', '©', '→');
});

test('hover help: settings and options carry data-help, shown in one text-only bubble', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const index = read('static/index.html'), app = read('static/app.js'), css = read('static/app.css'), ai = read('extensions/ai/ai.js');
  for (const id of ['data-mode-pick="dark"', 'data-text-pick="large"', 'data-export="html"', 'data-export="print"', 'data-scope="all"',
    'id="replaceAll"', 'id="versionRestore"', 'id="binEmpty"', 'id="scanMedia"']) {
    assert.match(index, new RegExp(`${id}[^>]*data-help="[^"<>]{20,}"`), id);
  }
  assert.match(index, /<label class="bar-row" data-help="[^"]+"><input type="checkbox" id="scrollSyncBox">/);
  for (const id of ['aiClaudePath', 'aiLocalUrl', 'aiLocalModel', 'aiLogin', 'aiAskInput']) assert.match(ai, new RegExp(`id="${id}"[^>]*data-help="`), id);
  for (const k of ['rewrite', 'convert', 'diagram', 'ask']) assert.match(ai, new RegExp(`\\n\\s+${k}: '`), 'feature help ' + k);
  assert.match(app, /helpTip\.textContent = seen/); assert.ok(!/helpTip\.innerHTML/.test(app));           // text only
  assert.match(css, /\.help-tip \{[^}]*font: calc\(13px \* var\(--ts\)\)/);   // follows View > Text size
  assert.ok(!/Windows: C:\\[A-Za-z]/.test(ai), 'backslashes in the template literal must be doubled');
});

test('page frames never run scripts (History/AI frames share the origin only so the sign-in cookie reaches /media/)', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'static', 'index.html'), 'utf8') + fs.readFileSync(path.join(root, 'extensions', 'ai', 'ai.js'), 'utf8');
  const frames = [...html.matchAll(/<iframe[^>]*id="(preview|versionPage|aiPage)"[^>]*>/g)];
  assert.strictEqual(frames.length, 3);
  for (const [tag, id] of frames) {
    const sb = /sandbox="([^"]*)"/.exec(tag);
    assert.ok(sb, `${id} is sandboxed`);
    assert.ok(!/allow-scripts|allow-forms|allow-top-navigation/.test(sb[1]), `${id}: ${sb[1]}`);
  }
});

test('tags: a tags: line shows as tags, and the three copies of the rule agree (verso.js, desktop store.js, server.py)', () => {
  const h = html('title: T\ntags: Work, home lab, #work\n\ntext');
  has(h, 'class="doc-tags"', '<span class="tag">#Work</span>', '<span class="tag">#home lab</span>');
  assert.equal(h.match(/class="tag"/g).length, 2);
  lacks(html('tags:'), 'doc-tags');
  const { Store } = require('../core/store.js');
  for (const t of ['tags: a b  #c', 'tags: x, y\ntags: Y, z', 'tags: ' + 'q'.repeat(60), 'tags: <b>x</b>']) {
    assert.deepEqual(P.pageTags(t), Store.pageTags(t), t);
  }
  has(html('tags: <b>x</b>'), '#&lt;b&gt;x&lt;/b&gt;');
});

test('open to-dos: unticked lines only, never inside code (desktop store.js; server.py is tested the same way)', () => {
  const { Store } = require('../core/store.js');
  const doc = '[ ] call Ann\n- [x] done\n- [ ] buy milk\n```\n[ ] not this\n```\ncode: text\n  [ ] nor this\n[ ] after code\n  - [ ] nested';
  assert.deepEqual(Store.openTodos(doc), [[1, 'call Ann'], [3, 'buy milk'], [9, 'after code'], [10, 'nested']]);
  // a page saved with Windows line endings (server.py finds these too)
  assert.deepEqual(Store.openTodos(doc.replace(/\n/g, '\r\n')), [[1, 'call Ann'], [3, 'buy milk'], [9, 'after code'], [10, 'nested']]);
});

test('zip: what is written reads back, deflated or stored, and broken or oversized archives are refused', () => {
  const Z = require('../static/zip.js');
  const zlib = require('node:zlib');
  const files = [{ name: 'a.txt', data: 'hello '.repeat(100) }, { name: 'dir/ü.bin', data: new Uint8Array([0, 1, 2, 255]) }, { name: 'empty', data: '' }];
  for (const deflate of [null, b => zlib.deflateRawSync(b)]) {
    const z = Z.zip(files, deflate ? { deflate } : {});
    const back = Z.unzip(z, { inflate: b => zlib.inflateRawSync(b) });
    assert.deepEqual(back.map(f => f.name), ['a.txt', 'dir/ü.bin', 'empty']);
    assert.equal(Buffer.from(back[0].data).toString(), 'hello '.repeat(100));
    assert.deepEqual([...back[1].data], [0, 1, 2, 255]);
  }
  // Python's zipfile can read ours (what Word and the server rely on)
  const tmp = path.join(require('node:os').tmpdir(), `verso-zip-${process.pid}.zip`);
  fs.writeFileSync(tmp, Z.zip(files, { deflate: b => zlib.deflateRawSync(b) }));
  const out = require('node:child_process').execFileSync('python3', ['-c', 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(), len(z.read("a.txt")))', tmp]).toString().trim();
  fs.unlinkSync(tmp);
  assert.equal(out, 'None 600');
  const z = Z.zip(files);
  const bad = Uint8Array.from(z); bad[40] ^= 0xff;            // a byte of a.txt changed: the CRC catches it
  assert.throws(() => Z.unzip(bad), /broken/);
  assert.throws(() => Z.unzip(z, { maxFile: 10 }), /too large/);
  assert.throws(() => Z.unzip(new Uint8Array(30)), /not a zip/);
  // no zip64: more files than the format counts is an error, never a .zip that wraps around
  assert.throws(() => Z.zip(Array.from({ length: 0x10000 }, (_, i) => ({ name: 'f' + i, data: '' }))), /too large/);
});

test('new tools are shipped to the desktop app and have hover help', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const index = read('static/index.html'), install = read('desktop/install.sh'), pkg = read('desktop/package.json');
  for (const f of ['zip.js', 'convert.js', 'tools.js']) {
    assert.ok(index.includes(`/static/${f}`), f);
    assert.ok(install.includes(` ${f} `), 'install.sh copies ' + f);
    assert.ok(pkg.includes(`"${f}"`), 'package.json ships ' + f);
  }
  // 2026-12-22: every icon has a description
  const icons = [...index.matchAll(/<button class="ib[^>]*>/g)].map(m => m[0]);
  assert.ok(icons.length > 12);
  for (const b of icons) assert.match(b, /data-ic="\w+" data-tip="[^"]{4,}"/, b);
  const drawn = read('static/icons.js');
  for (const b of icons) assert.match(drawn, new RegExp(`\\b${b.match(/data-ic="(\w+)"/)[1]}: '`), b);
  // regression: the open list of a drop-down had light words on white in the dark looks, 2026-12-22
  assert.match(read('static/app.css'), /^select option \{ background: var\(--menu-bg\); color: var\(--menu-fg\); \}/m);
  for (const id of ['backupMedia', 'backupHistory', 'smartPasteBox', 'linkPasteBox']) assert.match(index, new RegExp(`data-help="[^"<>]{20,}"><input type="checkbox" id="${id}"`), id);
  for (const id of ['id="backupBtn"', 'data-export="docx"']) {
    assert.match(index, new RegExp(`${id}[^>]*data-help="[^"<>]{20,}"|data-help="[^"<>]{20,}"[^>]*${id}`), id);
  }
});

// user, 2026-12-22: the white Letterpress page could not be told apart from the bars around it
test('the frame around the page: seen apart from it in every look, buttons on it seen apart from the frame', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const lum = h => h.slice(1).match(/../g).map(v => { const n = parseInt(v, 16) / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  for (const [look, app, doc] of [['notebook', 'static/app.css', 'static/verso.css'], ['manuscript', 'extensions/manuscript/app.css', 'extensions/manuscript/doc.css'], ['letterpress', 'extensions/letterpress/app.css', 'extensions/letterpress/doc.css']]) {
    for (const dark of [false, true]) {
      const rule = (f, sel) => { const css = read(f), i = css.indexOf(sel); assert.ok(i >= 0, sel); return css.slice(i, css.indexOf('}', i)); };
      const tok = (t, n) => new RegExp(`--${n}: (#[0-9a-f]{6});`).exec(t)?.[1];
      const t = rule(app, `html[data-theme="${look}"]${dark ? '[data-dark="1"]' : ''} {`), d = rule(doc, `.theme-${look}${dark ? '.mode-dark' : ''} {`);
      const where = look + (dark ? ' dark' : ' light'), frame = tok(t, 'app-bg');
      assert.ok(contrast(frame, tok(t, 'page')) >= 1.1, `${where}: frame against page ${contrast(frame, tok(t, 'page')).toFixed(2)}`);
      assert.equal(tok(d, 'surround'), frame, where + ': exported pages sit on the same colour');
      for (const n of ['app-fg', 'app-muted']) assert.ok(contrast(tok(t, n), frame) >= 4.5, `${where}: ${n} on the frame`);
      if (tok(t, 'on')) assert.ok(contrast(tok(t, 'on'), frame) >= 1.2 && lum(tok(t, 'on')) < lum(frame), where + ': buttons are darker than the frame');
    }
  }
});

test('second colours: a class on the page, only known ones, each readable and different in every look, light and dark', () => {
  const V = require('../static/verso.js');
  assert.match(V.render('hi', { theme: 'notebook', colors: { notebook: 'red' } }).classes, / color-red$/);
  assert.doesNotMatch(V.render('hi', { theme: 'notebook', colors: { notebook: 'x" onload="' } }).classes, /color-/);
  assert.doesNotMatch(V.render('hi', { theme: 'notebook' }).classes, /color-/);
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  // oklch -> relative luminance (clipped to sRGB, as browsers do), enough to check contrast
  const rgb = (L, C, H) => {
    const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
    const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s]
      .map(x => Math.min(1, Math.max(0, x)));
  };
  const lum = c => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
  const hex = h => { const x = h.length === 4 ? [...h.slice(1)].map(c => c + c) : h.slice(1).match(/../g); return x.map(v => { const n = parseInt(v, 16) / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }); };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const hues = Object.fromEntries([...read('static/app.css').matchAll(/^\[data-color="(\w+)"\] \{ --h: ([\d.]+); --fl: ([\d.]+); --fc: ([\d.]+); \}/gm)].map(m => [m[1], m.slice(2).map(Number)]));
  assert.deepEqual(Object.keys(hues), V.COLORS);
  for (const c of V.COLORS) assert.match(read('static/verso.css'), new RegExp(`\\.color-${c} \\{ --h: ${hues[c][0]}; --fl: ${hues[c][1]}; --fc: ${hues[c][2]}; \\}`), 'the same hue in pages: ' + c);
  const lab = c => {            // linear sRGB -> OKLab, where the distance is how different two colours look
    const l = Math.cbrt(.4122214708 * c[0] + .5363325363 * c[1] + .0514459929 * c[2]), m = Math.cbrt(.2119034982 * c[0] + .6806995451 * c[1] + .1073969566 * c[2]), s = Math.cbrt(.0883024619 * c[0] + .2817188376 * c[1] + .6299787005 * c[2]);
    return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
  };
  const seen = new Set();
  for (const [look, file] of [['notebook', 'static/app.css'], ['manuscript', 'extensions/manuscript/app.css'], ['letterpress', 'extensions/letterpress/app.css']]) {
    for (const dark of ['', '[data-dark="1"]']) {
      const css = read(file), at = sel => { const i = css.indexOf(sel); assert.ok(i >= 0, sel); return css.slice(i, css.indexOf('}', i)); };
      const base = at(`html[data-theme="${look}"]${dark} {`), body = at(`html[data-theme="${look}"]${dark}[data-color],`), dots = [];
      const tok = (t, n) => new RegExp(`--${n}: ([^;]+);`).exec(t)?.[1];
      for (const c of V.COLORS) {
        const [h, fl, fc] = hues[c];
        const colour = v => {
          if (v[0] === '#') return hex(v);
          if (v.startsWith('var(')) return colour(tok(body, /--([\w-]+)/.exec(v)[1]) || tok(base, /--([\w-]+)/.exec(v)[1]));
          const nums = v.replace(/var\(--h\)/g, h).replace(/var\(--fl\)/g, fl).replace(/var\(--fc\)/g, fc).replace(/calc\(([\d.*+ -]+)\)/g, (m, e) => Function(`return ${e}`)());
          return rgb(...nums.slice(6, -1).trim().split(/\s+/).map(Number));
        };
        const primary = colour(tok(body, 'primary')), where = `${look}${dark} ${c}`;
        assert.ok(contrast(primary, colour(tok(body, 'primary-fg'))) >= 4.5, where + ': text on a button ' + contrast(primary, colour(tok(body, 'primary-fg'))).toFixed(2));
        assert.ok(contrast(colour(tok(body, 'brand')), colour(tok(base, 'app-bg'))) >= 4, where + ': folder names ' + contrast(colour(tok(body, 'brand')), colour(tok(base, 'app-bg'))).toFixed(2));
        if (tok(body, 'accent')) assert.ok(contrast(colour(tok(body, 'accent')), colour(tok(base, 'page'))) >= 4.5, where + ': accent text ' + contrast(colour(tok(body, 'accent')), colour(tok(base, 'page'))).toFixed(2));
        if (c !== V.OWN_COLOR[look]) dots.push([c, lab(primary)]);
        seen.add(primary.map(x => x.toFixed(3)).join());
      }
      // regression: Letterpress had the same green twice, Notebook two yellows (its own colour and the one in the list), 2026-12-22
      dots.push(['own', lab(hex(tok(base, 'own')))]);
      for (const [i, [a, x]] of dots.entries()) for (const [b, y] of dots.slice(i + 1)) {
        const d = Math.hypot(...x.map((v, k) => v - y[k]));
        assert.ok(d >= .065, `${look}${dark}: ${a} and ${b} look the same (${d.toFixed(3)})`);
      }
    }
  }
  assert.equal(seen.size, 48, 'no look shares a colour with another');
});
