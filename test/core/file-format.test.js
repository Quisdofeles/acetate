import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createPage, createNode, createSession, createAsset, findNode,
  serializeDocument, serializeSession, parseDocumentFile, FileFormatError, NODE_TYPES, FORMAT_VERSION,
} from '../../src/core/index.js';

const APP = { appVersion: '0.1.0' };
const at = (iso) => ({ ...APP, savedAt: iso });
const SAVED_AT = '2026-10-25T12:00:00.000Z';

// A tiny fake "image": any bytes work, the format doesn't decode them.
const bytes = (...values) => new Uint8Array(values);

async function rejects(text, pattern) {
  await assert.rejects(parseDocumentFile(text), (err) => {
    assert.ok(err instanceof FileFormatError, `expected FileFormatError, got ${err?.name}: ${err?.message}`);
    if (pattern) assert.match(`${err.message} ${err.detail ?? ''}`, pattern);
    return true;
  });
}

// Session with every node type, nested frames, effects, two pages and one image.
async function richSession() {
  const session = createSession(createDocument({ name: 'Rich' }));
  const pageId = session.document.pages[0].id;
  const outer = session.addNode(pageId, createNode('frame', { name: 'Outer' })).nodeId;
  const inner = session.addNode(outer, createNode('frame', { name: 'Inner' })).nodeId;
  const { hash, asset } = await createAsset(bytes(1, 2, 3, 4, 5), 'image/png');
  session.addAsset(hash, asset);
  for (const type of NODE_TYPES) {
    const props = type === 'image' ? { assetHash: hash } : {};
    session.addNode(inner, createNode(type, props));
  }
  session.updateNode(inner, { effects: [{ type: 'glass', blur: 18, tint: { r: 1, g: 1, b: 1, a: 0.2 } }] });
  session.addPage(createPage({ name: 'Second' }));
  return { session, hash };
}

test('serialize then parse gives back a deep-equal document', async () => {
  const { session } = await richSession();
  const text = serializeSession(session, at(SAVED_AT));
  const { document, appVersion, savedAt, migratedFrom } = await parseDocumentFile(text);
  assert.deepEqual(document, { ...session.document, modifiedAt: SAVED_AT });
  assert.equal(appVersion, '0.1.0');
  assert.equal(savedAt, SAVED_AT);
  assert.equal(migratedFrom, null);
  for (const page of document.pages) {
    for (const node of page.children) assert.ok(Array.isArray(node.effects));
  }
});

test('the file is pretty-printed JSON with the documented top level', async () => {
  const { session } = await richSession();
  const text = serializeSession(session, at(SAVED_AT));
  assert.ok(text.startsWith('{\n  "format": "acetate",\n  "formatVersion": 1,'));
  assert.ok(text.endsWith('}\n'));
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file), ['format', 'formatVersion', 'appVersion', 'savedAt', 'document', 'assets']);
  assert.equal(file.document.format, undefined, 'format lives only at the top level');
  assert.equal(file.document.assets, undefined, 'assets live only at the top level');
  assert.equal(file.document.modifiedAt, SAVED_AT, 'saving updates modifiedAt');
});

test('name option overrides the stored name on save and on open', async () => {
  const doc = createDocument({ name: 'Old' });
  const text = serializeDocument(doc, { ...at(SAVED_AT), name: 'Poster' });
  assert.equal(JSON.parse(text).document.name, 'Poster');
  const { document } = await parseDocumentFile(text, { name: 'Renamed' });
  assert.equal(document.name, 'Renamed');
});

test('the same image added twice is stored once', async () => {
  const session = createSession();
  const pageId = session.document.pages[0].id;
  const image = bytes(9, 8, 7, 6, 5, 4, 3, 2, 1);
  const first = await createAsset(image, 'image/png');
  const second = await createAsset(image.slice(), 'image/png');
  assert.equal(first.hash, second.hash);
  session.addAsset(first.hash, first.asset);
  const undoCount = session.undoCount;
  session.addAsset(second.hash, second.asset);
  assert.equal(session.undoCount, undoCount, 'adding it again is a no-op');
  for (let i = 0; i < 10; i++) session.addNode(pageId, createNode('image', { assetHash: first.hash }));
  const text = serializeSession(session, at(SAVED_AT));
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file.assets), [first.hash]);
  assert.equal(text.split(first.asset.data).length - 1, 1, 'the image data appears once in the file');
  assert.deepEqual(file.assets[first.hash], { mimeType: 'image/png', data: first.asset.data });
});

test('cleanup keeps images the undo history needs and drops truly unused ones', async () => {
  const session = createSession();
  const pageId = session.document.pages[0].id;
  const used = await createAsset(bytes(1, 1, 1), 'image/png');
  const unused = await createAsset(bytes(2, 2, 2), 'image/jpeg');
  session.addAsset(used.hash, used.asset);
  session.addAsset(unused.hash, unused.asset);
  const imageId = session.addNode(pageId, createNode('image', { assetHash: used.hash })).nodeId;

  // Delete the image node, then save: the asset must still be in the file.
  session.removeNode(imageId);
  const text = serializeSession(session, at(SAVED_AT));
  const keys = Object.keys(JSON.parse(text).assets);
  assert.deepEqual(keys, [used.hash], 'kept for undo; never-used asset dropped');

  // Undo brings the image back intact, and that state saves and reopens.
  session.undo();
  const restored = findNode(session.document, imageId);
  assert.equal(restored.assetHash, used.hash);
  const reopened = await parseDocumentFile(serializeSession(session, at(SAVED_AT)));
  assert.equal(reopened.document.assets[used.hash].data, used.asset.data);

  // Without history (a plain document save), the deleted image's asset goes.
  session.redo();
  const plain = JSON.parse(serializeDocument(session.document, at(SAVED_AT)));
  assert.deepEqual(plain.assets, {});
});

test('images referenced only by redo history are kept too', async () => {
  const session = createSession();
  const pageId = session.document.pages[0].id;
  const img = await createAsset(bytes(5, 5), 'image/webp');
  session.addAsset(img.hash, img.asset);
  session.addNode(pageId, createNode('image', { assetHash: img.hash }));
  session.undo(); // the node is now only in the redo stack
  const file = JSON.parse(serializeSession(session, at(SAVED_AT)));
  assert.deepEqual(Object.keys(file.assets), [img.hash]);
});

test('saving does not change the in-memory document', async () => {
  const { session } = await richSession();
  const before = structuredClone(session.document);
  serializeSession(session, at(SAVED_AT));
  assert.deepEqual(session.document, before);
});

test('markSaved records the saved time and name outside undo history', async () => {
  const { session } = await richSession();
  const undoCount = session.undoCount;
  const position = session.historyPosition;
  session.markSaved({ position, savedAt: SAVED_AT, name: 'Poster' });
  assert.equal(session.document.modifiedAt, SAVED_AT);
  assert.equal(session.document.name, 'Poster');
  assert.equal(session.undoCount, undoCount);
  assert.equal(session.isDirty, false);
});

test('session.rename changes the name outside undo history and leaves the unsaved flag alone', async () => {
  const { session } = await richSession();
  session.markSaved({ savedAt: SAVED_AT });
  const undoCount = session.undoCount;
  const seen = [];
  session.on('renamed', (e) => seen.push(e.name));
  session.on('change', () => seen.push('change'));
  session.rename('Spring poster');
  session.rename('Spring poster'); // same name: nothing happens
  assert.equal(session.document.name, 'Spring poster');
  assert.equal(session.undoCount, undoCount);
  assert.equal(session.isDirty, false);
  assert.deepEqual(seen, ['Spring poster'], 'one renamed event, no change event');
  assert.throws(() => session.rename('   '), /non-empty/);
  assert.throws(() => session.rename(5), /non-empty/);
});

test('edits made while a save was in progress still count as unsaved', async () => {
  const { session } = await richSession();
  const position = session.historyPosition; // read before serializing
  serializeSession(session, at(SAVED_AT));
  session.updateDocument({ name: 'edited during the write' });
  session.markSaved({ position, savedAt: SAVED_AT });
  assert.equal(session.isDirty, true);
  session.undo();
  assert.equal(session.isDirty, false);
});

test('rejects corrupt files cleanly', async () => {
  const good = serializeSession((await richSession()).session, at(SAVED_AT));
  await rejects('', /damaged/);
  await rejects('{ not json', /damaged.*Not valid JSON/);
  await rejects(good.slice(0, good.length / 2), /damaged/); // truncated mid-save
  await rejects('null', /isn't an Acetate file/);
  await rejects('[1,2,3]', /isn't an Acetate file/);
  await rejects(undefined, /damaged/);
});

test('rejects files of the wrong format', async () => {
  await rejects(JSON.stringify({ format: 'figma', formatVersion: 1 }), /isn't an Acetate file/);
  await rejects(JSON.stringify({ name: 'something else' }), /isn't an Acetate file/);
});

test('rejects files with missing or bad fields', async () => {
  const file = JSON.parse(serializeSession((await richSession()).session, at(SAVED_AT)));
  const broken = (fn) => {
    const copy = structuredClone(file);
    fn(copy);
    return JSON.stringify(copy);
  };
  await rejects(broken((f) => { delete f.document; }), /Missing "document"/);
  await rejects(broken((f) => { delete f.assets; }), /Missing "assets"/);
  await rejects(broken((f) => { delete f.savedAt; }), /Missing "savedAt"/);
  await rejects(broken((f) => { f.extra = 1; }), /Unknown top-level field/);
  await rejects(broken((f) => { f.formatVersion = 0; }), /formatVersion/);
  await rejects(broken((f) => { f.formatVersion = '1'; }), /formatVersion/);
  await rejects(broken((f) => { delete f.document.pages; }), /pages/);
  await rejects(broken((f) => { f.document.pages = []; }), /at least one page/);
  await rejects(broken((f) => { f.document.pages[0].children[0].opacity = 3; }), /opacity/);
  await rejects(broken((f) => { delete f.document.pages[0].children[0].effects; }), /effects/);
  await rejects(broken((f) => { f.document.pages[0].children[0].type = 'star'; }), /Unknown node type/);
  await rejects(broken((f) => { f.document.assets = {}; }), /must not contain "assets"/);
  // Image pointing at an asset that isn't in the file.
  await rejects(broken((f) => { f.assets = {}; }), /missing from the file/);
  // Image data that doesn't match its hash (corrupted bytes).
  await rejects(broken((f) => {
    const [hash] = Object.keys(f.assets);
    f.assets[hash].data = 'AAAA';
  }), /doesn't match its hash/);
  await rejects(broken((f) => {
    const [hash] = Object.keys(f.assets);
    f.assets[hash].mimeType = 'text/html';
  }), /MIME/);
  // Duplicate ids.
  await rejects(broken((f) => { f.document.pages[1].id = f.document.pages[0].id; }), /duplicate id/);
});

test('refuses files from a newer version with a clear message', async () => {
  const file = JSON.parse(serializeDocument(createDocument(), at(SAVED_AT)));
  file.formatVersion = FORMAT_VERSION + 1;
  await rejects(JSON.stringify(file), /newer version of Acetate/);
});

test('accepts a UTF-8 byte order mark', async () => {
  const text = serializeDocument(createDocument(), at(SAVED_AT));
  const { document } = await parseDocumentFile(`﻿${text}`);
  assert.equal(document.name, 'Untitled');
});

test('serialize refuses to write without appVersion or savedAt', () => {
  assert.throws(() => serializeDocument(createDocument(), { savedAt: SAVED_AT }));
  assert.throws(() => serializeDocument(createDocument(), { appVersion: '0.1.0', savedAt: 'yesterday' }));
});

test('asset mutations undo and redo, and addAsset rejects bad data', async () => {
  const session = createSession();
  const img = await createAsset(bytes(3, 1, 4), 'image/gif');
  session.addAsset(img.hash, img.asset);
  assert.ok(session.document.assets[img.hash]);
  session.undo();
  assert.equal(session.document.assets[img.hash], undefined);
  session.redo();
  assert.deepEqual(session.document.assets[img.hash], img.asset);
  assert.throws(() => session.addAsset('nothex', img.asset));
  assert.throws(() => session.addAsset(img.hash.replace(/.$/, '0'), { mimeType: 'image/png', data: '!!' }));
  // Can't remove an asset an image node still uses.
  session.addNode(session.document.pages[0].id, createNode('image', { assetHash: img.hash }));
  assert.throws(() => session.removeAsset(img.hash), /still used/);
});
