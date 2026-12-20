'use strict';
// One side of a pairing for sync-tls.test.js. Run by plain Node (web app) or by Electron as Node (desktop).
// argv: role (server|client) [port]. Prints JSON lines: {port} when listening, then {me, them} or {error}.
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const I = require('../../sync/identity');
const { secure, pair } = require('../../sync/peer');

const [role, port] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verso-tls-'));
const me = I.loadIdentity(dir);
const say = o => process.stdout.write(JSON.stringify(o) + '\n');
const done = (o, code) => { say(o); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(code), 50); };

async function run(sock) {
  const t = await secure(sock, role, me, null, 8000);
  const them = await pair(t, role, 'SECRETSECRET14', role, 8000);
  done({ me: me.id, them: them.id }, 0);
}
const fail = e => done({ error: e.message }, 1);
if (role === 'server') {
  const srv = net.createServer(s => { srv.close(); run(s).catch(fail); });
  srv.listen(0, '127.0.0.1', () => say({ port: srv.address().port }));
} else {
  const s = net.connect(Number(port), '127.0.0.1', () => run(s).catch(fail));
  s.on('error', fail);
}
setTimeout(() => fail(new Error('timed out')), 15000).unref();
