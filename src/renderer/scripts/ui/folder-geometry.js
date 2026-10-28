// The folder tile's geometry and motion maths (prompt 07). Pure: no DOM,
// so it's unit-tested (test/renderer/folder-geometry.test.js). Values come
// from motion-config.js as design px for a 340px folder, scaled here.

import { FOLDER, FOLDER_MOTION } from '../motion-config.js';

const round = (n) => Math.round(n * 100) / 100;

// The easing with overshoot `o` the prototypes used.
export function overshootEase(o) {
  return `cubic-bezier(.2, ${round(1 + 0.9 * o)}, .3, 1)`;
}

export function folderScale(width = FOLDER.width) {
  return width / FOLDER.designWidth;
}

// Every size the folder needs, in px for a folder `width` wide.
export function folderGeometry(width = FOLDER.width) {
  const s = folderScale(width);
  const h = width * FOLDER.heightRatio;
  const frontHeight = h * FOLDER.frontHeightRatio;
  const tabHeight = FOLDER.tabHeight * s;
  return {
    scale: s,
    width,
    height: h,
    radius: FOLDER.radius * s,
    tabHeight,
    tabSlope: FOLDER.tabSlope * s,
    frontHeight,
    // The top of the front glass's lower (right-hand) part, from the folder's top.
    frontTop: h - frontHeight + tabHeight,
    cardWidth: width * FOLDER.cardWidthRatio,
    cardHeight: h * FOLDER.cardHeightRatio,
    cardRadius: FOLDER.cardRadius * s,
  };
}

// Path numbers rounded to 2 places keep the strings short and stable.
const pathString = (parts) => parts.map((p) => (typeof p === 'number' ? round(p) : p)).join(' ');

// The back panel: low on the left, its tab rising on the right from w × backRiseAt.
export function backPath(w, h, { radius: r, tabHeight: t, tabSlope: slope }) {
  const sx = w * FOLDER.backRiseAt;
  return pathString([
    'M', 0, t + r, 'Q', 0, t, r, t, 'L', sx, t,
    'C', sx + slope / 2, t, sx + slope / 2, 0, sx + slope, 0,
    'L', w - r, 0, 'Q', w, 0, w, r, 'L', w, h - r, 'Q', w, h, w - r, h, 'L', r, h, 'Q', 0, h, 0, h - r, 'Z',
  ]);
}

// The front glass: raised on the left, stepping down from w × frontStepAt.
export function frontPath(w, h, { radius: r, tabHeight: t, tabSlope: slope }) {
  const fx = w * FOLDER.frontStepAt;
  return pathString([
    'M', 0, r, 'Q', 0, 0, r, 0, 'L', fx, 0,
    'C', fx + slope / 2, 0, fx + slope / 2, t, fx + slope, t,
    'L', w - r, t, 'Q', w, t, w, t + r, 'L', w, h - r, 'Q', w, h, w - r, h, 'L', r, h, 'Q', 0, h, 0, h - r, 'Z',
  ]);
}

// A card's left edge: centred, each one further back shifted left.
export function cardLeft(g, depth) {
  return (g.width - g.cardWidth) / 2 - depth * FOLDER.cardStepX * g.scale;
}

// A card's top, from the folder's top, for a state:
//   'rest'   hidden behind the glass
//   'hover'  risen, back cards a step higher
//   'drop'   where a dropping card starts (above its risen place)
//   'lift'   where a lifting card ends (above its risen place)
export function cardTop(g, state, depth = 0) {
  const s = g.scale;
  const risen = g.frontTop - FOLDER_MOTION.riseLift * s - depth * FOLDER_MOTION.riseStepY * s;
  switch (state) {
    case 'rest': return g.frontTop + FOLDER_MOTION.restDrop * s;
    case 'hover': return risen;
    case 'drop': return risen - FOLDER_MOTION.dropFrom * s;
    case 'lift': return risen - FOLDER_MOTION.dropFrom * FOLDER_MOTION.liftShare * s;
    default: throw new Error(`Unknown card state "${state}"`);
  }
}

// The transition for each card when the folder rises (front first) or sinks
// (back first). -> { duration, easing, delay } in ms.
export function cardTransition(raised, depth, count, { reduced = false } = {}) {
  if (reduced) return { duration: 0, easing: 'linear', delay: 0 };
  const m = FOLDER_MOTION;
  return raised
    ? { duration: m.riseMs, easing: overshootEase(m.riseOvershoot), delay: depth * m.riseStaggerMs }
    : { duration: m.leaveMs, easing: m.leaveEase, delay: Math.max(0, count - 1 - depth) * m.leaveStaggerMs };
}

// The front glass's tilt transition.
export function tiltTransition(raised, { reduced = false } = {}) {
  if (reduced) return { duration: 0, easing: 'linear', delay: 0 };
  const m = FOLDER_MOTION;
  return raised
    ? { duration: m.riseMs, easing: overshootEase(m.tiltOvershoot), delay: 0 }
    : { duration: m.leaveMs, easing: m.leaveEase, delay: 0 };
}
