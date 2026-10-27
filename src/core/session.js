// ==========================================================================
// DOCUMENT SESSION: one open document and the only way to change it.
// --------------------------------------------------------------------------
// The session owns the document, applies every change through mutations.js,
// and keeps the undo/redo history and the unsaved-changes flag.
//
// It has one method per mutation (session.addNode(...), session.moveNode(...)
// and so on) generated from mutations.js, so a new mutation is picked up
// automatically once inverse.js knows how to reverse it.
//
// Only the document is tracked. Selection, zoom and other view state must
// never go through here.
// ==========================================================================

import { ModelError } from './errors.js';
import { findAssetHashes } from './assets.js';
import { invertRecord, isNoop } from './inverse.js';
import * as mutations from './mutations.js';
import { createDocument } from './factory.js';
import { validateDocument } from './validate.js';

// How many undo steps are kept. Older steps drop off the bottom.
export const HISTORY_LIMIT = 200;

export const SESSION_EVENTS = Object.freeze(['change', 'history', 'dirty', 'saved', 'renamed']);

export class DocumentSession {
  #doc;
  #limit;
  #undo = []; // steps: { id, label, records }
  #redo = [];
  // Each step id names the document state after that step. The state with no
  // steps below it is #baseId; dropping old steps moves the base up.
  #nextId = 1;
  #baseId = 0;
  #savedId = 0;
  #pending = null; // records applied inside an open group
  #groupLabel = null;
  #groupMarks = []; // start index in #pending for each nested group
  #listeners = new Map(SESSION_EVENTS.map((e) => [e, new Set()]));
  #lastDirty = false;
  #lastHistory = '';
  #onListenerError;

  // Options:
  //   historyLimit     undo steps kept (default HISTORY_LIMIT; Infinity allowed)
  //   onListenerError  called with any error a listener throws (default: re-throw
  //                    it on its own microtask so it still surfaces as uncaught)
  //   startDirty       start with unsaved changes, e.g. work restored from a crash
  //                    snapshot, which isn't what's in the file on disk
  constructor(doc = createDocument(), {
    historyLimit = HISTORY_LIMIT, onListenerError = rethrowLater, startDirty = false,
  } = {}) {
    if (!(Number.isInteger(historyLimit) && historyLimit >= 0) && historyLimit !== Infinity) {
      throw new ModelError('historyLimit must be a whole number of 0 or more, or Infinity');
    }
    validateDocument(doc);
    // The session owns its copy, so no outside reference can change it.
    this.#doc = structuredClone(doc);
    this.#limit = historyLimit;
    this.#onListenerError = onListenerError;
    // -1 is never a step id, so the saved state is unreachable until a save.
    if (startDirty) this.#savedId = -1;
    this.#lastDirty = this.isDirty;
    this.#lastHistory = this.#historyKey();
  }

  // Live document. Read-only: change it only through session methods.
  get document() { return this.#doc; }
  get historyLimit() { return this.#limit; }
  get inGroup() { return this.#groupMarks.length > 0; }
  get canUndo() { return !this.inGroup && this.#undo.length > 0; }
  get canRedo() { return !this.inGroup && this.#redo.length > 0; }
  get undoLabel() { return this.canUndo ? this.#undo.at(-1).label : null; }
  get redoLabel() { return this.canRedo ? this.#redo.at(-1).label : null; }
  get undoCount() { return this.#undo.length; }
  get redoCount() { return this.#redo.length; }

  // True when the document differs from the last saved (or opened) state.
  get isDirty() {
    return this.#currentId() !== this.#savedId || (this.#pending?.length ?? 0) > 0;
  }

  // An opaque marker for the current point in history. Saving reads it before
  // serializing and passes it to markSaved, so edits made while the file was
  // being written still count as unsaved.
  get historyPosition() {
    if (this.inGroup) throw new ModelError("Can't read the history position while a group is open");
    return this.#currentId();
  }

  // Saving calls this once the file is written. `savedAt` and `name` are the
  // values that went into the file: they're set directly, outside the undo
  // history, because they describe the file rather than the design.
  markSaved({ position = this.historyPosition, savedAt, name } = {}) {
    if (this.inGroup) throw new ModelError("Can't mark saved while a group is open");
    if (savedAt !== undefined) {
      if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) {
        throw new ModelError('savedAt must be an ISO date string');
      }
      this.#doc.modifiedAt = savedAt;
    }
    if (name !== undefined) {
      if (typeof name !== 'string') throw new ModelError('name must be a string');
      this.#doc.name = name;
    }
    this.#savedId = position;
    this.#emit('saved', { savedAt: this.#doc.modifiedAt, name: this.#doc.name });
    this.#notify(null);
  }

  // Renames the document outside the undo history: the name belongs to the
  // project (the library), not the design, so it isn't an undo step and
  // doesn't make the document unsaved. Fires 'renamed' { name }.
  rename(name) {
    if (typeof name !== 'string' || name.trim() === '') throw new ModelError('name must be a non-empty string');
    if (name === this.#doc.name) return;
    this.#doc.name = name;
    this.#emit('renamed', { name });
  }

  // Asset hashes needed by the document OR by anything undo/redo could bring
  // back (e.g. a deleted image node held in a removeNode record). Saving keeps
  // exactly these, so an undo after saving never loses an image.
  assetHashesInUse() {
    const found = findAssetHashes(this.#doc.pages);
    for (const step of [...this.#undo, ...this.#redo]) findAssetHashes(step.records, found);
    if (this.#pending) findAssetHashes(this.#pending, found);
    return found;
  }

  undo() {
    if (this.inGroup) throw new ModelError("Can't undo while a group is open");
    const step = this.#undo.pop();
    if (!step) return false;
    step.records = this.#revert(step.records);
    this.#redo.push(step);
    this.#notify({ action: 'undo', label: step.label, records: step.records });
    return true;
  }

  redo() {
    if (this.inGroup) throw new ModelError("Can't redo while a group is open");
    const step = this.#redo.pop();
    if (!step) return false;
    step.records = this.#revert(step.records);
    this.#undo.push(step);
    this.#notify({ action: 'redo', label: step.label, records: step.records });
    return true;
  }

  // Everything applied between beginGroup and endGroup becomes one undo step.
  // Groups can nest; only the outermost one creates the step.
  beginGroup(label = 'group') {
    if (!this.inGroup) {
      this.#pending = [];
      this.#groupLabel = label;
    }
    this.#groupMarks.push(this.#pending.length);
  }

  endGroup() {
    if (!this.inGroup) throw new ModelError('endGroup called with no open group');
    this.#groupMarks.pop();
    if (this.inGroup) return;
    const records = this.#pending;
    this.#pending = null;
    if (records.length > 0) this.#commit(records, this.#groupLabel);
    this.#notify(null);
  }

  // Reverses everything since the matching beginGroup and closes that group.
  cancelGroup() {
    if (!this.inGroup) throw new ModelError('cancelGroup called with no open group');
    const mark = this.#groupMarks.pop();
    const undone = this.#pending.splice(mark);
    const records = this.#revert(undone);
    if (!this.inGroup) this.#pending = null;
    this.#notify(records.length ? { action: 'rollback', label: this.#groupLabel, records } : null);
  }

  // Runs fn as one undo step. If fn throws, every change it made is rolled
  // back and the error is re-thrown. fn must be synchronous.
  group(label, fn) {
    if (typeof label === 'function') [label, fn] = ['group', label];
    this.beginGroup(label);
    let result;
    try {
      result = fn(this);
      if (typeof result?.then === 'function') {
        throw new ModelError('group() callbacks must be synchronous');
      }
    } catch (err) {
      this.cancelGroup();
      throw err;
    }
    this.endGroup();
    return result;
  }

  // Subscribe to 'change', 'history' or 'dirty'. Returns an unsubscribe function.
  //   change:  { action: 'apply' | 'undo' | 'redo' | 'rollback', label, records, inGroup }
  //   history: { canUndo, canRedo, undoLabel, redoLabel }   (only when one of these changes)
  //   dirty:   { dirty }                                     (only when it flips)
  on(event, listener) {
    const set = this.#listeners.get(event);
    if (!set) throw new ModelError(`Unknown session event "${event}"`);
    set.add(listener);
    return () => set.delete(listener);
  }

  // Generated per mutation, see the static block below.
  #apply(name, args) {
    const record = mutations[name](this.#doc, ...args);
    if (isNoop(record)) return structuredClone(record);
    if (this.inGroup) {
      this.#pending.push(record);
    } else {
      this.#commit([record], name);
    }
    this.#notify({ action: 'apply', label: this.inGroup ? this.#groupLabel : name, records: [record] });
    // A copy, so callers can read ids etc. without holding history's data.
    return structuredClone(record);
  }

  static {
    for (const name of Object.keys(mutations)) {
      this.prototype[name] = function (...args) { return this.#apply(name, args); };
    }
  }

  #commit(records, label) {
    this.#undo.push({ id: this.#nextId++, label, records });
    this.#redo = [];
    while (this.#undo.length > this.#limit) this.#baseId = this.#undo.shift().id;
  }

  #currentId() {
    return this.#undo.length ? this.#undo.at(-1).id : this.#baseId;
  }

  // Reverses records newest-first and returns the records that reverse those.
  // If anything fails midway, puts back what was already reversed so the
  // document is never left half-changed.
  #revert(records) {
    const reversed = [];
    try {
      for (let i = records.length - 1; i >= 0; i--) reversed.push(invertRecord(this.#doc, records[i]));
    } catch (err) {
      for (let i = reversed.length - 1; i >= 0; i--) invertRecord(this.#doc, reversed[i]);
      throw err;
    }
    return reversed;
  }

  #historyKey() {
    return JSON.stringify([this.canUndo, this.canRedo, this.undoLabel, this.redoLabel]);
  }

  #notify(change) {
    if (change) {
      this.#emit('change', structuredClone({ ...change, inGroup: this.inGroup }));
    }
    const historyKey = this.#historyKey();
    if (historyKey !== this.#lastHistory) {
      this.#lastHistory = historyKey;
      const { canUndo, canRedo, undoLabel, redoLabel } = this;
      this.#emit('history', { canUndo, canRedo, undoLabel, redoLabel });
    }
    const dirty = this.isDirty;
    if (dirty !== this.#lastDirty) {
      this.#lastDirty = dirty;
      this.#emit('dirty', { dirty });
    }
  }

  // A throwing listener mustn't break the session or stop other listeners,
  // so its error is handed off and dealt with outside this loop.
  #emit(event, detail) {
    for (const listener of this.#listeners.get(event)) {
      try {
        listener(detail);
      } catch (err) {
        this.#onListenerError(err);
      }
    }
  }
}

function rethrowLater(err) {
  queueMicrotask(() => { throw err; });
}

export function createSession(doc, options) {
  return new DocumentSession(doc, options);
}
