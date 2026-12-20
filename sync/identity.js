'use strict';
/*
 * Device identity for Verso sync.
 *
 * Every library gets one Ed25519 key pair (sync/device.key, mode 600) and a self-signed certificate
 * made from it (sync/device.crt). The device ID is the SHA-256 of the public key, written in
 * Crockford base32: whoever holds the private key is that device, and nobody else can be.
 * Paired devices pin each other's ID, so the relay in the middle can never pose as either of them.
 *
 * Node has no API for making certificates, so certificate() writes the few DER fields TLS needs by
 * hand. Only the encoding is hand-made: keys, signatures and TLS itself are Node's (OpenSSL).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford: no I, L, O, U

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Typed codes forgive case, spaces, dashes and the letters people mix up with digits. */
function cleanCode(s) {
  return String(s || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

function randomCode(chars) {
  let out = '';
  const bytes = crypto.randomBytes(chars);
  for (const b of bytes) out += B32[b & 31];
  return out;
}

const SPKI = { type: 'spki', format: 'der' };

/** Device ID of a public key (KeyObject or SPKI DER): 52 base32 characters. */
function deviceId(pub) {
  const der = Buffer.isBuffer(pub) ? pub : pub.export(SPKI);
  return base32(crypto.createHash('sha256').update(der).digest());
}

const ID_RE = /^[0-9A-HJKMNP-TV-Z]{52}$/;
const isDeviceId = s => typeof s === 'string' && ID_RE.test(s);

/** "ABCD-EFGH-..." for people to read and compare; deviceId() is what the code uses. */
const showId = id => id.match(/.{1,4}/g).join('-');

// ------------------------------------------------------------------- DER, just enough for one certificate
function der(tag, body) {
  const n = body.length;
  const len = n < 0x80 ? Buffer.from([n])
    : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...items) => der(0x30, Buffer.concat(items));
const OID_ED25519 = Buffer.from('06032b6570', 'hex');
const OID_CN = Buffer.from('0603550403', 'hex');

function certificate(privateKey, publicKey) {
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;                       // a positive INTEGER
  serial[0] |= 0x01;                       // and no leading zero byte
  const name = seq(der(0x31, seq(OID_CN, der(0x0c, Buffer.from('verso device')))));
  const validity = seq(der(0x17, Buffer.from('200101000000Z')), der(0x18, Buffer.from('99991231235959Z')));
  const alg = seq(OID_ED25519);
  const tbs = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), alg, name, validity, name,
    publicKey.export(SPKI));
  const sig = crypto.sign(null, tbs, privateKey);
  const certDer = seq(tbs, alg, der(0x03, Buffer.concat([Buffer.from([0]), sig])));
  return `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** This library's identity, made on first use: { id, key (PEM), cert (PEM), privateKey, publicKey }. */
function loadIdentity(dir) {
  const keyFile = path.join(dir, 'device.key'), certFile = path.join(dir, 'device.crt');
  let keyPem;
  try { keyPem = fs.readFileSync(keyFile, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const tmp = keyFile + '.tmp';
    fs.writeFileSync(tmp, keyPem, { mode: 0o600 });
    fs.renameSync(tmp, keyFile);
  }
  const privateKey = crypto.createPrivateKey(keyPem);
  const publicKey = crypto.createPublicKey(privateKey);
  let certPem = null;
  try {
    certPem = fs.readFileSync(certFile, 'utf8');
    if (deviceId(new crypto.X509Certificate(certPem).publicKey) !== deviceId(publicKey)) certPem = null;
  } catch { certPem = null; }
  if (!certPem) {
    certPem = certificate(privateKey, publicKey);
    fs.writeFileSync(certFile, certPem, { mode: 0o600 });
  }
  return { id: deviceId(publicKey), key: keyPem, cert: certPem, privateKey, publicKey };
}

/** Device ID of the other end of a TLS connection (from its certificate), or null. */
function peerId(tlsSocket) {
  const c = tlsSocket.getPeerX509Certificate && tlsSocket.getPeerX509Certificate();
  if (!c) return null;
  try { return deviceId(c.publicKey); } catch { return null; }
}

module.exports = { base32, cleanCode, randomCode, deviceId, isDeviceId, showId, certificate, loadIdentity, peerId, B32 };
