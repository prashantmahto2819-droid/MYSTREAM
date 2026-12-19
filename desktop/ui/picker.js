const audio = document.getElementById('audio');
document.getElementById('cancel').addEventListener('click', () => window.vividDesktop.choose(null));
window.vividDesktop.listSources().then((list) => {
  for (const s of list) {
    const b = document.createElement('button'); b.className = 'src';
    if (s.thumb) { const i = document.createElement('img'); i.src = s.thumb; i.alt = ''; b.append(i); }
    const t = document.createElement('span'); t.textContent = s.name; b.append(t);
    b.addEventListener('click', () => window.vividDesktop.choose({ id: s.id, audio: audio.checked }));
    document.getElementById(s.screen ? 'screens' : 'windows').append(b);
  }
});
