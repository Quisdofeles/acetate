import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createPage, createNode, findNode, validateDocument, NODE_TYPES, ModelError,
} from '../../src/core/index.js';
import * as mutations from '../../src/core/mutations.js';

// A document using every node type, nesting, a second page and an effect.
function richDocument() {
  const doc = createDocument({ name: 'Round trip' });
  const page = doc.pages[0];
  const frame = createNode('frame', { name: 'Artboard', width: 800, height: 600 });
  mutations.addNode(doc, page.id, frame);
  for (const type of NODE_TYPES.filter((t) => t !== 'frame')) {
    mutations.addNode(doc, frame.id, createNode(type));
  }
  // addNode stores a copy, so read the frame back from the document.
  const group = findNode(doc, frame.id).children.find((n) => n.type === 'group');
  mutations.addNode(doc, group.id, createNode('text', { characters: 'Ünïcødé ✓ "quoted"\nline 2' }));
  mutations.updateNode(doc, frame.id, { effects: [{ type: 'dither', amount: 0.4 }] });
  mutations.addPage(doc, createPage({ name: 'Page 2' }));
  return doc;
}

test('a whole document survives JSON.stringify -> JSON.parse unchanged', () => {
  const doc = richDocument();
  const restored = JSON.parse(JSON.stringify(doc));
  assert.deepEqual(restored, doc);
  validateDocument(restored);
});

test('the round trip is stable (stringifying twice gives identical text)', () => {
  const doc = richDocument();
  const once = JSON.stringify(doc);
  assert.equal(JSON.stringify(JSON.parse(once)), once);
});

test('validateDocument rejects documents that would not survive saving', () => {
  const doc = richDocument();
  const broken = (fn) => {
    const copy = structuredClone(doc);
    fn(copy);
    return copy;
  };
  assert.throws(() => validateDocument(broken((d) => { d.pages[0].children[0].x = NaN; })), ModelError);
  assert.throws(() => validateDocument(broken((d) => { d.pages[0].children[0].effects = undefined; })), ModelError);
  assert.throws(() => validateDocument(broken((d) => { d.styles = new Map(); })), ModelError);
  assert.throws(() => validateDocument(broken((d) => { d.assets = { notAHash: {} }; })), ModelError);
  assert.throws(() => validateDocument(broken((d) => { d.pages[1].id = d.pages[0].id; })), /duplicate id/);
  assert.throws(() => validateDocument(broken((d) => { d.pages = []; })), ModelError);
});
