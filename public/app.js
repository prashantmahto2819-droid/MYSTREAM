const $ = (id) => document.getElementById(id);
let me = null;
let presets = [];
let pollTimer = null;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'vivid' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/login') { showLogin(); throw new Error('Please log in'); }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

// Builds elements with textContent only (never innerHTML) so user text cannot inject markup.
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'onclick') n.addEventListener('click', v);
    else if (k === 'onchange') n.addEventListener('change', v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return n;
}

function sparkline(values) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 120 28'); svg.setAttribute('width', '120'); svg.setAttribute('height', '28'); svg.setAttribute('class', 'spark');
  if (values.length < 2) return svg;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 118 + 1},${27 - (v / max) * 25}`).join(' ');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', pts); line.setAttribute('fill', 'none'); line.setAttribute('stroke', 'currentColor'); line.setAttribute('stroke-width', '1.5');
  svg.append(line);
  return svg;
}

function showLogin() {
  clearInterval(pollTimer);
  $('app').classList.add('hidden');
  $('login').classList.remove('hidden');
}

async function showApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('who').textContent = `${me.name} (${me.role})`;
  $('team-card').classList.toggle('hidden', me.role !== 'admin');
  presets = (await api('GET', '/api/presets')).presets;
  const sel = $('platform');
  sel.replaceChildren(...presets.map((p) => el('option', { value: p.id }, p.label)));
  applyPreset();
  $('sched-start').value = defaultStart();
  await loadSettings();
  await refresh();
  loadConnections().catch(() => {});
  clearInterval(pollTimer);
  pollTimer = setInterval(() => refresh().catch(() => {}), 3000);
}

function applyPreset() {
  const p = presets.find((x) => x.id === $('platform').value);
  if (p && p.url) $('rtmp-url').value = p.url;
}

const STATUS_LABEL = { idle: 'Idle', starting: 'Starting…', live: 'Live', error: 'Error' };

async function refresh() {
  const s = await api('GET', '/api/status');
  $('ingest-url').value = s.ingest.url;
  $('ingest-key').value = s.ingest.key;
  const badge = $('ingest-badge');
  badge.textContent = s.ingest.live ? 'Receiving your stream' : 'Not receiving';
  badge.className = 'badge' + (s.ingest.live ? ' live' : '');
  $('mtx-badge').classList.toggle('hidden', s.mediamtxOk !== false);
  refreshHome(s);
  $('standby-banner').classList.toggle('hidden', !s.standby?.active);

  const list = $('dest-list');
  list.replaceChildren(...s.destinations.map((d) => {
    const st = d.status;
    const info = el('div', { class: 'grow' },
      el('div', {}, d.name, d.group_name ? el('span', { class: 'badge' }, d.group_name) : '', me.role === 'admin' && d.user_id !== me.id ? ' (other user)' : ''),
      el('div', { class: 'sub' }, d.rtmp_url),
      d.error ? el('div', { class: 'sub err-text' }, d.error) : '',
      d.stats ? el('div', { class: 'sub' }, `${Math.round(d.stats.bitrateKbps || 0)} kbps · speed ${(d.stats.speed || 0).toFixed(2)}x`) : '',
      d.history?.length > 1 ? sparkline(d.history) : '');
    const toggle = el('label', { class: 'switch' },
      el('input', { type: 'checkbox', ...(d.enabled ? { checked: '' } : {}),
        onchange: async (e) => {
          try { await api('PATCH', `/api/destinations/${d.id}`, { enabled: e.target.checked }); await refresh(); }
          catch (err) { alert(err.message); await refresh(); }
        } }),
      'On');
    return el('li', {}, info,
      el('span', { class: `badge ${st}` }, d.enabled ? STATUS_LABEL[st] : 'Off'),
      toggle,
      el('button', { class: 'ghost', onclick: async () => {
        const g = prompt('Group name (for example "News" or "All channels"). Leave empty to remove.', d.group_name || '');
        if (g === null) return;
        try { await api('PATCH', `/api/destinations/${d.id}`, { group_name: g }); await refresh(); } catch (err) { alert(err.message); }
      } }, 'Group'),
      el('button', { class: 'danger', onclick: async () => {
        if (!confirm(`Delete "${d.name}"?`)) return;
        try { await api('DELETE', `/api/destinations/${d.id}`); await refresh(); } catch (err) { alert(err.message); }
      } }, 'Delete'));
  }));
  $('dest-empty').classList.toggle('hidden', s.destinations.length > 0);

  const a = await api('GET', '/api/activity');
  $('activity').replaceChildren(...a.activity.slice(0, 30).map((x) =>
    el('li', {}, el('span', { class: 'sub' }, x.ts), el('span', { class: 'grow' }, `${x.user_name || 'system'} · ${x.action.replace(/_/g, ' ')}${x.detail ? ' — ' + x.detail : ''}`))));

  try {
    const an = await api('GET', '/api/analytics'); const max = Math.max(1, ...an.days.map((d) => d.minutes));
    $('analytics').replaceChildren(...an.days.slice().reverse().map((d) => {
      const bar = el('span', { class: 'bar' }); bar.style.width = `${Math.round((d.minutes / max) * 100)}%`;
      return el('li', {}, el('span', { class: 'sub' }, d.date), el('span', { class: 'grow' }, `${d.lives} live${d.lives === 1 ? '' : 's'}, ${d.minutes} min${d.peak ? `, peak ${d.peak} viewers` : ''}`), el('span', { class: 'barbox' }, bar));
    }));
    $('analytics-total').textContent = `Total: ${an.totals.lives} lives, ${an.totals.minutes} minutes streamed from the browser studio.${an.totals.peak ? ` Best viewer peak: ${an.totals.peak}.` : ''}`;
  } catch { /* analytics is optional */ }
  await Promise.all([refreshVideos(), refreshSchedules(), refreshStorage(), refreshRecordings(), refreshEvents(), refreshMeetings(), refreshReadiness()]);
  renderScheduleChoices(s.destinations);
  if (me.role === 'admin') await refreshUsers();
}

// ---------- videos, upload, schedules ----------
const fmtBytes = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);
const fmtDur = (s) => {
  if (!s) return '';
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = Math.round(s % 60);
  return h ? `${h}h ${m}m` : `${m}m ${sec}s`;
};
const fmtTime = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
let videoCache = [];
let pickedVideos = []; // ids in the order they were ticked
let uploading = false;

async function refreshStorage() {
  const s = await api('GET', '/api/storage');
  $('storage').textContent = `Your storage: ${fmtBytes(s.usedBytes)} of ${fmtBytes(s.quotaBytes)} · Server free space: ${fmtBytes(s.freeBytes)}`;
}

let clipVideo = null;
const toSec = (t) => { const p = String(t).trim().split(':').map(Number); return p.some((n) => !Number.isFinite(n)) ? NaN : p.reduce((a, n) => a * 60 + n, 0); };
$('clip-form').addEventListener('submit', async (e) => {
  e.preventDefault(); $('clip-error').textContent = '';
  const f = new FormData(e.target);
  try {
    await api('POST', `/api/videos/${clipVideo.id}/clip`, { start: toSec(f.get('start')), duration: Number(f.get('duration')), vertical: f.get('vertical') === 'on' });
    closeDlg('dlg-clip'); await refresh();
  } catch (err) { $('clip-error').textContent = err.message; }
});

async function refreshVideos() {
  const { videos } = await api('GET', '/api/videos');
  videoCache = videos;
  const label = { uploading: 'Uploading', processing: 'Preparing…', ready: 'Ready', failed: 'Failed' };
  const cls = { uploading: 'starting', processing: 'starting', ready: 'live', failed: 'error' };
  $('video-list').replaceChildren(...videos.map((v) => el('li', {},
    el('div', { class: 'grow' }, v.title,
      el('div', { class: 'sub' }, [fmtBytes(v.size || v.expected_size), fmtDur(v.duration), v.width ? `${v.width}x${v.height}` : ''].filter(Boolean).join(' · ')),
      v.error ? el('div', { class: 'sub err-text' }, v.error) : ''),
    el('span', { class: `badge ${cls[v.status]}` }, label[v.status]),
    v.status === 'ready' ? el('button', { class: 'ghost', onclick: () => { clipVideo = v; $('clip-title').textContent = `${v.title} (${fmtDur(v.duration)})`; $('clip-error').textContent = ''; $('dlg-clip').showModal(); } }, 'Make clip') : '',
    v.status === 'ready' ? el('a', { class: 'btnlink', href: `/api/videos/${v.id}/download` }, 'Download') : '',
    el('button', { class: 'danger', ...(v.status === 'processing' || v.in_use ? { disabled: '' } : {}),
      onclick: async () => {
        if (!confirm(`Delete "${v.title}"?`)) return;
        try { await api('DELETE', `/api/videos/${v.id}`); await refresh(); } catch (err) { alert(err.message); }
      } }, 'Delete'))));
  $('video-empty').classList.toggle('hidden', videos.length > 0);
  renderVideoChoices();
}

function renderVideoChoices() {
  const ready = videoCache.filter((v) => v.status === 'ready' && v.user_id === me.id);
  pickedVideos = pickedVideos.filter((id) => ready.some((v) => v.id === id));
  const box = $('sched-videos');
  const sig = ready.map((v) => v.id).join(',');
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.replaceChildren(...ready.map((v) => el('label', {},
      el('input', { type: 'checkbox', value: v.id, ...(pickedVideos.includes(v.id) ? { checked: '' } : {}),
        onchange: (e) => {
          pickedVideos = pickedVideos.filter((id) => id !== v.id);
          if (e.target.checked) pickedVideos.push(v.id);
          renderVideoChoices();
        } }),
      el('span', { 'data-title': v.id }, v.title))));
    if (!ready.length) box.replaceChildren(el('span', { class: 'sub' }, 'No ready videos yet.'));
  }
  box.querySelectorAll('[data-title]').forEach((sp) => {
    const v = ready.find((x) => x.id === Number(sp.dataset.title));
    const pos = pickedVideos.indexOf(v.id);
    sp.textContent = `${pos >= 0 ? `${pos + 1}. ` : ''}${v.title}${v.duration ? ` (${fmtDur(v.duration)})` : ''}`;
  });
}

function renderScheduleChoices(dests) {
  const mine = dests.filter((d) => d.user_id === me.id);
  const box = $('sched-dests');
  const sig = mine.map((d) => `${d.id}:${d.name}:${d.group_name}`).join(',');
  if (box.dataset.sig === sig) return;
  const checked = new Set([...box.querySelectorAll('input:checked')].map((i) => Number(i.value)));
  box.dataset.sig = sig;
  const groups = [...new Set(mine.map((d) => d.group_name).filter(Boolean))];
  box.replaceChildren(
    ...groups.map((g) => el('button', { type: 'button', class: 'ghost', onclick: () => {
      const inputs = [...box.querySelectorAll('input')].filter((i) => mine.find((d) => d.id === Number(i.value))?.group_name === g);
      const all = inputs.every((i) => i.checked); inputs.forEach((i) => { i.checked = !all; });
    } }, `Group: ${g}`)),
    ...mine.map((d) => el('label', {},
      el('input', { type: 'checkbox', value: d.id, ...(checked.has(d.id) ? { checked: '' } : {}) }), d.name)));
  if (!mine.length) box.replaceChildren(el('span', { class: 'sub' }, 'Add a destination first.'));
}

async function refreshSchedules() {
  const { schedules } = await api('GET', '/api/schedules');
  const label = { scheduled: 'Scheduled', running: 'Live now', done: 'Finished', failed: 'Failed', missed: 'Missed', cancelled: 'Cancelled' };
  const cls = { scheduled: 'starting', running: 'live', done: '', failed: 'error', missed: 'error', cancelled: '' };
  $('schedule-list').replaceChildren(...schedules.map((s) => el('li', {},
    el('div', { class: 'grow' }, s.title,
      el('div', { class: 'sub' }, `${fmtTime(s.start_at)} · ${s.videos.join(', ')}${s.loop_count === 0 ? ' · repeats until stopped' : s.loop_count > 1 ? ` · ×${s.loop_count}` : ''}${s.repeat ? ` · every ${s.repeat === 'weekly' ? 'week' : 'day'}` : ''}`),
      s.error ? el('div', { class: 'sub err-text' }, s.error) : ''),
    el('span', { class: `badge ${cls[s.status]}` }, label[s.status]),
    s.status === 'scheduled' || s.status === 'running'
      ? el('button', { class: 'danger', onclick: async () => {
        if (!confirm(s.status === 'running' ? 'Stop this live now?' : 'Cancel this schedule?')) return;
        try { await api('POST', `/api/schedules/${s.id}/cancel`); await refresh(); } catch (err) { alert(err.message); }
      } }, s.status === 'running' ? 'Stop' : 'Cancel')
      : '')));
  $('schedule-empty').classList.toggle('hidden', schedules.length > 0);
}

class FatalUploadError extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends the file in chunks; after a network drop it asks the server how much it has and continues from there.
async function uploadFile(file, onProgress) {
  const { id, chunkSize } = await api('POST', '/api/uploads', { filename: file.name, size: file.size });
  let offset = 0;
  while (offset < file.size) {
    let tries = 0;
    for (;;) {
      try {
        const res = await fetch(`/api/uploads/${id}?offset=${offset}`, {
          method: 'PUT', credentials: 'same-origin',
          headers: { 'content-type': 'application/octet-stream', 'x-requested-with': 'vivid' },
          body: file.slice(offset, Math.min(offset + chunkSize, file.size)),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && Number.isInteger(data.received)) { offset = data.received; break; }
        if (!res.ok) {
          if (res.status < 500) throw new FatalUploadError(data.error || `Error ${res.status}`);
          throw new Error(data.error || `Error ${res.status}`);
        }
        offset = data.received;
        break;
      } catch (e) {
        if (e instanceof FatalUploadError || (tries += 1) > 8) throw e;
        await sleep(Math.min(2000 * tries, 15000));
        try { offset = (await api('GET', `/api/uploads/${id}`)).received; } catch { /* retry */ }
      }
    }
    onProgress(offset / file.size);
  }
  await api('POST', `/api/uploads/${id}/complete`);
}

const closeDlg = (id) => { const d = $(id); if (d?.open) d.close(); };
$('upload-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (uploading) return;
  const file = e.target.elements.file.files[0];
  if (!file) return;
  uploading = true;
  const bar = $('upload-progress');
  $('upload-btn').disabled = true;
  $('upload-status').textContent = 'Uploading… keep this page open.';
  bar.classList.remove('hidden'); bar.value = 0;
  try {
    await uploadFile(file, (p) => { bar.value = Math.round(p * 100); $('upload-status').textContent = `Uploading… ${Math.round(p * 100)}%`; });
    $('upload-status').textContent = 'Uploaded. The server is checking the video (long files can take a while).';
    e.target.reset();
    setTimeout(() => closeDlg('dlg-upload'), 1200);
  } catch (err) { $('upload-status').textContent = `Upload failed: ${err.message}`; }
  uploading = false;
  $('upload-btn').disabled = false;
  bar.classList.add('hidden');
  await refresh().catch(() => {});
});

function defaultStart() {
  const d = new Date(Date.now() + 15 * 60000);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

$('schedule-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('sched-error').textContent = '';
  const f = new FormData(e.target);
  const dest_ids = [...$('sched-dests').querySelectorAll('input:checked')].map((i) => Number(i.value));
  try {
    await api('POST', '/api/schedules', {
      title: f.get('title') || undefined, video_ids: pickedVideos, start_at: new Date(f.get('start')).getTime(),
      loop_count: Number(f.get('loops')), repeat: f.get('repeat') || '', dest_ids, delete_after: f.get('delete_after') === 'on',
    });
    pickedVideos = [];
    $('sched-videos').dataset.sig = '';
    e.target.elements.title.value = '';
    closeDlg('dlg-schedule');
    await refresh();
  } catch (err) { $('sched-error').textContent = err.message; }
});

// ---- Event Q&A and polls (host side) ----
let elEvent = null; let elTimer = 0;
async function refreshEventLive() {
  if (!elEvent || !$('dlg-eventlive').open) { clearInterval(elTimer); elTimer = 0; return; }
  try {
    const [qs, polls] = await Promise.all([api('GET', `/api/events/${elEvent.id}/questions`), api('GET', `/api/events/${elEvent.id}/polls`)]);
    $('el-questions').replaceChildren(...qs.slice().reverse().map((x) => el('li', {},
      el('div', { class: 'grow' }, x.text, el('div', { class: 'sub' }, `${x.name} · ${new Date(x.created_at).toLocaleTimeString()}`)),
      el('button', { class: 'ghost', onclick: async () => { await api('DELETE', `/api/events/${elEvent.id}/questions/${x.id}`).catch(() => {}); refreshEventLive(); } }, 'Remove'))));
    $('el-q-empty').classList.toggle('hidden', qs.length > 0);
    $('el-polls').replaceChildren(...polls.map((p) => el('li', {},
      el('div', { class: 'grow' }, p.question, ...p.options.map((o, i) => el('div', { class: 'sub' }, `${o}: ${p.counts[i]}${p.total ? ` (${Math.round((p.counts[i] / p.total) * 100)}%)` : ''}`))),
      el('span', { class: `badge ${p.open ? 'live' : ''}` }, p.open ? 'Open' : 'Closed'),
      p.open ? el('button', { class: 'ghost', onclick: async () => { await api('POST', `/api/events/${elEvent.id}/polls/${p.id}/close`).catch(() => {}); refreshEventLive(); } }, 'Close') : '')));
  } catch { /* keep the last view */ }
}
function openEventLive(e) {
  elEvent = e; $('el-title').textContent = `Q&A and polls: ${e.title}`; $('el-error').textContent = '';
  $('dlg-eventlive').showModal(); refreshEventLive();
  clearInterval(elTimer); elTimer = setInterval(refreshEventLive, 5000);
}
$('el-poll-form').addEventListener('submit', async (ev) => {
  ev.preventDefault(); $('el-error').textContent = '';
  const f = new FormData(ev.target);
  try {
    await api('POST', `/api/events/${elEvent.id}/polls`, { question: f.get('question'), options: String(f.get('options')).split('\n') });
    ev.target.reset(); refreshEventLive();
  } catch (err) { $('el-error').textContent = err.message; }
});

// ---- replay, WhatsApp invite, edit meeting ----
let replayEvent = null; let invitePath = ''; let editMeeting = null;
function openReplay(e) {
  replayEvent = e; $('replay-error').textContent = '';
  const opts = [el('option', { value: '' }, 'No replay'), ...videoCache.filter((v) => v.status === 'ready').map((v) => el('option', { value: v.id }, v.title))];
  $('replay-video').replaceChildren(...opts); $('replay-video').value = e.replay_video_id ? String(e.replay_video_id) : '';
  $('dlg-replay').showModal();
}
$('replay-save').addEventListener('click', async () => {
  try { await api('POST', `/api/events/${replayEvent.id}/replay`, { video_id: $('replay-video').value || null }); closeDlg('dlg-replay'); await refreshEvents(); }
  catch (err) { $('replay-error').textContent = err.message; }
});
function openInvite(path, title) { invitePath = path; $('invite-title').textContent = `WhatsApp invite: ${title}`; $('invite-msg').textContent = ''; $('dlg-invite').showModal(); }
$('invite-send').addEventListener('click', async () => {
  try { const r = await api('POST', invitePath, { numbers: $('invite-numbers').value }); $('invite-msg').textContent = `Sending to ${r.queued} number(s). It takes about ${r.queued * 3} seconds.`; $('invite-numbers').value = ''; }
  catch (err) { $('invite-msg').textContent = err.message; }
});
function openMeetingEdit(m) {
  editMeeting = m; const f = $('meeting-edit-form'); f.reset(); f.elements.title.value = m.title; f.elements.waiting.checked = !!m.waiting; $('meeting-edit-error').textContent = '';
  $('dlg-meeting-edit').showModal();
}
$('meeting-edit-form').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target); const body = { title: f.get('title'), waiting: f.get('waiting') === 'on' };
  if (f.get('nocode') === 'on') body.passcode = ''; else if (String(f.get('passcode')).trim()) body.passcode = f.get('passcode');
  try { await api('PATCH', `/api/meetings/${editMeeting.id}`, body); closeDlg('dlg-meeting-edit'); await refreshMeetings(); }
  catch (err) { $('meeting-edit-error').textContent = err.message; }
});

// ---- Meetings ----
async function refreshMeetings() {
  const list = await api('GET', '/api/meetings');
  $('meeting-list').replaceChildren(...list.map((m) => {
    const url = `${location.origin}${m.path}`;
    return el('li', {},
      el('div', { class: 'grow' }, m.title,
        el('div', { class: 'sub' }, m.live ? `In progress · ${m.people}/${m.max} in the room` : (m.start_at ? `Planned ${new Date(m.start_at).toLocaleString()}` : 'Not started')),
        el('div', { class: 'sub' }, `${url}${m.has_code ? ' · passcode' : ''}${m.waiting ? ' · waiting room' : ''}`)),
      el('a', { class: 'btnlink', href: m.path, target: '_blank', rel: 'noopener' }, m.live ? 'Open room' : 'Start meeting'),
      el('button', { class: 'ghost', onclick: async (ev) => { try { await navigator.clipboard.writeText(url); ev.target.textContent = 'Copied'; setTimeout(() => { ev.target.textContent = 'Copy link'; }, 1200); } catch { prompt('Copy this link', url); } } }, 'Copy link'),
      el('button', { class: 'ghost', onclick: () => openMeetingEdit(m) }, 'Edit'),
      el('button', { class: 'ghost', onclick: () => openInvite(`/api/meetings/${m.id}/invite`, m.title) }, 'WhatsApp invite'),
      el('a', { class: 'btnlink', href: `/api/meetings/${m.id}/attendance.csv` }, 'Attendance'),
      el('button', { class: 'danger', onclick: async () => { if (!confirm(`Delete "${m.title}"? People inside are disconnected.`)) return; try { await api('DELETE', `/api/meetings/${m.id}`); await refreshMeetings(); } catch (err) { alert(err.message); } } }, 'Delete'));
  }));
  $('meeting-empty').classList.toggle('hidden', list.length > 0);
}
$('meeting-form').addEventListener('submit', async (e) => {
  e.preventDefault(); $('meeting-error').textContent = '';
  const f = new FormData(e.target);
  try {
    await api('POST', '/api/meetings', { title: f.get('title'), start_at: f.get('start') ? new Date(f.get('start')).getTime() : null, passcode: f.get('passcode') || '', waiting: f.get('waiting') === 'on' });
    e.target.reset(); closeDlg('dlg-meeting'); await refreshMeetings();
  } catch (err) { $('meeting-error').textContent = err.message; }
});

// ---- Events (public watch pages) ----
async function refreshHome(status) {
  try {
    const [evs, sch, rd] = await Promise.all([api('GET', '/api/events'), api('GET', '/api/schedules'), api('GET', '/api/readiness')]);
    const now = Date.now();
    const on = status.destinations.filter((d) => d.enabled).length;
    const live = status.destinations.filter((d) => d.status === 'live' || d.status === 'running').length;
    const tile = (label, value, cls = '') => el('div', { class: `tile ${cls}` }, el('div', { class: 'big' }, String(value)), el('div', { class: 'sub' }, label));
    const upcoming = evs.filter((e) => e.start_at > now);
    $('home-tiles').replaceChildren(
      tile(status.ingest.live ? 'Receiving your OBS stream' : 'OBS stream', status.ingest.live ? 'LIVE' : 'Off', status.ingest.live ? 'on' : ''),
      tile('Destinations on', `${on}${live ? ` (${live} live)` : ''}`),
      tile('Upcoming events', upcoming.length),
      tile('Registrations (all events)', evs.reduce((n, e) => n + e.regs, 0)));
    const items = [
      ...upcoming.map((e) => ({ at: e.start_at, text: `Event: ${e.title}`, sub: `${e.regs} registered` })),
      ...sch.schedules.filter((x) => x.status === 'scheduled' || x.status === 'running').map((x) => ({ at: x.start_at, text: `Video live: ${x.title}`, sub: x.status === 'running' ? 'Live now' : 'Scheduled' })),
    ].sort((a, b) => a.at - b.at).slice(0, 6);
    $('home-next').replaceChildren(...items.map((i) => el('li', {}, el('div', { class: 'grow' }, i.text, el('div', { class: 'sub' }, `${fmtTime(i.at)} · ${i.sub}`)))));
    $('home-next-empty').classList.toggle('hidden', items.length > 0);
    $('home-setup').textContent = rd.done === rd.total ? 'Everything is set up.' : `${rd.done} of ${rd.total} ready. Finish the rest in Settings.`;
  } catch { /* the Home tab is optional */ }
}
// First-run guide: four steps with their live status. Opens by itself until a destination exists or the user dismisses it.
let welcomeAuto = false;
function showWelcome(r) {
  const ok = Object.fromEntries(r.items.map((i) => [i.id, i.ok]));
  const go = (tab) => () => { closeDlg('dlg-welcome'); location.hash = tab; };
  const steps = [
    { done: ok.destinations, title: 'Add where you stream', text: 'Connect YouTube / Facebook / Twitch, or paste an RTMP address and stream key.', btn: 'Add channel', act: () => { closeDlg('dlg-welcome'); location.hash = 'destinations'; $('dlg-channel').showModal(); } },
    { done: false, title: 'Do a 2-minute test live', text: 'Open the studio, press "Camera + mic", then "Go live". Set the YouTube live to Unlisted for the test.', btn: 'Open studio', act: go('studio') },
    { done: ok.alerts && ok.phone, title: 'WhatsApp alerts', text: 'Save your number so you are told when a live starts, stops or fails.', btn: 'Open settings', act: go('settings') },
    { done: false, title: 'Add your team', text: 'Give each person their own login. Viewers can only look, operators can go live.', btn: 'Open team', act: go('settings') },
  ];
  $('welcome-steps').replaceChildren(...steps.map((x) => el('li', {},
    el('div', { class: 'grow' }, el('strong', {}, x.title), ' ', x.done ? el('span', { class: 'badge live' }, 'Done') : '', el('div', { class: 'sub' }, x.text)),
    el('button', { class: 'ghost', onclick: x.act }, x.btn))));
  let never = false; try { never = localStorage.getItem('vs_wizard') === 'off'; } catch { /* ignore */ }
  if (!welcomeAuto && !never && !ok.destinations && me && !me.readonly && !document.querySelector('dialog[open]')) { welcomeAuto = true; $('dlg-welcome').showModal(); }
}
$('welcome-never').addEventListener('click', () => { try { localStorage.setItem('vs_wizard', 'off'); } catch { /* ignore */ } closeDlg('dlg-welcome'); });
async function refreshReadiness() {
  try {
    const r = await api('GET', '/api/readiness');
    showWelcome(r);
    $('readiness').replaceChildren(el('li', {}, el('strong', { class: 'grow' }, `${r.done} of ${r.total} ready`)),
      ...r.items.map((i) => el('li', {}, el('span', { class: `badge ${i.ok ? 'live' : 'error'}` }, i.ok ? 'OK' : 'To do'),
        el('div', { class: 'grow' }, i.title, i.ok ? '' : el('div', { class: 'sub' }, i.fix)))));
  } catch { /* optional */ }
}
async function refreshEvents() {
  const list = await api('GET', '/api/events');
  $('event-list').replaceChildren(...list.map((e) => {
    const url = `${location.origin}${e.path}`;
    return el('li', {},
      el('div', { class: 'grow' }, e.title,
        el('div', { class: 'sub' }, `${new Date(e.start_at).toLocaleString()} · ${e.regs} registered`),
        el('div', { class: 'sub' }, url)),
      el('button', { class: 'ghost', onclick: async (ev) => { try { await navigator.clipboard.writeText(url); ev.target.textContent = 'Copied'; setTimeout(() => { ev.target.textContent = 'Copy link'; }, 1200); } catch { prompt('Copy this link', url); } } }, 'Copy link'),
      el('button', { class: 'ghost', onclick: () => { const link = prompt('Live link (YouTube / Twitch / Facebook)', ''); if (link === null) return; api('PUT', `/api/events/${e.id}`, { embed_url: link, title: e.title, description: e.description, start_at: e.start_at, ask_phone: e.ask_phone, remind_minutes: e.remind_minutes }).then(refreshEvents).catch((err) => alert(err.message)); } }, 'Set live link'),
      el('button', { class: 'ghost', onclick: () => openEventLive(e) }, 'Q&A and polls'),
      el('button', { class: 'ghost', onclick: async (ev) => {
        try {
          const { connections } = await api('GET', '/api/connections');
          if (!connections.length) return alert('Connect a channel first: Destinations > + Add channel.');
          const pick = connections.length === 1 ? connections[0] : connections[Number(prompt(`Which channel?\n${connections.map((c, i) => `${i + 1}. ${c.account_name} (${c.provider})`).join('\n')}`, '1')) - 1];
          if (!pick) return;
          ev.target.disabled = true;
          const r = await api('POST', `/api/events/${e.id}/create-live`, { connection: pick.id });
          alert(r.linked ? 'Live created. It is added to Destinations and its link is on the event page.' : 'Live created and added to Destinations. Set the live link on the event yourself.');
          await refresh();
        } catch (err) { alert(err.message); } finally { ev.target.disabled = false; }
      } }, 'Create live on channel'),
      el('button', { class: 'ghost', onclick: () => openReplay(e) }, e.replay_video_id ? 'Replay: on' : 'Replay'),
      el('button', { class: 'ghost', onclick: () => openInvite(`/api/events/${e.id}/invite`, e.title) }, 'WhatsApp invite'),
      el('a', { class: 'btnlink', href: `/api/events/${e.id}/registrations.csv` }, 'Attendance list'),
      el('button', { class: 'danger', onclick: async () => { if (!confirm(`Delete "${e.title}"?`)) return; try { await api('DELETE', `/api/events/${e.id}`); await refreshEvents(); } catch (err) { alert(err.message); } } }, 'Delete'));
  }));
  $('event-empty').classList.toggle('hidden', list.length > 0);
}
$('event-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('event-error').textContent = '';
  const f = new FormData(e.target);
  try {
    await api('POST', '/api/events', {
      title: f.get('title'), description: f.get('description'), start_at: new Date(f.get('start')).getTime(),
      embed_url: f.get('embed') || '', remind_minutes: Number(f.get('remind')), ask_phone: f.get('phone') === 'on',
    });
    e.target.reset();
    closeDlg('dlg-event');
    await refreshEvents();
  } catch (err) { $('event-error').textContent = err.message; }
});
document.querySelector('[data-open="dlg-event"]').addEventListener('click', () => { $('event-start').value = defaultStart(); });

$('phone-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('PATCH', '/api/me', { phone: $('phone').value }); $('phone-note').textContent = 'Saved.'; }
  catch (err) { $('phone-note').textContent = err.message; }
});

async function loadSettings() {
  const s = await api('GET', '/api/me/settings');
  $('phone').value = s.phone || '';
  $('phone-note').textContent = s.alertsConfigured ? '' : 'WhatsApp alerts are not set up on the server yet.';
  $('digest-toggle').checked = !!s.digest;
  $('record-toggle').checked = !!s.record;
  $('record-note').textContent = `(kept ${s.recordingKeepDays} days)`;
  $('standby-toggle').checked = !!s.standby;
  $('standby-text').value = s.standby_text || '';
  $('standby-minutes').value = s.standby_minutes || 10;
  await refreshKeys();
}

async function refreshRecordings() {
  const { recordings } = await api('GET', '/api/recordings');
  $('rec-list').replaceChildren(...recordings.map((r) => el('li', {},
    el('div', { class: 'grow' }, r.title, el('div', { class: 'sub' }, `${fmtBytes(r.size)} · ${r.status === 'recording' ? 'recording now…' : fmtTime(r.ended_at)}`)),
    r.status === 'done' ? el('a', { href: `/api/recordings/${r.id}/download`, class: 'btnlink' }, 'Download') : '',
    r.status === 'done' ? el('button', { class: 'ghost', onclick: async () => {
      try { await api('POST', `/api/recordings/${r.id}/to-video`); await refresh(); } catch (err) { alert(err.message); }
    } }, 'Use as video') : '',
    r.status === 'done' ? el('button', { class: 'danger', onclick: async () => {
      if (!confirm('Delete this recording?')) return;
      try { await api('DELETE', `/api/recordings/${r.id}`); await refresh(); } catch (err) { alert(err.message); }
    } }, 'Delete') : '')));
  $('rec-empty').classList.toggle('hidden', recordings.length > 0);
}

async function refreshKeys() {
  const { keys } = await api('GET', '/api/keys');
  $('key-list').replaceChildren(...keys.map((k) => el('li', {},
    el('div', { class: 'grow' }, k.name, el('div', { class: 'sub' }, `${k.prefix}… · created ${k.created_at}${k.last_used_at ? ' · last used ' + fmtTime(k.last_used_at) : ''}`)),
    el('button', { class: 'danger', onclick: async () => {
      if (!confirm(`Revoke "${k.name}"? Software using it will stop working.`)) return;
      try { await api('DELETE', `/api/keys/${k.id}`); await refreshKeys(); } catch (err) { alert(err.message); }
    } }, 'Revoke'))));
}

$('standby-save').addEventListener('click', async () => {
  try {
    await api('PATCH', '/api/me', { standby: $('standby-toggle').checked, standby_text: $('standby-text').value, standby_minutes: Number($('standby-minutes').value) });
    $('standby-save').textContent = 'Saved'; setTimeout(() => { $('standby-save').textContent = 'Save standby settings'; }, 1500);
  } catch (err) { alert(err.message); }
});
$('standby-stop').addEventListener('click', async () => {
  try { await api('POST', '/api/standby/stop'); await refresh(); } catch (err) { alert(err.message); }
});
$('digest-toggle').addEventListener('change', async (e) => {
  try { await api('PATCH', '/api/me', { digest: e.target.checked }); } catch (err) { alert(err.message); e.target.checked = !e.target.checked; }
});
$('record-toggle').addEventListener('change', async (e) => {
  try { await api('PATCH', '/api/me', { record: e.target.checked }); } catch (err) { alert(err.message); e.target.checked = !e.target.checked; }
});

$('pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    await api('POST', '/api/me/password', { current: f.get('current'), new: f.get('new') });
    e.target.reset();
    $('pw-note').textContent = 'Password changed. Other devices were signed out.';
  } catch (err) { $('pw-note').textContent = err.message; }
});

$('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('key-error').textContent = '';
  try {
    const { token } = await api('POST', '/api/keys', { name: new FormData(e.target).get('name') });
    $('key-new-value').value = token;
    $('key-new').classList.remove('hidden');
    e.target.reset();
    closeDlg('dlg-key');
    await refreshKeys();
  } catch (err) { $('key-error').textContent = err.message; }
});

async function refreshUsers() {
  const { users } = await api('GET', '/api/users');
  $('user-list').replaceChildren(...users.map((u) => el('li', {},
    el('div', { class: 'grow' }, `${u.name} · ${u.readonly ? 'viewer' : u.role}`, el('div', { class: 'sub' }, u.email)),
    u.id === me.id || u.role === 'admin' ? '' : el('button', { class: 'ghost', onclick: async () => {
      try { await api('PATCH', `/api/users/${u.id}`, { readonly: !u.readonly }); await refreshUsers(); } catch (err) { alert(err.message); }
    } }, u.readonly ? 'Allow going live' : 'Make view-only'),
    el('span', { class: `badge ${u.active ? 'live' : ''}` }, u.active ? 'Active' : 'Disabled'),
    u.id === me.id ? '' : el('button', { class: 'ghost', onclick: async () => {
      try { await api('PATCH', `/api/users/${u.id}`, { active: !u.active }); await refreshUsers(); } catch (err) { alert(err.message); }
    } }, u.active ? 'Disable' : 'Enable'))));
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  const f = new FormData(e.target);
  try {
    me = (await api('POST', '/api/login', { email: f.get('email'), password: f.get('password') })).user;
    e.target.reset();
    await showApp();
  } catch (err) { $('login-error').textContent = err.message; }
});

$('logout').addEventListener('click', async () => { try { await api('POST', '/api/logout'); } catch { /* ignore */ } showLogin(); });
$('platform').addEventListener('change', applyPreset);

$('dest-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('dest-error').textContent = '';
  const f = new FormData(e.target);
  try {
    await api('POST', '/api/destinations', {
      platform: f.get('platform'), name: f.get('name'), rtmp_url: f.get('rtmp_url'), stream_key: f.get('stream_key'),
    });
    e.target.querySelector('[name=name]').value = '';
    e.target.querySelector('[name=stream_key]').value = '';
    closeDlg('dlg-dest');
    await refresh();
  } catch (err) { $('dest-error').textContent = err.message; }
});

$('user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('user-error').textContent = '';
  const f = new FormData(e.target);
  try {
    await api('POST', '/api/users', Object.fromEntries(f.entries()));
    e.target.reset();
    closeDlg('dlg-user');
    await refreshUsers();
  } catch (err) { $('user-error').textContent = err.message; }
});

$('rotate').addEventListener('click', async () => {
  if (!confirm('The old stream key stops working. Update OBS with the new key. Continue?')) return;
  try { await api('POST', '/api/me/rotate-ingest-key'); await refresh(); } catch (err) { alert(err.message); }
});

$('toggle-key').addEventListener('click', (e) => {
  const input = $('ingest-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  e.target.textContent = show ? 'Hide' : 'Show';
});

document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($(b.dataset.copy).value); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); }
  catch { /* clipboard blocked */ }
}));

(async () => {
  try { me = (await api('GET', '/api/me')).user; await showApp(); } catch { showLogin(); }
})();

// ---------- connected accounts (YouTube / Facebook / Twitch) ----------
let goLiveFor = null;
let oauthCfg = { google: false, facebook: false, twitch: false };
const PROVIDER_LABEL = { google: 'YouTube', facebook: 'Facebook Page', twitch: 'Twitch' };
async function loadConnections() {
  const { configured, connections } = await api('GET', '/api/connections');
  oauthCfg = configured;
  $('conn-list').replaceChildren(...connections.map((c) => el('li', {},
    el('div', { class: 'grow' }, c.account_name, el('div', { class: 'sub' }, PROVIDER_LABEL[c.provider] || c.provider)),
    el('button', { onclick: () => {
      goLiveFor = c; $('golive-for').textContent = `New live on ${c.account_name}`; $('golive-note').textContent = '';
      $('golive-form').elements.privacy.closest('label').classList.toggle('hidden', c.provider !== 'google'); $('golive-form').classList.remove('hidden');
    } }, 'Create live'),
    el('button', { class: 'danger', onclick: async () => {
      if (!confirm(`Disconnect ${c.account_name}?`)) return;
      try { await api('DELETE', `/api/connections/${c.id}`); await loadConnections(); } catch (err) { alert(err.message); }
    } }, 'Disconnect'))));
  const q = new URLSearchParams(location.search);
  if (q.get('connected')) $('connect-msg').textContent = `Connected (${q.get('connected')}).`;
  if (q.get('oauth_error')) $('connect-msg').textContent = q.get('oauth_error');
}

const GUIDES = {
  google: { name: 'YouTube', id: 'googleClientId', secret: 'googleClientSecret', idLabel: 'Client ID', secretLabel: 'Client secret', steps: [
    ['Open Google Cloud and create a project (any name).', 'https://console.cloud.google.com/projectcreate'],
    ['Turn on "YouTube Data API v3" for that project.', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'],
    ['OAuth consent screen: choose External, add your own email as a test user, then press "Publish app" (otherwise the connection stops after 7 days).', 'https://console.cloud.google.com/apis/credentials/consent'],
    ['Credentials > Create credentials > OAuth client ID > Web application. Under "Authorised redirect URIs" add the redirect address shown below.', 'https://console.cloud.google.com/apis/credentials'],
    ['Copy the Client ID and Client secret into the boxes below and press Save.'],
    ['Your YouTube channel must be allowed to live stream (verify your phone number; the first time it can take up to 24 hours).', 'https://www.youtube.com/features'],
  ] },
  facebook: { name: 'Facebook', id: 'facebookAppId', secret: 'facebookAppSecret', idLabel: 'App ID', secretLabel: 'App secret', steps: [
    ['Create an app on Meta for Developers (type: Business or Other).', 'https://developers.facebook.com/apps/creation/'],
    ['Add the product "Facebook Login" and put the redirect address shown below in "Valid OAuth Redirect URIs".', 'https://developers.facebook.com/apps/'],
    ['App settings > Basic: copy the App ID and App secret into the boxes below and press Save.', 'https://developers.facebook.com/apps/'],
    ['Keep the app in Development mode and add yourself as admin. Pages you manage work without review; other people\'s Pages need Meta app review.', 'https://developers.facebook.com/docs/app-review'],
  ] },
  twitch: { name: 'Twitch', id: 'twitchClientId', secret: 'twitchClientSecret', idLabel: 'Client ID', secretLabel: 'Client secret', steps: [
    ['Turn on two-factor login for your Twitch account (needed to register an app).', 'https://www.twitch.tv/settings/security'],
    ['Register an application. Name: anything. OAuth Redirect URL: the redirect address shown below. Category: Broadcaster Suite. Client type: Confidential.', 'https://dev.twitch.tv/console/apps/create'],
    ['Open Manage on your app, copy the Client ID, press "New Secret" and copy the secret. Paste both below and press Save.', 'https://dev.twitch.tv/console/apps'],
  ] },
};
let setupFor = null;
async function openOAuthSetup(p) {
  setupFor = p; const g = GUIDES[p];
  $('dlg-channel').close();
  $('dlg-oauth').querySelector('h2').textContent = `Connect ${g.name}`;
  $('oauth-id-label').textContent = g.idLabel; $('oauth-secret-label').textContent = g.secretLabel;
  $('oauth-steps').replaceChildren(el('p', { class: 'muted' }, 'One-time setup (about 5 minutes). Do the steps in order:'),
    el('ol', {}, ...g.steps.map(([t, url]) => el('li', {}, t, url ? [' ', el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open')] : []))));
  $('oauth-base').value = location.origin; $('oauth-id').value = ''; $('oauth-secret').value = ''; $('oauth-note').textContent = '';
  $('oauth-go').classList.add('hidden');
  try {
    const st = await api('GET', '/api/oauth-setup');
    $('oauth-redirect').value = st.redirects[p].startsWith('http') ? st.redirects[p] : `${location.origin}/api/oauth/${p}/callback`;
    $('oauth-redirect-box').classList.remove('hidden');
    if (st.publicBaseUrl) $('oauth-base').value = st.publicBaseUrl;
    if (st.set[g.id] || st.set[g.secret]) $('oauth-note').textContent = 'Already saved. Leave the boxes empty to keep the saved values.';
  } catch (err) { $('oauth-note').textContent = err.message; }
  $('oauth-redirect').value = `${$('oauth-base').value.replace(/\/+$/, '')}/api/oauth/${p}/callback`;
  $('dlg-oauth').showModal();
}
$('oauth-base').addEventListener('input', () => { if (setupFor) $('oauth-redirect').value = `${$('oauth-base').value.trim().replace(/\/+$/, '')}/api/oauth/${setupFor}/callback`; });
$('oauth-save').addEventListener('click', async () => {
  const g = GUIDES[setupFor]; const body = { publicBaseUrl: $('oauth-base').value };
  if ($('oauth-id').value.trim()) body[g.id] = $('oauth-id').value.trim();
  if ($('oauth-secret').value.trim()) body[g.secret] = $('oauth-secret').value.trim();
  try {
    const st = await api('PUT', '/api/oauth-setup', body);
    oauthCfg = st.configured; $('oauth-id').value = ''; $('oauth-secret').value = '';
    if (st.configured[setupFor]) { $('oauth-note').textContent = 'Saved. Now press "Connect now" and sign in.'; $('oauth-go').classList.remove('hidden'); }
    else $('oauth-note').textContent = 'Saved, but the Client ID and secret are still missing.';
  } catch (err) { $('oauth-note').textContent = err.message; }
});
$('oauth-go').addEventListener('click', () => { location.href = `/api/oauth/${setupFor}/start`; });

$('dlg-channel').addEventListener('click', async (e) => {
  const c = e.target.closest('[data-connect]'); const r = e.target.closest('[data-rtmp]');
  if (r) { $('dlg-channel').close(); $('platform').value = r.dataset.rtmp; applyPreset(); $('dlg-dest').showModal(); return; }
  if (!c) return;
  const p = c.dataset.connect;
  try { await loadConnections(); } catch { /* keep the last known state */ }
  if (oauthCfg[p]) { location.href = `/api/oauth/${p}/start`; return; }
  if (me && me.role !== 'admin') { toastMsg('Ask the admin to set up this connection first (Destinations > Add channel).'); return; }
  openOAuthSetup(p);
});
const toastMsg = (m) => { $('connect-msg').textContent = m; };

$('golive-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!goLiveFor) return;
  const f = new FormData(e.target);
  $('golive-note').textContent = 'Creating…';
  try {
    const r = await api('POST', `/api/connections/${goLiveFor.id}/go-live`, { title: f.get('title'), privacy: f.get('privacy') });
    $('golive-note').textContent = `Done. Destination added. Start streaming (browser studio or OBS). Watch link: ${r.watch_url}`;
    e.target.reset(); await refresh();
  } catch (err) { $('golive-note').textContent = err.message; }
});

// The browser studio hands finished recordings over here so they land in Videos like any upload.
window.addEventListener('vs-upload', async (e) => {
  const { file, onProgress, onDone, onError } = e.detail;
  try { await uploadFile(file, onProgress); await refresh(); onDone(); } catch (err) { onError(err.message); }
});
