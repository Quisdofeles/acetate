'use strict';

// Crash-recovery snapshots in <userData>/Recovery. NOT autosave: the user's
// .acet file is never touched. Each open document with unsaved changes has
// one snapshot, <id>.json, removed when it's saved, discarded or closed
// cleanly. So any snapshot found at launch means Acetate didn't close properly.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeFileAtomic, cleanupStaleTempFiles } = require('./file-io');

const RECOVERY_VERSION = 1;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SNAPSHOT_PATTERN = /^([0-9a-f-]{36})\.json$/;

class RecoveryStore {
  #dir;
  #fsImpl;
  #now;
  #queues = new Map(); // id -> promise chain, so writes/removes for one id stay in order

  constructor({ dir, fsImpl = fs, now = () => new Date() }) {
    this.#dir = dir;
    this.#fsImpl = fsImpl;
    this.#now = now;
  }

  get dir() { return this.#dir; }

  newId() {
    return crypto.randomUUID();
  }

  #fileFor(id) {
    // Ids become file names, so only accept the exact UUID shape.
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid recovery id "${id}"`);
    return path.join(this.#dir, `${id}.json`);
  }

  #enqueue(id, task) {
    const run = (this.#queues.get(id) ?? Promise.resolve()).then(task);
    const settled = run.catch(() => {});
    this.#queues.set(id, settled);
    settled.then(() => { if (this.#queues.get(id) === settled) this.#queues.delete(id); });
    return run;
  }

  // `content` is .acet file text. It's embedded as-is (it's already JSON), so
  // a big document isn't parsed and re-encoded in the main process.
  write(id, { originalPath = null, fileName = null, content }) {
    const file = this.#fileFor(id);
    if (typeof content !== 'string' || content.trim() === '') throw new Error('Snapshot content is empty');
    const text = `{"recoveryVersion":${RECOVERY_VERSION},"writtenAt":${JSON.stringify(this.#now().toISOString())},`
      + `"originalPath":${JSON.stringify(originalPath)},"fileName":${JSON.stringify(fileName)},`
      + `"file":${content.trim()}}\n`;
    return this.#enqueue(id, async () => {
      await this.#fsImpl.mkdir(this.#dir, { recursive: true });
      await writeFileAtomic(file, text, { fsImpl: this.#fsImpl });
    });
  }

  // Resolves true if a snapshot was there to delete.
  remove(id) {
    const file = this.#fileFor(id);
    return this.#enqueue(id, async () => {
      try {
        await this.#fsImpl.unlink(file);
        return true;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        return false;
      }
    });
  }

  async #readWrapper(id) {
    const wrapper = JSON.parse(await this.#fsImpl.readFile(this.#fileFor(id), 'utf8'));
    if (wrapper?.recoveryVersion !== RECOVERY_VERSION || typeof wrapper.writtenAt !== 'string'
        || wrapper.file === null || typeof wrapper.file !== 'object') {
      throw new Error('Not a valid recovery snapshot');
    }
    return wrapper;
  }

  // Every readable snapshot, newest first. Unreadable ones are renamed to
  // <id>.corrupt-<time>.json so they stop being offered but aren't destroyed.
  async list() {
    let names;
    try {
      names = await this.#fsImpl.readdir(this.#dir);
    } catch {
      return [];
    }
    const snapshots = [];
    for (const name of names) {
      const id = SNAPSHOT_PATTERN.exec(name)?.[1];
      if (!id || !ID_PATTERN.test(id)) continue;
      try {
        const w = await this.#readWrapper(id);
        snapshots.push({
          id,
          writtenAt: w.writtenAt,
          originalPath: typeof w.originalPath === 'string' ? w.originalPath : null,
          fileName: typeof w.fileName === 'string' ? w.fileName : null,
        });
      } catch (err) {
        // JSON errors quote the text they choke on, which here is document
        // content, so it's never logged.
        const reason = err instanceof SyntaxError ? 'not valid JSON' : err.message;
        console.warn(`Recovery snapshot ${name} is unreadable (${reason}); setting it aside.`);
        const stamp = this.#now().toISOString().replace(/[:.]/g, '-');
        await this.#fsImpl.rename(path.join(this.#dir, name), path.join(this.#dir, `${id}.corrupt-${stamp}.json`))
          .catch(() => {});
      }
    }
    return snapshots.sort((a, b) => b.writtenAt.localeCompare(a.writtenAt));
  }

  // -> { id, writtenAt, originalPath, fileName, content } with content as .acet text.
  async read(id) {
    const w = await this.#readWrapper(id);
    return {
      id,
      writtenAt: w.writtenAt,
      originalPath: typeof w.originalPath === 'string' ? w.originalPath : null,
      fileName: typeof w.fileName === 'string' ? w.fileName : null,
      content: JSON.stringify(w.file),
    };
  }

  async removeAll() {
    for (const { id } of await this.list()) await this.remove(id);
  }

  cleanupTempFiles() {
    return cleanupStaleTempFiles(this.#dir, { fsImpl: this.#fsImpl });
  }

  async flush() {
    await Promise.all([...this.#queues.values()]);
  }
}

module.exports = { RecoveryStore, RECOVERY_VERSION };
