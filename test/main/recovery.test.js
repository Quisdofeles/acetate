import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import recoveryModule from '../../src/main/recovery.js';
import { RecoverySnapshots, FIRST_SNAPSHOT_DELAY_MS } from '../../src/renderer/scripts/recovery-snapshots.js';
import {
  createDocument, createNode, createSession, serializeSession, parseDocumentFile,
} from '../../src/core/index.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { RecoveryStore } = recoveryModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => {
  mock.timers.reset();
  await removeDir(dir);
});

const acetText = (session) => serializeSession(session, { appVersion: '0.1.0', savedAt: new Date().toISOString() });

function sessionWithShape() {
  const session = createSession(createDocument({ name: 'Poster' }));
  session.addNode(session.document.pages[0].id, createNode('rectangle', { name: 'Box' }));
  return session;
}

// ---- RecoveryStore (main process) ------------------------------------------

test('write, list, read and remove a snapshot', async () => {
  const store = new RecoveryStore({ dir, now: fakeClock('2026-10-25T08:00:00.000Z') });
  const id = store.newId();
  const session = sessionWithShape();
  await store.write(id, { originalPath: 'C:\\Designs\\Poster.acet', fileName: 'Poster.acet', content: acetText(session) });

  const list = await store.list();
  assert.deepEqual(list, [{
    id, writtenAt: '2026-10-25T08:00:00.000Z', originalPath: 'C:\\Designs\\Poster.acet', fileName: 'Poster.acet',
  }]);
  const snap = await store.read(id);
  const { document } = await parseDocumentFile(snap.content);
  assert.equal(document.pages[0].children[0].name, 'Box');

  await store.remove(id);
  assert.deepEqual(await store.list(), []);
  await store.remove(id); // removing twice is fine
});

test('snapshots are listed newest first, and removeAll clears them', async () => {
  const clock = fakeClock('2026-10-25T08:00:00.000Z');
  const store = new RecoveryStore({ dir, now: clock });
  const a = store.newId();
  const b = store.newId();
  await store.write(a, { content: acetText(sessionWithShape()) });
  clock.advance(1000);
  await store.write(b, { content: acetText(sessionWithShape()) });
  assert.deepEqual((await store.list()).map((s) => s.id), [b, a]);
  await store.removeAll();
  assert.deepEqual(await store.list(), []);
});

test('ids must be UUIDs, so they can never escape the Recovery folder', async () => {
  const store = new RecoveryStore({ dir });
  assert.throws(() => store.write('..\\..\\evil', { content: '{}' }), /Invalid recovery id/);
  assert.throws(() => store.remove('../x'), /Invalid recovery id/);
});

test('an unreadable snapshot is set aside, not offered, not deleted', async () => {
  const store = new RecoveryStore({ dir });
  const id = store.newId();
  await fs.writeFile(path.join(dir, `${id}.json`), 'garbage');
  assert.deepEqual(await store.list(), []);
  const names = await fs.readdir(dir);
  assert.ok(names.some((n) => n.startsWith(`${id}.corrupt-`)), names.join(', '));
});

test('a write then a remove for the same id land in that order', async () => {
  const store = new RecoveryStore({ dir });
  const id = store.newId();
  const writing = store.write(id, { content: acetText(sessionWithShape()) });
  const removing = store.remove(id);
  await Promise.all([writing, removing]);
  assert.deepEqual(await store.list(), []);
});

// ---- The full loop: renderer timing -> main store -> next launch -------------

// Wires RecoverySnapshots (renderer) to a real RecoveryStore, like the preload/IPC do.
function wire(store) {
  const windowRecoveryId = store.newId();
  const writes = [];
  const pending = [];
  const track = (p) => { pending.push(p); return p; };
  const api = {
    version: '0.1.0',
    recovery: {
      write: (content, fileToken) => track(store.write(windowRecoveryId, { content, originalPath: fileToken })
        .then(() => { writes.push(Date.now()); return { ok: true }; })),
      discard: () => track(store.remove(windowRecoveryId)),
    },
  };
  return { api, windowRecoveryId, writes, settle: () => Promise.all(pending) };
}

// Advances fake time in steps, letting async snapshot writes land in between.
async function advance(ms, settle, step = 1000) {
  for (let t = 0; t < ms; t += step) {
    mock.timers.tick(Math.min(step, ms - t));
    await settle();
  }
}

test('first snapshot: ~5 s after the first change, not pushed back by further edits', async () => {
  assert.equal(FIRST_SNAPSHOT_DELAY_MS, 5000);
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => 'C:\\Designs\\Poster.acet');
  const pageId = session.document.pages[0].id;
  const start = Date.now();

  session.addNode(pageId, createNode('rectangle')); // clean -> unsaved at t=0
  await advance(2000, settle);
  session.addNode(pageId, createNode('ellipse')); // t=2s: doesn't delay the first snapshot
  await advance(2000, settle);
  session.addNode(pageId, createNode('text')); // t=4s
  await advance(900, settle, 100);
  assert.equal(writes.length, 0, 'not yet at 4.9 s');
  await advance(100, settle, 100);
  assert.equal(writes.length, 1, 'written at 5 s');
  assert.equal(writes[0] - start, 5000);

  // "Next launch": a fresh store sees it, with all three changes.
  const found = await new RecoveryStore({ dir }).list();
  assert.equal(found.length, 1);
  assert.equal(found[0].originalPath, 'C:\\Designs\\Poster.acet');
  const { document } = await parseDocumentFile((await store.read(found[0].id)).content);
  assert.equal(document.pages[0].children.length, 3);
  snapshots.detach();
});

test('after the first snapshot, later ones follow the normal interval after the last change', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  const pageId = session.document.pages[0].id;
  const start = Date.now();

  session.addNode(pageId, createNode('rectangle'));
  await advance(5000, settle);
  assert.equal(writes.length, 1, 'quick first snapshot');

  session.addNode(pageId, createNode('ellipse')); // t=5s
  await advance(20_000, settle);
  session.addNode(pageId, createNode('ellipse')); // t=25s: restarts the 30 s wait
  await advance(29_000, settle);
  assert.equal(writes.length, 1, 'not yet: 29 s since the last change');
  await advance(1000, settle);
  assert.equal(writes.length, 2);
  assert.equal(writes[1] - start, 55_000);
  snapshots.detach();
});

test('becoming clean and then unsaved again gets a quick first snapshot again', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  const pageId = session.document.pages[0].id;

  session.addNode(pageId, createNode('rectangle'));
  await advance(5000, settle);
  session.markSaved({ savedAt: new Date().toISOString() }); // clean: snapshot deleted
  await settle();
  assert.deepEqual(await store.list(), []);

  const restart = Date.now();
  session.addNode(pageId, createNode('ellipse')); // unsaved again
  await advance(5000, settle);
  assert.equal(writes.length, 2);
  assert.equal(writes[1] - restart, 5000);
  snapshots.detach();
});

test('constant editing still gets regular snapshots (at most 5 x the interval apart)', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 10);
  const session = createSession();
  snapshots.attach(session, () => null);
  const pageId = session.document.pages[0].id;
  const start = Date.now();
  // An edit every second for 60 s: never a 10 s pause.
  for (let t = 0; t < 60; t++) {
    session.addNode(pageId, createNode('rectangle'));
    await advance(1000, settle);
  }
  // First at 5 s; the next is capped at 5 x 10 s after the first edit that
  // followed it (the edit at t=5 s), so t=55 s.
  assert.deepEqual(writes.map((w) => w - start), [5000, 55_000]);
  snapshots.detach();
});

test('saving deletes the snapshot', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  mock.timers.tick(30_000);
  await settle();
  assert.equal((await store.list()).length, 1);

  session.markSaved({ savedAt: new Date().toISOString() });
  await settle();
  assert.deepEqual(await store.list(), []);
  snapshots.detach();
});

test("discarding (Don't Save, then a new document) deletes the snapshot", async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  mock.timers.tick(30_000);
  await settle();
  assert.equal((await store.list()).length, 1);

  snapshots.attach(createSession(), () => null); // the controller does this after "Don't Save"
  await settle();
  assert.deepEqual(await store.list(), []);
  snapshots.detach();
});

test('undoing back to the saved state deletes the snapshot; no snapshot while clean', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  mock.timers.tick(30_000);
  await settle();
  session.undo();
  await settle();
  assert.deepEqual(await store.list(), []);
  mock.timers.tick(120_000);
  await settle();
  assert.equal(writes.length, 1, 'nothing more written while there are no unsaved changes');
  snapshots.detach();
});

test('a restored (startDirty) document is snapshotted again without further edits', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new RecoveryStore({ dir });
  const { api, writes, settle } = wire(store);
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession(createDocument(), { startDirty: true });
  assert.equal(session.isDirty, true);
  snapshots.attach(session, () => null);
  mock.timers.tick(30_000);
  await settle();
  assert.equal(writes.length, 1);
  snapshots.detach();
});

test('a failed write is logged and retried, never thrown', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let attempts = 0;
  const warn = mock.method(console, 'warn', () => {});
  const api = {
    version: '0.1.0',
    recovery: {
      write: async () => { attempts++; return attempts === 1 ? { ok: false, error: 'disk busy' } : { ok: true }; },
      discard: async () => {},
    },
  };
  const snapshots = new RecoverySnapshots(api, 30);
  const session = createSession();
  snapshots.attach(session, () => null);
  session.addNode(session.document.pages[0].id, createNode('rectangle'));
  mock.timers.tick(30_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(attempts, 1);
  assert.equal(warn.mock.callCount(), 1);
  mock.timers.tick(30_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(attempts, 2);
  snapshots.detach();
});
