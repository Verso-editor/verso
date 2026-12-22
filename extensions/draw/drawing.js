/*
 * What a drawing is (Draw add-on): no page, no buttons, so Node can test it (tests/draw.test.js).
 * A drawing is { w, h, paper, strokes }, a stroke { tool, color, size, pts: [x, y, pressure 0-9, x, y, ...] }; solid: true = filled.
 * On disk it is an ordinary .svg picture. Each stroke's own points sit in data-s next to the lines made from them, so
 * it can be opened again. read() takes ONLY those numbers and builds everything anew: nothing else in a file is used.
 */
(function (root) {
  'use strict';
  // how a stroke is drawn, its colours and papers: the same as in handwritten notes (static/verso.js)
  const I = (typeof module !== 'undefined' && module.exports ? require('../../static/verso.js') : root.Verso).ink;
  const { PAPERS, STEADY, MARKER_ALPHA, n1, lines, paperLines, bounds } = I;
  const MAX_H = 4000, MAX_BYTES = 40e6, MARGIN = 16;

  /** The .svg file: white paper (so it can be read in any program; in a page it takes the page's colours, verso.css .drawing), cut to what is drawn. */
  function write(d) {
    let [l, t, r, b] = bounds(d.strokes);
    l = Math.max(0, Math.floor(l - MARGIN)); t = Math.max(0, Math.floor(t - MARGIN));
    r = Math.min(d.w, Math.ceil(r + MARGIN)); b = Math.min(d.h, Math.ceil(b + MARGIN));
    const w = Math.max(1, r - l), h = Math.max(1, b - t);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${l} ${t} ${w} ${h}" data-verso-drawing="1" data-size="${d.w} ${d.h}" data-paper="${d.paper}">\n`
      + I.inside(d, [l, t, w, h], s => ` data-s="${s.tool}${s.solid ? ' solid' : ''} ${s.size} ${s.pts.join(' ')}"`) + '</svg>\n';
  }

  /** A drawing from the text of an .svg, or null when it is not one of ours (or was damaged). */
  function read(text) {
    if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
    const head = /^<svg [^<>]*data-verso-drawing="1" data-size="(\d{1,5}) (\d{1,5})" data-paper="([a-z]+)">/.exec(text);
    if (!head) return null;
    const w = +head[1], h = +head[2], paper = head[3];
    if (w < 100 || w > 4000 || h < 100 || h > MAX_H || !PAPERS.includes(paper)) return null;
    const strokes = [];
    for (const m of text.matchAll(/<g data-s="(pen|marker)( solid)? (\d{1,2}) ([\d. -]+)" stroke="(#[0-9a-f]{6})"/g)) {
      const pts = m[4].split(' ').map(Number), size = +m[3];
      if (!size || pts.length % 3 || !pts.every(Number.isFinite)) return null;
      for (let i = 0; i < pts.length; i += 3) if (Math.abs(pts[i]) > 9999 || Math.abs(pts[i + 1]) > 9999 || pts[i + 2] < 0 || pts[i + 2] > 9) return null;
      strokes.push({ tool: m[1], size, color: m[5], pts, ...(m[2] ? { solid: true } : {}) });
    }
    // fewer strokes than the file holds = something in it can't be read: saving would lose them
    return strokes.length && strokes.length === text.split('<g ').length - 1 ? { w, h, paper, strokes } : null;
  }

  /** Does the eraser, moving from a to b ([x, y]) with radius r, touch the stroke? */
  function touches(s, a, b, r) {
    const P = s.pts, reach = r + (s.tool === 'marker' ? s.size * 2 : s.size / 2);
    const far = (px, py, ax, ay, bx, by) => {
      const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
      const k = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      return Math.hypot(px - ax - k * dx, py - ay - k * dy);
    };
    const side = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], j = i + 3 < P.length ? i + 3 : i, X = P[j], Y = P[j + 1];
      if (far(x, y, ...a, ...b) <= reach || far(...a, x, y, X, Y) <= reach || far(...b, x, y, X, Y) <= reach) return true;
      if (side(...a, ...b, x, y) * side(...a, ...b, X, Y) < 0 && side(x, y, X, Y, ...a) * side(x, y, X, Y, ...b) < 0) return true;
    }
    return false;
  }

  /** The solid shape on top at [x, y], with the pen anywhere inside it. */
  const solidAt = (strokes, [x, y]) => strokes.findLast(s => {
    if (!s.solid) return false;
    const loop = [];
    for (let i = 0; i < s.pts.length; i += 3) loop.push([s.pts[i], s.pts[i + 1]]);
    return inLoop(loop, x, y);
  });

  const SHAPES = ['line', 'arrow', 'box', 'circle', 'triangle'];
  /** The points of a shape drawn from a to b ([x, y]): an ordinary stroke, so everything that knows strokes knows shapes.
   *  even: as wide as high, or a line at a whole 15 degrees. A corner is in it twice, which keeps it sharp (lines() rounds
   *  what is between points). */
  function shape(kind, a, b, even = false) {
    let [x, y] = a, [X, Y] = b;
    const pts = [], put = (...ps) => { for (const [u, v] of ps) pts.push(n1(u), n1(v), STEADY); };
    if (kind === 'line' || kind === 'arrow') {
      const step = Math.PI / 12, turn = Math.atan2(Y - y, X - x), len = Math.hypot(X - x, Y - y), level = Math.round(turn / (Math.PI / 2)) * (Math.PI / 2);
      const to = even ? Math.round(turn / step) * step : Math.abs(turn - level) < 0.035 ? level : turn;      // almost level or upright: it is meant so
      X = x + Math.cos(to) * len; Y = y + Math.sin(to) * len;
      put([x, y], [X, Y]);
      if (kind === 'arrow') {
        const head = Math.min(36, Math.max(12, len * 0.2)), barb = side => [X - Math.cos(to + side) * head, Y - Math.sin(to + side) * head];
        const p = barb(0.5), q = barb(-0.5);
        put([X, Y], p, p, [X, Y], [X, Y], q);
      }
      return pts;
    }
    if (even) { const m = Math.max(Math.abs(X - x), Math.abs(Y - y)); X = x + (X < x ? -m : m); Y = y + (Y < y ? -m : m); }
    if (kind === 'circle') {
      const rx = (X - x) / 2, ry = (Y - y) / 2, n = 48;
      for (let i = 0; i <= n; i++) put([x + rx + rx * Math.cos(i / n * 2 * Math.PI), y + ry + ry * Math.sin(i / n * 2 * Math.PI)]);
      return pts;
    }
    const corners = kind === 'triangle' ? [[(x + X) / 2, y], [X, Y], [x, Y]] : [[x, y], [X, y], [X, Y], [x, Y]];
    put(corners[0], ...corners.slice(1).flatMap(c => [c, c]), corners[0]);
    return pts;
  }

  /** How much of a stroke (0 to 1) lies where has(x, y) says yes, measured along its length. */
  function share(s, has) {
    const P = s.pts;
    let all = 0, yes = 0;
    for (let i = 0; i < P.length; i += 3) {
      const j = i + 3 < P.length ? i + 3 : i, dx = P[j] - P[i], dy = P[j + 1] - P[i + 1], n = Math.max(1, Math.min(200, Math.ceil(Math.hypot(dx, dy) / 8)));
      for (let k = 0; k < n; k++) { all++; if (has(P[i] + dx * k / n, P[i + 1] + dy * k / n)) yes++; }
    }
    return yes / all;
  }
  /** Is (x, y) inside the loop [[x, y], ...]? */
  function inLoop(loop, x, y) {
    let is = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [a, b] = loop[i], [c, d] = loop[j];
      if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) is = !is;
    }
    return is;
  }
  /** What a loop holds: strokes that are mostly in it, and photos. A page of a PDF is paper: a loop on it never takes it along. */
  function inside(d, loop) {
    const has = (x, y) => inLoop(loop, x, y);
    return { strokes: d.strokes.filter(s => share(s, has) > 0.5),
      pics: (d.pics || []).filter(p => !p.page && [[0, 0], [1, 0], [0, 1], [1, 1], [.5, .5]].filter(([u, v]) => has(p.x + p.w * u, p.y + p.h * v)).length > 2) };
  }
  /** What a tap at [x, y] picks: the stroke there, else the picture there with all that is written on it. */
  function pick(d, at, reach) {
    const s = d.strokes.findLast(q => touches(q, at, at, reach) || solidAt([q], at));
    if (s) return { strokes: [s], pics: [] };
    const on = p => (x, y) => x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h, p = (d.pics || []).findLast(q => on(q)(...at));
    if (!p) return { strokes: [], pics: [] };
    return { strokes: d.strokes.filter(q => share(q, on(p)) > 0.5), pics: [p, ...(p.page ? d.pics.filter(q => !q.page && on(p)(q.x + q.w / 2, q.y + q.h / 2)) : [])] };
  }
  /** [left, top, right, bottom] of strokes and pictures. */
  function box({ strokes, pics }) {
    let [l, t, r, b] = bounds(strokes);
    for (const p of pics) { l = Math.min(l, p.x); t = Math.min(t, p.y); r = Math.max(r, p.x + p.w); b = Math.max(b, p.y + p.h); }
    return [l, t, r, b];
  }
  /** m = { k, x, y }: k times as big, and then moved. New strokes and pictures; the old ones stay as they are (Undo has them). */
  const movedStroke = (s, m) => ({ ...s, size: Math.max(1, Math.min(99, Math.round(s.size * m.k))), pts: s.pts.map((v, i) => (i % 3 === 2 ? v : n1(v * m.k + (i % 3 ? m.y : m.x)))) });
  const movedPic = (p, m) => ({ ...p, x: Math.max(0, Math.round(p.x * m.k + m.x)), y: Math.max(0, Math.round(p.y * m.k + m.y)), w: Math.max(1, Math.round(p.w * m.k)), h: Math.max(1, Math.round(p.h * m.k)) });

  /** Every place in a page's text that shows picture `name`: [start, end) of the name itself. */
  function places(text, name) {
    const rx = new RegExp(`(image:[ \\t]*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[ \\t]*(?:$|[|\\]\\n]))`, 'gm');
    return [...text.matchAll(rx)].map(m => [m.index + m[1].length, m.index + m[0].length]);
  }

  const api = { PAPERS, MAX_H, MAX_BYTES, STEADY, MARKER_ALPHA, lines, paperLines, bounds, write, read, touches, solidAt, places, n1, SHAPES, shape, share, inside, pick, box, movedStroke, movedPic, touch: I.touch, end: I.end };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VersoDrawing = api;
})(typeof window !== 'undefined' ? window : globalThis);
