import { encodeText, encodeClose, encodeFrame, FrameParser, handshake, sameOrigin } from './ws.js';
import { randomToken } from './crypto.js';

export const MAX_PEOPLE = 8; // mesh calls (everyone sends video to everyone) stay smooth up to about 8 people
export const newMeetingSlug = () => randomToken(6).replace(/[^a-z0-9]/gi, 'x').toLowerCase().slice(0, 9);
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

/**
 * Meeting rooms: signalling only. Every person sends camera/mic straight to every other person
 * (WebRTC mesh); the server passes offers/answers and a few room messages (chat, raise hand,
 * host controls). The owner (logged in) is the host; everyone else joins from /m/<code> without an account.
 */
export function attachMeetings(server, { store, parseCookies, log = console }) {
  const rooms = new Map(); // slug -> { meeting, people: Map(id -> {socket,name,host,hand}), nextId, locked }
  const sendObj = (s, o) => { if (!s.destroyed) s.write(encodeText(JSON.stringify(o))); };
  const all = (room, o, except) => { for (const [id, p] of room.people) if (id !== except) sendObj(p.socket, o); };
  const roster = (room) => [...room.people].map(([id, p]) => ({ id, name: p.name, host: p.host, hand: p.hand }));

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
    let room = rooms.get(slug);
    if (!isHost && !room?.hostPresent) return bye(409, 'Host has not started');
    if (!room) { room = { meeting, people: new Map(), nextId: 1, locked: false, hostPresent: false }; rooms.set(slug, room); }
    if (room.locked && !isHost) return bye(423, 'Locked');
    if (room.people.size >= MAX_PEOPLE) return bye(429, 'Full');
    if (isHost) {
      for (const [, p] of room.people) if (p.host) { sendObj(p.socket, { type: 'error', message: 'Opened in another tab.' }); p.socket.end(encodeClose(1000)); }
    }
    if (!handshake(req, socket)) return;
    const id = room.nextId++;
    const name = clean(url.searchParams.get('name'), 40) || (isHost ? 'Host' : 'Guest');
    const me = { socket, name, host: isHost, hand: false };
    room.people.set(id, me);
    if (isHost) room.hostPresent = true;
    sendObj(socket, { type: 'welcome', id, host: isHost, title: meeting.title, locked: room.locked, peers: roster(room).filter((p) => p.id !== id) });
    all(room, { type: 'joined', id, name, host: isHost }, id);

    const parser = new FrameParser({
      maxMessage: 64 * 1024,
      onPing: (d) => socket.write(encodeFrame(0xA, d)),
      onClose: () => socket.end(encodeClose(1000)),
      onMessage: (bin, d) => {
        if (bin) return;
        let m; try { m = JSON.parse(d.toString()); } catch { return; }
        const to = room.people.get(Number(m.to));
        if (m.signal && to) return sendObj(to.socket, { type: 'signal', from: id, signal: m.signal });
        if (m.type === 'chat') { const text = clean(m.text, 500); if (text) all(room, { type: 'chat', from: id, name: me.name, text, at: Date.now() }); return; }
        if (m.type === 'hand') { me.hand = !!m.on; return all(room, { type: 'hand', id, on: me.hand }); }
        if (m.type === 'state') return all(room, { type: 'state', id, mic: !!m.mic, cam: !!m.cam, screen: !!m.screen }, id);
        if (!me.host) return;
        if (m.type === 'mute-all') return all(room, { type: 'mute' }, id);
        if (m.type === 'mute' && to) return sendObj(to.socket, { type: 'mute' });
        if (m.type === 'kick' && to) { sendObj(to.socket, { type: 'kicked' }); to.socket.end(encodeClose(1000)); return; }
        if (m.type === 'lock') { room.locked = !!m.on; return all(room, { type: 'locked', on: room.locked }); }
        if (m.type === 'end') { all(room, { type: 'ended' }, id); for (const [pid, p] of room.people) if (pid !== id) p.socket.end(encodeClose(1000)); }
      },
    });
    socket.on('data', (c) => { try { parser.push(c); } catch { socket.destroy(); } });
    socket.on('end', () => socket.destroy());
    socket.on('error', () => {});
    socket.on('close', () => {
      if (room.people.get(id) !== me) return;
      room.people.delete(id);
      if (me.host) room.hostPresent = [...room.people.values()].some((p) => p.host);
      all(room, { type: 'left', id });
      if (!room.people.size) rooms.delete(slug);
    });
  });

  return { rooms, count: (slug) => rooms.get(slug)?.people.size || 0, live: (slug) => !!rooms.get(slug)?.hostPresent,
    close(slug) { const r = rooms.get(slug); if (!r) return; for (const p of r.people.values()) p.socket.end(encodeClose(1000)); rooms.delete(slug); } };
}
