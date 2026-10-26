// ==========================================================================
// MUTATIONS: the only code allowed to change a document.
// --------------------------------------------------------------------------
// Every function here changes `doc` in place and returns a plain record of
// what changed, with enough detail to reverse it. Only session.js (and
// inverse.js, for undo/redo) may call these. Everything else goes through a
// DocumentSession, which gets one method per export here. So:
//   - Never change document data anywhere else, in core or outside it.
//   - Every new kind of change gets a function here AND an inverse in
//     inverse.js (a test fails if one is missing).
//   - Validate everything before touching `doc`, so a rejected call leaves
//     the document exactly as it was.
//
// Mutations don't touch doc.modifiedAt; saving owns that timestamp.
// Locked nodes are not protected here; locking is a UI rule, and the model
// must stay able to change them (e.g. unlocking, undo).
// ==========================================================================

import { ModelError } from './errors.js';
import { cloneNodeWithNewIds } from './factory.js';
import { collectIds, findContainer, findPage, isSelfOrDescendant, locateNode, walk, walkDocument } from './query.js';
import { isPlainObject, validateAsset, validateNode, validatePage, validateUpdate } from './validate.js';

function requireNode(doc, nodeId) {
  const loc = locateNode(doc, nodeId);
  if (!loc) throw new ModelError(`No node with id "${nodeId}"`);
  return loc;
}

function requireContainer(doc, parentId) {
  const container = findContainer(doc, parentId);
  if (container) return container;
  if (locateNode(doc, parentId)) {
    throw new ModelError(`Node "${parentId}" can't have children`);
  }
  throw new ModelError(`No page or container with id "${parentId}"`);
}

// `index` may be omitted (append). Otherwise an integer from 0 to `length`.
function resolveIndex(index, length) {
  if (index === undefined) return length;
  if (!Number.isInteger(index) || index < 0 || index > length) {
    throw new ModelError(`Index ${index} is out of range 0–${length}`);
  }
  return index;
}

function subtreeIds(node) {
  const ids = [node.id];
  for (const { node: child } of walk(node)) ids.push(child.id);
  return ids;
}

// Inserts a copy of `node` (and its children) under a page or container.
export function addNode(doc, parentId, node, index) {
  validateNode(node);
  const parent = requireContainer(doc, parentId);
  const at = resolveIndex(index, parent.children.length);
  const existing = collectIds(doc);
  for (const id of subtreeIds(node)) {
    if (existing.has(id)) throw new ModelError(`Id "${id}" is already in the document`);
  }
  const inserted = structuredClone(node);
  parent.children.splice(at, 0, inserted);
  return { type: 'addNode', nodeId: inserted.id, parentId, index: at };
}

export function removeNode(doc, nodeId) {
  const { parent, index } = requireNode(doc, nodeId);
  const [node] = parent.children.splice(index, 1);
  return { type: 'removeNode', node, parentId: parent.id, index };
}

// Moves a node to `index` in the new parent's children, counted after the node
// has been taken out of its old place. Omit `index` to move to the end.
// x/y are kept as-is (they're relative to the new parent afterwards).
export function moveNode(doc, nodeId, newParentId, index) {
  const from = requireNode(doc, nodeId);
  if (isSelfOrDescendant(doc, newParentId, nodeId)) {
    throw new ModelError(`Can't move node "${nodeId}" inside itself`);
  }
  const target = requireContainer(doc, newParentId);
  const lengthAfterRemoval = target.children.length - (target === from.parent ? 1 : 0);
  const at = resolveIndex(index, lengthAfterRemoval);
  from.parent.children.splice(from.index, 1);
  target.children.splice(at, 0, from.node);
  return {
    type: 'moveNode',
    nodeId,
    fromParentId: from.parent.id,
    fromIndex: from.index,
    toParentId: newParentId,
    toIndex: at,
  };
}

// Sets some properties on a node. Values are copied in, and the record holds
// copies of the old values so undo can put them back.
export function updateNode(doc, nodeId, props) {
  const { node } = requireNode(doc, nodeId);
  validateUpdate(node.type, props);
  const previous = {};
  const next = structuredClone(props);
  for (const key of Object.keys(next)) previous[key] = structuredClone(node[key]);
  Object.assign(node, next);
  return { type: 'updateNode', nodeId, previous, next: structuredClone(next) };
}

// Copies a node (with fresh ids throughout) and places the copy directly
// above the original in the same parent, like Ctrl+D.
export function duplicateNode(doc, nodeId) {
  const { node, parent, index } = requireNode(doc, nodeId);
  const copy = cloneNodeWithNewIds(node);
  parent.children.splice(index + 1, 0, copy);
  return { type: 'duplicateNode', sourceId: nodeId, nodeId: copy.id, parentId: parent.id, index: index + 1 };
}

export function addPage(doc, page, index) {
  validatePage(page);
  const at = resolveIndex(index, doc.pages.length);
  const existing = collectIds(doc);
  const ids = [page.id];
  for (const { node } of walk(page)) ids.push(node.id);
  for (const id of ids) {
    if (existing.has(id)) throw new ModelError(`Id "${id}" is already in the document`);
  }
  const inserted = structuredClone(page);
  doc.pages.splice(at, 0, inserted);
  return { type: 'addPage', pageId: inserted.id, index: at };
}

export function removePage(doc, pageId) {
  const index = doc.pages.findIndex((p) => p.id === pageId);
  if (index === -1) throw new ModelError(`No page with id "${pageId}"`);
  if (doc.pages.length === 1) throw new ModelError('A document must keep at least one page');
  const [page] = doc.pages.splice(index, 1);
  return { type: 'removePage', page, index };
}

function updateName(target, props, what) {
  if (!isPlainObject(props)) throw new ModelError('Update must be a plain object');
  for (const key of Object.keys(props)) {
    if (key !== 'name') throw new ModelError(`"${key}" can't be updated on a ${what}`);
  }
  if ('name' in props && typeof props.name !== 'string') {
    throw new ModelError(`${what} name must be a string`);
  }
  const previous = {};
  for (const key of Object.keys(props)) previous[key] = target[key];
  Object.assign(target, props);
  return { previous, next: { ...props } };
}

export function updatePage(doc, pageId, props) {
  const page = findPage(doc, pageId);
  if (!page) throw new ModelError(`No page with id "${pageId}"`);
  return { type: 'updatePage', pageId, ...updateName(page, props, 'page') };
}

export function updateDocument(doc, props) {
  return { type: 'updateDocument', ...updateName(doc, props, 'document') };
}

// Embeds an image (build it with createAsset in assets.js). Assets are keyed
// by content hash, so adding one that's already there changes nothing.
export function addAsset(doc, hash, asset) {
  validateAsset(hash, asset);
  if (Object.hasOwn(doc.assets, hash)) return { type: 'addAsset', hash, added: false };
  doc.assets[hash] = structuredClone(asset);
  return { type: 'addAsset', hash, added: true };
}

// Mainly here so undo can reverse addAsset. Unused assets are normally just
// left out when saving, so the UI shouldn't need to call this.
export function removeAsset(doc, hash) {
  if (!Object.hasOwn(doc.assets, hash)) throw new ModelError(`No asset with hash "${hash}"`);
  for (const { node } of walkDocument(doc)) {
    if (node.assetHash === hash) throw new ModelError(`Asset is still used by "${node.name}"`);
  }
  const asset = doc.assets[hash];
  delete doc.assets[hash];
  return { type: 'removeAsset', hash, asset };
}
