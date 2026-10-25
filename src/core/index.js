// Public entry point for the document model. Import from here, not from the
// individual files. mutations.js is deliberately NOT exported: outside core,
// documents change only through a DocumentSession, so undo/redo sees it all.

export { ModelError } from './errors.js';
export { createId } from './ids.js';
export { PAINT_TYPES, COLORS, createColor, createSolidPaint } from './paint.js';
export {
  FORMAT, FORMAT_VERSION, BLEND_MODES, STROKE_ALIGNS, TEXT_ALIGNS, IMAGE_FITS,
  BASE_KEYS, NODE_TYPES, isNodeType, canHaveChildren, keysForType,
} from './schema.js';
export { isPlainObject, validateNode, validatePage, validateDocument, validateUpdate } from './validate.js';
export {
  walk, walkDocument, findPage, locateNode, findNode, getParent, findContainer,
  isSelfOrDescendant, collectIds,
} from './query.js';
export { createDocument, createPage, createNode, cloneNodeWithNewIds } from './factory.js';
export { DocumentSession, createSession, HISTORY_LIMIT, SESSION_EVENTS } from './session.js';
