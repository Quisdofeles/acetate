'use strict';

// The library index, <library>/library.json: every project (id, name,
// folder, dates), the folders projects are grouped into, and the trash.
// It's a fast lookup, not the source of truth. Library.load() reconciles it
// with the project folders on disk, so a missing or corrupt index is rebuilt.
//
//   { libraryVersion, projects: [{ id, name, folderId, createdAt, modifiedAt, lastOpenedAt, pageCount, frame, rank }],
//     folders: [{ id, name, createdAt, parentId, pattern, rank }],
//     trash: [{ ...project entry, trashedAt }] }
//
// pageCount and frame ({ width, height } of the first top-level frame, or
// null) are a summary of the design for the launcher's tiles. They come from
// project.json (see summarizeProject in library.js); null = not known yet.
//
// Folders nest (prompt 07): parentId is the folder it's in, or null for the
// top level. Deleting a folder moves what's in it up to its parent; it never
// touches the projects. pattern ("holo") is stored with every folder but not
// shown (the 07 folder look was removed in 07 Revisions 01). rank is its place in the launcher's Custom order within its
// container (null = not placed yet: it shows first). Moving something to
// another container clears its rank, so it arrives at the front.

const crypto = require('node:crypto');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { JsonStore, isPlainObject } = require('./json-store');

const LIBRARY_VERSION = 1;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_NAME_LENGTH = 200;
// Kept in every folder's data so existing libraries stay as they are; not shown.
const FOLDER_PATTERNS = Object.freeze(['holo']);
const DEFAULT_FOLDER_PATTERN = 'holo';

// MIGRATIONS[n](raw) upgrades library.json from version n to n + 1.
const MIGRATIONS = {};

const isId = (v) => typeof v === 'string' && ID_PATTERN.test(v);
const isoOr = (v, fallback) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fallback);

// Lenient: for names that arrive from files (import, rebuild). Never fails.
function cleanName(name, fallback) {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, MAX_NAME_LENGTH) : '';
  return trimmed || fallback;
}

// Strict: for names a person types (rename a project, create or rename a
// folder). Trimmed; empty or too long is refused with a readable message.
// Duplicates are allowed, like Figma.
function validateName(name, what = 'Name') {
  if (typeof name !== 'string') throw new Error(`${what} must be text.`);
  const trimmed = name.trim();
  if (trimmed === '') throw new Error(`${what} can't be empty.`);
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`${what} can't be longer than ${MAX_NAME_LENGTH} characters.`);
  return trimmed;
}

const isSize = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const rankOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// -> { width, height } | null
function normalizeFrame(frame) {
  return isPlainObject(frame) && isSize(frame.width) && isSize(frame.height)
    ? { width: frame.width, height: frame.height }
    : null;
}

function normalizeProject(p, folderIds) {
  if (!isPlainObject(p) || !isId(p.id)) return null;
  const epoch = new Date(0).toISOString();
  const modifiedAt = isoOr(p.modifiedAt, epoch);
  return {
    id: p.id,
    name: cleanName(p.name, 'Untitled'),
    folderId: folderIds.has(p.folderId) ? p.folderId : null,
    createdAt: isoOr(p.createdAt, modifiedAt),
    modifiedAt,
    lastOpenedAt: isoOr(p.lastOpenedAt, modifiedAt),
    pageCount: Number.isInteger(p.pageCount) && p.pageCount > 0 ? p.pageCount : null,
    frame: normalizeFrame(p.frame),
    rank: rankOrNull(p.rank),
  };
}

// Parents must exist, and a folder can never end up inside itself: a loop
// (only possible in a hand-edited or damaged file) is broken at the top level.
function normalizeFolders(list) {
  const folders = [];
  for (const f of list) {
    if (!isPlainObject(f) || !isId(f.id) || folders.some((x) => x.id === f.id)) continue;
    folders.push({
      id: f.id,
      name: cleanName(f.name, 'Folder'),
      createdAt: isoOr(f.createdAt, new Date(0).toISOString()),
      parentId: isId(f.parentId) && f.parentId !== f.id ? f.parentId : null,
      pattern: FOLDER_PATTERNS.includes(f.pattern) ? f.pattern : DEFAULT_FOLDER_PATTERN,
      rank: rankOrNull(f.rank),
    });
  }
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (const f of folders) {
    if (f.parentId !== null && !byId.has(f.parentId)) f.parentId = null;
  }
  for (const f of folders) {
    const seen = new Set([f.id]);
    for (let up = byId.get(f.parentId); up; up = byId.get(up.parentId)) {
      if (up.id === f.id) { f.parentId = null; break; }
      if (seen.has(up.id)) break; // a loop further up: broken when its own folder comes round
      seen.add(up.id);
    }
  }
  return folders;
}

function normalizeLibrary(raw) {
  const list = (key) => (isPlainObject(raw) && Array.isArray(raw[key]) ? raw[key] : []);
  const folders = normalizeFolders(list('folders'));
  const folderIds = new Set(folders.map((f) => f.id));
  const seen = new Set();
  const projects = [];
  const trash = [];
  for (const p of list('projects')) {
    const entry = normalizeProject(p, folderIds);
    if (entry && !seen.has(entry.id)) { seen.add(entry.id); projects.push(entry); }
  }
  for (const p of list('trash')) {
    const entry = normalizeProject(p, folderIds);
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      trash.push({ ...entry, trashedAt: isoOr(p.trashedAt, entry.modifiedAt) });
    }
  }
  return { projects, folders, trash };
}

class LibraryIndex extends EventEmitter {
  #store;
  #now;

  constructor({ dir, fsImpl, now = () => new Date() }) {
    super();
    this.#now = now;
    this.#store = new JsonStore({
      filePath: path.join(dir, 'library.json'),
      versionKey: 'libraryVersion',
      version: LIBRARY_VERSION,
      normalize: normalizeLibrary,
      migrations: MIGRATIONS,
      fsImpl,
      now,
    });
  }

  get filePath() { return this.#store.filePath; }
  get #data() { return this.#store.data; }

  load() { return this.#store.load(); }
  flush() { return this.#store.flush(); }

  // Copies, so callers can't change the stored data.
  list() { return structuredClone(this.#data); }
  getProject(id) { return structuredClone(this.#data.projects.find((p) => p.id === id) ?? null); }
  getTrashed(id) { return structuredClone(this.#data.trash.find((p) => p.id === id) ?? null); }
  hasProject(id) { return this.#data.projects.some((p) => p.id === id); }

  // Adds a project or updates the given fields of an existing one.
  setProject(id, fields) {
    const now = this.#now().toISOString();
    const existing = this.#data.projects.find((p) => p.id === id);
    const folderIds = new Set(this.#data.folders.map((f) => f.id));
    const entry = normalizeProject({
      createdAt: now, modifiedAt: now, lastOpenedAt: now, folderId: null, ...existing, ...fields, id,
    }, folderIds);
    if (!entry) throw new Error(`Invalid project id "${id}"`);
    this.#data.projects = existing
      ? this.#data.projects.map((p) => (p === existing ? entry : p))
      : [...this.#data.projects, entry];
    return this.#changed();
  }

  // Drops a project from the index (its folder is handled by Library).
  removeProject(id) {
    this.#data.projects = this.#data.projects.filter((p) => p.id !== id);
    return this.#changed();
  }

  moveToTrash(id, trashedAt = this.#now().toISOString()) {
    const entry = this.#data.projects.find((p) => p.id === id);
    if (!entry) throw new Error('That project is not in the library');
    this.#data.projects = this.#data.projects.filter((p) => p !== entry);
    this.#data.trash = [...this.#data.trash, { ...entry, trashedAt }];
    return this.#changed();
  }

  restoreFromTrash(id) {
    const entry = this.#data.trash.find((p) => p.id === id);
    if (!entry) throw new Error('That project is not in the trash');
    const { trashedAt, ...project } = entry;
    this.#data.trash = this.#data.trash.filter((p) => p !== entry);
    this.#data.projects = [...this.#data.projects, project];
    return this.#changed();
  }

  // Replaces the whole data set (used when reconciling with the disk).
  replace(data) {
    this.#store.data = normalizeLibrary(data);
    return this.#changed();
  }

  // ---- Folders --------------------------------------------------------------

  // parentId: the folder it's created in (null = top level).
  async createFolder(name, parentId = null) {
    if (parentId !== null) this.#requireFolder(parentId);
    const folder = {
      id: crypto.randomUUID(),
      name: validateName(name, 'Folder name'),
      createdAt: this.#now().toISOString(),
      parentId,
      pattern: DEFAULT_FOLDER_PATTERN,
      rank: null,
    };
    this.#data.folders = [...this.#data.folders, folder];
    await this.#changed();
    return folder.id;
  }

  renameFolder(id, name) {
    const folder = this.#requireFolder(id);
    folder.name = validateName(name, 'Folder name');
    return this.#changed();
  }

  // What was in it (folders, projects and trashed projects) moves up to its
  // parent. -> ids of the projects that moved.
  async deleteFolder(id) {
    const { parentId } = this.#requireFolder(id);
    this.#data.folders = this.#data.folders.filter((f) => f.id !== id);
    for (const f of this.#data.folders) {
      if (f.parentId === id) Object.assign(f, { parentId, rank: null });
    }
    const moved = [];
    for (const p of [...this.#data.projects, ...this.#data.trash]) {
      if (p.folderId === id) {
        Object.assign(p, { folderId: parentId, rank: null });
        moved.push(p.id);
      }
    }
    await this.#changed();
    return moved;
  }

  // folderId null = top level. A move to another folder clears the rank.
  moveProjectToFolder(projectId, folderId) {
    const project = this.#data.projects.find((p) => p.id === projectId);
    if (!project) throw new Error('That project is not in the library');
    if (folderId !== null) this.#requireFolder(folderId);
    if (project.folderId !== folderId) Object.assign(project, { folderId, rank: null });
    return this.#changed();
  }

  // parentId null = top level. A folder can't go inside itself or anything in it.
  moveFolder(id, parentId) {
    const folder = this.#requireFolder(id);
    if (parentId !== null) {
      this.#requireFolder(parentId);
      for (let up = parentId; up !== null; up = this.#requireFolder(up).parentId) {
        if (up === id) throw new Error("A folder can't go inside itself.");
      }
    }
    if (folder.parentId !== parentId) Object.assign(folder, { parentId, rank: null });
    return this.#changed();
  }

  // The launcher's Custom order: items [{ kind: 'project' | 'folder', id }]
  // get ranks 0, 1, 2… in the order given. -> ids of the projects whose rank
  // changed (their meta.json needs rewriting).
  async setRanks(items) {
    // Look everything up first, so a bad id changes nothing.
    const entries = items.map(({ kind, id }) => {
      if (kind === 'folder') return this.#requireFolder(id);
      const project = this.#data.projects.find((p) => p.id === id);
      if (!project) throw new Error('That project is not in the library');
      return project;
    });
    const changed = [];
    entries.forEach((entry, rank) => {
      if (entry.rank === rank) return;
      entry.rank = rank;
      if (items[rank].kind !== 'folder') changed.push(entry.id);
    });
    await this.#changed();
    return changed;
  }

  #requireFolder(id) {
    const folder = this.#data.folders.find((f) => f.id === id);
    if (!folder) throw new Error('That folder does not exist');
    return folder;
  }

  #changed() {
    this.emit('change');
    return this.#store.save();
  }
}

module.exports = {
  LibraryIndex, normalizeLibrary, validateName, cleanName, LIBRARY_VERSION, MAX_NAME_LENGTH, ID_PATTERN, isId,
  FOLDER_PATTERNS, DEFAULT_FOLDER_PATTERN,
};
