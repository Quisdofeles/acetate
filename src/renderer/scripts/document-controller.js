// Owns the open project's session and the commands around it: startup
// restore, New, Import, Open Recent, Save Now, Duplicate, Export, Undo,
// Redo, closing and reloading. Saving is automatic (autosave.js) into the
// library; there are no save dialogs. Talks to the main process only
// through window.acetate (see preload.js).

import {
  createDocument, createId, createSession, serializeDocument, serializeSession, serializeProject,
  parseDocumentFile, parseProjectFile, assetBytes, FILE_EXTENSION,
} from '../../core/index.js';
import { Autosaver } from './autosave.js';

const stripExtension = (fileName) => (
  fileName.toLowerCase().endsWith(FILE_EXTENSION) ? fileName.slice(0, -FILE_EXTENSION.length) : fileName
);

const bulletList = (names) => names.map((n) => `• ${n}`).join('\n');

// Same rules as validateName in src/main/library-index.js, for a project
// that isn't in the library yet (main checks the rest). -> clean name, or throws.
const MAX_NAME_LENGTH = 200;
function cleanProjectName(name) {
  const trimmed = String(name ?? '').trim();
  if (trimmed === '') throw new Error("Project name can't be empty.");
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`Project name can't be longer than ${MAX_NAME_LENGTH} characters.`);
  return trimmed;
}

export class DocumentController {
  #api;
  #session = null;
  // Per open project: { projectId (null until its first save creates it),
  // writtenImages (hashes already in its folder), snapshotKept }
  #ctx = null;
  #unsubscribe = [];
  #busy = false;
  #failureNoticeOwed = false;
  #sessionListeners = new Set();
  #statusListeners = new Set();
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
    this.#replaceSession(createDocument(), { projectId: null });
  }

  get session() { return this.#session; }
  get projectId() { return this.#ctx.projectId; }
  get saveStatus() { return this.#autosaver.status; }
  get saveError() { return this.#autosaver.lastError; }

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

  newProject() {
    return this.#exclusive(async () => {
      if (!(await this.#leave('switch'))) return;
      this.#replaceSession(createDocument(), { projectId: null });
    });
  }

  // File → Import .acet…: a copy goes into the library as a new project.
  // The original file is never touched.
  importFile() {
    return this.#exclusive(async () => {
      const result = await this.#api.files.import();
      if (result.canceled) return;
      await this.#importResult(result);
    });
  }

  // An .acet given to a second launch of Acetate (main already read it).
  importFromSystem(result) {
    return this.#exclusive(() => this.#importResult(result));
  }

  // File → Open Recent.
  openProject(id) {
    return this.#exclusive(async () => {
      if (id === this.#ctx.projectId) return;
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

  // File → Rename Project…. Not a design edit: no undo step, nothing to
  // autosave. A project not in the library yet keeps the name for when its
  // first change creates it. -> true if renamed.
  renameProject(name) {
    let renamed = false;
    return this.#exclusive(async () => {
      let clean;
      try {
        if (this.#ctx.projectId) {
          const result = await this.#api.library.rename(this.#ctx.projectId, name);
          if (!result.ok) throw new Error(result.error);
          clean = result.name;
        } else {
          clean = cleanProjectName(name);
        }
      } catch (err) {
        await this.#api.dialogs.showError({ title: "Couldn't rename the project", message: err.message });
        return;
      }
      this.#session.rename(clean);
      renamed = true;
    }).then(() => renamed);
  }

  // File → Export .acet…: one self-contained file to share.
  exportFile() {
    return this.#exclusive(async () => {
      const choice = await this.#api.files.chooseExportPath(this.#name);
      if (choice.canceled) return;
      // The design as it is now. Undo-only images aren't needed by whoever opens it.
      const content = serializeDocument(this.#session.document, {
        appVersion: this.#api.version, savedAt: new Date().toISOString(),
      });
      const result = await this.#api.files.write(choice.token, content);
      if (!result.ok) await this.#api.dialogs.showError({ title: `Couldn't export "${choice.fileName}"`, message: result.error });
    });
  }

  undo() {
    if (!this.#busy && this.#session.canUndo) this.#session.undo();
  }

  redo() {
    if (!this.#busy && this.#session.canRedo) this.#session.redo();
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
      name: sentName, savedAt, content: text, images,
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

  #replaceSession(doc, { projectId, startDirty = false, writtenImages = [] }) {
    for (const off of this.#unsubscribe) off();
    this.#session = createSession(doc, { startDirty });
    this.#ctx = { projectId, writtenImages: new Set(writtenImages), snapshotKept: false };
    this.#unsubscribe = [
      this.#session.on('history', () => this.#syncWindow()),
      this.#session.on('renamed', () => this.#syncWindow()),
    ];
    this.#autosaver.attach(this.#session);
    this.#syncWindow();
    for (const listener of this.#sessionListeners) listener(this.#session);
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
  #syncWindow() {
    const { canUndo, canRedo } = this.#session;
    const status = this.#autosaver.status;
    const dot = status === 'saved' ? '' : '• ';
    const suffix = status === 'failed' ? ' (not saved)' : '';
    document.title = `${dot}Acetate — ${this.#name}${suffix}`;
    this.#api.window.setDocumentState({ saveStatus: status, canUndo, canRedo, projectId: this.#ctx.projectId });
  }
}
