'use strict';

const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, nativeTheme } = require('electron');
const { buildMenu, updateMenuState } = require('./menu');
const { registerIpc, getWindowState, resetWindowState, forgetWindowState } = require('./ipc');

// Electron can't read tokens.css before the page loads, so these must be kept
// in sync with --color-bg in src/renderer/styles/tokens.css by hand.
const WINDOW_BG = { dark: '#18181a', light: '#f4f4f5' };

// Menu clicks pass the focused window; fall back to any window we have.
function targetWindow(win) {
  return win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
}

function sendCommand(command, win) {
  const target = targetWindow(win);
  if (target && !target.isDestroyed()) target.webContents.send('command', command);
}

async function reloadWindow(win) {
  const target = targetWindow(win);
  if (!target) return;
  if (getWindowState(target.webContents).dirty) {
    const { response } = await dialog.showMessageBox(target, {
      type: 'warning',
      title: 'Acetate',
      message: 'Reload and discard unsaved changes?',
      detail: 'Reloading starts a new, empty document.',
      buttons: ['Reload', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
  }
  target.webContents.reload();
}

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
  const { webContents } = win;
  const webContentsId = webContents.id;

  win.once('ready-to-show', () => win.show());

  // The app is offline and single-page: never navigate away or open new windows.
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  webContents.on('did-start-loading', () => resetWindowState(webContents));
  webContents.on('render-process-gone', () => { getWindowState(webContents).rendererGone = true; });

  // Unsaved changes: hand the decision to the page, which shows the prompt
  // and saves if asked, then calls back to close. A crashed page can't
  // answer, so it never blocks closing.
  win.on('close', (event) => {
    const state = getWindowState(webContents);
    if (state.allowClose || !state.dirty || state.rendererGone) return;
    event.preventDefault();
    sendCommand('close-requested', win);
  });
  win.on('closed', () => forgetWindowState(webContentsId));

  // Ctrl+Y is a second Redo shortcut that the menu can't show.
  webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && !input.shift && !input.alt && input.key.toLowerCase() === 'y') {
      event.preventDefault();
      sendCommand('redo', win);
    }
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(buildMenu({ send: sendCommand, reload: reloadWindow }));
  registerIpc({
    onDocumentState: (win, state) => {
      if (win === targetWindow(null)) updateMenuState(Menu.getApplicationMenu(), state);
    },
  });
  createMainWindow();

  // macOS convention: re-create a window when the dock icon is clicked.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
