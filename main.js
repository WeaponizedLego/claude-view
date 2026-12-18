'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const { Watcher } = require('./watcher');

let win, watcher;
const history = [];          // recent events, so a reload of the window starts full
const HISTORY_MAX = 30000;

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: +(process.env.CV_H || 1000), minWidth: 900, minHeight: 600,
    backgroundColor: '#0d0a16',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    title: 'claude-view',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // links open in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());

  // dev aid: CV_SHOT=/path/shot.png npm start  → saves a screenshot after a while and quits
  if (process.env.CV_SHOT) {
    if (process.env.CV_ZOOM) win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(+process.env.CV_ZOOM));
    win.webContents.on('console-message', (e) => { const m = e.message || e; if (e.level === 'error' || e.level === 'warning' || e.level >= 2) console.log('[renderer]', m); });
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      require('fs').writeFileSync(process.env.CV_SHOT, img.toPNG());
      console.log('saved', process.env.CV_SHOT);
      if (!process.env.CV_KEEP) app.quit();
    }, +(process.env.CV_DELAY || 9000));
  }
}

app.whenReady().then(() => {
  watcher = new Watcher();
  watcher.on('events', (batch, replay) => {
    for (const e of batch) history.push(e);
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    if (!replay && win && !win.isDestroyed()) win.webContents.send('cv:events', batch);
  });
  watcher.start();
  // the renderer asks for the replay once it is ready (and again after a reload)
  ipcMain.handle('cv:hello', () => ({ root: watcher.root, files: watcher.files.size, replay: history.map(e => Object.assign({}, e, { replay: true })) }));
  ipcMain.on('cv:top', (_, on) => win && win.setAlwaysOnTop(!!on, 'floating'));
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (watcher) watcher.stop(); app.quit(); });
