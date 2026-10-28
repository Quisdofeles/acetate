// The living dot grid behind the launcher (prompt 07): a <canvas> running
// dot-grid-model.js. It only draws while something moves: once every effect
// has finished and every dot has settled it stops asking for frames, so the
// idle app spends nothing on it. Paused while the window is hidden.
//
// Saving never touches the grid: Acetate autosaves constantly.
//
// Options (setOptions): reactions (false = a static grid, the
// dotGridReactions setting) and reduced (reduce motion: dots never move,
// only brighten).

import { DOT_GRID } from '../motion-config.js';
import {
  createGrid, resetFrame, stepSprings, isIdle, applyCursor, applyRipple, rippleDone,
  applyScan, applyPull, applyError, applyWorking,
} from './dot-grid-model.js';

// By colour index (COLOR_INK, COLOR_ERROR, COLOR_ACCENT in the model).
const COLOR_TOKENS = ['--color-dot-ink', '--color-dot-error', '--color-dot-accent'];

export class DotGrid {
  #canvas;
  #ctx;
  #grid = null;
  #dpr = 1;
  #colors = ['#000', '#f00', '#00f'];
  #active = false; // the launcher is showing
  #running = false; // frames are being requested
  #loop = 0; // which frame loop is current
  #last = 0;
  #reactions = true;
  #reduced = false;
  #cursor = null;
  #ripples = []; // { ...ripple, start }
  #scan = null; // start time
  #pull = null; // { x, y, radius, start }
  #error = null; // start time
  #working = null; // start time, or null
  // Scratch arrays for batched drawing, sized with the grid.
  #radius = null;
  #bucket = null;
  #order = null;

  constructor(host) {
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'dot-grid-canvas';
    this.#canvas.setAttribute('aria-hidden', 'true');
    host.prepend(this.#canvas);
    this.#ctx = this.#canvas.getContext('2d');

    window.addEventListener('resize', () => this.#resize());
    window.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      this.#cursor = { x: event.clientX, y: event.clientY };
      this.#wake();
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      this.#cursor = null;
      this.#wake();
    });
    window.addEventListener('blur', () => {
      this.#cursor = null;
      this.#wake();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.#running = false;
      else this.#wake({ redraw: true });
    });
  }

  setOptions({ reactions = this.#reactions, reduced = this.#reduced } = {}) {
    const changed = reactions !== this.#reactions || reduced !== this.#reduced;
    this.#reactions = reactions;
    this.#reduced = reduced;
    if (!changed) return;
    if (!reactions) {
      this.#clearEffects();
      this.#running = false; // the loop stops at its next frame; the static grid replaces it
    }
    this.#wake({ redraw: true });
  }

  // The launcher shows / hides.
  start() {
    this.#active = true;
    this.#readColors();
    this.#resize();
  }

  stop() {
    this.#active = false;
    this.#running = false;
    this.#clearEffects();
  }

  // ---- Effects --------------------------------------------------------------

  // A click on empty space.
  clickRipple(x, y) {
    this.#addRipple({ x, y, ...DOT_GRID.click });
  }

  // A ring from a tile's edge. rect: a DOMRect-like box. kind: 'click' |
  // 'open' (stronger) | 'delete' (scatters) | 'import' (the release after a pull).
  objectRipple(rect, kind = 'click') {
    const o = DOT_GRID.object;
    const box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, radius: o.cornerRadius };
    if (kind === 'open') {
      const k = DOT_GRID.openScale;
      this.#addRipple({ rect: box, strength: o.strength * k, speed: o.speed, width: o.width * Math.sqrt(k), reach: o.reach * k });
    } else if (kind === 'delete') {
      const d = DOT_GRID.deleteRipple;
      this.#addRipple({
        rect: box, strength: o.strength * d.strength, speed: o.speed * d.speed, width: o.width * d.width, reach: o.reach * d.reach, twist: d.twist,
      });
    } else {
      this.#addRipple({ rect: box, strength: o.strength, speed: o.speed, width: o.width, reach: o.reach });
    }
  }

  // Export: a scan line sweeps down.
  scan() {
    if (!this.#reactions) return;
    this.#scan = performance.now();
    this.#wake();
  }

  // Import: dots gather toward (x, y), then release in one big ring.
  importBurst(x, y) {
    if (!this.#reactions || !this.#grid) return;
    const radius = DOT_GRID.importPull.radiusShare * Math.max(this.#grid.width, this.#grid.height);
    this.#pull = { x, y, radius, start: performance.now() };
    this.#wake();
  }

  error() {
    if (!this.#reactions) return;
    this.#error = performance.now();
    this.#wake();
  }

  // A slow breathing pulse while an export or import takes a while.
  setWorking(on) {
    if (on && !this.#reactions) return;
    this.#working = on ? (this.#working ?? performance.now()) : null;
    this.#wake();
  }

  // ---- Internals ------------------------------------------------------------

  #addRipple(ripple) {
    if (!this.#reactions || !this.#active) return;
    this.#ripples.push({ ...ripple, start: performance.now() });
    if (this.#ripples.length > DOT_GRID.maxRipples) this.#ripples.shift();
    this.#wake();
  }

  #clearEffects() {
    this.#ripples = [];
    this.#scan = null;
    this.#pull = null;
    this.#error = null;
    this.#working = null;
  }

  #readColors() {
    const style = getComputedStyle(document.documentElement);
    this.#colors = COLOR_TOKENS.map((name, i) => style.getPropertyValue(name).trim() || this.#colors[i]);
  }

  #resize() {
    if (!this.#active) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.#dpr = Math.min(DOT_GRID.maxDpr, window.devicePixelRatio || 1);
    this.#canvas.width = Math.round(width * this.#dpr);
    this.#canvas.height = Math.round(height * this.#dpr);
    this.#grid = createGrid(width, height, DOT_GRID.gap);
    this.#radius = new Float32Array(this.#grid.count);
    this.#bucket = new Uint16Array(this.#grid.count);
    this.#order = new Uint32Array(this.#grid.count);
    this.#wake({ redraw: true });
  }

  // Asks for frames until everything settles again (the frame loop stops
  // itself when idle). A static grid (reactions off) is only drawn again
  // when it has to be (redraw: started, resized, options changed).
  #wake({ redraw = false } = {}) {
    if (!this.#active || !this.#grid || document.hidden) return;
    if (!this.#reactions) {
      if (redraw) this.#drawStatic();
      return;
    }
    if (this.#running) return;
    this.#running = true;
    this.#last = performance.now();
    // A frame still pending from a loop that was stopped must not carry on
    // alongside this one.
    const loop = ++this.#loop;
    requestAnimationFrame((t) => this.#frame(t, loop));
  }

  #frame(now, loop) {
    if (!this.#running || loop !== this.#loop) return;
    const dt = Math.max(0, (now - this.#last) / 1000);
    this.#last = now;
    const grid = this.#grid;
    const move = !this.#reduced;
    resetFrame(grid);

    if (this.#cursor) applyCursor(grid, this.#cursor.x, this.#cursor.y, { move });

    this.#ripples = this.#ripples.filter((r) => !rippleDone(r, (now - r.start) / 1000));
    for (const r of this.#ripples) applyRipple(grid, r, (now - r.start) / 1000, { move });

    if (this.#scan !== null) {
      const progress = (now - this.#scan) / DOT_GRID.scan.durationMs;
      if (progress >= 1) this.#scan = null;
      else applyScan(grid, progress, { move });
    }

    if (this.#pull) {
      const { x, y, radius, start } = this.#pull;
      const ramp = (now - start) / DOT_GRID.importPull.rampMs;
      if (ramp >= 1) {
        // Release: one big ring from the same spot.
        const o = DOT_GRID.object;
        const k = DOT_GRID.importRelease;
        this.#pull = null;
        this.#ripples.push({
          x, y, strength: o.strength * k.strength, speed: o.speed * k.speed, width: o.width * k.width, reach: radius * k.reachOfPull, start: now,
        });
      } else {
        applyPull(grid, x, y, radius, ramp, { move });
      }
    }

    if (this.#error !== null) {
      const age = now - this.#error;
      if (age >= DOT_GRID.error.durationMs) this.#error = null;
      else applyError(grid, age, { move });
    }

    if (this.#working !== null) applyWorking(grid, (now - this.#working) / 1000);

    let settled = true;
    if (move) settled = stepSprings(grid, dt);
    else { grid.ox.fill(0); grid.oy.fill(0); }

    this.#draw();

    const effects = this.#ripples.length > 0 || this.#scan !== null || this.#pull !== null
      || this.#error !== null || this.#working !== null;
    if (isIdle(effects, settled)) {
      this.#running = false; // the last frame drawn is the settled picture
      return;
    }
    requestAnimationFrame((t) => this.#frame(t, loop));
  }

  // Dots are batched by colour and opacity level: one path and one fill per
  // batch instead of one per dot.
  #draw() {
    const grid = this.#grid;
    const ctx = this.#ctx;
    const cfg = DOT_GRID;
    const levels = cfg.opacityLevels;
    const span = cfg.opacityMax - cfg.opacity;
    const maxRadius = cfg.radius * cfg.radiusMax;
    const counts = new Uint32Array(3 * levels + 1);

    for (let i = 0; i < grid.count; i++) {
      const disp = Math.hypot(grid.ox[i], grid.oy[i]);
      const I = Math.min(cfg.intensityMax, grid.intensity[i] + disp * cfg.displacementToIntensity);
      this.#radius[i] = Math.min(maxRadius, cfg.radius * (1 + I * cfg.radiusGain));
      const opacity = Math.min(cfg.opacityMax, cfg.opacity * (1 + I * cfg.opacityGain));
      const level = Math.round(((opacity - cfg.opacity) / span) * (levels - 1));
      const bucket = grid.color[i] * levels + level;
      this.#bucket[i] = bucket;
      counts[bucket + 1]++;
    }
    for (let b = 1; b < counts.length; b++) counts[b] += counts[b - 1];
    const starts = counts.slice();
    for (let i = 0; i < grid.count; i++) this.#order[starts[this.#bucket[i]]++] = i;

    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.clearRect(0, 0, grid.width, grid.height);
    for (let bucket = 0; bucket < 3 * levels; bucket++) {
      const from = counts[bucket];
      const to = counts[bucket + 1];
      if (from === to) continue;
      const color = Math.floor(bucket / levels);
      const level = bucket % levels;
      ctx.globalAlpha = cfg.opacity + (level / (levels - 1)) * span;
      ctx.fillStyle = this.#colors[color];
      ctx.beginPath();
      for (let k = from; k < to; k++) {
        const i = this.#order[k];
        const x = grid.hx[i] + grid.ox[i];
        const y = grid.hy[i] + grid.oy[i];
        const r = this.#radius[i];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Reactions off: every dot at rest, drawn once.
  #drawStatic() {
    const grid = this.#grid;
    resetFrame(grid);
    grid.ox.fill(0);
    grid.oy.fill(0);
    this.#draw();
  }
}
