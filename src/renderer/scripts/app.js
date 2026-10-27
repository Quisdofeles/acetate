// Renderer entry point. window.acetate is the only bridge to the main process.

import { installLogBridge } from './log-bridge.js';
import { DocumentController } from './document-controller.js';
import { mountDebugReadout, addTestShape } from './debug-readout.js'; // TEMPORARY (prompt 04)

const api = window.acetate;
installLogBridge(api);
document.getElementById('app-version').textContent = `v${api.version}`;

const controller = new DocumentController(api);
const readout = mountDebugReadout(controller, document.getElementById('debug-readout')); // TEMPORARY

const commands = {
  new: () => controller.newProject(),
  import: () => controller.importFile(),
  'import-file': (payload) => controller.importFromSystem(payload),
  'open-project': (payload) => controller.openProject(payload?.id),
  save: () => controller.saveNow(),
  duplicate: () => controller.duplicate(),
  export: () => controller.exportFile(),
  // The menu catches Ctrl+Z before the page does; while the rename field has
  // focus, let the field's own undo handle it instead.
  undo: () => (readout.isEditing ? document.execCommand('undo') : controller.undo()),
  redo: () => (readout.isEditing ? document.execCommand('redo') : controller.redo()),
  'rename-project': () => readout.startRename(), // TEMPORARY (Revisions 03)
  'close-requested': () => controller.requestClose(),
  'reload-requested': () => controller.requestReload(),
  debugAddShape: () => addTestShape(controller.session), // TEMPORARY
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
