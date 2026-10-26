// Renderer entry point. window.acetate is the only bridge to the main process.

import { DocumentController } from './document-controller.js';
import { mountDebugReadout, addTestShape } from './debug-readout.js'; // TEMPORARY (prompt 04)

const api = window.acetate;
document.getElementById('app-version').textContent = `v${api.version}`;

const controller = new DocumentController(api);
mountDebugReadout(controller, document.getElementById('debug-readout')); // TEMPORARY

const commands = {
  new: () => controller.newDocument(),
  open: () => controller.open(),
  save: () => controller.save(),
  saveAs: () => controller.saveAs(),
  undo: () => controller.undo(),
  redo: () => controller.redo(),
  'close-requested': () => controller.requestClose(),
  debugAddShape: () => addTestShape(controller.session), // TEMPORARY
};

api.onCommand(async (name) => {
  const run = commands[name];
  if (!run) return;
  try {
    await run();
  } catch (err) {
    // Anything unexpected: tell the user rather than failing silently.
    console.error(err);
    await api.dialogs.showError({ title: 'Something went wrong', message: err.message });
  }
});
