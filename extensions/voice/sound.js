/*
 * Voice add-on: the arithmetic of sound and of spoken text, no page and no microphone (tests/voice.test.js).
 *   level(piece)                     how loud a piece is, 0-1
 *   cut(levels, step, busy)           where a long recording may be cut without cutting a word, or -1 = not yet
 *   silent(levels)                   is there nothing in it to listen to?
 *   write(parts, escape)             the model's pieces of text as paragraphs of a page
 *   withLength(bytes, ms)            a .webm the browser recorded, with how long it is written in (so the player can show it)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VersoSound = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MIN = 12, FULL = 22, MAX = 28;             // seconds in one go: the model hears at most 30 at a time
  const PAUSE = 0.6, NEW_PARAGRAPH = 2; // seconds of quiet: between sentences; before a new paragraph
  const NOTHING = 0.0025;               // quieter than any speech

  function level(piece) {
    let sum = 0;
    for (const x of piece) sum += x * x;
    return Math.sqrt(sum / (piece.length || 1));
  }
  /** What counts as quiet here: a room is never silent, so it depends on how loud the speech is. */
  function quiet(levels) {
    const s = [...levels].sort((a, b) => a - b), loud = s[Math.floor(s.length * 0.9)] || 0;
    return Math.max(NOTHING, loud * 0.12);
  }
  /** busy: the engine still works on an earlier piece; a longer one is then understood better, and nobody waits for it.
   *  levels: one per `step` seconds. The number of steps to take now: up to the middle of a pause, or, when someone talks on
   *  and on, up to the quietest moment before the model's limit. */
  function cut(levels, step, busy = false) {
    const n = levels.length, min = Math.round((busy ? FULL : MIN) / step), max = Math.round(MAX / step), p = Math.round(PAUSE / step);
    if (n < min) return -1;
    const q = quiet(levels);
    if (levels.slice(n - p).every(l => l <= q)) return n - Math.floor(p / 2);
    if (n < max) return -1;
    let best = min, least = Infinity;
    const w = Math.max(1, Math.round(0.3 / step));
    for (let i = min; i + w <= n; i++) {
      const sum = levels.slice(i, i + w).reduce((a, b) => a + b, 0);
      if (sum < least) { least = sum; best = i + Math.floor(w / 2); }
    }
    return best;
  }
  const loud = levels => levels.filter(l => l > NOTHING * 2).length;
  const silent = levels => !loud(levels);
  /** The language a piece is written in: the chosen or known one; what was heard early, if it was sure and someone waits for the
   *  text; else 'auto': the whole piece says more than its first seconds. */
  const tongue = (known, early, waiting) => (known === 'auto' && early?.sure >= 90 && waiting ? early.language : known);

  /** parts: [{ text, from, to }] in seconds from the start of the recording. */
  function write(parts, escape = s => s) {
    const paragraphs = [];
    let end = null;
    for (const p of parts) {
      const text = p.text.replace(/\s+/g, ' ').trim();
      if (!/[\p{L}\p{N}]/u.test(text) || /^[[(][^\])]*[\])]$/.test(text)) continue;       // "[BLANK_AUDIO]", "(music)", "..."
      if (end === null || p.from - end >= NEW_PARAGRAPH) paragraphs.push(text);
      else paragraphs[paragraphs.length - 1] += (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? '' : ' ') + text;
      end = p.to;
    }
    return paragraphs.map(escape).join('\n\n');
  }

  /** Pieces that wait for `run`, one at a time and in order. One that fails stays first in line and is tried again with the next. */
  function line(run) {
    let q = [], working = null, trouble = '';
    const go = async () => {
      trouble = '';
      try { while (q.length) { const now = q; await run(q[0]); if (now === q) q.shift(); } } catch (e) { trouble = e?.message || 'unknown'; }
    };
    const work = () => { if (!working && q.length) working = go().finally(() => { working = null; }); return working; };
    return {
      get busy() { return !!working; }, get left() { return q.length; },
      add(x) { q.push(x); work(); },
      drop() { q = []; trouble = ''; },
      /** Waits until all is done: ''. Or why not. */
      async empty() { if (!working) trouble = ''; while (q.length && !trouble) await work(); return trouble; },
    };
  }

  // ------------------------------------------------------------- .webm
  // A browser writes the file while it records, so it leaves out how long it is. It is a tree of [id, size, contents]:
  // the length (Duration, 0x4489) goes into Info (0x1549A966), which grows by 11 bytes.
  function sizeAt(b, at) {
    let len = 1, mask = 0x80;
    while (len <= 8 && !(b[at] & mask)) { len++; mask >>= 1; }
    if (len > 8 || at + len > b.length) return null;
    let v = b[at] & (mask - 1), all = v === mask - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[at + i]; all = all && b[at + i] === 255; }
    return { len, v: all ? Infinity : v };
  }
  const idLength = x => (x & 0x80 ? 1 : x & 0x40 ? 2 : x & 0x20 ? 3 : x & 0x10 ? 4 : 0);
  const idAt = (b, at) => { const n = idLength(b[at]); let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[at + i]; return { n, v }; };
  function withLength(b, ms) {
    const next = at => { const id = idAt(b, at), s = id.n && sizeAt(b, at + id.n); return s ? { id: id.v, size: at + id.n, len: s.len, from: at + id.n + s.len, n: s.v } : null; };
    let e = next(0);
    if (!e || e.id !== 0x1A45DFA3) return b;
    const segment = next(e.from + e.n);
    if (!segment || segment.id !== 0x18538067 || segment.n !== Infinity) return b;       // a length known already: not ours to change
    for (let at = segment.from; at < b.length; at = e.from + e.n) {
      e = next(at);
      if (!e || e.n === Infinity) return b;
      if (e.id !== 0x1549A966) continue;
      for (let k = e.from; k < e.from + e.n;) {
        const c = next(k);
        if (!c || c.n === Infinity) return b;
        if (c.id === 0x4489) {                                                            // Firefox: there is room for it, with a 0 in it
          if (c.n !== 8 || b.subarray(c.from, c.from + 8).some(x => x)) return b;
          const out = b.slice();
          new DataView(out.buffer).setFloat64(c.from, ms);
          return out;
        }
        k = c.from + c.n;
      }
      const add = new Uint8Array(11), size = new Uint8Array(8);
      add.set([0x44, 0x89, 0x88]);
      new DataView(add.buffer).setFloat64(3, ms);                                         // in the file's own unit, 1 ms
      new DataView(size.buffer).setBigUint64(0, (1n << 56n) | BigInt(e.n + 11));
      const out = new Uint8Array(b.length - e.len + 8 + 11);
      out.set(b.subarray(0, e.size)); out.set(size, e.size);
      out.set(b.subarray(e.from, e.from + e.n), e.size + 8); out.set(add, e.size + 8 + e.n);
      out.set(b.subarray(e.from + e.n), e.size + 8 + e.n + 11);
      return out;
    }
    return b;
  }
  return { level, cut, loud, silent, tongue, write, line, withLength, MIN, MAX };
});
