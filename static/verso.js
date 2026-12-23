/*
 * Verso - a friendly document language that renders to HTML.
 *
 * Two rules cover almost everything:
 *   blocks   ->  `keyword: text` at the start of a line, children indented below
 *   inline   ->  `[keyword: text]` anywhere in a line, `[text -> link]` for links
 * plus a few marks that read naturally: *bold* /italic/ _underline_ ~strike~ ==highlight== `code`.
 *
 * Works in the browser (window.Verso) and in Node (require / CLI:
 *   node verso.js doc.verso [-o out.html]).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Verso = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- vocabulary
  const CALLOUTS = {
    note: ['📝', 'Note'], tip: ['💡', 'Tip'], info: ['ℹ️', 'Info'], warning: ['⚠️', 'Warning'],
    danger: ['⛔', 'Danger'], success: ['✅', 'Success'], question: ['❓', 'Question'],
  };
  const BLOCK_KW = new Set([...Object.keys(CALLOUTS), 'more', 'columns', 'column', 'cards', 'card',
    'tabs', 'tab', 'steps', 'step', 'table', 'image', 'video', 'audio', 'embed', 'code', 'html', 'css',
    'toc', 'quote', 'center', 'right', 'title', 'subtitle', 'author', 'date', 'theme', 'tags',
    'pagebreak', 'space', 'button', 'diagram']);
  const RAW_KW = new Set(['code', 'html', 'css', 'table', 'diagram']);
  const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'gray'];
  const INLINE_KW = new Set([...COLORS, 'color', 'mark', 'big', 'small', 'sup', 'sub', 'b', 'i',
    'u', 's', 'kbd', 'badge', 'button', 'tip', 'footnote', 'image', 'progress']);
  const IMG_FLAGS = ['small', 'medium', 'large', 'full', 'left', 'right', 'center', 'round',
    'border', 'shadow'];
  const IMG_SIZES = { small: '30%', medium: '50%', large: '75%', full: '100%' };
  const EMPHASIS = [['==', 'mark'], ['*', 'strong'], ['/', 'em'], ['_', 'u'], ['~', 's']];

  const KW_RE = /^([a-z]+):(?:\s+(.*))?$/;
  const SET_RE = /^set\s+([A-Za-z_][\w-]*)\s*=\s*(.*)$/;
  const FENCE_RE = /^(`{3,}|~{3,})\s*(.*)$/;
  const LIST_RE = /^(?:([-*+])|(\d+)[.)]|\[([ xX])\])\s+(.*)$/;
  const CHECK_RE = /^\[([ xX])\]\s+(.*)$/;

  // ------------------------------------------------------------------ helpers
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => { s = String(s); return /[&<>"']/.test(s) ? s.replace(/[&<>"']/g, c => ESC[c]) : s; };
  const isBound = ch => ch === undefined || /[\s\p{P}\p{S}]/u.test(ch);
  const cls = s => String(s).toLowerCase().replace(/[^a-z0-9-]/g, '');

  function slugify(s) {
    return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  }

  /** Text of an inline string with the markup stripped (for ids, TOC, titles). */
  function plain(s) {
    return String(s)
      .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, a, b) => (b || a).trim())
      .replace(/\[([^\]]*?)\s*->[^\]]*\]/g, '$1')
      .replace(/\[[a-z]+:\s*([^\]|]*)[^\]]*\]/g, '$1')
      .replace(/\\(.)/g, '$1').replace(/[*_~=`]/g, '').replace(/(^|\s)\/|\/(\s|$)/g, '$1$2')
      .trim();
  }

  /** An address that can't run anything, else '#'. `picture`: it goes into an <img> or the like, where a picture written out as data: is harmless. */
  function safeUrl(u, picture) {
    // as a browser reads it: tabs and line breaks anywhere, and spaces and control characters at the ends, don't count
    u = String(u || '').replace(/[\t\n\r]/g, '').replace(/^[\s\x00-\x20]+|[\s\x00-\x20]+$/g, '');
    if (/^(javascript|vbscript|data):/i.test(u) && !(picture && /^data:image\//i.test(u))) return '#';
    return u;
  }

  function safeColor(c) {
    c = String(c || '').trim();
    return /^#[0-9a-f]{3,8}$/i.test(c) || /^[a-z]{3,20}$/i.test(c) ? c : 'inherit';
  }

  function cssLength(v) {
    v = String(v || '').trim();
    if (/^\d+(\.\d+)?$/.test(v)) return v + 'px';
    return /^\d+(\.\d+)?(px|%|em|rem|vw|vh)$/.test(v) ? v : '';
  }

  /** Index of the `]` matching the `[` at i, honouring escapes, nesting and `code`. */
  function matchBracket(s, i) {
    let depth = 0;
    for (let k = i; k < s.length; k++) {
      const ch = s[k];
      if (ch === '\\') { k++; continue; }
      if (ch === '`') { const j = s.indexOf('`', k + 1); if (j > 0) { k = j; continue; } }
      if (ch === '[') depth++;
      else if (ch === ']' && --depth === 0) return k;
    }
    return -1;
  }

  /** Split on `|` that is not escaped and not inside [..] or `code`. */
  function splitPipes(s) {
    const parts = []; let cur = '', depth = 0;
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (ch === '\\' && k + 1 < s.length) { cur += ch + s[++k]; continue; }
      if (ch === '`') {
        const j = s.indexOf('`', k + 1);
        if (j > 0) { cur += s.slice(k, j + 1); k = j; continue; }
      }
      if (ch === '[') depth++;
      if (ch === ']' && depth > 0) depth--;
      if (ch === '|' && depth === 0) { parts.push(cur); cur = ''; continue; }
      cur += ch;
    }
    parts.push(cur);
    return parts.map(p => p.trim());
  }

  /** `main | flag flag | key: value | anything else` -> {main, flags, named, rest}. */
  function options(arg, flagWords = []) {
    const [main = '', ...more] = splitPipes(arg || '');
    const o = { main, flags: new Set(), named: {}, rest: [] };
    for (const p of more) {
      const m = p.match(/^([a-z-]+):\s*(.+)$/);
      const words = p.toLowerCase().split(/\s+/).filter(Boolean).map(w => (w === 'grey' ? 'gray' : w));   // either spelling
      if (m) o.named[m[1]] = m[2].trim();
      else if (words.length && words.every(w => flagWords.includes(w))) words.forEach(w => o.flags.add(w));
      else if (p) o.rest.push(p);
    }
    return o;
  }

  // ------------------------------------------------------------------- lines
  function toLines(src, offset = 0) {
    return String(src).replace(/\r\n?/g, '\n').split('\n').map((raw, k) => {
      const lead = raw[0] === ' ' || raw[0] === '\t';   // (trimEnd strips exactly what /\s+$/ does)
      const full = (lead ? raw.replace(/^[ \t]+/, m => m.replace(/\t/g, '    ')) : raw).trimEnd();
      const text = full.trimStart();
      return { ind: text ? full.length - text.length : -1, text, full, no: offset + k + 1 };
    });
  }

  /** Lines after i that are indented deeper than line i (blank lines inside included). */
  function takeBody(lines, i) {
    const base = lines[i].ind; let j = i + 1, last = i;
    while (j < lines.length) {
      if (lines[j].ind < 0) { j++; continue; }
      if (lines[j].ind > base) { last = j; j++; } else break;
    }
    return [lines.slice(i + 1, last + 1), last + 1];
  }

  function dedent(lines) {
    const inds = lines.filter(l => l.ind >= 0).map(l => l.ind);
    const min = inds.length ? Math.min(...inds) : 0;
    return lines.map(l => (l.ind < 0 ? '' : l.full.slice(min))).join('\n').replace(/\n+$/, '');
  }

  function isBlockStart(t) {
    if (FENCE_RE.test(t) || /^#{1,6}\s/.test(t) || /^(-{3,}|\*{3,})$/.test(t) || t.startsWith('//')
      || t.startsWith('>') || t.startsWith('|') || LIST_RE.test(t) || SET_RE.test(t)) return true;
    const m = t.match(KW_RE);
    return !!(m && BLOCK_KW.has(m[1])) || INK_RE.test(t);
  }

  // -------------------------------------------------------------- handwriting
  // A handwritten note is a page with one block in it: a line `handwriting:` and under it one line per pen stroke.
  // Numbers are written in braille characters (one byte each), because no word, tag, link or to-do is ever made of
  // them: searching and replacing in the text of pages can't find or damage a stroke. A stroke is
  // { tool: 'pen' | 'marker', size, color: '#rrggbb', pts: [x, y, pressure 0-9, x, y, pressure, ...] }; solid: true = a filled shape.
  // The Draw add-on (extensions/draw) writes with these too, also for its pictures.
  // Before the strokes there may be lines `image: name.webp | x y width height`: pictures under the ink, by the plain
  // name of an upload (so sharing, Sync and the clean-up of unused uploads find them as on any page). With `| page` it
  // is a page of a PDF: paper to write on, which follows the look in the dark. Other pictures keep their own colours.
  const INK_RE = /^handwriting:\s+([\u2800-\u28ff]{4,})$/;
  const INK_LINE = /^[\u2800-\u28ff]+$/;
  const INK_PAPERS = ['plain', 'lined', 'squared'], INK_STEADY = 5, INK_MARKER = 0.35, INK_MAX_H = 700000;
  const INK_PIC = /^image:\s+([\p{L}\p{N}\p{M}_-]{1,100}\.(?:png|jpe?g|gif|webp|avif|svg))\s*\|\s*(?:(page)\s*\|\s*)?(\d{1,6}) (\d{1,6}) (\d{1,6}) (\d{1,6})$/iu;
  const n1 = v => Math.round(v * 10) / 10;
  const inkChars = bytes => { let t = ''; for (const b of bytes) t += String.fromCharCode(0x2800 + b); return t; };
  /** A whole number, small ones (also below 0) in one byte. */
  function inkPut(out, v) {
    v = v < 0 ? -2 * v - 1 : 2 * v;
    while (v > 127) { out.push((v % 128) + 128); v = Math.floor(v / 128); }
    out.push(v);
  }
  function inkGet(t, at) {
    let v = 0, k = 1, c;
    do { c = t.charCodeAt(at.i++) - 0x2800; if (!(c >= 0) || k > 1e9) return NaN; v += (c % 128) * k; k *= 128; } while (c > 127);
    return v % 2 ? -(v + 1) / 2 : v / 2;
  }
  /** One stroke as one line. Places are kept to half a unit of a paper about 1000 wide, or a tenth (fine: written zoomed in). */
  function inkPack(s) {
    const P = s.pts, same = P.every((p, i) => i % 3 !== 2 || p === P[2]), unit = s.fine ? 10 : 2;
    const out = [(s.tool === 'marker' ? 1 : 0) + (s.fine ? 2 : 0) + (s.solid ? 4 : 0), s.size, ...[1, 3, 5].map(i => parseInt(s.color.slice(i, i + 2), 16)), same ? P[2] : 255];
    let x = 0, y = 0;
    for (let i = 0; i < P.length; i += 3) {
      const X = Math.round(P[i] * unit), Y = Math.round(P[i + 1] * unit);
      inkPut(out, X - x); inkPut(out, Y - y);
      if (!same) out.push(P[i + 2]);
      x = X; y = Y;
    }
    return inkChars(out);
  }
  /** The stroke of a line, or null when it can't be read. */
  function inkUnpack(t) {
    if (!INK_LINE.test(t) || t.length < 8) return null;
    const b = k => t.charCodeAt(k) - 0x2800, tool = b(0), size = b(1), press = b(5), pts = [], at = { i: 6 }, unit = tool & 2 ? 10 : 2;
    if (tool > 7 || !size || size > 99 || (press > 9 && press !== 255)) return null;
    let x = 0, y = 0;
    while (at.i < t.length) {
      x += inkGet(t, at); y += inkGet(t, at);
      const p = press === 255 ? b(at.i++) : press;
      if (!(Math.abs(x) <= 1e6 * unit && Math.abs(y) <= 1e6 * unit && p >= 0 && p <= 9)) return null;
      pts.push(x / unit, y / unit, p);
    }
    return { ...(tool & 2 ? { fine: true } : {}), ...(tool & 4 ? { solid: true } : {}), tool: tool % 2 ? 'marker' : 'pen', size, color: '#' + [2, 3, 4].map(k => b(k).toString(16).padStart(2, '0')).join(''), pts };
  }
  function inkHead(t) {
    const m = INK_RE.exec(t);
    if (!m) return null;
    const at = { i: 1 }, paper = INK_PAPERS[m[1].charCodeAt(0) - 0x2800], w = inkGet(m[1], at), h = inkGet(m[1], at);
    return paper && w >= 100 && w <= 4000 && h >= 100 && h <= INK_MAX_H && at.i === m[1].length ? { paper, w, h } : null;
  }
  /** A picture under the ink: { name, page, x, y, w, h }, or null when the line is something else. */
  function inkPic(t) {
    const m = INK_PIC.exec(t), [x, y, w, h] = m ? m.slice(3).map(Number) : [];
    return m && w && h ? { name: m[1], page: !!m[2], x, y, w, h } : null;
  }
  const inkPacked = new WeakMap();                     // a stroke never changes once drawn: pack it once
  /** The block of a note: { paper, w, h, pics, strokes } as text. */
  function inkWrite(d) {
    const head = [INK_PAPERS.indexOf(d.paper)];
    inkPut(head, Math.round(d.w)); inkPut(head, Math.round(d.h));
    return ['handwriting: ' + inkChars(head), ...(d.pics || []).map(p => `  image: ${p.name} | ${p.page ? 'page | ' : ''}${p.x} ${p.y} ${p.w} ${p.h}`), ...d.strokes.map(s => {
      if (!inkPacked.has(s)) inkPacked.set(s, '  ' + inkPack(s));
      return inkPacked.get(s);
    })].join('\n');
  }
  /** Is this page a handwritten note? Only title:, tags: and such may come before the handwriting. Then
   *  { before, after (the text around the block), paper, w, h, pics, strokes }, else null: also when a stroke can't be read,
   *  because writing on would lose it. */
  function inkPage(text) {
    if (!text.includes('handwriting:')) return null;
    const lines = String(text).split('\n');
    let i = 0;
    while (i < lines.length && (!lines[i].trim() || /^(title|subtitle|author|date|tags|theme):(\s|$)/.test(lines[i]))) i++;
    const head = inkHead((lines[i] || '').trimEnd());
    if (!head) return null;
    const strokes = [], pics = [];
    let j = i + 1;
    for (; j < lines.length && /^\s+\S/.test(lines[j]); j++) {
      const t = lines[j].trim(), pic = strokes.length ? null : inkPic(t), s = pic || inkUnpack(t);
      if (!s) return null;
      (pic ? pics : strokes).push(s);
    }
    return { before: lines.slice(0, i).join('\n') + (i ? '\n' : ''), after: j < lines.length ? '\n' + lines.slice(j).join('\n') : '', ...head, pics, strokes };
  }

  /** How wide a stroke is where the pen pressed p (0-9). A mouse or finger is always INK_STEADY = the size picked. */
  const inkWidth = (s, p) => (s.tool === 'marker' ? s.size * 4 : n1(s.size * (0.4 + 0.12 * p)));
  /** The lines of a stroke: [{ d, w }], one per stretch of the same width, smoothed through the points. */
  function inkLines(s) {
    const P = s.pts, n = P.length / 3, out = [];
    if (n === 1) return [{ d: `M${P[0]} ${P[1]}l0 0.1`, w: inkWidth(s, P[2]) }];
    const mid = i => [n1((P[i * 3] + P[i * 3 + 3]) / 2), n1((P[i * 3 + 1] + P[i * 3 + 4]) / 2)];
    let at = [P[0], P[1]], cur = null;
    for (let i = 0; i < n; i++) {
      const w = inkWidth(s, P[i * 3 + 2]), to = i === n - 1 ? [P[i * 3], P[i * 3 + 1]] : mid(i);
      if (!cur || cur.w !== w) out.push(cur = { d: `M${at[0]} ${at[1]}`, w });
      cur.d += `Q${P[i * 3]} ${P[i * 3 + 1]} ${to[0]} ${to[1]}`;
      at = to;
    }
    return out;
  }
  /** The printed lines of the paper from y = top on, as one path ('' for plain). */
  function inkPaper(paper, w, h, top = 0) {
    let d = '';
    if (paper === 'plain') return d;
    const step = paper === 'lined' ? 40 : 25;
    for (let y = Math.max(step, Math.ceil(top / step) * step); y < h; y += step) d += `M0 ${y}H${w}`;
    if (paper === 'squared') for (let x = step; x < w; x += step) d += `M${x} ${top}V${h}`;
    return d;
  }
  /** [left, top, right, bottom] of the ink of these strokes. */
  function inkBounds(strokes) {
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const s of strokes) {
      const half = (s.tool === 'marker' ? s.size * 4 : s.size * 1.5) / 2;
      for (let i = 0; i < s.pts.length; i += 3) {
        l = Math.min(l, s.pts[i] - half); r = Math.max(r, s.pts[i] + half);
        t = Math.min(t, s.pts[i + 1] - half); b = Math.max(b, s.pts[i + 1] + half);
      }
    }
    return [l, t, r, b];
  }
  const inkGroup = (s, attr = '') => `<g${attr} stroke="${s.color}"${s.tool === 'marker' ? ` opacity="${INK_MARKER}"` : ''} fill="${s.solid ? s.color : 'none'}" stroke-linecap="round" stroke-linejoin="round">`
    + inkLines(s).map(x => `<path d="${x.d}" stroke-width="${x.w}"/>`).join('') + '</g>\n';
  /** Pictures as they lie under the ink. url(name) says where one is. White behind a photo: it may be see-through. */
  const inkPics = (pics, url) => pics.map(p => {
    const at = `x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"`;
    return `${p.page ? '' : `<rect ${at} fill="#ffffff"/>`}<image ${at} preserveAspectRatio="none" href="${esc(url(p.name))}"/>\n`;
  }).join('');
  /** What is in the <svg>: a white sheet, its printed lines, the pictures and the strokes. attr(stroke) adds to a stroke's <g>. */
  const inkInside = (d, [x, y, w, h], attr = () => '', url = null) => {
    const rule = inkPaper(d.paper, d.w, d.h);
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>\n`
      + (rule ? `<path d="${rule}" stroke="#d5deea" fill="none"/>\n` : '')
      + (url ? inkPics(d.pics || [], url) : '')
      + d.strokes.map(s => inkGroup(s, attr(s))).join('');
  };
  /** How far down a note is used: the last stroke or picture. */
  const inkEnd = d => Math.max(d.strokes.length ? inkBounds(d.strokes)[3] : 0, ...(d.pics || []).map(p => p.y + p.h));
  const inkHigh = d => Math.max(200, Math.min(d.h, Math.ceil((inkEnd(d) + 24) / 40) * 40));
  const inkTouch = ([l, t, r, b], p) => l < p.x + p.w && r > p.x && t < p.y + p.h && b > p.y;
  /** A note as one picture, down to the last thing on it. */
  function inkSvg(d, url) {
    const h = inkHigh(d);
    return `<svg xmlns="http://www.w3.org/2000/svg" class="drawing" viewBox="0 0 ${d.w} ${h}" width="${d.w}" height="${h}" role="img" aria-label="Handwriting">\n${inkInside({ ...d, h }, [0, 0, d.w, h], undefined, url)}</svg>`;
  }
  /** The photos of a note once more, with the ink on them, to lie over inkSvg: in the dark the paper and its ink change places
   *  with each other (verso.css .drawing), but a photo and what is written on it stay as they are. '' without photos. */
  function inkPhotos(d, url) {
    const photos = (d.pics || []).filter(p => !p.page);
    if (!photos.length) return '';
    const all = d.strokes.map(s => [s, inkBounds([s])]);
    return `<svg xmlns="http://www.w3.org/2000/svg" class="ink-photos" viewBox="0 0 ${d.w} ${inkHigh(d)}" aria-hidden="true">\n` + photos.map(p =>
      `<svg x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" viewBox="${p.x} ${p.y} ${p.w} ${p.h}">${inkPics(photos.filter(q => inkTouch([q.x, q.y, q.x + q.w, q.y + q.h], p)), url)}${
        all.filter(([, b]) => inkTouch(b, p)).map(([s]) => inkGroup(s)).join('')}</svg>\n`).join('') + '</svg>';
  }
  /** For a document that shows drawings made with Draw (<img>, so CSS can't reach their ink): in the dark light and dark change
   *  places and a colour keeps its hue. That alone makes yellow brown, so strong yellow is picked out and becomes gold: the same
   *  one verso.css gives handwriting, light enough to see and dark enough for white ink on it. Without it a drawing gets brown. */
  const INK_FILTER = '<svg class="ink-filter" width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="verso-ink-dark" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">'
    + '<feColorMatrix values="-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0"/><feColorMatrix type="hueRotate" values="180"/><feColorMatrix values="1.2 0 0 0 0 0 1.2 0 0 0 0 0 1.2 0 0 0 0 0 1 0" result="ink"/>'
    + '<feColorMatrix in="SourceGraphic" values="0 0 0 0 .765 0 0 0 0 .565 0 0 0 0 .075 0 5 -5 0 -2.4" result="yellow"/><feMerge><feMergeNode in="ink"/><feMergeNode in="yellow"/></feMerge></filter></svg>';
  const ink = { PAPERS: INK_PAPERS, STEADY: INK_STEADY, MARKER_ALPHA: INK_MARKER, MAX_H: INK_MAX_H, n1, pack: inkPack, unpack: inkUnpack, page: inkPage, write: inkWrite,
    lines: inkLines, paperLines: inkPaper, bounds: inkBounds, touch: inkTouch, end: inkEnd, inside: inkInside, FILTER: INK_FILTER };
  /** Pictures made with Draw: their paper and ink follow the page (verso.css .drawing). */
  const DRAWN = /^drawing-\d{4}-\d\d-\d\d-\d{6}(-\d+)?\.svg$/;
  const drawn = src => (DRAWN.test(String(src || '').trim()) ? 'drawing' : '');

  // ------------------------------------------------------------------ parser
  function uniqueId(st, base) {
    base = base || 'section';
    let id = base, n = 2;
    while (st.ids[id]) id = `${base}-${n++}`;
    st.ids[id] = true;
    return id;
  }

  function parseBlocks(lines, st) {
    const out = [];
    let i = 0, m;
    while (i < lines.length) {
      const L = lines[i], t = L.text;
      if (L.ind < 0) { i++; continue; }

      if ((m = t.match(FENCE_RE))) {                         // ``` fenced code
        const marker = m[1]; let j = i + 1; const body = [];
        while (j < lines.length && !(lines[j].text.startsWith(marker) && lines[j].text.replace(/[`~]/g, '') === '')) {
          const l = lines[j];
          body.push(l.ind < 0 ? '' : l.full.slice(Math.min(L.ind, l.ind)));
          j++;
        }
        out.push({ type: 'kw', kw: 'code', arg: m[2], raw: body.join('\n'), children: [], line: L.no });
        i = j + 1; continue;
      }
      if (t.startsWith('//')) { i++; continue; }              // comment
      if ((m = t.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?$/))) {        // heading
        const text = m[2];
        const id = uniqueId(st, slugify(plain(text)));
        st.headings.push({ level: m[1].length, id, text: plain(text) });
        if (!st.meta.title) st.meta.headingTitle = st.meta.headingTitle || plain(text);
        out.push({ type: 'heading', level: m[1].length, text, id, line: L.no });
        i++; continue;
      }
      if (/^(-{3,}|\*{3,})$/.test(t)) { out.push({ type: 'hr', line: L.no }); i++; continue; }
      if ((m = t.match(SET_RE))) { st.vars[m[1]] = m[2]; i++; continue; }

      if ((m = inkHead(t))) {                                // a handwritten note
        const [body, next] = takeBody(lines, i);
        out.push({ type: 'kw', kw: 'handwriting', arg: '', children: [], line: L.no,
          ink: { ...m, pics: body.map(l => inkPic(l.text)).filter(Boolean), strokes: body.map(l => inkUnpack(l.text)).filter(Boolean) } });
        i = next; continue;
      }
      if ((m = t.match(KW_RE)) && BLOCK_KW.has(m[1])) {      // keyword block
        const kw = m[1], arg = (m[2] || '').trim();
        const [body, next] = takeBody(lines, i);
        const node = { type: 'kw', kw, arg, children: [], line: L.no };
        if (RAW_KW.has(kw)) node.raw = dedent(body);
        else node.children = parseBlocks(body, st);
        if (kw === 'theme') st.meta.theme = arg;
        if (kw === 'title' && !st.meta.title) { st.meta.title = plain(arg); st.meta.titleSrc = arg; }
        out.push(node);
        i = next; continue;
      }

      if (LIST_RE.test(t)) { i = parseList(lines, i, st, out); continue; }

      if (t.startsWith('>')) {                               // > quote
        const src = []; const first = L.no;
        while (i < lines.length && lines[i].ind >= 0 && lines[i].text.startsWith('>')) {
          src.push(lines[i].text.replace(/^>\s?/, '')); i++;
        }
        let cite = '';
        const lm = src.length > 1 && src[src.length - 1].match(/^(?:--|—)\s*(.+)$/);
        if (lm) { cite = lm[1]; src.pop(); }
        out.push({ type: 'quote', cite, children: parseBlocks(toLines(src.join('\n'), first - 1), st), line: first });
        continue;
      }

      if (t.startsWith('|')) {                               // | pipe | table |
        const rows = []; const first = L.no;
        while (i < lines.length && lines[i].ind >= 0 && lines[i].text.startsWith('|')) { rows.push(lines[i].text); i++; }
        out.push({ type: 'kw', kw: 'table', arg: '', raw: rows.join('\n'), children: [], line: first });
        continue;
      }

      const para = [t]; const first = L.no; i++;              // paragraph
      while (i < lines.length && lines[i].ind >= 0 && !isBlockStart(lines[i].text)) { para.push(lines[i].text); i++; }
      out.push({ type: 'para', text: para.join('\n'), line: first });
    }
    return out;
  }

  function listKind(t) {
    const m = t.match(LIST_RE);
    if (!m) return null;
    if (m[3] !== undefined) return { kind: 'check', done: m[3] !== ' ', text: m[4] };
    if (m[2] !== undefined) return { kind: 'ol', num: +m[2], text: m[4] };
    const c = m[4].match(CHECK_RE);
    if (c) return { kind: 'check', done: c[1] !== ' ', text: c[2] };
    return { kind: 'ul', text: m[4] };
  }

  function parseList(lines, i, st, out) {
    const ind = lines[i].ind, first = listKind(lines[i].text);
    const node = { type: 'list', kind: first.kind, start: first.num || 1, items: [], line: lines[i].no };
    while (i < lines.length) {
      if (lines[i].ind < 0) {                                 // blank: continue only if the list goes on
        let j = i; while (j < lines.length && lines[j].ind < 0) j++;
        if (j < lines.length && lines[j].ind === ind && (listKind(lines[j].text) || {}).kind === node.kind) { i = j; continue; }
        break;
      }
      const L = lines[i];
      if (L.ind !== ind) break;
      const k = listKind(L.text);
      if (!k || k.kind !== node.kind) break;
      const [body, next] = takeBody(lines, i);
      node.items.push({ text: k.text, done: k.done, children: parseBlocks(body, st), line: L.no });
      i = next;
    }
    out.push(node);
    return i;
  }

  function parse(src) {
    const st = { vars: {}, headings: [], meta: {}, ids: {} };
    const nodes = parseBlocks(toLines(src), st);
    st.meta.title = st.meta.title || st.meta.headingTitle || '';
    return { nodes, vars: st.vars, headings: st.headings, meta: st.meta };
  }

  // ------------------------------------------------------------------ inline
  function findClose(s, from, d) {
    for (let k = from; k < s.length; k++) {
      const ch = s[k];
      if (ch === '\\') { k++; continue; }
      if (ch === '`') { const j = s.indexOf('`', k + 1); if (j > 0) { k = j; continue; } }
      if (ch === '[') { const j = matchBracket(s, k); if (j > 0) { k = j; continue; } }
      if (s.startsWith(d, k) && k > from && !/\s/.test(s[k - 1]) && s[k - 1] !== d[0]
        && isBound(s[k + d.length]) && s[k + d.length] !== d[0]) return k;
    }
    return -1;
  }

  function mediaSrc(src, ctx) {
    src = String(src || '').trim();
    if (!src) return '';
    if (/^([a-z][a-z0-9+.-]*:|\/|\.|#)/i.test(src)) return safeUrl(src, true);
    return ctx.opts.mediaBase + encodeURI(src);
  }

  function href(url) {
    url = String(url).trim();
    if (url.startsWith('#') && !/^#[\w-]+$/.test(url)) return '#' + slugify(url.slice(1));
    if (/^www\./i.test(url)) return 'https://' + url;
    return safeUrl(url);
  }

  function link(text, url, ctx, depth, extra = '') {
    const h = href(url);
    const ext = /^(https?:)?\/\//i.test(h) ? ' class="ext"' : '';
    return `<a href="${esc(h)}"${extra || ext}>${text ? inline(text, ctx, depth + 1) : esc(url)}</a>`;
  }

  function parseLink(s) {
    const m = s.match(/^([\s\S]*?)\s*->\s*(#.+|\S+)$/);
    return m ? { text: m[1].trim(), url: m[2].trim() } : null;
  }

  function docLink(body, ctx, depth) {
    const [name, label] = splitPipes(body);
    const target = ctx.opts.docLink(name);
    return `<a href="${esc(target)}" class="doclink" data-doc="${esc(name)}">${inline(label || name, ctx, depth + 1)}</a>`;
  }

  function lookupVar(name, ctx) {
    if (Object.prototype.hasOwnProperty.call(ctx.vars, name)) return ctx.vars[name];
    if (name === 'today') return ctx.opts.today;
    if (name === 'title') return ctx.meta.title || '';
    return null;
  }

  function inlineKw(kw, body, ctx, depth) {
    const I = x => inline(x, ctx, depth + 1);
    const o = options(body, ['outline', ...COLORS]);
    const main = o.main, opt = [...o.flags][0] || o.rest[0] || '';
    switch (kw) {
      case 'color': return `<span style="color:${safeColor(opt)}">${I(main)}</span>`;
      case 'mark':
        return COLORS.includes(opt) || !opt ? `<mark${opt ? ` class="hl-${opt}"` : ''}>${I(main)}</mark>`
          : `<mark style="background:${safeColor(opt)}">${I(main)}</mark>`;
      case 'big': return `<span class="big">${I(main)}</span>`;
      case 'small': return `<small>${I(main)}</small>`;
      case 'sup': case 'sub': return `<${kw}>${I(main)}</${kw}>`;
      case 'b': return `<strong>${I(main)}</strong>`;
      case 'i': return `<em>${I(main)}</em>`;
      case 'u': case 's': return `<${kw}>${I(main)}</${kw}>`;
      case 'kbd': return main.split('+').map(k => `<kbd>${esc(k.trim())}</kbd>`).join('<span class="kbd-plus">+</span>');
      case 'badge': return `<span class="badge${COLORS.includes(opt) ? ' badge-' + opt : ''}">${I(main)}</span>`;
      case 'button': {
        const l = parseLink(main) || { text: main, url: '#' };
        const c = ['button', ...o.flags].map(f => (f === 'button' ? f : 'button-' + f)).join(' ');
        return `<a class="${c}" href="${esc(href(l.url))}">${I(l.text || l.url)}</a>`;
      }
      case 'tip': return `<abbr class="tip" title="${esc(plain(o.rest.join(' | ') || opt))}">${I(main)}</abbr>`;
      case 'footnote': {
        ctx.footnotes.push(I(body));
        const n = ctx.footnotes.length;
        return `<sup class="fn"><a href="#fn-${n}" id="fnref-${n}">${n}</a></sup>`;
      }
      case 'image': {
        const h = cssLength(opt || o.named.height);
        return `<img class="inline-img${drawn(main) && ' drawing'}" src="${esc(mediaSrc(main, ctx))}" alt=""${h ? ` style="height:${h}"` : ''}>`;
      }
      case 'progress': {
        const v = Math.max(0, Math.min(100, parseFloat(main) || 0));
        return `<span class="progress" role="progressbar" aria-valuenow="${v}"><span class="bar${COLORS.includes(opt) ? ' bg-' + opt : ''}" style="width:${v}%"></span></span><span class="progress-label">${v}%</span>`;
      }
      default: return `<span class="c-${kw}">${I(main)}</span>`; // colour words
    }
  }

  // A run of characters none of inline()'s rules can start on: copied in one go (escaped) instead of
  // one character at a time. h/w only start a bare link after a boundary, so mid-word they are plain too.
  // Every character a rule below tests for MUST be left out of this class.
  const PLAIN_RUN = /(?:[^\\`[{=*/_~<\-(\nhw]|(?<=[^\s\p{P}\p{S}])[hw])+/uy;

  function inline(s, ctx, depth = 0) {
    if (depth > 10) return esc(s);
    let out = '', i = 0;
    const n = s.length;
    outer:
    while (i < n) {
      PLAIN_RUN.lastIndex = i;
      const run = PLAIN_RUN.exec(s);
      if (run && run.index === i) { out += esc(run[0]); i += run[0].length; continue; }   // (u mode backs up from mid surrogate pair)
      const c = s[i];
      if (c === '\\' && i + 1 < n) { out += s[i + 1] === '\n' ? '<br>' : esc(s[i + 1]); i += 2; continue; }
      if (c === '`') {
        const j = s.indexOf('`', i + 1);
        if (j > i + 1) { out += `<code>${esc(s.slice(i + 1, j))}</code>`; i = j + 1; continue; }
      }
      if (c === '[') {
        if (s[i + 1] === '[') {
          const j = s.indexOf(']]', i + 2);
          if (j > i + 2) { out += docLink(s.slice(i + 2, j), ctx, depth); i = j + 2; continue; }
        }
        const j = matchBracket(s, i);
        if (j > 0) {
          const body = s.slice(i + 1, j);
          const km = body.match(/^([a-z]+):\s*([\s\S]*)$/);
          if (km && INLINE_KW.has(km[1])) { out += inlineKw(km[1], km[2], ctx, depth); i = j + 1; continue; }
          const l = parseLink(body);
          if (l) { out += link(l.text, l.url, ctx, depth); i = j + 1; continue; }
          if (/^(https?:\/\/|www\.)\S+$/i.test(body)) { out += link('', body, ctx, depth); i = j + 1; continue; }
        }
      }
      if ((c === 'h' || c === 'w') && isBound(s[i - 1])) {
        const m = s.slice(i).match(/^(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?'")\]]/i);
        if (m) { out += link('', m[0], ctx, depth); i += m[0].length; continue; }
      }
      if (c === '{') {
        const m = s.slice(i).match(/^\{([A-Za-z_][\w-]*)\}/);
        const v = m && lookupVar(m[1], ctx);
        if (v !== null && v !== undefined && m) { out += inline(v, ctx, depth + 1); i += m[0].length; continue; }
      }
      for (const [d, tag] of EMPHASIS) {
        if (s.startsWith(d, i) && isBound(s[i - 1]) && s[i - 1] !== d[0]) {
          const after = s[i + d.length];
          if (after && !/\s/.test(after) && after !== d[0]) {
            const k = findClose(s, i + d.length, d);
            if (k > 0) { out += `<${tag}>${inline(s.slice(i + d.length, k), ctx, depth + 1)}</${tag}>`; i = k + d.length; continue outer; }
          }
        }
      }
      // gentle typography
      if (s.startsWith('<->', i)) { out += '↔'; i += 3; continue; }
      if (s.startsWith('->', i)) { out += '→'; i += 2; continue; }
      if (s.startsWith('<-', i)) { out += '←'; i += 2; continue; }
      if (s.startsWith('--', i)) { out += '—'; i += 2; continue; }
      if (/^\((c|tm|r)\)/i.test(s.slice(i, i + 4))) {
        const m = s.slice(i).match(/^\((c|tm|r)\)/i);
        out += { c: '©', tm: '™', r: '®' }[m[1].toLowerCase()]; i += m[0].length; continue;
      }
      out += c === '\n' ? '<br>' : esc(c);
      i++;
    }
    return out;
  }

  // -------------------------------------------------------------- highlighting
  const CODE_KW = ('if else elif for while do return function def class import from export const let var new try catch except '
    + 'finally raise throw in of is not and or as with yield async await break continue switch case default public private '
    + 'protected static void int string bool boolean true false True False None null undefined nil self this fn pub use mod '
    + 'struct enum impl match package func go type interface where mut echo then fi done esac local lambda pass global '
    + 'SELECT FROM WHERE INSERT INTO UPDATE DELETE CREATE TABLE JOIN ON GROUP BY ORDER AND OR NOT NULL AS').split(' ');
  /** Code languages offered by the editor's suggestion list: [name, label, aliases]. Any name works in a
   *  code block; these get the right comment style. */
  const LANGUAGES = [
    ['bash', 'Bash', 'sh shell zsh'], ['c', 'C', 'h'], ['caddyfile', 'Caddyfile', 'caddy'], ['clojure', 'Clojure', 'clj'],
    ['cpp', 'C++', 'c++ cc hpp'], ['csharp', 'C#', 'cs c#'], ['css', 'CSS', ''], ['csv', 'CSV', ''], ['dart', 'Dart', ''],
    ['diff', 'Diff / patch', 'patch'], ['dockerfile', 'Dockerfile', 'docker containerfile'], ['elixir', 'Elixir', 'ex exs'],
    ['erlang', 'Erlang', 'erl'], ['fish', 'Fish shell', ''], ['fortran', 'Fortran', 'f90'], ['go', 'Go', 'golang'],
    ['graphql', 'GraphQL', 'gql'], ['groovy', 'Groovy', 'gradle'], ['haskell', 'Haskell', 'hs'], ['hcl', 'HCL / Terraform', 'terraform tf'],
    ['html', 'HTML', 'htm'], ['ini', 'INI / config', 'conf cfg'], ['java', 'Java', ''], ['javascript', 'JavaScript', 'js node mjs'],
    ['json', 'JSON', ''], ['julia', 'Julia', 'jl'], ['jsx', 'JSX (React)', ''], ['kotlin', 'Kotlin', 'kt kts'], ['latex', 'LaTeX', 'tex'],
    ['lisp', 'Lisp', 'scheme el'], ['lua', 'Lua', ''], ['makefile', 'Makefile', 'make mk'], ['markdown', 'Markdown', 'md'],
    ['matlab', 'MATLAB / Octave', 'octave m'], ['nginx', 'nginx config', ''], ['nix', 'Nix', ''], ['ocaml', 'OCaml', 'ml'],
    ['perl', 'Perl', 'pl'], ['php', 'PHP', ''], ['verso', 'Verso', ''], ['powershell', 'PowerShell', 'ps1 pwsh'],
    ['prolog', 'Prolog', ''], ['protobuf', 'Protocol Buffers', 'proto'], ['python', 'Python', 'py python3'], ['r', 'R', ''],
    ['ruby', 'Ruby', 'rb'], ['rust', 'Rust', 'rs'], ['scala', 'Scala', ''], ['scss', 'SCSS / Sass', 'sass less'],
    ['sql', 'SQL', 'mysql postgres psql sqlite'], ['svelte', 'Svelte', ''], ['swift', 'Swift', ''], ['text', 'Plain text', 'txt plain none'],
    ['toml', 'TOML', ''], ['tsx', 'TSX (React)', ''], ['typescript', 'TypeScript', 'ts'], ['vb', 'Visual Basic', 'vbnet vba'],
    ['vue', 'Vue', ''], ['xml', 'XML', 'svg plist'], ['yaml', 'YAML', 'yml'], ['zig', 'Zig', ''],
  ];
  const HASH_LANGS = ['python', 'py', 'sh', 'bash', 'zsh', 'shell', 'fish', 'yaml', 'yml', 'ruby', 'rb', 'perl', 'pl', 'toml', 'ini',
    'conf', 'cfg', 'dockerfile', 'docker', 'containerfile', 'r', 'make', 'makefile', 'mk', 'powershell', 'ps1', 'pwsh', 'nginx',
    'caddyfile', 'caddy', 'nix', 'elixir', 'ex', 'exs', 'julia', 'jl', 'hcl', 'terraform', 'tf', 'graphql', 'gql', 'python3'];
  const DASH_LANGS = ['sql', 'mysql', 'postgres', 'psql', 'sqlite', 'lua', 'haskell', 'hs'];
  const PERCENT_LANGS = ['latex', 'tex', 'erlang', 'erl', 'matlab', 'octave', 'prolog'];
  const SEMI_LANGS = ['lisp', 'scheme', 'el', 'clojure', 'clj'];
  const PLAIN_LANGS = ['text', 'plain', 'txt', 'none', 'csv', 'diff', 'patch', 'markdown', 'md'];

  function tokenize(code, re, classes) {
    let out = '', last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(code))) {
      if (!m[0]) { re.lastIndex++; continue; }
      out += esc(code.slice(last, m.index));
      const g = m.findIndex((x, k) => k > 0 && x !== undefined);
      out += classes[g - 1] ? `<span class="${classes[g - 1]}">${esc(m[0])}</span>` : esc(m[0]);
      last = m.index + m[0].length;
    }
    return out + esc(code.slice(last));
  }

  function highlight(code, lang) {
    lang = String(lang || '').toLowerCase();
    if (!lang || PLAIN_LANGS.includes(lang)) return esc(code);
    if (lang === 'verso') return highlightVerso(code);
    if (['html', 'htm', 'xml', 'svg', 'plist', 'vue', 'svelte'].includes(lang)) {
      return tokenize(code, /(<!--[\s\S]*?-->)|(<\/?[\w:-]+|\/?>)|("[^"]*"|'[^']*')|([\w:-]+(?==))/g,
        ['tok-com', 'tok-kw', 'tok-str', 'tok-attr']);
    }
    let com = String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
    if (HASH_LANGS.includes(lang)) com = '#[^\\n]*';
    else if (DASH_LANGS.includes(lang)) com = '--[^\\n]*';
    else if (PERCENT_LANGS.includes(lang)) com = '%[^\\n]*';
    else if (SEMI_LANGS.includes(lang)) com = ';[^\\n]*';
    else if (lang === 'css') com = String.raw`\/\*[\s\S]*?\*\/`;
    else if (lang === 'json') com = '(?!)';
    const re = new RegExp(`(${com})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)`
      + `|(\\b\\d[\\d_.]*\\b)|\\b(${CODE_KW.join('|')})\\b`, 'g');
    return tokenize(code, re, ['tok-com', 'tok-str', 'tok-num', 'tok-kw']);
  }

  /** Highlights Verso source; output text is character-identical to the input (for editor overlays). */
  function highlightVerso(src) { return highlightVersoLines(src).join('\n'); }

  /** highlightVerso as one HTML string per source line (no newlines inside), so an overlay can
   *  replace just the lines an edit changed. */
  function highlightVersoLines(src) {
    const inl = /(`[^`\n]*`)|(\[\[[^\]\n]*\]\])|(\[[a-z]+:)|(->)|(\[|\])|(\{[A-Za-z_][\w-]*\})|((?:^|(?<=[\s(]))(?:\*[^*\s][^*\n]*?\*|\/[^/\s][^/\n]*?\/|_[^_\s][^_\n]*?_|~[^~\s][^~\n]*?~|==[^=\n]+==)(?=[\s.,;:!?)]|$))/g;
    const doInline = t => tokenize(t, inl, ['tok-str', 'tok-link', 'tok-kw', 'tok-mark', 'tok-mark', 'tok-var', 'tok-em']);
    let inCode = false, fence = '', codeInd = -1;
    return String(src).split('\n').map(line => {
      const t = line.trimStart(), ind = line.length - t.length;
      if (inCode && fence) {
        if (t.startsWith(fence) && !t.replace(/[`~]/g, '')) { inCode = false; return `<span class="tok-mark">${esc(line)}</span>`; }
        return `<span class="tok-code">${esc(line)}</span>`;
      }
      if (inCode && !fence) {
        if (!t || ind > codeInd) return `<span class="tok-code">${esc(line)}</span>`;
        inCode = false;
      }
      let m;
      if (INK_LINE.test(t) || INK_RE.test(t)) return `<span class="tok-com">${line}</span>`;
      if ((m = t.match(FENCE_RE))) { inCode = true; fence = m[1]; return `<span class="tok-mark">${esc(line)}</span>`; }
      if (t.startsWith('//')) return `<span class="tok-com">${esc(line)}</span>`;
      if (/^#{1,6}\s/.test(t)) return `<span class="tok-head">${esc(line)}</span>`;
      if (/^(-{3,}|\*{3,})$/.test(t)) return `<span class="tok-mark">${esc(line)}</span>`;
      if ((m = t.match(SET_RE))) return `${esc(line.slice(0, ind))}<span class="tok-kw">set</span>${esc(t.slice(3))}`;
      if ((m = t.match(/^([a-z]+):(\s|$)/)) && BLOCK_KW.has(m[1])) {
        if (['code', 'html', 'css', 'diagram'].includes(m[1])) { inCode = true; fence = ''; codeInd = ind; }
        return `${esc(line.slice(0, ind))}<span class="tok-kw">${m[1]}:</span>${doInline(t.slice(m[1].length + 1))}`;
      }
      if ((m = t.match(/^([-*+]|\d+[.)]|\[[ xX]\]|>|\|)(\s|$)/))) {
        return `${esc(line.slice(0, ind))}<span class="tok-mark">${esc(m[1])}</span>${doInline(t.slice(m[1].length))}`;
      }
      return esc(line.slice(0, ind)) + doInline(t);
    });
  }

  // ------------------------------------------------------------------ diagrams
  // diagram: Caption | right
  //   Laptop -> Router: Wi-Fi     arrows -> <- <->, plain line --, dashed ..> <.. <..> ..
  //   Router -> Server -> Backup  chains; ": text" at the end labels the last link
  //   Server | blue round         a line without arrows styles a box (colour; box/round/circle/diamond)
  // Laid out in layers (top to bottom, or left to right with `right`) and drawn as plain SVG: no
  // scripts, so it works in the sandboxed preview, in exported pages and in print.
  const DG_SHAPES = ['box', 'round', 'circle', 'diamond'];
  const DG_ARROW = /\s+(<?)(--?|\.\.)(>?)(?=\s)/g;
  const DG_MAX_NODES = 150, DG_MAX_VERTS = 2500, DG_FONT = 14;

  function parseDiagram(raw) {
    const nodes = [], byKey = new Map(), edges = [];
    const node = name => {
      const label = name.trim().slice(0, 80);
      if (!label) return null;
      const key = label.toLowerCase();
      if (!byKey.has(key)) {
        if (nodes.length >= DG_MAX_NODES) return null;
        byKey.set(key, { id: nodes.length, label, shape: 'box', color: '' });
        nodes.push(byKey.get(key));
      }
      return byKey.get(key);
    };
    for (const line of String(raw).split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('//')) continue;
      const segs = [], arrows = [];
      let last = 0, m;
      DG_ARROW.lastIndex = 0;
      while ((m = DG_ARROW.exec(t))) {
        if (!m[1] && !m[3] && m[2].length < 2) continue;      // a lone "-" is just a hyphen
        segs.push(t.slice(last, m.index)); arrows.push(m); last = m.index + m[0].length;
      }
      segs.push(t.slice(last));
      if (!arrows.length) {                                    // Name | colour shape
        const [name, ...opts] = splitPipes(t);
        const n = node(name);
        if (!n) continue;
        for (let w of opts.join(' ').toLowerCase().split(/[\s,]+/)) {
          if (w === 'grey') w = 'gray';
          if (DG_SHAPES.includes(w)) n.shape = w;
          else if (COLORS.includes(w)) n.color = w;
        }
        continue;
      }
      let label = '';
      const lm = segs[segs.length - 1].match(/^(.*?)\s*:\s+(.+)$/);
      if (lm) { segs[segs.length - 1] = lm[1]; label = lm[2].trim().slice(0, 60); }
      const ns = segs.map(node);
      arrows.forEach(([, lt, body, gt], k) => {
        let a = ns[k], b = ns[k + 1];
        if (!a || !b) return;
        if (lt && !gt) [a, b] = [b, a];                         // A <- B is B -> A
        edges.push({ from: a.id, to: b.id, dir: lt && gt ? 'both' : lt || gt ? 'fwd' : 'none',
          dashed: body === '..', label: k === arrows.length - 1 ? label : '' });
      });
    }
    return { nodes, edges };
  }

  /** Rough text width for layout (the real font is not known here; boxes have slack). */
  function textWidth(s, size = DG_FONT) {
    let w = 0;
    for (const ch of s) {
      w += /[MW@%]/.test(ch) ? 0.88 : /[mw]/.test(ch) ? 0.8 : /[A-Z]/.test(ch) ? 0.66 : /[\sil.,:;|!'`ijtf()[\]]/.test(ch) ? 0.3
        : /[0-9]/.test(ch) ? 0.57 : ch.codePointAt(0) > 0x2e7f ? 1 : 0.55;
    }
    return w * size;
  }

  function layoutDiagram(d, across) {
    const N = d.nodes.length;
    for (const n of d.nodes) {
      const tw = textWidth(n.label);
      [n.w, n.h] = n.shape === 'circle' ? [Math.max(56, tw + 26), Math.max(56, tw + 26)]
        : n.shape === 'diamond' ? [Math.max(90, tw * 1.5 + 44), 64] : [Math.max(64, tw + 34), 40];
    }
    // 1. break cycles: edges back to a node still on the DFS stack are laid out reversed
    const outs = d.nodes.map(() => []);
    d.edges.forEach((e, k) => { if (e.from !== e.to) outs[e.from].push(k); });
    const seen = new Array(N).fill(0), rev = new Set();
    const visit = u => {
      seen[u] = 1;
      for (const k of outs[u]) { const v = d.edges[k].to; if (seen[v] === 1) rev.add(k); else if (!seen[v]) visit(v); }
      seen[u] = 2;
    };
    for (let u = 0; u < N; u++) if (!seen[u]) visit(u);
    const dag = [];
    d.edges.forEach((e, k) => { if (e.from !== e.to) dag.push(rev.has(k) ? [e.to, e.from, k] : [e.from, e.to, k]); });
    // 2. layers: longest path from the sources
    const indeg = new Array(N).fill(0), succ = d.nodes.map(() => []), layer = new Array(N).fill(0);
    for (const [s, t] of dag) { indeg[t]++; succ[s].push(t); }
    const queue = [];
    for (let u = 0; u < N; u++) if (!indeg[u]) queue.push(u);
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q];
      for (const v of succ[u]) { layer[v] = Math.max(layer[v], layer[u] + 1); if (!--indeg[v]) queue.push(v); }
    }
    // 3. links that skip layers run through small invisible "dummy" points, one per layer
    const V = d.nodes.map(n => ({ layer: layer[n.id], w: n.w, h: n.h }));
    const chains = dag.map(([s, t, k]) => {
      const chain = [s];
      if (V.length + layer[t] - layer[s] < DG_MAX_VERTS) {
        for (let l = layer[s] + 1; l < layer[t]; l++) { V.push({ layer: l, w: 10, h: 10, dummy: true }); chain.push(V.length - 1); }
      }
      chain.push(t);
      return { k, chain };
    });
    const up = V.map(() => []), down = V.map(() => []);
    for (const { chain } of chains) for (let i = 1; i < chain.length; i++) { down[chain[i - 1]].push(chain[i]); up[chain[i]].push(chain[i - 1]); }
    const layers = [];
    V.forEach((v, id) => { (layers[v.layer] = layers[v.layer] || []).push(id); });
    for (let l = 0; l < layers.length; l++) layers[l] = layers[l] || [];
    // 4. order inside each layer: barycentre sweeps down and up (fewer crossings)
    const pos = new Array(V.length);
    layers.forEach(ids => ids.forEach((v, i) => { pos[v] = i; }));
    for (let it = 0; it < 12; it++) {
      const goingDown = it % 2 === 0, nb = goingDown ? up : down;
      for (let s = 0; s < layers.length; s++) {
        const ids = layers[goingDown ? s : layers.length - 1 - s];
        const bc = new Map(ids.map(v => [v, nb[v].length ? nb[v].reduce((a, u) => a + pos[u], 0) / nb[v].length : pos[v]]));
        ids.sort((a, b) => bc.get(a) - bc.get(b) || pos[a] - pos[b]);
        ids.forEach((v, i) => { pos[v] = i; });
      }
    }
    // 5. positions. "cross" runs along a layer, "main" from layer to layer.
    const cs = v => (across ? V[v].h : V[v].w), ms = v => (across ? V[v].w : V[v].h);
    const GAP = across ? 22 : 30;
    const cpos = new Array(V.length);
    for (const ids of layers) {
      let x = 0;
      for (const v of ids) { cpos[v] = x + cs(v) / 2; x += cs(v) + GAP; }
      ids.forEach(v => { cpos[v] -= (x - GAP) / 2; });
    }
    for (let it = 0; it < 10; it++) {
      for (let s = 0; s < layers.length; s++) {
        const ids = layers[it % 2 ? layers.length - 1 - s : s];
        if (!ids.length) continue;
        const want = ids.map(v => { const ns = up[v].concat(down[v]); return ns.length ? ns.reduce((a, u) => a + cpos[u], 0) / ns.length : cpos[v]; });
        const placed = [];
        let right = -Infinity;
        ids.forEach((v, i) => { const c = Math.max(want[i], right + GAP + cs(v) / 2); placed.push(c); right = c + cs(v) / 2; });
        const off = ids.reduce((a, v, i) => a + want[i] - placed[i], 0) / ids.length;
        ids.forEach((v, i) => { cpos[v] = placed[i] + off; });
      }
    }
    // gaps between layers grow to fit the labels drawn in them
    const labelAt = new Map();      // edge index -> [chain index of the segment that carries the label]
    const need = layers.map(() => (across ? 56 : 46));
    for (const { k, chain } of chains) {
      const e = d.edges[k];
      if (!e.label) continue;
      const seg = Math.floor((chain.length - 2) / 2);
      labelAt.set(k, seg);
      const l = V[chain[seg]].layer;
      need[l] = Math.max(need[l], across ? textWidth(e.label, 12.5) + 30 : 44);
    }
    const mpos = [];
    let m = 0;
    layers.forEach((ids, l) => {
      const size = Math.max(0, ...ids.filter(v => !V[v].dummy).map(ms), ids.length ? 10 : 0);
      mpos[l] = m + size / 2; m += size + need[l];
    });
    const at = v => (across ? [mpos[V[v].layer], cpos[v]] : [cpos[v], mpos[V[v].layer]]);
    return { V, chains, rev, labelAt, at, mpos };
  }

  function renderDiagram(raw, arg, ctx) {
    const o = options(arg, ['right', 'down']);
    let caption = o.main;
    if (['right', 'down'].includes(caption.toLowerCase())) { o.flags.add(caption.toLowerCase()); caption = ''; }
    const across = o.flags.has('right');
    const d = parseDiagram(raw);
    if (!d.nodes.length) {
      return `<figure class="diagram diagram-empty"><p>Empty diagram. Write links like <code>A -> B</code> under <code>diagram:</code></p></figure>`;
    }
    const L = layoutDiagram(d, across);
    const id = `dg${++ctx.seq}`;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (ax, ay, bx, by) => { x0 = Math.min(x0, ax); y0 = Math.min(y0, ay); x1 = Math.max(x1, bx); y1 = Math.max(y1, by); };
    const r = n => Math.round(n * 10) / 10;
    const parts = [], labels = [];
    // Links between the same two boxes (A -> B plus B -> A, which the cycle breaking turns into
    // two A -> B links, or the same link written twice) would draw on top of each other: spread
    // their ends apart and bow each one out to its own side.
    const pairKey = ch => { const a = ch[0], b = ch[ch.length - 1]; return a < b ? `${a},${b}` : `${b},${a}`; };
    const pairCount = new Map(), pairSeen = new Map();
    for (const { chain } of L.chains) pairCount.set(pairKey(chain), (pairCount.get(pairKey(chain)) || 0) + 1);
    // links
    for (const { k, chain } of L.chains) {
      const e = d.edges[k], flip = L.rev.has(k);
      const key = pairKey(chain), n = pairCount.get(key), j = pairSeen.get(key) || 0;
      pairSeen.set(key, j + 1);
      const side = n > 1 ? j - (n - 1) / 2 : 0;          // 2 links: -0.5 and +0.5
      const att = side * 16, bow = chain.length === 2 ? side * 40 : 0;
      const pts = chain.map(v => L.at(v));
      const ends = (v, out) => {   // where a link leaves / enters a box: its far side along the layout
        const [x, y] = L.at(v), V = L.V[v];
        return across ? [x + (out ? V.w : -V.w) / 2, y + att] : [x + att, y + (out ? V.h : -V.h) / 2];
      };
      pts[0] = ends(chain[0], true); pts[pts.length - 1] = ends(chain[chain.length - 1], false);
      let path = `M${r(pts[0][0])},${r(pts[0][1])}`;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        path += across ? ` C${r((ax + bx) / 2)},${r(ay + bow)} ${r((ax + bx) / 2)},${r(by + bow)} ${r(bx)},${r(by)}`
          : ` C${r(ax + bow)},${r((ay + by) / 2)} ${r(bx + bow)},${r((ay + by) / 2)} ${r(bx)},${r(by)}`;
      }
      const headEnd = e.dir === 'both' || (e.dir === 'fwd' && !flip), headStart = e.dir === 'both' || (e.dir === 'fwd' && flip);
      parts.push(`<path class="dg-edge${e.dashed ? ' dg-dashed' : ''}" d="${path}"${headEnd ? ` marker-end="url(#${id}-a)"` : ''}${headStart ? ` marker-start="url(#${id}-a)"` : ''}/>`);
      if (e.label) {
        const seg = L.labelAt.get(k), [ax, ay] = pts[seg], [bx, by] = pts[seg + 1];
        const w = textWidth(e.label, 12.5) + 12;
        // a bowed link: the label goes on the outside of its curve, clear of the partner link
        const out = side ? 0.75 * bow + Math.sign(side) * (across ? 6 : w / 2 - 6) : 0;
        const mx = (ax + bx) / 2 + (across ? 0 : out), my = (ay + by) / 2 + (across ? out : 0);
        grow(mx - w / 2, my - 10, mx + w / 2, my + 10);
        labels.push(`<g class="dg-elabel"><rect x="${r(mx - w / 2)}" y="${r(my - 10)}" width="${r(w)}" height="20" rx="4"/><text x="${r(mx)}" y="${r(my)}">${esc(e.label)}</text></g>`);
      }
    }
    // links from a box to itself: a small loop on its side
    for (const e of d.edges) {
      if (e.from !== e.to) continue;
      const [x, y] = L.at(e.from), n = d.nodes[e.from];
      const sx = x + n.w / 2, sy = y;
      parts.push(`<path class="dg-edge${e.dashed ? ' dg-dashed' : ''}" d="M${r(sx)},${r(sy - 8)} C${r(sx + 34)},${r(sy - 30)} ${r(sx + 34)},${r(sy + 30)} ${r(sx + 2)},${r(sy + 9)}"${e.dir !== 'none' ? ` marker-end="url(#${id}-a)"` : ''}/>`);
      grow(sx, sy - 30, sx + 36, sy + 30);
      if (e.label) labels.push(`<text class="dg-loose" x="${r(sx + 40)}" y="${r(sy)}" text-anchor="start">${esc(e.label)}</text>`), grow(sx, sy, sx + 44 + textWidth(e.label, 12.5), sy);
    }
    // boxes
    const boxes = d.nodes.map(n => {
      const [x, y] = L.at(n.id), { w, h } = n;
      grow(x - w / 2, y - h / 2, x + w / 2, y + h / 2);
      const shape = n.shape === 'circle' ? `<ellipse cx="${r(x)}" cy="${r(y)}" rx="${r(w / 2)}" ry="${r(h / 2)}"/>`
        : n.shape === 'diamond' ? `<polygon points="${r(x)},${r(y - h / 2)} ${r(x + w / 2)},${r(y)} ${r(x)},${r(y + h / 2)} ${r(x - w / 2)},${r(y)}"/>`
          : `<rect x="${r(x - w / 2)}" y="${r(y - h / 2)}" width="${r(w)}" height="${r(h)}" rx="${n.shape === 'round' ? h / 2 : 6}"/>`;
      return `<g class="dg-node${n.color ? ' dg-' + n.color : ''}">${shape}<text x="${r(x)}" y="${r(y)}">${esc(n.label)}</text></g>`;
    });
    const PAD = 8, W = r(x1 - x0 + 2 * PAD), H = r(y1 - y0 + 2 * PAD);
    const title = caption ? plain(caption) : 'Diagram: ' + d.nodes.map(n => n.label).join(', ');
    return `<figure class="diagram"><svg class="dg" viewBox="${r(x0 - PAD)} ${r(y0 - PAD)} ${W} ${H}" width="${W}" role="img" aria-label="${esc(title)}">`
      + `<defs><marker id="${id}-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">`
      + `<path class="dg-head" d="M0,0.5 L10,5 L0,9.5 z"/></marker></defs>`
      + `<g class="dg-edges">${parts.join('')}</g>${labels.join('')}<g class="dg-nodes">${boxes.join('')}</g></svg>`
      + `${caption ? `<figcaption>${inline(caption, ctx)}</figcaption>` : ''}</figure>`;
  }

  // ------------------------------------------------------------------ render
  function renderBlocks(nodes, ctx) { return nodes.map(n => renderNode(n, ctx)).join('\n'); }

  function renderNode(node, ctx) {
    const h = renderInner(node, ctx);
    return node.line && h ? h.replace(/^<([a-z][a-z0-9]*)/, `<$1 data-line="${node.line}"`) : h;
  }

  /** Children of a container, or its same-line text as a paragraph. */
  function bodyOf(node, ctx, text) {
    if (node.children?.length) return renderBlocks(node.children, ctx);
    return text ? `<p>${inline(text, ctx)}</p>` : '';
  }

  /**
   * Children of kind `kw`; if there are none, every child block becomes one. When there are some,
   * anything else indented under the container (say a stray paragraph under `tabs:`) is returned
   * as `items.extra`, and the container renders it after its items instead of failing.
   */
  function groupAs(node, kw) {
    if (node.children.some(c => c.kw === kw)) {
      const items = node.children.filter(c => c.kw === kw);
      items.extra = node.children.filter(c => c.kw !== kw);
      return items;
    }
    return node.children.map(c => (c.type === 'list'
      ? null : { type: 'kw', kw, arg: '', children: [c] })).filter(Boolean)
      .concat(...node.children.filter(c => c.type === 'list').map(l => l.items.map(it =>
        ({ type: 'kw', kw, arg: it.text, children: it.children }))));
  }

  /** Blocks under a container that are not its items (see groupAs), shown after it. */
  const extraOf = (items, ctx) => (items.extra?.length ? renderBlocks(items.extra, ctx) : '');

  const TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;
  /** Column alignment from a `| :-- | :--: | --: | --- |` row: 'left', 'center', 'right', or '' (the usual: text left, numbers right). */
  function tableAlign(row) {
    let r = String(row).trim();
    if (r.startsWith('|')) r = r.slice(1);
    if (r.endsWith('|')) r = r.slice(0, -1);
    return r.split('|').map(c => {
      c = c.trim();
      const l = c.startsWith(':'), rt = c.length > 1 && c.endsWith(':');
      return l && rt ? 'center' : rt ? 'right' : l ? 'left' : '';
    });
  }
  /** The cells of an alignment row for tableAlign's values (always two dashes or more, so the row stays a row of dashes). */
  const tableAlignRow = align => align.map(a => ({ left: ':--', center: ':--:', right: '--:' })[a] || '---');

  function renderTable(raw, arg, ctx) {
    const o = options(arg, ['noheader', 'striped', 'compact', 'full']);
    const sep = TABLE_SEP;
    const all = raw.split('\n').map(r => r.trim()).filter(Boolean);
    const alignRow = all.find(r => sep.test(r));
    const align = alignRow ? tableAlign(alignRow) : [];
    const rows = all.filter(r => !sep.test(r)).map(r => {
      if (r.startsWith('|')) r = r.slice(1);
      if (r.endsWith('|') && !r.endsWith('\\|')) r = r.slice(0, -1);
      return splitPipes(r);
    });
    if (!rows.length) return '';
    const num = c => /^[-+]?[$€£¥R]?\s?\d[\d,. ]*%?$/.test(c);
    const cell = (c, tag, k) => {
      const cls = [tag === 'td' && num(c) ? 'num' : '', align[k] ? 'al-' + align[k] : ''].filter(Boolean).join(' ');
      return `<${tag}${cls ? ` class="${cls}"` : ''}>${inline(c, ctx)}</${tag}>`;
    };
    const head = o.flags.has('noheader') ? null : rows.shift();
    const classes = ['table', ...[...o.flags].filter(f => f !== 'noheader')].join(' ');
    return `<div class="table-wrap"><table class="${classes}">`
      + (o.main ? `<caption>${inline(o.main, ctx)}</caption>` : '')
      + (head ? `<thead><tr>${head.map((c, k) => cell(c, 'th', k)).join('')}</tr></thead>` : '')
      + `<tbody>${rows.map(r => `<tr>${r.map((c, k) => cell(c, 'td', k)).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function renderInner(node, ctx) {
    const I = s => inline(s, ctx);
    switch (node.type) {
      case 'heading': return `<h${node.level} id="${esc(node.id)}">${I(node.text)}</h${node.level}>`;
      case 'para': return `<p>${I(node.text)}</p>`;
      case 'hr': return '<hr>';
      case 'quote':
        return `<blockquote>${renderBlocks(node.children, ctx)}${node.cite ? `<cite>${I(node.cite)}</cite>` : ''}</blockquote>`;
      case 'list': {
        const tag = node.kind === 'ol' ? 'ol' : 'ul';
        const attrs = node.kind === 'check' ? ' class="checklist"' : node.kind === 'ol' && node.start !== 1 ? ` start="${node.start}"` : '';
        const items = node.items.map(it => {
          // In the app's preview a box is a real checkbox tied to its source line (the app flips [ ] / [x]);
          // exported pages keep a drawn box, since nothing there could save the tick.
          const box = node.kind !== 'check' ? ''
            : ctx.opts.preview && it.line ? `<span class="box${it.done ? ' done' : ''}" role="checkbox" tabindex="0" aria-checked="${it.done}" data-check="${it.line}" title="Tick or untick"></span>`
            : `<span class="box${it.done ? ' done' : ''}" aria-hidden="true"></span>`;
          const c = node.kind === 'check' ? ` class="${it.done ? 'done' : 'todo'}"` : '';
          return `<li${c}>${box}${I(it.text)}${it.children.length ? renderBlocks(it.children, ctx) : ''}</li>`;
        }).join('');
        return `<${tag}${attrs}>${items}</${tag}>`;
      }
      case 'kw': return renderKw(node, ctx);
    }
    return '';
  }

  /** The tags of a page's `tags:` lines (server.py page_tags and desktop store.js pageTags do the same). */
  function pageTags(text) {
    const out = [], seen = new Set();
    for (const m of String(text).matchAll(/^tags:[ \t]*(.*)$/gm)) {
      const raw = m[1].replace(/\r$/, '');
      for (let t of raw.includes(',') ? raw.split(',') : raw.split(/\s+/)) {
        t = t.trim().replace(/^#+/, '').split(/\s+/).filter(Boolean).join(' ').slice(0, 40).trim();
        if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
      }
    }
    return out.slice(0, 20);
  }

  function renderKw(node, ctx) {
    const I = s => inline(s, ctx);
    const { kw, arg } = node;

    if (CALLOUTS[kw]) {
      const [icon, label] = CALLOUTS[kw];      // the label is for screen readers only: the page shows what was typed
      const title = node.children.length ? arg : '';
      return `<aside class="callout callout-${kw}" role="note" aria-label="${label}"><span class="callout-icon" aria-hidden="true">${icon}</span>`
        + `<div class="callout-body">${title ? `<p class="callout-title">${I(title)}</p>` : ''}${bodyOf(node, ctx, node.children.length ? '' : arg)}</div></aside>`;
    }

    switch (kw) {
      case 'title': return `<h1 class="doc-title">${I(arg)}</h1>`;
      case 'subtitle': return `<p class="doc-subtitle">${I(arg)}</p>`;
      case 'author': return `<p class="doc-byline">${I(arg)}</p>`;
      case 'date': return `<p class="doc-byline doc-date">${I(arg || ctx.opts.today)}</p>`;
      case 'theme': return '';
      case 'tags': {   // tags: work, lab   (no comma: spaces separate). The sidebar filters by them (app.js).
        const tags = pageTags('tags: ' + arg);
        return tags.length ? `<p class="doc-tags">${tags.map(t => `<span class="tag">#${esc(t)}</span>`).join(' ')}</p>` : '';
      }
      case 'pagebreak': return '<div class="pagebreak"></div>';
      case 'space': return `<div class="space" style="height:${Math.min(20, parseFloat(arg) || 2)}rem"></div>`;
      case 'center': case 'right': return `<div class="align-${kw}">${bodyOf(node, ctx, arg)}</div>`;

      case 'more': {
        const o = options(arg, ['open']);
        return `<details class="more"${o.flags.has('open') ? ' open' : ''}><summary>${I(o.main || 'Show more')}</summary><div class="more-body">${bodyOf(node, ctx, '')}</div></details>`;
      }

      case 'columns': {
        const cols = groupAs(node, 'column');
        const ratio = arg.match(/^\d+(\s*[:\s]\s*\d+)+$/) ? arg.split(/[:\s]+/).map(x => `${x}fr`).join(' ') : `repeat(${Math.max(1, cols.length)}, 1fr)`;
        return `<div class="columns" style="grid-template-columns:${ratio}">${cols.map(c => renderNode(c, ctx)).join('')}</div>${extraOf(cols, ctx)}`;
      }
      case 'column': return `<div class="column">${bodyOf(node, ctx, arg)}</div>`;

      case 'cards': {
        const o = options(arg);
        const min = cssLength(o.named.width) || '220px';
        const cards = groupAs(node, 'card');
        return `<div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(min(${min},100%),1fr))">${cards.map(c => renderNode(c, ctx)).join('')}</div>${extraOf(cards, ctx)}`;
      }
      case 'card': {
        const o = options(arg, COLORS);
        const img = o.named.image ? `<img class="card-img${drawn(o.named.image) && ' drawing'}" src="${esc(mediaSrc(o.named.image, ctx))}" alt="">` : '';
        const title = o.main ? (o.named.link ? link(o.main, o.named.link, ctx, 0, ' class="card-link"') : I(o.main)) : '';
        const accent = [...o.flags][0];
        return `<div class="card${accent ? ' card-' + accent : ''}">${img}<div class="card-body">${title ? `<p class="card-title">${title}</p>` : ''}${bodyOf(node, ctx, '')}</div></div>`;
      }

      case 'tabs': {
        const tabs = groupAs(node, 'tab');
        const g = `tabs-${++ctx.seq}`;
        const heads = tabs.map((t, k) => `<input type="radio" name="${g}" id="${g}-${k}"${k ? '' : ' checked'}><label for="${g}-${k}">${I(t.arg || `Tab ${k + 1}`)}</label>`).join('');
        return `<div class="tabs">${heads}${tabs.map(t => `<div class="tab-panel">${bodyOf(t, ctx, '')}</div>`).join('')}</div>${extraOf(tabs, ctx)}`;
      }
      case 'tab': return `<div class="tab-panel">${bodyOf(node, ctx, '')}</div>`;

      case 'steps': {
        const steps = groupAs(node, 'step');
        return `<ol class="steps">${steps.map(s => `<li>${s.arg ? `<p class="step-title">${I(s.arg)}</p>` : ''}${bodyOf(s, ctx, '')}</li>`).join('')}</ol>${extraOf(steps, ctx)}`;
      }
      case 'step': return `<ol class="steps"><li>${arg ? `<p class="step-title">${I(arg)}</p>` : ''}${bodyOf(node, ctx, '')}</li></ol>`;

      case 'table': return renderTable(node.raw, arg, ctx);
      case 'diagram': return renderDiagram(node.raw || '', arg, ctx);
      case 'handwriting': {
        const url = n => mediaSrc(n, ctx);
        return `<figure class="figure handwriting">${inkSvg(node.ink, url)}${inkPhotos(node.ink, url)}</figure>`;
      }

      case 'image': {
        const o = options(arg, IMG_FLAGS);
        const caption = o.named.caption || o.rest.join(' | ');
        const size = Object.keys(IMG_SIZES).find(s => o.flags.has(s));
        const width = cssLength(o.named.width) || (size && IMG_SIZES[size]) || '';
        const align = ['left', 'right'].find(a => o.flags.has(a)) || 'center';
        const extras = ['round', 'border', 'shadow'].filter(f => o.flags.has(f)).map(f => ' img-' + f).join('');
        let img = `<img${drawn(o.main) && ' class="drawing"'} src="${esc(mediaSrc(o.main, ctx))}" alt="${esc(plain(caption))}" loading="lazy"${width ? ' style="width:100%"' : ''}>`;
        if (o.named.link) img = `<a href="${esc(href(o.named.link))}">${img}</a>`;
        return `<figure class="figure align-${align}${extras}"${width ? ` style="width:${width}"` : ''}>${img}${caption ? `<figcaption>${I(caption)}</figcaption>` : ''}</figure>`;
      }

      case 'video': {
        const o = options(arg);
        const url = o.main;
        const caption = o.named.caption || o.rest.join(' | ');
        const yt = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
        const vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
        // The app's live preview runs without scripts (for safety), and video players need them, so the
        // preview shows a card that opens the video instead; exported pages get the real player.
        const watch = yt ? `https://www.youtube.com/watch?v=${yt[1]}` : vm ? `https://vimeo.com/${vm[1]}` : '';
        if (watch && ctx.opts.preview) {
          const thumb = yt ? `<img src="https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg" alt="" loading="lazy">` : '';
          return `<figure class="figure figure-video"><a class="embed-16x9 video-card" href="${watch}">${thumb}`
            + `<span class="video-play" aria-hidden="true"></span><span class="video-note">Plays in the exported page · open on ${yt ? 'YouTube' : 'Vimeo'} ↗</span></a>`
            + `${caption ? `<figcaption>${I(caption)}</figcaption>` : ''}</figure>`;
        }
        const frame = yt || vm ? `<div class="embed-16x9"><iframe src="${yt ? `https://www.youtube-nocookie.com/embed/${yt[1]}` : `https://player.vimeo.com/video/${vm[1]}`}" allowfullscreen loading="lazy" title="${esc(plain(caption) || 'Video')}"></iframe></div>`
          : `<video controls preload="metadata" src="${esc(mediaSrc(url, ctx))}"></video>`;
        return `<figure class="figure figure-video">${frame}${caption ? `<figcaption>${I(caption)}</figcaption>` : ''}</figure>`;
      }
      case 'audio': {
        const o = options(arg);
        const caption = o.named.caption || o.rest.join(' | ');
        return `<figure class="figure figure-audio"><audio controls preload="metadata" src="${esc(mediaSrc(o.main, ctx))}"></audio>${caption ? `<figcaption>${I(caption)}</figcaption>` : ''}</figure>`;
      }
      case 'embed': {
        const o = options(arg);
        const h = cssLength(o.named.height) || '400px';
        return `<iframe class="embed" src="${esc(safeUrl(o.main))}" style="height:${h}" loading="lazy" title="Embedded page"></iframe>`;
      }

      case 'code': {
        const o = options(arg, ['numbers', 'nocopy']);
        const title = o.named.title || o.rest[0] || '';
        const copy = o.flags.has('nocopy') ? '' : '<button type="button" class="copy-code" aria-label="Copy code">Copy</button>';
        const lang = cls(o.main);
        let body = highlight(node.raw || '', lang);
        if (o.flags.has('numbers')) body = body.split('\n').map(l => `<span class="ln">${l}</span>`).join('\n');
        return `<figure class="code${o.flags.has('numbers') ? ' numbered' : ''}${title ? ' titled' : ''}">${title ? `<figcaption>${esc(title)}</figcaption>` : ''}${copy}`
          + `<pre><code${lang ? ` class="lang-${lang}"` : ''}>${body}</code></pre></figure>`;
      }
      case 'html': return `<div class="raw-html">${node.raw || arg}</div>`;
      case 'css': return `<style>${(node.raw || arg).replace(/<\/style/gi, '<\\/style')}</style>`;

      case 'toc': {
        const hs = ctx.headings.filter(h => h.level <= 3);
        if (!hs.length) return '';
        const top = Math.min(...hs.map(h => h.level));
        return `<nav class="toc"><p class="toc-title">${I(arg || 'Contents')}</p><ul>${hs.map(h => `<li class="toc-l${h.level - top + 1}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul></nav>`;
      }

      case 'quote': {
        if (node.children.length) {
          return `<blockquote class="big-quote">${renderBlocks(node.children, ctx)}${arg ? `<cite>${I(arg)}</cite>` : ''}</blockquote>`;
        }
        const [text, who] = splitPipes(arg);
        return `<blockquote class="big-quote"><p>${I(text)}</p>${who ? `<cite>${I(who)}</cite>` : ''}</blockquote>`;
      }

      case 'button': {
        const btns = splitPipes(arg).map(b => {
          const l = parseLink(b) || { text: b, url: '#' };
          return `<a class="button" href="${esc(href(l.url))}">${I(l.text || l.url)}</a>`;
        });
        return `<p class="button-row">${btns.join(' ')}</p>`;
      }
    }
    return '';
  }

  // ----------------------------------------------------------- Markdown import
  // fromMarkdown(md) -> Verso source. Covers CommonMark + the common GitHub extras (tables, task
  // lists, ~~strike~~, footnotes, > [!NOTE] alerts). Soft-wrapped lines are joined (in Verso a line
  // break inside a paragraph is a real break). Text that would mean something in Verso but not in
  // Markdown (/path/ looks like italics, --flag like a dash, a line starting "note:") is escaped.
  // Links to other .md files become [[document links]].
  const MD_ALERTS = { note: 'note', tip: 'tip', important: 'info', warning: 'warning', caution: 'danger' };
  const MD_HTML = /^<\/?(div|p|table|thead|tbody|tr|td|th|details|summary|section|article|aside|figure|figcaption|center|h[1-6]|ul|ol|li|pre|iframe|video|audio|picture|img|hr|blockquote|dl|dt|dd|form|nav|header|footer|style|script|!--)(?=[\s>/]|$)/i;
  const MD_LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
  const MD_FENCE = /^(\s*)(`{3,}|~{3,})\s*([^`\s]*)/;
  const MD_TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const MD_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
  const MD_TAGS = { b: '*', strong: '*', i: '/', em: '/', u: '_', s: '~', del: '~', strike: '~', mark: '==' };
  const MD_WORD = { '*': 'b', '/': 'i', _: 'u', '~': 's', '==': 'mark' };

  function fromMarkdown(md) {
    let lines = String(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
    let title = '';
    if (/^---\s*$/.test(lines[0])) {                                  // YAML front matter
      const end = lines.findIndex((l, k) => k > 0 && /^(---|\.\.\.)\s*$/.test(l));
      if (end > 0) {
        for (const l of lines.slice(1, end)) { const m = l.match(/^title:\s*(.*?)\s*$/); if (m) title = m[1].replace(/^(["'])(.*)\1$/, '$2'); }
        lines = lines.slice(end + 1);
      }
    }
    const C = { refs: {}, notes: {} };
    let fence = '';
    lines = lines.filter(l => {                                       // link and footnote definitions
      const f = l.match(MD_FENCE);
      if (f) { if (!fence) fence = f[2][0]; else if (l.trim().startsWith(fence)) fence = ''; }
      if (fence) return true;
      let m;
      if ((m = l.match(/^ {0,3}\[\^([^\]]+)\]:\s*(.*)$/))) { C.notes[m[1].toLowerCase()] = m[2]; return false; }
      if ((m = l.match(/^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?(?:\s+["'(].*["')])?\s*$/))) { C.refs[m[1].toLowerCase()] = m[2]; return false; }
      return true;
    });
    const out = mdBlocks(lines, C);
    while (out.length && !out[0].trim()) out.shift();
    while (out.length && !out[out.length - 1].trim()) out.pop();
    if (!title && out[0]?.startsWith('# ') && !out.slice(1).some(l => l.startsWith('# '))) {
      title = out.shift().slice(2);
      while (out.length && !out[0].trim()) out.shift();
    } else if (title) title = mdInline(title, C);
    const body = out.join('\n').replace(/\n{3,}/g, '\n\n');
    return (title ? `title: ${title}\n\n` : '') + body + '\n';
  }

  /** A Verso line that must stay plain text: escape what would start a block. */
  const mdSafe = l => (isBlockStart(l.trimStart()) ? l.replace(/^(\s*)/, '$1\\') : l);

  function mdBlocks(lines, C) {
    const out = [];
    let i = 0, inList = false;
    const listStart = l => MD_LIST.test(l) && (l.match(MD_LIST)[4] !== '' || /^\s*\d/.test(l) === false);
    const starts = l => { const t = l.trim(); return !t || MD_FENCE.test(l) || /^#{1,6}(\s|$)/.test(t) || t.startsWith('>')
      || listStart(l) || /^((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(t) || MD_HTML.test(t); };
    while (i < lines.length) {
      const line = lines[i], t = line.trim(), ind = line.match(/^\s*/)[0];
      let m;
      if (!t) { out.push(''); i++; continue; }
      if ((m = line.match(MD_FENCE))) {                                  // ``` code
        const f = m[2];
        out.push(m[1] + f + m[3]); i++;
        while (i < lines.length && !(lines[i].trim().startsWith(f) && !lines[i].trim().replace(/[`~]/g, ''))) out.push(lines[i++]);
        out.push(m[1] + f); i++;
        continue;
      }
      if (/^ {4}/.test(line) && !inList) {                               // indented code
        const code = [];
        while (i < lines.length && (/^ {4}/.test(lines[i]) || !lines[i].trim())) code.push(lines[i++].slice(4));
        while (code.length && !code[code.length - 1].trim()) code.pop();
        out.push('```', ...code, '```', '');
        continue;
      }
      if (!/^\s/.test(line)) inList = false;
      if ((m = t.match(/^(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/))) {        // # heading
        out.push(`${m[1]} ${mdInline((m[2] || '').replace(/\s*\{#[\w-]+\}$/, ''), C)}`); i++; continue;
      }
      if (/^((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(t)) { out.push('---'); i++; continue; }
      if (t.startsWith('>')) {                                           // > quote, > [!NOTE] alert
        const q = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) q.push(lines[i++].trim().replace(/^>\s?/, ''));
        const am = q[0].match(/^\[!(\w+)\]\s*(.*)$/);
        const inner = mdBlocks(q.slice(am ? 1 : 0), C);
        while (inner.length && !inner[inner.length - 1].trim()) inner.pop();
        if (am && MD_ALERTS[am[1].toLowerCase()]) {
          out.push(ind + `${MD_ALERTS[am[1].toLowerCase()]}:${am[2] ? ' ' + mdInline(am[2], C) : ''}`, ...inner.map(l => (l ? ind + '  ' + l : '')));
        } else {
          out.push(...inner.map(l => ind + (l ? '> ' + l : '>')));
        }
        continue;
      }
      if (MD_HTML.test(t)) {                                             // raw HTML block
        const block = [];
        while (i < lines.length && lines[i].trim()) block.push(lines[i++]);
        if (block.length === 1 && /^<hr\s*\/?>$/i.test(t)) out.push('---');
        else out.push(ind + 'html:', ...block.map(b => ind + '  ' + b.slice(ind.length)));
        continue;
      }
      if (t.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && MD_TABLE_SEP.test(lines[i + 1])
        && (lines[i + 1].includes('|') || t.startsWith('|'))) {        // | table |
        const rows = [t], align = tableAlign(lines[i + 1]);
        i += 2;
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) rows.push(lines[i++].trim());
        rows.forEach((row, k) => {
          out.push(ind + '| ' + mdCells(row).map(c => mdInline(c, C).replace(/(`[^`]*`)|\|/g, (x, code) => code || '\\|')).join(' | ') + ' |');
          if (k === 0 && align.some(Boolean)) out.push(ind + '| ' + tableAlignRow(align).join(' | ') + ' |');
        });
        continue;
      }
      if ((m = line.match(MD_LIST)) && listStart(line)) {                 // - item, 1. item, - [ ] task
        let text = m[4];
        const raw = [line];
        i++;
        while (i < lines.length && lines[i].trim() && !starts(lines[i]) && !/^ {4}/.test(lines[i].slice(m[1].length + 2))) raw.push(lines[i++]);
        text = mdJoin([text, ...raw.slice(1).map(l => l.trim())], raw, C);
        const task = text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
        const marker = /^\d/.test(m[2]) ? m[2] : '-';
        const first = task ? `[${task[1]}] ${task[2]}` : `${marker} ${text}`;
        const pad = ' '.repeat(m[1].length + marker.length + 1);
        out.push(...first.split('\n').map((l, k) => (k ? pad + mdSafe(l) : m[1] + l)));
        inList = true;
        continue;
      }
      // paragraph (a following === or --- line makes it a heading)
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !starts(lines[i]) && !/^\s*(=+|-+)\s*$/.test(lines[i])) para.push(lines[i++]);
      if (i < lines.length && /^\s*(=+|-+)\s*$/.test(lines[i])) {
        out.push(`${lines[i].trim()[0] === '=' ? '#' : '##'} ${mdInline(para.map(l => l.trim()).join(' '), C)}`);
        i++;
        continue;
      }
      const keep = inList ? ind : '';
      const img = para.length === 1 && t.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["']([^"']*)["'])?\s*\)$/);
      if (img) {   // a picture on its own: a figure, captioned with its title or a meaningful alt text
        const cap = img[3] || (/^(image|img|picture|screenshot|photo)?\d*$|\.\w{2,4}$/i.test(img[1].trim()) ? '' : img[1].trim());
        out.push(keep + `image: ${img[2]}${cap ? ' | ' + mdInline(cap, C) : ''}`);
        continue;
      }
      out.push(...mdJoin(para.map(l => l.trim()), para, C).split('\n').map(l => keep + mdSafe(l)));
    }
    return out;
  }

  /** Join wrapped lines with spaces; a line ending in two spaces or a backslash keeps its break. */
  function mdJoin(trimmed, raw, C) {
    let s = '';
    trimmed.forEach((l, k) => {
      if (k === trimmed.length - 1) { s += l; return; }
      const hard = / {2,}$/.test(raw[k]) || /\\$/.test(l);
      s += (hard ? l.replace(/\\$/, '') : l) + (hard ? '\n' : ' ');
    });
    return mdInline(s, C);
  }

  function mdCells(row) {
    const cells = []; let cur = '', code = false;
    for (let k = 0; k < row.length; k++) {
      const ch = row[k];
      if (ch === '\\' && row[k + 1] === '|') { cur += '|'; k++; continue; }
      if (ch === '`') code = !code;
      if (ch === '|' && !code) { cells.push(cur); cur = ''; continue; }
      cur += ch;
    }
    cells.push(cur);
    if (!cells[0].trim() && row.trim().startsWith('|')) cells.shift();
    if (cells.length && !cells[cells.length - 1].trim() && row.trim().endsWith('|')) cells.pop();
    return cells.map(c => c.trim());
  }

  function mdLink(text, url) {
    url = url.replace(/ /g, '%20');
    const doc = !/^[a-z][a-z0-9+.-]*:|^\/|^#/i.test(url) && url.match(/^(?:.*\/)?([^/#]+)\.md(?:#.*)?$/i);
    if (doc) {
      let name; try { name = decodeURIComponent(doc[1]); } catch { name = doc[1]; }
      name = name.replace(/[[\]|]/g, ' ').trim();
      return text && text !== name ? `[[${name}|${text}]]` : `[[${name}]]`;
    }
    return `[${text || url} -> ${url}]`;
  }

  /** Markdown inline marks -> Verso. Anything left over is escaped so it shows as written. */
  function mdInline(s, C, depth = 0) {
    if (depth > 6) return mdEscape(s, '');
    const R = x => mdInline(x, { ...C, edge: '' }, depth + 1);
    // The text x in the marks d ("*", "/", or "*/"), with prev and next as its neighbours. Verso can't put a mark inside the same
    // one, and there it would change nothing. Where a mark can't stand (inside a word, or next to its own character) its word can.
    const marked = (d, x, prev, next, on = C.inside || '') => {
      const [c, rest] = d === '==' ? [d, ''] : [d[0], d.slice(1)];
      const inner = (inside, ...at) => (rest ? marked(rest, x, ...at, inside) : mdInline(x, { ...C, inside, edge: at[0] }, depth + 1));
      if (on.includes(c)) return inner(on, prev, next);
      const plain = inner(on + c, c[0], c[0]), start = plain[0] === '\\' ? plain[1] : plain[0];
      if (isBound(prev || undefined) && isBound(next || undefined) && prev !== c[0] && start !== c[0] && !plain.endsWith(c[0])) return c + plain + c;
      const word = inner(on, ' ', ']');
      return /[|\n]/.test(word) ? c + plain + c : `[${MD_WORD[c]}: ${word}]`;
    };
    const near = len => [lit.slice(-1) || out.slice(-1) || C.edge || '', s[i + len] || C.edge || ''];
    const pairs = mdPairs(s);
    let out = '', lit = '', i = 0, m;
    const edge = C.edge || '';      // the mark s stands between
    const emit = x => { out += mdEscape(lit, out || edge, C.inside, x[0]) + x; lit = ''; };
    while (i < s.length) {
      const rest = s.slice(i), prev = i ? s[i - 1] : '';
      if (s[i] === '\\' && /[!-/:-@[-`{-~]/.test(s[i + 1] || '')) { emit('\\' + s[i + 1]); i += 2; continue; }
      if (lit.slice(-1) !== '`' && (m = rest.match(/^(`+)(?!`)([\s\S]*?[^`])\1(?!`)/))) {
        const code = m[2].replace(/^ (.*) $/, '$1');
        emit(code.includes('`') ? mdEscape(code, ' ') : '`' + code + '`'); i += m[0].length; continue;
      }
      if ((m = rest.match(/^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/))) { emit(`[image: ${m[2]}]`); i += m[0].length; continue; }
      if ((m = rest.match(/^\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?([^)>]*?)>?(?:\s+["'][^"']*["'])?\s*\)/))) { emit(mdLink(R(m[1]), m[2].trim())); i += m[0].length; continue; }
      if ((m = rest.match(/^\[\^([^\]]+)\]/)) && C.notes[m[1].toLowerCase()] !== undefined) { emit(`[footnote: ${R(C.notes[m[1].toLowerCase()])}]`); i += m[0].length; continue; }
      if ((m = rest.match(/^\[([^\]]+)\](?:\[([^\]]*)\])?/)) && C.refs[(m[2] || m[1]).toLowerCase()]) { emit(mdLink(R(m[1]), C.refs[(m[2] || m[1]).toLowerCase()])); i += m[0].length; continue; }
      if ((m = rest.match(/^<((?:https?|ftp):\/\/[^>\s]+)>/i))) { emit(`[${m[1]} -> ${m[1]}]`); i += m[0].length; continue; }
      if ((m = rest.match(/^<(?:mailto:)?([^>\s@]+@[^>\s@]+\.[a-z]+)>/i))) { emit(`[${m[1]} -> mailto:${m[1]}]`); i += m[0].length; continue; }
      if (/[\s\p{P}\p{S}]/u.test(prev || ' ') && (m = rest.match(/^(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?'")\]]/i))) { emit(m[0]); i += m[0].length; continue; }
      if ((m = rest.match(/^<br\s*\/?>/i))) { emit('\n'); i += m[0].length; continue; }
      if ((m = rest.match(/^<img\s[^>]*?src=["']([^"']+)["'][^>]*>/i))) { emit(`[image: ${m[1]}]`); i += m[0].length; continue; }
      if ((m = rest.match(/^<(kbd|sup|sub)>([\s\S]*?)<\/\1>/i))) { emit(`[${m[1].toLowerCase()}: ${R(m[2])}]`); i += m[0].length; continue; }
      if ((m = rest.match(/^<(b|strong|i|em|u|s|del|strike|mark)>([\s\S]*?)<\/\1>/i))) { emit(marked(MD_TAGS[m[1].toLowerCase()], m[2], ...near(m[0].length))); i += m[0].length; continue; }
      if ((m = rest.match(/^&(amp|lt|gt|quot|apos|#39|nbsp);/))) { lit += MD_ENT[m[1]]; i += m[0].length; continue; }
      if ((m = pairs.get(i))) {
        const q = pairs.get(i + m.n), both = q && s[i + m.n] === s[i] && m.n + q.n === 3 && q.end + q.n === m.end, len = m.end + m.n - i;      // both: ***bold and italic***
        emit(marked(both ? '*/' : s[i] === '~' ? '~' : m.n === 2 ? '*' : '/', both ? s.slice(i + 3, q.end) : s.slice(i + m.n, m.end), ...near(len))); i += len; continue;
      }
      lit += s[i]; i++;
    }
    return out + mdEscape(lit, out || edge, C.inside, edge);
  }
  /** Which * _ and ~~ marks in s belong together: Map(where one opens -> { n marks, end }). One pass, by CommonMark's rules
   *  about the spaces and punctuation around a mark. Code, links and <tags> are stepped over. */
  function mdPairs(s) {
    const pairs = new Map(), open = [], count = { '*': 0, _: 0, '~': 0 }, space = c => /\s/.test(c), punct = c => /[\p{P}\p{S}]/u.test(c);
    const drop = to => { while (open.length > to) count[open.pop().c]--; };
    for (let k = 0; k < s.length; k++) {
      const c = s[k];
      if (c === '\\') { k++; continue; }
      if (c === '`' || c === '<') {
        const m = (c === '<' ? /<[a-z/][^<>]*>/iy : /(`+)(?!`)[\s\S]*?[^`]\1(?!`)|`+/y);
        m.lastIndex = k;
        const hit = m.exec(s);
        if (hit) k += hit[0].length - 1;
        continue;
      }
      if (c === '[') { const j = matchBracket(s, k), e = j > 0 && s[j + 1] === '(' ? s.indexOf(')', j) : -1; if (e > 0) k = e; continue; }
      if (count[c] === undefined) continue;
      let r = 1;
      while (s[k + r] === c) r++;
      const p = s[k - 1] || ' ', x = s[k + r] || ' ', end = k + r - 1;
      const left = !space(x) && (!punct(x) || space(p) || punct(p)), right = !space(p) && (!punct(p) || space(x) || punct(x));
      const opens = left && (c !== '_' || !right || punct(p)), shuts = right && (c !== '_' || !left || punct(x));
      if (c === '~' && r !== 2) { k = end; continue; }
      const len = r;
      if (shuts) for (let t = open.length - 1; r && count[c] && t >= 0; t = Math.min(t, open.length) - 1) {
        const o = open[t];
        if (o.c !== c || ((o.both || opens) && (o.len + len) % 3 === 0 && (o.len % 3 || len % 3))) continue;
        drop(t + 1);
        while (r && o.n) {
          const n = Math.min(o.n, r, 2);
          o.n -= n;
          pairs.set(o.at + o.n, { n, end: k + len - r });
          r -= n;
        }
        if (!o.n) drop(t);
      }
      if (r && opens) { open.push({ c, at: k + len - r, n: r, len, both: shuts }); count[c]++; }
      k = end;
    }
    return pairs;
  }

  /** Escape plain text so Verso shows it exactly: `before` is what precedes it in the output, `next` what follows.
   *  inside: the marks it stands between; one of those in the text would end them too soon. */
  function mdEscape(t, before, inside = '', next = '') {
    const o = [];      // what each character became
    for (let k = 0; k < t.length; k++) {
      const c = t[k], p = k ? t[k - 1] : before.slice(-1), n = t[k + 1] || '', after = n || next;
      if ('*/_~'.includes(c) && (
        inside.includes(c) && p && p !== c && !/\s/.test(p) && isBound(after || undefined)      // would end the mark it is in
        || isBound(p || undefined) && after && !/\s/.test(after) && after !== c                      // would start one
        || (k ? o[k - 1] === '\\' + c : p === c) || !n && next === c)) {                             // touches a mark like it
        o.push('\\' + c);
        for (let j = k - 1; j >= 0 && o[j] === c; j--) o[j] = '\\' + c;      // the others of its row too: "*\*a" would still be a mark
        continue;
      }
      if (c === '\\') o.push('\\\\');
      else if (c === '=' && n === '=' && isBound(p || undefined)) o.push('\\=');
      else if (c === '-' && n === '-') o.push('-\\');
      else if (c === '`') o.push('\\`');
      else if (c === '[' && (after === '[' || /^[a-z]+:/.test(t.slice(k + 1)) || /^[^\]]*->/.test(t.slice(k + 1)) || /^(https?:\/\/|www\.)\S+\]/i.test(t.slice(k + 1)))) o.push('\\[');
      else if (c === '{' && /^\{[A-Za-z_][\w-]*\}/.test(t.slice(k))) o.push('\\{');
      else o.push(c);
    }
    return o.join('');
  }

  // ----------------------------------------------------------- Markdown export
  // toMarkdown(src, opts) -> Markdown: CommonMark plus the GitHub extras most apps read (tables, task
  // lists, ~~strike~~, footnotes, > [!NOTE] boxes, ```mermaid diagrams). It walks the same parse tree
  // and the same inline rules as render(), so it reads a page exactly the way the preview does.
  // What Markdown has no word for (colours, sizes, underline, badges, columns, cards, tabs) loses its
  // styling but keeps its text. A few HTML tags stay where the meaning would go otherwise: <sup>, <sub>,
  // <kbd> and <details> for `more:`. Raw `html:` blocks pass through; `css:` and comments are left out.
  //   opts.mediaBase  prefix for bare picture names (default 'media/')
  //   opts.media      a Set: bare picture/video names the page uses are added to it (to pack them)
  //   opts.today      the date `date:` and {today} show (default: today)
  const MD_BOX = { note: 'NOTE', tip: 'TIP', info: 'IMPORTANT', warning: 'WARNING', danger: 'CAUTION', success: 'TIP', question: 'NOTE' };
  const MD_FILL = { red: '#ffe3e3', orange: '#ffe8cc', yellow: '#fff3bf', green: '#d3f9d8', blue: '#dbe4ff', purple: '#e5dbff', pink: '#ffdeeb', gray: '#e9ecef' };
  const htmlEsc = s => String(s).replace(/[&<>"]/g, c => ESC[c]);

  /** GitHub's heading anchors: lower case, punctuation dropped, spaces to dashes, -1 -2 for repeats. */
  function ghSlug(text, seen) {
    const base = String(text).trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replace(/ /g, '-');
    let id = base;
    if (seen[base] !== undefined) id = `${base}-${++seen[base]}`;
    else seen[base] = 0;
    return id;
  }

  /** Plain text as Markdown shows it: escape what Markdown would read as marks. `before` = the output so far. */
  function mdLit(t, before, ctx, start = true) {
    if (!t || ctx.textOnly) return t;
    const pairs = c => t.split(c).length > 2;        // $…$ is maths and ~…~ is strike in some apps: only when paired
    let o = '';
    for (let k = 0; k < t.length; k++) {
      const c = t[k], p = k ? t[k - 1] : before.slice(-1), n = t[k + 1] || '';
      if ('\\`*[]'.includes(c)) o += '\\' + c;
      else if (c === '_' && (!/[\p{L}\p{N}]/u.test(p || ' ') || !/[\p{L}\p{N}]/u.test(n || ' '))) o += '\\_';
      else if (c === '<' && /[A-Za-z/!?]/.test(n)) o += '\\<';
      else if (c === '&' && /^&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(t.slice(k))) o += '\\&';
      else if (c === '#' && /[\p{L}_]/u.test(n) && !/[\p{L}\p{N}&]/u.test(p || ' ')) o += '\\#';   // #word is a tag in Obsidian
      else if ((c === '~' && pairs('~')) || (c === '$' && pairs('$'))) o += '\\' + c;
      else if (c === '|' && ctx.inTable) o += '\\|';
      else o += c;
    }
    if (before ? before.endsWith('\n') : start) {     // a line that would start a heading, list, quote or rule
      o = o.replace(/^([#>]|[-+=](?=[-+=]*\s*$|\s))/, '\\$1').replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
    }
    return o;
  }

  /** `code` with a fence longer than any run of backticks inside it. */
  function mdCode(s, ctx) {
    if (ctx.textOnly) return s;
    if (ctx.inTable) s = s.replace(/\|/g, '\\|');
    const run = Math.max(0, ...(s.match(/`+/g) || []).map(r => r.length));
    const f = '`'.repeat(run + 1), pad = /^`|`$|^ .* $/.test(s) ? ' ' : '';
    return f + pad + s + pad + f;
  }

  /** A link address Markdown keeps in one piece. */
  // (Markdown reads backslashes and entities in an address: javascript&colon; would be a script again)
  const mdUrl = u => String(u).trim().replace(/[ ()<>|\\]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).replace(/&(?=#?\w+;)/g, '&amp;');

  /** Where a Verso link points, in the Markdown file: #Heading -> GitHub's anchor for it. */
  function mdHref(url, ctx) {
    url = String(url).trim();
    if (url.startsWith('#')) {
      const id = /^#[\w-]+$/.test(url) ? url.slice(1) : slugify(url.slice(1));
      return '#' + (ctx.gh[id] || ghSlug(url.slice(1), {}));
    }
    if (/^www\./i.test(url)) return 'https://' + url;
    return safeUrl(url);
  }

  function mdMedia(src, ctx) {
    src = String(src || '').trim();
    if (!src || /^([a-z][a-z0-9+.-]*:|\/|\.|#)/i.test(src)) return safeUrl(src, true);
    if (ctx.opts.media) ctx.opts.media.add(src);
    return ctx.opts.mediaBase + mdUrl(src.split('/').map(encodeURIComponent).join('/'));
  }

  function mdOutLink(text, url, ctx) {
    return ctx.textOnly || ctx.inLink ? text : `[${text}](${mdUrl(mdHref(url, ctx))})`;
  }

  /** The text a reader sees, no marks (link texts, summaries, picture descriptions). */
  const mdText = (s, ctx) => mdIn(s, { ...ctx, textOnly: true });

  /** One inline Verso string -> Markdown. Follows inline() rule by rule. */
  /** `start`: s begins a Markdown line, so a leading #, -, 1. or > must be escaped. */
  function mdIn(s, ctx, depth = 0, start = true) {
    if (depth > 10) return mdLit(s, '', ctx, start);
    let out = '', buf = '', i = 0;
    const T = ctx.textOnly, here = () => !buf && (out ? out.endsWith('\n') : start);   // at the start of a Markdown line?
    const R = (x, st = false) => mdIn(x, ctx, depth + 1, st);
    const L = x => mdIn(x, { ...ctx, inLink: true }, depth + 1, false);   // a link's own text: no links inside
    const put = x => {
      let lit = mdLit(buf, out, ctx, start);
      if (!T && x[0] === '[' && /(^|[^\\])!$/.test(lit || out)) {   // a ! just before a link would make it a picture
        if (lit) lit = lit.slice(0, -1) + '\\!'; else out = out.slice(0, -1) + '\\!';
      }
      out += lit + x; buf = '';
    };
    const n = s.length;
    outer:
    while (i < n) {
      const c = s[i];
      if (c === '\\' && i + 1 < n) { if (s[i + 1] === '\n') put(T ? '\n' : '  \n'); else buf += s[i + 1]; i += 2; continue; }
      if (c === '`') {
        const j = s.indexOf('`', i + 1);
        if (j > i + 1) { put(mdCode(s.slice(i + 1, j), ctx)); i = j + 1; continue; }
      }
      if (c === '[') {
        if (s[i + 1] === '[') {
          const j = s.indexOf(']]', i + 2);
          if (j > i + 2) {
            const [name, label] = splitPipes(s.slice(i + 2, j));
            const text = L(label || name);
            const file = mdUrl(name.trim()) + '.md';     // ./ keeps a name like javascript:x a file name
            put(T || ctx.inLink ? text : `[${text}](${/^([a-z][a-z0-9+.-]*:|[/#])/i.test(file) ? './' + file : file})`);
            i = j + 2; continue;
          }
        }
        const j = matchBracket(s, i);
        if (j > 0) {
          const body = s.slice(i + 1, j);
          const km = body.match(/^([a-z]+):\s*([\s\S]*)$/);
          if (km && INLINE_KW.has(km[1])) { put(mdKw(km[1], km[2], ctx, depth, here())); i = j + 1; continue; }
          const l = parseLink(body);
          if (l) { put(mdOutLink(l.text ? L(l.text) : mdLit(l.url, 'x', ctx), l.url, ctx)); i = j + 1; continue; }
          if (/^(https?:\/\/|www\.)\S+$/i.test(body)) { put(mdBare(body, ctx)); i = j + 1; continue; }
        }
      }
      if ((c === 'h' || c === 'w') && isBound(s[i - 1])) {
        const m = s.slice(i).match(/^(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?'")\]]/i);
        if (m) { put(mdBare(m[0], ctx)); i += m[0].length; continue; }
      }
      if (c === '{') {
        const m = s.slice(i).match(/^\{([A-Za-z_][\w-]*)\}/);
        const v = m && lookupVar(m[1], ctx);
        if (v !== null && v !== undefined && m) { put(R(v, here())); i += m[0].length; continue; }
      }
      for (const [d, tag] of EMPHASIS) {
        if (s.startsWith(d, i) && isBound(s[i - 1]) && s[i - 1] !== d[0]) {
          const after = s[i + d.length];
          if (after && !/\s/.test(after) && after !== d[0]) {
            const k = findClose(s, i + d.length, d);
            if (k > 0) {
              put(mdMark({ strong: '**', em: '*', s: '~~' }[tag], s.slice(i + d.length, k), ctx, depth, here()));   // mark, underline: text only
              i = k + d.length; continue outer;
            }
          }
        }
      }
      if (s.startsWith('<->', i)) { buf += '↔'; i += 3; continue; }
      if (s.startsWith('->', i)) { buf += '→'; i += 2; continue; }
      if (s.startsWith('<-', i)) { buf += '←'; i += 2; continue; }
      if (s.startsWith('--', i)) { buf += '—'; i += 2; continue; }
      const cm = /^\((c|tm|r)\)/i.exec(s.slice(i, i + 4));
      if (cm) { buf += { c: '©', tm: '™', r: '®' }[cm[1].toLowerCase()]; i += cm[0].length; continue; }
      if (c === '\n') { put(T ? '\n' : '  \n'); i++; continue; }
      buf += c; i++;
    }
    return out + mdLit(buf, out, ctx, start);
  }

  /** Bold / italic / strike around Verso text. A mark already open around it is not opened again
   *  (bold inside bold would read as ****), and mark/underline (m empty) keep only the text. */
  function mdMark(m, s, ctx, depth, start) {
    const marks = ctx.marks || [];
    if (ctx.textOnly || !m || marks.includes(m)) return mdIn(s, ctx, depth + 1, !m && start);
    const inner = mdIn(s, { ...ctx, marks: [...marks, m] }, depth + 1, false);
    if (!inner.trim()) return inner;                // ** around nothing would show as two stars
    const [, lead, core, trail] = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);   // marks must touch the words
    return lead + m + core + m + trail;
  }

  /** A bare web address: <https://…> works in every Markdown; www. gets a proper link with the same text. */
  function mdBare(url, ctx) {
    if (ctx.textOnly) return url;
    if (ctx.inLink) return mdLit(url, 'x', ctx);
    if (/^www\./i.test(url)) return `[${mdLit(url, 'x', ctx)}](${mdUrl('https://' + url)})`;
    return /^[a-z][a-z0-9+.-]{1,31}:[^\s<>]*$/i.test(url) ? `<${url}>` : `[${mdLit(url, 'x', ctx)}](${mdUrl(url)})`;
  }

  function mdKw(kw, body, ctx, depth, start) {
    const T = ctx.textOnly, R = (x, st = false) => mdIn(x, ctx, depth + 1, st);
    const o = options(body, ['outline', ...COLORS]);
    const main = o.main, opt = [...o.flags][0] || o.rest[0] || '';
    const wrap = (a, x, b = a) => (T ? x : a + x + b);
    switch (kw) {
      case 'sup': case 'sub': { const x = R(main); return x ? wrap(`<${kw}>`, x, `</${kw}>`) : ''; }
      case 'b': return mdMark('**', main, ctx, depth, false);
      case 'i': return mdMark('*', main, ctx, depth, false);
      case 's': return mdMark('~~', main, ctx, depth, false);
      case 'kbd': return main.split('+').map(k => (T ? k.trim() : `<kbd>${htmlEsc(k.trim())}</kbd>`)).join('+');
      case 'button': {
        const l = parseLink(main) || { text: main, url: '#' };
        return mdOutLink(l.text ? mdIn(l.text, { ...ctx, inLink: true }, depth + 1, false) : mdLit(l.url, 'x', ctx), l.url, ctx);
      }
      case 'tip': {
        const more = o.rest.join(' | ') || opt;
        return R(main, start) + (more && plain(more) ? ` (${mdLit(plain(more), 'x', ctx)})` : '');   // the hover text, as the bubble shows it
      }
      case 'footnote': {
        if (T) { const t = mdIn(body, ctx, depth + 1, false).trim(); return t ? ` (${t})` : ''; }   // plain-text spots (a <summary>) keep it in brackets
        ctx.footnotes.push(mdIn(body, { ...ctx, inTable: false, inLink: false, marks: [] }, depth + 1, true));
        return `[^${ctx.footnotes.length}]`;
      }
      case 'image': return T ? '' : `![](${mdMedia(main, ctx)})`;
      case 'progress': return Math.max(0, Math.min(100, parseFloat(main) || 0)) + '%';
      default: return R(main, start);   // colours, mark, big, small, u, badge: the words stay, the styling goes
    }
  }

  const mdIndent = (s, pad) => s.split('\n').map(l => (l ? pad + l : l)).join('\n');
  const mdQuote = s => s.split('\n').map(l => (l ? '> ' + l : '>')).join('\n');
  const mdJoinBlocks = parts => parts.filter(p => p && p.trim()).join('\n\n');
  const mdBlocksOf = (nodes, ctx) => mdJoinBlocks(nodes.map(n => mdNode(n, ctx)));
  /** Children of a container, or its same-line text as a paragraph (bodyOf). */
  const mdBody = (node, ctx, text) => (node.children?.length ? mdBlocksOf(node.children, ctx) : text ? mdIn(text, ctx) : '');
  const mdBold = (s, ctx) => (s ? mdMark('**', s, ctx, -1, false) : '');

  /** One list item: the marker, its first line, then everything under it indented to line up. */
  function mdItem(marker, head, rest) {
    const pad = ' '.repeat(marker.replace(/\[[ x]\] $/, '').length);
    if (!head) {                       // no text on the marker line: the first block moves up onto it
      const [first, ...more] = rest.split('\n');
      return (marker + (first || '')).trimEnd() + (more.length ? '\n' + mdIndent(more.join('\n'), pad) : '');
    }
    return marker + head + (rest ? (rest.match(/^(?:[-*+] |\d+\. )/) ? '\n' : '\n\n') + mdIndent(rest, pad) : '');
  }

  function mdList(node, ctx) {
    const loose = node.items.some(it => it.children.some(c => c.type !== 'list'));
    return node.items.map((it, k) => {
      const marker = node.kind === 'ol' ? `${node.start + k}. ` : node.kind === 'check' ? `- [${it.done ? 'x' : ' '}] ` : '- ';
      const head = mdIn(it.text, ctx);
      return mdItem(marker, head || (node.kind === 'check' ? ' ' : ''), mdBlocksOf(it.children, ctx));
    }).join(loose ? '\n\n' : '\n');
  }

  function mdTable(raw, arg, ctx) {
    const o = options(arg, ['noheader', 'striped', 'compact', 'full']);
    const all = raw.split('\n').map(r => r.trim()).filter(Boolean);
    const alignRow = all.find(r => TABLE_SEP.test(r));
    const align = alignRow ? tableAlign(alignRow) : [];
    const rows = all.filter(r => !TABLE_SEP.test(r)).map(r => {
      if (r.startsWith('|')) r = r.slice(1);
      if (r.endsWith('|') && !r.endsWith('\\|')) r = r.slice(0, -1);
      return splitPipes(r);
    });
    if (!rows.length) return '';
    const cctx = { ...ctx, inTable: true };
    const width = Math.max(...rows.map(r => r.length));
    const line = cells => '| ' + Array.from({ length: width }, (_, k) => mdIn(cells[k] || '', cctx, 0, false).replace(/\n/g, ' ')).join(' | ') + ' |';
    const head = o.flags.has('noheader') ? [] : rows.shift();
    // Verso puts a column of numbers on the right by itself; Markdown needs to be told
    const num = c => /^[-+]?[$€£¥R]?\s?\d[\d,. ]*%?$/.test(c);
    const auto = k => (rows.length && rows.every(r => !r[k] || num(r[k])) && rows.some(r => r[k]) ? 'right' : '');
    const sep = '| ' + Array.from({ length: width }, (_, k) => ({ left: ':--', center: ':-:', right: '--:' })[align[k] || auto(k)] || '---').join(' | ') + ' |';
    return mdJoinBlocks([mdBold(o.main, ctx), [line(head), sep, ...rows.map(line)].join('\n')]);
  }

  /** diagram: -> a Mermaid flowchart (GitHub, Obsidian, GitLab and many others draw it). */
  function mdDiagram(raw, arg, ctx) {
    const o = options(arg, ['right', 'down']);
    const d = parseDiagram(raw);
    if (!d.nodes.length) return mdBold(o.main, ctx);
    const q = s => '"' + String(s).replace(/#/g, '#35;').replace(/"/g, '#quot;').replace(/[<>]/g, c => (c === '<' ? '#lt;' : '#gt;')) + '"';
    const shape = { box: ['[', ']'], round: ['(', ')'], circle: ['((', '))'], diamond: ['{', '}'] };
    const lines = [`flowchart ${o.flags.has('right') ? 'LR' : 'TD'}`];
    for (const n of d.nodes) { const [a, b] = shape[n.shape] || shape.box; lines.push(`  n${n.id}${a}${q(n.label)}${b}`); }
    for (const e of d.edges) {
      const arrow = e.dashed ? { both: '<-.->', fwd: '-.->', none: '-.-' }[e.dir] : { both: '<-->', fwd: '-->', none: '---' }[e.dir];
      lines.push(`  n${e.from} ${arrow}${e.label ? `|${q(e.label)}|` : ''} n${e.to}`);
    }
    for (const n of d.nodes) if (MD_FILL[n.color]) lines.push(`  style n${n.id} fill:${MD_FILL[n.color]},color:#1f2328`);
    const body = lines.join('\n');
    return mdJoinBlocks([mdBold(o.main, ctx), '```mermaid\n' + body + '\n```']);
  }

  function mdNode(node, ctx) {
    const I = s => mdIn(s, ctx);
    switch (node.type) {
      case 'heading': return '#'.repeat(node.level) + ' ' + mdIn(node.text, ctx, 0, false).replace(/(^|\s)(#+)$/, '$1\\$2');      // a # at its end is part of it
      case 'para': return I(node.text);
      case 'hr': return '---';
      case 'quote': return mdQuote(mdJoinBlocks([mdBlocksOf(node.children, { ...ctx, nested: true }), node.cite ? '— ' + I(node.cite) : '']));
      case 'list': return mdList(node, { ...ctx, nested: true });
      case 'kw': return mdKwBlock(node, ctx);
    }
    return '';
  }

  function mdKwBlock(node, ctx) {
    const I = s => mdIn(s, ctx);
    const { kw, arg } = node;
    if (CALLOUTS[kw]) {
      const label = CALLOUTS[kw][1];
      const typed = kw !== 'success' && kw !== 'question';   // these two have no box of their own: say what it was
      const title = node.children.length ? arg || (typed ? '' : label) : typed ? '' : label;
      const inner = { ...ctx, nested: true };
      if (ctx.nested) {   // GitHub draws a box only at the top level: inside a list, quote or box it is a quote with its icon
        const head = `${CALLOUTS[kw][0]} ` + mdMark('**', node.children.length ? arg || label : label, ctx, -1, false);
        return mdQuote(mdJoinBlocks([head, mdBody(node, inner, node.children.length ? '' : arg)]));
      }
      return mdQuote([`[!${MD_BOX[kw]}]`, mdJoinBlocks([mdBold(title, ctx), mdBody(node, inner, node.children.length ? '' : arg)])].filter(Boolean).join('\n'));
    }
    const group = (kw2, each) => {
      const items = groupAs(node, kw2);
      return mdJoinBlocks([...items.map(each), items.extra?.length ? mdBlocksOf(items.extra, ctx) : '']);
    };
    switch (kw) {
      case 'title': return arg ? '# ' + I(arg) : '';
      case 'subtitle': return arg ? mdMark('*', arg, ctx, -1, false) : '';
      case 'author': return I(arg);
      case 'date': return I(arg || ctx.opts.today);
      case 'tags': return pageTags('tags: ' + arg).map(t => '#' + mdLit(t.replace(/\s+/g, '-'), 'x', ctx)).join(' ');
      case 'theme': case 'pagebreak': case 'space': case 'css': return '';
      case 'center': case 'right': case 'column': return mdBody(node, ctx, arg);
      case 'more': {
        const o = options(arg, ['open']);
        const body = mdBody(node, ctx, '');
        return `<details${o.flags.has('open') ? ' open' : ''}>\n<summary>${htmlEsc(mdText(o.main || 'Show more', ctx))}</summary>\n\n${body ? body + '\n\n' : ''}</details>`;
      }
      case 'columns': return group('column', c => mdNode(c, ctx));
      case 'cards': return group('card', c => mdNode(c, ctx));
      case 'card': {
        const o = options(arg, COLORS);
        const title = o.main ? (o.named.link ? `**${mdOutLink(mdIn(o.main, { ...ctx, inLink: true }, 0, false), o.named.link, ctx)}**` : mdBold(o.main, ctx)) : '';
        return mdJoinBlocks([o.named.image ? `![](${mdMedia(o.named.image, ctx)})` : '', title, mdBody(node, ctx, '')]);
      }
      case 'tabs': return group('tab', (t, k) => mdJoinBlocks([`**${t.arg ? I(t.arg) : `Tab ${k + 1}`}**`, mdBody(t, ctx, '')]));
      case 'tab': return mdBody(node, ctx, '');
      case 'steps': return group('step', (s, k) => mdItem(`${k + 1}. `, s.arg ? mdBold(s.arg, ctx) : '', mdBody(s, { ...ctx, nested: true }, '')));
      case 'step': return mdItem('1. ', arg ? mdBold(arg, ctx) : '', mdBody(node, { ...ctx, nested: true }, ''));
      case 'table': return mdTable(node.raw, arg, ctx);
      case 'diagram': return mdDiagram(node.raw || '', arg, ctx);
      case 'handwriting': {                                  // opts.drawn (a Map) gets the picture: name -> svg
        if (!ctx.opts.drawn) return '*(handwriting)*';
        const name = `handwriting-${ctx.opts.drawn.size + 1}.svg`;
        ctx.opts.drawn.set(name, inkSvg(node.ink, n => mediaSrc(n, ctx)));
        return `![Handwriting](${ctx.opts.mediaBase}${name})`;
      }
      case 'image': {
        const o = options(arg, IMG_FLAGS);
        const caption = o.named.caption || o.rest.join(' | ');
        let img = `![${mdLit(mdText(caption, ctx), 'x', ctx)}](${mdMedia(o.main, ctx)})`;
        if (o.named.link) img = `[${img}](${mdUrl(mdHref(o.named.link, ctx))})`;
        return mdJoinBlocks([img, caption ? mdMark('*', caption, ctx, -1, false) : '']);
      }
      case 'video': case 'audio': {
        const o = options(arg);
        const caption = o.named.caption || o.rest.join(' | ');
        const url = /^([a-z][a-z0-9+.-]*:|\/|\.|#)/i.test(o.main) ? safeUrl(o.main, true) : mdMedia(o.main, ctx);
        return o.main ? `[${caption ? mdIn(caption, { ...ctx, inLink: true }, 0, false) : node.kw === 'audio' ? 'Listen to the recording' : 'Watch the video'}](${mdUrl(url)})` : '';
      }
      case 'embed': { const u = safeUrl(options(arg).main); return u && u !== '#' ? mdBare(u, ctx) : ''; }
      case 'code': {
        const o = options(arg, ['numbers', 'nocopy']);
        const title = o.named.title || o.rest[0] || '';
        const raw = node.raw || '';
        const run = Math.max(2, ...(raw.match(/^\s*`+/gm) || []).map(r => r.trim().length));
        const fence = '`'.repeat(run + 1);
        return mdJoinBlocks([title ? `**${mdLit(title, '', ctx)}**` : '', `${fence}${cls(o.main)}\n${raw}${raw ? '\n' : ''}${fence}`]);
      }
      case 'html': return (node.raw || arg).trim();
      case 'toc': {
        const hs = ctx.headings.filter(h => h.level <= 3);
        if (!hs.length) return '';
        const top = Math.min(...hs.map(h => h.level));
        return mdJoinBlocks([mdBold(arg || 'Contents', ctx), hs.map(h => '  '.repeat(h.level - top)
          + `- [${mdLit(h.text, 'x', ctx)}](#${ctx.gh[h.id]})`).join('\n')]);
      }
      case 'quote': {
        if (node.children.length) return mdQuote(mdJoinBlocks([mdBlocksOf(node.children, { ...ctx, nested: true }), arg ? '— ' + I(arg) : '']));
        const [text, who] = splitPipes(arg);
        return mdQuote(mdJoinBlocks([I(text), who ? '— ' + I(who) : '']));
      }
      case 'button': return splitPipes(arg).map(b => {
        const l = parseLink(b) || { text: b, url: '#' };
        return mdOutLink(l.text ? I(l.text) : mdLit(l.url, 'x', ctx), l.url, ctx);
      }).join(' · ');
    }
    return '';
  }

  function toMarkdown(src, opts = {}) {
    const o = { mediaBase: 'media/', today: todayStr(), ...opts };
    const doc = parse(src);
    const seen = {}, gh = {};
    for (const h of doc.headings) gh[h.id] = ghSlug(h.text, seen);
    const ctx = { opts: o, vars: doc.vars, meta: doc.meta, headings: doc.headings, footnotes: [], gh };
    let md = mdBlocksOf(doc.nodes, ctx);
    if (ctx.footnotes.length) md = mdJoinBlocks([md, ctx.footnotes.map((f, k) => `[^${k + 1}]: ${f.replace(/\n/g, '\n    ')}`).join('\n')]);
    return md ? md + '\n' : '';
  }

  // -------------------------------------------------------------------- API
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // Notebook is built in; other looks are Store add-ons (extensions/<look>/manifest.json) that the
  // app registers with registerTheme() once they are installed. A document asking for a look that is
  // not installed falls back to the app's look.
  const THEMES = ['notebook'];
  const MODES = ['light', 'dark', 'auto'];

  // Six typefaces, all in static/fonts/fonts.css, and every look can use any of them. Each look lists
  // its own two first (HOME); the first is its default. An add-on look may bring a new face too (with
  // its own fontsCss): it then joins the list for every look while that add-on is installed.
  const TYPEFACES = {
    nunito: { label: 'Nunito + Caveat', families: ['Nunito', 'Caveat'], sample: '"Caveat", cursive' },
    lexend: { label: 'Lexend', families: ['Lexend'], sample: '"Lexend", sans-serif' },
    newsreader: { label: 'Newsreader', families: ['Newsreader'], sample: '"Newsreader", serif' },
    crimson: { label: 'Crimson Pro', families: ['Crimson Pro'], sample: '"Crimson Pro", serif' },
    bricolage: { label: 'Bricolage', families: ['Bricolage Grotesque'], sample: '"Bricolage Grotesque", sans-serif' },
    anton: { label: 'Anton + Archivo', families: ['Anton', 'Archivo'], sample: '"Anton", sans-serif' },
  };
  const CORE_FACES = Object.keys(TYPEFACES);
  const HOME = { notebook: ['nunito', 'lexend'] };
  const ADDED = {};                     // look -> faces it brought that the core does not have
  /** Second colours a look can take instead of its own (hues in verso.css, class color-<id>). */
  const SECOND = ['red', 'orange', 'yellow', 'lime', 'teal', 'blue', 'purple', 'pink'];
  // the one of these that a look already comes with: not offered twice there (user, 2026-12-22)
  const OWN_COLOR = { notebook: 'yellow', manuscript: 'red', letterpress: 'lime' };
  const TYPES = {};                     // look -> every typeface, its own first
  const TYPE_FAMILIES = {};
  const MONO_FAMILY = 'JetBrains Mono';
  const LOOK_ID = /^[a-z][a-z0-9-]{0,39}$/;
  function refreshTypes() {
    for (const k of Object.keys(TYPE_FAMILIES)) if (!TYPEFACES[k]) delete TYPE_FAMILIES[k];
    for (const [id, t] of Object.entries(TYPEFACES)) TYPE_FAMILIES[id] = t.families;
    const all = Object.keys(TYPEFACES);
    for (const k of Object.keys(TYPES)) if (!HOME[k]) delete TYPES[k];
    for (const [look, own] of Object.entries(HOME)) TYPES[look] = [...own, ...all.filter(t => !own.includes(t))];
  }
  refreshTypes();

  /** Add a look: registerTheme('manuscript', [{ id: 'newsreader', families: ['Newsreader'] }, ...]). */
  function registerTheme(id, typefaces) {
    if (!LOOK_ID.test(id) || !Array.isArray(typefaces) || !typefaces.length) return false;
    const faces = typefaces.filter(t => t && LOOK_ID.test(t.id) && Array.isArray(t.families) && t.families.length);
    if (faces.length !== typefaces.length) return false;
    if (!THEMES.includes(id)) THEMES.push(id);
    HOME[id] = faces.map(t => t.id);
    ADDED[id] = [];
    for (const t of faces) {
      if (CORE_FACES.includes(t.id)) continue;
      TYPEFACES[t.id] = { label: String(t.label || t.id), families: t.families.map(String), sample: String(t.sample || '') };
      ADDED[id].push(t.id);
    }
    refreshTypes();
    return true;
  }
  /** Remove an add-on look again (Notebook stays). */
  function unregisterTheme(id) {
    const i = THEMES.indexOf(id);
    if (i <= 0) return false;
    THEMES.splice(i, 1);
    for (const t of ADDED[id] || []) delete TYPEFACES[t];
    delete HOME[id]; delete ADDED[id];
    refreshTypes();
    return true;
  }
  /** Point the url("x.woff2") references of a fonts.css at `base` (a folder URL or path ending in /). */
  const rebaseFonts = (css, base) => String(css).replace(/url\("([\w.-]+\.woff2)"\)/g, (m, f) => `url("${base}${f}")`);

  /** `theme: letterpress dark wide` in the document wins; otherwise opts.theme / opts.mode. */

  function themeClasses(metaTheme, o) {
    const words = String(metaTheme || '').toLowerCase().split(/[\s,|]+/);
    const typeWord = words.find(w => TYPE_FAMILIES[w]);
    const style = words.find(w => THEMES.includes(w))
      || (typeWord && THEMES.find(t => HOME[t].includes(typeWord)))    // `theme: crimson` brings manuscript (if installed)
      || (THEMES.includes(o.theme) ? o.theme : THEMES[0]);
    const mode = words.find(w => MODES.includes(w)) || (MODES.includes(o.mode) ? o.mode : 'auto');
    const wanted = TYPES[style].includes(typeWord) ? typeWord : (o.types || {})[style];
    const type = TYPES[style].includes(wanted) ? wanted : TYPES[style][0];
    const color = (o.colors || {})[style];
    return `theme-${style} type-${type} mode-${mode}${words.includes('wide') ? ' wide' : ''}${SECOND.includes(color) ? ' color-' + color : ''}`;
  }

  /** Font families a rendered page needs: its typeface, plus the code font if it shows any code. */
  function fontFamilies(r) {
    const type = (/\btype-(\w+)/.exec(r.classes) || [])[1];
    const fams = [...(TYPE_FAMILIES[type] || [])];
    if (/<(code|pre|kbd)[\s>]/.test(r.html)) fams.push(MONO_FAMILY);
    return fams;
  }
  /** Keep only the @font-face rules for `families` from a fonts.css text. */
  function pickFontFaces(fontsCss, families) {
    return (String(fontsCss).match(/@font-face\s*\{[^}]*\}/g) || [])
      .filter(rule => families.some(f => rule.includes(`font-family: "${f}"`))).join('\n');
  }

  /**
   * render(src, opts) -> { html, classes, title, meta, headings }
   * opts.theme      notebook or a registered add-on look (default notebook)
   * opts.mode       light | dark | auto (auto follows the reader's system setting)
   * opts.preview    true in the app's script-free live preview (videos become cards that open them)
   * opts.colors     { theme: second colour } e.g. { notebook: 'red' }; none = the look's own
   * opts.types      { theme: typeface } e.g. { manuscript: 'crimson' }; a document's `theme:` line wins
   * opts.mediaBase  prefix for bare image names (default 'media/')
   * opts.docLink    name -> href for [[Doc links]] (default 'Name.html')
   */
  function render(src, opts = {}) {
    const o = {
      mediaBase: 'media/', today: todayStr(),
      docLink: name => encodeURIComponent(name.trim()) + '.html', ...opts,
    };
    const doc = parse(src);
    const ctx = { opts: o, vars: doc.vars, meta: doc.meta, headings: doc.headings, footnotes: [], seq: 0 };
    const parts = doc.nodes.map(n => renderNode(n, ctx));
    let html = parts.join('\n');
    if (ctx.footnotes.length) {
      const notes = `<section class="footnotes"><ol>${ctx.footnotes.map((f, k) =>
        `<li id="fn-${k + 1}">${f} <a href="#fnref-${k + 1}" class="fn-back" aria-label="Back">↩</a></li>`).join('')}</ol></section>`;
      html += notes; parts.push(notes);
    }
    if (doc.meta.titleSrc) {   // expand {variables} in the page title
      doc.meta.title = plain(doc.meta.titleSrc.replace(/\{([A-Za-z_][\w-]*)\}/g, (m, k) => lookupVar(k, ctx) ?? m));
    }
    const classes = themeClasses(doc.meta.theme, o);
    // parts = the top-level blocks of html, in order (the app's preview patches only the ones that changed)
    return { html: `<article class="verso ${classes}">${html}</article>`, parts, classes, title: doc.meta.title, meta: doc.meta, headings: doc.headings };
  }

  /** A complete standalone HTML page. `css` is the document theme stylesheet. */
  /** Copy-button behaviour for exported pages (the preview handles clicks from the app). */
  // Copies only the text a reader can see (innerText). If that differs from the full text
  // (textContent), something in the box was hidden with CSS - a "pastejacking" trick - so the
  // hidden part is left out and the button says so.
  const COPY_SCRIPT = `document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('.copy-code'); if (!b) return;
  var code = b.parentNode.querySelector('code'), text = code.innerText, hidden = text !== code.textContent;
  function done(ok) {
    b.textContent = !ok ? 'Press Ctrl+C' : hidden ? 'Copied visible text only \\u26a0' : 'Copied';
    b.classList.toggle('copy-warn', ok && hidden);
    if (hidden) b.title = 'This code box contains hidden text. Only the visible text was copied.';
    setTimeout(function () { b.textContent = 'Copy'; b.classList.remove('copy-warn'); }, hidden ? 4000 : 1500);
  }
  function fallback() { var t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select(); var ok = false; try { ok = document.execCommand('copy'); } catch (x) {} t.remove(); done(ok); }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(function () { done(true); }, fallback); else fallback();
});`;

  /**
   * A complete standalone HTML page. `css` is the document theme stylesheet (verso.css); with
   * opts.lookCss ({ look: css }) the stylesheet of the add-on look the page uses is added to it.
   * With opts.fontsCss (fonts.css text, add-on looks' fonts appended) the page gets the @font-face
   * rules it needs; their url(...) references are left for the caller to inline (see the CLI below
   * and app.js exportHtml).
   */
  function renderPage(src, css = '', opts = {}) {
    const r = render(src, opts);
    const look = (/\btheme-([\w-]+)/.exec(r.classes) || [])[1];
    if (opts.lookCss && opts.lookCss[look]) css += '\n' + opts.lookCss[look];
    const fonts = opts.fontsCss ? pickFontFaces(opts.fontsCss, fontFamilies(r)) + '\n' : '';
    const script = r.html.includes('class="copy-code"') ? `<script>\n${COPY_SCRIPT}\n</script>\n` : '';
    return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n`
      + `<meta name="generator" content="Verso">\n<title>${esc(r.title || 'Document')}</title>\n<style>\n${fonts}${css}\n</style>\n</head>\n<body class="verso-page ${r.classes}">\n${/<img[^>]* class="[^"]*\bdrawing\b/.test(r.html) ? INK_FILTER + '\n' : ''}${r.html}\n${script}</body>\n</html>\n`;
  }

  return { LANGUAGES, THEMES, MODES, COLORS: SECOND, OWN_COLOR, TYPES, TYPEFACES, TYPE_FAMILIES, COPY_SCRIPT, registerTheme, unregisterTheme, rebaseFonts, fontFamilies, pickFontFaces, render, renderPage, parse, fromMarkdown, toMarkdown, parseDiagram, tableAlign, tableAlignRow, inline: (s, o) => inline(s, { opts: { mediaBase: 'media/', today: todayStr(), docLink: n => n, ...o }, vars: {}, meta: {}, headings: [], footnotes: [], seq: 0 }), highlight, highlightVerso, highlightVersoLines, plain, slugify, pageTags, BLOCK_KW, INLINE_KW, CALLOUTS, ink };
});

// ------------------------------------------------------------------------ CLI
if (typeof module === 'object' && typeof require === 'function' && require.main === module) {
  const fs = require('fs'), path = require('path');
  const args = process.argv.slice(2);
  const oi = args.indexOf('-o');
  const out = oi >= 0 ? args.splice(oi, 2)[1] : null;
  if (!args.length || args.includes('-h') || args.includes('--help')) {
    console.error('usage: node verso.js <doc.verso|-> [-o out.html]');
    process.exit(args.length ? 0 : 2);
  }
  const V = module.exports;
  const src = fs.readFileSync(args[0] === '-' ? 0 : args[0], 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'verso.css'), 'utf8');
  const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  const fontsDir = path.join(__dirname, 'fonts');
  let fontsCss = V.rebaseFonts(read(path.join(fontsDir, 'fonts.css')), fontsDir + path.sep);
  // the command line has every look in the Store catalog (../extensions), installed or not
  const lookCss = {}, extDir = path.join(__dirname, '..', 'extensions');
  for (const id of fs.existsSync(extDir) ? fs.readdirSync(extDir) : []) {
    let m;
    try { m = JSON.parse(fs.readFileSync(path.join(extDir, id, 'manifest.json'), 'utf8')); } catch { continue; }
    if (m.kind !== 'look' || m.id !== id || !V.registerTheme(id, m.typefaces)) continue;
    lookCss[id] = read(path.join(extDir, id, m.documentCss || 'doc.css'));
    if (m.fontsCss) fontsCss += '\n' + V.rebaseFonts(read(path.join(extDir, id, m.fontsCss)), path.dirname(path.join(extDir, id, m.fontsCss)) + path.sep);
  }
  const page = V.renderPage(src, css, { fontsCss, lookCss });
  const cut = page.indexOf('</style>');   // inline fonts in the page's own stylesheet only, never in the document body
  const html = page.slice(0, cut).replace(/url\("([^"]+\.woff2)"\)/g, (m, f) =>
    fs.existsSync(f) ? `url("data:font/woff2;base64,${fs.readFileSync(f).toString('base64')}")` : m) + page.slice(cut);
  if (out) fs.writeFileSync(out, html); else process.stdout.write(html);
}
