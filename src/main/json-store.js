'use strict';

// A small versioned JSON file in the app data folder (settings, recent files,
// app state). Loading never throws over bad content: a corrupt file is kept
// as a backup copy and the store falls back to defaults. Writes go through
// writeFileAtomic and are queued so they land in order.

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeFileAtomic } = require('./file-io');

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

class JsonStore {
  #filePath;
  #versionKey;
  #version;
  #migrations;
  #normalize;
  #fsImpl;
  #now;
  #queue = Promise.resolve();
  data = null;

  // normalize(raw | null) must return complete, valid data (defaults filled in).
  // migrations[n](raw) upgrades raw data from version n to n + 1.
  constructor({ filePath, versionKey, version, normalize, migrations = {}, fsImpl = fs, now = () => new Date() }) {
    this.#filePath = filePath;
    this.#versionKey = versionKey;
    this.#version = version;
    this.#normalize = normalize;
    this.#migrations = migrations;
    this.#fsImpl = fsImpl;
    this.#now = now;
  }

  get filePath() { return this.#filePath; }

  // -> { status: 'ok' | 'missing' | 'corrupt' | 'unreadable' | 'newer', backupPath? }
  async load() {
    const name = path.basename(this.#filePath);
    let text;
    try {
      text = await this.#fsImpl.readFile(this.#filePath, 'utf8');
    } catch (err) {
      this.data = this.#normalize(null);
      if (err.code === 'ENOENT') {
        await this.save().catch((e) => console.warn(`Couldn't create ${name}:`, e.message));
        return { status: 'missing' };
      }
      // Locked or unreadable: run on defaults this time, but don't overwrite it.
      console.warn(`Couldn't read ${name}, using defaults:`, err.message);
      return { status: 'unreadable' };
    }

    let raw;
    try {
      raw = JSON.parse(text.replace(/^﻿/, ''));
      if (!isPlainObject(raw)) throw new Error('Top level is not an object');
    } catch (err) {
      const backupPath = await this.#backupCorrupt();
      console.warn(`${name} was corrupt (${err.message}); backed up as ${backupPath ? path.basename(backupPath) : '(backup failed)'} and reset to defaults.`);
      this.data = this.#normalize(null);
      await this.save().catch((e) => console.warn(`Couldn't rewrite ${name}:`, e.message));
      return { status: 'corrupt', backupPath };
    }

    const fileVersion = Number.isInteger(raw[this.#versionKey]) ? raw[this.#versionKey] : 1;
    if (fileVersion > this.#version) {
      // From a newer Acetate: use what we understand, and don't write it back
      // (that would throw away the newer fields) unless something changes.
      this.data = this.#normalize(raw);
      return { status: 'newer' };
    }
    let migrated = raw;
    for (let v = fileVersion; v < this.#version; v++) {
      migrated = this.#migrations[v] ? this.#migrations[v](migrated) : migrated;
    }
    this.data = this.#normalize(migrated);
    // Rewrite only if something was filled in, dropped or migrated.
    if (this.#serialize() !== `${JSON.stringify(raw, null, 2)}\n`) {
      await this.save().catch((e) => console.warn(`Couldn't update ${name}:`, e.message));
    }
    return { status: 'ok' };
  }

  // Writes the current data. Each call snapshots the data when it's made.
  #serialize() {
    return `${JSON.stringify({ [this.#versionKey]: this.#version, ...this.data }, null, 2)}\n`;
  }

  save() {
    const text = this.#serialize();
    const run = this.#queue.then(async () => {
      await this.#fsImpl.mkdir(path.dirname(this.#filePath), { recursive: true });
      await writeFileAtomic(this.#filePath, text, { fsImpl: this.#fsImpl });
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  // Resolves once every queued write has finished (used before quitting).
  flush() {
    return this.#queue;
  }

  async #backupCorrupt() {
    const { dir, name, ext } = path.parse(this.#filePath);
    const stamp = this.#now().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(dir, `${name}.corrupt-${stamp}${ext}`);
    try {
      await this.#fsImpl.rename(this.#filePath, backupPath);
      return backupPath;
    } catch {
      return null;
    }
  }
}

module.exports = { JsonStore, isPlainObject };
