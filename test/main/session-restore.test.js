import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import trackerModule from '../../src/main/session-tracker.js';
import startupModule from '../../src/main/startup.js';
import appStateModule from '../../src/main/app-state.js';
import pathsModule from '../../src/main/paths.js';
import path from 'node:path';
import { makeTempDir, removeDir } from './helpers.js';

const { SessionTracker } = trackerModule;
const { planStartup } = startupModule;
const { AppStateStore } = appStateModule;
const { acetFileFromArgv } = pathsModule;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

// A stand-in for the library: records markOpened calls.
function fakeLibrary() {
  const opened = [];
  return { opened, markOpened: async (id) => { opened.push(id); } };
}

async function setup() {
  const appState = new AppStateStore({ dir });
  await appState.load();
  const library = fakeLibrary();
  const tracker = new SessionTracker({ appState, library });
  return { appState, library, tracker };
}

const sessionIds = (appState) => appState.lastSession.projects.map((p) => p.id);

// ---- Session tracking ------------------------------------------------------

test('opening a project updates the session and its last-opened time', async () => {
  const { appState, library, tracker } = await setup();
  await tracker.projectOpened(1, A);
  assert.deepEqual(sessionIds(appState), [A]);
  assert.deepEqual(library.opened, [A]);
  assert.equal(tracker.isOpen(A), true);
  assert.equal(tracker.isOpen(B), false);
});

test('switching to another project replaces it in this window', async () => {
  const { appState, tracker } = await setup();
  await tracker.projectOpened(1, A);
  await tracker.projectOpened(1, B);
  assert.deepEqual(sessionIds(appState), [B]);
  assert.equal(tracker.isOpen(A), false);
});

test('closing the project (New) removes it from the session', async () => {
  const { appState, tracker } = await setup();
  await tracker.projectOpened(1, A);
  await tracker.projectClosed(1);
  assert.deepEqual(sessionIds(appState), []);
});

test('quit records what is open, and it survives to the next launch', async () => {
  const { tracker } = await setup();
  await tracker.projectOpened(1, B);
  await tracker.quit();
  const next = new AppStateStore({ dir });
  await next.load();
  assert.deepEqual(sessionIds(next), [B]);
});

test('the session is a list (ready for tabs), without duplicates', async () => {
  const { appState, tracker } = await setup();
  await tracker.projectOpened(1, A);
  await tracker.projectOpened(2, B);
  await tracker.projectOpened(3, A);
  assert.deepEqual(sessionIds(appState), [A, B]);
});

// ---- Startup plan ------------------------------------------------------------

const inLibrary = (...ids) => (id) => ids.includes(id);
const session = (...ids) => ({ projects: ids.map((id) => ({ id })), activeIndex: 0 });

test('restoreSession reopens the last session in order, active first', async () => {
  const plan = await planStartup({
    lastSession: { projects: [{ id: A }, { id: B }], activeIndex: 1 },
    projectExists: inLibrary(A, B),
  });
  assert.deepEqual(plan.open, [{ kind: 'project', projectId: B }, { kind: 'project', projectId: A }]);
});

test('projects no longer in the library (trashed) are skipped silently', async () => {
  const plan = await planStartup({ lastSession: session(A, B, C), projectExists: inLibrary(A, C) });
  assert.deepEqual(plan.open.map((i) => i.projectId), [A, C]);
});

test('"launcher" mode starts empty', async () => {
  const plan = await planStartup({ lastSession: session(A), startupBehavior: 'launcher', projectExists: inLibrary(A) });
  assert.deepEqual(plan, { open: [] });
});

test('recovery comes first, and a project it covers is not opened twice', async () => {
  const snapshots = [
    { id: 's-old', writtenAt: '2026-10-25T10:00:00.000Z', projectId: null },
    { id: 's-new', writtenAt: '2026-10-25T11:00:00.000Z', projectId: A },
  ];
  const plan = await planStartup({
    snapshots, restoreRecovery: true, lastSession: session(A, B), projectExists: inLibrary(A, B),
  });
  assert.deepEqual(plan.open, [
    { kind: 'recovery', snapshotId: 's-new', projectId: A },
    { kind: 'recovery', snapshotId: 's-old', projectId: null },
    { kind: 'project', projectId: B },
  ]);
});

test('if recovery is discarded, the session projects open as normal', async () => {
  const snapshots = [{ id: 's', writtenAt: '2026-10-25T11:00:00.000Z', projectId: A }];
  const plan = await planStartup({ snapshots, restoreRecovery: false, lastSession: session(A), projectExists: inLibrary(A) });
  assert.deepEqual(plan.open, [{ kind: 'project', projectId: A }]);
});

test('two snapshots of the same project: only the newest is restored', async () => {
  const snapshots = [
    { id: 'old', writtenAt: '2026-10-25T10:00:00.000Z', projectId: A },
    { id: 'new', writtenAt: '2026-10-25T11:00:00.000Z', projectId: A },
  ];
  const plan = await planStartup({ snapshots, restoreRecovery: true, projectExists: inLibrary(A) });
  assert.deepEqual(plan.open.map((i) => i.snapshotId), ['new']);
});

test('recovery still happens in "launcher" mode', async () => {
  const snapshots = [{ id: 's', writtenAt: '2026-10-25T11:00:00.000Z', projectId: null }];
  const plan = await planStartup({
    snapshots, restoreRecovery: true, startupBehavior: 'launcher', lastSession: session(A), projectExists: inLibrary(A),
  });
  assert.deepEqual(plan.open, [{ kind: 'recovery', snapshotId: 's', projectId: null }]);
});

test('an .acet passed on the command line is imported instead of restoring the session', async () => {
  const file = 'C:\\Designs\\Poster.acet';
  const plan = await planStartup({ requestedFile: file, lastSession: session(A), projectExists: inLibrary(A) });
  assert.deepEqual(plan.open, [{ kind: 'import', path: file }]);
});

test('acetFileFromArgv finds an .acet path and ignores switches', () => {
  assert.equal(acetFileFromArgv(['electron.exe', '.', '--inspect']), null);
  assert.equal(acetFileFromArgv(['Acetate.exe', 'C:\\Designs\\Poster.acet'], 'C:\\'), 'C:\\Designs\\Poster.acet');
  assert.equal(acetFileFromArgv(['Acetate.exe', '--flag=x.acet', 'rel\\File.ACET'], 'D:\\Work'), path.resolve('D:\\Work', 'rel\\File.ACET'));
});
