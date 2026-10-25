// The shape of an Acetate document: format constants, enums, and the
// per-type defaults that also define which properties each node type has.

import { COLORS, createSolidPaint } from './paint.js';

export const FORMAT = 'acetate';
export const FORMAT_VERSION = 1;

// CSS mix-blend-mode names, so the HTML/SVG renderer can use them directly.
export const BLEND_MODES = Object.freeze([
  'normal', 'darken', 'multiply', 'color-burn', 'lighten', 'screen', 'color-dodge',
  'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity',
]);
export const STROKE_ALIGNS = Object.freeze(['inside', 'center', 'outside']);
export const TEXT_ALIGNS = Object.freeze(['left', 'center', 'right', 'justify']);
export const IMAGE_FITS = Object.freeze(['fill', 'fit', 'crop']);

// Properties every node has. Order here is the order they appear in saved JSON.
export const BASE_KEYS = Object.freeze([
  'id', 'type', 'name', 'x', 'y', 'width', 'height', 'rotation',
  'opacity', 'visible', 'locked', 'blendMode', 'effects',
]);

const strokeDefaults = (align) => ({ strokes: [], strokeWidth: 1, strokeAlign: align });

// Each type's defaults() returns fresh objects every call, so two nodes never
// share an array. Its keys are the complete list of type-specific properties.
const TYPES = {
  frame: {
    name: 'Frame', width: 100, height: 100, container: true,
    defaults: () => ({
      children: [], clipContent: true, fills: [createSolidPaint(COLORS.white())],
      ...strokeDefaults('inside'), cornerRadius: 0, layout: null,
    }),
  },
  group: {
    // Group bounds will be derived from children once there's a renderer;
    // until then they're stored like any other node.
    name: 'Group', width: 0, height: 0, container: true,
    defaults: () => ({ children: [] }),
  },
  rectangle: {
    name: 'Rectangle', width: 100, height: 100, container: false,
    defaults: () => ({
      fills: [createSolidPaint(COLORS.grey())], ...strokeDefaults('inside'), cornerRadius: 0,
    }),
  },
  ellipse: {
    name: 'Ellipse', width: 100, height: 100, container: false,
    defaults: () => ({ fills: [createSolidPaint(COLORS.grey())], ...strokeDefaults('inside') }),
  },
  text: {
    // Fixed box for now; auto-width/height text sizing comes with the renderer.
    name: 'Text', width: 100, height: 24, container: false,
    defaults: () => ({
      characters: 'Text', fontFamily: 'Arial', fontSize: 16, fontWeight: 400,
      lineHeight: 1.2, letterSpacing: 0, textAlign: 'left',
      fills: [createSolidPaint(COLORS.black())],
    }),
  },
  image: {
    name: 'Image', width: 100, height: 100, container: false,
    defaults: () => ({ assetHash: null, fit: 'fill' }),
  },
  vector: {
    name: 'Vector', width: 100, height: 100, container: false,
    defaults: () => ({
      paths: [], fills: [], ...strokeDefaults('center'),
      strokes: [createSolidPaint(COLORS.black())],
    }),
  },
};

export const NODE_TYPES = Object.freeze(Object.keys(TYPES));

export function isNodeType(type) {
  return Object.hasOwn(TYPES, type);
}

export function getTypeSpec(type) {
  return TYPES[type];
}

export function canHaveChildren(type) {
  return isNodeType(type) && TYPES[type].container;
}

// Every property a node of this type is allowed (and required) to have.
export function keysForType(type) {
  return [...BASE_KEYS, ...Object.keys(TYPES[type].defaults())];
}
