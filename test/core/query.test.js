import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createNode, walk, walkDocument, findNode, findPage, getParent,
  locateNode, findContainer, isSelfOrDescendant, collectIds,
} from '../../src/core/index.js';
import * as mutations from '../../src/core/mutations.js';

// page > frame > [group > [text], rect]
function sample() {
  const doc = createDocument();
  const page = doc.pages[0];
  const text = createNode('text');
  const group = createNode('group', { children: [text] });
  const rect = createNode('rectangle');
  const frame = createNode('frame', { children: [group, rect] });
  mutations.addNode(doc, page.id, frame);
  return { doc, page, frame, group, text, rect };
}

test('findNode and findPage return the live objects or null', () => {
  const { doc, page, text } = sample();
  assert.equal(findNode(doc, text.id).id, text.id);
  assert.equal(findNode(doc, 'nope'), null);
  assert.equal(findPage(doc, page.id), page);
  assert.equal(findPage(doc, 'nope'), null);
});

test('getParent returns the containing node or page', () => {
  const { doc, page, frame, group, text, rect } = sample();
  assert.equal(getParent(doc, text.id).id, group.id);
  assert.equal(getParent(doc, rect.id).id, frame.id);
  assert.equal(getParent(doc, frame.id), page);
  assert.equal(getParent(doc, 'nope'), null);
});

test('locateNode gives index and page', () => {
  const { doc, page, rect } = sample();
  const loc = locateNode(doc, rect.id);
  assert.equal(loc.index, 1);
  assert.equal(loc.page, page);
});

test('walk is depth-first, parents before children, with depth', () => {
  const { doc, page, frame, group, text, rect } = sample();
  const order = [...walk(page)].map((e) => [e.node.id, e.depth]);
  assert.deepEqual(order, [[frame.id, 0], [group.id, 1], [text.id, 2], [rect.id, 1]]);
  assert.equal([...walkDocument(doc)].length, 4);
});

test('findContainer accepts pages and container nodes only', () => {
  const { doc, page, frame, group, rect } = sample();
  assert.equal(findContainer(doc, page.id), page);
  assert.equal(findContainer(doc, frame.id).id, frame.id);
  assert.equal(findContainer(doc, group.id).id, group.id);
  assert.equal(findContainer(doc, rect.id), null);
});

test('isSelfOrDescendant', () => {
  const { doc, frame, group, text, rect } = sample();
  assert.ok(isSelfOrDescendant(doc, frame.id, frame.id));
  assert.ok(isSelfOrDescendant(doc, text.id, frame.id));
  assert.ok(!isSelfOrDescendant(doc, frame.id, text.id));
  assert.ok(!isSelfOrDescendant(doc, rect.id, group.id));
});

test('collectIds covers document, pages and every node', () => {
  const { doc } = sample();
  assert.equal(collectIds(doc).size, 1 + 1 + 4);
});
