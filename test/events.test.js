import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { makeVault, hashPassword } from '../src/crypto.js';
import { createApp } from '../src/server.js';
import { RelayManager } from '../src/relay.js';
import { parseEmbed, embedUrl, EventReminders, normalizePhone } from '../src/events.js';

async function boot(extraCfg = {}, extraApp = {}) {
  const store = openDb(':memory:'); const vault = makeVault('s'.repeat(20));
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: hashPassword('pass12345') });
  const other = store.createUser({ email: 'b@x.com', name: 'B', passwordHash: hashPassword('pass12345') });
  const cfg = { mediamtxApi: 'http://m', mediamtxRtmp: 'rtmp://m', publicRtmpUrl: 'rtmp://r', ffmpegBin: 'ffmpeg', pollMs: 1000, backoffBaseMs: 20, backoffMaxMs: 80, stableMs: 30, maxDestinationsPerUser: 5, dataDir: '/tmp', ...extraCfg };
  const quiet = { error() {}, warn() {}, info() {} };
  const relay = new RelayManager({ store, vault, cfg, internalToken: 'T', log: quiet, fetchImpl: async () => ({ ok: true, json: async () => ({ items: [] }) }), spawn() { throw new Error('x'); } });
  const server = createApp({ cfg, store, relay, internalToken: 'T', processor: {}, player: {}, log: quiet, ...extraApp });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); server.unref();
  const port = server.address().port;
  const call = async (method, path, { cookie, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'x-requested-with': 'vivid', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { store, uid, other, port, call, cookie: (id) => `sid=${store.createSession(id, 3600000)}` };
}

test('parseEmbed accepts only YouTube / Twitch / Facebook https links', () => {
  assert.deepEqual(parseEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), { type: 'youtube', ref: 'dQw4w9WgXcQ' });
  assert.deepEqual(parseEmbed('https://youtu.be/dQw4w9WgXcQ'), { type: 'youtube', ref: 'dQw4w9WgXcQ' });
  assert.deepEqual(parseEmbed('https://youtube.com/live/dQw4w9WgXcQ?feature=share'), { type: 'youtube', ref: 'dQw4w9WgXcQ' });
  assert.deepEqual(parseEmbed('https://twitch.tv/Prashant'), { type: 'twitch', ref: 'prashant' });
  assert.equal(parseEmbed('https://evil.com/x'), null);
  assert.equal(parseEmbed('http://youtube.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseEmbed('javascript:alert(1)'), null);
  assert.deepEqual(parseEmbed(''), { type: '', ref: '' });
  assert.match(embedUrl('twitch', 'prashant', 'live.example.com:3000'), /parent=live\.example\.com&/);
  assert.equal(embedUrl('youtube', '../x', 'h'), '');
});

test('events: create, public page, registration, csv, ownership', async () => {
  const t = await boot();
  const c = t.cookie(t.uid); const o = t.cookie(t.other);
  const soon = Date.now() + 3600_000;
  assert.equal((await t.call('POST', '/api/events', { cookie: c, body: { title: '', start_at: soon } })).status, 400);
  assert.equal((await t.call('POST', '/api/events', { cookie: c, body: { title: 'T', start_at: soon, embed_url: 'https://evil.com' } })).status, 400);
  const mk = await t.call('POST', '/api/events', { cookie: c, body: { title: 'Webinar', start_at: soon, embed_url: 'https://youtu.be/dQw4w9WgXcQ', ask_phone: true } });
  assert.equal(mk.status, 201);
  const slug = mk.json.slug;
  assert.match(mk.json.path, /^\/e\/[a-z0-9]+$/);

  const page = await t.call('GET', mk.json.path);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-src https:\/\/www\.youtube\.com/);

  const pub = await t.call('GET', `/api/public/event/${slug}`);
  assert.equal(pub.json.title, 'Webinar');
  assert.equal(pub.json.embed, ''); // hidden until 10 minutes before
  assert.equal((await t.call('GET', '/api/public/event/nope')).status, 404);

  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: '' } })).status, 400);
  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: 'Ravi' } })).status, 400);
  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: 'Ravi', phone: '12' } })).status, 400);
  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: 'Ravi', phone: '+91 98765 43210' } })).status, 201);
  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: 'Ravi again', phone: '+919876543210' } })).json.already, true);
  assert.equal((await t.call('POST', `/api/public/event/${slug}/register`, { body: { name: '=cmd()', email: 'x@y.com' } })).status, 201);

  const list = await t.call('GET', '/api/events', { cookie: c });
  assert.equal(list.json[0].regs, 2);
  assert.equal((await t.call('GET', '/api/events', { cookie: o })).json.length, 0);
  assert.equal((await t.call('GET', `/api/events/${mk.json.id}/registrations`, { cookie: o })).status, 404);
  const csv = await t.call('GET', `/api/events/${mk.json.id}/registrations.csv`, { cookie: c });
  assert.match(csv.text, /"'=cmd\(\)"/); // spreadsheet formula is neutralised
  assert.equal((await t.call('GET', '/api/events')).status, 401);

  // near the start time the player address is handed out
  t.store.updateEvent(mk.json.id, { title: 'Webinar', description: '', startAt: Date.now() + 5 * 60000, embedType: 'youtube', embedRef: 'dQw4w9WgXcQ', askPhone: 1, remindMinutes: 15 });
  assert.match((await t.call('GET', `/api/public/event/${slug}`)).json.embed, /^https:\/\/www\.youtube\.com\/embed\/dQw4w9WgXcQ/);

  const up = await t.call('PUT', `/api/events/${mk.json.id}`, { cookie: c, body: { title: 'New', start_at: soon, embed_url: 'https://twitch.tv/abc' } });
  assert.equal(up.json.embed_type, 'twitch');
  assert.equal((await t.call('DELETE', `/api/events/${mk.json.id}`, { cookie: o })).status, 404);
  assert.equal((await t.call('DELETE', `/api/events/${mk.json.id}`, { cookie: c })).status, 200);
});

test('reminder is sent once, shortly before the start', async () => {
  const store = openDb(':memory:');
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: 'h' });
  let now = 1_800_000_000_000; const sent = [];
  const id = store.createEvent({ userId: uid, slug: 'abc', title: 'Live', description: '', startAt: now + 30 * 60000, embedType: '', embedRef: '', askPhone: 0, remindMinutes: 15 });
  store.addRegistration({ eventId: id, name: 'R', email: 'r@x.com', phone: '' });
  store.addRegistration({ eventId: id, name: 'P', email: '', phone: '9876543210' });
  const direct = [];
  const r = new EventReminders({ store, notifier: { send: async (u, m) => { sent.push(m); }, sendTo: async (n, m) => { direct.push([n, m]); } }, now: () => now, baseUrl: 'https://live.x.com' });
  await r.tick(); assert.equal(sent.length, 0);
  now += 16 * 60000; await r.tick(); assert.equal(sent.length, 1); assert.match(sent[0], /Live/); assert.match(sent[0], /2/);
  assert.deepEqual(direct[0][0], ['919876543210']); assert.match(direct[0][1], /https:\/\/live\.x\.com\/e\/abc/);
  now += 60000; await r.tick(); assert.equal(sent.length, 1); assert.equal(direct.length, 1);
  assert.equal(normalizePhone('+91 98765-43210'), '919876543210'); assert.equal(normalizePhone('12'), '');
});

test('readiness: plain-language checklist reflects the setup', async () => {
  const t = await boot();
  const c = t.cookie(t.uid);
  const r = await t.call('GET', '/api/readiness', { cookie: c });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.json.items.map((i) => [i.id, i.ok]));
  assert.equal(by.destinations, false); assert.equal(by.alerts, false); assert.equal(by.phone, false);
  assert.ok(r.json.items.every((i) => i.ok || i.fix));
  t.store.createDestination({ userId: t.uid, name: 'YT', platform: 'youtube', rtmpUrl: 'rtmp://a/b', keyEnc: 'x' });
  const r2 = await t.call('GET', '/api/readiness', { cookie: c });
  assert.equal(Object.fromEntries(r2.json.items.map((i) => [i.id, i.ok])).destinations, true);
  assert.ok(r2.json.done > r.json.done);
  assert.equal((await t.call('GET', '/api/readiness')).status, 401);
});

test('calendar file and admin-only backup', async () => {
  const t = await boot();
  const soon = Date.now() + 3600_000;
  const mk = await t.call('POST', '/api/events', { cookie: t.cookie(t.uid), body: { title: 'Live; ok, yes', description: 'Line1\nLine2', start_at: soon } });
  const ics = await t.call('GET', `/api/public/event/${mk.json.slug}/calendar.ics`);
  assert.equal(ics.status, 200); assert.match(ics.headers.get('content-type'), /text\/calendar/);
  assert.match(ics.text, /BEGIN:VEVENT/); assert.ok(ics.text.includes('SUMMARY:Live\\; ok\\, yes')); assert.match(ics.text, /DTSTART:\d{8}T\d{6}Z/);
  assert.equal((await t.call('GET', `/api/public/event/nope/calendar.ics`)).status, 404);
  // first user is not admin in this fixture
  assert.equal((await t.call('GET', '/api/backup', { cookie: t.cookie(t.uid) })).status, 403);
  assert.equal((await t.call('GET', '/api/backup')).status, 401);
  t.store.updateUser(t.uid, { role: 'admin' });
  const b = await fetch(`http://127.0.0.1:${t.port}/api/backup`, { headers: { cookie: t.cookie(t.uid), 'x-requested-with': 'vivid' } });
  assert.equal(b.status, 200);
  assert.equal(Buffer.from(await b.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
});

test('events: attendance pings, questions and polls', async () => {
  const t = await boot(); const c = t.cookie(t.uid); const o = t.cookie(t.other);
  const mk = (await t.call('POST', '/api/events', { cookie: c, body: { title: 'W', start_at: Date.now() + 60_000 } })).json;
  const slug = mk.slug; const pub = `/api/public/event/${slug}`;
  const reg = await t.call('POST', `${pub}/register`, { body: { name: 'Ravi', email: 'r@x.com' } });
  assert.match(reg.json.token, /^[0-9a-f]{32}$/);
  assert.equal((await t.call('POST', `${pub}/ping`, { body: { token: 'nope' } })).json.ok, false);
  assert.equal((await t.call('POST', `${pub}/ping`, { body: { token: reg.json.token } })).json.ok, true);
  assert.equal(t.store.pingRegistration(mk.id, reg.json.token, Date.now() + 61_000), true);
  t.store.pingRegistration(mk.id, reg.json.token, Date.now() + 70_000); // too soon: not counted twice
  const csv = await t.call('GET', `/api/events/${mk.id}/registrations.csv`, { cookie: c });
  assert.match(csv.text, /"Attended","First seen","Minutes watched"/); assert.match(csv.text, /"yes","[^"]+","1"/);

  assert.equal((await t.call('POST', `${pub}/questions`, { body: { text: '' } })).status, 400);
  assert.equal((await t.call('POST', `${pub}/questions`, { body: { text: 'Kab shuru hoga?', token: reg.json.token, name: 'Fake' } })).status, 201);
  assert.equal((await t.call('POST', `${pub}/questions`, { body: { text: 'Second', name: 'Sita' } })).status, 201);
  const qs = (await t.call('GET', `/api/events/${mk.id}/questions`, { cookie: c })).json;
  assert.deepEqual(qs.map((q) => q.name), ['Ravi', 'Sita']);
  assert.equal((await t.call('GET', `/api/events/${mk.id}/questions?after=${qs[0].id}`, { cookie: c })).json.length, 1);
  assert.equal((await t.call('GET', `/api/events/${mk.id}/questions`, { cookie: o })).status, 404);
  assert.equal((await t.call('GET', `/api/events/${mk.id}/questions`)).status, 401);
  await t.call('DELETE', `/api/events/${mk.id}/questions/${qs[0].id}`, { cookie: c });
  assert.equal((await t.call('GET', `/api/events/${mk.id}/questions`, { cookie: c })).json.length, 1);

  assert.equal((await t.call('GET', `${pub}/poll`)).json.poll, null);
  assert.equal((await t.call('POST', `/api/events/${mk.id}/polls`, { cookie: c, body: { question: 'Q', options: ['only'] } })).status, 400);
  assert.equal((await t.call('POST', `/api/events/${mk.id}/polls`, { cookie: o, body: { question: 'Q', options: ['a', 'b'] } })).status, 404);
  const p1 = (await t.call('POST', `/api/events/${mk.id}/polls`, { cookie: c, body: { question: 'Chai ya coffee?', options: ['Chai', ' Coffee ', ''] } })).json;
  assert.deepEqual(p1.options, ['Chai', 'Coffee']);
  const v = (voter, choice) => t.call('POST', `${pub}/poll/vote`, { body: { poll: p1.id, choice, voter } });
  assert.equal((await v('aaaaaaaaaaaa1', 0)).status, 200);
  assert.equal((await v('aaaaaaaaaaaa1', 1)).json.poll.counts[1], 0, 'one vote per browser');
  assert.equal((await v('aaaaaaaaaaaa2', 1)).status, 200);
  assert.equal((await v('aaaaaaaaaaaa3', 5)).status, 400);
  assert.equal((await v('x', 0)).status, 400);
  assert.deepEqual((await t.call('GET', `${pub}/poll`)).json.poll.counts, [1, 1]);
  const p2 = (await t.call('POST', `/api/events/${mk.id}/polls`, { cookie: c, body: { question: 'Next', options: ['x', 'y'] } })).json;
  assert.equal((await v('aaaaaaaaaaaa4', 0)).status, 409, 'old poll closed by the new one');
  await t.call('POST', `/api/events/${mk.id}/polls/${p2.id}/close`, { cookie: c });
  assert.equal((await t.call('GET', `${pub}/poll`)).json.poll.open, false);
  assert.equal((await t.call('GET', `/api/events/${mk.id}/polls`, { cookie: c })).json.length, 2);
});

test('event replay: own player with Range, only after the start; edit meeting', async () => {
  const t = await boot(); const c = t.cookie(t.uid);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vs-rp-')), 'v.mp4'); fs.writeFileSync(file, Buffer.from('0123456789'));
  const vid = t.store.createVideo({ userId: t.uid, title: 'Rec', filePath: file, ext: 'mp4', expectedSize: 10 }); t.store.updateVideo(vid, { status: 'ready', size: 10 });
  const mkv = t.store.createVideo({ userId: t.uid, title: 'M', filePath: file, ext: 'mkv', expectedSize: 10 }); t.store.updateVideo(mkv, { status: 'ready' });
  const theirs = t.store.createVideo({ userId: t.other, title: 'X', filePath: file, ext: 'mp4', expectedSize: 10 }); t.store.updateVideo(theirs, { status: 'ready' });
  const ev = (await t.call('POST', '/api/events', { cookie: c, body: { title: 'W', start_at: Date.now() + 3600_000 } })).json;
  assert.equal((await t.call('POST', `/api/events/${ev.id}/replay`, { cookie: c, body: { video_id: mkv } })).status, 400);
  assert.equal((await t.call('POST', `/api/events/${ev.id}/replay`, { cookie: c, body: { video_id: theirs } })).status, 404);
  assert.equal((await t.call('POST', `/api/events/${ev.id}/replay`, { cookie: c, body: { video_id: vid } })).status, 200);
  assert.equal((await t.call('GET', `/api/public/event/${ev.slug}`)).json.replay, false, 'not before the start');
  assert.equal((await t.call('GET', `/api/public/event/${ev.slug}/replay`)).status, 404);
  t.store.updateEvent(ev.id, { title: 'W', description: '', startAt: Date.now() - 1000, embedType: '', embedRef: '', askPhone: 0, remindMinutes: 15 });
  assert.equal((await t.call('GET', `/api/public/event/${ev.slug}`)).json.replay, true);
  const full = await t.call('GET', `/api/public/event/${ev.slug}/replay`);
  assert.equal(full.text, '0123456789'); assert.equal(full.headers.get('content-type'), 'video/mp4');
  const part = await fetch(`http://127.0.0.1:${t.port}/api/public/event/${ev.slug}/replay`, { headers: { range: 'bytes=2-5' } });
  assert.equal(part.status, 206); assert.equal(await part.text(), '2345'); assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
  await t.call('POST', `/api/events/${ev.id}/replay`, { cookie: c, body: { video_id: null } });
  assert.equal((await t.call('GET', `/api/public/event/${ev.slug}/replay`)).status, 404);

  const m = (await t.call('POST', '/api/meetings', { cookie: c, body: { title: 'A' } })).json;
  const up = (await t.call('PATCH', `/api/meetings/${m.id}`, { cookie: c, body: { title: 'B', passcode: 'abcd12', waiting: true } })).json;
  assert.equal(up.title, 'B'); assert.equal(up.has_code, true); assert.equal(up.waiting, true);
  assert.equal((await t.call('POST', `/api/public/meeting/${m.slug}/check`, { body: { code: 'abcd12' } })).status, 200);
  assert.equal((await t.call('PATCH', `/api/meetings/${m.id}`, { cookie: c, body: { passcode: '' } })).json.has_code, false);
  assert.equal((await t.call('PATCH', `/api/meetings/${m.id}`, { cookie: t.cookie(t.other), body: { title: 'Z' } })).status, 404);
  assert.equal((await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: '9876543210' } })).status, 400, 'WhatsApp not configured');
});

test('WhatsApp invites: numbers are cleaned, capped and rate-limited', async () => {
  const sent = [];
  const t = await boot({ alertUrl: 'http://relay/send', publicBaseUrl: 'https://live.x.com' }, { notifier: { sendTo: async (n, m) => { sent.push([n, m]); } } });
  const c = t.cookie(t.uid);
  const m = (await t.call('POST', '/api/meetings', { cookie: c, body: { title: 'Staff' } })).json;
  const ev = (await t.call('POST', '/api/events', { cookie: c, body: { title: 'Web', start_at: Date.now() + 3600_000 } })).json;
  assert.equal((await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: 'abc, 12' } })).status, 400);
  const r = await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: '98765 43210, +91-9876543210\n+14155550100' } });
  assert.equal(r.status, 202); assert.equal(r.json.queued, 2);
  assert.deepEqual(sent[0][0], ['919876543210', '14155550100']); assert.ok(sent[0][1].endsWith(`https://live.x.com/m/${m.slug}`)); assert.match(sent[0][1], /Staff/);
  assert.equal((await t.call('POST', `/api/events/${ev.id}/invite`, { cookie: c, body: { numbers: '9876543210' } })).status, 202);
  assert.ok(sent[1][1].endsWith(`/e/${ev.slug}`));
  assert.equal((await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: Array.from({ length: 31 }, (_, i) => `98765432${String(i).padStart(2, '0')}`).join(',') } })).status, 400);
  assert.equal((await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: t.cookie(t.other), body: { numbers: '9876543210' } })).status, 404);
  for (let i = 0; i < 3; i++) await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: '9876543210' } });
  assert.equal((await t.call('POST', `/api/meetings/${m.id}/invite`, { cookie: c, body: { numbers: '9876543210' } })).status, 429);
});
