/* Verso desktop - the link map (Ctrl+Shift+G): every page as a dot, every [[link]] as a line.
 * Colour = folder, ring = the open page, hollow = linked but not written yet.
 * Click a dot to open the page, drag dots, drag the background to pan, scroll to zoom.
 * "Around this page" shows only pages within two links of the open one.
 * Also puts the visible desktop buttons in the tab strip (this file loads last). */
(() => {
  'use strict';
  const { P, el, command, tool } = window.Desktop;

  const canvas = el('canvas', { className: 'dt-graph-canvas' });
  const info = el('span', { className: 'dt-graph-info' });
  const scopeAll = el('button', { textContent: 'Whole library', className: 'on' });
  const scopeNear = el('button', { textContent: 'Around this page' });
  const head = el('header', { className: 'modal-head' }, el('b', { textContent: 'Link map' }), el('div', { className: 'mode-seg' }, scopeAll, scopeNear), info,
    el('button', { className: 'find-close', textContent: '✕', title: 'Close (Esc)', onclick: () => close() }));
  const modal = el('div', { className: 'modal dt-graph', role: 'dialog' }, head, canvas);
  const back = el('div', { className: 'modal-backdrop', hidden: true }, modal);
  document.body.append(back);

  const g = { nodes: [], edges: [], byName: new Map(), near: false, raf: 0, heat: 1, zoom: 1, ox: 0, oy: 0, hover: null, drag: null, pan: null, moved: false };
  const HUES = [168, 330, 28, 210, 270, 95, 0, 48, 190, 300];
  const groupHue = new Map();
  const hue = grp => { if (!grp) return null; if (!groupHue.has(grp)) groupHue.set(grp, HUES[groupHue.size % HUES.length]); return groupHue.get(grp); };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  async function open() {
    await P.save();
    const data = await (await P.api('GET', '/api/graph')).json();
    build(data);
    back.hidden = false;
    resize();
    canvas.focus();
    loop();
  }
  function close() { back.hidden = true; cancelAnimationFrame(g.raf); P.src.focus(); }

  function build(data) {
    let names = data.nodes.map(n => n.name), edges = data.edges;
    const cur = P.state.current;
    if (g.near && cur && cur !== P.GUIDE) {     // pages within two links of the open one
      const adj = new Map();
      for (const e of edges) { (adj.get(e.from) || adj.set(e.from, []).get(e.from)).push(e.to); (adj.get(e.to) || adj.set(e.to, []).get(e.to)).push(e.from); }
      const keep = new Set([cur]);
      let ring = [cur];
      for (let d = 0; d < 2; d++) { const next = []; for (const n of ring) for (const m of adj.get(n) || []) if (!keep.has(m)) { keep.add(m); next.push(m); } ring = next; }
      names = names.filter(n => keep.has(n));
      edges = edges.filter(e => keep.has(e.from) && keep.has(e.to));
      data = { ...data, missing: data.missing.filter(m => keep.has(m)) };
    }
    const groupOf = new Map(data.nodes.map(n => [n.name, n.group]));
    const old = g.byName;
    g.nodes = [...names.map(n => ({ name: n, group: groupOf.get(n) || '' })), ...data.missing.map(n => ({ name: n, missing: true }))].map((n, i, all) => {
      const o = old.get(n.name), a = (i / all.length) * Math.PI * 2, r = 60 + 6 * all.length;
      return { ...n, x: o ? o.x : Math.cos(a) * r, y: o ? o.y : Math.sin(a) * r, vx: 0, vy: 0, deg: 0 };
    });
    g.byName = new Map(g.nodes.map(n => [n.name, n]));
    g.edges = edges.map(e => ({ a: g.byName.get(e.from), b: g.byName.get(e.to) })).filter(e => e.a && e.b);
    for (const e of g.edges) { e.a.deg++; e.b.deg++; }
    g.heat = 1; g.zoom = 1; g.ox = 0; g.oy = 0;
    info.textContent = `${names.length} pages · ${g.edges.length} links` + (data.missing.length ? ` · ${data.missing.length} not written yet` : '');
  }

  // a few hundred pages at most: plain O(n²) forces are fine
  function step() {
    const N = g.nodes, k = 90;
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
      const a = N[i], b = N[j];
      let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy || 0.01;
      const f = (k * k) / d2 * 0.6;
      const d = Math.sqrt(d2); dx /= d; dy /= d;
      a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
    }
    for (const { a, b } of g.edges) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - k) * 0.04;
      a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
    }
    for (const n of N) {
      n.vx -= n.x * 0.004; n.vy -= n.y * 0.004;           // gentle pull to the middle
      if (n === g.drag) { n.vx = n.vy = 0; continue; }
      const cap = 12 * g.heat;
      n.x += Math.max(-cap, Math.min(cap, n.vx)); n.y += Math.max(-cap, Math.min(cap, n.vy));
      n.vx *= 0.5; n.vy *= 0.5;
    }
    g.heat = Math.max(0.02, g.heat * 0.985);
  }
  function loop() {
    cancelAnimationFrame(g.raf);
    const tick = () => { if (back.hidden) return; if (g.heat > 0.03 || g.drag) step(); draw(); g.raf = requestAnimationFrame(tick); };
    tick();
  }

  const radius = n => 5 + Math.min(9, Math.sqrt(n.deg) * 2.2);
  const toScreen = (x, y) => [canvas.width / 2 / devicePixelRatio + (x + g.ox) * g.zoom, canvas.height / 2 / devicePixelRatio + (y + g.oy) * g.zoom];
  const toWorld = (sx, sy) => [(sx - canvas.width / 2 / devicePixelRatio) / g.zoom - g.ox, (sy - canvas.height / 2 / devicePixelRatio) / g.zoom - g.oy];
  function draw() {
    const c = canvas.getContext('2d'), dpr = devicePixelRatio;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    const fg = css('--menu-fg') || '#222', accent = css('--accent') || '#0f766e', line = css('--menu-line') || '#ccc';
    const near = g.hover ? new Set(g.edges.flatMap(e => (e.a === g.hover ? [e.b] : e.b === g.hover ? [e.a] : []))) : null;
    c.lineWidth = 1.2;
    for (const { a, b } of g.edges) {
      const lit = g.hover && (a === g.hover || b === g.hover);
      c.strokeStyle = lit ? accent : line; c.globalAlpha = g.hover && !lit ? 0.25 : 0.9;
      c.beginPath(); c.moveTo(...toScreen(a.x, a.y)); c.lineTo(...toScreen(b.x, b.y)); c.stroke();
    }
    c.font = `12px ${css('--ui') || 'sans-serif'}`; c.textAlign = 'center';
    for (const n of g.nodes) {
      const [x, y] = toScreen(n.x, n.y), r = radius(n) * Math.max(0.6, Math.min(1.6, g.zoom));
      const dim = g.hover && n !== g.hover && !near.has(n);
      c.globalAlpha = dim ? 0.25 : 1;
      const h = hue(n.group);
      c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
      if (n.missing) { c.setLineDash([3, 3]); c.strokeStyle = fg; c.stroke(); c.setLineDash([]); }
      else { c.fillStyle = h === null ? fg : `hsl(${h} 55% 50%)`; c.fill(); }
      if (n.name === P.state.current) { c.lineWidth = 3; c.strokeStyle = accent; c.beginPath(); c.arc(x, y, r + 4, 0, Math.PI * 2); c.stroke(); c.lineWidth = 1.2; }
      if (g.zoom > 0.55 || n === g.hover || (near && near.has(n)) || n.name === P.state.current) {
        c.fillStyle = fg; c.fillText(n.name.length > 28 ? n.name.slice(0, 27) + '…' : n.name, x, y + r + 14);
      }
    }
    c.globalAlpha = 1;
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, r.width * devicePixelRatio); canvas.height = Math.max(1, r.height * devicePixelRatio);
  }
  addEventListener('resize', () => { if (!back.hidden) resize(); });
  function nodeAt(e) {
    const r = canvas.getBoundingClientRect(), [wx, wy] = toWorld(e.clientX - r.left, e.clientY - r.top);
    let best = null, bd = Infinity;
    for (const n of g.nodes) { const d = Math.hypot(n.x - wx, n.y - wy); if (d < bd) { bd = d; best = n; } }
    return best && bd * g.zoom < radius(best) * Math.max(1, g.zoom) + 6 ? best : null;
  }
  canvas.addEventListener('mousemove', e => {
    if (g.drag) { const r = canvas.getBoundingClientRect(); [g.drag.x, g.drag.y] = toWorld(e.clientX - r.left, e.clientY - r.top); g.moved = true; g.heat = Math.max(g.heat, 0.3); return; }
    if (g.pan) { g.ox += (e.clientX - g.pan.x) / g.zoom; g.oy += (e.clientY - g.pan.y) / g.zoom; g.pan = { x: e.clientX, y: e.clientY }; g.moved = true; return; }
    g.hover = nodeAt(e);
    canvas.style.cursor = g.hover ? 'pointer' : 'grab';
    canvas.title = g.hover ? (g.hover.missing ? `${g.hover.name} (not written yet: click to create)` : g.hover.name) : '';
  });
  canvas.addEventListener('mousedown', e => { g.moved = false; const n = nodeAt(e); if (n) g.drag = n; else g.pan = { x: e.clientX, y: e.clientY }; });
  addEventListener('mouseup', () => {
    const n = g.drag, clicked = !g.moved;
    g.drag = null; g.pan = null;
    if (n && clicked && !back.hidden) {
      close();
      if (n.missing) P.newDoc(n.name, `title: ${n.name}\n\n`).then(() => P.toast(`Created “${n.name}”`)); else P.openDoc(n.name);
    }
  });
  canvas.addEventListener('wheel', e => { e.preventDefault(); g.zoom = Math.max(0.2, Math.min(4, g.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12))); }, { passive: false });
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  back.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  canvas.tabIndex = 0;
  const setScope = near => { g.near = near; scopeAll.classList.toggle('on', !near); scopeNear.classList.toggle('on', near); open(); };
  scopeAll.onclick = () => setScope(false);
  scopeNear.onclick = () => setScope(true);

  command('graph', 'Link map (how pages link to each other)', 'Ctrl+Shift+G', () => (back.hidden ? open() : close()), 'View');

  // ------------------------------------------------ visible desktop buttons
  tool('quick-open', 'Open…');
  tool('new-daily', 'Today');
  tool('outline', 'Outline');
  tool('graph', 'Link map');
  tool('focus', 'Focus');
  tool('palette', 'Commands');
  window.Desktop.syncTool();
})();
