'use strict';

const path = require('node:path');
const os = require('node:os');
const util = require('node:util');
const fs = require('node:fs/promises');
const { app, BrowserWindow, Menu, dialog, nativeTheme, screen, shell } = require('electron');
const { log } = require('./logger');
const { buildMenu, updateMenuState } = require('./menu');
const { registerIpc, getWindowState, resetWindowState, forgetWindowState } = require('./ipc');
const { SettingsStore } = require('./settings');
const { Library } = require('./library');
const { AppStateStore, fitWindowBounds } = require('./app-state');
const { RecoveryStore } = require('./recovery');
const { SessionTracker } = require('./session-tracker');
const { cleanupStaleTempFiles, fileIoEvents } = require('./file-io');
const { acetFileFromArgv } = require('./paths');

// Electron can't read tokens.css before the page loads, so these must be kept
// in sync with --color-bg in src/renderer/styles/tokens.css by hand.
const WINDOW_BG = { dark: '#18181a', light: '#f4f4f5' };
// The page is light only until the dark theme is designed (index.html sets
// data-theme="light"), so the window starts light too, whatever the OS says.
const FORCE_LIGHT = true;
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

// The default library: local app data, never synced or redirected (Robert
// approved, Revisions 02). Stored in settings at first launch so it can be
// moved later.
function defaultLibraryPath() {
  if (process.platform !== 'win32') return path.join(app.getPath('userData'), 'Library');
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Acetate', 'Library');
}

// Projects for File → Open Recent, most recently opened first.
function recentProjects() {
  const limit = services.settings.get().recentFilesLimit;
  return services.library.list().projects
    .sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))
    .slice(0, limit)
    .map(({ id, name }) => ({ id, name }));
}

// Every autosave touches the index, so the menu is only rebuilt when what
// it shows actually changed.
let menuKey = null;
function refreshMenu() {
  const projects = recentProjects();
  const key = JSON.stringify(projects);
  if (key === menuKey) return;
  menuKey = key;
  const menu = buildMenu({ send: sendCommand, reload: reloadWindow, recentProjects: projects, openLogFolder });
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

// The page saves first, then asks main to reload (window:reload), and the
// reloaded page reopens the same project. A crashed page reloads straight away.
function reloadWindow(win) {
  const target = targetWindow(win);
  if (!target) return;
  if (getWindowState(target.webContents).rendererGone) target.webContents.reload();
  else sendCommand('reload-requested', target);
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
    backgroundColor: nativeTheme.shouldUseDarkColors && !FORCE_LIGHT ? WINDOW_BG.dark : WINDOW_BG.light,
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

  // Work not in the library yet: the page saves it (never asking "Save
  // changes?"), then calls back to close. Only if saving fails does it ask.
  // A crashed page can't answer, so it never blocks closing.
  win.on('close', (event) => {
    const state = getWindowState(webContents);
    if (!(state.allowClose || state.saveStatus === 'saved' || state.rendererGone)) {
      event.preventDefault();
      sendCommand('close-requested', win);
      return;
    }
    clearTimeout(boundsTimer);
    rememberBounds();
  });

  // A recovery snapshot is NOT removed here: the page removes it once the
  // work is in the library, so one that's left means the work isn't.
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

async function createServices(userData) {
  const settings = new SettingsStore({ dir: userData });
  const settingsLoad = await settings.load();
  if (settingsLoad.status === 'corrupt') console.warn('settings.json was corrupt; using defaults. Backup:', settingsLoad.backupPath);

  if (!settings.get().libraryPath) {
    await settings.update({ libraryPath: defaultLibraryPath() })
      .catch((err) => console.warn("Couldn't store the library location:", err.message));
  }
  const library = new Library({ dir: settings.get().libraryPath || defaultLibraryPath() });
  const appState = new AppStateStore({ dir: userData });
  const recovery = new RecoveryStore({ dir: path.join(userData, 'Recovery') });
  const [libraryLoad] = await Promise.all([library.load(), appState.load()]);
  if (libraryLoad.indexStatus === 'corrupt') console.warn('library.json was corrupt; rebuilt it from the project folders.');
  if (libraryLoad.indexStatus === 'missing') log.info('main', 'Library index created (or rebuilt from the project folders)');

  const tracker = new SessionTracker({ appState, library });

  // Leftovers from a crash mid-write in our own folders.
  cleanupStaleTempFiles(userData).catch(() => {});
  recovery.cleanupTempFiles().catch(() => {});

  return { settings, library, appState, recovery, tracker, libraryLoad };
}

async function flushAll() {
  if (!services) return;
  await Promise.allSettled([
    services.tracker.quit(),
    services.settings.flush(),
    services.library.flush(),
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
    damaged: services.libraryLoad.damaged,
    libraryError: services.libraryLoad.error,
  };

  ipc = registerIpc({
    services,
    startupInput,
    onDocumentState: (win, state) => {
      if (win === targetWindow(null)) updateMenuState(Menu.getApplicationMenu(), state);
    },
  });
  services.library.on('change', refreshMenu);
  services.settings.on('change', refreshMenu);
  refreshMenu();
  createMainWindow();

  // macOS convention: re-create a window when the dock icon is clicked.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
}

// One Acetate at a time. A second launch focuses this one, and imports the
// .acet file it was given (if any) as a new project here.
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
    if (filePath && ipc) sendCommand('import-file', win, await ipc.readImport(filePath));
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
