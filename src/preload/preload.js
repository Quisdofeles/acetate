'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// main.js passes the version as a command-line switch because a sandboxed
// preload has no file system access to read package.json.
function readVersion() {
  const prefix = '--acetate-version=';
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : 'unknown';
}

// The page's only way to reach the main process. Keep it small and specific:
// no general file access, no raw ipcRenderer. Files are referred to by opaque
// tokens the main process hands out after a dialog, never by path.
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

  dialogs: {
    // -> 'save' | 'dontSave' | 'cancel'
    confirmUnsaved: (fileName) => ipcRenderer.invoke('dialog:confirm-unsaved', String(fileName ?? '')),
    showError: ({ title, message, detail } = {}) => ipcRenderer.invoke('dialog:error', { title, message, detail }),
  },

  window: {
    // Lets main grey out Undo/Redo and know whether closing needs a prompt.
    setDocumentState: ({ dirty, canUndo, canRedo } = {}) => {
      ipcRenderer.send('window:document-state', { dirty: Boolean(dirty), canUndo: Boolean(canUndo), canRedo: Boolean(canRedo) });
    },
    // Closes the window without asking again.
    close: () => ipcRenderer.send('window:close'),
  },

  // Menu commands and close requests from main. Returns an unsubscribe function.
  onCommand: (callback) => {
    const listener = (_event, command) => callback(String(command));
    ipcRenderer.on('command', listener);
    return () => ipcRenderer.removeListener('command', listener);
  },
});
