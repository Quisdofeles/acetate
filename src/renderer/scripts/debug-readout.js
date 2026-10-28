// ==========================================================================
// TEMPORARY (prompt 04): debug readout and "Add test shape".
// Exists only so autosave/undo can be checked by eye before the real UI.
// Delete this file, styles/debug.css, the #debug-readout element in
// index.html and the Debug menu in src/main/menu.js when the workspace lands.
// ==========================================================================

import { createNode, createSolidPaint, createColor, walkDocument } from '../../core/index.js';

function countNodes(doc) {
  let count = 0;
  for (const _ of walkDocument(doc)) count++;
  return count;
}

export function mountDebugReadout(controller, container) {
  container.hidden = false;
  container.innerHTML = `
    <p class="debug-readout__label">Debug (temporary)</p>
    <dl class="debug-readout__list">
      <dt>Project</dt><dd data-field="name"></dd>
      <dt>Library id</dt><dd data-field="id"></dd>
      <dt>Pages</dt><dd data-field="pages"></dd>
      <dt>Nodes</dt><dd data-field="nodes"></dd>
      <dt>Autosave</dt><dd data-field="status"></dd>
    </dl>`;
  const field = (name) => container.querySelector(`[data-field="${name}"]`);
  const STATUS_TEXT = { saved: 'Saved', pending: 'Waiting to save', saving: 'Saving…', failed: 'Not saved (retrying)' };

  let offs = [];
  const render = () => {
    const doc = controller.session.document;
    field('name').textContent = doc.name;
    field('id').textContent = controller.projectId ? controller.projectId.slice(0, 8) : '(not created yet)';
    field('pages').textContent = String(doc.pages.length);
    field('nodes').textContent = String(countNodes(doc));
    field('status').textContent = STATUS_TEXT[controller.saveStatus] ?? controller.saveStatus;
  };
  const watch = (session) => {
    for (const off of offs) off();
    offs = ['change', 'saved', 'renamed'].map((event) => session.on(event, render));
    render();
  };
  controller.onSessionReplaced(watch);
  controller.onStatusChange(render);
  watch(controller.session);
}

// Adds a randomly placed, randomly coloured rectangle to the first page.
export function addTestShape(session) {
  const rand = (min, max) => Math.round(min + Math.random() * (max - min));
  const doc = session.document;
  session.addNode(doc.pages[0].id, createNode('rectangle', {
    name: `Test shape ${countNodes(doc) + 1}`,
    x: rand(0, 800),
    y: rand(0, 600),
    width: rand(40, 240),
    height: rand(40, 240),
    fills: [createSolidPaint(createColor(Math.random(), Math.random(), Math.random(), 1))],
  }));
}
