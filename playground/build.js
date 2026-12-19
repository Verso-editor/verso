#!/usr/bin/env node
/*
 * Builds the playground for GitHub Pages into playground/dist/: the playground's own files plus
 * the Verso files it uses (renderer, page styles, fonts, the guide) and the add-on looks.
 * No dependencies:  node playground/build.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const here = __dirname;
const root = path.join(here, '..');
const dist = path.join(here, 'dist');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'verso'), { recursive: true });

const copy = (from, to) => fs.cpSync(from, to, { recursive: true });

for (const f of ['index.html', 'playground.css', 'playground.js']) copy(path.join(here, f), path.join(dist, f));
if (fs.existsSync(path.join(here, 'social.png'))) copy(path.join(here, 'social.png'), path.join(dist, 'social.png'));

for (const f of ['verso.js', 'verso.css', 'guide.verso', 'favicon.svg', 'fonts']) {
  copy(path.join(root, 'static', f), path.join(dist, 'verso', f));
}

// Add-on looks: their page stylesheet (doc.css) and typefaces
const looks = [];
const extDir = path.join(root, 'extensions');
for (const id of fs.readdirSync(extDir).sort()) {
  let m;
  try { m = JSON.parse(fs.readFileSync(path.join(extDir, id, 'manifest.json'), 'utf8')); } catch { continue; }
  if (m.kind !== 'look' || m.id !== id) continue;
  const css = m.documentCss || 'doc.css';
  copy(path.join(extDir, id, css), path.join(dist, 'looks', id, css));
  if (m.fontsCss) copy(path.dirname(path.join(extDir, id, m.fontsCss)), path.join(dist, 'looks', id, path.dirname(m.fontsCss)));
  looks.push({ id, name: m.name, typefaces: m.typefaces, css: `looks/${id}/${css}` });
}
fs.writeFileSync(path.join(dist, 'looks.json'), JSON.stringify(looks, null, 2));
fs.writeFileSync(path.join(dist, '.nojekyll'), '');

console.log(`playground built in ${path.relative(process.cwd(), dist) || dist} (${looks.length} add-on looks)`);
