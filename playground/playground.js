/*
 * The Verso playground (GitHub Pages): type Verso on the left, see the page on the right.
 * Uses the same renderer as the app (verso/verso.js) and the same page styles (verso.css plus the
 * looks' doc.css). Nothing leaves the browser: the text is kept in localStorage.
 * playground/build.js copies Verso's files next to this one and writes looks.json.
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const src = $('src'), out = $('out'), lookSel = $('look'), exampleSel = $('example'), modeBtn = $('mode');
  const store = {
    get: k => { try { return localStorage.getItem('verso-play.' + k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem('verso-play.' + k, v); } catch { /* storage blocked */ } },
  };

  const START = `title: Hello, Verso
subtitle: Write like you talk. Get a web page.

tip: Change anything on the left and watch this side update.

# Two rules

columns:
  card: Blocks | blue
    A word and a colon at the *start of a line*.
    Anything indented under it belongs to it.
  card: Inline | purple
    A word and a colon in [mark: square brackets],
    anywhere in a line: [red: like this].

# Text that reads naturally

*bold*, /italic/, _underline_, ~strike~, ==highlight== and \`code\`.
Links use an arrow: [Verso on GitHub -> https://github.com/Verso-editor/verso]

[badge: New] [badge: Done | green] Press [kbd: Ctrl+S] to save. Progress: [progress: 70 | green]

# Boxes

note: Callouts come in note, tip, info, warning, danger, success and question.

steps:
  step: Write
    Type on the left.
  step: Look
    The page updates as you type.
  step: Share
    Export one HTML file, a PDF or a Word document from the app.

tabs:
  tab: Windows
    Download the installer or the portable app.
  tab: Linux
    Run \`desktop/install.sh\`.

# Tables and diagrams

table: Team | striped
  Name | Role | Since
  Ann | Editor | 2019
  Ben | Writer | 2023

diagram: How Verso works | right
  Your text -> Verso -> Web page
  Verso -> PDF
  Verso -> Word
  Verso | blue round

quote: Simplicity is the ultimate sophistication. | Leonardo da Vinci
`;
  const examples = { start: START, blank: '', guide: null };

  // ------------------------------------------------------------- looks
  let looks = [];          // [{ id, name, css: 'path' }] from looks.json (add-on looks)
  const builtIn = [{ id: 'notebook', name: 'Notebook' }];

  async function loadLooks() {
    try { looks = await (await fetch('looks.json')).json(); } catch { looks = []; }
    for (const l of looks) Verso.registerTheme(l.id, l.typefaces);
    lookSel.innerHTML = [...builtIn, ...looks].map(l => `<option value="${l.id}">${l.name}</option>`).join('');
    lookSel.value = [...builtIn, ...looks].some(l => l.id === store.get('look')) ? store.get('look') : 'notebook';
  }

  // ------------------------------------------------------------- dark / light
  let dark = store.get('mode') ? store.get('mode') === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  function applyMode() {
    document.documentElement.dataset.dark = dark ? '1' : '0';
    modeBtn.textContent = dark ? 'Light' : 'Dark';
    modeBtn.setAttribute('aria-pressed', String(dark));
  }

  // ------------------------------------------------------------- preview
  // The frame shows the page with Verso's own styles; scripts stay off in it (sandbox without allow-scripts).
  const frameReady = new Promise(resolve => {
    out.addEventListener('load', () => {
      const doc = out.contentDocument;
      doc.addEventListener('click', e => {
        const a = e.target.closest('a[href]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (href.startsWith('#')) {             // contents, footnotes: scroll inside the preview
          e.preventDefault();
          doc.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ behavior: 'smooth' });
        } else if (/^https?:/i.test(href)) {    // web links open in a new tab
          e.preventDefault();
          window.open(href, '_blank', 'noopener');
        } else {
          e.preventDefault();                   // links to other pages of a library don't exist here
        }
      });
      resolve(doc);
    }, { once: true });
  });
  function initFrame() {
    const links = ['verso/fonts/fonts.css', 'verso/verso.css', ...looks.map(l => l.css)]
      .map(h => `<link rel="stylesheet" href="${new URL(h, location.href)}">`).join('');
    out.srcdoc = `<!doctype html><html><head><meta charset="utf-8">${links}</head><body class="verso-page verso-preview"></body></html>`;
  }

  let timer = 0;
  async function render() {
    const doc = await frameReady;
    let r;
    try {
      r = Verso.render(src.value, { theme: lookSel.value, mode: dark ? 'dark' : 'light', types: {}, mediaBase: 'verso/', docLink: n => '#' });
    } catch (e) {
      console.error(e);
      return;   // keep the last good page
    }
    doc.body.className = 'verso-page verso-preview ' + r.classes;
    doc.body.innerHTML = r.html;
    doc.title = r.title || 'Verso';
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(render, 80); };

  // ------------------------------------------------------------- examples
  async function loadExample(id) {
    if (id === 'guide' && examples.guide === null) {
      try {
        examples.guide = (await (await fetch('verso/guide.verso')).text())
          .replace(/Nothing here is saved; press \*Save a copy\* at the top to keep your changes\./, 'Your text stays in this browser.');
      } catch { examples.guide = '# The guide could not load\n\nTry again in a moment.'; }
    }
    src.value = examples[id] ?? '';
    store.set('example', id);
    store.set('text', src.value);
    src.scrollTop = 0;
    render();
  }

  // ------------------------------------------------------------- editor niceties
  src.addEventListener('keydown', e => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {   // indent with two spaces
      e.preventDefault();
      const { selectionStart: s, selectionEnd: t } = src;
      src.setRangeText('  ', s, t, 'end');
      later(); store.set('text', src.value);
    }
  });
  src.addEventListener('input', () => { later(); store.set('text', src.value); });
  lookSel.addEventListener('change', () => { store.set('look', lookSel.value); render(); });
  modeBtn.addEventListener('click', () => { dark = !dark; store.set('mode', dark ? 'dark' : 'light'); applyMode(); render(); });
  exampleSel.addEventListener('change', () => {
    const mine = store.get('text');
    const current = examples[store.get('example') || 'start'];
    if (mine && current !== undefined && mine !== current && !confirm('Replace your text with this example?')) {
      exampleSel.value = store.get('example') || 'start';
      return;
    }
    loadExample(exampleSel.value);
  });

  // ------------------------------------------------------------- start
  (async () => {
    applyMode();
    await loadLooks();
    initFrame();
    const id = store.get('example') || 'start';
    exampleSel.value = id in examples ? id : 'start';
    const saved = store.get('text');
    if (saved !== null) { src.value = saved; render(); }
    else loadExample(exampleSel.value);
  })();
})();
