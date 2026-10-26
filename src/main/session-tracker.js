'use strict';

// Keeps "which files are open" up to date, and from it the recent files list
// and the lastSession record restored on the next launch.
// Called by ipc.js when a document is opened, saved or closed (replaced by
// New), and by main.js on quit.

const { samePath } = require('./paths');

class SessionTracker {
  #appState;
  #recent;
  #addRecentDocument;
  #open = new Map(); // window key -> file path | null

  // addRecentDocument: adds to Windows' own recent documents (app.addRecentDocument).
  constructor({ appState, recent, addRecentDocument = () => {} }) {
    this.#appState = appState;
    this.#recent = recent;
    this.#addRecentDocument = addRecentDocument;
  }

  // A file was opened or saved in a window: it's now that window's document,
  // and it moves to the top of the recent list.
  async fileOpened(windowKey, filePath) {
    this.#open.set(windowKey, filePath);
    this.#addRecentDocument(filePath);
    await Promise.all([this.#recent.add(filePath), this.#persist()]);
  }

  fileSaved(windowKey, filePath) {
    return this.fileOpened(windowKey, filePath);
  }

  // The window's file was closed (e.g. New replaced it with an Untitled doc).
  async fileClosed(windowKey) {
    this.#open.set(windowKey, null);
    await this.#persist();
  }

  // On quit, record what's open right now. Windows closing as part of quitting
  // don't count as files being closed, so they still reopen next time.
  quit() {
    return this.#persist();
  }

  lastSession() {
    const files = [];
    for (const filePath of this.#open.values()) {
      if (filePath && !files.some((f) => samePath(f.path, filePath))) files.push({ path: filePath });
    }
    return { files, activeIndex: 0 };
  }

  #persist() {
    return this.#appState.setLastSession(this.lastSession());
  }
}

module.exports = { SessionTracker };
