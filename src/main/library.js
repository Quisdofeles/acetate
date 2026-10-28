'use strict';

// The project library: one folder Acetate manages, holding every project.
// Plain Node (no Electron) so it can be tested on its own.
//
//   <library>/
//     library.json                 the index (see library-index.js): what the app reads
//     folders.json                 recovery copy of the folder list (names, nesting, order, pattern)
//     Projects/<project id>/
//       project.json               the design (see src/core/project-format.js)
//       meta.json                  recovery copy of this project's index entry
//       images/<sha256 hex>        each image once, raw bytes, named by its hash
//       thumbnail.png              reserved for a cached thumbnail (not generated yet)
//     Trash/<project id>/          deleted projects. Never deleted for real.
//     Damaged/<project id>-<time>/ projects that couldn't be read, set aside
//
// Folders are named by project id, never by name, so renaming a project
// never touches the disk layout. Every write is atomic with the Drive lock
// retry. The main process doesn't validate designs (the page does, with
// src/core); here project.json is only read for its name, dates and images.
//
// Recovery copies: library.json is the fast lookup, but if it's lost the
// library is rebuilt from the folders. So everything the index knows also
// lives beside the thing it describes: each project's meta.json (name,
// folder, dates, trashed) and folders.json. They're written only when that
// information changes (never by an ordinary autosave), and only read when
// rebuilding.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { writeFileAtomic, moveWithRetry, cleanupStaleTempFiles } = require('./file-io');
const { JsonStore } = require('./json-store');
const {
  LibraryIndex, normalizeLibrary, validateName, isId,
} = require('./library-index');

const PROJECT_FILE = 'project.json';
const META_FILE = 'meta.json';
const META_VERSION = 1;
const IMAGES_DIR = 'images';
const THUMBNAIL_FILE = 'thumbnail.png'; // reserved: generated later, with the canvas
const PROJECT_FORMAT = 'acetate-project';
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIso = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

// What meta.json may add to what project.json says. Anything missing or
// invalid is left out, and the rebuild falls back to project.json.
function readMetaFile(text) {
  const m = JSON.parse(text.replace(/^﻿/, ''));
  if (!isPlainObject(m) || m.metaVersion !== META_VERSION) return {};
  const out = {};
  if (typeof m.name === 'string' && m.name.trim()) out.name = m.name;
  if (m.folderId === null || isId(m.folderId)) out.folderId = m.folderId;
  for (const key of ['createdAt', 'lastOpenedAt', 'trashedAt']) if (isIso(m[key])) out[key] = m[key];
  if (typeof m.rank === 'number' && Number.isFinite(m.rank)) out.rank = m.rank;
  return out;
}

// What the launcher's tile shows of a design: how many pages, and the size
// of the first top-level frame on the first page (its preview takes those
// proportions). -> { pageCount, frame: { width, height } | null }
function summarizeDocument(doc) {
  const pages = isPlainObject(doc) && Array.isArray(doc.pages) ? doc.pages : [];
  const children = isPlainObject(pages[0]) && Array.isArray(pages[0].children) ? pages[0].children : [];
  const first = children.find((n) => isPlainObject(n) && n.type === 'frame');
  const isSize = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  return {
    pageCount: pages.length > 0 ? pages.length : null,
    frame: first && isSize(first.width) && isSize(first.height) ? { width: first.width, height: first.height } : null,
  };
}

// Reads just enough of project.json to list the project. Throws if it isn't
// a project file at all. (A newer formatVersion is fine here; opening it says
// "made with a newer version".)
function readProjectMeta(text) {
  const file = JSON.parse(text.replace(/^﻿/, ''));
  if (!isPlainObject(file) || file.format !== PROJECT_FORMAT || !isPlainObject(file.document)) {
    throw new Error('Not an Acetate project file');
  }
  const doc = file.document;
  return {
    name: typeof doc.name === 'string' ? doc.name : 'Untitled',
    createdAt: doc.createdAt,
    modifiedAt: typeof file.savedAt === 'string' ? file.savedAt : doc.modifiedAt,
    assetHashes: isPlainObject(file.assets) ? Object.keys(file.assets).filter((h) => HASH_PATTERN.test(h)) : [],
    ...summarizeDocument(doc),
  };
}

class Library extends EventEmitter {
  #dir;
  #fsImpl;
  #now;
  #moveOptions;
  #index;
  #folderBackup;

  // moveOptions: { retries, retryDelayMs } for the lock retry (tests shorten it).
  constructor({ dir, fsImpl = fs, now = () => new Date(), moveOptions = {} }) {
    super();
    this.#dir = dir;
    this.#fsImpl = fsImpl;
    this.#now = now;
    this.#moveOptions = { ...moveOptions, fsImpl };
    this.#index = new LibraryIndex({ dir, fsImpl, now });
    this.#index.on('change', () => this.emit('change'));
    this.#folderBackup = new JsonStore({
      filePath: path.join(dir, 'folders.json'),
      versionKey: 'foldersVersion',
      version: 1,
      normalize: (raw) => ({ folders: normalizeLibrary({ folders: raw?.folders }).folders }),
      fsImpl,
      now,
    });
  }

  get dir() { return this.#dir; }
  get projectsDir() { return path.join(this.#dir, 'Projects'); }
  get trashDir() { return path.join(this.#dir, 'Trash'); }
  get damagedDir() { return path.join(this.#dir, 'Damaged'); }

  projectDir(id) {
    // Ids become folder names, so only the exact UUID shape is accepted.
    if (!isId(id)) throw new Error(`Invalid project id "${id}"`);
    return path.join(this.projectsDir, id);
  }

  // Loads the index and reconciles it with the folders on disk: a project
  // folder the index doesn't know is added from its meta.json + project.json
  // (so a missing or corrupt index is rebuilt with nothing lost), an entry
  // whose folder is gone is dropped, and a project that can't be read is set
  // aside in Damaged/. If the index was lost, folders come from folders.json.
  // -> { indexStatus, damaged: [{ id, name }], error }. Never throws: if the
  // library folder can't be created (e.g. its drive is gone), `error` says so
  // and the library is empty; saves then fail and the page keeps the work.
  async load() {
    let error = null;
    try {
      await this.#fsImpl.mkdir(this.projectsDir, { recursive: true });
      await this.#fsImpl.mkdir(this.trashDir, { recursive: true });
    } catch (err) {
      error = `The library folder can't be created or reached (${err.code ?? err.message}).`;
      console.warn(`Library: ${error}`);
    }
    const { status: indexStatus } = await this.#index.load();
    // Unreachable: every folder would look gone, so don't touch the index.
    if (error) return { indexStatus, damaged: [], error };
    const { status: backupStatus } = await this.#folderBackup.load();
    const data = this.#index.list();
    const damaged = [];
    const before = JSON.stringify(data);
    const indexLost = indexStatus !== 'ok' && indexStatus !== 'newer';
    if (indexLost) data.folders = this.#folderBackup.data.folders;

    const reconcile = async (dir, entries, makeEntry) => {
      const onDisk = await this.#projectFolders(dir);
      if (!onDisk) return entries; // couldn't list it: leave the index alone
      const kept = entries.filter((e) => onDisk.has(e.id));
      for (const gone of entries.filter((e) => !onDisk.has(e.id))) {
        console.warn(`Library: project folder ${gone.id} is gone; removed "${gone.name}" from the index`);
      }
      for (const id of onDisk) {
        if (kept.some((e) => e.id === id)) continue;
        const meta = await this.#readMeta(path.join(dir, id));
        if (meta.ok) {
          kept.push(makeEntry(id, meta));
          continue;
        }
        // No project.json at all: a first save that never finished, with
        // nothing to show for it. Set aside quietly; anything else is reported.
        if (!meta.missing) damaged.push({ id, name: id.slice(0, 8) });
        await this.#setAsideFolder(path.join(dir, id), id, meta.reason);
      }
      return kept;
    };

    // A folder id that no longer exists is dropped by the index's normalize,
    // so such a project lands at the top level.
    const entryFrom = (id, m) => ({
      id,
      name: m.name,
      folderId: m.folderId ?? null,
      createdAt: m.createdAt,
      modifiedAt: m.modifiedAt,
      lastOpenedAt: m.lastOpenedAt ?? m.modifiedAt,
      pageCount: m.pageCount,
      frame: m.frame,
      rank: m.rank ?? null,
    });
    data.projects = await reconcile(this.projectsDir, data.projects, entryFrom);
    data.trash = await reconcile(this.trashDir, data.trash, (id, m) => ({
      ...entryFrom(id, m), trashedAt: m.trashedAt ?? m.modifiedAt,
    }));
    // Entries from before the index held a summary (prompt 06) get one, once.
    for (const [dir, entries] of [[this.projectsDir, data.projects], [this.trashDir, data.trash]]) {
      for (const entry of entries) {
        if (entry.pageCount != null) continue;
        try {
          Object.assign(entry, summarizeDocument(JSON.parse(
            (await this.#fsImpl.readFile(path.join(dir, entry.id, PROJECT_FILE), 'utf8')).replace(/^﻿/, ''),
          ).document));
        } catch {
          // Unreadable: opening it reports that. The tile shows a neutral preview.
        }
      }
    }
    if (JSON.stringify(data) !== before || indexLost) {
      await this.#index.replace(data).catch((err) => console.warn('Library: updating the index failed:', err.message));
    }
    // Keep the recovery copies in step. A library from before they existed
    // (no folders.json yet) gets a meta.json for every project, once.
    await this.#backUpFolders().catch((err) => console.warn('Library: writing folders.json failed:', err.message));
    if (backupStatus !== 'ok' || indexLost) {
      const all = this.#index.list();
      for (const p of [...all.projects, ...all.trash]) {
        await this.#writeMeta(p.id).catch((err) => console.warn(`Library: writing meta.json for ${p.id} failed:`, err.message));
      }
    }
    cleanupStaleTempFiles(this.#dir, { fsImpl: this.#fsImpl }).catch(() => {});
    return { indexStatus, damaged, error };
  }

  list() { return this.#index.list(); }
  getProject(id) { return this.#index.getProject(id); }
  hasProject(id) { return this.#index.hasProject(id); }
  flush() { return Promise.all([this.#index.flush(), this.#folderBackup.flush()]); }

  // -> { id, name, content (project.json text), images: { hash: Buffer } }.
  // Images project.json no longer lists are deleted here: nothing can need
  // them (the undo history that might have is gone once a project closes).
  async readProject(id) {
    const entry = this.#requireProject(id);
    const dir = this.projectDir(id);
    const content = await this.#fsImpl.readFile(path.join(dir, PROJECT_FILE), 'utf8');
    let wanted = null;
    try {
      wanted = readProjectMeta(content).assetHashes;
    } catch {
      // Unreadable: the page's full check reports it as damaged. Nothing is
      // cleaned up, since we can't tell which images it needs.
      return { id, name: entry.name, content, images: {} };
    }
    const images = {};
    for (const hash of wanted) {
      try {
        images[hash] = await this.#fsImpl.readFile(path.join(dir, IMAGES_DIR, hash));
      } catch {
        // Missing: the page's check reports it.
      }
    }
    await this.#removeUnusedImages(dir, new Set(wanted));
    return { id, name: entry.name, content, images };
  }

  // Writes a project: new image files first (skipping any already on disk),
  // then project.json, then the index. id null creates a new project, named
  // `name`; after that the name belongs to the library (renameProject), so
  // later saves don't touch it. images: { hash: Uint8Array } (only the ones
  // the page hasn't sent before). folderId (creating only): the folder it
  // starts in, if that folder exists. -> the project id.
  async saveProject(id, { name, savedAt, content, images = {}, folderId = null }) {
    if (typeof content !== 'string' || content === '') throw new Error('Nothing to save');
    if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) throw new Error('savedAt must be an ISO date');
    const isNew = id === null;
    const projectId = isNew ? crypto.randomUUID() : id;
    if (!isNew) this.#requireProject(projectId);
    const dir = this.projectDir(projectId);
    const imagesDir = path.join(dir, IMAGES_DIR);
    await this.#fsImpl.mkdir(imagesDir, { recursive: true });

    for (const [hash, bytes] of Object.entries(images)) {
      if (!HASH_PATTERN.test(hash)) throw new Error('Invalid image hash');
      const file = path.join(imagesDir, hash);
      if (await this.#sizeOf(file) === bytes.length) continue; // written once, never again
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== hash) {
        throw new Error("An image's data doesn't match its hash");
      }
      await writeFileAtomic(file, bytes, { fsImpl: this.#fsImpl });
    }
    await writeFileAtomic(path.join(dir, PROJECT_FILE), content, { fsImpl: this.#fsImpl });
    // The page validated the design before sending it; this only reads the
    // summary the launcher shows.
    let summary = {};
    try {
      summary = summarizeDocument(JSON.parse(content).document);
    } catch {
      // Not JSON: opening it will say it's damaged.
    }
    if (isNew) {
      await this.#index.setProject(projectId, {
        name, createdAt: savedAt, modifiedAt: savedAt, lastOpenedAt: savedAt, folderId, ...summary,
      });
      await this.#writeMeta(projectId);
    } else {
      // The everyday autosave: modifiedAt and the summary come back from
      // project.json on a rebuild, so no meta.json write here.
      await this.#index.setProject(projectId, { modifiedAt: savedAt, ...summary });
    }
    return projectId;
  }

  async markOpened(id) {
    if (!this.#index.hasProject(id)) return;
    await this.#index.setProject(id, { lastOpenedAt: this.#now().toISOString() });
    await this.#writeMeta(id);
  }

  // Not a design edit: only the index and meta.json change. -> the clean name.
  async renameProject(id, name) {
    const clean = validateName(name, 'Project name');
    this.#requireProject(id);
    await this.#index.setProject(id, { name: clean });
    await this.#writeMeta(id);
    return clean;
  }

  // Moves a project to Trash/. It stays listed in the index's trash.
  async trashProject(id) {
    const entry = this.#requireProject(id);
    await moveWithRetry(this.projectDir(id), path.join(this.trashDir, id), this.#moveOptions);
    await this.#index.moveToTrash(id, this.#now().toISOString());
    await this.#writeMeta(id);
    return entry;
  }

  async restoreProject(id) {
    if (!isId(id) || !this.#index.getTrashed(id)) throw new Error('That project is not in the trash');
    await moveWithRetry(path.join(this.trashDir, id), this.projectDir(id), this.#moveOptions);
    await this.#index.restoreFromTrash(id);
    await this.#writeMeta(id);
  }

  // A project the page found damaged when opening it: moved to Damaged/ and
  // dropped from the index, never deleted.
  async setAside(id, reason = 'damaged') {
    const entry = this.#requireProject(id);
    await this.#setAsideFolder(this.projectDir(id), id, reason);
    await this.#index.removeProject(id);
    return entry;
  }

  // ---- Folders (the launcher's UI) -------------------------------------------

  // Names follow the same rules as project names (validateName). Folders
  // nest; parentId null = the top level.

  async createFolder(name, parentId = null) {
    const id = await this.#index.createFolder(name, parentId);
    await this.#backUpFolders();
    return id;
  }

  async moveFolder(id, parentId) {
    await this.#index.moveFolder(id, parentId);
    await this.#backUpFolders();
  }

  // The launcher's Custom order. items: [{ kind: 'project' | 'folder', id }].
  async setOrder(items) {
    const changed = await this.#index.setRanks(items);
    await this.#backUpFolders();
    for (const id of changed) await this.#writeMeta(id);
  }

  async renameFolder(id, name) {
    await this.#index.renameFolder(id, name);
    await this.#backUpFolders();
  }

  async deleteFolder(id) {
    const moved = await this.#index.deleteFolder(id);
    await this.#backUpFolders();
    for (const projectId of moved) await this.#writeMeta(projectId);
  }

  async moveProjectToFolder(projectId, folderId) {
    await this.#index.moveProjectToFolder(projectId, folderId);
    await this.#writeMeta(projectId);
  }

  // ---- Internals -----------------------------------------------------------

  #requireProject(id) {
    const entry = isId(id) ? this.#index.getProject(id) : null;
    if (!entry) throw new Error('This project is no longer in the library');
    return entry;
  }

  // Project ids with a folder in `dir`, or null if it can't be listed.
  async #projectFolders(dir) {
    const ids = new Set();
    let entries;
    try {
      entries = await this.#fsImpl.readdir(dir, { withFileTypes: true });
    } catch (err) {
      console.warn(`Library: couldn't list ${path.basename(dir)} (${err.code ?? err.message})`);
      return null;
    }
    for (const e of entries) if (e.isDirectory() && isId(e.name)) ids.add(e.name);
    return ids;
  }

  // For a rebuild: project.json (required) overlaid with meta.json (optional;
  // a missing or broken one just means less is recovered).
  async #readMeta(dir) {
    let text;
    try {
      text = await this.#fsImpl.readFile(path.join(dir, PROJECT_FILE), 'utf8');
    } catch (err) {
      return { ok: false, missing: err.code === 'ENOENT', reason: `project.json unreadable (${err.code ?? err.message})` };
    }
    let fromProject;
    try {
      fromProject = readProjectMeta(text);
    } catch (err) {
      // JSON errors can quote file content, so only the kind of problem is kept.
      return { ok: false, missing: false, reason: err instanceof SyntaxError ? 'project.json is not valid JSON' : err.message };
    }
    let fromMeta = {};
    try {
      fromMeta = readMetaFile(await this.#fsImpl.readFile(path.join(dir, META_FILE), 'utf8'));
    } catch {
      // No meta.json (or unreadable): project.json alone.
    }
    return { ok: true, ...fromProject, ...fromMeta };
  }

  // Writes the recovery copy of one project's index entry into its folder
  // (Projects/ or Trash/, wherever it is now).
  async #writeMeta(id) {
    const trashed = this.#index.getTrashed(id);
    const entry = trashed ?? this.#index.getProject(id);
    if (!entry) return;
    const dir = trashed ? path.join(this.trashDir, id) : this.projectDir(id);
    const meta = {
      metaVersion: META_VERSION,
      id,
      name: entry.name,
      folderId: entry.folderId,
      createdAt: entry.createdAt,
      lastOpenedAt: entry.lastOpenedAt,
      trashedAt: trashed ? trashed.trashedAt : null,
      rank: entry.rank,
    };
    await writeFileAtomic(path.join(dir, META_FILE), `${JSON.stringify(meta, null, 2)}\n`, { fsImpl: this.#fsImpl });
  }

  // Writes folders.json only if it differs from the index's folder list.
  async #backUpFolders() {
    const { folders } = this.#index.list();
    if (JSON.stringify(folders) === JSON.stringify(this.#folderBackup.data?.folders)) return;
    this.#folderBackup.data = { folders };
    await this.#folderBackup.save();
  }

  async #setAsideFolder(from, id, reason) {
    const stamp = this.#now().toISOString().replace(/[:.]/g, '-');
    await this.#fsImpl.mkdir(this.damagedDir, { recursive: true });
    try {
      await moveWithRetry(from, path.join(this.damagedDir, `${id}-${stamp}`), this.#moveOptions);
      console.warn(`Library: project ${id} set aside in Damaged (${reason})`);
    } catch (err) {
      console.warn(`Library: couldn't set aside project ${id} (${reason}): ${err.message}`);
    }
  }

  async #sizeOf(file) {
    try {
      return (await this.#fsImpl.stat(file)).size;
    } catch {
      return -1;
    }
  }

  async #removeUnusedImages(dir, wanted) {
    const imagesDir = path.join(dir, IMAGES_DIR);
    let names = [];
    try {
      names = await this.#fsImpl.readdir(imagesDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!HASH_PATTERN.test(name) || wanted.has(name)) continue;
      await this.#fsImpl.unlink(path.join(imagesDir, name)).catch(() => {});
    }
    cleanupStaleTempFiles(imagesDir, { fsImpl: this.#fsImpl }).catch(() => {});
    cleanupStaleTempFiles(dir, { fsImpl: this.#fsImpl }).catch(() => {});
  }
}

module.exports = { Library, readProjectMeta, summarizeDocument, PROJECT_FILE, META_FILE, IMAGES_DIR, THUMBNAIL_FILE };
