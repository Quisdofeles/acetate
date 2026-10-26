// How to reverse each kind of mutation record.
//
// Reversing a record performs the opposite mutation, which itself returns a
// record. That returned record reverses the reversal, so undo and redo are the
// same operation: undo reverts the step's records, redo reverts the result.
// It also means redo restores the exact same ids (e.g. a duplicate's copy
// comes back with its original ids, not fresh ones).

import * as mutations from './mutations.js';

const INVERSES = {
  addNode: (doc, r) => mutations.removeNode(doc, r.nodeId),
  duplicateNode: (doc, r) => mutations.removeNode(doc, r.nodeId),
  removeNode: (doc, r) => mutations.addNode(doc, r.parentId, r.node, r.index),
  // fromIndex was counted after removal from the target, which is exactly the
  // state the reverse move sees, so moving back there restores the order.
  moveNode: (doc, r) => mutations.moveNode(doc, r.nodeId, r.fromParentId, r.fromIndex),
  updateNode: (doc, r) => mutations.updateNode(doc, r.nodeId, r.previous),
  addPage: (doc, r) => mutations.removePage(doc, r.pageId),
  removePage: (doc, r) => mutations.addPage(doc, r.page, r.index),
  updatePage: (doc, r) => mutations.updatePage(doc, r.pageId, r.previous),
  updateDocument: (doc, r) => mutations.updateDocument(doc, r.previous),
  addAsset: (doc, r) => mutations.removeAsset(doc, r.hash),
  removeAsset: (doc, r) => mutations.addAsset(doc, r.hash, r.asset),
};

export const INVERTIBLE_TYPES = Object.freeze(Object.keys(INVERSES));

export function invertRecord(doc, record) {
  const inverse = INVERSES[record.type];
  if (!inverse) throw new Error(`No inverse for mutation record "${record.type}"`);
  return inverse(doc, record);
}

// A change that left the document exactly as it was. Not worth an undo step.
export function isNoop(record) {
  switch (record.type) {
    case 'updateNode':
    case 'updatePage':
    case 'updateDocument':
      return JSON.stringify(record.previous) === JSON.stringify(record.next);
    case 'moveNode':
      return record.fromParentId === record.toParentId && record.fromIndex === record.toIndex;
    case 'addAsset':
      return !record.added;
    default:
      return false;
  }
}
