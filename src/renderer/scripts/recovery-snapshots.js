// Writes crash-recovery snapshots of the open document while it has unsaved
// changes. Not autosave: snapshots go to the app data folder, never the
// user's file.
//
// Timing:
//   - When the document goes from saved to unsaved, the FIRST snapshot is
//     written FIRST_SNAPSHOT_DELAY_MS after that first change (not reset by
//     further edits), so an early crash still has something to restore.
//   - After that, a snapshot is written `interval` seconds after the last
//     change (debounced), and at least every 5 × interval during long
//     unbroken editing, so constant work is never left unprotected.
// When the document has no unsaved changes any more (saved, or undone back to
// the saved point), the snapshot is deleted, and the next edit starts over
// with a quick first snapshot.

import { serializeSession } from '../../core/index.js';

export const FIRST_SNAPSHOT_DELAY_MS = 5_000;
const MAX_WAIT_FACTOR = 5;
const RETRY_AFTER_FAILURE_MS = 30_000;

export class RecoverySnapshots {
  #api;
  #intervalMs;
  #session = null;
  #getFileToken = () => null;
  #offs = [];
  #timer = null;
  #pendingSince = null; // when the first unsnapshotted change happened
  #firstPending = false; // the quick first snapshot is scheduled and not yet written

  constructor(api, intervalSeconds) {
    this.#api = api;
    this.#intervalMs = intervalSeconds * 1000;
  }

  setIntervalSeconds(seconds) {
    this.#intervalMs = seconds * 1000;
  }

  // Starts watching a session. The previous session's snapshot is deleted:
  // it was saved or deliberately discarded before being replaced.
  attach(session, getFileToken) {
    this.detach();
    this.#api.recovery.discard();
    this.#session = session;
    this.#getFileToken = getFileToken;
    this.#offs = [
      // While the quick first snapshot is pending, edits don't push it back.
      session.on('change', () => { if (session.isDirty && !this.#firstPending) this.#schedule(); }),
      // Fires after 'change' for the edit that made the document unsaved, so
      // this replaces the normal timer that edit just set.
      session.on('dirty', ({ dirty }) => {
        if (dirty) {
          this.#firstPending = true;
          this.#schedule(FIRST_SNAPSHOT_DELAY_MS);
        } else {
          this.#cancel();
          this.#api.recovery.discard();
        }
      }),
    ];
    if (session.isDirty) this.#schedule();
  }

  detach() {
    for (const off of this.#offs) off();
    this.#offs = [];
    this.#cancel();
    this.#session = null;
  }

  #cancel() {
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#pendingSince = null;
    this.#firstPending = false;
  }

  #schedule(delayMs = this.#intervalMs) {
    const now = Date.now();
    this.#pendingSince ??= now;
    const deadline = this.#pendingSince + this.#intervalMs * MAX_WAIT_FACTOR;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#write(), Math.max(0, Math.min(delayMs, deadline - now)));
  }

  async #write() {
    this.#timer = null;
    this.#pendingSince = null;
    this.#firstPending = false;
    const session = this.#session;
    if (!session?.isDirty) return;
    try {
      const content = serializeSession(session, {
        appVersion: this.#api.version,
        savedAt: new Date().toISOString(),
        name: session.document.name,
      });
      const result = await this.#api.recovery.write(content, this.#getFileToken());
      if (!result.ok) throw new Error(result.error);
    } catch (err) {
      // Never interrupt the user over a snapshot; just try again later.
      console.warn('Recovery snapshot failed, will retry:', err);
      if (this.#session === session && session.isDirty && !this.#timer) this.#schedule(RETRY_AFTER_FAILURE_MS);
    }
  }
}
