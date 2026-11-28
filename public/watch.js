const $ = (id) => document.getElementById(id);
const slug = location.pathname.split('/').pop();
const KEY = `vs_reg_${slug}`;
let ev = null; let skew = 0; let shown = false; let lastAsk = 0;
const HDR = { 'content-type': 'application/json', 'x-requested-with': 'vivid' };
const lsGet = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
let voter = lsGet('vs_voter'); if (!voter) { voter = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join(''); lsSet('vs_voter', voter); }

async function load() {
  const res = await fetch(`/api/public/event/${slug}`, { headers: { 'x-requested-with': 'vivid' } });
  if (!res.ok) { $('w-title').textContent = 'Event not found'; return; }
  ev = await res.json();
  skew = ev.now - Date.now();
  document.title = ev.title;
  $('w-title').textContent = ev.title;
  $('w-desc').textContent = ev.description;
  $('w-when').textContent = `Starts ${new Date(ev.start_at).toLocaleString()}`;
  $('w-cal').href = `/api/public/event/${slug}/calendar.ics`; $('w-cal').classList.remove('hidden');
  $('w-phone-row').classList.toggle('hidden', !ev.ask_phone);
  let reg = false; try { reg = localStorage.getItem(KEY) === '1'; } catch { /* ignore */ }
  $('w-form').classList.toggle('hidden', reg);
  $('w-done').classList.toggle('hidden', !reg);
  $('w-ask').classList.remove('hidden'); $('w-ask-name-row').classList.toggle('hidden', !!lsGet(`${KEY}_t`));
  tick();
}

function tick() {
  if (!ev) return;
  const left = ev.start_at - (Date.now() + skew);
  const c = $('w-count');
  if (left > 0) {
    const s = Math.floor(left / 1000); const p = (n) => String(n).padStart(2, '0');
    const d = Math.floor(s / 86400);
    c.textContent = `${d ? `${d}d ` : ''}${p(Math.floor((s % 86400) / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
    c.classList.remove('hidden');
  } else {
    c.classList.add('hidden');
  }
  // Ask the server for the player address once we are close to the start (it hides it before that).
  if (!ev.embed && left < 10 * 60000 && !shown && Date.now() - lastAsk > 30000) { shown = true; lastAsk = Date.now(); load().then(() => { shown = false; }); }
  if (ev.replay && left <= 0) {
    if (!$('w-replay').getAttribute('src')) { $('w-replay').src = `/api/public/event/${slug}/replay`; $('w-replay').classList.remove('hidden'); $('w-player').classList.add('hidden'); $('w-frame').removeAttribute('src'); $('w-when').textContent = 'Recording of this event'; }
    return;
  }
  if (ev.embed && left < 10 * 60000 && !$('w-frame').src) {
    $('w-frame').src = ev.embed;
    $('w-player').classList.remove('hidden');
  }
}
setInterval(tick, 1000);

$('w-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('w-msg').textContent = '';
  const res = await fetch(`/api/public/event/${slug}/register`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'vivid' },
    body: JSON.stringify({ name: f.get('name'), email: f.get('email'), phone: f.get('phone') }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { $('w-msg').textContent = data.error || 'Could not register'; return; }
  lsSet(KEY, '1'); if (data.token) lsSet(`${KEY}_t`, data.token);
  $('w-ask-name-row').classList.toggle('hidden', !!data.token);
  $('w-form').classList.add('hidden'); $('w-done').classList.remove('hidden');
});
// attendance: one small ping a minute while the page is open and visible near / after the start
setInterval(() => {
  const token = lsGet(`${KEY}_t`);
  if (!ev || !token || document.hidden || Date.now() + skew < ev.start_at - 10 * 60000) return;
  fetch(`/api/public/event/${slug}/ping`, { method: 'POST', headers: HDR, body: JSON.stringify({ token }) }).catch(() => {});
}, 60000);

$('w-ask').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target);
  const res = await fetch(`/api/public/event/${slug}/questions`, { method: 'POST', headers: HDR, body: JSON.stringify({ name: f.get('name'), text: f.get('text'), token: lsGet(`${KEY}_t`) }) }).catch(() => null);
  const d = res ? await res.json().catch(() => ({})) : {};
  $('w-ask-msg').textContent = res?.ok ? 'Sent to the host.' : (d.error || 'Could not send');
  if (res?.ok) e.target.elements.text.value = '';
});

function showPoll(p) {
  $('w-poll').classList.toggle('hidden', !p); if (!p) return;
  const voted = lsGet(`vs_poll_${p.id}`); const results = !!voted || !p.open;
  $('w-poll-q').textContent = p.question;
  $('w-poll-opts').replaceChildren(...p.options.map((o, i) => {
    if (results) { const d = document.createElement('div'); d.className = 'pollrow'; const pct = p.total ? Math.round((p.counts[i] / p.total) * 100) : 0; d.textContent = `${o} — ${pct}% (${p.counts[i]})${voted === String(i) ? ' ✓' : ''}`; const bar = document.createElement('progress'); bar.max = 100; bar.value = pct; d.append(bar); return d; }
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost'; b.textContent = o;
    b.addEventListener('click', async () => {
      const r = await fetch(`/api/public/event/${slug}/poll/vote`, { method: 'POST', headers: HDR, body: JSON.stringify({ poll: p.id, choice: i, voter }) }).catch(() => null);
      if (r?.ok) { lsSet(`vs_poll_${p.id}`, String(i)); showPoll((await r.json()).poll); }
    });
    return b;
  }));
  $('w-poll-note').textContent = p.open ? (voted ? `${p.total} votes so far` : 'Tap an option to vote') : `Poll closed · ${p.total} votes`;
}
async function loadPoll() {
  if (document.hidden) return;
  try { const r = await fetch(`/api/public/event/${slug}/poll`, { headers: { 'x-requested-with': 'vivid' } }); if (r.ok) showPoll((await r.json()).poll); } catch { /* ignore */ }
}
setInterval(loadPoll, 10000); loadPoll();
load();
