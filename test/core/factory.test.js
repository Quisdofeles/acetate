import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createPage, createNode, cloneNodeWithNewIds, walk,
  NODE_TYPES, BASE_KEYS, keysForType, canHaveChildren, ModelError, FORMAT, FORMAT_VERSION,
} from '../../src/core/index.js';

test('new document has the required header, one page, and empty assets/styles', () => {
  const doc = createDocument();
  assert.equal(doc.format, FORMAT);
  assert.equal(doc.formatVersion, FORMAT_VERSION);
  assert.equal(typeof doc.id, 'string');
  assert.equal(doc.name, 'Untitled');
  assert.ok(!Number.isNaN(Date.parse(doc.createdAt)));
  assert.equal(doc.createdAt, doc.modifiedAt);
  assert.equal(doc.pages.length, 1);
  assert.deepEqual(doc.pages[0].children, []);
  assert.deepEqual(doc.assets, {});
  assert.deepEqual(doc.styles, {});
});

test('document and page overrides apply', () => {
  const page = createPage({ name: 'Cover' });
  const doc = createDocument({ name: 'Poster', pages: [page] });
  assert.equal(doc.name, 'Poster');
  assert.equal(doc.pages[0].name, 'Cover');
  assert.notEqual(doc.pages[0], page, 'overrides are copied, not shared');
});

test('document rejects zero pages and a wrong format', () => {
  assert.throws(() => createDocument({ pages: [] }), ModelError);
  assert.throws(() => createDocument({ format: 'figma' }), ModelError);
  assert.throws(() => createDocument({ formatVersion: 2 }), ModelError);
});

for (const type of NODE_TYPES) {
  test(`createNode("${type}") has every expected property and an empty effects array`, () => {
    const node = createNode(type);
    assert.equal(node.type, type);
    assert.deepEqual(Object.keys(node).sort(), keysForType(type).sort());
    for (const key of BASE_KEYS) assert.ok(key in node, `missing ${key}`);
    assert.deepEqual(node.effects, []);
    assert.equal(node.opacity, 1);
    assert.equal(node.visible, true);
    assert.equal(node.locked, false);
    assert.equal(node.blendMode, 'normal');
    assert.equal(node.rotation, 0);
    assert.equal(Array.isArray(node.children), canHaveChildren(type));
  });
}

test('default rectangle is a usable 100x100 grey box', () => {
  const rect = createNode('rectangle');
  assert.equal(rect.width, 100);
  assert.equal(rect.height, 100);
  assert.equal(rect.fills.length, 1);
  const { type, color, opacity, visible } = rect.fills[0];
  assert.equal(type, 'solid');
  assert.equal(opacity, 1);
  assert.equal(visible, true);
  assert.equal(color.r, color.g);
  assert.equal(color.g, color.b);
  assert.ok(color.r > 0.5 && color.r < 1, 'a light grey');
  assert.deepEqual(rect.strokes, []);
  assert.equal(rect.strokeAlign, 'inside');
});

test('type-specific defaults', () => {
  const frame = createNode('frame');
  assert.equal(frame.clipContent, true);
  assert.equal(frame.layout, null);
  assert.equal(frame.cornerRadius, 0);
  const text = createNode('text');
  assert.equal(text.characters, 'Text');
  assert.equal(text.textAlign, 'left');
  const image = createNode('image');
  assert.equal(image.assetHash, null);
  assert.equal(image.fit, 'fill');
  assert.deepEqual(createNode('vector').paths, []);
});

test('createNode applies overrides and gives each node a unique id', () => {
  const a = createNode('ellipse', { x: 10, y: 20, width: 50, name: 'Dot' });
  const b = createNode('ellipse');
  assert.equal(a.x, 10);
  assert.equal(a.width, 50);
  assert.equal(a.height, 100);
  assert.equal(a.name, 'Dot');
  assert.notEqual(a.id, b.id);
});

test('defaults are never shared between nodes', () => {
  const a = createNode('rectangle');
  const b = createNode('rectangle');
  assert.notEqual(a.fills, b.fills);
  assert.notEqual(a.effects, b.effects);
  assert.notEqual(a.fills[0].color, b.fills[0].color);
});

test('createNode rejects unknown types and invalid overrides', () => {
  assert.throws(() => createNode('star'), /Unknown node type/);
  assert.throws(() => createNode('rectangle', { opacity: 2 }), ModelError);
  assert.throws(() => createNode('rectangle', { width: -1 }), ModelError);
  assert.throws(() => createNode('rectangle', { children: [] }), /unknown property "children"/);
  assert.throws(() => createNode('rectangle', { type: 'ellipse' }), ModelError);
  assert.throws(() => createNode('rectangle', { glow: true }), ModelError);
});

test('cloneNodeWithNewIds gives fresh ids throughout and keeps everything else', () => {
  const frame = createNode('frame', {
    children: [createNode('group', { children: [createNode('text')] }), createNode('rectangle')],
  });
  const copy = cloneNodeWithNewIds(frame);
  const ids = (n) => [n.id, ...[...walk(n)].map((e) => e.node.id)];
  const original = ids(frame);
  const copied = ids(copy);
  assert.equal(copied.length, original.length);
  for (const id of copied) assert.ok(!original.includes(id));
  assert.equal(new Set(copied).size, copied.length);
  const stripIds = (n) => JSON.parse(JSON.stringify(n, (k, v) => (k === 'id' ? undefined : v)));
  assert.deepEqual(stripIds(copy), stripIds(frame));
});
