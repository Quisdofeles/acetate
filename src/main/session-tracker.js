'use strict';

// Keeps "which project is open in which window" up to date, and from it the
// lastSession record restored on the next launch and each project's
// lastOpenedAt in the library (which orders Open Recent).
// Called by ipc.js when a window's project changes, and by main.js on quit.

class SessionTracker {
  #appState;
  #library;
  #open = new Map(); // window key -> project id | null

  constructor({ appState, library }) {
    this.#appState = appState;
    this.#library = library;
  }

  // A project became a window's document (opened, created by its first
  // save, imported, duplicated or restored).
  async projectOpened(windowKey, projectId) {
    this.#open.set(windowKey, projectId);
    await Promise.all([this.#library.markOpened(projectId), this.#persist()]);
  }

  // The window's project was replaced by an Untitled one (New).
  async projectClosed(windowKey) {
    this.#open.set(windowKey, null);
    await this.#persist();
  }

  isOpen(projectId) {
    return [...this.#open.values()].includes(projectId);
  }

  // On quit, record what's open right now. Windows closing as part of quitting
  // don't count as projects being closed, so they still reopen next time.
  quit() {
    return this.#persist();
  }

  lastSession() {
    const projects = [];
    for (const id of this.#open.values()) {
      if (id && !projects.some((p) => p.id === id)) projects.push({ id });
    }
    return { projects, activeIndex: 0 };
  }

  #persist() {
    return this.#appState.setLastSession(this.lastSession());
  }
}

module.exports = { SessionTracker };
