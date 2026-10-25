// Read-only lookups over a document. Nothing here changes data.
//
// Objects returned are the live document objects, for speed. Treat them as
// read-only: all changes go through mutations.js.
//
// Ids are unique across the whole document (pages and nodes share one id
// space), so a "parent id" can name either a page or a container node.
//
// Lookups are linear scans. That's fine at current sizes; an id index can be
// added behind these same functions if large files get slow.

// Depth-first, parents before children. Yields { node, parent, index, depth }
// where parent is the page or node whose children array holds the node.
export function* walk(container, depth = 0) {
  const children = container.children ?? [];
  for (let index = 0; index < children.length; index++) {
    const node = children[index];
    yield { node, parent: container, index, depth };
    if (node.children) yield* walk(node, depth + 1);
  }
}

// Every node in every page, with the page it belongs to.
export function* walkDocument(doc) {
  for (const page of doc.pages) {
    for (const entry of walk(page)) yield { ...entry, page };
  }
}

export function findPage(doc, pageId) {
  return doc.pages.find((p) => p.id === pageId) ?? null;
}

// Full location of a node: { node, parent, index, page }, or null.
export function locateNode(doc, nodeId) {
  for (const entry of walkDocument(doc)) {
    if (entry.node.id === nodeId) {
      const { node, parent, index, page } = entry;
      return { node, parent, index, page };
    }
  }
  return null;
}

export function findNode(doc, nodeId) {
  return locateNode(doc, nodeId)?.node ?? null;
}

// The page or node that directly contains the node, or null.
export function getParent(doc, nodeId) {
  return locateNode(doc, nodeId)?.parent ?? null;
}

// A page, or a node that can hold children. Null for anything else.
export function findContainer(doc, id) {
  const page = findPage(doc, id);
  if (page) return page;
  const node = findNode(doc, id);
  return node && Array.isArray(node.children) ? node : null;
}

// True when `nodeId` is `ancestorId` itself or sits anywhere beneath it.
export function isSelfOrDescendant(doc, nodeId, ancestorId) {
  if (nodeId === ancestorId) return true;
  const ancestor = findNode(doc, ancestorId);
  if (!ancestor?.children) return false;
  for (const { node } of walk(ancestor)) {
    if (node.id === nodeId) return true;
  }
  return false;
}

// Every id in the document: the document, its pages and all nodes.
export function collectIds(doc) {
  const ids = new Set([doc.id]);
  for (const page of doc.pages) ids.add(page.id);
  for (const { node } of walkDocument(doc)) ids.add(node.id);
  return ids;
}
