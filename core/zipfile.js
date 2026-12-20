'use strict';
/*
 * Backups as files on disk, so a library with many pictures never has to fit in memory:
 *   writeZip(file, entries)   entries: [{ name, file?: path, data?: Buffer|string, date?, compress? }]
 *                             -> streams a .zip into `file`, one entry at a time.
 *   readZip(file, opts)       -> [{ name, size, read() }] from the central directory; read() gives that
 *                             entry's bytes (checked against its size and CRC). opts: maxTotal, maxFile.
 * The same format as static/zip.js (no zip64, so at most 65,535 files and 4 GB), the same zip-bomb checks.
 */
const fs = require('fs');
const zlib = require('zlib');
const { crc32 } = require('./paths').zip();

const LIMIT = 0xFFFFFFFF;

function dosTime(d) {
  d = d || new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return [time, day];
}

function writeZip(file, entries) {
  const fd = fs.openSync(file, 'w', 0o600);
  const central = [];
  let offset = 0;
  const put = b => { fs.writeSync(fd, b); offset += b.length; };
  try {
    if (entries.length > 0xFFFF) throw new Error('too large');
    for (const e of entries) {
      const name = Buffer.from(e.name, 'utf8');
      const raw = e.file != null ? fs.readFileSync(e.file) : Buffer.from(e.data);
      const crc = crc32(raw);
      let body = raw, method = 0;
      if (e.compress !== false && raw.length > 64) {
        const z = zlib.deflateRawSync(raw);
        if (z.length < raw.length) { body = z; method = 8; }
      }
      if (offset + 30 + name.length + body.length > LIMIT) throw new Error('too large');
      const [time, day] = dosTime(e.date);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(method, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(day, 12);
      local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(name.length, 26);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(method, 10); c.writeUInt16LE(time, 12); c.writeUInt16LE(day, 14);
      c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(raw.length, 24);
      c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
      central.push(c, name);
      put(local); put(name); put(body);
    }
    const cdStart = offset, cdSize = central.reduce((n, b) => n + b.length, 0);
    if (cdStart + cdSize + 22 > LIMIT) throw new Error('too large');
    for (const b of central) put(b);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(cdStart, 16);
    put(end);
  } finally { fs.closeSync(fd); }
  return offset;
}

function readZip(file, opts = {}) {
  const maxTotal = opts.maxTotal ?? 4 * 1024 ** 3, maxFile = opts.maxFile ?? 1024 ** 3;
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const at = (pos, len) => {
    const b = Buffer.alloc(len);
    const n = fs.readSync(fd, b, 0, len, pos);
    if (n !== len) throw new Error('broken zip file');
    return b;
  };
  try {
    const tail = Math.min(size, 22 + 65535);
    if (size < 22) throw new Error('not a zip file');
    const t = at(size - tail, tail);
    let eocd = -1;
    for (let i = t.length - 22; i >= 0; i--) if (t.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip file');
    const count = t.readUInt16LE(eocd + 10), cdSize = t.readUInt32LE(eocd + 12), cdAt = t.readUInt32LE(eocd + 16);
    if (cdAt + cdSize > size) throw new Error('broken zip file');
    const cd = at(cdAt, cdSize);
    const out = [];
    let p = 0, total = 0;
    for (let k = 0; k < count; k++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('broken zip file');
      const method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
      const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const lofs = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nlen).toString('utf8');
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue;
      total += usize;
      if (usize > maxFile || total > maxTotal) throw new Error('too large');
      if (method !== 0 && method !== 8) throw new Error('unsupported zip compression');
      out.push({
        name, size: usize,
        read() {
          const h = at(lofs, 30);
          if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('broken zip file');
          const body = at(lofs + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), csize);
          const data = method === 0 ? body : zlib.inflateRawSync(body, { maxOutputLength: Math.max(usize, 1) });
          if (data.length !== usize || crc32(data) !== crc) throw new Error('broken zip file: ' + name);
          return data;
        },
      });
    }
    out.close = () => fs.closeSync(fd);
    return out;
  } catch (e) { fs.closeSync(fd); throw e; }
}

module.exports = { writeZip, readZip };
