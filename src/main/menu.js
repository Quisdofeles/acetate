'use strict';

// The application menu. Items that act on the document don't do the work
// here: they send a command to the page, which owns the DocumentSession.

const { Menu } = require('electron');

// Menu labels treat & as a mnemonic marker; show it literally in project names.
const escapeLabel = (text) => text.replace(/&/g, '&&');

// `send(command, win, payload)` forwards a command to a window's page.
// `reload(win)` reloads it (the page saves first).
// `recentProjects` is [{ id, name }], most recently opened first.
// `openLogFolder()` shows the logs in Explorer.
function buildMenu({ send, reload, recentProjects = [], openLogFolder }) {
  const command = (name) => (_item, win) => send(name, win);

  const recentItems = recentProjects.length
    ? recentProjects.map((p) => ({
      label: escapeLabel(p.name),
      click: (_item, win) => send('open-project', win, { id: p.id }),
    }))
    : [{ label: 'No Projects Yet', enabled: false }];

  return Menu.buildFromTemplate([
    {
      label: '&File',
      submenu: [
        { id: 'new', label: '&New', accelerator: 'CmdOrCtrl+N', click: command('new') },
        { id: 'import', label: '&Import .acet…', accelerator: 'CmdOrCtrl+O', click: command('import') },
        { id: 'openRecent', label: 'Open &Recent', submenu: recentItems },
        { type: 'separator' },
        // Saving is automatic; this just saves right now instead of in a second.
        { id: 'save', label: '&Save Now', accelerator: 'CmdOrCtrl+S', click: command('save') },
        { id: 'duplicate', label: '&Duplicate', click: command('duplicate') },
        // TEMPORARY (Revisions 03): opens a plain text field in the debug
        // readout. The real rename comes with the gallery (prompt 06).
        { id: 'renameProject', label: 'Rena&me Project…', click: command('rename-project') },
        { id: 'export', label: '&Export .acet…', accelerator: 'CmdOrCtrl+Shift+E', click: command('export') },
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
    // TEMPORARY (prompt 04): for testing saving by hand. Remove when the real
    // workspace UI arrives.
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
