import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGrid, resetFrame, stepSprings, isIdle, dotStyle, roundedRectDistance, ringAmount, rippleDone,
  applyRipple, applyCursor, applyScan, applyPull, applyError, applyWorking, COLOR_ERROR, COLOR_INK,
} from '../../src/renderer/scripts/dot-grid/dot-grid-model.js';
import { DOT_GRID } from '../../src/renderer/scripts/motion-config.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const nearest = (grid, x, y) => {
  let best = 0;
  for (let i = 1; i < grid.count; i++) {
    if (Math.hypot(grid.hx[i] - x, grid.hy[i] - y) < Math.hypot(grid.hx[best] - x, grid.hy[best] - y)) best = i;
  }
  return best;
};

test('the grid: 20px apart, centred, every dot with a stable random', () => {
  const grid = createGrid(100, 50, 20);
  assert.equal(grid.cols, 6);
  assert.equal(grid.rows, 3);
  assert.equal(grid.hx[0], 0);
  assert.equal(grid.hx[5], 100);
  assert.equal(grid.hy[0], 5); // (50 − 40) / 2
  const again = createGrid(100, 50, 20);
  assert.deepEqual([...again.rnd], [...grid.rnd], 'same randoms every time');
  assert.ok([...grid.rnd].every((r) => r >= 0 && r < 1));
  assert.ok(new Set(grid.rnd).size > grid.count / 2, 'and they differ between dots');
});

test('the spring carries a dot to its target and settles; dt is capped', () => {
  const grid = createGrid(20, 20, 20);
  grid.tx[0] = 10;
  let settled = false;
  for (let i = 0; i < 300 && !settled; i++) settled = stepSprings(grid, 1 / 60);
  assert.ok(settled, 'settles within 5 s');
  close(grid.ox[0], 10, 0.02);

  // One step by hand: a = (t − o) × 170 − v × 15, semi-implicit Euler.
  const g = createGrid(20, 20, 20);
  g.tx[0] = 4;
  stepSprings(g, 1 / 60);
  close(g.vx[0], (4 * 170) / 60);
  close(g.ox[0], ((4 * 170) / 60) / 60);
  // A long frame counts as 1/30 s, never more.
  const a = createGrid(20, 20, 20);
  const b = createGrid(20, 20, 20);
  a.tx[0] = b.tx[0] = 4;
  stepSprings(a, 1);
  stepSprings(b, DOT_GRID.maxDt);
  assert.equal(a.ox[0], b.ox[0]);
});

test('idle only when no effect runs and every dot has settled', () => {
  assert.equal(isIdle(false, true), true);
  assert.equal(isIdle(true, true), false);
  assert.equal(isIdle(false, false), false);
  const grid = createGrid(40, 40, 20);
  assert.equal(stepSprings(grid, 1 / 60), true, 'a fresh grid is settled');
  grid.vx[3] = 0.5;
  assert.equal(stepSprings(grid, 1 / 60), false, 'a moving dot is not');
});

test('dot style: brighter and bigger with intensity, capped', () => {
  assert.deepEqual(dotStyle(0, 0), { radius: 1.15, opacity: 0.2 });
  const one = dotStyle(1, 0);
  close(one.radius, 1.15 * 2.3);
  close(one.opacity, 0.2 * 3.4);
  close(dotStyle(0, 10).opacity, dotStyle(1, 0).opacity, 1e-9); // displacement ÷ 10 counts as intensity
  const max = dotStyle(100, 0);
  close(max.radius, 1.15 * (1 + 1.6 * 1.3)); // I is capped at 1.6 before the 4× cap
  assert.ok(max.radius <= 1.15 * 4);
  assert.equal(max.opacity, 0.95);
});

test('rounded rectangle distance: signed, with the outward normal', () => {
  const rect = { left: 0, top: 0, right: 100, bottom: 60, radius: 14 };
  assert.deepEqual(roundedRectDistance(130, 30, rect), { distance: 30, nx: 1, ny: 0 });
  assert.deepEqual(roundedRectDistance(50, -10, rect), { distance: 10, nx: 0, ny: -1 });
  assert.equal(roundedRectDistance(50, 30, rect).distance, -30, 'inside is negative');
  // Past a rounded corner: distance to the corner's circle, normal along the diagonal.
  const corner = roundedRectDistance(110, 70, rect);
  close(corner.distance, Math.hypot(24, 24) - 14);
  close(corner.nx, Math.SQRT1_2);
  close(corner.ny, Math.SQRT1_2);
  // The corner itself is cut: a point just outside the box corner is outside the shape.
  assert.ok(roundedRectDistance(1, 1, rect).distance > 0);
});

test('ring maths: Gaussian ring, fading over its reach, done past reach + 3 widths', () => {
  close(ringAmount(100, 100, 24, 340), (1 - 100 / 340) ** 2);
  close(ringAmount(124, 100, 24, 340), Math.exp(-1) * (1 - 100 / 340) ** 2);
  assert.equal(ringAmount(500, 400, 24, 340), 0, 'nothing once the ring has passed its reach');
  const ripple = { speed: 540, width: 24, reach: 340 };
  assert.equal(rippleDone(ripple, (340 + 72) / 540), false);
  assert.equal(rippleDone(ripple, (340 + 73) / 540), true);
});

test('a point ripple pushes dots outward along the ring and brightens them', () => {
  const grid = createGrid(400, 400, 20);
  const ripple = { x: 200, y: 200, ...DOT_GRID.click };
  const age = 100 / ripple.speed; // the ring is 100px out
  resetFrame(grid);
  applyRipple(grid, ripple, age);
  const onRing = nearest(grid, 300, 200);
  const life = (1 - 100 / ripple.reach) ** 2;
  close(grid.tx[onRing], ripple.strength * life, 1e-4);
  close(grid.ty[onRing], 0, 1e-6);
  close(grid.intensity[onRing], 0.9 * life, 1e-4);
  const centre = nearest(grid, 200, 200);
  assert.ok(Math.abs(grid.tx[centre]) < 1e-3, 'the middle is long past');
  // Reduced motion: glow only.
  resetFrame(grid);
  applyRipple(grid, ripple, age, { move: false });
  assert.equal(grid.tx[onRing], 0);
  assert.ok(grid.intensity[onRing] > 0);
});

test('an object ripple comes from the tile\'s edge and skips dots under the tile', () => {
  const grid = createGrid(600, 400, 20);
  const rect = { left: 200, top: 100, right: 400, bottom: 260, radius: 14 };
  const ripple = { rect, ...DOT_GRID.object };
  resetFrame(grid);
  applyRipple(grid, ripple, 40 / ripple.speed); // ring 40px out from the edge
  const right = nearest(grid, 440, 180);
  assert.ok(grid.tx[right] > 1, 'pushed right, away from the right edge');
  close(grid.ty[right], 0, 1e-6);
  const above = nearest(grid, 300, 60);
  assert.ok(grid.ty[above] < -1, 'pushed up, away from the top edge');
  const inside = nearest(grid, 300, 180);
  assert.equal(grid.tx[inside], 0);
  assert.equal(grid.intensity[inside], 0);
});

test('delete scatter: the push is twisted by a stable per-dot amount', () => {
  const grid = createGrid(600, 400, 20);
  const rect = { left: 200, top: 100, right: 400, bottom: 260, radius: 14 };
  const ripple = { rect, strength: 10, speed: 400, width: 30, reach: 400, twist: 0.8 };
  resetFrame(grid);
  applyRipple(grid, ripple, 40 / 400);
  const right = nearest(grid, 440, 180);
  assert.ok(Math.abs(grid.ty[right]) > 1e-3, 'no longer straight out');
  const first = [grid.tx[right], grid.ty[right]];
  resetFrame(grid);
  applyRipple(grid, ripple, 40 / 400);
  assert.deepEqual([grid.tx[right], grid.ty[right]], first, 'the same twist every frame');
});

test('cursor pull: within 150px, 6 × f² px toward the cursor, never past 85% of the distance', () => {
  const grid = createGrid(400, 400, 20);
  resetFrame(grid);
  applyCursor(grid, 200, 200);
  const near = nearest(grid, 240, 200);
  const f = 1 - 40 / 150;
  close(grid.tx[near], -6 * f * f, 1e-4);
  close(grid.intensity[near], f * f * 0.45, 1e-4);
  const far = nearest(grid, 380, 200);
  assert.equal(grid.tx[far], 0);
  // A dot 2px away can't overshoot the cursor.
  const g2 = createGrid(40, 40, 20);
  resetFrame(g2);
  applyCursor(g2, 22, 20);
  const d = nearest(g2, 20, 20);
  close(g2.tx[d], 2 * 0.85, 1e-6);
});

test('scan line: pushes its band down and leaves a fading trail above', () => {
  const grid = createGrid(200, 400, 20);
  resetFrame(grid);
  applyScan(grid, 0.5); // half way: the line is at the middle
  const onLine = nearest(grid, 100, 200);
  close(grid.ty[onLine], DOT_GRID.scan.push, 0.5);
  const above = nearest(grid, 100, 120);
  assert.equal(grid.ty[above], 0);
  assert.ok(grid.intensity[above] > 0, 'trail');
  const below = nearest(grid, 100, 300);
  assert.equal(grid.intensity[below], 0, 'nothing below the line yet');
});

test('import pull: ramps up toward the point, at most 34px or 60% of the distance', () => {
  const grid = createGrid(600, 600, 20);
  resetFrame(grid);
  applyPull(grid, 300, 300, 400, 0);
  assert.equal(Math.max(...grid.tx.map(Math.abs)), 0, 'nothing at the start of the ramp');
  resetFrame(grid);
  applyPull(grid, 300, 300, 400, 1);
  const near = nearest(grid, 320, 300);
  close(grid.tx[near], -20 * 0.6, 1e-4); // capped by distance
  const mid = nearest(grid, 400, 300);
  close(grid.tx[mid], -34 * (1 - 100 / 400), 1e-4);
});

test('error: every dot flickers red and jitters a little, then it\'s over', () => {
  const grid = createGrid(100, 100, 20);
  resetFrame(grid);
  applyError(grid, 0);
  assert.ok([...grid.color].every((c) => c === COLOR_ERROR));
  assert.ok([...grid.tx].every((v) => Math.abs(v) <= DOT_GRID.error.jitter));
  resetFrame(grid);
  applyError(grid, DOT_GRID.error.flickerMs + 1);
  assert.ok([...grid.color].every((c) => c === COLOR_INK), 'off between flickers');
  resetFrame(grid);
  applyError(grid, DOT_GRID.error.durationMs);
  assert.equal(grid.intensity[0], 0);
  assert.equal(grid.tx[0], 0);
});

test('working: a breathing wave of brightness, no movement', () => {
  const grid = createGrid(200, 200, 20);
  resetFrame(grid);
  applyWorking(grid, 1);
  assert.ok([...grid.tx].every((v) => v === 0));
  const centre = nearest(grid, 100, 100);
  const wave = 0.5 + 0.5 * Math.sin(2.4 - Math.hypot(grid.hx[centre] - 100, grid.hy[centre] - 100) * 0.011);
  close(grid.intensity[centre], wave * wave * 0.55, 1e-5);
});
