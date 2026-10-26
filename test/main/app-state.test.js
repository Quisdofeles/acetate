import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import appStateModule from '../../src/main/app-state.js';
import { makeTempDir, removeDir } from './helpers.js';

const { AppStateStore, fitWindowBounds } = appStateModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const DISPLAY = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const SECOND = { workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };

test('window bounds and last session persist across launches', async () => {
  const state = new AppStateStore({ dir });
  await state.load();
  assert.equal(state.window, null);
  assert.deepEqual(state.lastSession, { files: [], activeIndex: 0 });
  await state.setWindow({ x: 50, y: 60, width: 1300, height: 800, maximized: true });
  await state.setLastSession({ files: [{ path: 'C:\\a.acet' }], activeIndex: 0 });
  const again = new AppStateStore({ dir });
  await again.load();
  assert.deepEqual(again.window, { x: 50, y: 60, width: 1300, height: 800, maximized: true });
  assert.deepEqual(again.lastSession, { files: [{ path: 'C:\\a.acet' }], activeIndex: 0 });
});

test('bad app-state values are dropped, corrupt file backed up', async () => {
  await fs.writeFile(path.join(dir, 'app-state.json'), JSON.stringify({
    stateVersion: 1, window: { x: 'left' }, lastSession: { files: [{ path: 5 }, { path: 'C:\\ok.acet' }], activeIndex: 9 },
  }));
  const state = new AppStateStore({ dir });
  await state.load();
  assert.equal(state.window, null);
  assert.deepEqual(state.lastSession, { files: [{ path: 'C:\\ok.acet' }], activeIndex: 0 });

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
