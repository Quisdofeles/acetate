'use strict';

const path = require('node:path');
const { app, BrowserWindow, nativeTheme } = require('electron');

// Electron can't read tokens.css before the page loads, so these must be kept
// in sync with --color-bg in src/renderer/styles/tokens.css by hand.
const WINDOW_BG = { dark: '#18181a', light: '#f4f4f5' };

function createMainWindow() {
  const win = new BrowserWindow({
    title: 'Acetate',
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? WINDOW_BG.dark : WINDOW_BG.light,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // A sandboxed preload can't read package.json, so hand it the version.
      additionalArguments: [`--acetate-version=${app.getVersion()}`],
    },
  });

  win.once('ready-to-show', () => win.show());

  // The app is offline and single-page: never navigate away or open new windows.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  createMainWindow();

  // macOS convention: re-create a window when the dock icon is clicked.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
