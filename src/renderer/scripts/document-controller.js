// Owns the open project's session and the commands around it: startup
// restore, New, Import, Open Recent, Save Now, Duplicate, Export, Undo,
// Redo, Close Project, closing and reloading, plus the launcher's commands
// on projects that aren't open (rename, duplicate, export). Saving is
// automatic (autosave.js) into the library; there are no save dialogs.
// Talks to the main process only through window.acetate (see preload.js).
//
// The window shows either the launcher or the project. Going Home leaves
// the project open behind the launcher (tabs, prompt 08, will hold several);
// only Close Project closes it. When nothing is open the controller still
// holds a blank Untitled session, which never reaches the library.

import {
  createDocument, createId, createSession, serializeDocument, serializeSession, serializeProject,
  parseDocumentFile, parseProjectFile, assetBytes, FILE_EXTENSION,
} from '../../core/index.js';
import { Autosaver } from './autosave.js';
import { checkName } from './names.js';

const stripExtension = (fileName) => (
  fileName.toLowerCase().endsWith(FILE_EXTENSION) ? fileName.slice(0, -FILE_EXTENSION.length) : fileName
);

const bulletList = (names) => names.map((n) => `• ${n}`).join('\n');

export class DocumentController {
  #api;
  #session = null;
  // Per open project: { projectId (null until its first save creates it),
  // folderId (the folder its first save creates it in), writtenImages
  // (hashes already in its folder), snapshotKept, open (false for the blank
  // stand-in when nothing is open) }
  #ctx = null;
  #view = 'launcher';
  #unsubscribe = [];
  #busy = false;
  #failureNoticeOwed = false;
  #sessionListeners = new Set();
  #statusListeners = new Set();
  #viewListeners = new Set();
  #activityListeners = new Set();
  #autosaver;

  constructor(api) {
    this.#api = api;
    this.#autosaver = new Autosaver({
      save: (session) => this.#writeToLibrary(session),
      onStatus: () => this.#statusChanged(),
      onFailure: (failure) => this.#saveFailed(failure),
      onSaved: () => this.#discardSnapshot(),
      onClean: () => this.#discardSnapshot(),
    });
    this.#replaceSession(createDocument(), { projectId: null, open: false });
  }

  get session() { return this.#session; }
  get projectId() { return this.#ctx.projectId; }
  get saveStatus() { return this.#autosaver.status; }
  get saveError() { return this.#autosaver.lastError; }
  // A project is open in this window (maybe behind the launcher).
  get isOpen() { return this.#ctx.open; }
  // 'launcher' | 'project'
  get view() { return this.#view; }

  // Is this library project the one open here?
  isProjectOpen(id) { return this.#ctx.open && id !== null && id === this.#ctx.projectId; }

  // Called with the new view whenever it changes.
  onViewChange(listener) {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  }

  // Called with the new session whenever it's replaced.
  onSessionReplaced(listener) {
    this.#sessionListeners.add(listener);
    return () => this.#sessionListeners.delete(listener);
  }

  // Called whenever the save status changes.
  onStatusChange(listener) {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  // Once at launch: recovery (main asks the user), an .acet from the command
  // line, or the last session.
  startup() {
    return this.#exclusive(async () => {
      const plan = await this.#api.startup.begin();
      const problems = [...plan.problems];
      // One project per window until tabs: main sends at most one item.
      for (const item of plan.items) {
        try {
          if (item.kind === 'recovery') {
            const { document } = await parseDocumentFile(item.content, { name: item.name ?? undefined });
            this.#replaceSession(document, { projectId: item.projectId, startDirty: true });
            this.#ctx.snapshotKept = true; // removed once it's in the library
            await this.#api.recovery.adopt(item.snapshotId);
          } else if (item.kind === 'import') {
            await this.#importContent(item.fileName, item.content);
          } else {
            await this.#openLibraryResult(item);
          }
        } catch (err) {
          console.warn(`Startup: couldn't open "${item.name ?? item.fileName ?? 'Untitled'}": ${err.message}`);
          problems.push(`${item.name ?? item.fileName ?? 'Unsaved work'} (${err.message})`);
        }
      }
      if (plan.libraryError) {
        await this.#api.dialogs.showError({
          title: "Acetate can't reach your library",
          message: plan.libraryError,
          detail: "You can keep working, but nothing can be saved until it's reachable. Unsaved work is kept as recovery data.",
        });
      }
      if (problems.length) {
        await this.#api.dialogs.showMessage({
          type: 'warning',
          title: problems.length === 1 ? "Something from your last session couldn't be opened" : "Some things from your last session couldn't be opened",
          message: bulletList(problems),
        });
      }
      if (plan.damaged.length) {
        await this.#api.dialogs.showMessage({
          type: 'warning',
          title: plan.damaged.length === 1 ? "A project couldn't be read" : `${plan.damaged.length} projects couldn't be read`,
          message: bulletList(plan.damaged),
          detail: "They've been moved to the Damaged folder inside your library. Nothing was deleted.",
        });
      }
      if (plan.notOpened.length) {
        await this.#api.dialogs.showMessage({
          type: 'info',
          title: 'Acetate shows one project at a time for now',
          message: bulletList(plan.notOpened),
          detail: 'These were also open. Library projects are in File → Open Recent. Unrecovered work will be offered again next time Acetate starts.',
        });
      }
    });
  }

  // folderId: the folder the launcher is showing; the project is created
  // there by its first change.
  newProject({ folderId = null } = {}) {
    return this.#exclusive(async () => {
      if (!(await this.#leave('switch'))) return;
      this.#replaceSession(createDocument(), { projectId: null, folderId });
    });
  }

  // File → Home: show the launcher. The project stays open behind it.
  goHome() {
    this.#setView('launcher');
  }

  // Back from the launcher to the project that's open.
  showProject() {
    if (this.#ctx.open) this.#setView('project');
  }

  // File → Close Project: save it, close it, show the launcher.
  closeProject() {
    return this.#exclusive(async () => {
      if (!this.#ctx.open) return;
      if (!(await this.#leave('switch'))) return;
      this.#replaceSession(createDocument(), { projectId: null, open: false });
    });
  }

  // File → Import .acet…: a copy goes into the library as a new project.
  // The original file is never touched. From the launcher (open: false,
  // prompt 07) it's added to the gallery, in folderId, and not opened.
  // -> the new project's id, or null.
  importFile({ open = true, folderId = null } = {}) {
    let id = null;
    return this.#exclusive(async () => {
      const result = await this.#api.files.import();
      if (result.canceled) return;
      if (open) {
        await this.#importResult(result);
        return;
      }
      if (!result.ok) {
        await this.#api.dialogs.showError({ title: `Couldn't import "${result.fileName}"`, message: result.error });
        return;
      }
      id = await this.#tracked('import', () => this.#importToLibrary(result.fileName, result.content, folderId));
    }).then(() => id);
  }

  // .acet files dropped on the launcher: [{ fileName, content }], added in
  // folderId without opening. -> the new projects' ids.
  importFiles(files, { folderId = null } = {}) {
    const ids = [];
    return this.#exclusive(() => this.#tracked('import', async () => {
      for (const { fileName, content } of files) {
        const id = await this.#importToLibrary(fileName, content, folderId);
        if (id) ids.push(id);
      }
      return ids.length ? ids : null;
    })).then(() => ids);
  }

  // Called with { kind: 'import' | 'export', phase: 'start' | 'end', ok }
  // around imports and exports (the launcher's dot grid reacts).
  onActivity(listener) {
    this.#activityListeners.add(listener);
    return () => this.#activityListeners.delete(listener);
  }

  // An .acet given to a second launch of Acetate (main already read it).
  importFromSystem(result) {
    return this.#exclusive(() => this.#importResult(result));
  }

  // File → Open Recent, or opening a tile in the launcher.
  openProject(id) {
    return this.#exclusive(async () => {
      if (this.isProjectOpen(id)) {
        this.#setView('project');
        return;
      }
      const result = await this.#api.library.open(id);
      if (!result.ok) {
        await this.#api.dialogs.showError({ title: "Couldn't open the project", message: result.error });
        return;
      }
      await this.#openLibraryResult(result, { leaveFirst: true });
    });
  }

  // Ctrl+S: save now instead of in a second. Reports a failure, since it was asked for.
  saveNow() {
    return this.#exclusive(async () => {
      if (await this.#autosaver.flush()) return;
      this.#failureNoticeOwed = false; // this error tells them
      await this.#api.dialogs.showError({
        title: `Couldn't save "${this.#name}"`,
        message: this.#autosaver.lastError,
        detail: 'Acetate will keep trying. Your work is kept in memory meanwhile.',
      });
    });
  }

  // File → Duplicate: a copy in the library, which becomes the open project.
  duplicate() {
    return this.#exclusive(async () => {
      if (!(await this.#leave('switch'))) return;
      const doc = structuredClone(this.#session.document);
      doc.id = createId();
      doc.name = `${doc.name} copy`;
      this.#replaceSession(doc, { projectId: null, startDirty: true });
      await this.#autosaver.flush(); // create it now; a failure reports itself
    });
  }

  // Renames the open project. Not a design edit: no undo step, nothing to
  // autosave. A project not in the library yet keeps the name for when its
  // first change creates it. -> true if renamed.
  renameProject(name) {
    let renamed = false;
    return this.#exclusive(async () => {
      renamed = await this.#renameOpen(name);
    }).then(() => renamed);
  }

  // The launcher's rename, for any library project. The open project's
  // session hears about it too, so its title changes at once. A refused name
  // shows why. -> true if renamed.
  renameLibraryProject(id, name) {
    let renamed = false;
    return this.#exclusive(async () => {
      if (this.isProjectOpen(id)) {
        renamed = await this.#renameOpen(name);
        return;
      }
      const result = await this.#api.library.rename(id, name);
      if (!result.ok) {
        await this.#api.dialogs.showError({ title: "Couldn't rename the project", message: result.error });
        return;
      }
      renamed = true;
    }).then(() => renamed);
  }

  // The launcher's Duplicate: a copy of a library project, named "<name>
  // copy", in folderId. It isn't opened. The open project is saved first so
  // the copy is current. -> the copy's id, or null.
  duplicateLibraryProject(id, { folderId = null } = {}) {
    let copyId = null;
    return this.#exclusive(async () => {
      const doc = await this.#readForCopy(id);
      if (!doc) return;
      const original = doc.name;
      doc.id = createId();
      doc.name = `${original} copy`;
      const result = await this.#createInLibrary(doc, folderId);
      if (!result.ok) {
        await this.#api.dialogs.showError({ title: `Couldn't duplicate "${original}"`, message: result.error });
        return;
      }
      copyId = result.id;
    }).then(() => copyId);
  }

  // File → Export .acet…: one self-contained file to share.
  exportFile() {
    return this.#exclusive(() => this.#exportDocument(this.#session.document));
  }

  // The launcher's Export .acet…, for any library project.
  exportLibraryProject(id) {
    return this.#exclusive(async () => {
      const doc = this.isProjectOpen(id) ? this.#session.document : await this.#readForCopy(id);
      if (doc) await this.#exportDocument(doc);
    });
  }

  // Undo/Redo act on the design, so only while it's showing.
  undo() {
    if (!this.#busy && this.#view === 'project' && this.#session.canUndo) this.#session.undo();
  }

  redo() {
    if (!this.#busy && this.#view === 'project' && this.#session.canRedo) this.#session.redo();
  }

  // Main asks this when the window is closing with work not yet in the library.
  requestClose() {
    return this.#exclusive(async () => {
      if (await this.#leave('close')) this.#api.window.close();
    });
  }

  requestReload() {
    return this.#exclusive(async () => {
      if (await this.#leave('reload')) this.#api.window.reload();
    });
  }

  get #name() { return this.#session.document.name; }

  #setView(view) {
    if (view === this.#view) return;
    this.#view = view;
    this.#syncWindow();
    for (const listener of this.#viewListeners) listener(view);
  }

  async #renameOpen(name) {
    let clean;
    try {
      if (this.#ctx.projectId) {
        const result = await this.#api.library.rename(this.#ctx.projectId, name);
        if (!result.ok) throw new Error(result.error);
        clean = result.name;
      } else {
        clean = checkName(name, 'Project name');
      }
    } catch (err) {
      await this.#api.dialogs.showError({ title: "Couldn't rename the project", message: err.message });
      return false;
    }
    this.#session.rename(clean);
    return true;
  }

  // A copy of a project's design as it is now (the open one is saved first,
  // anything else read from the library). -> document, or null (reported).
  async #readForCopy(id) {
    if (this.isProjectOpen(id)) {
      await this.#autosaver.flush(); // a failure reports itself; the copy is still current
      return structuredClone(this.#session.document);
    }
    const result = await this.#api.library.open(id);
    if (!result.ok) {
      await this.#api.dialogs.showError({ title: "Couldn't read the project", message: result.error });
      return null;
    }
    try {
      return (await parseProjectFile(result.content, result.images, { name: result.name })).document;
    } catch (err) {
      console.warn(`Couldn't read project "${result.name}": ${err.message}`);
      await this.#api.dialogs.showError({ title: `Couldn't read "${result.name}"`, message: err.message });
      return null;
    }
  }

  async #exportDocument(doc) {
    const choice = await this.#api.files.chooseExportPath(doc.name);
    if (choice.canceled) return;
    const result = await this.#tracked('export', async () => {
      // The design as it is now. Undo-only images aren't needed by whoever opens it.
      const content = serializeDocument(doc, { appVersion: this.#api.version, savedAt: new Date().toISOString() });
      const written = await this.#api.files.write(choice.token, content);
      return written.ok ? written : { ...written, failed: true };
    });
    if (!result.ok) await this.#api.dialogs.showError({ title: `Couldn't export "${choice.fileName}"`, message: result.error });
  }

  // Tells activity listeners when an import or export starts and ends.
  // task's result counts as a failure if it's null/undefined or has `failed`.
  async #tracked(kind, task) {
    const emit = (event) => {
      for (const listener of this.#activityListeners) {
        try { listener(event); } catch (err) { console.error(err); }
      }
    };
    emit({ kind, phase: 'start' });
    let result;
    try {
      result = await task();
    } finally {
      emit({ kind, phase: 'end', ok: result !== null && result !== undefined && !result?.failed });
    }
    return result;
  }

  // Writes a document into the library as a new project (not opened), with
  // all its images. -> { ok, id } | { ok: false, error }
  #createInLibrary(doc, folderId) {
    const session = createSession(doc);
    const savedAt = new Date().toISOString();
    const { text, assetHashes } = serializeProject(session, { appVersion: this.#api.version, savedAt });
    const images = {};
    for (const hash of assetHashes) images[hash] = assetBytes(session.document, hash);
    return this.#api.library.save(null, { name: doc.name, savedAt, content: text, images, folderId });
  }

  // An .acet's content as a new library project, not opened. -> its id, or null (reported).
  async #importToLibrary(fileName, content, folderId) {
    let parsed;
    try {
      parsed = await parseDocumentFile(content, { name: stripExtension(fileName) });
    } catch (err) {
      console.warn(`Couldn't import "${fileName}": ${err.message}`);
      await this.#api.dialogs.showError({ title: `Couldn't import "${fileName}"`, message: err.message, detail: err.detail });
      return null;
    }
    // A new project of its own, even if the same file was imported before.
    const result = await this.#createInLibrary({ ...parsed.document, id: createId() }, folderId);
    if (!result.ok) {
      await this.#api.dialogs.showError({ title: `Couldn't import "${fileName}"`, message: result.error });
      return null;
    }
    return result.id;
  }

  // File commands await dialogs; ignore new ones until the current one ends.
  async #exclusive(task) {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await task();
    } finally {
      this.#busy = false;
    }
    if (this.#failureNoticeOwed) await this.#showFailureNotice();
  }

  // Before the open project is replaced or the window goes: save it. If that
  // fails, the user chooses: try again, go anyway (the work stays as a
  // recovery snapshot) or cancel. -> true when it's fine to go.
  async #leave(action) {
    for (;;) {
      if (await this.#autosaver.flush()) return true;
      const kept = await this.#keepSnapshot();
      this.#failureNoticeOwed = false; // this dialog tells them
      const choice = await this.#api.dialogs.saveFailed({
        name: this.#name, error: this.#autosaver.lastError, action, kept,
      });
      if (choice === 'cancel') return false;
      if (choice === 'proceed') {
        console.warn(`Left "${this.#name}" with unsaved work (${kept ? 'kept as a recovery snapshot' : 'not kept'})`);
        if (kept) await this.#api.recovery.release();
        this.#ctx.snapshotKept = false; // it belongs to the next launch now
        return true;
      }
    }
  }

  async #importResult(result) {
    if (!result || result.canceled) return;
    if (!result.ok) {
      await this.#api.dialogs.showError({ title: `Couldn't import "${result.fileName}"`, message: result.error });
      return;
    }
    await this.#importContent(result.fileName, result.content, { leaveFirst: true });
  }

  async #importContent(fileName, content, { leaveFirst = false } = {}) {
    let parsed;
    try {
      parsed = await parseDocumentFile(content, { name: stripExtension(fileName) });
    } catch (err) {
      // err.detail can quote file content, so only the message is logged.
      console.warn(`Couldn't import "${fileName}": ${err.message}`);
      await this.#api.dialogs.showError({ title: `Couldn't import "${fileName}"`, message: err.message, detail: err.detail });
      return;
    }
    if (leaveFirst && !(await this.#leave('switch'))) return;
    // A new project of its own, even if the same file was imported before.
    const doc = { ...parsed.document, id: createId() };
    this.#replaceSession(doc, { projectId: null, startDirty: true });
    await this.#autosaver.flush(); // put it in the library now
  }

  // result: { id, name, content, images } from main.
  async #openLibraryResult(result, { leaveFirst = false } = {}) {
    let parsed;
    try {
      // The library's name wins: project.json's copy can be older than a rename.
      parsed = await parseProjectFile(result.content, result.images, { name: result.name });
    } catch (err) {
      console.warn(`Couldn't open project "${result.name}": ${err.message}`);
      let detail = err.detail;
      if (err.kind === 'damaged') {
        const moved = await this.#api.library.setAside(result.id);
        if (moved.ok) detail = "It's been moved to the Damaged folder inside your library. Nothing was deleted.";
      }
      await this.#api.dialogs.showError({ title: `Couldn't open "${result.name}"`, message: err.message, detail });
      return;
    }
    if (leaveFirst && !(await this.#leave('switch'))) return;
    this.#replaceSession(parsed.document, { projectId: result.id, writtenImages: Object.keys(result.images) });
  }

  // Autosave's save function. -> { ok: true, savedAt } | { ok: false, error }
  async #writeToLibrary(session) {
    const ctx = this.#ctx;
    const savedAt = new Date().toISOString();
    const { text, assetHashes } = serializeProject(session, { appVersion: this.#api.version, savedAt });
    // Each image is sent once; after that only project.json is rewritten.
    const images = {};
    for (const hash of assetHashes) {
      if (!ctx.writtenImages.has(hash)) images[hash] = assetBytes(session.document, hash);
    }
    const sentName = session.document.name;
    const result = await this.#api.library.save(ctx.projectId, {
      name: sentName, savedAt, content: text, images, folderId: ctx.projectId ? null : ctx.folderId,
    });
    if (!result.ok) return result;
    for (const hash of Object.keys(images)) ctx.writtenImages.add(hash);
    if (ctx.projectId !== result.id) {
      ctx.projectId = result.id; // created by this first save
      // Renamed while that first save was writing: pass the new name on.
      if (session.document.name !== sentName) await this.#api.library.rename(result.id, session.document.name);
      if (ctx === this.#ctx) this.#syncWindow();
    }
    return { ok: true, savedAt };
  }

  // The first failure in a row gets one dialog; retries stay quiet (the
  // title shows "not saved" until it works again). While a command is busy
  // (and may show its own dialog), the notice waits until it's done.
  async #saveFailed({ first }) {
    await this.#keepSnapshot();
    if (!first) return;
    this.#failureNoticeOwed = true;
    if (!this.#busy) await this.#showFailureNotice();
  }

  async #showFailureNotice() {
    this.#failureNoticeOwed = false;
    if (this.#autosaver.status !== 'failed') return; // fixed itself meanwhile
    await this.#api.dialogs.showMessage({
      type: 'warning',
      title: `Couldn't save "${this.#name}" to your library`,
      message: this.#autosaver.lastError,
      detail: `Acetate will keep trying on its own. Your work is safe in memory${this.#ctx.snapshotKept ? ' and kept as recovery data' : ''}. Don't quit until the title stops saying "not saved".`,
    });
  }

  // Writes the current state as a recovery snapshot (the fallback when the
  // library can't be written). -> true if it's on disk.
  async #keepSnapshot() {
    const ctx = this.#ctx;
    try {
      const content = serializeSession(this.#session, {
        appVersion: this.#api.version, savedAt: new Date().toISOString(), name: this.#name,
      });
      const result = await this.#api.recovery.write(content, ctx.projectId, this.#name);
      if (result.ok && ctx === this.#ctx) ctx.snapshotKept = true;
      return result.ok;
    } catch (err) {
      console.warn('Writing a recovery snapshot failed:', err);
      return false;
    }
  }

  #discardSnapshot() {
    if (!this.#ctx.snapshotKept) return;
    this.#ctx.snapshotKept = false;
    this.#api.recovery.discard();
  }

  // open: false for the blank stand-in when nothing is open. Opening a
  // project shows it; closing shows the launcher.
  #replaceSession(doc, { projectId, folderId = null, startDirty = false, writtenImages = [], open = true }) {
    for (const off of this.#unsubscribe) off();
    this.#session = createSession(doc, { startDirty });
    this.#ctx = { projectId, folderId, writtenImages: new Set(writtenImages), snapshotKept: false, open };
    this.#unsubscribe = [
      this.#session.on('history', () => this.#syncWindow()),
      this.#session.on('renamed', () => this.#syncWindow()),
    ];
    this.#autosaver.attach(this.#session);
    for (const listener of this.#sessionListeners) listener(this.#session);
    const view = open ? 'project' : 'launcher';
    if (view !== this.#view) this.#setView(view);
    else this.#syncWindow();
  }

  #statusChanged() {
    if (!this.#session) return; // during construction
    this.#syncWindow();
    for (const listener of this.#statusListeners) listener(this.#autosaver.status);
  }

  // Window title, plus the state main needs for menus, closing and tracking
  // which project is open.
  //   saved:            Acetate — Poster
  //   pending / saving: • Acetate — Poster        (a save is due within seconds)
  //   failed:           • Acetate — Poster (not saved)
  //   on the launcher:  Acetate — Home, with the same dot for the project
  //                     behind it, and "(Poster not saved)" if it's failing.
  #syncWindow() {
    const status = this.#autosaver.status;
    const dot = status === 'saved' ? '' : '• ';
    const onLauncher = this.#view === 'launcher';
    let suffix = '';
    if (status === 'failed') suffix = onLauncher ? ` (${this.#name} not saved)` : ' (not saved)';
    document.title = `${dot}Acetate — ${onLauncher ? 'Home' : this.#name}${suffix}`;
    this.#api.window.setDocumentState({
      saveStatus: status,
      canUndo: !onLauncher && this.#session.canUndo,
      canRedo: !onLauncher && this.#session.canRedo,
      projectId: this.#ctx.open ? this.#ctx.projectId : null,
      view: this.#view,
      projectOpen: this.#ctx.open,
    });
  }
}
