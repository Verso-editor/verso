/*
 * Verso convert - turn other formats into Verso and Verso into other formats, in the browser:
 *   VersoConvert.htmlToVerso(html)  pasted HTML (a web page, Word, Google Docs) -> Verso text
 *   VersoConvert.richEnough(html)   does pasted HTML carry structure worth keeping (headings, lists, bold, links...)?
 *   VersoConvert.docx(article, { title, image(src) })  a rendered Verso <article> -> .docx bytes (Uint8Array)
 * Parsing uses DOMParser: an inert document, so nothing in the pasted HTML runs or loads. Only text and
 * a few attributes (href, src) are read from it; everything written out is escaped for Verso or XML.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.VersoConvert = factory(root);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // ------------------------------------------------------------ HTML -> Verso
  const SKIP = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'OBJECT', 'IFRAME', 'svg', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'FORM']);
  const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'ADDRESS', 'CENTER', 'DETAILS', 'SUMMARY']);
  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/g;
  const safeUrl = u => /^(https?:|mailto:)/i.test(u || '') ? u.trim() : '';

  /** Escape text so Verso shows it as it is: markup characters get a backslash (not inside web addresses). */
  function escText(s) {
    let out = '', last = 0;
    for (const m of s.matchAll(URL_RE)) { out += escPlain(s.slice(last, m.index)) + m[0]; last = m.index + m[0].length; }
    return out + escPlain(s.slice(last));
  }
  function escPlain(s) {
    return s.replace(/[\\`*_~[{]/g, '\\$&').replace(/==/g, '\\=\\=')
      .replace(/(^|[\s(])\/(?=\S)/g, '$1\\/').replace(/(\S)\/(?=$|[\s).,;:!?])/g, '$1\\/')
      .replace(/(^|[^\\])(->|<-|--)/g, (m, a, b) => a + '\\' + b);
  }
  /** A line of text that would start a block (heading, list, quote, keyword...) gets a backslash in front. */
  function escLineStart(line) {
    return /^(#|>|\||-\s|\*\s|\+\s|\d+[.)]\s|\[[ xX]\]\s|[a-z]+:(\s|$)|set\s|```|~~~|---|\/\/)/.test(line) ? '\\' + line : line;
  }

  function styleOf(n) { return (n.getAttribute && n.getAttribute('style') || '').toLowerCase(); }
  function isBoldSpan(n) { const s = styleOf(n); return /font-weight:\s*(bold|[6-9]00)/.test(s); }
  function isItalicSpan(n) { return /font-style:\s*italic/.test(styleOf(n)); }
  function isStrikeSpan(n) { return /text-decoration[^;]*line-through/.test(styleOf(n)); }

  /** Wrap inline Verso in a delimiter, keeping spaces outside (Verso needs *word*, not * word *). */
  function wrap(text, d) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    return m[2] ? `${m[1]}${d}${m[2]}${d === '[' ? ']' : d}${m[3]}` : text;
  }

  function inlineOf(node, ctx = {}) {
    let out = '';
    for (const n of node.childNodes) out += inlineNode(n, ctx);
    return out;
  }
  function inlineNode(n, ctx) {
    if (n.nodeType === 3) return escText(n.data.replace(/[\s\u00a0]+/g, ' '));
    if (n.nodeType !== 1 || SKIP.has(n.tagName)) return '';
    if (/mso-list:\s*ignore/.test(styleOf(n))) return '';          // Word's typed-out list bullets
    const t = n.tagName;
    if (t === 'BR') return '\\\n';
    if (t === 'IMG') return '';
    let inner = inlineOf(n, ctx);
    if (!inner.trim()) return inner.replace(/\\\n/g, ' ').replace(/\s+/g, ' ');
    if (t === 'CODE' || t === 'KBD' || t === 'SAMP' || t === 'TT') {
      const raw = n.textContent.replace(/\s+/g, ' ');
      if (t === 'KBD') return `[kbd: ${escText(raw).replace(/]/g, '\\]')}]`;
      return raw.includes('`') ? escText(raw) : '`' + raw + '`';
    }
    if (t === 'A') {
      const href = safeUrl(n.getAttribute('href'));
      if (!href || ctx.link) return inner;
      const text = inner.trim();
      if (text === href || text === href.replace(/^mailto:/, '')) return href.startsWith('mailto:') ? text : href;
      return wrapLink(inner, href);
    }
    // Google Docs wraps the whole paste in <b style="font-weight:normal">: that is not bold
    const notBold = /font-weight:\s*(normal|[1-4]00)/.test(styleOf(n));
    if ((t === 'B' || t === 'STRONG') && !notBold) inner = wrap(inner, '*');
    else if (t === 'SPAN' && isBoldSpan(n)) inner = wrap(inner, '*');
    if (t === 'I' || t === 'EM' || t === 'CITE' || (t === 'SPAN' && isItalicSpan(n))) inner = wrap(inner, '/');
    if (t === 'U' || t === 'INS') inner = wrap(inner, '_');
    if (t === 'S' || t === 'DEL' || t === 'STRIKE' || (t === 'SPAN' && isStrikeSpan(n))) inner = wrap(inner, '~');
    if (t === 'MARK') inner = wrap(inner, '==');
    if (t === 'SUP') inner = `[sup: ${inner.trim()}]`;
    if (t === 'SUB') inner = `[sub: ${inner.trim()}]`;
    return inner;
  }
  function wrapLink(inner, href) {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return `${m[1]}[${m[2].replace(/\\\n/g, ' ').replace(/\]/g, '\\]').replace(/->/g, '\\->')} -> ${href}]${m[3]}`;
  }
  const cleanLine = s => s.replace(/[ \t]+/g, ' ').replace(/ ?\\\n ?/g, '\\\n').trim();

  /** Block-level conversion: returns an array of blocks, each an array of lines. */
  function blocksOf(node, out = [], ctx = {}) {
    let run = [];             // inline nodes waiting to become a paragraph
    const flush = () => {
      if (!run.length) return;
      const text = cleanLine(run.map(n => inlineNode(n, ctx)).join(''));
      run = [];
      if (text) out.push(text.split('\n').map(escLineStart));
    };
    for (const n of node.childNodes) {
      if (n.nodeType === 1 && SKIP.has(n.tagName)) continue;
      if (n.nodeType === 1 && /mso-list:\s*ignore/.test(styleOf(n))) continue;
      if (n.nodeType !== 1 || !BLOCK.has(n.tagName) && n.tagName !== 'IMG') { run.push(n); continue; }
      flush();
      block(n, out, ctx);
    }
    flush();
    return out;
  }

  function block(n, out, ctx) {
    const t = n.tagName;
    if (/^H[1-6]$/.test(t)) {
      const text = cleanLine(inlineOf(n)).replace(/\\\n/g, ' ');
      if (text) out.push([`${'#'.repeat(+t[1])} ${text}`]);
      return;
    }
    if (t === 'HR') { out.push(['---']); return; }
    if (t === 'IMG') {
      const src = safeUrl(n.getAttribute('src'));
      if (src && !src.startsWith('mailto:')) out.push([`image: ${src}${n.getAttribute('alt') ? ' | ' + n.getAttribute('alt').replace(/\s+/g, ' ').replace(/\|/g, '/') : ''}`]);
      return;
    }
    if (t === 'PRE') {
      const lang = ((n.querySelector('code') || n).className.match(/(?:language|lang)-([\w+#-]+)/) || [])[1] || '';
      const text = n.textContent.replace(/\n$/, '');
      const fence = text.includes('```') ? '~~~' : '```';
      out.push([fence + lang, ...text.split('\n'), fence]);
      return;
    }
    if (t === 'UL' || t === 'OL') { out.push(listLines(n, 0)); return; }
    if (t === 'BLOCKQUOTE') {
      const inner = blocksOf(n, [], ctx);
      const lines = [];
      inner.forEach((b, k) => { if (k) lines.push('>'); lines.push(...b.map(l => ('> ' + l).trimEnd())); });
      if (lines.length) out.push(lines);
      return;
    }
    if (t === 'TABLE') { const tb = tableLines(n); if (tb) out.push(tb); return; }
    if (t === 'P' && /MsoList/i.test(n.className)) {     // Word: list paragraphs are plain <p>s
      const text = cleanLine(inlineOf(n)).replace(/\\\n/g, ' ');
      if (text) {
        const prev = out[out.length - 1];
        const line = '- ' + text;
        if (prev && prev.wordList) prev.push(line); else out.push(Object.assign([line], { wordList: true }));
      }
      return;
    }
    if (t === 'LI') { out.push(listLines({ children: [n], tagName: 'UL' }, 0)); return; }
    blocksOf(n, out, ctx);       // div, section, p with blocks inside...
  }

  function listLines(list, depth) {
    const lines = [], pad = '  '.repeat(depth);
    let k = +(list.getAttribute?.('start') || 1);
    for (const li of list.children) {
      if (li.tagName !== 'LI') continue;
      const box = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
      const mark = box ? (box.checked || box.hasAttribute('checked') ? '[x]' : '[ ]') : list.tagName === 'OL' ? `${k++}.` : '-';
      const own = [], kids = [];
      for (const c of li.childNodes) (c.nodeType === 1 && (c.tagName === 'UL' || c.tagName === 'OL') ? kids : own).push(c);
      const holder = li.ownerDocument.createElement('div');
      own.forEach(c => holder.append(c.cloneNode(true)));
      const text = blocksOf(holder).map(b => b.join(' ')).join(' ').replace(/\\\n/g, ' ').replace(/^\\(?=[-#>|*+\d[])/, '').trim();
      lines.push(`${pad}${mark} ${text}`.trimEnd());
      for (const sub of kids) lines.push(...listLines(sub, depth + 1));
    }
    return lines;
  }

  function tableLines(table) {
    const rows = [...table.rows].map(r => [...r.cells].map(c => cleanLine(inlineOf(c)).replace(/\\\n/g, ' ')
      .replace(/(^|[^\\])\|/g, '$1\\|')));
    if (!rows.length || !rows.some(r => r.some(Boolean))) return null;
    const w = Math.max(...rows.map(r => r.length));
    const cap = table.caption ? cleanLine(inlineOf(table.caption)) : '';
    return [`table:${cap ? ' ' + cap.replace(/\|/g, '/') : ''}`, ...rows.map(r => '  ' + [...r, ...Array(w - r.length).fill('')].map(c => c || ' ').join(' | ').trimEnd())];
  }

  function htmlToVerso(html) {
    const doc = new root.DOMParser().parseFromString(String(html), 'text/html');
    const blocks = blocksOf(doc.body);
    return blocks.map(b => b.join('\n')).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** True when pasted HTML has structure worth keeping. Code editors (VS Code...) paste coloured <span>s only. */
  function richEnough(html) {
    const doc = new root.DOMParser().parseFromString(String(html), 'text/html');
    const b = doc.body;
    if (!b.textContent.trim()) return false;
    if (b.querySelector('h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, a[href^="http"], a[href^="mailto:"], strong, em, u, s, del, mark, sup, sub, p.MsoListParagraph, p.MsoListParagraphCxSpFirst')) return true;
    if ([...b.querySelectorAll('b, i')].some(x => !/font-weight:\s*normal/.test(styleOf(x)))) return true;
    return [...b.querySelectorAll('span')].some(s => isBoldSpan(s) || isItalicSpan(s));
  }

  // ------------------------------------------------------------ Verso -> Word (.docx)
  // Built from the rendered page (a Verso <article>), so every Verso feature comes across as what readers
  // see: headings, paragraphs, bold/italic/underline/strike/highlight, links, lists and checklists, quotes,
  // code, tables, boxes (a coloured bar), pictures. Columns, cards and tabs come one after another.
  const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    + ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    + ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const xml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
  const CALLOUT_COLORS = { note: 'F59F00', tip: '2F9E44', info: '1C7ED6', warning: 'E8590C', danger: 'E03131', success: '2B8A3E', question: '7048E8' };
  const HEAD_STYLES = { H1: 'Heading1', H2: 'Heading2', H3: 'Heading3', H4: 'Heading4', H5: 'Heading5', H6: 'Heading6' };

  async function docx(article, opts = {}) {
    const rels = [], media = [], body = [];
    const nums = [];        // ordered lists: one numbering instance each, so each starts at its own number
    let relId = 10, picId = 1;
    const link = url => { const id = 'rId' + relId++; rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(url)}" TargetMode="External"/>`); return id; };

    function runProps(f) {
      let p = '';
      if (f.style) p += `<w:rStyle w:val="${f.style}"/>`;
      if (f.mono) p += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>';
      if (f.b) p += '<w:b/>';
      if (f.i) p += '<w:i/>';
      if (f.s) p += '<w:strike/>';
      if (f.color) p += `<w:color w:val="${f.color}"/>`;
      if (f.mark) p += '<w:highlight w:val="yellow"/>';
      if (f.u) p += '<w:u w:val="single"/>';
      if (f.small) p += '<w:sz w:val="18"/>';
      if (f.va) p += `<w:vertAlign w:val="${f.va}"/>`;
      return p ? `<w:rPr>${p}</w:rPr>` : '';
    }
    const textRun = (t, f) => `<w:r>${runProps(f)}<w:t xml:space="preserve">${xml(t)}</w:t></w:r>`;

    /** Runs for the inline content of `node`. */
    async function runs(node, f = {}) {
      let out = '';
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { const t = n.data.replace(/\s+/g, ' '); if (t) out += textRun(t, f); continue; }
        if (n.nodeType !== 1) continue;
        const t = n.tagName, cls = n.classList;
        if (t === 'BR') { out += '<w:r><w:br/></w:r>'; continue; }
        if (t === 'BUTTON' || t === 'SCRIPT' || t === 'STYLE' || cls.contains('callout-icon') || n.getAttribute('aria-hidden') === 'true' && !cls.contains('box')) continue;
        if (cls.contains('box')) { out += textRun(cls.contains('done') ? '☒ ' : '☐ ', f); continue; }
        if (t === 'IMG') { out += await picture(n); continue; }
        const g = { ...f };
        if (t === 'STRONG' || t === 'B' || cls.contains('badge')) g.b = true;
        if (t === 'EM' || t === 'I' || t === 'CITE') g.i = true;
        if (t === 'U') g.u = true;
        if (t === 'S' || t === 'DEL') g.s = true;
        if (t === 'MARK') g.mark = true;
        if (t === 'CODE' || t === 'KBD') g.mono = true;
        if (t === 'SUP') g.va = 'superscript';
        if (t === 'SUB') g.va = 'subscript';
        if (t === 'SMALL') g.small = true;
        if (t === 'A') {
          const href = n.getAttribute('href') || '';
          if (/^(https?:|mailto:)/i.test(href)) { out += `<w:hyperlink r:id="${link(href)}">${await runs(n, { ...g, style: 'Hyperlink' })}</w:hyperlink>`; continue; }
        }
        out += await runs(n, g);
      }
      return out;
    }

    async function picture(img) {
      const got = opts.image ? await opts.image(img.getAttribute('src') || '').catch(() => null) : null;
      if (!got) { const alt = img.getAttribute('alt'); return alt ? textRun(`[picture: ${alt}]`, { i: true }) : ''; }
      const n = picId++, id = 'rId' + relId++, file = `image${n}.${got.ext}`;
      media.push({ name: 'word/media/' + file, data: got.data });
      rels.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${file}"/>`);
      const scale = Math.min(1, 600 / (got.width || 600));
      const cx = Math.round((got.width || 600) * scale * 9525), cy = Math.round((got.height || 400) * scale * 9525);
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}"/>`
        + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="${file}"/><pic:cNvPicPr/></pic:nvPicPr>`
        + `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`
        + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
    }

    function para(content, p = {}) {
      let pp = '';
      if (p.style) pp += `<w:pStyle w:val="${p.style}"/>`;
      if (p.keep) pp += '<w:keepNext/>';
      if (p.num) pp += `<w:numPr><w:ilvl w:val="${p.lvl || 0}"/><w:numId w:val="${p.num}"/></w:numPr>`;
      if (p.bar) pp += `<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${p.bar}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${p.fill || 'F4F4F4'}"/>`;
      if (p.indent) pp += `<w:ind w:left="${p.indent}"/>`;
      if (p.align) pp += `<w:jc w:val="${p.align}"/>`;
      return `<w:p>${pp ? `<w:pPr>${pp}</w:pPr>` : ''}${content}</w:p>`;
    }

    /** Block content of `node` -> paragraphs and tables. `p` = paragraph settings passed down (boxes, quotes). */
    async function blocks(node, p = {}, out = body) {
      let inline = [];
      const flush = async () => {
        if (!inline.length) return;
        const holder = node.ownerDocument.createElement('span');
        inline.forEach(n => holder.append(n.cloneNode(true)));
        inline = [];
        if (holder.textContent.trim() || holder.querySelector('img')) out.push(para(await runs(holder), p));
      };
      for (const n of [...node.childNodes]) {
        if (n.nodeType === 3 || n.nodeType === 1 && /^(A|B|STRONG|EM|I|U|S|DEL|MARK|CODE|KBD|SPAN|SUP|SUB|SMALL|BR|IMG|CITE|LABEL)$/.test(n.tagName) && !n.classList.contains('box-row')) { inline.push(n); continue; }
        if (n.nodeType !== 1) continue;
        await flush();
        await block(n, p, out);
      }
      await flush();
    }

    async function block(n, p, out) {
      const t = n.tagName, cls = n.classList;
      if (t === 'SCRIPT' || t === 'STYLE' || t === 'BUTTON' || t === 'INPUT' || n.hidden) return;
      if (cls.contains('doc-title')) { out.push(para(await runs(n), { ...p, style: 'Title' })); return; }
      if (cls.contains('doc-subtitle')) { out.push(para(await runs(n), { ...p, style: 'Subtitle' })); return; }
      if (cls.contains('doc-byline') || cls.contains('doc-tags')) { out.push(para(await runs(n, { color: '666666' }), p)); return; }
      if (HEAD_STYLES[t]) { out.push(para(await runs(n), { ...p, style: HEAD_STYLES[t], keep: true })); return; }
      if (t === 'P' || t === 'SUMMARY' || t === 'FIGCAPTION' || t === 'DT' || t === 'CAPTION') {
        out.push(para(await runs(n, t === 'SUMMARY' || t === 'DT' ? { b: true } : t === 'FIGCAPTION' ? { i: true, color: '666666' } : {}), { ...p, ...(t === 'FIGCAPTION' ? { style: 'Caption' } : {}) }));
        return;
      }
      if (t === 'HR') { out.push(para('', { ...p, style: 'Rule' })); return; }
      if (t === 'PRE') {
        const lines = n.textContent.replace(/\n$/, '').split('\n');
        out.push(para(lines.map((l, k) => (k ? '<w:r><w:br/></w:r>' : '') + textRun(l, { mono: true })).join(''), { ...p, style: 'Code' }));
        return;
      }
      if (t === 'UL' || t === 'OL') { await list(n, p, out, 0); return; }
      if (t === 'BLOCKQUOTE') { await blocks(n, { ...p, style: 'Quote' }, out); return; }
      if (t === 'TABLE') { out.push(await table(n)); out.push(para('')); return; }
      if (t === 'ASIDE' && [...cls].some(c => c.startsWith('callout-'))) {
        const kind = [...cls].find(c => c.startsWith('callout-')).slice(8);
        await blocks(n, { ...p, bar: CALLOUT_COLORS[kind] || '888888', fill: 'F6F6F2' }, out);
        return;
      }
      if (t === 'IFRAME') {
        const src = n.getAttribute('src') || '';
        if (/^https?:/i.test(src)) out.push(para(`<w:hyperlink r:id="${link(src)}">${textRun(n.getAttribute('title') || src, { style: 'Hyperlink' })}</w:hyperlink>`, p));
        return;
      }
      if (t === 'VIDEO' || t === 'AUDIO') { out.push(para(textRun(`[${t === 'VIDEO' ? 'video' : 'sound'}: ${(n.getAttribute('src') || '').split('/').pop()}]`, { i: true }), p)); return; }
      if (t === 'SVG' || t === 'svg') { out.push(para(textRun('[diagram: see the HTML or PDF export]', { i: true }), p)); return; }
      if (t === 'FIGURE' && n.querySelector(':scope img')) {
        for (const c of n.children) {
          if (c.tagName === 'IMG' || c.tagName === 'A' && c.querySelector('img')) out.push(para(await runs(c.tagName === 'A' ? c : wrapOne(c)), { ...p, align: 'center' }));
          else await block(c, p, out);
        }
        return;
      }
      await blocks(n, p, out);       // div, section, details, columns, cards, tabs...
    }
    const wrapOne = c => { const h = c.ownerDocument.createElement('span'); h.append(c.cloneNode(true)); return h; };

    async function list(n, p, out, lvl) {
      const check = n.classList.contains('checklist');
      let num = 1;
      if (n.tagName === 'OL' && !check) { nums.push(+(n.getAttribute('start') || 1)); num = nums.length + 1; }
      for (const li of n.children) {
        if (li.tagName !== 'LI') continue;
        const own = li.ownerDocument.createElement('span'), kids = [];
        for (const c of li.childNodes) {
          if (c.nodeType === 1 && /^(UL|OL|P|DIV|PRE|TABLE|BLOCKQUOTE|ASIDE)$/.test(c.tagName)) kids.push(c);
          else own.append(c.cloneNode(true));
        }
        out.push(para(await runs(own), check ? { ...p, indent: 360 * (lvl + 1) } : { ...p, num, lvl: Math.min(lvl, 8) }));
        for (const k of kids) {
          if (k.tagName === 'UL' || k.tagName === 'OL') await list(k, p, out, lvl + 1);
          else await block(k, { ...p, indent: 720 * (lvl + 1) }, out);
        }
      }
    }

    async function table(tb) {
      const rows = [...tb.rows];
      const w = Math.max(1, ...rows.map(r => r.cells.length));
      let x = '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>'
        + Array(w).fill(`<w:gridCol w:w="${Math.floor(9000 / w)}"/>`).join('') + '</w:tblGrid>';
      for (const r of rows) {
        const head = r.parentNode.tagName === 'THEAD';
        x += `<w:tr>${head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}`;
        for (const c of r.cells) {
          const cell = [];
          const al = ['left', 'center', 'right'].find(a => c.classList.contains('al-' + a)) || (c.classList.contains('num') ? 'right' : '');
          await blocks(c, al ? { align: al } : {}, cell);
          const content = cell.length ? cell.join('') : para('');
          x += `<w:tc><w:tcPr>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/>' : ''}</w:tcPr>${head ? content.replace(/<w:r>(<w:rPr>)?/g, (m, pr) => (pr ? '<w:r><w:rPr><w:b/>' : '<w:r><w:rPr><w:b/></w:rPr>')) : content}</w:tc>`;
        }
        for (let k = r.cells.length; k < w; k++) x += `<w:tc>${para('')}</w:tc>`;
        x += '</w:tr>';
      }
      return x + '</w:tbl>';
    }

    await blocks(article);
    const sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1300" w:left="1300" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W_NS}><w:body>${body.join('')}${sect}</w:body></w:document>`;
    const lvls = fmt => Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt === 'bullet' ? 'bullet' : ['decimal', 'lowerLetter', 'lowerRoman'][i % 3]}"/>`
      + `<w:lvlText w:val="${fmt === 'bullet' ? ['•', '◦', '▪'][i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
    const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering ${W_NS}>`
      + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('bullet')}</w:abstractNum>`
      + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('decimal')}</w:abstractNum>`
      + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
      + nums.map((start, k) => `<w:num w:numId="${k + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('')
      + '</w:numbering>';
    const st = (id, name, ppr, rpr, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${extra}<w:qFormat/>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}</w:style>`;
    const heads = [[1, 36], [2, 30], [3, 26], [4, 24], [5, 22], [6, 22]].map(([n, sz]) =>
      st(`Heading${n}`, `heading ${n}`, `<w:keepNext/><w:spacing w:before="${n < 3 ? 320 : 220}" w:after="100"/><w:outlineLvl w:val="${n - 1}"/>`, `<w:b/><w:sz w:val="${sz}"/><w:color w:val="1F2937"/>`, '<w:next w:val="Normal"/>')).join('');
    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${W_NS}>`
      + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>'
      + '<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
      + st('Title', 'Title', '<w:spacing w:after="80"/>', '<w:b/><w:sz w:val="52"/><w:color w:val="111827"/>')
      + st('Subtitle', 'Subtitle', '<w:spacing w:after="200"/>', '<w:i/><w:sz w:val="28"/><w:color w:val="4B5563"/>')
      + heads
      + st('Quote', 'Quote', '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BBBBBB"/></w:pBdr><w:ind w:left="360"/>', '<w:i/><w:color w:val="444444"/>')
      + st('Code', 'Code', '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/>')
      + st('Caption', 'caption', '<w:jc w:val="center"/>', '<w:i/><w:sz w:val="19"/><w:color w:val="666666"/>')
      + st('Rule', 'Rule', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BBBBBB"/></w:pBdr>', '')
      + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1D5FBF"/><w:u w:val="single"/></w:rPr></w:style>'
      + '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>'
      + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(b => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')
      + '</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
      + '</w:styles>';
    const exts = [...new Set(media.map(m => m.name.split('.').pop()))];
    const types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + exts.map(e => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('')
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>';
    const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>';
    const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
      + rels.join('') + '</Relationships>';
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const core = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${xml(opts.title || '')}</dc:title><dc:creator>Verso</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
    return root.VersoZip.zip([
      { name: '[Content_Types].xml', data: types }, { name: '_rels/.rels', data: rootRels },
      { name: 'docProps/core.xml', data: core }, { name: 'word/document.xml', data: documentXml },
      { name: 'word/styles.xml', data: stylesXml }, { name: 'word/numbering.xml', data: numberingXml },
      { name: 'word/_rels/document.xml.rels', data: docRels }, ...media,
    ]);
  }

  const api = { htmlToVerso, richEnough, escText, escLine: s => escLineStart(escText(s)), docx };
  return api;
});
