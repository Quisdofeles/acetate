'use strict';

// A small rotating log file: <userData>/logs/acetate.log (+ .1, .2).
// Plain Node (no Electron) so it can be tested on its own.
//
// Rules: logging must never crash or slow the app, so every write is async,
// queued, and any failure is swallowed silently. Document content is never
// logged, and file paths are scrubbed down to file names (see scrubPaths).

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const LEVELS = ['info', 'warn', 'error'];
const DEFAULT_MAX_BYTES = 1024 * 1024; // rotate at ~1 MB
const DEFAULT_MAX_FILES = 3; // acetate.log, acetate.1.log, acetate.2.log
const MAX_PENDING = 500; // lines queued while the disk is slow; beyond this, drop
const MAX_MESSAGE_CHARS = 8000;

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Builds a function that removes private detail from log text:
//   - full paths to Acetate files become just the file name (Poster.acet)
//   - the app's own folder becomes <app> (keeps stack traces short)
//   - the user's home folder becomes ~
function makeScrubber({ appRoot = null, homeDir = os.homedir() } = {}) {
  const replacements = [];
  const addFolder = (folder, label) => {
    if (!folder) return;
    // Longest form first, so a file:// URL is replaced whole, not just its path part.
    const variants = new Set([pathToFileURL(folder).href, folder, folder.replace(/\\/g, '/')]);
    for (const v of variants) replacements.push([new RegExp(escapeRegExp(v), 'gi'), label]);
  };
  addFolder(appRoot, '<app>');
  // Document paths: drive or UNC path ending in an Acetate file -> file name only.
  const docPath = /(?:[A-Za-z]:|\\\\[^\\/\s'"]+)[\\/][^'"\n\r<>|*?]*?[\\/]([^\\/'"\n\r<>|*?]+\.(?:acet|acetate-tmp))/gi;
  const home = homeDir ? new RegExp(escapeRegExp(homeDir), 'gi') : null;
  return (text) => {
    let out = String(text).replace(docPath, '$1');
    for (const [pattern, label] of replacements) out = out.replace(pattern, label);
    return home ? out.replace(home, '~') : out;
  };
}

function describeError(error) {
  if (!error) return '';
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`;
  return String(error);
}

// "2026-10-25T12:00:00.000Z WARN  [main] message"; continuation lines (stack
// traces, multi-line messages) are indented so each entry reads as a block.
function formatLine({ time, level, source, message, error }) {
  const body = [String(message ?? ''), describeError(error)].filter(Boolean).join('\n').slice(0, MAX_MESSAGE_CHARS);
  const [first, ...rest] = body.split(/\r?\n/);
  const head = `${time.toISOString()} ${level.toUpperCase().padEnd(5)} [${source}] ${first}`;
  return `${[head, ...rest.map((l) => `    ${l.trim()}`)].join('\n')}\n`;
}

class Logger {
  #dir = null;
  #file = null;
  #maxBytes;
  #maxFiles;
  #fsImpl;
  #now;
  #scrub = (t) => t;
  #queue = Promise.resolve();
  #pending = 0;
  #size = null; // current log size in bytes; null = re-check from disk
  #early = []; // lines logged before configure()

  constructor({ dir, maxBytes = DEFAULT_MAX_BYTES, maxFiles = DEFAULT_MAX_FILES, fsImpl = fs, now = () => new Date(), appRoot, homeDir } = {}) {
    this.#maxBytes = maxBytes;
    this.#maxFiles = maxFiles;
    this.#fsImpl = fsImpl;
    this.#now = now;
    if (dir) this.configure({ dir, appRoot, homeDir });
  }

  get dir() { return this.#dir; }
  get file() { return this.#file; }

  configure({ dir, appRoot = null, homeDir }) {
    this.#dir = dir;
    this.#file = path.join(dir, 'acetate.log');
    this.#scrub = makeScrubber({ appRoot, homeDir });
    const early = this.#early;
    this.#early = [];
    for (const entry of early) this.write(entry.level, entry.source, entry.message, entry.error, entry.time);
  }

  info(source, message, error) { this.write('info', source, message, error); }
  warn(source, message, error) { this.write('warn', source, message, error); }
  error(source, message, error) { this.write('error', source, message, error); }

  write(level, source, message, error, time = this.#now()) {
    try {
      if (!LEVELS.includes(level)) level = 'info';
      if (!this.#file) {
        if (this.#early.length < 200) this.#early.push({ level, source, message, error, time });
        return;
      }
      if (this.#pending >= MAX_PENDING) return;
      const line = this.#scrub(formatLine({ time, level, source, message, error }));
      this.#pending++;
      this.#queue = this.#queue
        .then(() => this.#append(line))
        .catch(() => { this.#size = null; }) // give up on this line quietly
        .finally(() => { this.#pending--; });
    } catch {
      // Logging must never throw into the caller.
    }
  }

  // Resolves when everything queued so far is written (or given up on).
  flush() {
    return this.#queue;
  }

  async #append(line) {
    if (this.#size === null) {
      await this.#fsImpl.mkdir(this.#dir, { recursive: true });
      try {
        this.#size = (await this.#fsImpl.stat(this.#file)).size;
      } catch {
        this.#size = 0;
      }
    }
    const bytes = Buffer.byteLength(line);
    if (this.#size > 0 && this.#size + bytes > this.#maxBytes) await this.#rotate();
    await this.#fsImpl.appendFile(this.#file, line, 'utf8');
    this.#size += bytes;
  }

  // acetate.log -> acetate.1.log -> acetate.2.log -> deleted
  async #rotate() {
    const nameFor = (i) => path.join(this.#dir, i === 0 ? 'acetate.log' : `acetate.${i}.log`);
    await this.#fsImpl.unlink(nameFor(this.#maxFiles - 1)).catch(() => {});
    for (let i = this.#maxFiles - 2; i >= 0; i--) {
      await this.#fsImpl.rename(nameFor(i), nameFor(i + 1)).catch(() => {});
    }
    this.#size = 0;
  }
}

// Lets through at most `max` messages per `windowMs`. Used per window for
// messages sent from the page, so an error loop can't flood the log.
class RateLimiter {
  #max;
  #windowMs;
  #now;
  #windowStart = -Infinity;
  #count = 0;
  #dropped = 0;

  constructor({ max = 20, windowMs = 10_000, now = () => Date.now() } = {}) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  get windowMs() { return this.#windowMs; }

  // Returns how many messages were dropped since last asked, and resets it.
  takeDropped() {
    const n = this.#dropped;
    this.#dropped = 0;
    return n;
  }

  // -> { allowed, droppedBefore }: droppedBefore is how many were dropped in
  // the previous window (reported once, with the first message let through).
  take() {
    const now = this.#now();
    let droppedBefore = 0;
    if (now - this.#windowStart >= this.#windowMs) {
      droppedBefore = this.#dropped;
      this.#dropped = 0;
      this.#windowStart = now;
      this.#count = 0;
    }
    if (this.#count >= this.#max) {
      this.#dropped++;
      return { allowed: false, droppedBefore: 0 };
    }
    this.#count++;
    return { allowed: true, droppedBefore };
  }
}

// The app-wide logger. main.js configures it once the single-instance lock is held.
const log = new Logger();

module.exports = { Logger, RateLimiter, formatLine, makeScrubber, log };
