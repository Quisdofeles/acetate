// Embedded assets (images). Each is stored once, keyed by the SHA-256 hash of
// its bytes, as { mimeType, data } with data in base64. Uses only Web APIs
// (crypto.subtle, btoa/atob) that exist in both the renderer and Node.

import { ModelError } from './errors.js';

export const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/;

export async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let binary = '';
  // Chunked so big images don't overflow the argument limit of fromCharCode.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Builds an asset from raw image bytes. Add it with session.addAsset(hash, asset);
// adding the same image again is a no-op, so each image is stored once.
export async function createAsset(bytes, mimeType) {
  if (!(bytes instanceof Uint8Array)) throw new ModelError('Asset bytes must be a Uint8Array');
  if (typeof mimeType !== 'string' || !IMAGE_MIME.test(mimeType)) {
    throw new ModelError(`"${mimeType}" is not an image MIME type`);
  }
  return { hash: await sha256Hex(bytes), asset: { mimeType, data: bytesToBase64(bytes) } };
}

// Every assetHash referenced anywhere inside `value` (nodes, pages, change
// records...). Scans generically so new record shapes are covered for free.
export function findAssetHashes(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) findAssetHashes(item, found);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'assetHash' && typeof item === 'string') found.add(item);
      else findAssetHashes(item, found);
    }
  }
  return found;
}
