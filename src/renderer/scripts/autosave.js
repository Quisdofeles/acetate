// Saves the open project automatically. Knows nothing about the library or
// IPC: it decides WHEN to save and calls `save(session)` to do it.
//
// Timing:
//   - SAVE_DELAY_MS after the last change (debounced), so a burst of edits
//     is one save,
//   - but never more than SAVE_MAX_WAIT_MS after the first unsaved change,
//     so long unbroken editing is still saved every few seconds,
//   - never while an undo group is open (mid-drag): it waits for the group
//     to end, checking every GROUP_RECHECK_MS.
//   - After a failure, it retries on its own (RETRY_DELAYS_MS, then every
//     last value) and keeps the work in memory. Edits don't hammer a failing
//     drive: the retry timer stays in charge until a save succeeds.
// One save at a time; changes made while one is writing are saved next.
//
// Status: 'saved' (nothing waiting), 'pending' (changes waiting for the
// timer), 'saving' (write in progress), 'failed' (last write failed; a retry
// is scheduled).

export const SAVE_DELAY_MS = 1000;
export const SAVE_MAX_WAIT_MS = 3000;
export const GROUP_RECHECK_MS = 250;
export const RETRY_DELAYS_MS = Object.freeze([2000, 5000, 10_000, 30_000]);

export class Autosaver {
  #save;
  #onStatus;
  #onFailure;
  #onSaved;
  #onClean;
  #session = null;
  #off = null;
  #timer = null;
  #pendingSince = null; // when the oldest unsaved change happened
  #running = null; // the save in progress
  #status = 'saved';
  #error = null;
  #failures = 0; // consecutive failed saves

  // save(session) -> Promise<{ ok: true, savedAt } | { ok: false, error }>
  // onStatus(status), onFailure({ error, first }), onSaved(), onClean()
  constructor({ save, onStatus = () => {}, onFailure = () => {}, onSaved = () => {}, onClean = () => {} }) {
    this.#save = save;
    this.#onStatus = onStatus;
    this.#onFailure = onFailure;
    this.#onSaved = onSaved;
    this.#onClean = onClean;
  }

  get status() { return this.#status; }
  get lastError() { return this.#error; }

  // Starts watching a session. Flush the previous one first: its pending
  // changes aren't saved by attaching another.
  attach(session) {
    this.detach();
    this.#session = session;
    this.#failures = 0;
    this.#error = null;
    this.#setStatus('saved'); // a failure belonged to the previous project
    // undo/redo/rollback all come through 'change'; markSaved doesn't.
    this.#off = session.on('change', () => this.#changed());
    if (session.isDirty) this.#changed();
  }

  detach() {
    this.#off?.();
    this.#off = null;
    this.#cancelTimer();
    this.#pendingSince = null;
    this.#session = null;
  }

  // Saves right now if anything is waiting (Ctrl+S, switching project,
  // closing, quitting), even mid-group: then the in-progress state is written
  // but still counts as unsaved. -> true once everything is on disk.
  flush() {
    this.#cancelTimer();
    return this.#run({ force: true });
  }

  #changed() {
    const session = this.#session;
    if (!session.isDirty) {
      // Undone back to what's on disk: nothing to save.
      this.#cancelTimer();
      this.#pendingSince = null;
      if (this.#status !== 'saving') this.#setStatus('saved');
      this.#onClean();
      return;
    }
    if (this.#status === 'failed') return; // the retry timer is in charge
    const now = Date.now();
    this.#pendingSince ??= now;
    this.#arm(Math.max(0, Math.min(SAVE_DELAY_MS, this.#pendingSince + SAVE_MAX_WAIT_MS - now)));
    if (this.#status !== 'saving') this.#setStatus('pending');
  }

  #arm(delayMs) {
    this.#cancelTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#run();
    }, delayMs);
  }

  #cancelTimer() {
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  async #run({ force = false } = {}) {
    while (this.#running) await this.#running;
    const session = this.#session;
    if (!session) return true;
    if (!session.isDirty) {
      this.#setStatus('saved');
      return true;
    }
    if (session.inGroup && !force) {
      this.#arm(GROUP_RECHECK_MS);
      return false;
    }
    this.#cancelTimer();
    this.#pendingSince = null;
    // Read before writing, so changes made during the write still count as unsaved.
    const position = session.inGroup ? null : session.historyPosition;
    this.#setStatus('saving');
    const attempt = this.#write(session, position);
    this.#running = attempt;
    try {
      return await attempt;
    } finally {
      if (this.#running === attempt) this.#running = null;
    }
  }

  async #write(session, position) {
    let result;
    try {
      result = await this.#save(session);
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    if (this.#session !== session) return result.ok; // replaced meanwhile

    if (result.ok) {
      // position is null for a mid-group flush: written, but not "saved".
      if (position !== null) session.markSaved({ position, savedAt: result.savedAt });
      this.#failures = 0;
      this.#error = null;
      this.#onSaved();
      if (session.isDirty) {
        this.#pendingSince = Date.now();
        this.#setStatus('pending');
        this.#arm(SAVE_DELAY_MS);
      } else {
        this.#setStatus('saved');
      }
      return true;
    }

    this.#failures++;
    this.#error = String(result.error || 'Unknown error');
    this.#setStatus('failed');
    this.#arm(RETRY_DELAYS_MS[Math.min(this.#failures, RETRY_DELAYS_MS.length) - 1]);
    this.#onFailure({ error: this.#error, first: this.#failures === 1 });
    return false;
  }

  #setStatus(status) {
    if (status === this.#status) return;
    this.#status = status;
    this.#onStatus(status);
  }
}
