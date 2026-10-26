'use strict';

// App settings, stored in <userData>/settings.json. Read and changed only in
// the main process; the page reads them and requests changes over IPC.

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { JsonStore, isPlainObject } = require('./json-store');

const SETTINGS_VERSION = 1;

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system', // 'system' | 'light' | 'dark'
  reduceMotion: 'system', // 'system' | 'on' | 'off'
  dotGridReactions: true,
  recoveryIntervalSeconds: 30,
  recentFilesLimit: 15,
  startupBehavior: 'restoreSession', // 'restoreSession' | 'launcher'
});

const oneOf = (...values) => (v) => values.includes(v);
const intBetween = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;

const RULES = {
  theme: oneOf('system', 'light', 'dark'),
  reduceMotion: oneOf('system', 'on', 'off'),
  dotGridReactions: (v) => typeof v === 'boolean',
  recoveryIntervalSeconds: intBetween(5, 3600),
  recentFilesLimit: intBetween(0, 50),
  startupBehavior: oneOf('restoreSession', 'launcher'),
};

// MIGRATIONS[n](raw) upgrades settings from version n to n + 1. Add an entry
// whenever SETTINGS_VERSION goes up; never edit old ones.
const MIGRATIONS = {};

// Keeps every valid known setting, uses the default for anything missing or
// invalid, and drops unknown keys.
function normalizeSettings(raw) {
  const settings = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    settings[key] = isPlainObject(raw) && RULES[key](raw[key]) ? raw[key] : fallback;
  }
  return settings;
}

class SettingsStore extends EventEmitter {
  #store;

  constructor({ dir, fsImpl, now, migrations = MIGRATIONS }) {
    super();
    this.#store = new JsonStore({
      filePath: path.join(dir, 'settings.json'),
      versionKey: 'settingsVersion',
      version: SETTINGS_VERSION,
      normalize: normalizeSettings,
      migrations,
      fsImpl,
      now,
    });
  }

  get filePath() { return this.#store.filePath; }

  load() {
    return this.#store.load();
  }

  get() {
    return { ...this.#store.data };
  }

  // Applies a partial change. Throws for unknown keys or invalid values,
  // leaving settings unchanged. Emits 'change' with the new settings.
  async update(partial) {
    if (!isPlainObject(partial)) throw new Error('Settings update must be an object');
    for (const [key, value] of Object.entries(partial)) {
      if (!Object.hasOwn(RULES, key)) throw new Error(`Unknown setting "${key}"`);
      if (!RULES[key](value)) throw new Error(`Invalid value for "${key}": ${JSON.stringify(value)}`);
    }
    this.#store.data = { ...this.#store.data, ...partial };
    const settings = this.get();
    this.emit('change', settings);
    await this.#store.save();
    return settings;
  }

  flush() {
    return this.#store.flush();
  }
}

module.exports = { SettingsStore, DEFAULT_SETTINGS, SETTINGS_VERSION, normalizeSettings };
