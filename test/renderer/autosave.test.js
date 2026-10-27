import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  Autosaver, SAVE_DELAY_MS, SAVE_MAX_WAIT_MS, GROUP_RECHECK_MS, RETRY_DELAYS_MS,
} from '../../src/renderer/scripts/autosave.js';
import { createDocument, createNode, createSession } from '../../src/core/index.js';

afterEach(() => mock.timers.reset());

// Lets the fake save's promise and the autosaver's follow-up run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function advance(ms, step = 100) {
  for (let t = 0; t < ms; t += step) {
    mock.timers.tick(Math.min(step, ms - t));
    await settle();
  }
}

// An autosaver on a fresh session, with a save function the test controls.
function setup({ session = createSession(), results = [] } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const start = Date.now();
  const saves = []; // ms since start of each save attempt
  const events = { statuses: [], failures: [], saved: 0, clean: 0 };
  const autosaver = new Autosaver({
    save: async () => {
      saves.push(Date.now() - start);
      const result = results.shift() ?? { ok: true };
      return result.ok ? { ok: true, savedAt: new Date().toISOString() } : result;
    },
    onStatus: (s) => events.statuses.push(s),
    onFailure: (f) => events.failures.push(f),
    onSaved: () => { events.saved++; },
    onClean: () => { events.clean++; },
  });
  autosaver.attach(session);
  const pageId = session.document.pages[0].id;
  const edit = () => session.addNode(pageId, createNode('rectangle'));
  return { autosaver, session, saves, events, edit, start };
}

test('the timing constants match what was agreed', () => {
  assert.equal(SAVE_DELAY_MS, 1000);
  assert.equal(SAVE_MAX_WAIT_MS, 3000);
  assert.deepEqual(RETRY_DELAYS_MS, [2000, 5000, 10_000, 30_000]);
});

test('saves about a second after the last change (debounced)', async () => {
  const { saves, edit, session, autosaver } = setup();
  edit();
  assert.equal(autosaver.status, 'pending');
  await advance(600);
  edit(); // t=600: pushes the save back
  await advance(900);
  assert.deepEqual(saves, [], 'not yet: 900 ms since the last change');
  await advance(200);
  assert.deepEqual(saves, [1600]);
  assert.equal(session.isDirty, false, 'marked saved');
  assert.equal(autosaver.status, 'saved');
});

test('long unbroken editing is still saved at least every few seconds (ceiling)', async () => {
  const { saves, edit } = setup();
  // An edit every 400 ms for 10 s: never a full second of quiet.
  for (let t = 0; t < 10_000; t += 400) {
    edit();
    await advance(400);
  }
  assert.equal(saves[0], SAVE_MAX_WAIT_MS, 'first save at the ceiling');
  for (let i = 1; i < saves.length; i++) {
    assert.ok(saves[i] - saves[i - 1] <= SAVE_MAX_WAIT_MS + 400, `gap ${saves[i] - saves[i - 1]} ms`);
  }
  assert.ok(saves.length >= 3, `saved ${saves.length} times in 10 s`);
});

test('never saves inside an open undo group (mid-drag), then saves once it ends', async () => {
  const { saves, session, autosaver } = setup();
  const pageId = session.document.pages[0].id;
  const id = session.addNode(pageId, createNode('rectangle')).nodeId;
  await advance(1000);
  assert.equal(saves.length, 1);

  session.beginGroup('Move');
  for (let x = 1; x <= 50; x++) {
    session.updateNode(id, { x });
    await advance(100); // a 5 s drag
  }
  assert.equal(saves.length, 1, 'nothing written mid-drag');
  assert.equal(autosaver.status, 'pending');
  session.endGroup();
  await advance(GROUP_RECHECK_MS + 100);
  assert.equal(saves.length, 2, 'saved right after the drag ended');
  assert.equal(session.isDirty, false);
});

test('a cancelled drag (Esc) leaves nothing to save', async () => {
  const { saves, session, events } = setup();
  const pageId = session.document.pages[0].id;
  session.beginGroup('Move');
  session.addNode(pageId, createNode('rectangle'));
  session.cancelGroup();
  await advance(5000);
  assert.deepEqual(saves, []);
  assert.ok(events.clean >= 1);
});

test('undoing back to what is on disk cancels the pending save', async () => {
  const { saves, session, edit, events, autosaver } = setup();
  edit();
  await advance(1000);
  edit();
  session.undo();
  assert.equal(autosaver.status, 'saved');
  await advance(5000);
  assert.equal(saves.length, 1);
  assert.equal(events.clean, 1);
});

test('flush saves immediately (Ctrl+S, switching, closing, quitting)', async () => {
  const { saves, edit, autosaver, session } = setup();
  edit();
  assert.equal(await autosaver.flush(), true);
  assert.deepEqual(saves, [0]);
  assert.equal(session.isDirty, false);
  await advance(5000);
  assert.equal(saves.length, 1, 'the debounced save was cancelled, not repeated');
  assert.equal(await autosaver.flush(), true, 'nothing to save is still a success');
  assert.equal(saves.length, 1);
});

test('flushing mid-group writes the current state but it still counts as unsaved', async () => {
  const { saves, session, autosaver } = setup();
  session.beginGroup('Move');
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  assert.equal(await autosaver.flush(), true);
  assert.equal(saves.length, 1);
  assert.equal(session.isDirty, true);
  session.endGroup();
  await advance(SAVE_DELAY_MS + 100);
  assert.equal(saves.length, 2);
  assert.equal(session.isDirty, false);
});

test('changes made while a save is writing are saved next', async () => {
  let release;
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const session = createSession();
  const pageId = session.document.pages[0].id;
  let count = 0;
  const autosaver = new Autosaver({
    save: () => {
      count++;
      if (count > 1) return Promise.resolve({ ok: true, savedAt: new Date().toISOString() });
      return new Promise((resolve) => { release = () => resolve({ ok: true, savedAt: new Date().toISOString() }); });
    },
  });
  autosaver.attach(session);
  session.addNode(pageId, createNode('rectangle'));
  await advance(1000);
  assert.equal(autosaver.status, 'saving');
  session.addNode(pageId, createNode('ellipse')); // during the write
  release();
  await settle();
  assert.equal(session.isDirty, true, 'the edit during the write is not counted as saved');
  await advance(1000);
  assert.equal(count, 2);
  assert.equal(session.isDirty, false);
});

test('a failed save keeps retrying on its own and reports the first failure once', async () => {
  const { saves, edit, events, autosaver, session } = setup({
    results: [{ ok: false, error: 'disk full' }, { ok: false, error: 'disk full' }, { ok: true }],
  });
  edit();
  await advance(1000);
  assert.equal(autosaver.status, 'failed');
  assert.equal(autosaver.lastError, 'disk full');
  assert.deepEqual(events.failures, [{ error: 'disk full', first: true }]);
  assert.equal(session.isDirty, true, 'the work stays in memory');

  edit(); // edits don't trigger an early retry
  await advance(500);
  assert.equal(saves.length, 1);
  await advance(1500); // 2 s after the failure
  assert.equal(saves.length, 2);
  assert.deepEqual(events.failures.map((f) => f.first), [true, false]);
  await advance(5000); // next retry 5 s later succeeds
  assert.equal(saves.length, 3);
  assert.equal(autosaver.status, 'saved');
  assert.equal(session.isDirty, false);
  assert.equal(events.saved, 1);
});

test('a save function that throws counts as a failure, not a crash', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const failures = [];
  const autosaver = new Autosaver({ save: async () => { throw new Error('IPC gone'); }, onFailure: (f) => failures.push(f) });
  const session = createSession();
  autosaver.attach(session);
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  assert.equal(await autosaver.flush(), false);
  assert.deepEqual(failures, [{ error: 'IPC gone', first: true }]);
});

test('a restored (startDirty) project is saved without further edits', async () => {
  const { saves } = setup({ session: createSession(createDocument(), { startDirty: true }) });
  await advance(1000);
  assert.deepEqual(saves, [1000]);
});

test('attaching another project starts clean, even after failures', async () => {
  const { autosaver, edit, saves } = setup({ results: [{ ok: false, error: 'locked' }] });
  edit();
  await advance(1000);
  assert.equal(autosaver.status, 'failed');
  const next = createSession();
  autosaver.attach(next);
  assert.equal(autosaver.status, 'saved');
  next.addNode(next.document.pages[0].id, createNode('ellipse'));
  await advance(1000);
  assert.equal(saves.length, 2, 'the new project saves on the normal schedule');
  assert.equal(autosaver.status, 'saved');
});
