'use strict';

// Reading and safely writing project files. Plain Node (no Electron) so it
// can be tested on its own.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

// 'retry' { fileName, code, attempt, delayMs }: a write hit a lock and will retry.
// main.js logs these; this module stays free of logging concerns.
const fileIoEvents = new EventEmitter();

// Errors Windows gives when another process (Google Drive syncing, antivirus,
// search indexer) briefly has the file open.
const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

const DEFAULT_RETRIES = 6;
const DEFAULT_RETRY_DELAY_MS = 150; // grows linearly: 150, 300, 450... (~3s total)

// Temp files are named `.<target name>.<12 hex chars>.acetate-tmp`. Cleanup
// only ever deletes names matching this exact pattern.
const TEMP_SUFFIX = '.acetate-tmp';
const TEMP_FILE_PATTERN = /^\..+\.[0-9a-f]{12}\.acetate-tmp$/;
const STALE_TEMP_AGE_MS = 60 * 60 * 1000;

function tempPathFor(targetPath) {
  const name = `.${path.basename(targetPath)}.${crypto.randomBytes(6).toString('hex')}${TEMP_SUFFIX}`;
  return path.join(path.dirname(targetPath), name);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FileIoError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'FileIoError';
    this.code = cause?.code ?? null;
    this.cause = cause;
  }
}

function friendlyError(err, filePath, action) {
  const name = path.basename(filePath);
  switch (err.code) {
    case 'EBUSY':
    case 'EPERM':
    case 'EACCES':
      return new FileIoError(
        `"${name}" is locked or read-only. Another program may be using it (Google Drive does this briefly while syncing). Wait a moment and try again.`,
        err,
      );
    case 'ENOENT':
      return new FileIoError(action === 'read'
        ? `"${name}" couldn't be found. It may have been moved or deleted.`
        : `The folder for "${name}" no longer exists.`, err);
    case 'ENOSPC':
      return new FileIoError(`There isn't enough disk space to save "${name}".`, err);
    default:
      return new FileIoError(`Couldn't ${action} "${name}": ${err.message}`, err);
  }
}

async function removeQuietly(fsImpl, filePath) {
  try {
    await fsImpl.unlink(filePath);
  } catch {
    // Already gone, or locked; nothing more useful to do.
  }
}

// Writes `content` to `targetPath` so the target is never left half-written:
//   1. write everything to a temp file in the same folder and flush it to disk
//   2. rename the temp file over the target (an atomic replace on the same drive)
// If the rename hits a lock, it retries with a growing wait before giving up.
// On failure the temp file is removed and the original file is untouched.
// `fsImpl` lets tests inject failures.
async function writeFileAtomic(targetPath, content, {
  retries = DEFAULT_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  fsImpl = fs,
} = {}) {
  const tempPath = tempPathFor(targetPath);

  let handle;
  try {
    handle = await fsImpl.open(tempPath, 'wx');
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await removeQuietly(fsImpl, tempPath);
    throw friendlyError(err, targetPath, 'save');
  }

  for (let attempt = 0; ; attempt++) {
    try {
      await fsImpl.rename(tempPath, targetPath);
      return;
    } catch (err) {
      if (LOCK_CODES.has(err.code) && attempt < retries) {
        const delayMs = retryDelayMs * (attempt + 1);
        fileIoEvents.emit('retry', { fileName: path.basename(targetPath), code: err.code, attempt: attempt + 1, delayMs });
        await sleep(delayMs);
        continue;
      }
      await removeQuietly(fsImpl, tempPath);
      throw friendlyError(err, targetPath, 'save');
    }
  }
}

async function readTextFile(filePath, { fsImpl = fs } = {}) {
  try {
    return await fsImpl.readFile(filePath, 'utf8');
  } catch (err) {
    throw friendlyError(err, filePath, 'read');
  }
}

// Deletes Acetate temp files in `dir` (not subfolders) older than an hour:
// leftovers from a crash mid-save. Anything not matching TEMP_FILE_PATTERN
// exactly is never touched. Never throws; returns the names it deleted.
async function cleanupStaleTempFiles(dir, { olderThanMs = STALE_TEMP_AGE_MS, now = Date.now(), fsImpl = fs } = {}) {
  const deleted = [];
  let names;
  try {
    names = await fsImpl.readdir(dir);
  } catch {
    return deleted;
  }
  for (const name of names) {
    if (!TEMP_FILE_PATTERN.test(name)) continue;
    const filePath = path.join(dir, name);
    try {
      const stat = await fsImpl.stat(filePath);
      if (!stat.isFile() || now - stat.mtimeMs < olderThanMs) continue;
      await fsImpl.unlink(filePath);
      deleted.push(name);
    } catch {
      // Locked or vanished: try again next time.
    }
  }
  return deleted;
}

async function fileExists(filePath, { fsImpl = fs } = {}) {
  try {
    return (await fsImpl.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

module.exports = {
  writeFileAtomic, readTextFile, cleanupStaleTempFiles, fileExists, fileIoEvents, FileIoError, LOCK_CODES, TEMP_FILE_PATTERN,
};
