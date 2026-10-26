'use strict';

// IPC handlers behind the preload API: file dialogs, reading and writing
// .acet files, message boxes, and per-window document state.
//
// File paths never leave the main process. When the user picks a file in a
// dialog, the page gets an opaque token for it, and can only read/write files
// through tokens it was given. So the page has no general file access, even
// if it were compromised.

const path = require('node:path');
const crypto = require('node:crypto');
const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { writeFileAtomic, readTextFile } = require('./file-io');

const EXTENSION = 'acet';
const FILTERS = [{ name: 'Acetate file', extensions: [EXTENSION] }];

// webContents.id -> { tokens: Map<token, path>, dirty, canUndo, canRedo, allowClose, rendererGone }
const windowStates = new Map();

function freshState() {
  return { tokens: new Map(), dirty: false, canUndo: false, canRedo: false, allowClose: false, rendererGone: false };
}

function getWindowState(webContents) {
  if (!windowStates.has(webContents.id)) windowStates.set(webContents.id, freshState());
  return windowStates.get(webContents.id);
}

// A reload starts a blank page with a new document, so old tokens and flags go.
function resetWindowState(webContents) {
  windowStates.set(webContents.id, freshState());
}

function forgetWindowState(webContentsId) {
  windowStates.delete(webContentsId);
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

function registerIpc({ onDocumentState }) {
  ipcMain.handle('file:open', async (event) => {
    const win = senderWindow(event);
    const result = await dialog.showOpenDialog(win, {
      title: 'Open',
      defaultPath: app.getPath('documents'),
      filters: FILTERS,
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const filePath = result.filePaths[0];
    const fileName = path.basename(filePath);
    try {
      const content = await readTextFile(filePath);
      return { ok: true, token: issueToken(event.sender, filePath), fileName, content };
    } catch (err) {
      return { ok: false, fileName, error: err.message };
    }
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
    try {
      await writeFileAtomic(filePath, content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('dialog:confirm-unsaved', async (event, fileName) => {
    const win = senderWindow(event);
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Acetate',
      message: `Save changes to ${String(fileName || 'Untitled')}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    return ['save', 'dontSave', 'cancel'][response];
  });

  ipcMain.handle('dialog:error', async (event, { title, message, detail } = {}) => {
    const win = senderWindow(event);
    await dialog.showMessageBox(win, {
      type: 'error',
      title: 'Acetate',
      message: String(title || 'Something went wrong'),
      detail: [message, detail].filter(Boolean).map(String).join('\n\n'),
      buttons: ['OK'],
      noLink: true,
    });
  });

  ipcMain.on('window:document-state', (event, state) => {
    const win = senderWindow(event);
    const current = getWindowState(event.sender);
    current.dirty = Boolean(state?.dirty);
    current.canUndo = Boolean(state?.canUndo);
    current.canRedo = Boolean(state?.canRedo);
    onDocumentState(win, current);
  });

  // The page calls this after the user confirmed (or there was nothing to save).
  ipcMain.on('window:close', (event) => {
    const win = senderWindow(event);
    getWindowState(event.sender).allowClose = true;
    win.close();
  });
}

module.exports = { registerIpc, getWindowState, resetWindowState, forgetWindowState };
