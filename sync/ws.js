'use strict';
/*
 * A small WebSocket (RFC 6455) for Verso sync: the relay's server side and the apps' client side.
 * WebSocket because the relay sits behind Cloudflare, which passes WebSockets on port 443.
 * No extensions (no compression), messages up to `maxMessage` bytes, pings keep idle links open
 * (Cloudflare drops a quiet WebSocket after 100 s).
 */
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { Duplex } = require('stream');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const accept = key => crypto.createHash('sha1').update(key + GUID).digest('base64');

class WebSocket extends EventEmitter {
  constructor(socket, { client, maxMessage = 1 << 20, pingMs = 30000, head } = {}) {
    super();
    this.socket = socket; this.client = client; this.maxMessage = maxMessage;
    this.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this.parts = []; this.partLen = 0; this.opcode = 0;
    this.open = true; this.alive = true;
    socket.setNoDelay && socket.setNoDelay(true);
    socket.on('data', d => { this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d; this.parse(); });
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    socket.on('drain', () => this.emit('drain'));
    if (pingMs) {
      this.timer = setInterval(() => {
        if (!this.alive) return this.destroy();
        this.alive = false;
        this.frame(0x9, Buffer.alloc(0));
      }, pingMs);
      this.timer.unref && this.timer.unref();
    }
    if (this.buf.length) setImmediate(() => this.parse());
  }

  parse() {
    while (this.open) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, at = 2;
      if (b[0] & 0x70) return this.fail(1002);                 // no extensions were agreed
      if (masked !== (this.client ? 0 : 0x80)) return this.fail(1002);   // clients mask, servers don't
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); at = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        if (b.readUInt32BE(2) !== 0) return this.fail(1009);
        len = b.readUInt32BE(6); at = 10;
      }
      if (len > this.maxMessage) return this.fail(1009);
      const need = at + (masked ? 4 : 0) + len;
      if (b.length < need) return;
      let data = b.subarray(at + (masked ? 4 : 0), need);
      if (masked) {
        const mask = b.subarray(at, at + 4);
        data = Buffer.from(data);
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      }
      this.buf = b.subarray(need);
      this.alive = true;
      if (op >= 0x8) {                                           // control frames
        if (!fin || len > 125) return this.fail(1002);
        if (op === 0x8) { this.frame(0x8, data.subarray(0, 2)); return this.finish(); }
        if (op === 0x9) this.frame(0xa, data);
        continue;
      }
      if (op !== 0) { if (this.parts.length) return this.fail(1002); this.opcode = op; }
      else if (!this.parts.length) return this.fail(1002);
      if (this.opcode !== 1 && this.opcode !== 2) return this.fail(1003);
      this.partLen += data.length;
      if (this.partLen > this.maxMessage) return this.fail(1009);
      this.parts.push(data);
      if (!fin) continue;
      const msg = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
      this.parts = []; this.partLen = 0;
      if (this.opcode === 1) this.emit('message', msg.toString('utf8'), false);
      else this.emit('message', msg, true);
    }
  }

  frame(op, data) {
    if (!this.open || this.socket.destroyed) return false;
    const n = data.length;
    const head = Buffer.alloc(2 + (n < 126 ? 0 : n < 65536 ? 2 : 8) + (this.client ? 4 : 0));
    head[0] = 0x80 | op;
    let at = 2;
    if (n < 126) head[1] = n;
    else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); at = 4; }
    else { head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(n, 6); at = 10; }
    if (this.client) {
      head[1] |= 0x80;
      const mask = crypto.randomBytes(4);
      mask.copy(head, at);
      const out = Buffer.from(data);
      for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
      data = out;
    }
    this.socket.write(head);
    return this.socket.write(data);
  }

  /** Send a string (text message) or Buffer (binary). Returns false when the socket is backed up. */
  send(data) {
    return typeof data === 'string' ? this.frame(0x1, Buffer.from(data, 'utf8')) : this.frame(0x2, data);
  }
  sendJson(obj) { return this.send(JSON.stringify(obj)); }

  close(code = 1000) {
    if (!this.open) return;
    const b = Buffer.alloc(2); b.writeUInt16BE(code);
    this.frame(0x8, b);
    this.finish();
    this.socket.end();
  }
  fail(code) { this.close(code); }
  destroy() { this.finish(); this.socket.destroy(); }
  finish() {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.timer);
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 2000).unref();
    this.emit('close');
  }
  get bufferedAmount() { return this.socket.writableLength || 0; }
}

/** Accept an HTTP upgrade request (http.Server 'upgrade'). Returns the WebSocket, or null after refusing. */
function acceptUpgrade(req, socket, head, opts = {}) {
  const key = req.headers['sec-websocket-key'];
  if (req.method !== 'GET' || !/websocket/i.test(req.headers.upgrade || '') || !key
      || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept(key)}\r\n\r\n`);
  return new WebSocket(socket, { ...opts, client: false, head });
}

/** Open a WebSocket to ws:// or wss:// `url`. Resolves to the WebSocket. */
function connect(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const key = crypto.randomBytes(16).toString('base64');
    const mod = u.protocol === 'wss:' ? https : u.protocol === 'ws:' ? http : null;
    if (!mod) return reject(new Error('relay address must start with wss:// (or ws:// for testing)'));
    const req = mod.request({
      hostname: u.hostname, port: u.port || (mod === https ? 443 : 80), path: u.pathname + u.search,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
        'User-Agent': 'Verso-sync', ...(opts.headers || {}) },
      timeout: opts.timeoutMs || 15000,
    });
    req.on('upgrade', (res, socket, head) => {
      if (res.headers['sec-websocket-accept'] !== accept(key)) { socket.destroy(); return reject(new Error('relay answered wrongly')); }
      socket.setTimeout(0);
      resolve(new WebSocket(socket, { ...opts, client: true, head }));
    });
    req.on('response', res => { res.resume(); reject(new Error(`relay refused (HTTP ${res.statusCode})`)); });
    req.on('timeout', () => req.destroy(new Error('relay did not answer')));
    req.on('error', reject);
    req.end();
  });
}

/** A byte stream over a WebSocket's binary messages (TLS runs on top of this between two devices). */
function stream(ws, chunk = 64 * 1024) {
  const d = new Duplex({
    read() {},
    write(data, _enc, done) {
      let ok = true;
      for (let i = 0; i < data.length; i += chunk) ok = ws.send(data.subarray(i, i + chunk)) && ok;
      if (ok) done(); else ws.once('drain', () => done());
    },
    final(done) { ws.close(); done(); },
    destroy(err, done) { ws.destroy(); done(err); },
  });
  ws.on('message', (m, binary) => { if (binary) d.push(m); else d.destroy(new Error('unexpected text')); });
  ws.on('close', () => { d.push(null); d.destroy(); });
  return d;
}

module.exports = { WebSocket, acceptUpgrade, connect, stream };
