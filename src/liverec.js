import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { encodeText, encodeClose, encodeFrame, FrameParser, handshake, sameOrigin } from './ws.js';

/**
 * Server-side recording of what a browser produces (a meeting's mixed picture): the browser sends its
 * MediaRecorder WebM chunks over a WebSocket, ffmpeg copies them into a Matroska file as they arrive.
 * If the tab closes or crashes, everything received so far is kept and shows up under Recordings.
 */
export function attachLiveRec(server, { store, cfg, parseCookies, spawn = nodeSpawn, now = Date.now, freeBytes }) {
  const free = freeBytes || (() => { const s = fs.statfsSync(cfg.dataDir); return Number(s.bavail) * Number(s.bsize); });
  const active = new Map(); // userId -> stop()

  server.on('upgrade', (req, socket) => {
    let url; try { url = new URL(req.url, 'http://x'); } catch { return; }
    if (url.pathname !== '/api/record/ws') return;
    req.wsHandled = true;
    const bye = (code, msg) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!sameOrigin(req)) return bye(403, 'Forbidden');
    const user = store.getSessionUser(parseCookies(req).sid);
    if (!user || !user.active) return bye(401, 'Unauthorized');
    if (user.readonly) return bye(403, 'Forbidden');
    if (!handshake(req, socket)) return;
    const send = (o) => { if (!socket.destroyed) socket.write(encodeText(JSON.stringify(o))); };
    let proc = null; let recId = 0; let file = ''; let done = false; let timer = null;

    const finish = () => {
      if (done) return; done = true; clearTimeout(timer);
      if (active.get(user.id) === finish) active.delete(user.id);
      if (!proc) { socket.destroy(); return; }
      try { proc.stdin.end(); } catch { /* ignore */ }
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, 8000).unref?.();
    };
    const parser = new FrameParser({
      onPing: (d) => socket.write(encodeFrame(0xA, d)),
      onClose: finish,
      onMessage: (bin, data) => {
        if (bin) { if (proc && !done) proc.stdin.write(data); return; }
        let m; try { m = JSON.parse(data.toString()); } catch { return; }
        if (m.type === 'stop') return finish();
        if (m.type !== 'start' || proc) return;
        if (active.has(user.id)) { send({ type: 'error', message: 'You are already recording in another tab.' }); return finish(); }
        if (free() - cfg.diskReserveBytes < 1024 ** 3) { send({ type: 'error', message: 'Not enough free disk space on the server.' }); return finish(); }
        if (store.storageUsed(user.id) >= cfg.userQuotaBytes) { send({ type: 'error', message: 'Your storage quota is full. Delete old videos or recordings first.' }); return finish(); }
        const dir = path.join(cfg.dataDir, 'recordings', String(user.id));
        fs.mkdirSync(dir, { recursive: true });
        const startedAt = now();
        file = path.join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}-meeting.mkv`);
        const title = String(m.title || 'Meeting').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) || 'Meeting';
        try {
          proc = spawn(cfg.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-fflags', '+genpts', '-f', 'webm', '-i', 'pipe:0', '-c', 'copy', '-f', 'matroska', '-y', file], { stdio: ['pipe', 'ignore', 'ignore'] });
        } catch (e) { send({ type: 'error', message: `Cannot start the recorder: ${e.message}` }); proc = null; return finish(); }
        recId = store.createRecording({ userId: user.id, title: `${title} ${new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`, filePath: file, startedAt });
        active.set(user.id, finish);
        proc.stdin.on('error', () => {});
        proc.on('error', () => {});
        proc.on('close', () => {
          clearTimeout(timer);
          if (active.get(user.id) === finish) active.delete(user.id);
          done = true;
          const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
          if (size < 100 * 1024) { fs.rmSync(file, { force: true }); store.deleteRecording(recId); send({ type: 'error', message: 'Nothing was recorded.' }); }
          else { store.updateRecording(recId, { size, status: 'done', endedAt: now() }); store.addActivity?.(user.id, 'record_saved', title); send({ type: 'saved', id: recId, size }); }
          if (!socket.destroyed) socket.end(encodeClose(1000));
        });
        timer = setTimeout(finish, cfg.recordingMaxHours * 3600 * 1000); timer.unref?.();
        send({ type: 'ready', id: recId });
      },
    });
    socket.on('data', (c) => { try { parser.push(c); } catch { finish(); socket.destroy(); } });
    socket.on('end', () => socket.destroy());
    socket.on('close', finish);
    socket.on('error', () => {});
  });
  return { active, stopAll: () => { for (const f of [...active.values()]) f(); } };
}
