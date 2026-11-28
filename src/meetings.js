import crypto from 'node:crypto';
import { encodeText, encodeClose, encodeFrame, FrameParser, handshake, sameOrigin } from './ws.js';
import { randomToken } from './crypto.js';

export const MAX_PEOPLE = 8; // mesh calls (everyone sends video to everyone) stay smooth up to about 8 people
const MAX_WAITING = 20;
export const REACTIONS = ['👍', '👏', '❤️', '😂', '🎉'];
export const newMeetingSlug = () => randomToken(6).replace(/[^a-z0-9]/gi, 'x').toLowerCase().slice(0, 9);
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
export const hashCode = (slug, code) => crypto.createHash('sha256').update(`${slug}:${code}`).digest('hex');

/**
 * ICE servers for the browsers. With TURN_HOST + TURN_SECRET set, adds the coturn relay with
 * short-lived credentials (coturn "use-auth-secret": username = expiry time, password = HMAC of it),
 * so calls also work on networks that block direct peer-to-peer traffic.
 */
export function iceServers(cfg, now = Date.now()) {
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (cfg.turnHost && cfg.turnSecret) {
    const username = `${Math.floor(now / 1000) + 6 * 3600}:vs`;
    const credential = crypto.createHmac('sha1', cfg.turnSecret).update(username).digest('base64');
    const h = `${cfg.turnHost}:${cfg.turnPort || 3478}`;
    list.push({ urls: [`turn:${h}?transport=udp`, `turn:${h}?transport=tcp`], username, credential });
  }
  return list;
}

/**
 * Meeting rooms: signalling only. Every person sends camera/mic straight to every other person
 * (WebRTC mesh); the server passes offers/answers and a few room messages (chat, raise hand,
 * host controls). The owner (logged in) is the host; everyone else joins from /m/<code> without an account.
 * Optional passcode and waiting room (the host admits each person).
 */
export function attachMeetings(server, { store, parseCookies, clientIp = (req) => req.socket.remoteAddress || '', now = Date.now }) {
  const rooms = new Map(); // slug -> { people: Map(id -> person), waiting: Map(id -> person), nextId, locked, hostPresent }
  const fails = new Map(); // "ip|slug" -> [timestamps of wrong passcodes]
  const sendObj = (s, o) => { if (!s.destroyed) s.write(encodeText(JSON.stringify(o))); };
  const all = (room, o, except) => { for (const [id, p] of room.people) if (id !== except) sendObj(p.socket, o); };
  const hosts = (room, o) => { for (const p of room.people.values()) if (p.host) sendObj(p.socket, o); };
  const roster = (room) => [...room.people].map(([id, p]) => ({ id, name: p.name, host: p.host, hand: p.hand }));

  /** 'ok' | 'wrong' | 'limited' — 8 wrong passcodes per 10 minutes per address and room. */
  function checkCode(meeting, code, ip) {
    if (!meeting.passcode_hash) return 'ok';
    const key = `${ip}|${meeting.slug}`; const t = now();
    const recent = (fails.get(key) || []).filter((x) => t - x < 600000);
    if (recent.length >= 8) return 'limited';
    const a = Buffer.from(hashCode(meeting.slug, String(code ?? ''))); const b = Buffer.from(meeting.passcode_hash);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return 'ok';
    recent.push(t); fails.set(key, recent);
    if (fails.size > 5000) fails.clear();
    return 'wrong';
  }

  server.on('upgrade', (req, socket) => {
    let url; try { url = new URL(req.url, 'http://x'); } catch { return; }
    if (url.pathname !== '/api/meeting/ws') return;
    req.wsHandled = true;
    const bye = (code, msg) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!sameOrigin(req)) return bye(403, 'Forbidden');
    const slug = url.searchParams.get('room') || '';
    const meeting = store.getMeetingBySlug(slug);
    if (!meeting) return bye(404, 'Not Found');
    const user = store.getSessionUser(parseCookies(req).sid);
    const isHost = !!(user && user.active && user.id === meeting.user_id);
    if (!isHost) {
      const c = checkCode(meeting, url.searchParams.get('code'), clientIp(req));
      if (c !== 'ok') return bye(c === 'limited' ? 429 : 401, 'Passcode');
    }
    let room = rooms.get(slug);
    if (!isHost && !room?.hostPresent) return bye(409, 'Host has not started');
    if (!room) { room = { people: new Map(), waiting: new Map(), nextId: 1, locked: false, hostPresent: false }; rooms.set(slug, room); }
    if (room.locked && !isHost) return bye(423, 'Locked');
    const mustWait = !isHost && !!meeting.waiting;
    if (!mustWait && room.people.size >= MAX_PEOPLE) return bye(429, 'Full');
    if (mustWait && room.waiting.size >= MAX_WAITING) return bye(429, 'Full');
    if (isHost) {
      for (const [, p] of room.people) if (p.host) { sendObj(p.socket, { type: 'error', message: 'Opened in another tab.' }); p.socket.end(encodeClose(1000)); }
    }
    if (!handshake(req, socket)) return;
    const id = room.nextId++;
    const name = clean(url.searchParams.get('name'), 40) || (isHost ? 'Host' : 'Guest');
    const me = { socket, name, host: isHost, hand: false, admitted: false };

    const admit = () => {
      room.waiting.delete(id); me.admitted = true; room.people.set(id, me);
      try { me.att = store.addMeetingAttendance?.({ meetingId: meeting.id, name, host: isHost, now: now() }); } catch { /* attendance is optional */ }
      if (isHost) room.hostPresent = true;
      sendObj(socket, { type: 'welcome', id, host: isHost, title: meeting.title, locked: room.locked, peers: roster(room).filter((p) => p.id !== id),
        waiting: isHost ? [...room.waiting].map(([wid, w]) => ({ id: wid, name: w.name })) : [] });
      all(room, { type: 'joined', id, name, host: isHost }, id);
    };
    if (mustWait) { room.waiting.set(id, me); me.admit = admit; sendObj(socket, { type: 'waiting' }); hosts(room, { type: 'knock', id, name }); } else admit();

    const parser = new FrameParser({
      maxMessage: 64 * 1024,
      onPing: (d) => socket.write(encodeFrame(0xA, d)),
      onClose: () => socket.end(encodeClose(1000)),
      onMessage: (bin, d) => {
        if (bin || !me.admitted) return;
        let m; try { m = JSON.parse(d.toString()); } catch { return; }
        const to = room.people.get(Number(m.to));
        if (m.signal && to) return sendObj(to.socket, { type: 'signal', from: id, signal: m.signal });
        if (m.type === 'chat') { const text = clean(m.text, 500); if (text) all(room, { type: 'chat', from: id, name: me.name, text, at: Date.now() }); return; }
        if (m.type === 'react') { if (REACTIONS.includes(m.emoji)) all(room, { type: 'react', id, emoji: m.emoji }); return; }
        if (m.type === 'hand') { me.hand = !!m.on; return all(room, { type: 'hand', id, on: me.hand }); }
        if (m.type === 'state') return all(room, { type: 'state', id, mic: !!m.mic, cam: !!m.cam, screen: !!m.screen }, id);
        if (!me.host) return;
        if (m.type === 'admit' || m.type === 'deny') {
          const w = room.waiting.get(Number(m.to)); if (!w) return;
          if (m.type === 'deny') { room.waiting.delete(Number(m.to)); sendObj(w.socket, { type: 'denied' }); w.socket.end(encodeClose(1000)); }
          else if (room.people.size >= MAX_PEOPLE) return sendObj(socket, { type: 'error', message: `The room is full (${MAX_PEOPLE} people).` });
          else w.admit();
          return hosts(room, { type: 'knock-gone', id: Number(m.to) });
        }
        if (m.type === 'mute-all') return all(room, { type: 'mute' }, id);
        if (m.type === 'mute' && to) return sendObj(to.socket, { type: 'mute' });
        if (m.type === 'kick' && to) { sendObj(to.socket, { type: 'kicked' }); to.socket.end(encodeClose(1000)); return; }
        if (m.type === 'lock') { room.locked = !!m.on; return all(room, { type: 'locked', on: room.locked }); }
        if (m.type === 'end') {
          all(room, { type: 'ended' }, id); for (const [pid, p] of room.people) if (pid !== id) p.socket.end(encodeClose(1000));
          for (const w of room.waiting.values()) { sendObj(w.socket, { type: 'ended' }); w.socket.end(encodeClose(1000)); }
        }
      },
    });
    socket.on('data', (c) => { try { parser.push(c); } catch { socket.destroy(); } });
    socket.on('end', () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => {
      if (room.waiting.get(id) === me) { room.waiting.delete(id); hosts(room, { type: 'knock-gone', id }); }
      else if (room.people.get(id) === me) {
        room.people.delete(id);
        try { if (me.att) store.endMeetingAttendance(me.att, now()); } catch { /* ignore */ }
        if (me.host) room.hostPresent = [...room.people.values()].some((p) => p.host);
        all(room, { type: 'left', id });
      }
      if (!room.people.size) {
        for (const w of room.waiting.values()) { sendObj(w.socket, { type: 'ended' }); w.socket.end(encodeClose(1000)); }
        if (rooms.get(slug) === room) rooms.delete(slug);
      }
    });
  });

  return { rooms, checkCode, count: (slug) => rooms.get(slug)?.people.size || 0, live: (slug) => !!rooms.get(slug)?.hostPresent,
    close(slug) { const r = rooms.get(slug); if (!r) return; for (const p of [...r.people.values(), ...r.waiting.values()]) p.socket.end(encodeClose(1000)); rooms.delete(slug); } };
}
