// The .acet file format: turning a document into file text and back.
// Pure logic. Reading and writing the actual file happens in the main process.
//
// File layout (pretty-printed UTF-8 JSON, 2-space indent):
//   { format: "acetate", formatVersion, appVersion, savedAt, document, assets }
// `document` is the in-memory document minus format/formatVersion/assets, which
// live at the top level instead. `assets` holds only the images still needed.

import { ModelError } from './errors.js';
import { base64ToBytes, findAssetHashes, sha256Hex } from './assets.js';
import { walkDocument } from './query.js';
import { FORMAT, FORMAT_VERSION } from './schema.js';
import { isPlainObject, validateDocument } from './validate.js';

export const FILE_EXTENSION = '.acet';

// `message` is written for the person opening the file; `detail` is the
// technical reason, for a secondary line or the console. `kind` says what went
// wrong, so the app can react: 'damaged' | 'foreign' (not Acetate's) | 'newer'.
export class FileFormatError extends Error {
  constructor(message, detail = null, kind = 'damaged') {
    super(message);
    this.name = 'FileFormatError';
    this.detail = detail;
    this.kind = kind;
  }
}

const DAMAGED = "This file is damaged and can't be opened.";
export const damaged = (detail) => new FileFormatError(DAMAGED, detail, 'damaged');

// MIGRATIONS[n] takes a parsed file at formatVersion n and returns it at n + 1.
// Add an entry here whenever FORMAT_VERSION goes up; never edit old entries.
const MIGRATIONS = {};

function migrate(file) {
  let current = file;
  while (current.formatVersion < FORMAT_VERSION) {
    const step = MIGRATIONS[current.formatVersion];
    if (!step) throw damaged(`No upgrade path from format version ${current.formatVersion}`);
    current = { ...step(current), formatVersion: current.formatVersion + 1 };
  }
  return current;
}

// Turns a document into .acet file text. `keepAssets` is the set of asset
// hashes to write (default: those the document uses); everything else in
// doc.assets is left out. `savedAt` becomes the document's modifiedAt in the
// file, and `name` (default doc.name) its name.
export function serializeDocument(doc, { appVersion, savedAt, name = doc.name, keepAssets } = {}) {
  if (typeof appVersion !== 'string' || appVersion === '') throw new ModelError('appVersion is required');
  if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) {
    throw new ModelError('savedAt must be an ISO date string');
  }
  const { format, formatVersion, assets, ...rest } = doc;
  const document = { ...rest, name, modifiedAt: savedAt };
  const keep = new Set(keepAssets ?? findAssetHashes(doc.pages));
  const keptAssets = {};
  for (const hash of Object.keys(assets).sort()) {
    if (keep.has(hash)) keptAssets[hash] = assets[hash];
  }
  // Never write a file we couldn't open again.
  validateDocument({ format, formatVersion, ...document, assets: keptAssets });
  const file = { format: FORMAT, formatVersion: FORMAT_VERSION, appVersion, savedAt, document, assets: keptAssets };
  return `${JSON.stringify(file, null, 2)}\n`;
}

// Serializes a session's document, keeping every asset the undo history could
// still bring back, not just the ones in use right now.
export function serializeSession(session, options) {
  return serializeDocument(session.document, { ...options, keepAssets: session.assetHashesInUse() });
}

const TOP_LEVEL_KEYS = ['format', 'formatVersion', 'appVersion', 'savedAt', 'document', 'assets'];

// JSON text -> parsed value, as a FileFormatError if it isn't JSON.
export function parseJsonText(text) {
  if (typeof text !== 'string') throw damaged('File contents are not text');
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw damaged(`Not valid JSON (${err.message})`);
  }
}

// Throws unless formatVersion is one this Acetate can read.
export function checkFormatVersion(version) {
  if (!Number.isInteger(version) || version < 1) throw damaged('formatVersion is missing or invalid');
  if (version > FORMAT_VERSION) {
    throw new FileFormatError(
      'This file was made with a newer version of Acetate. Update Acetate to open it.',
      `File format version ${version}; this version of Acetate reads up to ${FORMAT_VERSION}.`,
      'newer',
    );
  }
}

// Parses .acet file text into a validated document. Throws FileFormatError
// with a readable message for anything wrong; never returns partial data.
// `name` overrides the stored document name (import uses the filename).
export async function parseDocumentFile(text, { name } = {}) {
  const file = parseJsonText(text);
  if (!isPlainObject(file) || file.format !== FORMAT) {
    throw new FileFormatError("This isn't an Acetate file.", 'Missing format: "acetate"', 'foreign');
  }
  return parseFileObject(file, { name });
}

// The checks shared by .acet files and library projects, on an already
// parsed .acet-shaped object (assets with base64 data).
export async function parseFileObject(file, { name } = {}) {
  const version = file.formatVersion;
  checkFormatVersion(version);
  const migratedFrom = version < FORMAT_VERSION ? version : null;
  file = migrate(file);

  for (const key of TOP_LEVEL_KEYS) {
    if (!Object.hasOwn(file, key)) throw damaged(`Missing "${key}"`);
  }
  for (const key of Object.keys(file)) {
    if (!TOP_LEVEL_KEYS.includes(key)) throw damaged(`Unknown top-level field "${key}"`);
  }
  if (typeof file.appVersion !== 'string') throw damaged('appVersion must be a string');
  if (typeof file.savedAt !== 'string' || Number.isNaN(Date.parse(file.savedAt))) {
    throw damaged('savedAt must be an ISO date string');
  }
  if (!isPlainObject(file.document)) throw damaged('"document" must be an object');
  if (!isPlainObject(file.assets)) throw damaged('"assets" must be an object');
  for (const key of ['format', 'formatVersion', 'assets']) {
    if (Object.hasOwn(file.document, key)) throw damaged(`"document" must not contain "${key}"`);
  }

  const doc = { format: FORMAT, formatVersion: FORMAT_VERSION, ...file.document, assets: file.assets };
  if (name !== undefined) doc.name = name;
  try {
    validateDocument(doc);
  } catch (err) {
    if (err instanceof ModelError) throw damaged(err.message);
    throw err;
  }
  for (const { node } of walkDocument(doc)) {
    if (node.assetHash && !Object.hasOwn(doc.assets, node.assetHash)) {
      throw damaged(`Image "${node.name}" refers to an embedded image that's missing from the file`);
    }
  }
  for (const [hash, asset] of Object.entries(doc.assets)) {
    if (await sha256Hex(base64ToBytes(asset.data)) !== hash) {
      throw damaged(`Embedded image ${hash.slice(0, 12)}… doesn't match its hash`);
    }
  }
  return { document: doc, appVersion: file.appVersion, savedAt: file.savedAt, migratedFrom };
}
