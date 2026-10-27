'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// main.js passes the version as a command-line switch because a sandboxed
// preload has no file system access to read package.json.
function readVersion() {
  const prefix = '--acetate-version=';
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : 'unknown';
}

// Subscribes to a main -> page channel. Returns an unsubscribe function.
function subscribe(channel, callback, map = (...args) => args) {
  const listener = (_event, ...args) => callback(...map(...args));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const idOrNull = (id) => (id === null || id === undefined ? null : String(id));

// The page's only way to reach the main process. Keep it small and specific:
// no general file access, no raw ipcRenderer. Library projects are referred to
// by id and exported files by opaque tokens, never by path.
contextBridge.exposeInMainWorld('acetate', {
  version: readVersion(),

  library: {
    // -> { projects: [{ id, name, folderId, createdAt, modifiedAt, lastOpenedAt }],
    //      folders: [{ id, name, createdAt }], trash: [{ ...project, trashedAt }] }
    list: () => ipcRenderer.invoke('library:list'),
    // -> { ok: true, id, name, content, images: { hash: Uint8Array } } | { ok: false, error }
    open: (id) => ipcRenderer.invoke('library:open', String(id)),
    // Writes project.json and any new images. id null creates the project.
    // -> { ok: true, id } | { ok: false, error }
    save: (id, { name, savedAt, content, images }) => ipcRenderer.invoke('library:save', idOrNull(id), {
      name: String(name ?? ''), savedAt: String(savedAt ?? ''), content, images: images ?? {},
    }),
    // Renames a project (not a design edit). -> { ok: true, name } | { ok: false, error }
    rename: (id, name) => ipcRenderer.invoke('library:rename', String(id), String(name ?? '')),
    // A project found damaged when opening: moved to the library's Damaged folder.
    setAside: (id) => ipcRenderer.invoke('library:set-aside', String(id)),
    trash: (id) => ipcRenderer.invoke('library:trash', String(id)),
    restore: (id) => ipcRenderer.invoke('library:restore', String(id)),
    // Folders (no UI yet). Each -> { ok: true, ... } | { ok: false, error }
    createFolder: (name) => ipcRenderer.invoke('library:create-folder', String(name ?? '')),
    renameFolder: (id, name) => ipcRenderer.invoke('library:rename-folder', String(id), String(name ?? '')),
    deleteFolder: (id) => ipcRenderer.invoke('library:delete-folder', String(id)),
    moveToFolder: (projectId, folderId) => ipcRenderer.invoke('library:move-to-folder', String(projectId), idOrNull(folderId)),
    onChange: (callback) => subscribe('library-changed', callback, () => []),
  },

  files: {
    // Shows the Import dialog and reads the .acet file.
    // -> { canceled: true } | { ok: true, fileName, content } | { ok: false, fileName, error }
    import: () => ipcRenderer.invoke('file:import'),
    // Shows the Export dialog. -> { canceled: true } | { ok: true, token, fileName }
    chooseExportPath: (suggestedName) => ipcRenderer.invoke('file:choose-export-path', String(suggestedName ?? '')),
    // Safely writes text to a file the user picked. -> { ok: true } | { ok: false, error }
    write: (token, content) => ipcRenderer.invoke('file:write', String(token), content),
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    // -> { ok: true, settings } | { ok: false, error }
    update: (partial) => ipcRenderer.invoke('settings:update', partial),
    onChange: (callback) => subscribe('settings-changed', callback),
  },

  recovery: {
    // Writes this window's recovery snapshot (.acet text) when the library
    // can't be written. projectId null for a project not created yet.
    write: (content, projectId, projectName) => ipcRenderer.invoke('recovery:write', content, idOrNull(projectId), projectName ?? null),
    // Deletes this window's snapshot (the work is in the library again).
    discard: () => ipcRenderer.invoke('recovery:discard'),
    // Leaves this window's snapshot on disk for the next launch (the user
    // moved on from work that couldn't be saved).
    release: () => ipcRenderer.invoke('recovery:release'),
    // After restoring a snapshot at startup, make it this window's snapshot.
    adopt: (snapshotId) => ipcRenderer.invoke('recovery:adopt', String(snapshotId)),
  },

  log: {
    // Adds a line to the log file (main rate-limits these). Never throws.
    report: (level, message, stack) => {
      try {
        ipcRenderer.send('log:report', {
          level: String(level),
          message: String(message ?? '').slice(0, 4000),
          stack: stack ? String(stack).slice(0, 8000) : null,
        });
      } catch {
        // Logging must never break the page.
      }
    },
  },

  startup: {
    // Once per launch: offers recovery and returns what to open.
    // -> { items: [{ kind: 'recovery' | 'import' | 'project', ... }], problems, damaged, notOpened, libraryError }
    begin: () => ipcRenderer.invoke('startup:begin'),
  },

  dialogs: {
    // Autosave failed and the user is leaving the project.
    // -> 'retry' | 'proceed' | 'cancel'
    saveFailed: ({ name, error, action, kept } = {}) => ipcRenderer.invoke('dialog:save-failed', {
      name: String(name ?? ''), error: String(error ?? ''), action: String(action ?? ''), kept: Boolean(kept),
    }),
    showMessage: ({ type, title, message, detail } = {}) => ipcRenderer.invoke('dialog:message', { type, title, message, detail }),
    showError: ({ title, message, detail } = {}) => ipcRenderer.invoke('dialog:message', { type: 'error', title, message, detail }),
  },

  window: {
    // Lets main grey out Undo/Redo, know whether closing must wait for a
    // save, and track which project is open (Open Recent, last session).
    setDocumentState: ({ saveStatus, canUndo, canRedo, projectId } = {}) => {
      ipcRenderer.send('window:document-state', {
        saveStatus: String(saveStatus ?? 'saved'), canUndo: Boolean(canUndo), canRedo: Boolean(canRedo), projectId: idOrNull(projectId),
      });
    },
    // Closes the window without asking again.
    close: () => ipcRenderer.send('window:close'),
    // Reloads the page (after it has saved).
    reload: () => ipcRenderer.send('window:reload'),
  },

  // Menu commands and requests from main: callback(command, payload).
  onCommand: (callback) => subscribe('command', callback, (command, payload) => [String(command), payload ?? null]),
});
