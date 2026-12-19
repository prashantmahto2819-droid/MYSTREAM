const q = new URLSearchParams(location.search);
document.getElementById('msg').textContent = q.get('msg') || '';
document.getElementById('url').value = q.get('url') || '';
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await window.vividDesktop.saveServer(document.getElementById('url').value);
  if (!r.ok) document.getElementById('msg').textContent = r.error;
});
