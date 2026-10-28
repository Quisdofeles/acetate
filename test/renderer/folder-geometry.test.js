import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  overshootEase, folderScale, folderGeometry, backPath, frontPath, cardLeft, cardTop, cardTransition, tiltTransition,
} from '../../src/renderer/scripts/ui/folder-geometry.js';
import { FOLDER, FOLDER_MOTION } from '../../src/renderer/scripts/motion-config.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('the overshoot easing: cubic-bezier(.2, 1 + 0.9 × o, .3, 1)', () => {
  assert.equal(overshootEase(0), 'cubic-bezier(.2, 1, .3, 1)');
  assert.equal(overshootEase(0.1), 'cubic-bezier(.2, 1.09, .3, 1)');
  assert.equal(overshootEase(0.45), 'cubic-bezier(.2, 1.41, .3, 1)');
  assert.equal(overshootEase(0.225), 'cubic-bezier(.2, 1.2, .3, 1)');
});

test('design values are stored for 340px and scaled to the gallery folder', () => {
  close(folderScale(), 200 / 340);
  const g = folderGeometry(200);
  close(g.height, 144);
  close(g.radius, 22 * 200 / 340);
  close(g.frontHeight, 144 * 0.7);
  close(g.frontTop, 144 - 144 * 0.7 + 22 * 200 / 340, 1e-9);
  close(g.cardWidth, 150);
  close(g.cardHeight, 144 * 0.62);
  // At design size nothing is scaled.
  const d = folderGeometry(340);
  assert.equal(d.scale, 1);
  assert.equal(d.radius, 22);
  close(d.frontTop, 244.8 - 171.36 + 22);
});

test('the back panel: low on the left, its tab rising from half way', () => {
  const g = { radius: 22, tabHeight: 22, tabSlope: 32 };
  assert.equal(backPath(340, 244.8, g),
    'M 0 44 Q 0 22 22 22 L 170 22 C 186 22 186 0 202 0 L 318 0 Q 340 0 340 22 L 340 222.8 Q 340 244.8 318 244.8 L 22 244.8 Q 0 244.8 0 222.8 Z');
});

test('the front glass: raised on the left, stepping down from 40%', () => {
  const g = { radius: 22, tabHeight: 22, tabSlope: 32 };
  assert.equal(frontPath(340, 171.36, g),
    'M 0 22 Q 0 0 22 0 L 136 0 C 152 0 152 22 168 22 L 318 22 Q 340 22 340 44 L 340 149.36 Q 340 171.36 318 171.36 L 22 171.36 Q 0 171.36 0 149.36 Z');
});

test('cards: centred, each further back a step left', () => {
  const g = folderGeometry(340);
  assert.equal(cardLeft(g, 0), (340 - 255) / 2);
  assert.equal(cardLeft(g, 1), (340 - 255) / 2 - 12);
  assert.equal(cardLeft(g, 2), (340 - 255) / 2 - 24);
});

test('card positions for each state (design size)', () => {
  const g = folderGeometry(340);
  const ft = g.frontTop;
  close(cardTop(g, 'rest', 0), ft + 8);
  close(cardTop(g, 'rest', 2), ft + 8, 1e-9); // all hidden at the same height
  close(cardTop(g, 'hover', 0), ft - 50);
  close(cardTop(g, 'hover', 2), ft - 50 - 16, 1e-9); // back cards a step higher
  close(cardTop(g, 'drop', 0), ft - 50 - 90);
  close(cardTop(g, 'lift', 0), ft - 50 - 108);
  assert.throws(() => cardTop(g, 'sideways'), /Unknown card state/);
});

test('at rest every card is fully hidden behind the front glass', () => {
  const g = folderGeometry();
  // The lower part of the glass starts at frontTop; a resting card's top is below it.
  for (let depth = 0; depth < FOLDER.maxCards; depth++) assert.ok(cardTop(g, 'rest', depth) > g.frontTop);
});

test('positions scale with the folder', () => {
  const big = folderGeometry(340);
  const small = folderGeometry(200);
  close(cardTop(small, 'hover', 1) / small.scale, cardTop(big, 'hover', 1), 1e-9);
});

test('hover timing: front card first going up, back card first coming down', () => {
  const up = [0, 1, 2].map((d) => cardTransition(true, d, 3));
  assert.deepEqual(up.map((t) => t.delay), [0, 40, 80]);
  assert.ok(up.every((t) => t.duration === FOLDER_MOTION.riseMs && t.easing === overshootEase(0.1)));
  const down = [0, 1, 2].map((d) => cardTransition(false, d, 3));
  assert.deepEqual(down.map((t) => t.delay), [48, 24, 0]);
  assert.ok(down.every((t) => t.duration === 260 && t.easing === 'cubic-bezier(.4,0,.2,1)'));
  assert.deepEqual(cardTransition(true, 2, 3, { reduced: true }), { duration: 0, easing: 'linear', delay: 0 });
  assert.equal(tiltTransition(true).easing, overshootEase(0.06));
  assert.equal(tiltTransition(false).easing, 'cubic-bezier(.4,0,.2,1)');
});

test('the drop-in timings derive from the drop: others settle in 322ms with 0.225, 161ms in', () => {
  const m = FOLDER_MOTION;
  assert.equal(m.dropMs * m.settleShare, 322);
  close(m.dropOvershoot * m.settleOvershootShare, 0.225);
  close(m.dropMs * m.settleDelayShare, 161);
  close(m.dropFrom * m.liftShare, 108);
});
