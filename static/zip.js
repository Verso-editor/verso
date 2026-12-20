/*
 * Verso zip - a small .zip writer and reader, for Word (.docx) export in the editor and for library
 * Word exports (core/zipfile.js writes and reads backups on disk). Runs in the browser (window.VersoZip) and in Node.
 *
 *   VersoZip.zip([{ name, data, date }], { deflate })   -> Uint8Array (a .zip file)
 *       data: Uint8Array or string (UTF-8). deflate(bytes) -> raw-deflated bytes, optional: without it
 *       every file is stored as it is (valid for .docx too).
 *   VersoZip.unzip(bytes, { inflate, maxTotal, maxFile }) -> [{ name, data: Uint8Array }]
 *       inflate(bytes, size) -> raw-inflated bytes, needed for deflated entries (Node: zlib.inflateRawSync).
 *       Sizes are checked against what the archive says AND what comes out (zip bombs).
 * No zip64, no encryption: backups bigger than 4 GB are not a goal here.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VersoZip = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CRC = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC[n] = c >>> 0;
  }
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const utf8 = s => new TextEncoder().encode(s);
  const bytesOf = d => (typeof d === 'string' ? utf8(d) : d instanceof Uint8Array ? d : new Uint8Array(d));

  function dosTime(date) {
    const d = date || new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const day = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return [time, day];
  }

  function zip(entries, opts = {}) {
    const parts = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const name = utf8(e.name), raw = bytesOf(e.data), crc = crc32(raw);
      let body = raw, method = 0;
      if (opts.deflate && e.compress !== false && raw.length > 64) {
        const z = bytesOf(opts.deflate(raw));
        if (z.length < raw.length) { body = z; method = 8; }
      }
      if (raw.length > 0xFFFFFFFF || offset > 0xFFFFFFFF) throw new Error('too large');
      const [time, day] = dosTime(e.date);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);  // UTF-8 names
      local.setUint16(8, method, true); local.setUint16(10, time, true); local.setUint16(12, day, true);
      local.setUint32(14, crc, true); local.setUint32(18, body.length, true); local.setUint32(22, raw.length, true);
      local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, body);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(10, method, true); c.setUint16(12, time, true); c.setUint16(14, day, true);
      c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, raw.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const cdSize = central.reduce((n, p) => n + p.length, 0);
    // No zip64 here: past 65,535 files or 4 GB the counts and offsets would wrap and the .zip would be broken.
    if (entries.length > 0xFFFF || offset + cdSize > 0xFFFFFFFF) throw new Error('too large');
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) { out.set(p, at); at += p.length; }
    return out;
  }

  function unzip(input, opts = {}) {
    const buf = bytesOf(input), v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const maxTotal = opts.maxTotal ?? 8 * 1024 ** 3, maxFile = opts.maxFile ?? 1024 ** 3;
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
      if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true), total = 0;
    const out = [], dec = new TextDecoder('utf-8');
    for (let k = 0; k < count; k++) {
      if (p + 46 > buf.length || v.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip file');
      const method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
      const csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
      const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
      const lofs = v.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue;
      total += size;
      if (size > maxFile || total > maxTotal) throw new Error('too large');
      if (lofs + 30 > buf.length || v.getUint32(lofs, true) !== 0x04034b50) throw new Error('broken zip file');
      const start = lofs + 30 + v.getUint16(lofs + 26, true) + v.getUint16(lofs + 28, true);
      const body = buf.subarray(start, start + csize);
      if (body.length !== csize) throw new Error('broken zip file');
      let data;
      if (method === 0) data = body;
      else if (method === 8 && opts.inflate) data = bytesOf(opts.inflate(body, size));
      else throw new Error('unsupported zip compression');
      if (data.length !== size || crc32(data) !== crc) throw new Error('broken zip file: ' + name);
      out.push({ name, data });
    }
    return out;
  }

  return { zip, unzip, crc32 };
});
