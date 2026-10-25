// Paints are used for both fills and strokes. Colour channels are 0–1 floats
// (not 0–255) so maths like blending and opacity needs no conversion.

export const PAINT_TYPES = Object.freeze(['solid']);

export function createColor(r = 0, g = 0, b = 0, a = 1) {
  return { r, g, b, a };
}

export function createSolidPaint(color = createColor(), overrides = {}) {
  return { type: 'solid', color: { ...color }, opacity: 1, visible: true, ...overrides };
}

export const COLORS = Object.freeze({
  black: () => createColor(0, 0, 0, 1),
  white: () => createColor(1, 1, 1, 1),
  // #D9D9D9: the neutral grey new shapes get.
  grey: () => createColor(217 / 255, 217 / 255, 217 / 255, 1),
});
