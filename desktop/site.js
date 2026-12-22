'use strict';
/*
 * Export pages as a small static website: one .html per page, [[links]] between them turned into
 * links between the files, used uploads copied to media/, used fonts to fonts/, and an index.html
 * (a page called Home or Index becomes the index; otherwise a contents page is made).
 * The folder can be opened straight from disk or put on any web server.
 */
const fs = require('fs');
const path = require('path');

function fileNames(names, Verso) {
  const out = new Map(), taken = new Set(['index']);
  for (const n of names) {
    const low = n.toLowerCase();
    if ((low === 'home' || low === 'index') && !taken.has('__home')) { taken.add('__home'); out.set(low, 'index'); continue; }
    const base = Verso.slugify(n) || 'page';
    let f = base, k = 2;
    while (taken.has(f)) f = `${base}-${k++}`;
    taken.add(f);
    out.set(low, f);
  }
  return out;
}

/** A contents page in Verso itself: pages by folder, newest folders first is not needed - alphabetical. */
function contentsSource(title, names, groups) {
  const by = new Map();
  for (const n of names) {
    const g = groups[n] || '';
    if (!by.has(g)) by.set(g, []);
    by.get(g).push(n);
  }
  const keys = [...by.keys()].sort((a, b) => (a === '') - (b === '') || a.toLowerCase().localeCompare(b.toLowerCase()));
  let s = `title: ${title}\n\n`;
  for (const g of keys) {
    if (keys.length > 1) s += `# ${g || 'Other pages'}\n\n`;
    for (const n of by.get(g)) s += `- [[${n}]]\n`;
    s += '\n';
  }
  return s;
}

/**
 * opts: { store, Store, Verso, staticDir, outDir, names (pages to include), title, theme, types, colors,
 *         looks (installed add-on looks: [{ id, typefaces, docCss, fontsCss, fontsDir }], extensions.js) }
 * Returns { pages, media, fonts, missing } - missing = uploads a page uses that are not in media/.
 */
function exportSite(opts) {
  const { store, Verso, staticDir, outDir, theme, types, colors } = opts;
  // locked pages (static/lock.js) stay out: their text is encrypted, and a website is for reading
  const names = opts.names.filter(n => store.exists(n) && !store.read(n).startsWith('locked: verso 1\n'));
  const groups = store.loadGroups().docs;
  const css = fs.readFileSync(path.join(staticDir, 'verso.css'), 'utf8');
  const fontsCssFile = path.join(staticDir, 'fonts', 'fonts.css');
  // every font face with its file's full path in url(); write() turns those into fonts/<file>
  let fontsCss = fs.existsSync(fontsCssFile) ? Verso.rebaseFonts(fs.readFileSync(fontsCssFile, 'utf8'), path.join(staticDir, 'fonts') + path.sep) : '';
  const lookCss = {}, looks = opts.looks || [];
  // the Verso module lives on in the main process: forget looks removed since the last export
  for (const t of [...Verso.THEMES]) if (t !== 'notebook' && !looks.some(l => l.id === t)) Verso.unregisterTheme(t);
  for (const l of looks) {
    if (!Verso.registerTheme(l.id, l.typefaces)) continue;
    lookCss[l.id] = l.docCss;
    if (l.fontsCss) fontsCss += '\n' + Verso.rebaseFonts(l.fontsCss, l.fontsDir + path.sep);
  }
  const files = fileNames(names, Verso);
  const known = new Set(names.map(n => n.toLowerCase()));
  const media = new Set(), fonts = new Map(), missing = new Set();   // fonts: file name -> full path
  const renderOpts = { mediaBase: 'media/', theme, types, colors, mode: 'auto', fontsCss, lookCss,
    // a link to a page outside the export stays visible text but goes nowhere useful: point it at the index
    docLink: n => (known.has(n.trim().toLowerCase()) ? files.get(n.trim().toLowerCase()) : 'index') + '.html' };

  fs.mkdirSync(outDir, { recursive: true });
  const write = (file, source) => {
    let html = Verso.renderPage(source, css, renderOpts);
    const cut = html.indexOf('</style>');
    html = html.slice(0, cut).replace(/url\("([^"]+\.woff2)"\)/g, (m, f) => { fonts.set(path.basename(f), f); return `url("fonts/${path.basename(f)}")`; }) + html.slice(cut);
    for (const m of html.matchAll(/(?:src|href|poster)="media\/([^"]+)"/g)) {
      let f;
      try { f = decodeURI(m[1].replace(/&amp;/g, '&')); } catch { continue; }
      if (f.includes('/') || f.startsWith('.')) continue;
      if (fs.existsSync(store.p('media', f))) media.add(f); else missing.add(f);
    }
    fs.writeFileSync(path.join(outDir, file + '.html'), html);
  };

  for (const n of names) write(files.get(n.toLowerCase()), store.read(n));
  if (![...files.values()].includes('index')) write('index', contentsSource(opts.title || 'Pages', names, groups));

  if (media.size) fs.mkdirSync(path.join(outDir, 'media'), { recursive: true });
  for (const f of media) fs.copyFileSync(store.p('media', f), path.join(outDir, 'media', f));
  if (fonts.size) fs.mkdirSync(path.join(outDir, 'fonts'), { recursive: true });
  for (const [f, from] of fonts) {
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(outDir, 'fonts', f));
  }
  return { pages: names.length, media: media.size, fonts: fonts.size, missing: [...missing], locked: opts.names.length - names.length };
}

module.exports = { exportSite, fileNames, contentsSource };
