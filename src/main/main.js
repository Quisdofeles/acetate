'use strict';

const path = require('node:path');
const os = require('node:os');
const util = require('node:util');
const fs = require('node:fs/promises');
const { app, BrowserWindow, Menu, dialog, nativeTheme, screen, shell } = require('electron');
const { log } = require('./logger');
const { buildMenu, updateMenuState } = require('./menu');
const { registerIpc, getWindowState, peekWindowState, resetWindowState, forgetWindowState } = require('./ipc');
const { SettingsStore } = require('./settings');
const { RecentFiles } = require('./recent-files');
const { AppStateStore, fitWindowBounds } = require('./app-state');
const { RecoveryStore } = require('./recovery');
const { SessionTracker } = require('./session-tracker');
const { cleanupStaleTempFiles, fileIoEvents } = require('./file-io');
const { acetFileFromArgv } = require('./paths');

// Electron can't read tokens.css before the page loads, so these must be kept
// in sync with --color-bg in src/renderer/styles/tokens.css by hand.
const WINDOW_BG = { dark: '#18181a', light: '#f4f4f5' };
const WINDOW_SIZE = { width: 1440, height: 900, minWidth: 1024, minHeight: 640 };

let services = null;
let ipc = null;

// Menu clicks pass the focused window; fall back to any window we have.
function targetWindow(win) {
  return win ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
}

function sendCommand(command, win, payload) {
  const target = targetWindow(win);
  if (target && !target.isDestroyed()) target.webContents.send('command', command, payload ?? null);
}

async function openLogFolder() {
  try {
    await fs.mkdir(log.dir, { recursive: true });
    const error = await shell.openPath(log.dir);
    if (error) log.warn('main', `Couldn't open the log folder: ${error}`);
  } catch (err) {
    log.warn('main', "Couldn't open the log folder", err);
  }
}

async function refreshMenu() {
  const recentFiles = await services.recent.listWithStatus();
  const menu = buildMenu({
    send: sendCommand, reload: reloadWindow, recentFiles, clearRecent: () => ipc.clearRecent(), openLogFolder,
  });
  Menu.setApplicationMenu(menu);
  const win = targetWindow(null);
  if (win) updateMenuState(menu, getWindowState(win.webContents));
}

// At fractional display scaling (e.g. 125%) Electron's window sizes come out a
// few px off what was asked for, so a restored window grew on every launch.
// Nudge by the measured error until it lands (stable after one pass in testing).
function applySavedBounds(win, bounds) {
  win.setBounds(bounds);
  for (let i = 0; i < 3; i++) {
    const actual = win.getBounds();
    const dw = actual.width - bounds.width;
    const dh = actual.height - bounds.height;
    if (dw === 0 && dh === 0) return;
    win.setBounds({ ...bounds, width: bounds.width - dw, height: bounds.height - dh });
  }
}

async function reloadWindow(win) {
  const target = targetWindow(win);
  if (!target) return;
  const state = getWindowState(target.webContents);
  if (state.dirty) {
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
    // The user chose to throw the work away, so its snapshot goes too.
    if (state.recoveryId && await services.recovery.remove(state.recoveryId).catch(() => false)) {
      log.info('main', 'Recovery snapshot discarded (reload)');
    }
  }
  target.webContents.reload();
}

function createMainWindow() {
  const primary = screen.getPrimaryDisplay();
  const displays = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];
  const bounds = fitWindowBounds(services.appState.window, displays, WINDOW_SIZE);

  const win = new BrowserWindow({
    title: 'Acetate',
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: WINDOW_SIZE.minWidth,
    minHeight: WINDOW_SIZE.minHeight,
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
  if (bounds.x !== undefined) applySavedBounds(win, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });

  win.once('ready-to-show', () => {
    if (bounds.maximized) win.maximize();
    win.show();
  });

  // The app is offline and single-page: never navigate away or open new windows.
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  webContents.on('did-start-loading', () => resetWindowState(webContents));
  webContents.on('render-process-gone', (_event, details) => {
    getWindowState(webContents).rendererGone = true;
    log.error('main', `Page process gone: ${details.reason} (exit code ${details.exitCode})`);
  });
  win.on('unresponsive', () => log.warn('main', 'Window stopped responding'));
  win.on('responsive', () => log.info('main', 'Window is responding again'));

  // Remember size/position. getNormalBounds is the un-maximised size, so
  // un-maximising after a relaunch goes back to the right size.
  let boundsTimer = null;
  const rememberBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    services.appState.setWindow({ ...win.getNormalBounds(), maximized: win.isMaximized() })
      .catch((err) => console.warn('Saving window position failed:', err));
  };
  const rememberSoon = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(rememberBounds, 500);
  };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) win.on(event, rememberSoon);

  // Unsaved changes: hand the decision to the page, which shows the prompt
  // and saves if asked, then calls back to close. A crashed page can't
  // answer, so it never blocks closing.
  win.on('close', (event) => {
    const state = getWindowState(webContents);
    if (!(state.allowClose || !state.dirty || state.rendererGone)) {
      event.preventDefault();
      sendCommand('close-requested', win);
      return;
    }
    clearTimeout(boundsTimer);
    rememberBounds();
  });

  win.on('closed', () => {
    // A clean close: this window's work was saved or deliberately discarded.
    // (A crashed page's snapshot is kept for recovery on the next launch.)
    const state = peekWindowState(webContentsId);
    if (state?.recoveryId && !state.rendererGone) {
      services.recovery.remove(state.recoveryId)
        .then((existed) => { if (existed) log.info('main', 'Recovery snapshot discarded (window closed cleanly)'); })
        .catch((err) => log.warn('main', 'Discarding recovery snapshot failed', err));
    }
    forgetWindowState(webContentsId);
  });

  // Ctrl+Y is a second Redo shortcut that the menu can't show.
  webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.control && !input.shift && !input.alt && input.key.toLowerCase() === 'y') {
      event.preventDefault();
      sendCommand('redo', win);
    }
  });

  // Recent-file availability can change while away (drive plugged in, etc.).
  win.on('focus', () => refreshMenu().catch(() => {}));

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

async function createServices(userData) {
  const settings = new SettingsStore({ dir: userData });
  const settingsLoad = await settings.load();
  if (settingsLoad.status === 'corrupt') console.warn('settings.json was corrupt; using defaults. Backup:', settingsLoad.backupPath);

  const recent = new RecentFiles({ dir: userData, limit: settings.get().recentFilesLimit });
  const appState = new AppStateStore({ dir: userData });
  const recovery = new RecoveryStore({ dir: path.join(userData, 'Recovery') });
  await Promise.all([recent.load(), appState.load()]);

  settings.on('change', (s) => recent.setLimit(s.recentFilesLimit).catch(() => {}));

  const tracker = new SessionTracker({
    appState,
    recent,
    addRecentDocument: (p) => app.addRecentDocument(p),
  });

  // Leftovers from a crash mid-write in our own folders.
  cleanupStaleTempFiles(userData).catch(() => {});
  recovery.cleanupTempFiles().catch(() => {});

  return { settings, recent, appState, recovery, tracker };
}

async function flushAll() {
  if (!services) return;
  await Promise.allSettled([
    services.tracker.quit(),
    services.settings.flush(),
    services.recent.flush(),
    services.appState.flush(),
    services.recovery.flush(),
  ]);
}

// Main's own console warnings/errors (from every module) also go to the log
// file, so nothing needs to import the logger just to report a problem.
function routeConsoleToLog() {
  for (const level of ['warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      log.write(level, 'main', util.format(...args));
    };
  }
  // Monitor only: doesn't change Electron's default handling of the crash.
  process.on('uncaughtExceptionMonitor', (err) => log.error('main', 'Uncaught exception', err));
  process.on('unhandledRejection', (reason) => log.error('main', 'Unhandled promise rejection', reason));
  fileIoEvents.on('retry', ({ fileName, code, attempt, delayMs }) => {
    log.warn('main', `"${fileName}" is locked (${code}); retry ${attempt} in ${delayMs} ms`);
  });
}

async function start() {
  services = await createServices(app.getPath('userData'));
  // Captured before any window can change it.
  const startupInput = {
    lastSession: services.appState.lastSession,
    requestedFile: acetFileFromArgv(process.argv),
  };

  ipc = registerIpc({
    services,
    startupInput,
    onDocumentState: (win, state) => {
      if (win === targetWindow(null)) updateMenuState(Menu.getApplicationMenu(), state);
    },
  });
  services.recent.on('change', () => refreshMenu().catch(() => {}));
  await refreshMenu();
  createMainWindow();

  // macOS convention: re-create a window when the dock icon is clicked.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
}

// One Acetate at a time. A second launch focuses this one, and opens the file
// it was given (if any) here, with the usual "save changes?" check.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Only the instance that holds the lock writes the log.
  log.configure({ dir: path.join(app.getPath('userData'), 'logs'), appRoot: path.join(__dirname, '..', '..') });
  routeConsoleToLog();
  log.info('main', `Acetate ${app.getVersion()} starting (Electron ${process.versions.electron}, ${os.type()} ${os.release()} ${process.arch})`);

  app.on('second-instance', async (_event, argv, workingDirectory) => {
    const win = targetWindow(null);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const filePath = acetFileFromArgv(argv, workingDirectory);
    if (filePath && ipc) {
      const result = await ipc.readForPage(win.webContents, filePath);
      sendCommand('open-file', win, result);
    }
  });

  app.whenReady().then(start).catch((err) => {
    console.error('Acetate failed to start:', err);
    dialog.showErrorBox('Acetate', `Acetate couldn't start.\n\n${err.message}`);
    app.exit(1);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Let pending writes (settings, recent files, session, window position,
  // snapshot removal) finish before the process exits.
  let flushed = false;
  app.on('will-quit', (event) => {
    if (flushed) return;
    event.preventDefault();
    flushAll()
      .then(() => log.info('main', 'Quit cleanly'))
      .then(() => log.flush())
      .finally(() => {
        flushed = true;
        app.quit();
      });
  });
}
