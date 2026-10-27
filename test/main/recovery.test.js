import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import recoveryModule from '../../src/main/recovery.js';
import {
  createDocument, createNode, createSession, serializeSession, parseDocumentFile,
} from '../../src/core/index.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { RecoveryStore, RECOVERY_VERSION } = recoveryModule;
const PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const acetText = (session) => serializeSession(session, { appVersion: '0.1.0', savedAt: new Date().toISOString() });

function sessionWithShape() {
  const session = createSession(createDocument({ name: 'Poster' }));
  session.addNode(session.document.pages[0].id, createNode('rectangle', { name: 'Box' }));
  return session;
}

test('write, list, read and remove a snapshot', async () => {
  const store = new RecoveryStore({ dir, now: fakeClock('2026-10-25T08:00:00.000Z') });
  const id = store.newId();
  await store.write(id, { projectId: PROJECT, projectName: 'Poster', content: acetText(sessionWithShape()) });

  const list = await store.list();
  assert.deepEqual(list, [{ id, writtenAt: '2026-10-25T08:00:00.000Z', projectId: PROJECT, projectName: 'Poster' }]);
  const snap = await store.read(id);
  assert.equal(snap.projectId, PROJECT);
  const { document } = await parseDocumentFile(snap.content);
  assert.equal(document.pages[0].children[0].name, 'Box');
  const raw = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8'));
  assert.equal(raw.recoveryVersion, RECOVERY_VERSION);

  await store.remove(id);
  assert.deepEqual(await store.list(), []);
  await store.remove(id); // removing twice is fine
});

test('a snapshot of a project not created yet has no project id', async () => {
  const store = new RecoveryStore({ dir });
  const id = store.newId();
  await store.write(id, { content: acetText(sessionWithShape()) });
  const [entry] = await store.list();
  assert.equal(entry.projectId, null);
  assert.equal(entry.projectName, null);
});

test('a version 1 snapshot (from before the library) is still read, as a new project', async () => {
  const store = new RecoveryStore({ dir });
  const id = store.newId();
  const file = JSON.parse(acetText(sessionWithShape()));
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({
    recoveryVersion: 1, writtenAt: '2026-10-24T08:00:00.000Z', originalPath: 'C:\\Designs\\Poster.acet', fileName: 'Poster.acet', file,
  }));
  assert.deepEqual(await store.list(), [{ id, writtenAt: '2026-10-24T08:00:00.000Z', projectId: null, projectName: 'Poster' }]);
  const { document } = await parseDocumentFile((await store.read(id)).content);
  assert.equal(document.pages[0].children.length, 1);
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
