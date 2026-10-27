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
export {
  isPlainObject, isSha256Hex, validateNode, validatePage, validateDocument, validateUpdate, validateAsset,
} from './validate.js';
export { createAsset, sha256Hex, bytesToBase64, base64ToBytes, findAssetHashes } from './assets.js';
export {
  FILE_EXTENSION, FileFormatError, serializeDocument, serializeSession, parseDocumentFile,
} from './file-format.js';
export { PROJECT_FORMAT, serializeProject, parseProjectFile, assetBytes } from './project-format.js';
export {
  walk, walkDocument, findPage, locateNode, findNode, getParent, findContainer,
  isSelfOrDescendant, collectIds,
} from './query.js';
export { createDocument, createPage, createNode, cloneNodeWithNewIds } from './factory.js';
export { DocumentSession, createSession, HISTORY_LIMIT, SESSION_EVENTS } from './session.js';
