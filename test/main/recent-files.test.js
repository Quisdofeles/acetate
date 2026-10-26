import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import recentModule from '../../src/main/recent-files.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { RecentFiles } = recentModule;

let dir;
let files;
beforeEach(async () => {
  dir = await makeTempDir();
  files = {};
  for (const name of ['A', 'B', 'C', 'D']) {
    files[name] = path.join(dir, `${name}.acet`);
    await fs.writeFile(files[name], '{}');
  }
});
afterEach(async () => { await removeDir(dir); });

async function store(options = {}) {
  const recent = new RecentFiles({ dir, now: fakeClock(), ...options });
  await recent.load();
  return recent;
}
const names = (recent) => recent.list().map((e) => e.name);

test('newest first, with display name and last-opened time', async () => {
  const clock = fakeClock('2026-10-25T10:00:00.000Z');
  const recent = await store({ now: clock });
  await recent.add(files.A);
  clock.advance(60_000);
  await recent.add(files.B);
  assert.deepEqual(names(recent), ['B.acet', 'A.acet']);
  assert.equal(recent.list()[0].lastOpenedAt, '2026-10-25T10:01:00.000Z');
  assert.equal(typeof recent.list()[0].id, 'string');
});

test('re-adding moves to the top without duplicating, keeping its id', async () => {
  const recent = await store();
  await recent.add(files.A);
  await recent.add(files.B);
  const idA = recent.list()[1].id;
  await recent.add(files.A);
  assert.deepEqual(names(recent), ['A.acet', 'B.acet']);
  assert.equal(recent.list()[0].id, idA);
});

test('paths that differ only in case are the same file on Windows', { skip: process.platform !== 'win32' }, async () => {
  const recent = await store();
  await recent.add(files.A);
  await recent.add(files.A.toUpperCase());
  assert.equal(recent.list().length, 1);
});

test('capped at the limit, dropping the oldest; lowering the limit trims', async () => {
  const recent = await store({ limit: 3 });
  for (const name of ['A', 'B', 'C', 'D']) await recent.add(files[name]);
  assert.deepEqual(names(recent), ['D.acet', 'C.acet', 'B.acet']);
  await recent.setLimit(1);
  assert.deepEqual(names(recent), ['D.acet']);
});

test('missing files are flagged, not removed', async () => {
  const recent = await store();
  await recent.add(files.A);
  await recent.add(files.B);
  await fs.rm(files.A);
  const list = await recent.listWithStatus();
  assert.deepEqual(list.map((e) => [e.name, e.missing]), [['B.acet', false], ['A.acet', true]]);
  assert.equal(recent.list().length, 2, 'still in the list');
  // It comes back as available when the file reappears (e.g. drive plugged in).
  await fs.writeFile(files.A, '{}');
  assert.equal((await recent.listWithStatus())[1].missing, false);
});

test('remove one and clear all', async () => {
  const recent = await store();
  await recent.add(files.A);
  await recent.add(files.B);
  await recent.remove(recent.list()[0].id);
  assert.deepEqual(names(recent), ['A.acet']);
  await recent.clear();
  assert.deepEqual(recent.list(), []);
});

test('persists across launches and emits change', async () => {
  const recent = await store();
  let changes = 0;
  recent.on('change', () => changes++);
  await recent.add(files.A);
  await recent.add(files.B);
  assert.equal(changes, 2);
  const again = await store();
  assert.deepEqual(names(again), ['B.acet', 'A.acet']);
});

test('a corrupt recent-files.json is backed up and starts empty', async () => {
  await fs.writeFile(path.join(dir, 'recent-files.json'), 'not json');
  const recent = await store();
  assert.deepEqual(recent.list(), []);
  assert.ok((await fs.readdir(dir)).some((n) => n.startsWith('recent-files.corrupt-')));
});

test('list() returns copies', async () => {
  const recent = await store();
  await recent.add(files.A);
  recent.list()[0].path = 'C:\\elsewhere.acet';
  assert.equal(recent.list()[0].path, files.A);
});
