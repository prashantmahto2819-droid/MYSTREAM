// Meeting room: WebRTC mesh (everyone <-> everyone), chat, raise hand, host controls,
// recording and "go live as a webinar" from a canvas that shows everyone.
const $ = (id) => document.getElementById(id);
const slug = location.pathname.split('/').pop();
const HDR = { 'content-type': 'application/json', 'x-requested-with': 'vivid' };
let ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
let needsCode = false;
const W = 1280; const H = 720;

let ws = null; let me = null; let media = null; let camTrack = null; let screenStream = null;
const peers = new Map(); // id -> { pc, name, host, hand, stream, cam, mic, screen, tile, video }
let pinned = null; let micOn = true; let camOn = true; let handUp = false; let locked = false;
let mixCtx = null; let mixDest = null; const mixSrc = new Map();
let recorder = null; let recChunks = []; let recBlob = null; let live = null; let drawTimer = 0;
const say = (m) => { $('m-room-msg').textContent = m; $('m-msg').textContent = m; };
const send = (o) => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };

// ---------- lobby ----------
async function lobby() {
  const r = await fetch(`/api/public/meeting/${slug}`, { headers: { 'x-requested-with': 'vivid' } });
  if (!r.ok) { $('m-title').textContent = 'Meeting not found'; $('m-join').disabled = true; return; }
  const m = await r.json(); $('m-title').textContent = m.title; document.title = m.title;
  needsCode = !!m.needs_code; $('m-code-row').classList.toggle('hidden', !needsCode);
  try { const i = await fetch(`/api/public/ice?room=${slug}`, { headers: { 'x-requested-with': 'vivid' } }); if (i.ok) ICE = (await i.json()).iceServers; } catch { /* STUN only */ }
  if (m.start_at) $('m-info').textContent = `Starts ${new Date(m.start_at).toLocaleString()}. Allow camera and microphone. Use headphones to avoid echo.`;
  try { const me2 = await fetch('/api/me', { credentials: 'same-origin', headers: { 'x-requested-with': 'vivid' } }); if (me2.ok) { const u = await me2.json(); $('m-name').value = u.name || u.user?.name || ''; } } catch { /* guest */ }
  try {
    media = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720, frameRate: 30 }, audio: { echoCancellation: true, noiseSuppression: true } });
    $('m-preview').srcObject = media;
  } catch (e) {
    try { media = await navigator.mediaDevices.getUserMedia({ audio: true }); camOn = false; say('Camera not available, joining with microphone only.'); } catch { say(`Camera/mic not available: ${e.message}`); }
  }
}

$('m-join').addEventListener('click', async () => {
  if (!media) return say('Allow microphone access first (refresh and allow).');
  const name = $('m-name').value.trim() || 'Guest'; const code = $('m-code').value.trim();
  if (needsCode && code) {
    const c = await fetch(`/api/public/meeting/${slug}/check`, { method: 'POST', headers: HDR, body: JSON.stringify({ code }) }).catch(() => null);
    if (c && !c.ok) return say((await c.json().catch(() => ({}))).error || 'Wrong passcode');
  }
  $('m-join').disabled = true; say('Joining…');
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/meeting/ws?room=${encodeURIComponent(slug)}&name=${encodeURIComponent(name)}&code=${encodeURIComponent(code)}`);
  ws.onerror = () => { say(needsCode && !code ? 'Enter the passcode (the host can also join first from the dashboard).' : 'Could not join. The host may not have started the meeting yet, the room is locked or full.'); $('m-join').disabled = false; };
  ws.onclose = () => { if (me) leaveUi('Disconnected from the meeting.'); else if (waitingIn) { waitingIn = false; say('The host did not let you in, or the meeting ended.'); } };
  ws.onmessage = (ev) => onMsg(JSON.parse(ev.data));
});

// ---------- signalling ----------
let waitingIn = false;
function knock(k) {
  if ($(`knock-${k.id}`)) return;
  const row = document.createElement('div'); row.className = 'row knock'; row.id = `knock-${k.id}`;
  const t = document.createElement('span'); t.textContent = `${k.name} wants to join`;
  const yes = document.createElement('button'); yes.textContent = 'Admit'; yes.addEventListener('click', () => send({ type: 'admit', to: k.id }));
  const no = document.createElement('button'); no.className = 'danger'; no.textContent = 'Deny'; no.addEventListener('click', () => send({ type: 'deny', to: k.id }));
  row.append(t, yes, no); $('m-knocks').append(row);
}
function onMsg(m) {
  if (m.type === 'waiting') { waitingIn = true; return say('Waiting for the host to let you in…'); }
  if (m.type === 'denied') { waitingIn = false; $('m-join').disabled = true; return say('The host did not let you in.'); }
  if (m.type === 'knock') return knock(m);
  if (m.type === 'knock-gone') return $(`knock-${m.id}`)?.remove();
  if (m.type === 'welcome') return enter(m, $('m-name').value.trim() || 'Guest');
  if (m.type === 'joined') { peers.set(m.id, mkPeer(m.id, m.name, m.host)); layout(); announce(); if (handUp) send({ type: 'hand', on: true }); return; } // they will call us; tell them our mic / camera / screen state
  if (m.type === 'left') return dropPeer(m.id);
  if (m.type === 'signal') return onSignal(m.from, m.signal);
  if (m.type === 'chat') return addChat(m);
  if (m.type === 'react') { const p = peers.get(m.id === me.id ? 0 : m.id); if (p) { p.react = m.emoji; label(p); clearTimeout(p.reactT); p.reactT = setTimeout(() => { p.react = ''; label(p); }, 3500); } return; }
  if (m.type === 'hand') { const p = m.id === me.id ? null : peers.get(m.id); if (p) { p.hand = m.on; label(p); } return; }
  if (m.type === 'state') { const p = peers.get(m.id); if (p) { p.cam = m.cam; p.mic = m.mic; p.screen = m.screen; label(p); if (m.screen) pin(m.id); else if (pinned === m.id) pin(null); } return; }
  if (m.type === 'mute') { if (micOn) toggleMic(); say('The host muted you.'); return; }
  if (m.type === 'locked') { locked = m.on; $('m-lock').textContent = locked ? 'Unlock room' : 'Lock room'; return; }
  if (m.type === 'kicked') return leaveUi('You were removed by the host.');
  if (m.type === 'ended') { if (!me) { waitingIn = false; return say('The meeting ended.'); } return leaveUi('The host ended the meeting.'); }
  if (m.type === 'error') return say(m.message);
}

function enter(m, name) {
  me = { id: m.id, host: m.host, name }; locked = m.locked; waitingIn = false; $('m-knocks').replaceChildren(); (m.waiting || []).forEach(knock);
  $('m-lobby').classList.add('hidden'); $('m-room').classList.remove('hidden'); $('m-room-title').textContent = m.title;
  document.querySelectorAll('.host-only').forEach((e) => e.classList.toggle('hidden', !m.host));
  $('m-lock').textContent = locked ? 'Unlock room' : 'Lock room';
  camTrack = media.getVideoTracks()[0] || null;
  if (!camTrack) { camOn = false; $('m-cam').disabled = true; }
  const mine = mkPeer(0, `${name} (you)`, m.host); mine.stream = media; mine.video.srcObject = media; mine.video.muted = true; mine.local = true; mine.cam = camOn; peers.set(0, mine);
  for (const p of m.peers) { const q = mkPeer(p.id, p.name, p.host); q.hand = p.hand; peers.set(p.id, q); call(p.id); }
  layout(); addMix(media, 0); announce();
}
const announce = () => send({ type: 'state', mic: micOn, cam: camOn, screen: !!screenStream });

function pcFor(id) {
  const p = peers.get(id); if (p.pc) return p.pc;
  const pc = new RTCPeerConnection({ iceServers: ICE }); p.pc = pc;
  for (const t of media.getTracks()) { const sender = pc.addTrack(t, media); if (t.kind === 'video' && screenStream) sender.replaceTrack(screenStream.getVideoTracks()[0]).catch(() => {}); } // someone joining during a screen share gets the screen
  pc.onicecandidate = (e) => { if (e.candidate) send({ to: id, signal: { candidate: e.candidate } }); };
  pc.ontrack = (e) => { const s = e.streams[0] || new MediaStream([e.track]); p.stream = s; p.video.srcObject = s; addMix(s, id); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') say(`Connection to ${p.name} failed (their network may block direct calls).`); };
  return pc;
}
async function call(id) {
  const pc = pcFor(id); const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  send({ to: id, signal: { sdp: pc.localDescription } });
}
// Signals for one person are handled strictly one after another: an ICE candidate that arrives while
// the offer is still being applied would otherwise be thrown away and the call could fail to connect.
function onSignal(from, sig) {
  const p = peers.get(from); if (!p) return;
  p.q = (p.q || Promise.resolve()).then(() => applySignal(from, sig)).catch(() => {});
}
async function applySignal(from, sig) {
  if (!peers.has(from)) return;
  const pc = pcFor(from);
  if (sig.sdp) {
    await pc.setRemoteDescription(sig.sdp);
    if (sig.sdp.type === 'offer') { const a = await pc.createAnswer(); await pc.setLocalDescription(a); send({ to: from, signal: { sdp: pc.localDescription } }); }
  } else if (sig.candidate) await pc.addIceCandidate(sig.candidate).catch(() => {});
}
function dropPeer(id) {
  const p = peers.get(id); if (!p) return;
  try { p.pc?.close(); } catch { /* ignore */ }
  p.tile.remove(); peers.delete(id); mixSrc.get(id)?.disconnect(); mixSrc.delete(id);
  if (pinned === id) pinned = null; layout();
}

// ---------- tiles ----------
function mkPeer(id, name, host) {
  const tile = document.createElement('div'); tile.className = 'mtile';
  const video = document.createElement('video'); video.autoplay = true; video.playsInline = true;
  const nm = document.createElement('span'); nm.className = 'mname';
  const ctl = document.createElement('div'); ctl.className = 'mctl';
  const pinBtn = document.createElement('button'); pinBtn.className = 'ghost'; pinBtn.textContent = 'Pin'; pinBtn.addEventListener('click', () => pin(pinned === id ? null : id)); ctl.append(pinBtn);
  if (me?.host && id !== 0) addHostBtns(ctl, id);
  tile.append(video, nm, ctl);
  const p = { id, name, host, hand: false, cam: true, mic: true, screen: false, tile, video, nm, ctl, stream: null, pc: null };
  $('m-grid').append(tile); label(p); return p;
}
function addHostBtns(ctl, id) {
  const mute = document.createElement('button'); mute.className = 'ghost'; mute.textContent = 'Mute'; mute.addEventListener('click', () => send({ type: 'mute', to: id }));
  const kick = document.createElement('button'); kick.className = 'danger'; kick.textContent = 'Remove'; kick.addEventListener('click', () => { if (confirm('Remove this person?')) send({ type: 'kick', to: id }); });
  ctl.append(mute, kick);
}
function label(p) {
  p.nm.textContent = `${p.react ? `${p.react} ` : ''}${p.host ? '★ ' : ''}${p.name}${p.hand ? ' ✋' : ''}${p.mic === false ? ' 🔇' : ''}`;
  p.tile.classList.toggle('camoff', p.cam === false); p.tile.classList.toggle('screen', !!p.screen);
}
function pin(id) { pinned = id; layout(); }
function layout() {
  const n = peers.size; $('m-count').textContent = `${n} in meeting`;
  const g = $('m-grid'); g.className = `mgrid c${n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4}`;
  if (pinned !== null && !peers.has(pinned)) pinned = null;
  for (const [pid, p] of peers) p.tile.classList.toggle('pinned', pid === pinned);
}

// ---------- controls ----------
function toggleMic() {
  micOn = !micOn; media.getAudioTracks().forEach((t) => { t.enabled = micOn; });
  $('m-mic').textContent = micOn ? 'Mute' : 'Unmute'; const mine = peers.get(0); if (mine) { mine.mic = micOn; label(mine); } announce();
}
$('m-mic').addEventListener('click', toggleMic);
$('m-cam').addEventListener('click', () => {
  if (!camTrack) return; camOn = !camOn; camTrack.enabled = camOn;
  $('m-cam').textContent = camOn ? 'Camera off' : 'Camera on'; const mine = peers.get(0); if (mine && !screenStream) { mine.cam = camOn; label(mine); } announce();
});
$('m-hand').addEventListener('click', () => { handUp = !handUp; $('m-hand').textContent = handUp ? 'Lower hand' : 'Raise hand'; send({ type: 'hand', on: handUp }); const mine = peers.get(0); mine.hand = handUp; label(mine); });
$('m-chat-btn').addEventListener('click', () => $('m-side').classList.toggle('hidden'));
$('m-chat-form').addEventListener('submit', (e) => { e.preventDefault(); const t = $('m-chat-text').value.trim(); if (t) send({ type: 'chat', text: t }); $('m-chat-text').value = ''; });
function addChat(m) {
  const li = document.createElement('li'); const d = document.createElement('div'); d.className = 'grow';
  d.append(`${m.name}: ${m.text}`); li.append(d); $('m-chat').append(li); li.scrollIntoView({ block: 'end' });
  if ($('m-side').classList.contains('hidden')) $('m-chat-btn').textContent = 'Chat •';
}
$('m-chat-btn').addEventListener('click', () => { $('m-chat-btn').textContent = 'Chat'; });
$('m-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(location.href); say('Invite link copied.'); } catch { prompt('Copy this link', location.href); } });

async function replaceVideo(track) {
  for (const p of peers.values()) { const s = p.pc?.getSenders().find((x) => x.track?.kind === 'video'); if (s && track) await s.replaceTrack(track).catch(() => {}); }
}
$('m-share').addEventListener('click', async () => {
  if (screenStream) return stopShare();
  if (!camTrack) return say('Screen sharing needs a camera connection. Rejoin with the camera allowed.');
  try { screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch { return; }
  const t = screenStream.getVideoTracks()[0]; t.onended = stopShare;
  await replaceVideo(t); const mine = peers.get(0); mine.video.srcObject = screenStream; mine.screen = true; mine.cam = true; label(mine);
  $('m-share').textContent = 'Stop sharing'; announce(); pin(0);
});
async function stopShare() {
  screenStream?.getTracks().forEach((t) => t.stop()); screenStream = null;
  if (camTrack) await replaceVideo(camTrack);
  const mine = peers.get(0); if (mine) { mine.video.srcObject = media; mine.screen = false; mine.cam = camOn; label(mine); }
  $('m-share').textContent = 'Share screen'; announce();
}
for (const em of ['👍', '👏', '❤️', '😂', '🎉']) { const b = document.createElement('button'); b.className = 'ghost'; b.textContent = em; b.addEventListener('click', () => send({ type: 'react', emoji: em })); $('m-reacts').append(b); }
$('m-muteall').addEventListener('click', () => send({ type: 'mute-all' }));
$('m-lock').addEventListener('click', () => send({ type: 'lock', on: !locked }));
$('m-end').addEventListener('click', () => { if (confirm('End the meeting for everyone?')) { send({ type: 'end' }); leaveUi('Meeting ended.'); } });
$('m-leave').addEventListener('click', () => leaveUi('You left the meeting.'));

function leaveUi(msg) {
  stopRecording(); stopLive();
  clearInterval(drawTimer); drawTimer = 0;
  for (const p of peers.values()) try { p.pc?.close(); } catch { /* ignore */ }
  peers.clear(); $('m-grid').replaceChildren(); me = null;
  try { ws?.close(); } catch { /* ignore */ }
  media?.getTracks().forEach((t) => t.stop()); screenStream?.getTracks().forEach((t) => t.stop()); media = null; screenStream = null;
  $('m-room').classList.add('hidden'); $('m-lobby').classList.remove('hidden'); $('m-join').disabled = true;
  $('m-info').textContent = `${msg} Refresh the page to join again.`; $('m-msg').textContent = '';
}

// ---------- mixed output: one canvas + one audio mix of everyone (for recording and live) ----------
function addMix(stream, id) {
  if (!stream.getAudioTracks().length) return;
  mixCtx ||= new AudioContext(); mixDest ||= mixCtx.createMediaStreamDestination();
  mixSrc.get(id)?.disconnect();
  const src = mixCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
  src.connect(mixDest); mixSrc.set(id, src);
}
function drawFrame() {
  const cv = $('m-canvas'); const ctx = cv.getContext('2d');
  ctx.fillStyle = '#0b0d16'; ctx.fillRect(0, 0, W, H);
  const list = [...peers.entries()].filter(([, p]) => p.video.videoWidth || p.cam === false);
  if (!list.length) return;
  const sp = pinned !== null && peers.has(pinned) ? pinned : (list.find(([, p]) => p.screen)?.[0] ?? null);
  const tile = (p, x, y, w, h) => {
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    if (p.cam !== false && p.video.videoWidth) {
      const vw = p.video.videoWidth; const vh = p.video.videoHeight;
      const s = p.screen ? Math.min(w / vw, h / vh) : Math.max(w / vw, h / vh);
      ctx.drawImage(p.video, x + (w - vw * s) / 2, y + (h - vh * s) / 2, vw * s, vh * s);
    } else { ctx.fillStyle = '#1b2033'; ctx.fillRect(x, y, w, h); ctx.fillStyle = '#fff'; ctx.font = `${Math.round(h / 3)}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText((p.name[0] || '?').toUpperCase(), x + w / 2, y + h / 2 + h / 10); ctx.textAlign = 'left'; }
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x + 8, y + h - 36, Math.min(w - 16, 28 + p.name.length * 14), 28);
    ctx.fillStyle = '#fff'; ctx.font = '18px sans-serif'; ctx.fillText(`${p.name.replace(' (you)', '')}${p.hand ? ' ✋' : ''}`, x + 16, y + h - 16);
    ctx.restore();
  };
  if (sp != null) {
    const main = peers.get(sp); const rest = list.filter(([id]) => id !== sp).map(([, p]) => p);
    const stripW = rest.length ? 260 : 0; tile(main, 0, 0, W - stripW, H);
    const th = rest.length ? Math.min(146, H / rest.length) : 0; rest.forEach((p, i) => tile(p, W - stripW + 4, i * th, stripW - 4, th - 4));
  } else {
    const n = list.length; const cols = Math.ceil(Math.sqrt(n)); const rows = Math.ceil(n / cols); const w = W / cols; const h = H / rows;
    list.forEach(([, p], i) => tile(p, (i % cols) * w + 2, Math.floor(i / cols) * h + 2, w - 4, h - 4));
  }
}
function ensureDraw() { if (!drawTimer) drawTimer = setInterval(drawFrame, 40); }
function outStream() {
  ensureDraw(); mixCtx ||= new AudioContext(); mixDest ||= mixCtx.createMediaStreamDestination(); mixCtx.resume();
  const s = $('m-canvas').captureStream(30); mixDest.stream.getAudioTracks().forEach((t) => s.addTrack(t)); return s;
}
const pickMime = () => ['video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm'].find((m) => window.MediaRecorder?.isTypeSupported(m)) || '';

// ---------- recording ----------
let srvRec = null; let recSock = null; let srvSaved = '';
$('m-rec').addEventListener('click', () => (recorder ? stopRecording() : startRecording()));
function startRecording() {
  const mime = pickMime(); if (!mime) return say('This browser cannot record. Use Chrome or Edge.');
  recChunks = []; recorder = new MediaRecorder(outStream(), { mimeType: mime, videoBitsPerSecond: 3_000_000, audioBitsPerSecond: 128_000 });
  // The server keeps its own copy as it is recorded (safe if this tab closes); it appears under Recordings.
  srvSaved = ''; srvRec = null;
  try {
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/record/ws`); sock.binaryType = 'arraybuffer';
    sock.onopen = () => sock.send(JSON.stringify({ type: 'start', title: $('m-room-title').textContent }));
    sock.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.type === 'ready') srvRec = sock; else if (m.type === 'saved') { srvSaved = 'Also saved on the server: dashboard > Recordings.'; $('m-rec-msg').textContent = srvSaved; } else if (m.type === 'error') say(`Server copy: ${m.message}`); };
    sock.onclose = () => { if (srvRec === sock) srvRec = null; };
    recSock = sock;
  } catch { /* local recording still works */ }
  recorder.ondataavailable = async (e) => { if (!e.data.size) return; recChunks.push(e.data); if (srvRec?.readyState === 1 && srvRec.bufferedAmount < 16 * 1024 * 1024) srvRec.send(await e.data.arrayBuffer()); };
  recorder.onstop = () => {
    $('m-rec-badge').classList.add('hidden'); $('m-rec').textContent = 'Record'; recorder = null;
    setTimeout(() => { try { if (recSock?.readyState === 1) recSock.send(JSON.stringify({ type: 'stop' })); } catch { /* ignore */ } }, 300);
    if (!recChunks.length) return;
    recBlob = new Blob(recChunks, { type: 'video/webm' }); recChunks = [];
    const a = $('m-rec-dl'); if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(recBlob); a.download = `meeting-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.webm`;
    $('m-rec-save').classList.toggle('hidden', !me?.host); $('m-rec-msg').textContent = srvSaved; $('m-rec-panel').classList.remove('hidden');
  };
  recorder.start(2000); $('m-rec-badge').classList.remove('hidden'); $('m-rec').textContent = 'Stop recording';
  say('Recording. Keep this tab open.');
}
function stopRecording() { if (recorder && recorder.state !== 'inactive') recorder.stop(); }
$('m-rec-close').addEventListener('click', () => $('m-rec-panel').classList.add('hidden'));
$('m-rec-save').addEventListener('click', async () => {
  if (!recBlob) return; const file = new File([recBlob], $('m-rec-dl').download, { type: 'video/webm' });
  $('m-rec-save').disabled = true; const out = $('m-rec-msg');
  try {
    const cr = await fetch('/api/uploads', { method: 'POST', credentials: 'same-origin', headers: HDR, body: JSON.stringify({ filename: file.name, size: file.size }) });
    const c = await cr.json(); if (!cr.ok) throw new Error(c.error || `Error ${cr.status}`);
    let off = 0;
    while (off < file.size) {
      const r = await fetch(`/api/uploads/${c.id}?offset=${off}`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-requested-with': 'vivid' }, body: file.slice(off, Math.min(off + c.chunkSize, file.size)) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
      off = d.received; out.textContent = `Saving… ${Math.round((off / file.size) * 100)}%`;
    }
    const f = await fetch(`/api/uploads/${c.id}/complete`, { method: 'POST', credentials: 'same-origin', headers: HDR }); if (!f.ok) throw new Error('Could not finish saving');
    out.textContent = 'Saved. Open the dashboard: Videos & schedule. There you can play it live to your destinations or schedule it.';
  } catch (e) { out.textContent = `Could not save: ${e.message}`; }
  $('m-rec-save').disabled = false;
});

// ---------- webinar: go live ----------
$('m-golive').addEventListener('click', async () => {
  $('m-live-panel').classList.remove('hidden'); const box = $('m-dests'); box.textContent = 'Loading…';
  try {
    const r = await fetch('/api/status', { credentials: 'same-origin', headers: { 'x-requested-with': 'vivid' } }); const { destinations } = await r.json();
    box.replaceChildren(); const on = destinations.filter((d) => d.enabled);
    if (!on.length) box.textContent = 'No enabled destination. Add one in the dashboard first.';
    for (const d of on) { const l = document.createElement('label'); const i = document.createElement('input'); i.type = 'checkbox'; i.value = d.id; i.checked = true; l.append(i, ` ${d.name}`); box.append(l); }
  } catch { box.textContent = 'Could not load destinations.'; }
});
$('m-live-close').addEventListener('click', () => $('m-live-panel').classList.add('hidden'));
$('m-live-start').addEventListener('click', () => {
  if (live) return; const ids = [...$('m-dests').querySelectorAll('input:checked')].map((i) => Number(i.value));
  if (!ids.length) return $('m-live-msg').textContent = 'Tick at least one destination.';
  const mime = pickMime(); if (!mime) return $('m-live-msg').textContent = 'This browser cannot stream. Use Chrome or Edge.';
  const height = Number($('m-quality').value); const stream = outStream();
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/studio/ws`); sock.binaryType = 'arraybuffer';
  live = { sock, rec: null }; $('m-live-msg').textContent = 'Connecting…'; $('m-live-start').disabled = true;
  sock.onopen = () => sock.send(JSON.stringify({ type: 'start', audio: true, height, portrait: false, dest_ids: ids }));
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'ready') {
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: { 480: 1_500_000, 720: 3_000_000, 1080: 5_000_000 }[height], audioBitsPerSecond: 128_000 });
      rec.ondataavailable = async (e) => { if (e.data.size && sock.readyState === 1) { if (sock.bufferedAmount > 8 * 1024 * 1024) { $('m-live-msg').textContent = 'Your internet is too slow for this quality. Choose 480p.'; return; } sock.send(await e.data.arrayBuffer()); } };
      rec.start(1000); live.rec = rec;
      $('m-live-msg').textContent = 'You are live. Everyone in the meeting is on the stream.'; $('m-live-badge').classList.remove('hidden'); $('m-live-stop').classList.remove('hidden');
    } else if (m.type === 'error') { $('m-live-msg').textContent = m.message; stopLive(); }
    else if (m.type === 'ended') stopLive();
  };
  sock.onclose = () => stopLive(); sock.onerror = () => { $('m-live-msg').textContent = 'Connection problem.'; };
});
function stopLive() {
  if (!live) return; const l = live; live = null;
  try { if (l.rec && l.rec.state !== 'inactive') l.rec.stop(); } catch { /* ignore */ }
  try { if (l.sock.readyState === 1) { l.sock.send(JSON.stringify({ type: 'stop' })); l.sock.close(); } } catch { /* ignore */ }
  $('m-live-badge').classList.add('hidden'); $('m-live-stop').classList.add('hidden'); $('m-live-start').disabled = false;
  if (!$('m-live-msg').textContent.startsWith('Your') && !$('m-live-msg').textContent.includes('problem')) $('m-live-msg').textContent = 'Live stopped.';
}
$('m-live-stop').addEventListener('click', stopLive);

window.addEventListener('beforeunload', (e) => { if (recorder || live) { e.preventDefault(); e.returnValue = ''; } });
lobby();
