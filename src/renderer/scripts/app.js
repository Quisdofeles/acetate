// Renderer entry point. window.acetate is the only bridge to the main process.

import { installLogBridge } from './log-bridge.js';
import { DocumentController } from './document-controller.js';
import { Launcher } from './launcher/launcher.js';
import { setFolderReducedMotion } from './ui/folder.js';
import { mountDebugReadout, addTestShape } from './debug-readout.js'; // TEMPORARY (prompt 04)

const bridge = window.acetate;
installLogBridge(bridge);
document.getElementById('app-version').textContent = `v${bridge.version}`;

// Every error dialog also makes the launcher's dots flicker red (prompt 07).
// (The bridge object is frozen, so this is a copy with showError wrapped.)
let launcher = null;
const api = {
  ...bridge,
  dialogs: {
    ...bridge.dialogs,
    showError: (options) => {
      launcher?.reactToError();
      return bridge.dialogs.showError(options);
    },
  },
};

const controller = new DocumentController(api);
launcher = new Launcher({ api, controller, root: document.getElementById('launcher') });
const projectView = document.getElementById('project-view');
mountDebugReadout(controller, document.getElementById('debug-readout')); // TEMPORARY

// Reduce motion: the reduceMotion setting, or the OS preference when it's
// "system". The dot grid's reactions follow dotGridReactions.
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let settings = await api.settings.get();
function applyMotion() {
  const reduced = settings.reduceMotion === 'on' || (settings.reduceMotion === 'system' && reducedMotionQuery.matches);
  document.documentElement.dataset.reduceMotion = String(reduced);
  setFolderReducedMotion(reduced);
  launcher.setMotion({ reduced, reactions: settings.dotGridReactions !== false });
}
applyMotion();
reducedMotionQuery.addEventListener('change', applyMotion);
api.settings.onChange((next) => {
  settings = next;
  applyMotion();
});

// Files dragged onto the window never navigate it; the launcher imports
// .acet files dropped on it (everywhere else they're ignored).
for (const type of ['dragover', 'drop']) window.addEventListener(type, (event) => event.preventDefault());

// The window shows the launcher or the open project (the controller decides).
function showView(view) {
  projectView.hidden = view !== 'project';
  if (view === 'launcher') launcher.show().catch((err) => console.error('Showing the launcher failed:', err));
  else launcher.hide();
}
controller.onViewChange(showView);

// The menu catches Ctrl+Z before the page does; in a text field (a tile's
// rename field, a dialog), the field's own undo handles it instead.
const inTextField = () => document.activeElement?.matches?.('input, textarea') ?? false;

const commands = {
  // Home goes straight to the top level, even from inside a folder.
  home: () => {
    launcher.goHome();
    controller.goHome();
  },
  new: () => (controller.view === 'launcher' ? launcher.newProject() : controller.newProject()),
  // From the launcher, Import adds the project without opening it.
  import: () => (controller.view === 'launcher' ? launcher.importFile() : controller.importFile()),
  'import-file': (payload) => controller.importFromSystem(payload),
  'open-project': (payload) => controller.openProject(payload?.id),
  save: () => controller.saveNow(),
  duplicate: () => controller.duplicate(),
  export: () => controller.exportFile(),
  undo: () => (inTextField() ? document.execCommand('undo') : controller.undo()),
  redo: () => (inTextField() ? document.execCommand('redo') : controller.redo()),
  'close-project': () => controller.closeProject(),
  'close-requested': () => controller.requestClose(),
  'reload-requested': () => controller.requestReload(),
  // TEMPORARY: only into a project that's showing, never the blank stand-in.
  debugAddShape: () => { if (controller.view === 'project') addTestShape(controller.session); },
};

async function run(task) {
  try {
    await task();
  } catch (err) {
    // Anything unexpected: tell the user rather than failing silently.
    console.error(err);
    await api.dialogs.showError({ title: 'Something went wrong', message: err.message });
  }
}

api.onCommand((name, payload) => {
  const command = commands[name];
  if (command) run(() => command(payload));
});

await run(() => controller.startup());
showView(controller.view);
