import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { makeVault, hashPassword } from '../src/crypto.js';
import { createApp } from '../src/server.js';
import { RelayManager } from '../src/relay.js';
import { clipArgs, probeVideo } from '../src/media.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

test('clipArgs: vertical crop and limits', () => {
  const a = clipArgs('in.mp4', 'out.mp4', 12, 30, true);
  assert.deepEqual(a.slice(a.indexOf('-ss'), a.indexOf('-ss') + 6), ['-ss', '12', '-i', 'in.mp4', '-t', '30']);
  assert.match(a[a.indexOf('-vf') + 1], /scale=720:1280/);
  assert.doesNotMatch(clipArgs('a', 'b', 0, 5)[clipArgs('a', 'b', 0, 5).indexOf('-vf') + 1], /crop/);
});

test('clip API: cuts a real clip with ffmpeg, download works', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-clip-'));
  const src = path.join(dir, 'src.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', src]);
  const store = openDb(':memory:'); const vault = makeVault('s'.repeat(20));
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: hashPassword('pass12345') });
  const other = store.createUser({ email: 'b@x.com', name: 'B', passwordHash: hashPassword('pass12345') });
  const cfg = { mediamtxApi: 'http://m', mediamtxRtmp: 'rtmp://m', publicRtmpUrl: 'rtmp://r', ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe', pollMs: 1000, backoffBaseMs: 20, backoffMaxMs: 80, stableMs: 30, maxDestinationsPerUser: 5, dataDir: dir, diskReserveBytes: 0, userQuotaBytes: 1e12 };
  const quiet = { error() {}, warn() {}, info() {} };
  const relay = new RelayManager({ store, vault, cfg, internalToken: 'T', log: quiet, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) }), spawn() { throw new Error('x'); } });
  const queued = [];
  const server = createApp({ cfg, store, relay, internalToken: 'T', processor: { enqueue: (id) => queued.push(id) }, player: {}, log: quiet });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); server.unref();
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, cookie, body) => fetch(base + p, { method, headers: { 'x-requested-with': 'vivid', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const c = `sid=${store.createSession(uid, 3600000)}`; const o = `sid=${store.createSession(other, 3600000)}`;
  const vid = store.createVideo({ userId: uid, title: 'Town hall', filePath: src, ext: 'mp4', expectedSize: fs.statSync(src).size });
  store.updateVideo(vid, { status: 'ready', duration: 8, size: fs.statSync(src).size });

  assert.equal((await call('POST', `/api/videos/${vid}/clip`, o, { start: 0, duration: 5 })).status, 404);
  assert.equal((await call('POST', `/api/videos/${vid}/clip`, c, { start: 99, duration: 5 })).status, 400);
  assert.equal((await call('POST', `/api/videos/${vid}/clip`, c, { start: 0, duration: 1 })).status, 400);
  const r = await call('POST', `/api/videos/${vid}/clip`, c, { start: 2, duration: 4, vertical: true });
  assert.equal(r.status, 202); const { id } = await r.json();
  assert.equal((await call('POST', `/api/videos/${vid}/clip`, c, { start: 0, duration: 4 })).status, 409, 'one clip at a time');
  for (let i = 0; i < 100 && !queued.includes(id); i++) await new Promise((x) => setTimeout(x, 100));
  assert.ok(queued.includes(id), 'clip handed to the processor');
  const clip = store.getVideo(id);
  assert.match(clip.title, /Town hall \(clip, vertical\)/);
  const info = await probeVideo('ffprobe', clip.file_path);
  assert.equal(info.width, 720); assert.equal(info.height, 1280); assert.equal(info.vcodec, 'h264'); assert.equal(info.acodec, 'aac');
  assert.ok(Math.abs(info.duration - 4) < 0.5); assert.ok(info.maxKeyGap <= 2.1);

  const dl = await call('GET', `/api/videos/${vid}/download`, c);
  assert.equal(dl.status, 200); assert.match(dl.headers.get('content-disposition'), /Town hall\.mp4/);
  assert.equal((await dl.arrayBuffer()).byteLength, fs.statSync(src).size);
  assert.equal((await call('GET', `/api/videos/${vid}/download`, o)).status, 404);
});
