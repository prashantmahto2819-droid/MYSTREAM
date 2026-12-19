// The only bridge between pages and the app. Web pages from the server get nothing here except a flag;
// the two local pages (setup, picker) get the few calls they need.
const { contextBridge, ipcRenderer } = require('electron');
const local = location.protocol === 'file:';
contextBridge.exposeInMainWorld('vividDesktop', local ? {
  saveServer: (url) => ipcRenderer.invoke('setup:save', url),
  listSources: () => ipcRenderer.invoke('picker:list'),
  choose: (choice) => ipcRenderer.send('picker:choose', choice),
} : { app: true });
