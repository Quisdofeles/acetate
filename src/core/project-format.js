// The library's project file (project.json): the .acet layout, but images
// aren't embedded. They live beside it as separate files named by their
// SHA-256 hash, so an autosave only rewrites this small JSON file.
//
//   { format: "acetate-project", formatVersion, appVersion, savedAt, document,
//     assets: { "<sha256 hex>": { mimeType } } }
//
// `assets` lists every image the project needs (including ones only the undo
// history could bring back at save time). Pure logic: the main process does
// the reading and writing.

import { ModelError } from './errors.js';
import { base64ToBytes, bytesToBase64 } from './assets.js';
import { FORMAT, FORMAT_VERSION } from './schema.js';
import { isPlainObject, validateDocument } from './validate.js';
import {
  FileFormatError, damaged, parseJsonText, parseFileObject,
} from './file-format.js';

export const PROJECT_FORMAT = 'acetate-project';

// -> { text, assetHashes } where assetHashes are the images project.json
// refers to. The caller writes any of those not yet on disk (their bytes are
// in session.document.assets) before writing `text`.
// Runs on every autosave, so it never touches image data: cost grows with the
// design, not with the size of its images.
export function serializeProject(session, { appVersion, savedAt }) {
  if (typeof appVersion !== 'string' || appVersion === '') throw new ModelError('appVersion is required');
  if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) {
    throw new ModelError('savedAt must be an ISO date string');
  }
  const doc = session.document;
  const { format, formatVersion, assets: allAssets, ...rest } = doc;
  const document = { ...rest, modifiedAt: savedAt };
  const keep = session.assetHashesInUse();
  const assets = {};
  const standIns = {};
  for (const hash of Object.keys(allAssets).sort()) {
    if (!keep.has(hash)) continue;
    assets[hash] = { mimeType: allAssets[hash].mimeType };
    standIns[hash] = { mimeType: allAssets[hash].mimeType, data: '' };
  }
  // Never write a project we couldn't open again. The image data was checked
  // when it was added, so empty stand-ins keep this check cheap.
  validateDocument({ format, formatVersion, ...document, assets: standIns });
  const file = { format: PROJECT_FORMAT, formatVersion: FORMAT_VERSION, appVersion, savedAt, document, assets };
  return { text: `${JSON.stringify(file, null, 2)}\n`, assetHashes: Object.keys(assets) };
}

// Image bytes for a hash, as stored on disk (for writing the image files).
export function assetBytes(doc, hash) {
  const asset = doc.assets[hash];
  if (!asset) throw new ModelError(`No asset ${hash.slice(0, 12)}… in the document`);
  return base64ToBytes(asset.data);
}

// project.json text + its image files ({ hash: Uint8Array }) -> the same
// result as parseDocumentFile, with every .acet check (hashes included).
// Throws FileFormatError; never returns partial data.
export async function parseProjectFile(text, images = {}, { name } = {}) {
  const file = parseJsonText(text);
  if (!isPlainObject(file) || file.format !== PROJECT_FORMAT) {
    throw new FileFormatError("This isn't an Acetate project.", `Missing format: "${PROJECT_FORMAT}"`, 'foreign');
  }
  if (!isPlainObject(file.assets)) throw damaged('"assets" must be an object');
  const assets = {};
  for (const [hash, entry] of Object.entries(file.assets)) {
    const bytes = images[hash];
    if (!(bytes instanceof Uint8Array)) throw damaged(`Image file ${hash.slice(0, 12)}… is missing`);
    assets[hash] = { mimeType: entry?.mimeType, data: bytesToBase64(bytes) };
  }
  return parseFileObject({ ...file, format: FORMAT, assets }, { name });
}
