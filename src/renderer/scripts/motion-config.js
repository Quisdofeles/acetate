// Every number behind the launcher's folder tiles, their motion and the
// living dot grid (prompt 07), in one place so they can be tuned here.
// Colours, blurs and opacities live in tokens.css; these are the values
// scripts need. Robert designed and tuned them in two prototypes.
//
// Folder sizes are DESIGN values for a 340px-wide folder. The gallery's
// folder is FOLDER.width wide, so every px value is multiplied by
// FOLDER.width / FOLDER.designWidth (folderScale in ui/folder-geometry.js).

export const FOLDER = Object.freeze({
  designWidth: 340,
  width: 200, // the gallery's folder (--tile-width)
  heightRatio: 0.72, // height = width × this
  radius: 22,
  tabHeight: 22,
  tabSlope: 32,
  backRiseAt: 0.5, // the back panel's tab starts rising at this share of the width
  frontStepAt: 0.4, // the front glass steps down at this share of the width
  frontHeightRatio: 0.7, // the front glass's height = folder height × this
  artInset: -0.14, // the pattern layer overhangs the back panel by 14% on every side
  cardWidthRatio: 0.75,
  cardHeightRatio: 0.62,
  cardRadius: 14,
  cardStepX: 12, // each card further back shifts this far left
  maxCards: 3,
  labelPadRatio: 0.07, // the label's padding, as a share of the width
  nameSizeRatio: 0.058, // folder name font size, as a share of the width
  countSizeRatio: 0.038,
  perspective: 900, // px, on the folder (not scaled)
  // The paper cards' placeholder content (until thumbnails, prompt 20). Design px.
  cardPad: 16,
  cardNameSize: 17,
  cardDetailSize: 11,
  cardLineHeight: 6,
});

export const FOLDER_MOTION = Object.freeze({
  // Hover (and keyboard focus)
  riseLift: 50, // design px above frontTop
  riseStepY: 8, // each card further back sits this much higher
  restDrop: 8, // at rest, cards sit this far below frontTop (hidden)
  riseMs: 260,
  riseOvershoot: 0.1,
  riseStaggerMs: 40, // front card first
  tiltDeg: -15,
  tiltOvershoot: 0.06,
  leaveMs: 260,
  leaveEase: 'cubic-bezier(.4,0,.2,1)',
  leaveStaggerMs: 24, // back card first
  // Drop in
  dropFrom: 90, // design px above its final place
  dropMs: 460,
  dropOvershoot: 0.45,
  dropFadeMs: 180,
  settleShare: 0.7, // the others settle in dropMs × this…
  settleOvershootShare: 0.5, // …with overshoot dropOvershoot × this…
  settleDelayShare: 0.35, // …starting dropMs × this in
  overflowFadeMs: 230,
  dropGapMs: 80, // several at once: one after another
  dropRestMs: 500, // after landing, sink back (unless hovered)
  countFadeMs: 140,
  // Lift out
  liftShare: 1.2, // rises dropFrom × this
  liftMs: 380,
  liftEase: 'cubic-bezier(.3,0,.2,1)',
  liftFadeEase: 'cubic-bezier(.6,0,.8,1)',
  liftRestMs: 400,
  // Opening a folder: the gallery crossfade
  viewFadeMs: 200,
});

export const DOT_GRID = Object.freeze({
  gap: 20,
  radius: 1.15,
  opacity: 0.2,
  stiffness: 170,
  damping: 15,
  maxDt: 1 / 30,
  // Drawing: intensity I grows the radius and opacity.
  radiusGain: 1.3,
  radiusMax: 4, // × the base radius
  opacityGain: 2.4,
  opacityMax: 0.95,
  intensityMax: 1.6,
  displacementToIntensity: 1 / 10,
  opacityLevels: 16, // dots are batched into this many opacity buckets per colour
  maxDpr: 2,
  // Settled: every dot this close to its target and this slow.
  restDistance: 0.01,
  restSpeed: 0.01,
  cursor: { radius: 150, pull: 6, maxShare: 0.85, intensity: 0.45 },
  maxRipples: 14,
  rippleIntensity: 0.9,
  click: { strength: 10, speed: 540, width: 24, reach: 340 },
  object: { strength: 14, speed: 440, width: 32, reach: 460, cornerRadius: 14 },
  openScale: 2.2, // opening: strength and reach × this, width × √this
  deleteRipple: { strength: 1.8, speed: 1.4, width: 0.7, reach: 0.8, twist: 0.8 }, // × object; twist = ± radians
  scan: { durationMs: 1300, band: 70, push: 9, intensity: 1, trail: 160, trailIntensity: 0.5 },
  importPull: { radiusShare: 0.55, rampMs: 600, max: 34, maxShare: 0.6, intensity: 0.6 },
  importRelease: { strength: 2.2, speed: 1.3, width: 1.4, reachOfPull: 1.6 }, // × object; reach × the pull radius
  error: { durationMs: 650, jitter: 1.2, flickerMs: 65, intensity: 0.8 },
  working: { speed: 2.4, falloff: 0.011, gain: 0.55, afterMs: 1000 },
});
