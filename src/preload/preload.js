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

// The page's only way to reach the main process. Keep it small and specific:
// no general file access, no raw ipcRenderer. Files are referred to by opaque
// tokens (or recent-file ids) the main process hands out, never by path.
contextBridge.exposeInMainWorld('acetate', {
  version: readVersion(),

  files: {
    // Shows the Open dialog and reads the file.
    // -> { canceled: true } | { ok: true, token, fileName, content } | { ok: false, fileName, error }
    open: () => ipcRenderer.invoke('file:open'),
    // Shows the Save As dialog. -> { canceled: true } | { ok: true, token, fileName }
    chooseSavePath: (suggestedName) => ipcRenderer.invoke('file:choose-save-path', String(suggestedName ?? '')),
    // Safely writes text to a file the user picked. -> { ok: true } | { ok: false, error }
    write: (token, content) => ipcRenderer.invoke('file:write', String(token), content),
  },

  recent: {
    // -> [{ id, name, lastOpenedAt, missing }], newest first
    list: () => ipcRenderer.invoke('recent:list'),
    // -> like files.open, or { canceled: true } if the file is missing
    open: (id) => ipcRenderer.invoke('recent:open', String(id)),
    remove: (id) => ipcRenderer.invoke('recent:remove', String(id)),
    clear: () => ipcRenderer.invoke('recent:clear'),
    onChange: (callback) => subscribe('recent-changed', callback, () => []),
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    // -> { ok: true, settings } | { ok: false, error }
    update: (partial) => ipcRenderer.invoke('settings:update', partial),
    onChange: (callback) => subscribe('settings-changed', callback),
  },

  recovery: {
    // Writes this window's crash-recovery snapshot (.acet text). fileToken is
    // the open file's token, or null for an Untitled document.
    write: (content, fileToken) => ipcRenderer.invoke('recovery:write', content, fileToken ?? null),
    // Deletes this window's snapshot (saved, discarded, or no unsaved changes left).
    discard: () => ipcRenderer.invoke('recovery:discard'),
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
    // Once per launch: offers crash recovery and returns what to open.
    // -> { items: [{ kind: 'recovery' | 'file', token, fileName, content, snapshotId? }], missing: [name], notOpened: [name] }
    begin: () => ipcRenderer.invoke('startup:begin'),
  },

  dialogs: {
    // -> 'save' | 'dontSave' | 'cancel'
    confirmUnsaved: (fileName) => ipcRenderer.invoke('dialog:confirm-unsaved', String(fileName ?? '')),
    showMessage: ({ type, title, message, detail } = {}) => ipcRenderer.invoke('dialog:message', { type, title, message, detail }),
    showError: ({ title, message, detail } = {}) => ipcRenderer.invoke('dialog:message', { type: 'error', title, message, detail }),
  },

  window: {
    // Lets main grey out Undo/Redo, know whether closing needs a prompt, and
    // track which file is open (recent files, last session).
    setDocumentState: ({ dirty, canUndo, canRedo, fileToken } = {}) => {
      ipcRenderer.send('window:document-state', {
        dirty: Boolean(dirty), canUndo: Boolean(canUndo), canRedo: Boolean(canRedo), fileToken: fileToken ?? null,
      });
    },
    // Closes the window without asking again.
    close: () => ipcRenderer.send('window:close'),
  },

  // Menu commands and close requests from main: callback(command, payload).
  onCommand: (callback) => subscribe('command', callback, (command, payload) => [String(command), payload ?? null]),
});
