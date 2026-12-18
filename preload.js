'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('claudeView', {
  hello: () => ipcRenderer.invoke('cv:hello'),
  onEvents: fn => ipcRenderer.on('cv:events', (_, batch) => fn(batch)),
  alwaysOnTop: on => ipcRenderer.send('cv:top', on),
});
