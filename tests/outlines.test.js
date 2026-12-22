'use strict';
/* House rule (user, 2026-12-22): nothing in Verso is drawn with an outline. Things stand out by a fill, bold text
 * or a tone; never by a coloured edge, bar, ring or shadow (no shadows at all since the roadmap of the same day), and controls have no line all the way round.
 * This reads every stylesheet, so a new rule that breaks it fails here. node --test tests/outlines.test.js */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = ['static/app.css', 'static/mobile.css', 'desktop/renderer/desktop.css', 'extensions/ai/ai.css',
  'static/signin/signin.css', 'extensions/sync/sync.css', 'extensions/draw/draw.css', 'extensions/letterpress/app.css', 'extensions/manuscript/app.css'];
const DOC = ['static/verso.css', 'extensions/letterpress/doc.css', 'extensions/manuscript/doc.css'];

// drawings and things that are lines by nature, not outlines
const ALLOWED = [
  '.verso .box.done::after',        // the tick in a tick box, drawn with two borders
  '.verso a.button-outline',        // the writer asked for this one: "button: … | outline"
  '.verso .video-play::after',      // the play triangle
  '.grid-table td',                 // cell lines of the table editor
];
const COLOUR = /var\(--(accent|brand|primary|hi|mark|danger|c|ic|wash|red|orange|yellow|green|blue|purple|pink|tip|tok-[a-z]+)\b/;
const vivid = v => [...v.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)].some(([, h]) => {
  const x = h.length === 3 ? [...h].map(c => c + c) : h.match(/../g);
  const n = x.map(c => parseInt(c, 16));
  return Math.max(...n) - Math.min(...n) > 60;
});

/** [selector, property, value] of every declaration; @media wrappers are looked through. */
function* declarations(file) {
  const css = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\("[^"]*"\)/g, 'url()');
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const d of body.split(';')) {
      const i = d.indexOf(':');
      if (i > 0) yield [sel.trim().replace(/\s+/g, ' '), d.slice(0, i).trim(), d.slice(i + 1).trim()];
    }
  }
}
const line = p => /^(border(?!.*radius|-collapse|-spacing|-image)|outline(?!-offset)|box-shadow|--[a-z-]*shadow$)/.test(p);

test('no coloured outlines, bars or hard shadows, in any look', () => {
  const bad = [];
  let seen = 0;
  for (const f of [...APP, ...DOC]) {
    for (const [sel, p, v] of declarations(f)) {
      if (!line(p)) continue;
      seen++;
      if ((COLOUR.test(v) || vivid(v)) && !ALLOWED.includes(sel)) bad.push(`${f}: ${sel} { ${p}: ${v} }`);
    }
  }
  assert.ok(seen > 40, 'the stylesheets were read');
  assert.deepEqual(bad, []);
});

test('no line all the way round a control, menu or window in the app', () => {
  const bad = [];
  for (const f of APP) {
    for (const [sel, p, v] of declarations(f)) {
      const round = p === 'border' && !/^(0|none)\b/.test(v) && !/transparent/.test(v);
      const ring = p === 'box-shadow' && /(^|,)\s*(inset )?0 0 0 [\d.]+px/.test(v);
      if ((round || ring) && !ALLOWED.includes(sel)) bad.push(`${f}: ${sel} { ${p}: ${v} }`);
    }
  }
  assert.deepEqual(bad, []);
});

test('no shadows, in the app or in pages', () => {
  // the picture option `shadow` is the writer's own choice; the inset line above a folder is a divider
  const allowed = ['.verso .figure.img-shadow img', '.doclist li.group:not(:first-child)'];
  const bad = [];
  for (const f of [...APP, ...DOC]) {
    for (const [sel, p, v] of declarations(f)) {
      if (/^(box-shadow|text-shadow|--[a-z-]*shadow)$/.test(p) ? v !== 'none' : /drop-shadow/.test(v)) if (!allowed.includes(sel)) bad.push(`${f}: ${sel} { ${p}: ${v} }`);
    }
  }
  assert.deepEqual(bad, []);
});
