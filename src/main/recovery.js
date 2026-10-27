'use strict';

// Recovery snapshots in <userData>/Recovery: the fallback for when autosave
// can't write to the library (drive locked, full, unreachable). The page
// writes one when a save fails and deletes it once a save succeeds again, so
// any snapshot found at launch is work that never reached the library.
//
// Snapshot: { recoveryVersion: 2, writtenAt, projectId, projectName, file }
// where `file` is the whole .acet document (images included). Version 1
// (from before the library) had originalPath/fileName instead; it's still
// read, and restores as a new project.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeFileAtomic, cleanupStaleTempFiles } = require('./file-io');

const RECOVERY_VERSION = 2;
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
  write(id, { projectId = null, projectName = null, content }) {
    const file = this.#fileFor(id);
    if (typeof content !== 'string' || content.trim() === '') throw new Error('Snapshot content is empty');
    const text = `{"recoveryVersion":${RECOVERY_VERSION},"writtenAt":${JSON.stringify(this.#now().toISOString())},`
      + `"projectId":${JSON.stringify(projectId)},"projectName":${JSON.stringify(projectName)},`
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

  // -> { writtenAt, projectId, projectName, file } from either version.
  async #readWrapper(id) {
    const w = JSON.parse(await this.#fsImpl.readFile(this.#fileFor(id), 'utf8'));
    if (![1, RECOVERY_VERSION].includes(w?.recoveryVersion) || typeof w.writtenAt !== 'string'
        || w.file === null || typeof w.file !== 'object') {
      throw new Error('Not a valid recovery snapshot');
    }
    if (w.recoveryVersion === 1) {
      const name = typeof w.fileName === 'string' ? w.fileName.replace(/\.acet$/i, '') : null;
      return { writtenAt: w.writtenAt, projectId: null, projectName: name, file: w.file };
    }
    return {
      writtenAt: w.writtenAt,
      projectId: ID_PATTERN.test(w.projectId ?? '') ? w.projectId : null,
      projectName: typeof w.projectName === 'string' ? w.projectName : null,
      file: w.file,
    };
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
        const { writtenAt, projectId, projectName } = await this.#readWrapper(id);
        snapshots.push({ id, writtenAt, projectId, projectName });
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

  // -> { id, writtenAt, projectId, projectName, content } with content as .acet text.
  async read(id) {
    const { file, ...rest } = await this.#readWrapper(id);
    return { id, ...rest, content: JSON.stringify(file) };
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
