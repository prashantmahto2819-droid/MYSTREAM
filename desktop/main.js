// Vivid Stream for Windows. It shows your own Vivid Stream server and adds what a browser tab cannot do:
// choosing a screen or one window WITH the computer's sound, a tray icon, global hotkeys that work while
// another program (a game, PowerPoint) is in front, and keeping the PC awake while you are live.
const { app, BrowserWindow, Tray, Menu, globalShortcut, shell, session, desktopCapturer, ipcMain, powerSaveBlocker, nativeImage, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULTS = { serverUrl: '', closeToTray: true, autoStart: false, hotkeys: true };
let cfg = { ...DEFAULTS };
const loadCfg = () => { try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; } catch { cfg = { ...DEFAULTS }; } };
const saveCfg = () => { try { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch { /* ignore */ } };

let win = null; let tray = null; let quitting = false; let awake = null; let picker = null;
const origin = () => { try { return new URL(cfg.serverUrl).origin; } catch { return ''; } };
const sameOrigin = (url) => { try { return !!origin() && new URL(url).origin === origin(); } catch { return false; } };
const isLocalUi = (url) => String(url).startsWith('file://');

/** Accepts "live.example.com" or a full address; only https (or http for a LAN / localhost test server). */
function cleanServerUrl(input) {
  let s = String(input || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u; try { u = new URL(s); } catch { return null; }
  const lan = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && lan)) return null;
  return u.origin;
}

function showSetup(message = '') {
  win.loadFile(path.join(__dirname, 'ui', 'setup.html'), { query: { msg: message, url: cfg.serverUrl || '' } });
}
function openServer(hash = '') {
  if (!cfg.serverUrl) return showSetup();
  win.loadURL(`${cfg.serverUrl}/${hash ? `#${hash}` : ''}`).catch(() => {});
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 640, backgroundColor: '#0b0d16', autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'), show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (!quitting && cfg.closeToTray) { e.preventDefault(); win.hide(); } });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain && code !== -3 && !isLocalUi(url)) showSetup(`Could not open ${url} (${desc}). Check the address and your internet.`); });
  // Stay on our own server. Anything else (YouTube, Google sign-in for "Add channel", help links) opens in the normal browser.
  const external = (url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); };
  win.webContents.on('will-navigate', (e, url) => { if (!sameOrigin(url) && !isLocalUi(url)) { e.preventDefault(); external(url); } });
  win.webContents.on('will-redirect', (e, url) => {
    if (sameOrigin(url) || isLocalUi(url)) return;
    e.preventDefault(); external(url);
    dialog.showMessageBox(win, { type: 'info', message: 'This step continues in your web browser', detail: 'Connecting a YouTube / Facebook / Twitch channel is done in your normal browser. Log in to the same dashboard there, connect the channel once, then come back here. It shows up in this app too.' });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!sameOrigin(url)) { external(url); return { action: 'deny' }; }
    return { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 820, autoHideMenuBar: true, backgroundColor: '#0b0d16', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } } };
  });
  openServer();
}

// ---- camera / mic / screen permissions: only for our own server ----
function setupPermissions() {
  const ok = new Set(['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'notifications', 'mediaKeySystem', 'speaker-selection', 'screen-wake-lock']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(ok.has(permission) && sameOrigin(details.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => ok.has(permission) && sameOrigin(requestingOrigin));
  // "Share screen": our own picker with screens and windows, and a tick box for the computer's sound.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!sameOrigin(request.securityOrigin || request.frame?.url || '')) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
      const choice = await pickSource(sources.filter((s) => s.name !== 'Vivid Stream: choose what to share'));
      if (!choice) return callback({});
      const src = sources.find((s) => s.id === choice.id);
      if (!src) return callback({});
      callback(choice.audio && process.platform === 'win32' ? { video: src, audio: 'loopback' } : { video: src });
    } catch { try { callback({}); } catch { /* ignore */ } }
  });
}
function pickSource(sources) {
  return new Promise((resolve) => {
    if (picker) { picker.focus(); return resolve(null); }
    let done = false;
    const finish = (v) => { if (done) return; done = true; ipcMain.removeHandler('picker:list'); ipcMain.removeAllListeners('picker:choose'); if (picker && !picker.isDestroyed()) picker.close(); picker = null; resolve(v); };
    picker = new BrowserWindow({ parent: win, modal: true, width: 760, height: 560, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true, backgroundColor: '#0b0d16', title: 'Vivid Stream: choose what to share',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    ipcMain.handle('picker:list', () => sources.map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen:'), thumb: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() })));
    ipcMain.once('picker:choose', (e, choice) => { if (picker && e.sender === picker.webContents) finish(choice && typeof choice.id === 'string' ? { id: choice.id, audio: !!choice.audio } : null); });
    picker.on('closed', () => { picker = null; finish(null); });
    picker.loadFile(path.join(__dirname, 'ui', 'picker.html'));
  });
}

// ---- hotkeys that work while another program is in front ----
// They press the studio's own keyboard shortcuts / buttons inside the page.
const press = (key) => win?.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))`).catch(() => {});
const click = (id) => win?.webContents.executeJavaScript(`(() => { const b = document.getElementById(${JSON.stringify(id)}); if (b && !b.classList.contains('hidden') && !b.disabled) b.click(); })()`).catch(() => {});
function setupHotkeys() {
  globalShortcut.unregisterAll();
  if (!cfg.hotkeys) return;
  const reg = (accel, fn) => { try { globalShortcut.register(accel, fn); } catch { /* taken by another program */ } };
  for (let i = 1; i <= 9; i++) reg(`Control+Alt+${i}`, () => press(String(i)));
  reg('Control+Alt+M', () => press('m'));
  reg('Control+Alt+S', () => press('s'));
  reg('Control+Alt+Right', () => press('ArrowRight'));
  reg('Control+Alt+Left', () => press('ArrowLeft'));
  reg('Control+Alt+X', () => click('st-stop'));
  reg('Control+Alt+V', () => { if (win.isVisible() && win.isFocused()) win.hide(); else { win.show(); win.focus(); } });
}

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png')));
  tray.setToolTip('Vivid Stream');
  const show = (hash) => () => { win.show(); win.focus(); if (hash !== undefined) openServer(hash); };
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open Vivid Stream', click: show() },
    { label: 'Studio (Go live)', click: show('studio') },
    { label: 'Meetings', click: show('meetings') },
    { label: 'Events', click: show('events') },
    { type: 'separator' },
    { label: 'Stop the live (Ctrl+Alt+X)', click: () => click('st-stop') },
    { type: 'separator' },
    { label: 'Hotkeys while other programs are in front', type: 'checkbox', checked: cfg.hotkeys, click: (i) => { cfg.hotkeys = i.checked; saveCfg(); setupHotkeys(); } },
    { label: 'Keep running in the tray when closed', type: 'checkbox', checked: cfg.closeToTray, click: (i) => { cfg.closeToTray = i.checked; saveCfg(); } },
    { label: 'Start with Windows', type: 'checkbox', checked: cfg.autoStart, click: (i) => { cfg.autoStart = i.checked; saveCfg(); app.setLoginItemSettings({ openAtLogin: cfg.autoStart, args: ['--hidden'] }); } },
    { label: 'Change server address', click: () => { win.show(); showSetup(); } },
    { label: 'Hotkey list', click: () => dialog.showMessageBox(win, { type: 'info', message: 'Hotkeys (work everywhere)', detail: 'Ctrl+Alt+1 … 9   scenes\nCtrl+Alt+M   mute / unmute microphone\nCtrl+Alt+S   snapshot\nCtrl+Alt+← / →   previous / next media\nCtrl+Alt+X   stop the live\nCtrl+Alt+V   show / hide this window' }) },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu());
  tray.on('click', show());
}

// ---- setup page <-> main ----
ipcMain.handle('setup:save', (e, input) => {
  if (!win || e.sender !== win.webContents || !isLocalUi(e.sender.getURL())) return { ok: false, error: 'Not allowed' };
  const url = cleanServerUrl(input);
  if (!url) return { ok: false, error: 'Type the address of your Vivid Stream dashboard, for example https://live.example.com (it must start with https).' };
  cfg.serverUrl = url; saveCfg(); openServer();
  return { ok: true };
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
  app.whenReady().then(() => {
    loadCfg();
    app.setAppUserModelId('com.vividstream.desktop');
    setupPermissions(); createWindow(); buildTray(); setupHotkeys();
    if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
    awake = powerSaveBlocker.start('prevent-app-suspension'); // a live must not pause when the PC idles
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (awake !== null) powerSaveBlocker.stop(awake); });
  app.on('window-all-closed', () => { if (!cfg.closeToTray) app.quit(); });
}

module.exports = { cleanServerUrl };
