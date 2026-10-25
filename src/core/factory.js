// Builders for new documents, pages and nodes. These create fresh data that
// isn't in a document yet, so they don't count as mutations. To put a node
// into a document, pass it to addNode in mutations.js.

import { ModelError } from './errors.js';
import { createId } from './ids.js';
import { walk } from './query.js';
import { FORMAT, FORMAT_VERSION, isNodeType, getTypeSpec } from './schema.js';
import { isPlainObject, validateDocument, validateNode, validatePage } from './validate.js';

function cloneOverrides(overrides) {
  if (!isPlainObject(overrides)) throw new ModelError('Overrides must be a plain object');
  // Copy so the caller can't keep a reference into the new data.
  return structuredClone(overrides);
}

export function createNode(type, overrides = {}) {
  if (!isNodeType(type)) throw new ModelError(`Unknown node type "${type}"`);
  const props = cloneOverrides(overrides);
  if ('type' in props && props.type !== type) {
    throw new ModelError(`Override type "${props.type}" doesn't match "${type}"`);
  }
  const spec = getTypeSpec(type);
  const node = {
    id: createId(),
    type,
    name: spec.name,
    x: 0,
    y: 0,
    width: spec.width,
    height: spec.height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    blendMode: 'normal',
    effects: [],
    ...spec.defaults(),
    ...props,
  };
  validateNode(node);
  return node;
}

export function createPage(overrides = {}) {
  const page = { id: createId(), name: 'Page 1', children: [], ...cloneOverrides(overrides) };
  validatePage(page);
  return page;
}

export function createDocument(overrides = {}) {
  const now = new Date().toISOString();
  const doc = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    id: createId(),
    name: 'Untitled',
    createdAt: now,
    modifiedAt: now,
    pages: [createPage()],
    assets: {},
    styles: {},
    ...cloneOverrides(overrides),
  };
  validateDocument(doc);
  return doc;
}

// Deep copy of a node with a brand-new id on it and every descendant.
// Asset references (assetHash) are kept: copies share the same embedded image.
export function cloneNodeWithNewIds(node) {
  const copy = structuredClone(node);
  copy.id = createId();
  for (const { node: child } of walk(copy)) child.id = createId();
  return copy;
}
