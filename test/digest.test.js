import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { DailyDigest, digestText } from '../src/digest.js';
import { SchedulePlayer } from '../src/player.js';

test('daily digest: once a day after 9 IST, only for users who switched it on and have something to report', async () => {
  const store = openDb(':memory:');
  const a = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: 'h' });
  const b = store.createUser({ email: 'b@x.com', name: 'B', passwordHash: 'h' });
  const c = store.createUser({ email: 'c@x.com', name: 'C', passwordHash: 'h' });
  store.updateUser(a, { digest: true }); store.updateUser(c, { digest: true });
  let now = Date.parse('2026-11-28T02:00:00Z'); // 07:30 IST
  for (const u of [a, b]) store.createEvent({ userId: u, slug: `s${u}`, title: 'Evening live', description: '', startAt: Date.parse('2026-11-28T12:30:00Z'), embedType: '', embedRef: '', askPhone: 0, remindMinutes: 15 });
  const sent = [];
  const d = new DailyDigest({ store, notifier: { send: async (u, m) => { sent.push([u, m]); } }, now: () => now });
  assert.equal(await d.tick(), 0, 'too early');
  now = Date.parse('2026-11-28T04:00:00Z'); // 09:30 IST
  assert.equal(await d.tick(), 1);
  assert.equal(sent[0][0], a); assert.match(sent[0][1], /Evening live/); assert.match(sent[0][1], /6:00/);
  assert.equal(await d.tick(), 0, 'only once a day');
  now += 86400000; assert.equal(await d.tick(), 0, 'nothing to report the next day');
  assert.equal(digestText(store, store.getUser(c), now, 'Asia/Kolkata'), '');
});

test('repeating schedule: a finished daily live plans the next day, a cancelled one ends the series', () => {
  const store = openDb(':memory:');
  const uid = store.createUser({ email: 'a@x.com', name: 'A', passwordHash: 'h' });
  const t0 = Date.parse('2026-11-28T03:00:00Z'); let now = t0 + 3 * 86400000 + 1000; // the server was off for 3 days
  const player = new SchedulePlayer({ store, cfg: {}, relay: {}, notifier: {}, now: () => now, log: { error() {} }, dataDir: '/tmp' });
  const id = store.createSchedule({ userId: uid, title: 'Aarti', videoIds: [1], startAt: t0, loopCount: 1, destIds: [3], deleteAfter: false, repeat: 'daily' });
  player.finish(store.getSchedule(id), 'done', null, true);
  const next = store.listActiveSchedules(uid);
  assert.equal(next.length, 1); assert.equal(next[0].start_at, t0 + 4 * 86400000, 'next run is in the future, same clock time');
  assert.equal(next[0].repeat, 'daily'); assert.deepEqual(next[0].dest_ids, [3]); assert.equal(next[0].delete_after, 0);
  player.finish(next[0], 'cancelled', null, false);
  assert.equal(store.listActiveSchedules(uid).length, 0);
  const w = store.createSchedule({ userId: uid, title: 'W', videoIds: [1], startAt: now + 1000, loopCount: 1, destIds: null, deleteAfter: false, repeat: 'weekly' });
  now += 2000; player.finish(store.getSchedule(w), 'missed', 'x', false);
  assert.equal(store.listActiveSchedules(uid)[0].start_at - store.getSchedule(w).start_at, 7 * 86400000);
});
