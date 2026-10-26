'use strict';

// Decides what opens when Acetate launches. Pure apart from the `exists`
// callback, so it can be tested without Electron.
//
// Order of precedence:
//   1. Crash recovery (if the user chose Restore): every snapshot, newest first.
//   2. A file passed on the command line (double-click / second launch), or
//      else, with startupBehavior "restoreSession", the last session's files
//      (active one first). "launcher" mode restores nothing.
// A file already covered by a recovery snapshot is never opened again from
// disk, and missing files are skipped and reported, never fatal.

const { samePath } = require('./paths');

async function planStartup({
  snapshots = [],
  restoreRecovery = false,
  lastSession = { files: [], activeIndex: 0 },
  startupBehavior = 'restoreSession',
  requestedFile = null,
  exists,
}) {
  const open = [];
  const missing = [];
  const covered = (p) => open.some((item) => item.path && samePath(item.path, p));

  if (restoreRecovery) {
    const newestFirst = [...snapshots].sort((a, b) => b.writtenAt.localeCompare(a.writtenAt));
    for (const s of newestFirst) {
      // Two snapshots of the same file: the newest wins.
      if (s.originalPath && covered(s.originalPath)) continue;
      open.push({ kind: 'recovery', snapshotId: s.id, path: s.originalPath ?? null });
    }
  }

  let files = [];
  if (requestedFile) {
    files = [requestedFile];
  } else if (startupBehavior === 'restoreSession') {
    const list = lastSession.files.map((f) => f.path);
    const active = list[lastSession.activeIndex];
    files = active ? [active, ...list.filter((_, i) => i !== lastSession.activeIndex)] : list;
  }

  for (const filePath of files) {
    if (covered(filePath)) continue;
    if (await exists(filePath)) open.push({ kind: 'file', path: filePath });
    else missing.push(filePath);
  }
  return { open, missing };
}

module.exports = { planStartup };
