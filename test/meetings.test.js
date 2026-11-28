import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { openDb } from '../src/db.js';
import { makeVault, hashPassword } from '../src/crypto.js';
import { createApp } from '../src/server.js';
import { RelayManager } from '../src/relay.js';
import { iceServers } from '../src/meetings.js';

function masked(payload) {
  const body = Buffer.from(payload); const mask = crypto.randomBytes(4);
  const head = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : (() => { const h = Buffer.alloc(4); h[0] = 0x81; h[1] = 0x80 | 126; h.writeUInt16BE(body.length, 2); return h; })();
  const m = Buffer.from(body); for (let i = 0; i < m.length; i++) m[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, m]);
}
async function boot() {
  const store = openDb(':memory:');
  const vault = makeVault('s'.repeat(20));
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: hashPassword('pass12345') });
  const other = store.createUser({ email: 'b@x.com', name: 'B', passwordHash: hashPassword('pass12345') });
  const cfg = { mediamtxApi: 'http://m', mediamtxRtmp: 'rtmp://m', publicRtmpUrl: 'rtmp://r', ffmpegBin: 'ffmpeg', pollMs: 1000, backoffBaseMs: 20, backoffMaxMs: 80, stableMs: 30, maxDestinationsPerUser: 5, dataDir: '/tmp' };
  const relay = new RelayManager({ store, vault, cfg, internalToken: 'T', log: { error() {}, warn() {}, info() {} }, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) }), spawn() { throw new Error('x'); } });
  const server = createApp({ cfg, store, relay, internalToken: 'T', processor: {}, player: {}, log: { error() {}, warn() {}, info() {} } });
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

const api = (t, method, path, { cookie, body } = {}) => fetch(`http://127.0.0.1:${t.port}${path}`, { method, headers: { 'x-requested-with': 'vivid', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });

test('meetings: rooms, page, signalling, chat, host controls, lock and limit', async () => {
  const t = await boot(); const c = t.cookie(t.uid);
  assert.equal((await api(t, 'POST', '/api/meetings', { body: { title: 'x' } })).status, 401);
  assert.equal((await api(t, 'POST', '/api/meetings', { cookie: c, body: { title: '' } })).status, 400);
  const mk = await (await api(t, 'POST', '/api/meetings', { cookie: c, body: { title: 'Staff call' } })).json();
  assert.match(mk.path, /^\/m\/[a-z0-9]+$/);
  assert.equal((await (await api(t, 'GET', '/api/meetings', { cookie: t.cookie(t.other) })).json()).length, 0);
  const page = await fetch(`http://127.0.0.1:${t.port}${mk.path}`);
  assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /connect-src 'self' ws: wss:/);
  const pub = await (await api(t, 'GET', `/api/public/meeting/${mk.slug}`)).json();
  assert.equal(pub.title, 'Staff call'); assert.equal(pub.live, false);

  const url = (extra = '') => `/api/meeting/ws?room=${mk.slug}${extra}`;
  assert.equal((await ws(t, url('&name=Ravi'))).status, 409, 'guest before host');
  assert.equal((await ws(t, '/api/meeting/ws?room=nope', { cookie: c })).status, 404);
  assert.equal((await ws(t, url(), { cookie: c, origin: 'https://evil.example' })).status, 403);

  const host = await ws(t, url('&name=Prashant'), { cookie: c });
  assert.equal(host.status, 101); await sleep(30);
  assert.equal(host.msgs[0].type, 'welcome'); assert.equal(host.msgs[0].host, true); assert.deepEqual(host.msgs[0].peers, []);
  assert.equal((await (await api(t, 'GET', `/api/public/meeting/${mk.slug}`)).json()).live, true);

  const g1 = await ws(t, url('&name=Ravi'));
  assert.equal(g1.status, 101); await sleep(40);
  assert.equal(g1.msgs[0].host, false); assert.equal(g1.msgs[0].peers.length, 1); assert.equal(g1.msgs[0].peers[0].name, 'Prashant');
  assert.deepEqual(host.msgs.at(-1), { type: 'joined', id: g1.msgs[0].id, name: 'Ravi', host: false });
  const g2 = await ws(t, url('&name=Sita')); await sleep(40);
  const [hid, g1id, g2id] = [host.msgs[0].id, g1.msgs[0].id, g2.msgs[0].id];

  g1.send({ to: g2id, signal: { sdp: { type: 'offer', sdp: 'v=0' } } }); await sleep(40);
  assert.deepEqual(g2.msgs.at(-1), { type: 'signal', from: g1id, signal: { sdp: { type: 'offer', sdp: 'v=0' } } });
  g1.send({ type: 'chat', text: 'Namaste' }); await sleep(40);
  assert.equal(host.msgs.at(-1).type, 'chat'); assert.equal(host.msgs.at(-1).name, 'Ravi'); assert.equal(g2.msgs.at(-1).text, 'Namaste');
  g1.send({ type: 'hand', on: true }); await sleep(40);
  assert.deepEqual(host.msgs.at(-1), { type: 'hand', id: g1id, on: true });

  g1.send({ type: 'mute-all' }); g1.send({ type: 'kick', to: g2id }); await sleep(40);
  assert.ok(!g2.msgs.some((m) => m.type === 'mute' || m.type === 'kicked'), 'guest cannot use host controls');
  host.send({ type: 'mute-all' }); await sleep(40);
  assert.equal(g1.msgs.at(-1).type, 'mute'); assert.equal(g2.msgs.at(-1).type, 'mute');
  host.send({ type: 'lock', on: true }); await sleep(40);
  assert.equal((await ws(t, url('&name=Late'))).status, 423);
  host.send({ type: 'lock', on: false }); host.send({ type: 'kick', to: g2id }); await sleep(40);
  assert.ok(g2.msgs.some((m) => m.type === 'kicked'));
  await sleep(40); assert.equal(host.msgs.at(-1).type, 'left');

  // fill up to 8, the 9th is refused
  const more = []; for (let i = 0; i < 6; i++) more.push(await ws(t, url(`&name=G${i}`)));
  assert.ok(more.every((m) => m.status === 101));
  assert.equal((await ws(t, url('&name=Extra'))).status, 429);
  host.send({ type: 'end' }); await sleep(60);
  assert.ok(g1.msgs.some((m) => m.type === 'ended'));
  const att = await (await api(t, 'GET', `/api/meetings/${mk.id}/attendance.csv`, { cookie: c })).text();
  assert.match(att, /"Prashant","yes"/); assert.match(att, /"Ravi","","[^"]+","[^"]+","0"/);
  void hid;
  assert.equal((await api(t, 'DELETE', `/api/meetings/${mk.id}`, { cookie: t.cookie(t.other) })).status, 404);
  assert.equal((await api(t, 'DELETE', `/api/meetings/${mk.id}`, { cookie: c })).status, 200);
  for (const s of all) s.destroy();
});

test('meetings: passcode and waiting room', async () => {
  const t = await boot(); const c = t.cookie(t.uid);
  assert.equal((await api(t, 'POST', '/api/meetings', { cookie: c, body: { title: 'x', passcode: '12' } })).status, 400);
  const mk = await (await api(t, 'POST', '/api/meetings', { cookie: c, body: { title: 'Board', passcode: 'chai1234', waiting: true } })).json();
  assert.equal(mk.has_code, true); assert.equal(mk.waiting, true);
  const pub = await (await api(t, 'GET', `/api/public/meeting/${mk.slug}`)).json();
  assert.equal(pub.needs_code, true); assert.equal(pub.passcode_hash, undefined);
  assert.equal((await api(t, 'POST', `/api/public/meeting/${mk.slug}/check`, { body: { code: 'nope' } })).status, 401);
  assert.equal((await api(t, 'POST', `/api/public/meeting/${mk.slug}/check`, { body: { code: 'chai1234' } })).status, 200);
  const url = (extra = '') => `/api/meeting/ws?room=${mk.slug}${extra}`;
  const host = await ws(t, url('&name=H'), { cookie: c }); assert.equal(host.status, 101, 'host needs no passcode');
  assert.equal((await ws(t, url('&name=R&code=bad'))).status, 401);
  const g = await ws(t, url('&name=Ravi&code=chai1234')); assert.equal(g.status, 101); await sleep(40);
  assert.deepEqual(g.msgs[0], { type: 'waiting' });
  const k = host.msgs.at(-1); assert.equal(k.type, 'knock'); assert.equal(k.name, 'Ravi');
  g.send({ type: 'chat', text: 'let me in' }); await sleep(30);
  assert.ok(!host.msgs.some((m) => m.type === 'chat'), 'waiting people cannot talk into the room');
  host.send({ type: 'admit', to: k.id }); await sleep(40);
  assert.equal(g.msgs.at(-1).type, 'welcome'); assert.equal(g.msgs.at(-1).peers.length, 1);
  assert.ok(host.msgs.some((m) => m.type === 'joined' && m.name === 'Ravi'));
  const g2 = await ws(t, url('&name=Spam&code=chai1234')); await sleep(40);
  host.send({ type: 'deny', to: host.msgs.filter((m) => m.type === 'knock').at(-1).id }); await sleep(40);
  assert.equal(g2.msgs.at(-1).type, 'denied');
  // wrong passcodes are limited per address
  for (let i = 0; i < 8; i++) await ws(t, url('&code=x' + i));
  assert.equal((await ws(t, url('&code=chai1234'))).status, 429);
  for (const s of all) s.destroy();
});

test('ice: STUN only by default, TURN with short-lived credentials when configured', async () => {
  assert.equal(iceServers({}).length, 1);
  const now = 1_800_000_000_000;
  const [, turn] = iceServers({ turnHost: '203.0.113.9', turnSecret: 'sekret', turnPort: 3478 }, now);
  assert.deepEqual(turn.urls, ['turn:203.0.113.9:3478?transport=udp', 'turn:203.0.113.9:3478?transport=tcp']);
  assert.equal(turn.username, `${now / 1000 + 21600}:vs`);
  assert.equal(turn.credential, crypto.createHmac('sha1', 'sekret').update(turn.username).digest('base64'));
  const t = await boot();
  assert.equal((await api(t, 'GET', '/api/public/ice?room=nope')).status, 404);
  assert.equal((await api(t, 'GET', '/api/ice')).status, 401);
  const mk = await (await api(t, 'POST', '/api/meetings', { cookie: t.cookie(t.uid), body: { title: 'x' } })).json();
  assert.equal((await (await api(t, 'GET', `/api/public/ice?room=${mk.slug}`)).json()).iceServers.length, 1);
});
