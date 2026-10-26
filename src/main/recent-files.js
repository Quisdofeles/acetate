'use strict';

// Recently opened/saved files, stored in <userData>/recent-files.json.
// Paths stay in the main process; the page sees ids and display info only.
// Missing files are never removed automatically, only flagged.

const crypto = require('node:crypto');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { JsonStore, isPlainObject } = require('./json-store');
const { fileExists } = require('./file-io');
const { samePath } = require('./paths');

const RECENT_VERSION = 1;

function normalizeRecent(raw) {
  const entries = [];
  const list = isPlainObject(raw) && Array.isArray(raw.entries) ? raw.entries : [];
  for (const e of list) {
    if (!isPlainObject(e) || typeof e.path !== 'string' || e.path === '') continue;
    if (entries.some((x) => samePath(x.path, e.path))) continue;
    entries.push({
      id: typeof e.id === 'string' && e.id ? e.id : crypto.randomUUID(),
      path: e.path,
      name: typeof e.name === 'string' && e.name ? e.name : path.basename(e.path),
      lastOpenedAt: typeof e.lastOpenedAt === 'string' ? e.lastOpenedAt : new Date(0).toISOString(),
    });
  }
  return { entries };
}

class RecentFiles extends EventEmitter {
  #store;
  #limit;
  #now;
  #fsImpl;

  constructor({ dir, limit = 15, fsImpl, now = () => new Date() }) {
    super();
    this.#limit = limit;
    this.#now = now;
    this.#fsImpl = fsImpl;
    this.#store = new JsonStore({
      filePath: path.join(dir, 'recent-files.json'),
      versionKey: 'recentVersion',
      version: RECENT_VERSION,
      normalize: normalizeRecent,
      fsImpl,
      now,
    });
  }

  async load() {
    const result = await this.#store.load();
    if (this.#trim()) await this.#store.save();
    return result;
  }

  get #entries() { return this.#store.data.entries; }

  // Newest first. Copies, so callers can't change the stored list.
  list() {
    return this.#entries.map((e) => ({ ...e }));
  }

  get(id) {
    const entry = this.#entries.find((e) => e.id === id);
    return entry ? { ...entry } : null;
  }

  // Same list plus `missing: true` for files that can't be found right now.
  async listWithStatus() {
    return Promise.all(this.list().map(async (e) => ({
      ...e, missing: !(await fileExists(e.path, { fsImpl: this.#fsImpl })),
    })));
  }

  // Moves (or adds) a file to the top. Keeps the same id for a file already listed.
  async add(filePath) {
    const existing = this.#entries.find((e) => samePath(e.path, filePath));
    const entry = {
      id: existing?.id ?? crypto.randomUUID(),
      path: filePath,
      name: path.basename(filePath),
      lastOpenedAt: this.#now().toISOString(),
    };
    this.#store.data.entries = [entry, ...this.#entries.filter((e) => e !== existing)];
    this.#trim();
    return this.#changed();
  }

  async remove(id) {
    this.#store.data.entries = this.#entries.filter((e) => e.id !== id);
    return this.#changed();
  }

  async clear() {
    this.#store.data.entries = [];
    return this.#changed();
  }

  async setLimit(limit) {
    this.#limit = limit;
    if (this.#trim()) await this.#changed();
  }

  flush() {
    return this.#store.flush();
  }

  #trim() {
    if (this.#entries.length <= this.#limit) return false;
    this.#store.data.entries = this.#entries.slice(0, this.#limit);
    return true;
  }

  async #changed() {
    this.emit('change');
    await this.#store.save();
  }
}

module.exports = { RecentFiles, normalizeRecent };
