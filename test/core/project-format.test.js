import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createNode, createSession, createAsset, base64ToBytes, assetBytes,
  serializeProject, parseProjectFile, serializeDocument, parseDocumentFile, FileFormatError,
  PROJECT_FORMAT, FORMAT_VERSION,
} from '../../src/core/index.js';

const OPTS = { appVersion: '0.1.0', savedAt: '2026-10-26T10:00:00.000Z' };
const bytes = (...values) => new Uint8Array(values);

async function sessionWithImages() {
  const session = createSession(createDocument({ name: 'Poster' }));
  const pageId = session.document.pages[0].id;
  const shown = await createAsset(bytes(1, 2, 3), 'image/png');
  const deleted = await createAsset(bytes(4, 5, 6), 'image/jpeg');
  session.addAsset(shown.hash, shown.asset);
  session.addAsset(deleted.hash, deleted.asset);
  session.addNode(pageId, createNode('image', { assetHash: shown.hash }));
  const gone = session.addNode(pageId, createNode('image', { assetHash: deleted.hash })).nodeId;
  session.removeNode(gone); // now only the undo history needs this image
  return { session, shown, deleted };
}

// What the library would store on disk for these hashes.
const imagesOnDisk = (session, hashes) => Object.fromEntries(hashes.map((h) => [h, assetBytes(session.document, h)]));

async function rejectsWith(promise, kind, pattern) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof FileFormatError, `expected FileFormatError, got ${err?.name}: ${err?.message}`);
    assert.equal(err.kind, kind);
    if (pattern) assert.match(`${err.message} ${err.detail ?? ''}`, pattern);
    return true;
  });
}

test('project.json round trip gives back the same document', async () => {
  const { session } = await sessionWithImages();
  const { text, assetHashes } = serializeProject(session, OPTS);
  const { document } = await parseProjectFile(text, imagesOnDisk(session, assetHashes));
  assert.deepEqual(document, { ...session.document, modifiedAt: OPTS.savedAt });
});

test('project.json holds no image data, just which images it needs', async () => {
  const { session, shown, deleted } = await sessionWithImages();
  const { text, assetHashes } = serializeProject(session, OPTS);
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file), ['format', 'formatVersion', 'appVersion', 'savedAt', 'document', 'assets']);
  assert.equal(file.format, PROJECT_FORMAT);
  assert.equal(file.formatVersion, FORMAT_VERSION);
  assert.deepEqual(file.assets[shown.hash], { mimeType: 'image/png' });
  assert.ok(!text.includes(shown.asset.data), 'no base64 in the file');
  // The deleted image is still listed: undo could bring it back.
  assert.deepEqual(assetHashes.sort(), [shown.hash, deleted.hash].sort());
});

test('assetBytes gives back the raw image bytes', async () => {
  const { session, shown } = await sessionWithImages();
  assert.deepEqual([...assetBytes(session.document, shown.hash)], [1, 2, 3]);
  assert.throws(() => assetBytes(session.document, 'f'.repeat(64)), /No asset/);
});

test('a project never writes something it could not open again', () => {
  const session = createSession();
  assert.throws(() => serializeProject(session, { savedAt: OPTS.savedAt }), /appVersion/);
  assert.throws(() => serializeProject(session, { appVersion: '0.1.0', savedAt: 'later' }), /savedAt/);
});

test('a missing or corrupted image file makes the project damaged', async () => {
  const { session, shown } = await sessionWithImages();
  const { text, assetHashes } = serializeProject(session, OPTS);
  const images = imagesOnDisk(session, assetHashes);
  await rejectsWith(parseProjectFile(text, { ...images, [shown.hash]: undefined }), 'damaged', /is missing/);
  await rejectsWith(parseProjectFile(text, { ...images, [shown.hash]: bytes(9, 9, 9) }), 'damaged', /doesn't match its hash/);
});

test('bad project files are refused with the right kind of error', async () => {
  const { text } = serializeProject(createSession(), OPTS);
  await rejectsWith(parseProjectFile('{ nope'), 'damaged', /Not valid JSON/);
  await rejectsWith(parseProjectFile(JSON.stringify({ format: 'figma' })), 'foreign');
  const newer = JSON.parse(text);
  newer.formatVersion = FORMAT_VERSION + 1;
  await rejectsWith(parseProjectFile(JSON.stringify(newer)), 'newer', /newer version/);
  // An .acet export isn't a project file, and vice versa.
  const acet = serializeDocument(createDocument(), OPTS);
  await rejectsWith(parseProjectFile(acet), 'foreign');
  await rejectsWith(parseDocumentFile(text), 'foreign');
});

test('export round trip: library project -> .acet -> import gives the same design', async () => {
  const { session, shown, deleted } = await sessionWithImages();
  const { text, assetHashes } = serializeProject(session, OPTS);
  const { document: opened } = await parseProjectFile(text, imagesOnDisk(session, assetHashes));

  // Export: one self-contained file, images embedded, undo-only images left out.
  const exported = serializeDocument(opened, { ...OPTS, savedAt: '2026-10-26T11:00:00.000Z' });
  const file = JSON.parse(exported);
  assert.deepEqual(Object.keys(file.assets), [shown.hash]);
  assert.ok(!Object.hasOwn(file.assets, deleted.hash));
  assert.deepEqual([...base64ToBytes(file.assets[shown.hash].data)], [1, 2, 3]);

  // Import (named after the file): same pages and nodes.
  const { document: imported } = await parseDocumentFile(exported, { name: 'Poster from Sam' });
  assert.equal(imported.name, 'Poster from Sam');
  assert.deepEqual(imported.pages, opened.pages);
});
