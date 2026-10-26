'use strict';

// The application menu. Items that act on the document don't do the work
// here: they send a command to the page, which owns the DocumentSession.

const { Menu } = require('electron');

// Menu labels treat & as a mnemonic marker; show it literally in file names.
const escapeLabel = (text) => text.replace(/&/g, '&&');

// `send(command, win, payload)` forwards a command to a window's page.
// `reload(win)` reloads it (main.js guards unsaved changes first).
// `recentFiles` is [{ id, name, missing }], newest first.
// `clearRecent()` empties the recent list. `openLogFolder()` shows the logs in Explorer.
function buildMenu({ send, reload, recentFiles = [], clearRecent, openLogFolder }) {
  const command = (name) => (_item, win) => send(name, win);

  const recentItems = recentFiles.length
    ? recentFiles.map((f) => ({
      label: escapeLabel(f.missing ? `${f.name} (not found)` : f.name),
      enabled: !f.missing,
      click: (_item, win) => send('open-recent', win, { id: f.id }),
    }))
    : [{ label: 'No Recent Files', enabled: false }];

  return Menu.buildFromTemplate([
    {
      label: '&File',
      submenu: [
        { id: 'new', label: '&New', accelerator: 'CmdOrCtrl+N', click: command('new') },
        { id: 'open', label: '&Open…', accelerator: 'CmdOrCtrl+O', click: command('open') },
        {
          id: 'openRecent',
          label: 'Open &Recent',
          submenu: [
            ...recentItems,
            { type: 'separator' },
            { id: 'clearRecent', label: '&Clear Recent', enabled: recentFiles.length > 0, click: () => clearRecent() },
          ],
        },
        { type: 'separator' },
        { id: 'save', label: '&Save', accelerator: 'CmdOrCtrl+S', click: command('save') },
        { id: 'saveAs', label: 'Save &As…', accelerator: 'CmdOrCtrl+Shift+S', click: command('saveAs') },
        { type: 'separator' },
        { role: 'quit', label: 'E&xit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { id: 'undo', label: '&Undo', accelerator: 'CmdOrCtrl+Z', enabled: false, click: command('undo') },
        // Ctrl+Y also redoes; Windows menus can't show two accelerators, so
        // main.js catches Ctrl+Y separately.
        { id: 'redo', label: '&Redo', accelerator: 'CmdOrCtrl+Shift+Z', enabled: false, click: command('redo') },
      ],
    },
    {
      label: '&View',
      submenu: [
        { id: 'reload', label: '&Reload', accelerator: 'CmdOrCtrl+R', click: (_item, win) => reload(win) },
        { role: 'toggleDevTools', label: 'Toggle &DevTools' },
      ],
    },
    // TEMPORARY (prompt 04): for testing save/open by hand. Remove when the
    // real workspace UI arrives.
    {
      label: '&Debug',
      submenu: [
        { id: 'debugAddShape', label: 'Add &test shape', click: command('debugAddShape') },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { id: 'openLogFolder', label: 'Open &Log Folder', click: () => openLogFolder() },
      ],
    },
  ]);
}

// Greys Undo/Redo out when there's nothing to undo or redo.
function updateMenuState(menu, { canUndo, canRedo }) {
  if (!menu) return;
  const undo = menu.getMenuItemById('undo');
  const redo = menu.getMenuItemById('redo');
  if (undo) undo.enabled = canUndo;
  if (redo) redo.enabled = canRedo;
}

module.exports = { buildMenu, updateMenuState };
