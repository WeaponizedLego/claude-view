'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('claudeView', {
  hello: () => ipcRenderer.invoke('cv:hello'),
  onEvents: fn => ipcRenderer.on('cv:events', (_, batch) => fn(batch)),
  alwaysOnTop: on => ipcRenderer.send('cv:top', on),
  zoom: delta => ipcRenderer.send('cv:zoom', delta),          // 0 resets
  onZoom: fn => ipcRenderer.on('cv:zoomed', (_, z) => fn(z)),
});
