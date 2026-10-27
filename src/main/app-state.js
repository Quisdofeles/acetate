'use strict';

// Things Acetate remembers between launches that aren't settings:
// the window's size/position and the last session (which projects were open).
// Stored in <userData>/app-state.json.

const path = require('node:path');
const { JsonStore, isPlainObject } = require('./json-store');
const { isId } = require('./library-index');

const STATE_VERSION = 2;

// MIGRATIONS[n](raw) upgrades app-state.json from version n to n + 1.
const MIGRATIONS = {
  // v1 remembered open files by path. Projects now live in the library and
  // are remembered by id; old .acet paths aren't library projects, so the
  // old session is dropped (the files themselves are untouched).
  1: (raw) => ({ ...raw, lastSession: { projects: [], activeIndex: 0 } }),
};

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function normalizeWindow(w) {
  if (!isPlainObject(w) || ![w.x, w.y, w.width, w.height].every(finite)) return null;
  return { x: w.x, y: w.y, width: w.width, height: w.height, maximized: w.maximized === true };
}

// lastSession is a list even though there's one project per window today:
// tabs (prompt 09) will restore every entry.
function normalizeSession(s) {
  const projects = [];
  for (const p of isPlainObject(s) && Array.isArray(s.projects) ? s.projects : []) {
    if (isPlainObject(p) && isId(p.id) && !projects.some((x) => x.id === p.id)) projects.push({ id: p.id });
  }
  const activeIndex = isPlainObject(s) && Number.isInteger(s.activeIndex) && s.activeIndex >= 0 && s.activeIndex < projects.length
    ? s.activeIndex : 0;
  return { projects, activeIndex };
}

function normalizeAppState(raw) {
  return {
    window: normalizeWindow(raw?.window),
    lastSession: normalizeSession(raw?.lastSession),
  };
}

class AppStateStore {
  #store;

  constructor({ dir, fsImpl, now }) {
    this.#store = new JsonStore({
      filePath: path.join(dir, 'app-state.json'),
      versionKey: 'stateVersion',
      version: STATE_VERSION,
      normalize: normalizeAppState,
      migrations: MIGRATIONS,
      fsImpl,
      now,
    });
  }

  load() { return this.#store.load(); }
  flush() { return this.#store.flush(); }

  get window() { return this.#store.data.window ? { ...this.#store.data.window } : null; }
  get lastSession() { return structuredClone(this.#store.data.lastSession); }

  setWindow(bounds) {
    this.#store.data.window = normalizeWindow(bounds);
    return this.#store.save();
  }

  setLastSession(session) {
    this.#store.data.lastSession = normalizeSession(session);
    return this.#store.save();
  }
}

const MIN_VISIBLE = 100; // px of the title bar that must be on a screen

// Decides where the window opens. Returns { width, height, x?, y?, maximized }.
// No x/y means "let Electron centre it". `displays` are Electron Display
// objects (only workArea is used), primary first.
function fitWindowBounds(saved, displays, { width = 1440, height = 900, minWidth = 1024, minHeight = 640 } = {}) {
  const primary = displays[0]?.workArea ?? { x: 0, y: 0, width, height };
  const centred = {
    width: Math.max(minWidth, Math.min(width, primary.width)),
    height: Math.max(minHeight, Math.min(height, primary.height)),
    maximized: saved?.maximized === true,
  };
  if (!saved) return centred;

  // Visible if a reasonable strip of the title bar lands on some screen.
  const titleBar = { x: saved.x, y: saved.y, width: saved.width, height: 40 };
  const onScreen = displays.some(({ workArea: a }) => {
    const w = Math.min(titleBar.x + titleBar.width, a.x + a.width) - Math.max(titleBar.x, a.x);
    const h = Math.min(titleBar.y + titleBar.height, a.y + a.height) - Math.max(titleBar.y, a.y);
    return w >= MIN_VISIBLE && h > 0;
  });
  if (!onScreen) return centred;
  return {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.max(minWidth, Math.round(saved.width)),
    height: Math.max(minHeight, Math.round(saved.height)),
    maximized: saved.maximized === true,
  };
}

module.exports = { AppStateStore, fitWindowBounds, normalizeAppState, STATE_VERSION };
