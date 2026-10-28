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
  recentFilesLimit: 15, // how many projects File → Open Recent lists
  startupBehavior: 'restoreSession', // 'restoreSession' | 'launcher'
  launcherSort: 'lastOpened', // the launcher gallery's order: 'lastOpened' | 'name' | 'created' | 'custom'
  // Absolute path of the project library. '' until main fills in the default
  // (%LOCALAPPDATA%\Acetate\Library) at first launch.
  libraryPath: '',
});

// Settings only main may read or change: they're paths, which never reach the page.
const MAIN_ONLY_SETTINGS = Object.freeze(['libraryPath']);

const oneOf = (...values) => (v) => values.includes(v);
const intBetween = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;

const RULES = {
  theme: oneOf('system', 'light', 'dark'),
  reduceMotion: oneOf('system', 'on', 'off'),
  dotGridReactions: (v) => typeof v === 'boolean',
  recentFilesLimit: intBetween(0, 50),
  startupBehavior: oneOf('restoreSession', 'launcher'),
  launcherSort: oneOf('lastOpened', 'name', 'created', 'custom'),
  libraryPath: (v) => typeof v === 'string' && (v === '' || path.isAbsolute(v)),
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

  // What the page may see: everything except main-only settings.
  getForPage() {
    const settings = this.get();
    for (const key of MAIN_ONLY_SETTINGS) delete settings[key];
    return settings;
  }

  // Applies a partial change. Throws for unknown keys or invalid values,
  // leaving settings unchanged. Emits 'change' with the new settings.
  // { fromPage: true } also refuses main-only settings.
  async update(partial, { fromPage = false } = {}) {
    if (!isPlainObject(partial)) throw new Error('Settings update must be an object');
    for (const [key, value] of Object.entries(partial)) {
      if (!Object.hasOwn(RULES, key) || (fromPage && MAIN_ONLY_SETTINGS.includes(key))) {
        throw new Error(`Unknown setting "${key}"`);
      }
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

module.exports = { SettingsStore, DEFAULT_SETTINGS, MAIN_ONLY_SETTINGS, SETTINGS_VERSION, normalizeSettings };
