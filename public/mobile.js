// A small "camera to destinations" page for phones. Uses the same server path as the browser studio.
const $ = (id) => document.getElementById(id);
const say = (m) => { $('p-msg').textContent = m; };
let media = null; let facing = 'user'; let live = null; let wake = null; let timer = 0;

async function openCam() {
  media?.getTracks().forEach((t) => t.stop());
  try {
    media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: { echoCancellation: true, noiseSuppression: true } });
    $('p-video').srcObject = media; say('');
  } catch (e) { say(`Camera/mic not available: ${e.message}`); }
}
async function init() {
  const me = await fetch('/api/me', { credentials: 'same-origin', headers: { 'x-requested-with': 'vivid' } }).catch(() => null);
  if (!me?.ok) { $('p-login').classList.remove('hidden'); return; }
  $('p-app').classList.remove('hidden');
  const r = await fetch('/api/status', { credentials: 'same-origin', headers: { 'x-requested-with': 'vivid' } });
  const { destinations } = await r.json(); const on = destinations.filter((d) => d.enabled); const box = $('p-dests');
  if (!on.length) box.textContent = 'No enabled destination. Add one in the dashboard first.';
  for (const d of on) { const l = document.createElement('label'); const i = document.createElement('input'); i.type = 'checkbox'; i.value = d.id; i.checked = true; l.append(i, ` ${d.name}`); box.append(l); }
  await openCam();
}
$('p-flip').addEventListener('click', () => { if (live) return say('Stop the live to flip the camera.'); facing = facing === 'user' ? 'environment' : 'user'; openCam(); });
$('p-mic').addEventListener('click', () => { const t = media?.getAudioTracks()[0]; if (!t) return; t.enabled = !t.enabled; $('p-mic').textContent = t.enabled ? 'Mute mic' : 'Unmute mic'; });

const mime = () => ['video/webm;codecs=vp8,opus', 'video/webm;codecs=h264,opus', 'video/webm'].find((m) => window.MediaRecorder?.isTypeSupported(m)) || '';
$('p-start').addEventListener('click', async () => {
  if (live || !media) return;
  const ids = [...$('p-dests').querySelectorAll('input:checked')].map((i) => Number(i.value));
  if (!ids.length) return say('Tick at least one destination.');
  const type = mime(); if (!type) return say('This browser cannot stream. Use Chrome on Android (iPhone Safari is not supported).');
  const s = media.getVideoTracks()[0]?.getSettings() || {}; const height = Number($('p-quality').value);
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/studio/ws`); sock.binaryType = 'arraybuffer';
  live = { sock, rec: null }; $('p-start').disabled = true; say('Connecting…');
  sock.onopen = () => sock.send(JSON.stringify({ type: 'start', audio: media.getAudioTracks().length > 0, height, portrait: ($('p-video').videoHeight || s.height || 0) > ($('p-video').videoWidth || s.width || 0), dest_ids: ids }));
  sock.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'ready') {
      const rec = new MediaRecorder(media, { mimeType: type, videoBitsPerSecond: height === 720 ? 2_500_000 : 1_200_000, audioBitsPerSecond: 96_000 });
      rec.ondataavailable = async (e) => { if (!e.data.size || sock.readyState !== 1) return; if (sock.bufferedAmount > 4 * 1024 * 1024) { say('Your internet is slow. Choose 480p or move to better signal.'); return; } sock.send(await e.data.arrayBuffer()); };
      rec.start(1000); live.rec = rec; const t0 = Date.now();
      $('p-badge').textContent = 'LIVE'; $('p-badge').classList.add('live'); $('p-stop').classList.remove('hidden'); say('You are live.');
      timer = setInterval(() => { const sec = Math.floor((Date.now() - t0) / 1000); $('p-time').textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; }, 1000);
      try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
    } else if (m.type === 'error') { say(m.message); stop(true); } else if (m.type === 'ended') stop(true);
  };
  sock.onclose = () => stop(true); sock.onerror = () => say('Connection problem.');
});
function stop(keepMsg) {
  if (!live) return; const l = live; live = null; clearInterval(timer);
  try { if (l.rec && l.rec.state !== 'inactive') l.rec.stop(); } catch { /* ignore */ }
  try { if (l.sock.readyState === 1) { l.sock.send(JSON.stringify({ type: 'stop' })); l.sock.close(); } } catch { /* ignore */ }
  try { wake?.release(); } catch { /* ignore */ } wake = null;
  $('p-badge').textContent = 'Off air'; $('p-badge').classList.remove('live'); $('p-stop').classList.add('hidden'); $('p-start').disabled = false; $('p-time').textContent = '';
  if (!keepMsg) say('Live stopped.');
}
$('p-stop').addEventListener('click', () => stop(false));
window.addEventListener('beforeunload', (e) => { if (live) { e.preventDefault(); e.returnValue = ''; } });
init();
