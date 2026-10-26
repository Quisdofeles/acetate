'use strict';

// IPC handlers behind the preload API: file dialogs and reads/writes, message
// boxes, settings, recent files, crash-recovery snapshots, startup, and
// per-window document state.
//
// File paths never leave the main process. When the user picks a file (or one
// is reopened from Recent, the last session or a recovery snapshot), the page
// gets an opaque token for it and can only read/write files through tokens
// it was given. So the page has no general file access, even if compromised.

const path = require('node:path');
const crypto = require('node:crypto');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { writeFileAtomic, readTextFile, cleanupStaleTempFiles, fileExists } = require('./file-io');
const { planStartup } = require('./startup');
const { log, RateLimiter } = require('./logger');

const EXTENSION = 'acet';
const FILTERS = [{ name: 'Acetate file', extensions: [EXTENSION] }];

// webContents.id -> per-window state (see freshState)
const windowStates = new Map();

function freshState() {
  return {
    tokens: new Map(), // token -> file path
    fileToken: null, // token of the file currently open in the page (null = Untitled)
    dirty: false,
    canUndo: false,
    canRedo: false,
    allowClose: false,
    rendererGone: false,
    recoveryId: null, // this window's crash-recovery snapshot id
    startupSnapshotIds: new Set(), // snapshots this window may adopt
    pageLogLimiter: new RateLimiter({ max: 20, windowMs: 10_000 }),
  };
}

function getWindowState(webContents) {
  if (!windowStates.has(webContents.id)) windowStates.set(webContents.id, freshState());
  return windowStates.get(webContents.id);
}

// A reload starts a blank page with a new document, so old tokens and flags
// go. The recovery id is kept so the old snapshot is still cleaned up.
function resetWindowState(webContents) {
  const recoveryId = windowStates.get(webContents.id)?.recoveryId ?? null;
  windowStates.set(webContents.id, { ...freshState(), recoveryId });
}

function forgetWindowState(webContentsId) {
  windowStates.delete(webContentsId);
}

// By id, for after the webContents is destroyed (the window's 'closed' event).
function peekWindowState(webContentsId) {
  return windowStates.get(webContentsId) ?? null;
}

// Only our own top-level page may call in, never an iframe or other frame.
function senderWindow(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || event.senderFrame !== event.sender.mainFrame) throw new Error('Rejected IPC from an untrusted frame');
  return win;
}

function issueToken(webContents, filePath) {
  const token = crypto.randomUUID();
  getWindowState(webContents).tokens.set(token, filePath);
  return token;
}

function withExtension(filePath) {
  return path.extname(filePath).toLowerCase() === `.${EXTENSION}` ? filePath : `${filePath}.${EXTENSION}`;
}

// Turns a document name into something Windows accepts as a filename.
function safeFileStem(name) {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(name ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 120);
  return cleaned.replace(/[. ]+$/, '') || 'Untitled';
}

// Reads a file for the page: -> { ok, token, fileName, content } | { ok: false, fileName, error }
async function readForPage(webContents, filePath) {
  const fileName = path.basename(filePath);
  try {
    const content = await readTextFile(filePath);
    return { ok: true, token: issueToken(webContents, filePath), fileName, content };
  } catch (err) {
    log.warn('main', `Couldn't read "${fileName}": ${err.message}`);
    return { ok: false, fileName, error: err.message };
  }
}

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function whenShown(win) {
  return win.isVisible() ? Promise.resolve() : new Promise((resolve) => win.once('show', resolve));
}

function messageBox(win, options) {
  return dialog.showMessageBox(win, { title: 'Acetate', noLink: true, ...options });
}

// services: { settings, recent, recovery, tracker }
// startupInput: { lastSession, requestedFile } captured before any window opened.
function registerIpc({ services, startupInput, onDocumentState }) {
  const { settings, recent, recovery, tracker } = services;
  let startupUsed = false;

  services.settings.on('change', (value) => broadcast('settings-changed', value));
  services.recent.on('change', () => broadcast('recent-changed'));

  // ---- Files ---------------------------------------------------------------

  ipcMain.handle('file:open', async (event) => {
    const win = senderWindow(event);
    const result = await dialog.showOpenDialog(win, {
      title: 'Open',
      defaultPath: app.getPath('documents'),
      filters: FILTERS,
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    return readForPage(event.sender, result.filePaths[0]);
  });

  ipcMain.handle('file:choose-save-path', async (event, suggestedName) => {
    const win = senderWindow(event);
    const result = await dialog.showSaveDialog(win, {
      title: 'Save As',
      defaultPath: path.join(app.getPath('documents'), `${safeFileStem(suggestedName)}.${EXTENSION}`),
      filters: FILTERS,
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const filePath = withExtension(result.filePath);
    return { ok: true, token: issueToken(event.sender, filePath), fileName: path.basename(filePath) };
  });

  ipcMain.handle('file:write', async (event, token, content) => {
    senderWindow(event);
    const filePath = getWindowState(event.sender).tokens.get(token);
    if (!filePath) return { ok: false, error: 'This file is no longer available to save to. Use Save As.' };
    if (typeof content !== 'string') return { ok: false, error: 'Nothing to save.' };
    const fileName = path.basename(filePath);
    try {
      await writeFileAtomic(filePath, content);
    } catch (err) {
      log.warn('main', `Save failed for "${fileName}" (${err.code ?? 'error'}): ${err.message}`);
      return { ok: false, error: err.message };
    }
    log.info('main', `Saved "${fileName}"`);
    // Bookkeeping must never turn a successful save into a failure.
    tracker.fileSaved(event.sender.id, filePath).catch((err) => console.warn('Recent/session update failed:', err));
    cleanupStaleTempFiles(path.dirname(filePath)).catch(() => {});
    return { ok: true };
  });

  // ---- Dialogs -------------------------------------------------------------

  ipcMain.handle('dialog:confirm-unsaved', async (event, fileName) => {
    const win = senderWindow(event);
    const { response } = await messageBox(win, {
      type: 'warning',
      message: `Save changes to ${String(fileName || 'Untitled')}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    return ['save', 'dontSave', 'cancel'][response];
  });

  ipcMain.handle('dialog:message', async (event, { type, title, message, detail } = {}) => {
    const win = senderWindow(event);
    await messageBox(win, {
      type: ['info', 'warning', 'error'].includes(type) ? type : 'info',
      message: String(title || 'Acetate'),
      detail: [message, detail].filter(Boolean).map(String).join('\n\n'),
      buttons: ['OK'],
    });
  });

  // ---- Window / document state --------------------------------------------

  ipcMain.on('window:document-state', (event, next) => {
    const win = senderWindow(event);
    const state = getWindowState(event.sender);
    state.dirty = Boolean(next?.dirty);
    state.canUndo = Boolean(next?.canUndo);
    state.canRedo = Boolean(next?.canRedo);
    const fileToken = typeof next?.fileToken === 'string' ? next.fileToken : null;
    if (fileToken !== state.fileToken) {
      state.fileToken = fileToken;
      const filePath = fileToken ? state.tokens.get(fileToken) : null;
      log.info('main', filePath ? `Document is now "${path.basename(filePath)}"` : 'Document is now Untitled');
      const update = filePath ? tracker.fileOpened(event.sender.id, filePath) : tracker.fileClosed(event.sender.id);
      update.catch((err) => console.warn('Recent/session update failed:', err));
    }
    onDocumentState(win, state);
  });

  // The page calls this after the user confirmed (or there was nothing to save).
  ipcMain.on('window:close', (event) => {
    const win = senderWindow(event);
    getWindowState(event.sender).allowClose = true;
    win.close();
  });

  // ---- Settings ------------------------------------------------------------

  ipcMain.handle('settings:get', (event) => {
    senderWindow(event);
    return settings.get();
  });

  ipcMain.handle('settings:update', async (event, partial) => {
    senderWindow(event);
    try {
      return { ok: true, settings: await settings.update(partial) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ---- Recent files --------------------------------------------------------

  ipcMain.handle('recent:list', async (event) => {
    senderWindow(event);
    const entries = await recent.listWithStatus();
    return entries.map(({ id, name, lastOpenedAt, missing }) => ({ id, name, lastOpenedAt, missing }));
  });

  // -> like file:open, or { canceled: true } if the file is missing (after
  // offering to remove it from the list).
  ipcMain.handle('recent:open', async (event, id) => {
    const win = senderWindow(event);
    const entry = recent.get(id);
    if (!entry) return { canceled: true };
    if (!(await fileExists(entry.path))) {
      const { response } = await messageBox(win, {
        type: 'warning',
        message: `Couldn't find "${entry.name}"`,
        detail: 'It may have been moved, renamed or deleted, or it\'s on a drive that isn\'t connected.',
        buttons: ['Remove from Recent', 'Keep in List'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response === 0) await recent.remove(id);
      return { canceled: true };
    }
    return readForPage(event.sender, entry.path);
  });

  ipcMain.handle('recent:remove', async (event, id) => {
    senderWindow(event);
    await recent.remove(String(id));
  });

  ipcMain.handle('recent:clear', async (event) => {
    senderWindow(event);
    await clearRecent();
  });

  // ---- Crash recovery ------------------------------------------------------

  ipcMain.handle('recovery:write', async (event, content, fileToken) => {
    senderWindow(event);
    const state = getWindowState(event.sender);
    state.recoveryId ??= recovery.newId();
    const originalPath = (fileToken && state.tokens.get(fileToken)) || null;
    const fileName = originalPath ? path.basename(originalPath) : null;
    try {
      await recovery.write(state.recoveryId, { originalPath, fileName, content });
      log.info('main', `Recovery snapshot written (${fileName ?? 'Untitled'})`);
      return { ok: true };
    } catch (err) {
      log.warn('main', `Recovery snapshot failed (${fileName ?? 'Untitled'}): ${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  // Called when there are no unsaved changes left (saved, undone to the saved
  // point) or the document was replaced after Don't Save.
  ipcMain.handle('recovery:discard', async (event) => {
    senderWindow(event);
    const { recoveryId } = getWindowState(event.sender);
    if (!recoveryId) return;
    try {
      if (await recovery.remove(recoveryId)) log.info('main', 'Recovery snapshot discarded (no unsaved changes left)');
    } catch (err) {
      log.warn('main', 'Discarding recovery snapshot failed', err);
    }
  });

  // The page restored a snapshot: it becomes this window's snapshot, so later
  // snapshots overwrite it and saving/closing removes it.
  ipcMain.handle('recovery:adopt', (event, snapshotId) => {
    senderWindow(event);
    const state = getWindowState(event.sender);
    if (state.startupSnapshotIds.has(snapshotId)) {
      state.recoveryId = snapshotId;
      log.info('main', 'Recovery snapshot restored and opened');
    }
  });

  // ---- Logging from the page -----------------------------------------------

  // Rate-limited per window, so a loop of page errors can't flood the log.
  ipcMain.on('log:report', (event, entry) => {
    let state;
    try {
      senderWindow(event);
      state = getWindowState(event.sender);
    } catch {
      return;
    }
    const limiter = state.pageLogLimiter;
    const { allowed, droppedBefore } = limiter.take();
    if (droppedBefore > 0) log.warn('page', `${droppedBefore} more page message(s) were dropped (rate limit)`);
    if (!allowed) {
      // Report the drop count when the window ends, even if the page goes quiet.
      if (!state.pageLogDropTimer) {
        state.pageLogDropTimer = setTimeout(() => {
          state.pageLogDropTimer = null;
          const dropped = limiter.takeDropped();
          if (dropped > 0) log.warn('page', `${dropped} more page message(s) were dropped (rate limit)`);
        }, limiter.windowMs);
      }
      return;
    }
    const level = ['info', 'warn', 'error'].includes(entry?.level) ? entry.level : 'info';
    const message = String(entry?.message ?? '').slice(0, 4000);
    const stack = entry?.stack ? String(entry.stack).slice(0, 8000) : '';
    log.write(level, 'page', stack ? `${message}\n${stack}` : message);
  });

  // ---- Startup -------------------------------------------------------------

  // Runs once per launch: offers crash recovery, then works out what to open.
  // -> { items: [{ kind, token, fileName, content, snapshotId? }], missing: [name], notOpened: [name] }
  ipcMain.handle('startup:begin', async (event) => {
    const win = senderWindow(event);
    const empty = { items: [], missing: [], notOpened: [] };
    if (startupUsed) return empty;
    startupUsed = true;

    const snapshots = await recovery.list();
    let restoreRecovery = false;
    if (snapshots.length > 0) {
      log.warn('main', `Found ${snapshots.length} recovery snapshot(s): Acetate didn't close properly last time`);
      await whenShown(win);
      const names = snapshots.map((s) => `• ${s.fileName ?? 'Untitled'} (${new Date(s.writtenAt).toLocaleString()})`);
      const { response } = await messageBox(win, {
        type: 'warning',
        message: "Acetate didn't close properly. Restore your unsaved work?",
        detail: names.join('\n'),
        buttons: ['Restore', 'Discard'],
        defaultId: 0,
        cancelId: 0, // Esc keeps the work; discarding should be deliberate
      });
      restoreRecovery = response === 0;
      log.info('main', `User chose ${restoreRecovery ? 'Restore' : 'Discard'} for ${snapshots.length} recovery snapshot(s)`);
      if (!restoreRecovery) await recovery.removeAll();
    }

    const plan = await planStartup({
      snapshots,
      restoreRecovery,
      lastSession: startupInput.lastSession,
      startupBehavior: settings.get().startupBehavior,
      requestedFile: startupInput.requestedFile,
      exists: (p) => fileExists(p),
    });

    const result = { ...empty, missing: plan.missing.map((p) => path.basename(p)) };
    if (result.missing.length) log.warn('main', `Last-session file(s) not found: ${result.missing.join(', ')}`);
    // One document per window until tabs (prompt 09): open the first, list the rest.
    const [first, ...rest] = plan.open;
    result.notOpened = rest.map((item) => (item.path ? path.basename(item.path) : 'Untitled (recovered)'));
    if (first?.kind === 'recovery') {
      try {
        const snap = await recovery.read(first.snapshotId);
        getWindowState(event.sender).startupSnapshotIds.add(snap.id);
        result.items.push({
          kind: 'recovery',
          snapshotId: snap.id,
          token: snap.originalPath ? issueToken(event.sender, snap.originalPath) : null,
          fileName: snap.originalPath ? path.basename(snap.originalPath) : null,
          content: snap.content,
        });
      } catch (err) {
        log.error('main', 'Reading recovery snapshot failed', err);
        result.missing.push('Unsaved work (the recovery snapshot was unreadable)');
      }
    } else if (first?.kind === 'file') {
      const read = await readForPage(event.sender, first.path);
      if (read.ok) result.items.push({ kind: 'file', token: read.token, fileName: read.fileName, content: read.content });
      else result.missing.push(read.fileName);
    }
    return result;
  });

  async function clearRecent() {
    await recent.clear();
    app.clearRecentDocuments();
  }

  return { clearRecent, readForPage };
}

module.exports = { registerIpc, getWindowState, peekWindowState, resetWindowState, forgetWindowState };
