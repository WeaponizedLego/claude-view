'use strict';
const { app, BrowserWindow, ipcMain, shell, screen, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { Watcher } = require('./watcher');

let win, watcher;
const history = [];          // recent events, so a reload of the window starts full
const HISTORY_MAX = 30000;

/* ---------------------------------------------------------------- settings
   Window bounds and the zoom you picked, kept between launches. */
const SETTINGS = path.join(app.getPath('userData'), 'settings.json');
let settings = {};
try { settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { /* first run */ }
let saveTimer = 0;
function save(patch) {
  Object.assign(settings, patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2)); } catch { /* read-only */ } }, 400);
}

/* ---------------------------------------------------------------- zoom
   Nebula's type is sized for Retina screens. On a 1× display (one pixel per point)
   it reads tiny, so start bigger there. Zoom scales the canvas labels too. */
const ZOOM_MIN = 0.6, ZOOM_MAX = 2.6;
function defaultZoom() {
  const d = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  return d.scaleFactor >= 2 ? 1 : 1.4;
}
function currentZoom() { return settings.zoom || defaultZoom(); }
function applyZoom(z, remember) {
  if (!win) return;
  z = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;
  win.webContents.setZoomFactor(z);
  if (remember) save({ zoom: z });
  win.webContents.send('cv:zoomed', z);
}
const zoomBy = d => applyZoom(currentZoom() + d, true);
function zoomReset() { save({ zoom: undefined }); applyZoom(defaultZoom(), false); }

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Bigger', accelerator: 'CmdOrCtrl+=', click: () => zoomBy(0.1) },
      { label: 'Bigger', accelerator: 'CmdOrCtrl+Plus', click: () => zoomBy(0.1), visible: false, acceleratorWorksWhenHidden: true },
      { label: 'Smaller', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-0.1) },
      { label: 'Default size', accelerator: 'CmdOrCtrl+0', click: zoomReset },
      { type: 'separator' },
      { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
  ]));
}

/* ---------------------------------------------------------------- window */
function initialBounds() {
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const b = settings.bounds;
  if (b && screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
  })) return b;
  const width = Math.min(2600, Math.round(wa.width * 0.92)), height = Math.min(1500, Math.round(wa.height * 0.94));
  return { width, height, x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2) };
}

function createWindow() {
  const b = initialBounds();
  win = new BrowserWindow({
    ...b,
    ...(process.env.CV_W ? { width: +process.env.CV_W } : {}),
    ...(process.env.CV_H ? { height: +process.env.CV_H } : {}),
    minWidth: 900, minHeight: 600,
    backgroundColor: '#0d0a16',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    title: 'claude-view',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => applyZoom(process.env.CV_ZOOM ? +process.env.CV_ZOOM : currentZoom(), false));
  // pinch / ctrl+scroll
  win.webContents.on('zoom-changed', (_, dir) => zoomBy(dir === 'in' ? 0.1 : -0.1));
  const remember = () => { if (!win.isMaximized() && !win.isFullScreen()) save({ bounds: win.getBounds() }); };
  if (!process.env.CV_SHOT) { win.on('resize', remember); win.on('move', remember); }
  // links open in the real browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());

  // dev aid: CV_SHOT=/path/shot.png pnpm start  → saves a screenshot after a while and quits
  if (process.env.CV_SHOT) {
    win.webContents.on('console-message', (e) => { const m = e.message || e; if (e.level === 'error' || e.level === 'warning' || e.level >= 2) console.log('[renderer]', m); });
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.CV_SHOT, img.toPNG());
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
  // CV_LABEL replaces the folder name in the header, CV_THEME forces a theme (both for screenshots)
  ipcMain.handle('cv:hello', () => ({ root: watcher.root, label: process.env.CV_LABEL || '', theme: process.env.CV_THEME || '', files: watcher.files.size, zoom: win.webContents.getZoomFactor(), replay: history.map(e => Object.assign({}, e, { replay: true })) }));
  ipcMain.on('cv:top', (_, on) => win && win.setAlwaysOnTop(!!on, 'floating'));
  ipcMain.on('cv:zoom', (_, d) => (d === 0 ? zoomReset() : zoomBy(d)));
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (watcher) watcher.stop(); app.quit(); });
