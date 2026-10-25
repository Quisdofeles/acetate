import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createPage, createNode, findNode, getParent, walk, walkDocument,
  validateDocument, ModelError,
} from '../../src/core/index.js';
// Tests exercise mutations directly; app code goes through a DocumentSession.
import * as mutations from '../../src/core/mutations.js';

const { addNode, removeNode, moveNode, updateNode, duplicateNode, addPage, removePage, updatePage, updateDocument } = mutations;

function setup() {
  const doc = createDocument();
  const page = doc.pages[0];
  const frame = createNode('frame');
  const a = createNode('rectangle', { name: 'A' });
  const b = createNode('ellipse', { name: 'B' });
  const c = createNode('text', { name: 'C' });
  addNode(doc, page.id, frame);
  for (const n of [a, b, c]) addNode(doc, frame.id, n);
  return { doc, page, frame, a, b, c };
}

const names = (container) => container.children.map((n) => n.name);
const snapshot = (doc) => JSON.stringify(doc);

test('addNode appends by default and inserts at an index', () => {
  const { doc, frame } = setup();
  const f = findNode(doc, frame.id);
  assert.deepEqual(names(f), ['A', 'B', 'C']);
  const d = createNode('rectangle', { name: 'D' });
  const record = addNode(doc, frame.id, d, 1);
  assert.deepEqual(names(f), ['A', 'D', 'B', 'C']);
  assert.deepEqual(record, { type: 'addNode', nodeId: d.id, parentId: frame.id, index: 1 });
});

test('addNode stores a copy, so the caller cannot change the document through it', () => {
  const { doc, page } = setup();
  const rect = createNode('rectangle');
  addNode(doc, page.id, rect);
  rect.x = 999;
  assert.equal(findNode(doc, rect.id).x, 0);
});

test('addNode rejects bad parents, bad indexes, duplicate ids and invalid nodes', () => {
  const { doc, page, a } = setup();
  const before = snapshot(doc);
  assert.throws(() => addNode(doc, a.id, createNode('ellipse')), /can't have children/);
  assert.throws(() => addNode(doc, 'nope', createNode('ellipse')), ModelError);
  assert.throws(() => addNode(doc, page.id, createNode('ellipse'), 5), /out of range/);
  assert.throws(() => addNode(doc, page.id, createNode('ellipse'), -1), /out of range/);
  assert.throws(() => addNode(doc, page.id, createNode('ellipse'), 0.5), /out of range/);
  assert.throws(() => addNode(doc, page.id, structuredClone(findNode(doc, a.id))), /already in the document/);
  assert.throws(() => addNode(doc, page.id, { ...createNode('ellipse'), opacity: -0.1 }), ModelError);
  assert.equal(snapshot(doc), before, 'rejected calls leave the document untouched');
});

test('removeNode takes the node out and returns it with its old place', () => {
  const { doc, frame, b } = setup();
  const record = removeNode(doc, b.id);
  assert.deepEqual(names(findNode(doc, frame.id)), ['A', 'C']);
  assert.equal(findNode(doc, b.id), null);
  assert.equal(record.node.id, b.id);
  assert.equal(record.parentId, frame.id);
  assert.equal(record.index, 1);
  assert.throws(() => removeNode(doc, b.id), /No node/);
});

test('removing a container removes its whole subtree', () => {
  const { doc, frame, a } = setup();
  removeNode(doc, frame.id);
  assert.equal(findNode(doc, a.id), null);
  assert.equal([...walkDocument(doc)].length, 0);
});

test('moveNode reorders within the same parent', () => {
  const { doc, frame, a } = setup();
  const f = findNode(doc, frame.id);
  moveNode(doc, a.id, frame.id, 2);
  assert.deepEqual(names(f), ['B', 'C', 'A']);
  moveNode(doc, a.id, frame.id, 0);
  assert.deepEqual(names(f), ['A', 'B', 'C']);
  moveNode(doc, a.id, frame.id);
  assert.deepEqual(names(f), ['B', 'C', 'A']);
  assert.throws(() => moveNode(doc, a.id, frame.id, 3), /out of range/);
});

test('moveNode moves to another parent and reports where from and to', () => {
  const { doc, page, frame, b } = setup();
  const record = moveNode(doc, b.id, page.id, 0);
  assert.equal(getParent(doc, b.id), page);
  assert.deepEqual(names(page), ['B', 'Frame']);
  assert.deepEqual(record, {
    type: 'moveNode', nodeId: b.id, fromParentId: frame.id, fromIndex: 1, toParentId: page.id, toIndex: 0,
  });
});

test('moveNode refuses to put a node inside itself or its own descendant', () => {
  const { doc, page, frame } = setup();
  const group = createNode('group');
  addNode(doc, frame.id, group);
  const inner = createNode('frame');
  addNode(doc, group.id, inner);
  const before = snapshot(doc);
  assert.throws(() => moveNode(doc, frame.id, frame.id), /inside itself/);
  assert.throws(() => moveNode(doc, frame.id, group.id), /inside itself/);
  assert.throws(() => moveNode(doc, frame.id, inner.id), /inside itself/);
  assert.equal(snapshot(doc), before);
  // Moving the other way, outward, is fine.
  moveNode(doc, inner.id, page.id);
  assert.equal(getParent(doc, inner.id), page);
});

test('moveNode rejects non-container targets', () => {
  const { doc, a, b } = setup();
  assert.throws(() => moveNode(doc, a.id, b.id), /can't have children/);
});

test('moveNode can move between pages', () => {
  const { doc, a } = setup();
  const page2 = createPage({ name: 'Page 2' });
  addPage(doc, page2);
  moveNode(doc, a.id, page2.id);
  assert.equal(getParent(doc, a.id).id, page2.id);
});

test('updateNode sets properties and records the old values', () => {
  const { doc, a } = setup();
  const record = updateNode(doc, a.id, { x: 40, opacity: 0.5, name: 'Box' });
  const node = findNode(doc, a.id);
  assert.equal(node.x, 40);
  assert.equal(node.opacity, 0.5);
  assert.deepEqual(record.previous, { x: 0, opacity: 1, name: 'A' });
  assert.deepEqual(record.next, { x: 40, opacity: 0.5, name: 'Box' });
});

test('updateNode copies values in, so caller arrays are not shared', () => {
  const { doc, a } = setup();
  const fills = [];
  updateNode(doc, a.id, { fills });
  fills.push('junk');
  assert.deepEqual(findNode(doc, a.id).fills, []);
});

test('updateNode validation rejects bad input and leaves the node unchanged', () => {
  const { doc, a, frame, c } = setup();
  const before = snapshot(doc);
  const bad = [
    { opacity: 1.5 },
    { opacity: -0.01 },
    { width: -10 },
    { height: -1 },
    { x: NaN },
    { y: Infinity },
    { visible: 'yes' },
    { blendMode: 'glow' },
    { strokeAlign: 'middle' },
    { cornerRadius: -2 },
    { fills: [{ type: 'solid', color: { r: 2, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }] },
    { fills: [{ type: 'gradient' }] },
    { effects: [{}] },
    { effects: [{ type: 'glass', run: () => {} }] },
    { id: 'new-id' },
    { type: 'ellipse' },
    { children: [] },
    { characters: 'hi' }, // not a rectangle property
    { nonsense: 1 },
  ];
  for (const props of bad) {
    assert.throws(() => updateNode(doc, a.id, props), ModelError, JSON.stringify(props));
  }
  assert.throws(() => updateNode(doc, frame.id, { children: [] }), /addNode, removeNode or moveNode/);
  assert.throws(() => updateNode(doc, c.id, { fontSize: 0 }), ModelError);
  assert.throws(() => updateNode(doc, c.id, { textAlign: 'middle' }), ModelError);
  assert.throws(() => updateNode(doc, 'nope', { x: 1 }), /No node/);
  assert.equal(snapshot(doc), before);
});

test('updateNode accepts future effects, and effects survive every operation', () => {
  const { doc, page, frame, a } = setup();
  const glass = { type: 'glass', blur: 12, tint: { r: 1, g: 1, b: 1, a: 0.2 } };
  updateNode(doc, a.id, { effects: [glass] });
  moveNode(doc, a.id, page.id);
  const dup = duplicateNode(doc, a.id);
  removeNode(doc, frame.id);
  updateNode(doc, a.id, { x: 5 });
  assert.deepEqual(findNode(doc, a.id).effects, [glass]);
  assert.deepEqual(findNode(doc, dup.nodeId).effects, [glass]);
  for (const { node } of walkDocument(doc)) assert.ok(Array.isArray(node.effects));
});

test('duplicateNode deep-copies with new ids and places the copy right after', () => {
  const { doc, page, frame } = setup();
  const record = duplicateNode(doc, frame.id);
  assert.equal(page.children.length, 2);
  const copy = page.children[1];
  assert.equal(copy.id, record.nodeId);
  const ids = (n) => [n.id, ...[...walk(n)].map((e) => e.node.id)];
  const originalIds = ids(findNode(doc, frame.id));
  const copyIds = ids(copy);
  assert.equal(copyIds.length, 4);
  for (const id of copyIds) assert.ok(!originalIds.includes(id));
  assert.deepEqual(names(copy), ['A', 'B', 'C']);
  validateDocument(doc); // also checks every id in the document is unique
});

test('pages: add, update, remove, and never remove the last one', () => {
  const doc = createDocument();
  const first = doc.pages[0];
  const second = createPage({ name: 'Two' });
  addPage(doc, second, 0);
  assert.deepEqual(doc.pages.map((p) => p.name), ['Two', 'Page 1']);
  assert.throws(() => addPage(doc, second), /already in the document/);
  const upd = updatePage(doc, second.id, { name: 'Cover' });
  assert.deepEqual(upd.previous, { name: 'Two' });
  assert.throws(() => updatePage(doc, second.id, { children: [] }), ModelError);
  const rec = removePage(doc, second.id);
  assert.equal(rec.index, 0);
  assert.equal(rec.page.name, 'Cover');
  assert.throws(() => removePage(doc, first.id), /at least one page/);
});

test('updateDocument renames and rejects other fields', () => {
  const doc = createDocument();
  const rec = updateDocument(doc, { name: 'Poster' });
  assert.equal(doc.name, 'Poster');
  assert.deepEqual(rec.previous, { name: 'Untitled' });
  assert.throws(() => updateDocument(doc, { formatVersion: 2 }), ModelError);
  assert.throws(() => updateDocument(doc, { name: 5 }), ModelError);
});
