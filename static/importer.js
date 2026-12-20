/* Verso - bring notes in from other apps. The same in the web app and the desktop app.
 *   Obsidian   the vault folder, or a .zip of it: folders, [[links]] (also [[Page|text]], ![[picture.png]]),
 *              pictures, front-matter tags
 *   Notion     the export (.zip, "Markdown & CSV"): pages and sub-pages, links between them, pictures,
 *              databases (.csv) as tables; Notion's long IDs are taken off the names
 *   Evernote   a notebook export (.enex): notes, their pictures, tags, to-do boxes
 *   Anything   .md, .txt, .verso, .html files, or a folder / .zip of them
 * Pages keep their folders under one folder named after what was imported ("My vault", "Notion export").
 * Nothing is overwritten: a name already taken gets " (2)". Pictures are uploaded once and renamed in the text.
 *   VersoImport.files(fileList)   VersoImport.open()  (the Import window)                                  */
(() => {
  'use strict';
  const P = window.VersoApp;
  if (!P) return;
  const $ = id => document.getElementById(id);
  const NOTE_EXT = /\.(md|markdown|mdown|txt|verso|plume|html?)$/i;
  const MEDIA_EXT = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|ogg|mp3)$/i;
  const MAX_FILES = 20000, MAX_NOTE = 5 * 1024 * 1024, MAX_MEDIA = 50 * 1024 * 1024;
  const NOTION_ID = /[ _-]?[0-9a-f]{32}$/i;     // "Plan 1a2b…" (32 hex) at the end of Notion names
  const decoder = new TextDecoder('utf-8');

  // ------------------------------------------------------------------ names
  const base = p => p.slice(p.lastIndexOf('/') + 1);
  const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const stem = f => f.replace(/\.[^.]+$/, '');
  function cleanName(raw, fallback = 'Imported page') {
    let n = String(raw).replace(NOTION_ID, '').replace(/[^\p{L}\p{N}\p{M}_ .,()&'+-]+/gu, ' ').replace(/\.{2,}/g, '.').replace(/\s+/g, ' ').trim();
    n = n.replace(/^[^\p{L}\p{N}\p{M}_]+/u, '').slice(0, 90).replace(/[ .]+$/, '');
    if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(n)) n += ' page';
    return n || fallback;
  }
  const cleanFolder = parts => parts.map(p => cleanName(p, 'Folder')).slice(0, 8).join('/');
  function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

  // ------------------------------------------------------------------- zip
  // A .zip read in the browser: entries listed from the central directory, each one inflated when needed.
  async function unzip(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('This is not a .zip file.');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const out = [];
    for (let k = 0; k < count && out.length < MAX_FILES; k++) {
      if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw new Error('This .zip file is damaged.');
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
      const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
      const lofs = v.getUint32(p + 42, true), flags = v.getUint16(p + 8, true);
      const raw = bytes.subarray(p + 46, p + 46 + nlen);
      const name = (flags & 0x800) ? decoder.decode(raw) : new TextDecoder('utf-8').decode(raw);
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/') || name.startsWith('__MACOSX/') || base(name).startsWith('.')) continue;
      out.push({
        path: name.replace(/\\/g, '/'), size,
        async bytes() {
          if (size > MAX_MEDIA) throw new Error('too large');
          const start = lofs + 30 + v.getUint16(lofs + 26, true) + v.getUint16(lofs + 28, true);
          const body = bytes.subarray(start, start + csize);
          if (method === 0) return body;
          if (method !== 8) throw new Error('unsupported compression');
          const ds = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          const got = new Uint8Array(await new Response(ds).arrayBuffer());
          if (got.length !== size) throw new Error('damaged');
          return got;
        },
      });
    }
    return out;
  }

  /** Every file to look at, as { path, size, bytes() }: zips opened (a Notion export can hold zips too). */
  async function collect(files) {
    const out = [];
    for (const f of files) {
      const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
      if (/\.zip$/i.test(f.name)) {
        const top = stem(f.name);
        for (const e of await unzip(new Uint8Array(await f.arrayBuffer()))) {
          if (/\.zip$/i.test(e.path)) {
            for (const inner of await unzip(await e.bytes())) out.push({ ...inner, path: `${top}/${inner.path}` });
          } else out.push({ ...e, path: `${top}/${e.path}` });
        }
      } else out.push({ path: rel, size: f.size, bytes: async () => new Uint8Array(await f.arrayBuffer()), file: f });
      if (out.length > MAX_FILES) throw new Error(`That is more than ${MAX_FILES.toLocaleString()} files. Import it in parts.`);
    }
    // a folder or zip whose only content is one top folder ("Export-123/…"): that folder is the import's name
    return out;
  }

  // -------------------------------------------------------------- pictures
  /** Uploads by path, each once: returns the name it got in the library (or null). */
  function makeMedia(entries) {
    const byPath = new Map(), byName = new Map(), done = new Map();
    for (const e of entries) {
      if (!MEDIA_EXT.test(e.path)) continue;
      byPath.set(e.path.toLowerCase(), e);
      const k = base(e.path).toLowerCase();
      if (!byName.has(k)) byName.set(k, e);
    }
    /** `ref` as written in a note in folder `dir`: relative path, URL-encoded, or (Obsidian) just a file name. */
    function find(ref, dir) {
      ref = safeDecode(ref.split(/[?#]/)[0]).replace(/\\/g, '/').replace(/^\.\//, '');
      if (/^[a-z]+:/i.test(ref) || ref.startsWith('//')) return null;            // a web address: leave it
      const parts = [];
      for (const s of (ref.startsWith('/') ? ref.slice(1) : (dir ? dir + '/' : '') + ref).split('/')) {
        if (s === '..') parts.pop(); else if (s && s !== '.') parts.push(s);
      }
      return byPath.get(parts.join('/').toLowerCase()) || byName.get(base(ref).toLowerCase()) || null;
    }
    async function upload(e) {
      if (done.has(e)) return done.get(e);
      const job = (async () => {
        if (e.size > MAX_MEDIA) return null;
        const r = await (await P.api('POST', '/api/media', await e.bytes(), { 'X-Filename': encodeURIComponent(base(e.path)) })).json();
        return r.name;
      })().catch(() => null);
      done.set(e, job);
      return job;
    }
    return { find, upload, count: () => done.size };
  }

  // -------------------------------------------------------------- Markdown
  /** Obsidian / Notion Markdown -> Verso. [[links]] and pictures are kept aside while fromMarkdown runs. */
  async function markdown(md, dir, media, names) {
    const keep = [];
    const hold = s => `\uE000${keep.push(s) - 1}\uE001`;
    let tags = [];
    md = md.replace(/\r\n?/g, '\n');
    const fm = /^---\n([\s\S]*?)\n(?:---|\.\.\.)\n/.exec(md);
    if (fm) {        // front matter: tags (a list or "a, b"); title stays for fromMarkdown
      const t = /^tags:[ \t]*(.*)$/m.exec(fm[1]);
      if (t && t[1].trim()) tags = t[1].replace(/^\[|\]$/g, '').split(',');
      else if (t) for (const m of fm[1].slice(t.index + t[0].length).matchAll(/^\s*-\s*(.+)$/gm)) { if (!/^\s*-/.test(m[0])) break; tags.push(m[1]); }
      md = (/^title:.*$/m.exec(fm[1]) ? `---\n${/^title:.*$/m.exec(fm[1])[0]}\n---\n` : '') + md.slice(fm[0].length);
    }
    const fences = [];   // code stays as it is
    md = md.replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1\2[ \t]*$/gm, m => `\uE002${fences.push(m) - 1}\uE003`);
    const jobs = [];
    const later = f => { const at = keep.push('') - 1; jobs.push(f().then(s => { keep[at] = s; })); return `\uE000${at}\uE001`; };
    // ![[picture.png|300]] (Obsidian) and ![alt](path) / <img src>: upload, then the library's name
    md = md.replace(/!\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g, (all, ref) => {
      const e = media.find(ref, dir);
      if (e) return later(async () => { const n = await media.upload(e); return n ? `[image: ${n}]` : ''; });
      return hold(`[[${names(ref)}]]`);                    // ![[Another note]]: a link to it
    });
    md = md.replace(/!\[([^\]\n]*)\]\(\s*<?([^)>\n]+?)>?(?:\s+["'][^"'\n]*["'])?\s*\)/g, (all, alt, ref) => {
      const e = media.find(ref.trim(), dir);
      if (!e) return all;
      return later(async () => { const n = await media.upload(e); return n ? `[image: ${n}${alt.trim() ? ' | ' + alt.replace(/[|\]]/g, ' ').trim() : ''}]` : alt; });
    });
    // [[Note#Heading|text]] (Obsidian) -> [[Note|text]]
    md = md.replace(/\[\[([^\]\n|#]*)(?:#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g, (all, ref, text) => {
      const n = names(ref.trim());
      return hold(text && text.trim() !== n ? `[[${n}|${text.replace(/[|\]]/g, ' ').trim()}]]` : `[[${n}]]`);
    });
    // [text](Other%20page%201a2b….md) (Notion, and Markdown links between files) -> [[Other page|text]]
    md = md.replace(/(?<!!)\[([^\]\n]*)\]\(\s*<?([^)>\n]+?\.md)>?\s*\)/gi, (all, text, ref) => {
      if (/^[a-z]+:/i.test(ref)) return all;
      const n = names(stem(base(safeDecode(ref))));
      const t = text.replace(/[|\]]/g, ' ').trim();
      return hold(t && t !== n ? `[[${n}|${t}]]` : `[[${n}]]`);
    });
    // a Notion database linked from its page: [Tasks](Tasks%20abc.csv)
    md = md.replace(/(?<!!)\[([^\]\n]*)\]\(\s*<?([^)>\n]+?\.csv)>?\s*\)/gi, (all, text, ref) => hold(`[[${names(stem(base(safeDecode(ref))))}|${text.replace(/[|\]]/g, ' ').trim() || 'table'}]]`));
    md = md.replace(/\uE002(\d+)\uE003/g, (_, k) => fences[k]);
    await Promise.all(jobs);
    let text = Verso.fromMarkdown(md).replace(/\uE000(\d+)\uE001/g, (_, k) => keep[k]);
    tags = tags.map(t => t.trim().replace(/^["'#]|["']$/g, '').trim()).filter(Boolean);
    if (tags.length) text = addTags(text, tags);
    return text;
  }
  function addTags(text, tags) {
    const line = `tags: ${[...new Set(tags)].join(', ')}`;
    const m = /^title:.*\n/.exec(text);
    return m ? text.slice(0, m[0].length) + line + '\n' + text.slice(m[0].length) : line + '\n\n' + text;
  }

  /** A Notion database (.csv) -> a page with a table. */
  function csvTable(csv, title) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < csv.length; i++) {
      const c = csv[i];
      if (q) { if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
      if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && csv[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const clean = s => s.replace(/^﻿/, '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim() || ' ';
    const body = rows.filter(r => r.some(x => x.trim())).slice(0, 5000).map(r => '  ' + r.map(clean).join(' | '));
    return `title: ${title}\n\n` + (body.length ? `table: ${title}\n${body.join('\n')}\n` : 'This table was empty.\n');
  }

  // -------------------------------------------------------------- Evernote
  // An .enex file: <note><title/><content>ENML</content><tag/>…<resource><data base64/><mime/></resource></note>.
  // A picture in a note is <en-media hash="md5 of the file">, so the pictures are matched by their MD5.
  function md5(bytes) {
    const K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
    const n = bytes.length, words = new Uint32Array((((n + 8) >>> 6) + 1) * 16);
    for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
    words[n >> 2] |= 0x80 << ((n % 4) * 8);
    words[words.length - 2] = (n * 8) >>> 0; words[words.length - 1] = Math.floor(n / 0x20000000);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let o = 0; o < words.length; o += 16) {
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; } else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; } else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        const t = d; d = c; c = b;
        const x = (a + f + K[i] + words[o + g]) >>> 0, s = S[(i >> 4) * 4 + (i % 4)];
        b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0; a = t;
      }
      a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
    }
    return [a0, b0, c0, d0].map(w => [0, 8, 16, 24].map(s => ((w >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
  }
  const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg',
    'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3' };
  function b64(s) {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  /** Notes of one .enex file: [{ title, tags, html, media: Map(md5 -> { name, bytes }) }] */
  function enexNotes(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('This .enex file could not be read.');
    return [...doc.getElementsByTagName('note')].map(note => {
      const kid = t => note.getElementsByTagName(t)[0]?.textContent || '';
      const media = new Map();
      for (const r of note.getElementsByTagName('resource')) {
        const mime = r.getElementsByTagName('mime')[0]?.textContent.trim().toLowerCase() || '';
        const data = r.getElementsByTagName('data')[0]?.textContent;
        if (!data || !MIME_EXT[mime]) continue;
        const bytes = b64(data);
        const fname = r.getElementsByTagName('file-name')[0]?.textContent || 'picture';
        media.set(md5(bytes), { name: stem(fname) + MIME_EXT[mime], bytes });
      }
      return { title: kid('title'), html: kid('content'), media, tags: [...note.getElementsByTagName('tag')].map(t => t.textContent) };
    });
  }
  async function enexText(n) {
    // ENML writes <en-todo/> and <en-media .../> self-closed; an HTML parser would let them swallow what follows
    const html = n.html.replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/gi, '').replace(/<(en-[a-z]+)\b([^>]*?)\/>/gi, '<$1$2></$1>');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const pics = [];
    for (const m of [...doc.querySelectorAll('en-media')]) {
      const res = n.media.get((m.getAttribute('hash') || '').toLowerCase());
      let name = null;
      if (res) {
        try { name = (await (await P.api('POST', '/api/media', res.bytes, { 'X-Filename': encodeURIComponent(res.name) })).json()).name; } catch { name = null; }
      }
      // the converter keeps only web pictures (a paste rule), so an uploaded one goes through as a numbered marker
      if (name) { const p = doc.createElement('p'); p.textContent = `\uE012${pics.push(name) - 1}\uE013`; m.replaceWith(p); } else m.remove();
    }
    // tick boxes go through the converter as markers (it would escape a typed "[x]"), then become Verso to-dos
    for (const t of [...doc.querySelectorAll('en-todo')]) t.replaceWith(t.getAttribute('checked') === 'true' ? '\uE010' : '\uE011');
    for (const x of [...doc.querySelectorAll('en-crypt')]) x.replaceWith('(encrypted text, not imported)');
    const body = doc.querySelector('en-note') || doc.body;
    let text = VersoConvert.htmlToVerso(body.innerHTML).replace(/\uE010[ \t]*/g, '[x] ').replace(/\uE011[ \t]*/g, '[ ] ')
      .replace(/[ \t]*\uE012(\d+)\uE013[ \t]*/g, (_, i) => `\nimage: ${pics[+i]}\n`).replace(/\n{3,}/g, '\n\n');
    text = `title: ${n.title.replace(/\s+/g, ' ').trim() || 'Untitled note'}\n\n` + text + '\n';
    return n.tags.length ? addTags(text, n.tags) : text;
  }

  // ---------------------------------------------------------------- import
  const progress = msg => { const s = $('importStatus'); if (s) s.textContent = msg; };

  async function files(list) {
    list = [...list];
    if (!list.length) return;
    await P.save?.();
    progress('Reading…');
    let entries;
    try { entries = await collect(list); } catch (e) { progress(''); P.toast(e.message, 6000); return; }
    const notes = entries.filter(e => NOTE_EXT.test(e.path) || /\.(csv|enex)$/i.test(e.path));
    if (!notes.length) { progress(''); P.toast('Nothing to import there: no .md, .txt, .verso, .html, .csv or .enex files.', 6000); return; }
    const media = makeMedia(entries);

    // Folders: the paths as they are, with one top folder for a folder or .zip import ("My vault/Work").
    // Loose files (picked one by one) go to the top level, as before.
    const taken = new Set(P.state.docs.map(d => d.name.toLowerCase()));
    const plan = new Map();                    // entry -> page name
    const nameOf = new Map();                  // lower-case original name -> page name (for [[links]])
    const unique = n => { let k = 1, out = n; while (taken.has(out.toLowerCase())) out = `${n.slice(0, 85)} (${++k})`; taken.add(out.toLowerCase()); return out; };
    for (const e of notes) {
      if (/\.enex$/i.test(e.path)) continue;
      const name = unique(cleanName(stem(base(e.path))));
      plan.set(e, name);
      for (const k of [stem(base(e.path)), stem(base(e.path)).replace(NOTION_ID, '').trim(), cleanName(stem(base(e.path)))]) {
        if (!nameOf.has(k.toLowerCase())) nameOf.set(k.toLowerCase(), name);
      }
    }
    const names = ref => nameOf.get(ref.toLowerCase()) || nameOf.get(ref.replace(NOTION_ID, '').trim().toLowerCase()) || cleanName(ref);
    const folderOf = e => {
      const parts = dirOf(e.path).split('/').filter(Boolean).map(p => p.replace(NOTION_ID, '').trim());
      return parts.length ? cleanFolder(parts) : '';
    };

    const made = [], failed = [], byFolder = new Map();
    let k = 0;
    const put = async (name, text, folder) => {
      await P.api('PUT', '/api/docs/' + encodeURIComponent(name), text, { 'X-Base-Version': '0' });
      made.push(name);
      P.state.docs.push({ name, modified: Date.now() / 1000, group: folder });
      if (folder) { if (!byFolder.has(folder)) byFolder.set(folder, []); byFolder.get(folder).push(name); }
    };
    for (const e of notes) {
      progress(`Importing ${++k} of ${notes.length}…`);
      try {
        if (e.size > (/\.enex$/i.test(e.path) ? 200 * 1024 * 1024 : MAX_NOTE)) throw new Error('too large');
        const raw = decoder.decode(await e.bytes());
        if (/\.enex$/i.test(e.path)) {
          const folder = cleanFolder([cleanName(stem(base(e.path)), 'Evernote')]);
          for (const n of enexNotes(raw)) await put(unique(cleanName(n.title, 'Untitled note')), await enexText(n), folder);
          continue;
        }
        const name = plan.get(e), dir = dirOf(e.path), folder = folderOf(e);
        let text;
        if (/\.(verso|plume|txt)$/i.test(e.path)) text = raw;
        else if (/\.html?$/i.test(e.path)) text = `title: ${name}\n\n` + VersoConvert.htmlToVerso(raw) + '\n';
        else if (/\.csv$/i.test(e.path)) text = csvTable(raw, name);
        else text = await markdown(raw, dir, media, names);
        await put(name, text, folder);
      } catch (err) { failed.push(`${base(e.path)} (${err.message})`); }
    }
    for (const [folder, list] of byFolder) {
      try { await P.jpost('/api/move', { names: list, group: folder }); } catch (err) { failed.push(`folder ${folder} (${err.message})`); }
    }
    progress('');
    if (P.closeModal) P.closeModal('importModal');
    await P.loadList();
    if (made.length) await P.openDoc(made[0]);
    const pics = media.count();
    const msg = made.length ? `Imported ${made.length === 1 ? `“${made[0]}”` : `${made.length} pages`}${pics ? ` and ${pics} picture${pics === 1 ? '' : 's'}` : ''}` : 'Nothing was imported';
    P.toast(failed.length ? `${msg}. Not imported: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}` : msg, failed.length ? 9000 : 4500);
  }

  // ------------------------------------------------------------ the window
  $('importFiles')?.addEventListener('click', () => $('importInput').click());
  $('importFolder')?.addEventListener('click', () => $('importDirInput').click());
  $('importInput')?.addEventListener('change', e => { files(e.target.files); e.target.value = ''; });
  $('importDirInput')?.addEventListener('change', e => { files(e.target.files); e.target.value = ''; });
  const open = () => { progress(''); P.openModal('importModal'); };
  $('importBtn')?.addEventListener('click', open);
  window.VersoImport = { files, open, cleanName, markdown, csvTable, enexNotes, md5 };
})();
