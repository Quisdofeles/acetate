// Validation for nodes, pages and whole documents. Anything that would not
// survive JSON (NaN, Infinity, functions, class instances) is rejected here,
// so a valid document is always safe to save.

import { ModelError } from './errors.js';
import { PAINT_TYPES } from './paint.js';
import { IMAGE_MIME } from './assets.js';
import {
  FORMAT, FORMAT_VERSION, BLEND_MODES, STROKE_ALIGNS, TEXT_ALIGNS, IMAGE_FITS,
  isNodeType, keysForType,
} from './schema.js';

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Each rule returns an error message, or null when the value is fine.
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? null : 'must be a finite number');
const nonNegative = (v) => finite(v) ?? (v < 0 ? 'must not be negative' : null);
const positive = (v) => finite(v) ?? (v <= 0 ? 'must be greater than 0' : null);
const unit = (v) => finite(v) ?? (v < 0 || v > 1 ? 'must be between 0 and 1' : null);
const bool = (v) => (typeof v === 'boolean' ? null : 'must be true or false');
const string = (v) => (typeof v === 'string' ? null : 'must be a string');
const nonEmptyString = (v) => string(v) ?? (v.length === 0 ? 'must not be empty' : null);
const oneOf = (list) => (v) => (list.includes(v) ? null : `must be one of: ${list.join(', ')}`);
const arrayOf = (rule) => (v) => {
  if (!Array.isArray(v)) return 'must be an array';
  for (let i = 0; i < v.length; i++) {
    const err = rule(v[i]);
    if (err) return `[${i}] ${err}`;
  }
  return null;
};

const SHA256_HEX = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function isSha256Hex(value) {
  return typeof value === 'string' && SHA256_HEX.test(value);
}

function assetError(a) {
  if (!isPlainObject(a)) return 'must be an object { mimeType, data }';
  return objectError(a, {
    mimeType: (v) => (typeof v === 'string' && IMAGE_MIME.test(v) ? null : 'must be an image MIME type like "image/png"'),
    data: (v) => (typeof v === 'string' && v.length % 4 === 0 && BASE64.test(v) ? null : 'must be base64 data'),
  });
}

export function validateAsset(hash, asset) {
  if (!isSha256Hex(hash)) throw new ModelError(`Asset key "${hash}" is not a SHA-256 hex string`);
  const err = assetError(asset);
  if (err) fail(`Asset ${hash.slice(0, 12)}…`, err);
}

function colorError(c) {
  if (!isPlainObject(c)) return 'must be an object { r, g, b, a }';
  for (const ch of ['r', 'g', 'b', 'a']) {
    const err = unit(c[ch]);
    if (err) return `.${ch} ${err}`;
  }
  return null;
}

// Keyed by paint type so gradients and image fills slot in as new entries.
const PAINT_RULES = {
  solid: { color: colorError, opacity: unit, visible: bool },
};

function paintError(p) {
  if (!isPlainObject(p)) return 'must be a paint object';
  if (!PAINT_TYPES.includes(p.type)) return `has unknown paint type "${p.type}"`;
  return objectError(p, { type: string, ...PAINT_RULES[p.type] });
}

function effectError(e) {
  // No effects exist yet. Accept any plain, JSON-safe object with a type so
  // future effect kinds don't need a model change to be stored.
  if (!isPlainObject(e)) return 'must be an effect object';
  if (typeof e.type !== 'string' || e.type === '') return 'must have a non-empty string "type"';
  return jsonSafeError(e);
}

function jsonSafeError(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') return finite(value);
  if (Array.isArray(value)) return arrayOf(jsonSafeError)(value);
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const err = jsonSafeError(v);
      if (err) return `.${k} ${err}`;
    }
    return null;
  }
  return 'must be plain JSON data';
}

// Checks an object has exactly the keys in `rules` and each passes.
function objectError(obj, rules) {
  for (const key of Object.keys(obj)) {
    if (!Object.hasOwn(rules, key)) return `has unknown property "${key}"`;
  }
  for (const [key, rule] of Object.entries(rules)) {
    if (!Object.hasOwn(obj, key)) return `is missing "${key}"`;
    const err = rule(obj[key]);
    if (err) return `.${key} ${err}`;
  }
  return null;
}

const PROP_RULES = {
  id: nonEmptyString,
  type: string,
  name: string,
  x: finite,
  y: finite,
  width: nonNegative,
  height: nonNegative,
  rotation: finite,
  opacity: unit,
  visible: bool,
  locked: bool,
  blendMode: oneOf(BLEND_MODES),
  effects: arrayOf(effectError),
  children: (v) => (Array.isArray(v) ? null : 'must be an array'), // contents checked recursively
  clipContent: bool,
  fills: arrayOf(paintError),
  strokes: arrayOf(paintError),
  strokeWidth: nonNegative,
  strokeAlign: oneOf(STROKE_ALIGNS),
  cornerRadius: nonNegative,
  layout: (v) => (v === null ? null : isPlainObject(v) ? jsonSafeError(v) : 'must be null or an object'),
  characters: string,
  fontFamily: nonEmptyString,
  fontSize: positive,
  fontWeight: (v) => finite(v) ?? (v < 1 || v > 1000 ? 'must be between 1 and 1000' : null),
  lineHeight: positive,
  letterSpacing: finite,
  textAlign: oneOf(TEXT_ALIGNS),
  assetHash: (v) => (v === null || (typeof v === 'string' && SHA256_HEX.test(v))
    ? null : 'must be null or a lowercase SHA-256 hex string'),
  fit: oneOf(IMAGE_FITS),
  paths: arrayOf(string),
};

// Properties that can't be changed with an update: identity is fixed, and
// children change only through add/remove/move so the tree stays consistent.
const NOT_UPDATABLE = new Set(['id', 'type', 'children']);

function fail(where, message) {
  throw new ModelError(`${where} ${message}`);
}

function requireKnownType(type) {
  if (!isNodeType(type)) throw new ModelError(`Unknown node type "${type}"`);
}

// Validates a partial set of properties for an update to a node of `type`.
export function validateUpdate(type, props) {
  requireKnownType(type);
  if (!isPlainObject(props)) throw new ModelError('Update must be a plain object');
  const allowed = new Set(keysForType(type));
  for (const [key, value] of Object.entries(props)) {
    if (NOT_UPDATABLE.has(key)) {
      fail(`"${key}"`, key === 'children'
        ? 'cannot be updated directly; use addNode, removeNode or moveNode'
        : 'cannot be changed');
    }
    if (!allowed.has(key)) fail(`"${key}"`, `is not a property of ${type} nodes`);
    const err = PROP_RULES[key](value);
    if (err) fail(`${type}.${key}`, err);
  }
}

// Validates a complete node and all its descendants. `seenIds` collects ids
// across calls so a whole document can be checked for duplicates.
export function validateNode(node, seenIds = new Set()) {
  if (!isPlainObject(node)) throw new ModelError('Node must be a plain object');
  requireKnownType(node.type);
  const where = `${node.type} "${node.id}"`;
  const rules = Object.fromEntries(keysForType(node.type).map((k) => [k, PROP_RULES[k]]));
  const err = objectError(node, rules);
  if (err) fail(where, err);
  if (seenIds.has(node.id)) fail(where, 'has a duplicate id');
  seenIds.add(node.id);
  if (node.children) {
    for (const child of node.children) validateNode(child, seenIds);
  }
}

export function validatePage(page, seenIds = new Set()) {
  if (!isPlainObject(page)) throw new ModelError('Page must be a plain object');
  const err = objectError(page, { id: nonEmptyString, name: string, children: PROP_RULES.children });
  if (err) fail(`Page "${page.id}"`, err);
  if (seenIds.has(page.id)) fail(`Page "${page.id}"`, 'has a duplicate id');
  seenIds.add(page.id);
  for (const child of page.children) validateNode(child, seenIds);
}

const isoDate = (v) => string(v) ?? (Number.isNaN(Date.parse(v)) ? 'must be an ISO date string' : null);

export function validateDocument(doc) {
  if (!isPlainObject(doc)) throw new ModelError('Document must be a plain object');
  if (doc.format !== FORMAT) fail('Document', `format must be "${FORMAT}"`);
  if (doc.formatVersion !== FORMAT_VERSION) fail('Document', `formatVersion must be ${FORMAT_VERSION}`);
  const err = objectError(doc, {
    format: string,
    formatVersion: finite,
    id: nonEmptyString,
    name: string,
    createdAt: isoDate,
    modifiedAt: isoDate,
    pages: (v) => (Array.isArray(v) && v.length > 0 ? null : 'must be an array with at least one page'),
    assets: (v) => (isPlainObject(v) ? null : 'must be an object'),
    styles: (v) => (isPlainObject(v) ? jsonSafeError(v) : 'must be an object'),
  });
  if (err) fail('Document', err);
  for (const [hash, asset] of Object.entries(doc.assets)) validateAsset(hash, asset);
  const seenIds = new Set([doc.id]);
  for (const page of doc.pages) validatePage(page, seenIds);
}
