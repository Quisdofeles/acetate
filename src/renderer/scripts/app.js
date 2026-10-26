// Renderer entry point. window.acetate is the only bridge to the main process.

import { installLogBridge } from './log-bridge.js';
import { DocumentController } from './document-controller.js';
import { mountDebugReadout, addTestShape } from './debug-readout.js'; // TEMPORARY (prompt 04)

const api = window.acetate;
installLogBridge(api);
document.getElementById('app-version').textContent = `v${api.version}`;

const settings = await api.settings.get();
const controller = new DocumentController(api, { recoveryIntervalSeconds: settings.recoveryIntervalSeconds });
api.settings.onChange((next) => controller.setRecoveryIntervalSeconds(next.recoveryIntervalSeconds));
mountDebugReadout(controller, document.getElementById('debug-readout')); // TEMPORARY

const commands = {
  new: () => controller.newDocument(),
  open: () => controller.open(),
  'open-recent': (payload) => controller.openRecent(payload?.id),
  'open-file': (payload) => controller.openFromSystem(payload),
  save: () => controller.save(),
  saveAs: () => controller.saveAs(),
  undo: () => controller.undo(),
  redo: () => controller.redo(),
  'close-requested': () => controller.requestClose(),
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
