import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import trackerModule from '../../src/main/session-tracker.js';
import startupModule from '../../src/main/startup.js';
import appStateModule from '../../src/main/app-state.js';
import recentModule from '../../src/main/recent-files.js';
import fileIo from '../../src/main/file-io.js';
import pathsModule from '../../src/main/paths.js';
import { makeTempDir, removeDir } from './helpers.js';

const { SessionTracker } = trackerModule;
const { planStartup } = startupModule;
const { AppStateStore } = appStateModule;
const { RecentFiles } = recentModule;
const { acetFileFromArgv } = pathsModule;

let dir;
let files;
beforeEach(async () => {
  dir = await makeTempDir();
  files = {};
  for (const name of ['A', 'B', 'C']) {
    files[name] = path.join(dir, `${name}.acet`);
    await fs.writeFile(files[name], '{}');
  }
});
afterEach(async () => { await removeDir(dir); });

async function setup() {
  const appState = new AppStateStore({ dir });
  const recent = new RecentFiles({ dir });
  await Promise.all([appState.load(), recent.load()]);
  const osRecent = [];
  const tracker = new SessionTracker({ appState, recent, addRecentDocument: (p) => osRecent.push(p) });
  return { appState, recent, tracker, osRecent };
}

const sessionPaths = (appState) => appState.lastSession.files.map((f) => f.path);
const exists = (p) => fileIo.fileExists(p);

// ---- Session tracking ------------------------------------------------------

test('opening a file updates the session, recent files and the Windows list', async () => {
  const { appState, recent, tracker, osRecent } = await setup();
  await tracker.fileOpened(1, files.A);
  assert.deepEqual(sessionPaths(appState), [files.A]);
  assert.equal(recent.list()[0].path, files.A);
  assert.deepEqual(osRecent, [files.A]);
});

test('switching to another file replaces it in this window', async () => {
  const { appState, tracker } = await setup();
  await tracker.fileOpened(1, files.A);
  await tracker.fileOpened(1, files.B);
  assert.deepEqual(sessionPaths(appState), [files.B]);
});

test('saving (including Save As to a new file) updates the session and recents', async () => {
  const { appState, recent, tracker } = await setup();
  await tracker.fileSaved(1, files.C);
  assert.deepEqual(sessionPaths(appState), [files.C]);
  assert.equal(recent.list()[0].path, files.C);
});

test('closing the file (New) removes it from the session', async () => {
  const { appState, tracker } = await setup();
  await tracker.fileOpened(1, files.A);
  await tracker.fileClosed(1);
  assert.deepEqual(sessionPaths(appState), []);
});

test('quit records what is open, and it survives to the next launch', async () => {
  const { tracker } = await setup();
  await tracker.fileOpened(1, files.B);
  await tracker.quit();
  const next = new AppStateStore({ dir });
  await next.load();
  assert.deepEqual(sessionPaths(next), [files.B]);
});

test('the session is a list (ready for tabs), without duplicates', async () => {
  const { appState, tracker } = await setup();
  await tracker.fileOpened(1, files.A);
  await tracker.fileOpened(2, files.B);
  await tracker.fileOpened(3, files.A);
  assert.deepEqual(sessionPaths(appState), [files.A, files.B]);
});

// ---- Startup plan ------------------------------------------------------------

const session = (...paths) => ({ files: paths.map((p) => ({ path: p })), activeIndex: 0 });

test('restoreSession reopens the last session in order, active first', async () => {
  const plan = await planStartup({
    lastSession: { files: [{ path: files.A }, { path: files.B }], activeIndex: 1 },
    exists,
  });
  assert.deepEqual(plan.open, [{ kind: 'file', path: files.B }, { kind: 'file', path: files.A }]);
  assert.deepEqual(plan.missing, []);
});

test('missing session files are skipped and reported; the rest still open', async () => {
  const gone = path.join(dir, 'Gone.acet');
  const plan = await planStartup({ lastSession: session(files.A, gone, files.B), exists });
  assert.deepEqual(plan.open.map((i) => i.path), [files.A, files.B]);
  assert.deepEqual(plan.missing, [gone]);
});

test('"launcher" mode starts empty', async () => {
  const plan = await planStartup({ lastSession: session(files.A), startupBehavior: 'launcher', exists });
  assert.deepEqual(plan, { open: [], missing: [] });
});

test('recovery comes first, and a file it covers is not opened twice', async () => {
  const snapshots = [
    { id: 's-old', writtenAt: '2026-10-25T10:00:00.000Z', originalPath: null },
    { id: 's-new', writtenAt: '2026-10-25T11:00:00.000Z', originalPath: files.A.toUpperCase() },
  ];
  const plan = await planStartup({ snapshots, restoreRecovery: true, lastSession: session(files.A, files.B), exists });
  assert.deepEqual(plan.open, [
    { kind: 'recovery', snapshotId: 's-new', path: files.A.toUpperCase() },
    { kind: 'recovery', snapshotId: 's-old', path: null },
    { kind: 'file', path: files.B },
  ]);
});

test('if recovery is discarded, the session files open from disk as normal', async () => {
  const snapshots = [{ id: 's', writtenAt: '2026-10-25T11:00:00.000Z', originalPath: files.A }];
  const plan = await planStartup({ snapshots, restoreRecovery: false, lastSession: session(files.A), exists });
  assert.deepEqual(plan.open, [{ kind: 'file', path: files.A }]);
});

test('two snapshots of the same file: only the newest is restored', async () => {
  const snapshots = [
    { id: 'old', writtenAt: '2026-10-25T10:00:00.000Z', originalPath: files.A },
    { id: 'new', writtenAt: '2026-10-25T11:00:00.000Z', originalPath: files.A },
  ];
  const plan = await planStartup({ snapshots, restoreRecovery: true, exists });
  assert.deepEqual(plan.open.map((i) => i.snapshotId), ['new']);
});

test('recovery still happens in "launcher" mode', async () => {
  const snapshots = [{ id: 's', writtenAt: '2026-10-25T11:00:00.000Z', originalPath: null }];
  const plan = await planStartup({ snapshots, restoreRecovery: true, startupBehavior: 'launcher', lastSession: session(files.A), exists });
  assert.deepEqual(plan.open, [{ kind: 'recovery', snapshotId: 's', path: null }]);
});

test('a file passed on the command line opens instead of the session', async () => {
  const plan = await planStartup({ requestedFile: files.C, lastSession: session(files.A), exists });
  assert.deepEqual(plan.open, [{ kind: 'file', path: files.C }]);
});

test('acetFileFromArgv finds an .acet path and ignores switches', () => {
  assert.equal(acetFileFromArgv(['electron.exe', '.', '--inspect']), null);
  assert.equal(acetFileFromArgv(['Acetate.exe', 'C:\\Designs\\Poster.acet'], 'C:\\'), 'C:\\Designs\\Poster.acet');
  assert.equal(acetFileFromArgv(['Acetate.exe', '--flag=x.acet', 'rel\\File.ACET'], 'D:\\Work'), path.resolve('D:\\Work', 'rel\\File.ACET'));
});
