'use strict';

// IPC handlers behind the preload API: the project library, import/export
// dialogs, message boxes, settings, recovery snapshots, startup, and
// per-window document state.
//
// File paths never leave the main process. Library projects are referred to
// by id (main builds every path from a validated UUID). For Export, the page
// gets an opaque token for the file the user picked and can only write
// through tokens it was given. So the page has no general file access, even
// if compromised.

const path = require('node:path');
const crypto = require('node:crypto');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { writeFileAtomic, readTextFile, cleanupStaleTempFiles } = require('./file-io');
const { planStartup } = require('./startup');
const { log, RateLimiter } = require('./logger');

const EXTENSION = 'acet';
const FILTERS = [{ name: 'Acetate file', extensions: [EXTENSION] }];
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// webContents.id -> per-window state (see freshState)
const windowStates = new Map();

function freshState() {
  return {
    tokens: new Map(), // export token -> file path
    projectId: null, // library project open in the page (null = Untitled, not created yet)
    projectName: null,
    saveStatus: 'saved', // 'saved' | 'pending' | 'saving' | 'failed' (see autosave.js)
    canUndo: false,
    canRedo: false,
    view: 'launcher', // 'launcher' | 'project': what the page is showing
    projectOpen: false, // a project is open (maybe behind the launcher), even an untitled one
    allowClose: false,
    rendererGone: false,
    recoveryId: null, // this window's recovery snapshot id
    startupSnapshotIds: new Set(), // snapshots this window may adopt
    reopenProjectId: null, // after a reload, the project to open again
    pageLogLimiter: new RateLimiter({ max: 20, windowMs: 10_000 }),
  };
}

function getWindowState(webContents) {
  if (!windowStates.has(webContents.id)) windowStates.set(webContents.id, freshState());
  return windowStates.get(webContents.id);
}

// A reload starts a blank page, so tokens and flags go. The recovery id is
// kept so an old snapshot is still cleaned up, and the open project is
// remembered so the reloaded page reopens it.
function resetWindowState(webContents) {
  const old = windowStates.get(webContents.id);
  windowStates.set(webContents.id, {
    ...freshState(),
    recoveryId: old?.recoveryId ?? null,
    reopenProjectId: old?.projectId ?? null,
  });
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

// Turns a project name into something Windows accepts as a filename.
function safeFileStem(name) {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(name ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 120);
  return cleaned.replace(/[. ]+$/, '') || 'Untitled';
}

// Reads an .acet file to import: -> { ok, fileName, content } | { ok: false, fileName, error }
async function readImport(filePath) {
  const fileName = path.basename(filePath);
  try {
    return { ok: true, fileName, content: await readTextFile(filePath) };
  } catch (err) {
    log.warn('main', `Couldn't read "${fileName}" to import: ${err.message}`);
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

// Runs a library operation for the page: -> { ok: true, ...result } | { ok: false, error }
async function attempt(label, task) {
  try {
    return { ok: true, ...(await task()) };
  } catch (err) {
    log.warn('main', `${label} failed: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

// services: { settings, library, recovery, tracker }
// startupInput: { lastSession, requestedFile, damaged, libraryError } captured before any window opened.
function registerIpc({ services, startupInput, onDocumentState }) {
  const { settings, library, recovery, tracker } = services;
  let startupUsed = false;

  settings.on('change', () => broadcast('settings-changed', settings.getForPage()));
  library.on('change', () => broadcast('library-changed'));

  // ---- Library ---------------------------------------------------------------

  ipcMain.handle('library:list', (event) => {
    senderWindow(event);
    return library.list();
  });

  // -> { ok, id, name, content, images: { hash: bytes } } | { ok: false, error }
  ipcMain.handle('library:open', (event, id) => {
    senderWindow(event);
    return attempt('Opening a project', () => library.readProject(String(id)));
  });

  // id null creates the project. -> { ok, id } | { ok: false, error }
  ipcMain.handle('library:save', (event, id, payload) => {
    senderWindow(event);
    const state = getWindowState(event.sender);
    return attempt(`Saving "${payload?.name ?? 'Untitled'}"`, async () => {
      if (!isPlainObject(payload) || !isPlainObject(payload.images ?? {})) throw new Error('Nothing to save');
      const images = {};
      for (const [hash, bytes] of Object.entries(payload.images ?? {})) {
        if (!(bytes instanceof Uint8Array)) throw new Error('Image data must be bytes');
        images[hash] = bytes;
      }
      const projectId = id === null ? null : String(id);
      const savedId = await library.saveProject(projectId, {
        name: String(payload.name ?? 'Untitled'),
        savedAt: payload.savedAt,
        content: payload.content,
        images,
        folderId: typeof payload.folderId === 'string' ? payload.folderId : null,
      });
      // Autosave runs every second or so: only creations and failures are logged.
      if (projectId === null) log.info('main', `Created project "${payload.name}" in the library`);
      if (state.saveStatus === 'failed') log.info('main', `Saving "${payload.name}" works again`);
      return { id: savedId };
    });
  });

  // Not a design edit: the name lives in the library. -> { ok, name } (trimmed)
  ipcMain.handle('library:rename', (event, id, name) => {
    senderWindow(event);
    return attempt('Renaming a project', async () => {
      const before = library.getProject(String(id))?.name;
      const clean = await library.renameProject(String(id), name);
      log.info('main', `Renamed project "${before}" to "${clean}"`);
      return { name: clean };
    });
  });

  // The page found this project damaged when opening it.
  ipcMain.handle('library:set-aside', (event, id) => {
    senderWindow(event);
    return attempt('Setting aside a damaged project', async () => {
      const entry = await library.setAside(String(id), 'damaged (found when opening)');
      log.warn('main', `Project "${entry.name}" was damaged and was moved to the library's Damaged folder`);
    });
  });

  ipcMain.handle('library:trash', (event, id) => {
    senderWindow(event);
    return attempt('Moving a project to the trash', async () => {
      if (tracker.isOpen(String(id))) throw new Error("A project that's open can't be moved to the trash.");
      const entry = await library.trashProject(String(id));
      log.info('main', `Moved "${entry.name}" to the trash`);
    });
  });

  ipcMain.handle('library:restore', (event, id) => {
    senderWindow(event);
    return attempt('Restoring a project from the trash', () => library.restoreProject(String(id)));
  });

  ipcMain.handle('library:create-folder', (event, name, parentId) => {
    senderWindow(event);
    return attempt('Creating a folder', async () => ({
      id: await library.createFolder(String(name ?? ''), parentId === null ? null : String(parentId)),
    }));
  });

  ipcMain.handle('library:move-folder', (event, id, parentId) => {
    senderWindow(event);
    return attempt('Moving a folder', () => library.moveFolder(String(id), parentId === null ? null : String(parentId)));
  });

  // The launcher's Custom order: [{ kind: 'project' | 'folder', id }].
  ipcMain.handle('library:set-order', (event, items) => {
    senderWindow(event);
    return attempt('Reordering', () => {
      if (!Array.isArray(items)) throw new Error('Nothing to reorder');
      return library.setOrder(items.map((i) => ({ kind: i?.kind === 'folder' ? 'folder' : 'project', id: String(i?.id) })));
    });
  });

  ipcMain.handle('library:rename-folder', (event, id, name) => {
    senderWindow(event);
    return attempt('Renaming a folder', () => library.renameFolder(String(id), String(name ?? '')));
  });

  ipcMain.handle('library:delete-folder', (event, id) => {
    senderWindow(event);
    return attempt('Deleting a folder', () => library.deleteFolder(String(id)));
  });

  ipcMain.handle('library:move-to-folder', (event, projectId, folderId) => {
    senderWindow(event);
    return attempt('Moving a project to a folder', () => (
      library.moveProjectToFolder(String(projectId), folderId === null ? null : String(folderId))
    ));
  });

  // ---- Import / export -------------------------------------------------------

  ipcMain.handle('file:import', async (event) => {
    const win = senderWindow(event);
    const result = await dialog.showOpenDialog(win, {
      title: 'Import .acet',
      defaultPath: app.getPath('documents'),
      filters: FILTERS,
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    return readImport(result.filePaths[0]);
  });

  ipcMain.handle('file:choose-export-path', async (event, suggestedName) => {
    const win = senderWindow(event);
    const result = await dialog.showSaveDialog(win, {
      title: 'Export .acet',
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
    if (!filePath) return { ok: false, error: 'This file is no longer available. Export again.' };
    if (typeof content !== 'string') return { ok: false, error: 'Nothing to export.' };
    const fileName = path.basename(filePath);
    try {
      await writeFileAtomic(filePath, content);
    } catch (err) {
      log.warn('main', `Export failed for "${fileName}" (${err.code ?? 'error'}): ${err.message}`);
      return { ok: false, error: err.message };
    }
    log.info('main', `Exported "${fileName}"`);
    cleanupStaleTempFiles(path.dirname(filePath)).catch(() => {});
    return { ok: true };
  });

  // ---- Dialogs -------------------------------------------------------------

  // Autosave couldn't write the project and the user is leaving it (closing,
  // switching project, reloading). -> 'retry' | 'proceed' | 'cancel'
  ipcMain.handle('dialog:save-failed', async (event, { name, error, action, kept } = {}) => {
    const win = senderWindow(event);
    const proceedLabel = { close: 'Close Anyway', reload: 'Reload Anyway' }[action] ?? 'Continue Anyway';
    const { response } = await messageBox(win, {
      type: 'warning',
      message: `Couldn't save "${String(name || 'Untitled')}" to your library`,
      detail: [
        String(error || ''),
        kept
          ? 'If you continue, your latest changes are kept as recovery data and offered next time Acetate starts.'
          : "If you continue, your latest changes will be lost: they couldn't be kept as recovery data either.",
      ].filter(Boolean).join('\n\n'),
      buttons: ['Try Again', proceedLabel, 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    return ['retry', 'proceed', 'cancel'][response];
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
    state.saveStatus = ['saved', 'pending', 'saving', 'failed'].includes(next?.saveStatus) ? next.saveStatus : 'saved';
    state.canUndo = Boolean(next?.canUndo);
    state.canRedo = Boolean(next?.canRedo);
    state.view = next?.view === 'project' ? 'project' : 'launcher';
    state.projectOpen = Boolean(next?.projectOpen);
    const projectId = typeof next?.projectId === 'string' && library.hasProject(next.projectId) ? next.projectId : null;
    if (projectId !== state.projectId) {
      state.projectId = projectId;
      state.projectName = projectId ? library.getProject(projectId).name : null;
      log.info('main', projectId ? `Project is now "${state.projectName}"` : 'Project is now Untitled');
      const update = projectId ? tracker.projectOpened(event.sender.id, projectId) : tracker.projectClosed(event.sender.id);
      update.catch((err) => console.warn('Session update failed:', err));
    }
    onDocumentState(win, state);
  });

  // The page calls this once its work is saved (or the user chose to go anyway).
  ipcMain.on('window:close', (event) => {
    const win = senderWindow(event);
    getWindowState(event.sender).allowClose = true;
    win.close();
  });

  ipcMain.on('window:reload', (event) => {
    senderWindow(event);
    event.sender.reload();
  });

  // ---- Settings ------------------------------------------------------------

  ipcMain.handle('settings:get', (event) => {
    senderWindow(event);
    return settings.getForPage();
  });

  ipcMain.handle('settings:update', async (event, partial) => {
    senderWindow(event);
    try {
      await settings.update(partial, { fromPage: true });
      return { ok: true, settings: settings.getForPage() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ---- Recovery snapshots --------------------------------------------------

  ipcMain.handle('recovery:write', async (event, content, projectId, projectName) => {
    senderWindow(event);
    const state = getWindowState(event.sender);
    state.recoveryId ??= recovery.newId();
    const id = typeof projectId === 'string' && library.hasProject(projectId) ? projectId : null;
    const name = typeof projectName === 'string' ? projectName.slice(0, 200) : null;
    try {
      await recovery.write(state.recoveryId, { projectId: id, projectName: name, content });
      log.info('main', `Recovery snapshot written ("${name ?? 'Untitled'}")`);
      return { ok: true };
    } catch (err) {
      log.warn('main', `Recovery snapshot failed ("${name ?? 'Untitled'}"): ${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  // Called once the work is safely in the library again.
  ipcMain.handle('recovery:discard', async (event) => {
    senderWindow(event);
    const { recoveryId } = getWindowState(event.sender);
    if (!recoveryId) return;
    try {
      if (await recovery.remove(recoveryId)) log.info('main', 'Recovery snapshot discarded (saved to the library)');
    } catch (err) {
      log.warn('main', 'Discarding recovery snapshot failed', err);
    }
  });

  // The user left a project whose work only exists as this snapshot (Close /
  // Continue Anyway). The window forgets it, so the next project's saves
  // can't remove it; it's offered at the next launch.
  ipcMain.handle('recovery:release', (event) => {
    senderWindow(event);
    const state = getWindowState(event.sender);
    if (state.recoveryId) log.warn('main', 'Left a project with unsaved work; its recovery snapshot is kept for next launch');
    state.recoveryId = null;
  });

  // The page restored a snapshot: it becomes this window's snapshot, so the
  // next successful save removes it.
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

  // Once per launch: offers recovery, then works out what to open. A reload
  // gets the project the page had open.
  // -> { items: [{ kind: 'recovery' | 'import' | 'project', ... }], problems: [text],
  //      damaged: [name], notOpened: [name], libraryError }
  ipcMain.handle('startup:begin', async (event) => {
    const win = senderWindow(event);
    const state = getWindowState(event.sender);
    const result = { items: [], problems: [], damaged: [], notOpened: [], libraryError: null };
    if (startupUsed) {
      const id = state.reopenProjectId;
      if (id && library.hasProject(id)) await openProjectItem(id, result);
      return result;
    }
    startupUsed = true;
    result.damaged = startupInput.damaged.map((d) => d.name);
    result.libraryError = startupInput.libraryError;

    const snapshots = await recovery.list();
    let restoreRecovery = false;
    if (snapshots.length > 0) {
      log.warn('main', `Found ${snapshots.length} recovery snapshot(s): work that wasn't saved to the library last time`);
      await whenShown(win);
      const names = snapshots.map((s) => `• ${s.projectName ?? 'Untitled'} (${new Date(s.writtenAt).toLocaleString()})`);
      const { response } = await messageBox(win, {
        type: 'warning',
        message: "Some work wasn't saved to your library last time. Restore it?",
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
      projectExists: (id) => library.hasProject(id),
    });

    // One project per window until tabs (prompt 09): open the first, list the rest.
    const [first, ...rest] = plan.open;
    result.notOpened = rest.map((item) => {
      if (item.kind === 'import') return path.basename(item.path);
      const snap = snapshots.find((s) => s.id === item.snapshotId);
      return library.getProject(item.projectId)?.name ?? (snap ? `${snap.projectName ?? 'Untitled'} (recovered)` : 'A project');
    });
    if (first?.kind === 'recovery') {
      try {
        const snap = await recovery.read(first.snapshotId);
        state.startupSnapshotIds.add(snap.id);
        const projectId = snap.projectId && library.hasProject(snap.projectId) ? snap.projectId : null;
        result.items.push({
          kind: 'recovery', snapshotId: snap.id, projectId, name: snap.projectName, content: snap.content,
        });
      } catch (err) {
        log.error('main', 'Reading recovery snapshot failed', err);
        result.problems.push('Unsaved work (the recovery snapshot was unreadable)');
      }
    } else if (first?.kind === 'import') {
      const read = await readImport(first.path);
      if (read.ok) result.items.push({ kind: 'import', fileName: read.fileName, content: read.content });
      else result.problems.push(`${read.fileName} (${read.error})`);
    } else if (first?.kind === 'project') {
      await openProjectItem(first.projectId, result);
    }
    return result;
  });

  async function openProjectItem(id, result) {
    try {
      result.items.push({ kind: 'project', ...(await library.readProject(id)) });
    } catch (err) {
      log.warn('main', `Couldn't open a last-session project: ${err.message}`);
      result.problems.push(`${library.getProject(id)?.name ?? 'A project'} (${err.message})`);
    }
  }

  return { readImport };
}

module.exports = { registerIpc, getWindowState, peekWindowState, resetWindowState, forgetWindowState };
