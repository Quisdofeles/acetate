// Owns the open document's session and the file commands around it:
// New, Open, Save, Save As, Undo, Redo and closing with unsaved changes.
// Talks to the main process only through window.acetate (see preload.js).

import {
  createDocument, createSession, serializeSession, parseDocumentFile, FILE_EXTENSION,
} from '../../core/index.js';

const stripExtension = (fileName) => (
  fileName.toLowerCase().endsWith(FILE_EXTENSION) ? fileName.slice(0, -FILE_EXTENSION.length) : fileName
);

export class DocumentController {
  #api;
  #session = null;
  #unsubscribe = [];
  #token = null; // main-process handle for the file on disk; null = never saved
  #fileName = null;
  #busy = false;
  #sessionListeners = new Set();

  constructor(api) {
    this.#api = api;
    this.#replaceSession(createDocument(), null, null);
  }

  get session() { return this.#session; }
  get fileName() { return this.#fileName; }

  // Called with the new session whenever New/Open replaces it.
  onSessionReplaced(listener) {
    this.#sessionListeners.add(listener);
    return () => this.#sessionListeners.delete(listener);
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
      const result = await this.#api.files.open();
      if (result.canceled) return;
      if (!result.ok) {
        await this.#api.dialogs.showError({ title: `Couldn't open "${result.fileName}"`, message: result.error });
        return;
      }
      let parsed;
      try {
        // The document name follows the filename (decided with Robert, prompt 04).
        parsed = await parseDocumentFile(result.content, { name: stripExtension(result.fileName) });
      } catch (err) {
        await this.#api.dialogs.showError({
          title: `Couldn't open "${result.fileName}"`, message: err.message, detail: err.detail,
        });
        return;
      }
      this.#replaceSession(parsed.document, result.token, result.fileName);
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
    session.markSaved({ position, savedAt, name });
    this.#token = token;
    this.#fileName = fileName;
    this.#syncWindow();
    return true;
  }

  #replaceSession(doc, token, fileName) {
    for (const off of this.#unsubscribe) off();
    this.#session = createSession(doc);
    this.#token = token;
    this.#fileName = fileName;
    this.#unsubscribe = [
      this.#session.on('dirty', () => this.#syncWindow()),
      this.#session.on('history', () => this.#syncWindow()),
    ];
    this.#syncWindow();
    for (const listener of this.#sessionListeners) listener(this.#session);
  }

  // Window title, plus the state main needs for menus and the close prompt.
  #syncWindow() {
    const { isDirty, canUndo, canRedo } = this.#session;
    document.title = `${isDirty ? '• ' : ''}Acetate — ${this.#fileName ?? 'Untitled'}`;
    this.#api.window.setDocumentState({ dirty: isDirty, canUndo, canRedo });
  }
}
