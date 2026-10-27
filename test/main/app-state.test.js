import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import appStateModule from '../../src/main/app-state.js';
import { makeTempDir, removeDir } from './helpers.js';

const { AppStateStore, fitWindowBounds, STATE_VERSION } = appStateModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const DISPLAY = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const SECOND = { workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

test('window bounds and last session (by project id) persist across launches', async () => {
  const state = new AppStateStore({ dir });
  await state.load();
  assert.equal(state.window, null);
  assert.deepEqual(state.lastSession, { projects: [], activeIndex: 0 });
  await state.setWindow({ x: 50, y: 60, width: 1300, height: 800, maximized: true });
  await state.setLastSession({ projects: [{ id: ID_A }], activeIndex: 0 });
  const again = new AppStateStore({ dir });
  await again.load();
  assert.deepEqual(again.window, { x: 50, y: 60, width: 1300, height: 800, maximized: true });
  assert.deepEqual(again.lastSession, { projects: [{ id: ID_A }], activeIndex: 0 });
});

test('a v1 file (sessions by path) migrates: window kept, old session dropped', async () => {
  await fs.writeFile(path.join(dir, 'app-state.json'), JSON.stringify({
    stateVersion: 1,
    window: { x: 5, y: 6, width: 1200, height: 700, maximized: false },
    lastSession: { files: [{ path: 'C:\\Designs\\Poster.acet' }], activeIndex: 0 },
  }));
  const state = new AppStateStore({ dir });
  await state.load();
  assert.deepEqual(state.window, { x: 5, y: 6, width: 1200, height: 700, maximized: false });
  assert.deepEqual(state.lastSession, { projects: [], activeIndex: 0 });
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'app-state.json'), 'utf8'));
  assert.equal(saved.stateVersion, STATE_VERSION);
});

test('bad app-state values are dropped, corrupt file backed up', async () => {
  await fs.writeFile(path.join(dir, 'app-state.json'), JSON.stringify({
    stateVersion: STATE_VERSION,
    window: { x: 'left' },
    lastSession: { projects: [{ id: 5 }, { id: '..\\evil' }, { id: ID_B }, { id: ID_B }], activeIndex: 9 },
  }));
  const state = new AppStateStore({ dir });
  await state.load();
  assert.equal(state.window, null);
  assert.deepEqual(state.lastSession, { projects: [{ id: ID_B }], activeIndex: 0 });

  await fs.writeFile(path.join(dir, 'app-state.json'), '{{{');
  const broken = new AppStateStore({ dir });
  assert.equal((await broken.load()).status, 'corrupt');
});

test('no saved bounds: default size, centred (no x/y)', () => {
  assert.deepEqual(fitWindowBounds(null, [DISPLAY]), { width: 1440, height: 900, maximized: false });
});

test('saved bounds on a connected screen are restored', () => {
  const saved = { x: 100, y: 80, width: 1200, height: 760, maximized: false };
  assert.deepEqual(fitWindowBounds(saved, [DISPLAY]), saved);
  const onSecond = { x: 2200, y: 100, width: 1600, height: 1000, maximized: true };
  assert.deepEqual(fitWindowBounds(onSecond, [DISPLAY, SECOND]), onSecond);
});

test('off-screen (monitor unplugged) falls back to centred on the main screen', () => {
  const onSecond = { x: 2200, y: 100, width: 1600, height: 1000, maximized: false };
  const result = fitWindowBounds(onSecond, [DISPLAY]);
  assert.equal(result.x, undefined);
  assert.equal(result.y, undefined);
  assert.equal(result.width, 1440);
});

test('a window only barely on screen counts as off-screen', () => {
  const sliver = { x: 1880, y: 100, width: 1200, height: 800, maximized: false }; // 40px visible
  assert.equal(fitWindowBounds(sliver, [DISPLAY]).x, undefined);
  const titleAbove = { x: 100, y: -500, width: 1200, height: 800, maximized: false };
  assert.equal(fitWindowBounds(titleAbove, [DISPLAY]).x, undefined, 'title bar above the screen');
});

test('saved sizes below the minimum are raised to it', () => {
  const tiny = { x: 10, y: 10, width: 300, height: 200, maximized: false };
  const result = fitWindowBounds(tiny, [DISPLAY]);
  assert.equal(result.width, 1024);
  assert.equal(result.height, 640);
});

test('default size shrinks to fit a small main screen', () => {
  const small = { workArea: { x: 0, y: 0, width: 1280, height: 680 } };
  const result = fitWindowBounds(null, [small]);
  assert.equal(result.width, 1280);
  assert.equal(result.height, 680);
});
