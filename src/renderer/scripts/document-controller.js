// Owns the open document's session and the file commands around it:
// startup restore, New, Open, Open Recent, Save, Save As, Undo, Redo and
// closing with unsaved changes. Talks to the main process only through
// window.acetate (see preload.js).

import {
  createDocument, createSession, serializeSession, parseDocumentFile, FILE_EXTENSION,
} from '../../core/index.js';
import { RecoverySnapshots } from './recovery-snapshots.js';

const stripExtension = (fileName) => (
  fileName.toLowerCase().endsWith(FILE_EXTENSION) ? fileName.slice(0, -FILE_EXTENSION.length) : fileName
);

const bulletList = (names) => names.map((n) => `• ${n}`).join('\n');

export class DocumentController {
  #api;
  #session = null;
  #unsubscribe = [];
  #token = null; // main-process handle for the file on disk; null = never saved
  #fileName = null;
  #busy = false;
  #sessionListeners = new Set();
  #snapshots;

  constructor(api, { recoveryIntervalSeconds }) {
    this.#api = api;
    this.#snapshots = new RecoverySnapshots(api, recoveryIntervalSeconds);
    this.#replaceSession(createDocument(), null, null);
  }

  get session() { return this.#session; }
  get fileName() { return this.#fileName; }

  setRecoveryIntervalSeconds(seconds) {
    this.#snapshots.setIntervalSeconds(seconds);
  }

  // Called with the new session whenever it's replaced.
  onSessionReplaced(listener) {
    this.#sessionListeners.add(listener);
    return () => this.#sessionListeners.delete(listener);
  }

  // Once at launch: crash recovery (main asks the user) and the last session.
  startup() {
    return this.#exclusive(async () => {
      const plan = await this.#api.startup.begin();
      const problems = [...plan.missing];
      // One document per window until tabs: main sends at most one item.
      for (const item of plan.items) {
        const isRecovery = item.kind === 'recovery';
        try {
          const name = item.fileName ? stripExtension(item.fileName) : undefined;
          const { document } = await parseDocumentFile(item.content, { name });
          this.#replaceSession(document, item.token, item.fileName, { startDirty: isRecovery });
          if (isRecovery) await this.#api.recovery.adopt(item.snapshotId);
        } catch (err) {
          console.warn(`Startup: couldn't open ${isRecovery ? 'recovered work' : 'file'} "${item.fileName ?? 'Untitled'}": ${err.message}`);
          problems.push(`${item.fileName ?? 'Unsaved work'} (${err.message})`);
        }
      }
      if (problems.length) {
        await this.#api.dialogs.showMessage({
          type: 'warning',
          title: problems.length === 1 ? "A file from your last session couldn't be opened" : "Some files from your last session couldn't be opened",
          message: bulletList(problems),
          detail: 'They may have been moved, renamed or deleted, or be on a drive that isn\'t connected.',
        });
      }
      if (plan.notOpened.length) {
        await this.#api.dialogs.showMessage({
          type: 'info',
          title: 'Acetate shows one document at a time for now',
          message: bulletList(plan.notOpened),
          detail: 'These were also open. Saved files are in File → Open Recent. Unrecovered work will be offered again next time Acetate starts.',
        });
      }
    });
  }

  newDocument() {
    return this.#exclusive(async () => {
      if (!(await this.#confirmDiscard())) return;
      this.#replaceSession(createDocument(), null, null);
    });
  }

  open() {
    return this.#exclusive(async () => {
      if (!(await this.#confirmDiscard())) return;
      await this.#openResult(await this.#api.files.open());
    });
  }

  // From File → Open Recent. Main checks the file exists (and offers to drop
  // it from the list) before we ask about unsaved changes.
  openRecent(id) {
    return this.#exclusive(async () => {
      const result = await this.#api.recent.open(id);
      if (result.canceled) return;
      if (result.ok && !(await this.#confirmDiscard())) return;
      await this.#openResult(result);
    });
  }

  // A file passed to a second launch of Acetate (main already read it).
  openFromSystem(result) {
    return this.#exclusive(async () => {
      if (result?.ok && !(await this.#confirmDiscard())) return;
      await this.#openResult(result);
    });
  }

  save() {
    return this.#exclusive(() => this.#save({ chooseLocation: false }));
  }

  saveAs() {
    return this.#exclusive(() => this.#save({ chooseLocation: true }));
  }

  undo() {
    if (!this.#busy && this.#session.canUndo) this.#session.undo();
  }

  redo() {
    if (!this.#busy && this.#session.canRedo) this.#session.redo();
  }

  // Main asks this when the window is closing with unsaved changes.
  requestClose() {
    return this.#exclusive(async () => {
      if (await this.#confirmDiscard()) this.#api.window.close();
    });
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
  }

  // Takes a read result from main and makes it the open document.
  async #openResult(result) {
    if (!result || result.canceled) return;
    if (!result.ok) {
      await this.#api.dialogs.showError({ title: `Couldn't open "${result.fileName}"`, message: result.error });
      return;
    }
    let parsed;
    try {
      // The document name follows the filename (decided with Robert, prompt 04).
      parsed = await parseDocumentFile(result.content, { name: stripExtension(result.fileName) });
    } catch (err) {
      // err.detail can quote file content, so only the message is logged.
      console.warn(`Couldn't open "${result.fileName}": ${err.message}`);
      await this.#api.dialogs.showError({
        title: `Couldn't open "${result.fileName}"`, message: err.message, detail: err.detail,
      });
      return;
    }
    this.#replaceSession(parsed.document, result.token, result.fileName);
  }

  // True when it's fine to throw the current document away.
  async #confirmDiscard() {
    if (!this.#session.isDirty) return true;
    const choice = await this.#api.dialogs.confirmUnsaved(this.#fileName ?? 'Untitled');
    if (choice === 'save') return this.#save({ chooseLocation: false });
    return choice === 'dontSave';
  }

  // Returns true when the file was written.
  async #save({ chooseLocation }) {
    let token = this.#token;
    let fileName = this.#fileName;
    if (!token || chooseLocation) {
      const choice = await this.#api.files.chooseSavePath(this.#session.document.name);
      if (choice.canceled) return false;
      ({ token, fileName } = choice);
    }
    const session = this.#session;
    const position = session.historyPosition;
    const savedAt = new Date().toISOString();
    const name = stripExtension(fileName);
    const content = serializeSession(session, { appVersion: this.#api.version, savedAt, name });
    const result = await this.#api.files.write(token, content);
    if (!result.ok) {
      await this.#api.dialogs.showError({ title: `Couldn't save "${fileName}"`, message: result.error });
      return false;
    }
    this.#token = token;
    this.#fileName = fileName;
    // Clears the unsaved flag, which also deletes the recovery snapshot.
    session.markSaved({ position, savedAt, name });
    this.#syncWindow();
    return true;
  }

  #replaceSession(doc, token, fileName, { startDirty = false } = {}) {
    for (const off of this.#unsubscribe) off();
    this.#session = createSession(doc, { startDirty });
    this.#token = token;
    this.#fileName = fileName;
    this.#unsubscribe = [
      this.#session.on('dirty', () => this.#syncWindow()),
      this.#session.on('history', () => this.#syncWindow()),
    ];
    this.#snapshots.attach(this.#session, () => this.#token);
    this.#syncWindow();
    for (const listener of this.#sessionListeners) listener(this.#session);
  }

  // Window title, plus the state main needs for menus, the close prompt and
  // tracking which file is open.
  #syncWindow() {
    const { isDirty, canUndo, canRedo } = this.#session;
    document.title = `${isDirty ? '• ' : ''}Acetate — ${this.#fileName ?? 'Untitled'}`;
    this.#api.window.setDocumentState({ dirty: isDirty, canUndo, canRedo, fileToken: this.#token });
  }
}
