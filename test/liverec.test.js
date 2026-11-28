import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { openDb } from '../src/db.js';
import { makeVault, hashPassword } from '../src/crypto.js';
import { createApp } from '../src/server.js';
import { RelayManager } from '../src/relay.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';

function masked(payload) {
  const body = Buffer.from(payload); const mask = crypto.randomBytes(4);
  const head = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : (() => { const h = Buffer.alloc(4); h[0] = 0x81; h[1] = 0x80 | 126; h.writeUInt16BE(body.length, 2); return h; })();
  const m = Buffer.from(body); for (let i = 0; i < m.length; i++) m[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, m]);
}
const spawned = [];
function fakeSpawn(_bin, args) {
  const out = args.at(-1); const p = new EventEmitter(); const chunks = [];
  p.stdin = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); }, final(cb) { fs.writeFileSync(out, Buffer.concat(chunks)); cb(); setImmediate(() => p.emit('close', 0)); } });
  p.kill = () => {}; spawned.push(args); return p;
}
async function boot() {
  const store = openDb(':memory:');
  const vault = makeVault('s'.repeat(20));
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: hashPassword('pass12345') });
  const other = store.createUser({ email: 'b@x.com', name: 'B', passwordHash: hashPassword('pass12345') });
  const cfg = { mediamtxApi: 'http://m', mediamtxRtmp: 'rtmp://m', publicRtmpUrl: 'rtmp://r', ffmpegBin: 'ffmpeg', pollMs: 1000, backoffBaseMs: 20, backoffMaxMs: 80, stableMs: 30, maxDestinationsPerUser: 5, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'vs-rec-')), diskReserveBytes: 0, userQuotaBytes: 1e12, recordingMaxHours: 1 };
  const relay = new RelayManager({ store, vault, cfg, internalToken: 'T', log: { error() {}, warn() {}, info() {} }, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) }), spawn() { throw new Error('x'); } });
  const server = createApp({ cfg, store, relay, internalToken: 'T', processor: {}, player: {}, spawn: fakeSpawn, log: { error() {}, warn() {}, info() {} } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); server.unref();
  return { store, uid, other, server, port: server.address().port, cookie: (id) => `sid=${store.createSession(id, 3600000)}` };
}
const all = [];
function ws(t, path, { cookie, origin = `http://127.0.0.1:${t.port}` } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ port: t.port, host: '127.0.0.1', path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) } });
    req.on('upgrade', (res, socket, head) => {
      const msgs = []; let buf = Buffer.alloc(0);
      const onData = (c) => { buf = Buffer.concat([buf, c]); while (buf.length >= 2) { const op = buf[0] & 15; let len = buf[1] & 127; let off = 2; if (len === 126) { len = buf.readUInt16BE(2); off = 4; } if (buf.length < off + len) break; if (op === 1) msgs.push(JSON.parse(buf.subarray(off, off + len))); buf = buf.subarray(off + len); } };
      socket.on('data', onData); if (head?.length) onData(head);
      socket.on('error', () => {}); all.push(socket);
      resolve({ status: 101, socket, msgs, send: (o) => socket.write(masked(JSON.stringify(o))) });
    });
    req.on('response', (res) => { resolve({ status: res.statusCode }); res.resume(); });
    req.on('error', () => resolve({ status: 0 }));
    req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


function binFrame(buf) {
  const mask = crypto.randomBytes(4); const h = Buffer.alloc(10); h[0] = 0x82; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(buf.length), 2);
  const m = Buffer.from(buf); for (let i = 0; i < m.length; i++) m[i] ^= mask[i & 3];
  return Buffer.concat([h, mask, m]);
}
const api = (t, method, p, { cookie, body } = {}) => fetch(`http://127.0.0.1:${t.port}${p}`, { method, headers: { 'x-requested-with': 'vivid', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });

test('server-side recording: chunks are saved and listed under Recordings', async () => {
  const t = await boot(); const c = t.cookie(t.uid);
  assert.equal((await ws(t, '/api/record/ws')).status, 401);
  assert.equal((await ws(t, '/api/record/ws', { cookie: c, origin: 'https://evil.example' })).status, 403);
  const r = await ws(t, '/api/record/ws', { cookie: c }); assert.equal(r.status, 101);
  r.send({ type: 'start', title: 'Staff call' }); await sleep(40);
  assert.equal(r.msgs[0].type, 'ready');
  assert.deepEqual(spawned.at(-1).slice(-6, -1), ['-c', 'copy', '-f', 'matroska', '-y']);
  r.socket.write(binFrame(Buffer.alloc(150 * 1024, 7))); r.socket.write(binFrame(Buffer.alloc(50 * 1024, 9)));
  await sleep(40); r.send({ type: 'stop' }); await sleep(120);
  assert.equal(r.msgs.at(-1).type, 'saved'); assert.equal(r.msgs.at(-1).size, 200 * 1024);
  const list = (await (await api(t, 'GET', '/api/recordings', { cookie: c })).json()).recordings;
  assert.equal(list.length, 1); assert.equal(list[0].status, 'done'); assert.match(list[0].title, /^Staff call /);

  // a tab that just disappears still keeps what arrived; a tiny recording is dropped
  const r2 = await ws(t, '/api/record/ws', { cookie: c }); r2.send({ type: 'start' }); await sleep(40);
  r2.socket.write(binFrame(Buffer.alloc(300 * 1024, 1))); await sleep(40); r2.socket.destroy(); await sleep(120);
  const r3 = await ws(t, '/api/record/ws', { cookie: c }); r3.send({ type: 'start' }); await sleep(40); r3.send({ type: 'stop' }); await sleep(120);
  assert.equal((await (await api(t, 'GET', '/api/recordings', { cookie: c })).json()).recordings.length, 2);
  for (const s of all) s.destroy();
});

test('view-only team member can look but not change or go live', async () => {
  const t = await boot();
  t.store.updateUser(t.uid, { role: 'admin' });
  const admin = t.cookie(t.uid);
  assert.equal((await api(t, 'PATCH', `/api/users/${t.uid}`, { cookie: admin, body: { readonly: true } })).status, 400);
  assert.equal((await api(t, 'PATCH', `/api/users/${t.other}`, { cookie: admin, body: { readonly: true } })).status, 200);
  const v = t.cookie(t.other);
  assert.equal((await (await api(t, 'GET', '/api/me', { cookie: v })).json()).user.readonly, true);
  assert.equal((await api(t, 'GET', '/api/status', { cookie: v })).status, 200);
  assert.equal((await api(t, 'POST', '/api/meetings', { cookie: v, body: { title: 'x' } })).status, 403);
  assert.equal((await api(t, 'POST', '/api/events', { cookie: v, body: { title: 'x', start_at: Date.now() + 1e6 } })).status, 403);
  assert.equal((await ws(t, '/api/studio/ws', { cookie: v })).status, 403);
  assert.equal((await ws(t, '/api/record/ws', { cookie: v })).status, 403);
  assert.equal((await api(t, 'POST', '/api/logout', { cookie: v })).status, 200);
  const mk = await api(t, 'POST', '/api/users', { cookie: admin, body: { name: 'V', email: 'v@x.com', password: 'pass12345', role: 'viewer' } });
  assert.equal(mk.status, 201);
  assert.equal((await (await api(t, 'GET', '/api/users', { cookie: admin })).json()).users.find((u) => u.email === 'v@x.com').readonly, 1);
});
