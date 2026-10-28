// The living dot grid's maths (prompt 07). Pure: no DOM or canvas, so it's
// unit-tested (test/renderer/dot-grid-model.test.js). dot-grid.js draws it.
//
// Every dot sits on a spring tied to its home. Effects never move dots
// directly: each frame they set a target offset (and add intensity) per dot,
// and the spring carries the dot there, so effects blend on their own.
// Intensity I brightens and grows a dot.

import { DOT_GRID } from '../motion-config.js';

export const COLOR_INK = 0;
export const COLOR_ERROR = 1;
export const COLOR_ACCENT = 2;

// A stable pseudo-random number in [0, 1) for a grid cell, so a dot keeps
// its "personality" (jitter, scatter twist) across frames and resizes.
function cellRandom(col, row, salt) {
  let h = Math.imul(col + 0x9e37, 0x85ebca6b) ^ Math.imul(row + 0x7f4a, 0xc2b2ae35) ^ Math.imul(salt, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

// A grid of dots `gap` apart, centred in width × height.
export function createGrid(width, height, gap = DOT_GRID.gap) {
  const cols = Math.max(1, Math.floor(width / gap) + 1);
  const rows = Math.max(1, Math.floor(height / gap) + 1);
  const x0 = (width - (cols - 1) * gap) / 2;
  const y0 = (height - (rows - 1) * gap) / 2;
  const count = cols * rows;
  const f32 = () => new Float32Array(count);
  const grid = {
    width, height, cols, rows, count,
    hx: f32(), hy: f32(), // home
    ox: f32(), oy: f32(), // offset from home
    vx: f32(), vy: f32(), // velocity
    tx: f32(), ty: f32(), // this frame's target offset
    intensity: f32(),
    color: new Uint8Array(count),
    rnd: f32(), rnd2: f32(), rnd3: f32(),
  };
  for (let row = 0, i = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++, i++) {
      grid.hx[i] = x0 + col * gap;
      grid.hy[i] = y0 + row * gap;
      grid.rnd[i] = cellRandom(col, row, 1);
      grid.rnd2[i] = cellRandom(col, row, 2);
      grid.rnd3[i] = cellRandom(col, row, 3);
    }
  }
  return grid;
}

// Clears this frame's targets, intensities and colours.
export function resetFrame(grid) {
  grid.tx.fill(0);
  grid.ty.fill(0);
  grid.intensity.fill(0);
  grid.color.fill(COLOR_INK);
}

// One spring step: acceleration = (target − offset) × stiffness − velocity × damping.
// dt is capped (a dropped frame mustn't fling dots). -> true if every dot is settled.
export function stepSprings(grid, dt, cfg = DOT_GRID) {
  const h = Math.min(dt, cfg.maxDt);
  const { ox, oy, vx, vy, tx, ty } = grid;
  let settled = true;
  for (let i = 0; i < grid.count; i++) {
    vx[i] += ((tx[i] - ox[i]) * cfg.stiffness - vx[i] * cfg.damping) * h;
    vy[i] += ((ty[i] - oy[i]) * cfg.stiffness - vy[i] * cfg.damping) * h;
    ox[i] += vx[i] * h;
    oy[i] += vy[i] * h;
    if (settled && (Math.abs(vx[i]) > cfg.restSpeed || Math.abs(vy[i]) > cfg.restSpeed
      || Math.abs(tx[i] - ox[i]) > cfg.restDistance || Math.abs(ty[i] - oy[i]) > cfg.restDistance)) {
      settled = false;
    }
  }
  return settled;
}

// Idle = nothing time-based is running and every dot has settled: the grid
// can stop drawing until something happens.
export function isIdle(effectsRunning, settled) {
  return !effectsRunning && settled;
}

// How a dot is drawn. `displacement` (px from home) brightens it too.
// -> { radius, opacity }
export function dotStyle(intensity, displacement, cfg = DOT_GRID) {
  const I = Math.min(cfg.intensityMax, intensity + displacement * cfg.displacementToIntensity);
  return {
    radius: Math.min(cfg.radius * cfg.radiusMax, cfg.radius * (1 + I * cfg.radiusGain)),
    opacity: Math.min(cfg.opacityMax, cfg.opacity * (1 + I * cfg.opacityGain)),
  };
}

// ---- Distances ------------------------------------------------------------------

// Signed distance from (px, py) to a rounded rectangle { left, top, right,
// bottom, radius }, negative inside, with the outward normal there.
// -> { distance, nx, ny }
export function roundedRectDistance(px, py, rect) {
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const r = Math.min(rect.radius ?? 0, (rect.right - rect.left) / 2, (rect.bottom - rect.top) / 2);
  const dx = px - cx;
  const dy = py - cy;
  const qx = Math.abs(dx) - ((rect.right - rect.left) / 2 - r);
  const qy = Math.abs(dy) - ((rect.bottom - rect.top) / 2 - r);
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy);
    return { distance: len - r, nx: (qx / len) * sx, ny: (qy / len) * sy };
  }
  if (qx > qy) return { distance: qx - r, nx: sx, ny: 0 };
  return { distance: qy - r, nx: 0, ny: sy };
}

// ---- Ripples --------------------------------------------------------------------
// ripple: { x, y } (a point) or { rect } (a tile's edge), plus strength,
// speed (px/s), width, reach, twist (radians, ± per dot; 0 = straight out)
// and tint (colour the dots it touches with the accent; off for now).

// How strongly a ring of radius R touches something `d` px from its source.
// -> 0..1 (the Gaussian ring × the fade over its reach)
export function ringAmount(distance, R, width, reach) {
  if (R >= reach) return 0;
  const d = distance - R;
  const life = (1 - R / reach) ** 2;
  return Math.exp(-(d * d) / (width * width)) * life;
}

export function rippleDone(ripple, ageSeconds) {
  return ripple.speed * ageSeconds > ripple.reach + 3 * ripple.width;
}

// Adds one ripple's push and glow to the frame. move=false (reduced motion):
// glow only.
export function applyRipple(grid, ripple, ageSeconds, { move = true, cfg = DOT_GRID } = {}) {
  const R = ripple.speed * ageSeconds;
  if (R >= ripple.reach) return;
  const twist = ripple.twist ?? 0;
  for (let i = 0; i < grid.count; i++) {
    const px = grid.hx[i];
    const py = grid.hy[i];
    let distance;
    let nx;
    let ny;
    if (ripple.rect) {
      ({ distance, nx, ny } = roundedRectDistance(px, py, ripple.rect));
      if (distance < 0) continue; // dots under the tile stay put
    } else {
      const dx = px - ripple.x;
      const dy = py - ripple.y;
      distance = Math.hypot(dx, dy);
      nx = distance > 0 ? dx / distance : 0;
      ny = distance > 0 ? dy / distance : 0;
    }
    const p = ringAmount(distance, R, ripple.width, ripple.reach);
    if (p < 0.002) continue;
    if (move) {
      let ux = nx;
      let uy = ny;
      if (twist) {
        const a = (grid.rnd[i] * 2 - 1) * twist;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        ux = nx * cos - ny * sin;
        uy = nx * sin + ny * cos;
      }
      grid.tx[i] += ux * ripple.strength * p;
      grid.ty[i] += uy * ripple.strength * p;
    }
    grid.intensity[i] += p * cfg.rippleIntensity;
    if (ripple.tint && p > 0.15) grid.color[i] = COLOR_ACCENT;
  }
}

// ---- Cursor ---------------------------------------------------------------------

// Dots near the cursor lean toward it.
export function applyCursor(grid, x, y, { move = true, cfg = DOT_GRID } = {}) {
  const { radius, pull, maxShare, intensity } = cfg.cursor;
  for (let i = 0; i < grid.count; i++) {
    const dx = x - grid.hx[i];
    const dy = y - grid.hy[i];
    const d = Math.hypot(dx, dy);
    if (d >= radius) continue;
    const f = 1 - d / radius;
    if (move && d > 0) {
      const amount = Math.min(pull * f * f, d * maxShare);
      grid.tx[i] += (dx / d) * amount;
      grid.ty[i] += (dy / d) * amount;
    }
    grid.intensity[i] += f * f * intensity;
  }
}

// ---- Events -----------------------------------------------------------------------

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);

// Export: a line sweeping top to bottom. progress 0..1.
export function applyScan(grid, progress, { move = true, cfg = DOT_GRID } = {}) {
  const { band, push, intensity, trail, trailIntensity } = cfg.scan;
  const half = band / 2;
  const lineY = -half + easeInOut(Math.min(1, Math.max(0, progress))) * (grid.height + band);
  for (let i = 0; i < grid.count; i++) {
    const dy = grid.hy[i] - lineY;
    if (dy > half || dy < -trail) continue;
    if (dy > -half) {
      const k = 0.5 * (1 + Math.cos((Math.PI * dy) / half));
      if (move) grid.ty[i] += push * k;
      grid.intensity[i] += intensity * k;
    }
    if (dy < 0) grid.intensity[i] += trailIntensity * (1 + dy / trail) ** 2;
  }
}

// Import: dots within the pull radius lean toward (x, y), ramping up.
// ramp 0..1. -> nothing; the release ring is a separate ripple.
export function applyPull(grid, x, y, radius, ramp, { move = true, cfg = DOT_GRID } = {}) {
  const { max, maxShare, intensity } = cfg.importPull;
  const k = ramp * ramp * (3 - 2 * ramp); // smoothstep
  for (let i = 0; i < grid.count; i++) {
    const dx = x - grid.hx[i];
    const dy = y - grid.hy[i];
    const d = Math.hypot(dx, dy);
    if (d >= radius) continue;
    const f = 1 - d / radius;
    if (move && d > 0) {
      const amount = Math.min(max * k * f, d * maxShare);
      grid.tx[i] += (dx / d) * amount;
      grid.ty[i] += (dy / d) * amount;
    }
    grid.intensity[i] += k * f * intensity;
  }
}

// Error: every dot jitters (stable per-dot direction) and flashes red,
// flickering and fading out. ageMs since the error.
export function applyError(grid, ageMs, { move = true, cfg = DOT_GRID } = {}) {
  const { durationMs, jitter, flickerMs, intensity } = cfg.error;
  if (ageMs >= durationMs) return;
  const fade = 1 - ageMs / durationMs;
  const on = Math.floor(ageMs / flickerMs) % 2 === 0;
  const sign = on ? 1 : -1;
  for (let i = 0; i < grid.count; i++) {
    if (move) {
      grid.tx[i] += (grid.rnd2[i] * 2 - 1) * jitter * fade * sign;
      grid.ty[i] += (grid.rnd3[i] * 2 - 1) * jitter * fade * sign;
    }
    if (on) {
      grid.color[i] = COLOR_ERROR;
      grid.intensity[i] += intensity * fade;
    }
  }
}

// Working: a slow breathing wave of brightness rolling out from the centre.
export function applyWorking(grid, seconds, cfg = DOT_GRID) {
  const { speed, falloff, gain } = cfg.working;
  const cx = grid.width / 2;
  const cy = grid.height / 2;
  for (let i = 0; i < grid.count; i++) {
    const d = Math.hypot(grid.hx[i] - cx, grid.hy[i] - cy);
    const wave = 0.5 + 0.5 * Math.sin(seconds * speed - d * falloff);
    grid.intensity[i] += wave * wave * gain;
  }
}
