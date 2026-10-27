'use strict';

// Decides what opens when Acetate launches. Pure apart from the
// `projectExists` callback, so it can be tested without Electron.
//
// Order of precedence:
//   1. Crash recovery (if the user chose Restore): every snapshot, newest first.
//   2. An .acet file passed on the command line (double-click), imported as a
//      new project, or else, with startupBehavior "restoreSession", the last
//      session's projects (active one first). "launcher" mode restores nothing.
// A project already covered by a recovery snapshot isn't opened again, and
// projects no longer in the library (trashed) are skipped silently.

async function planStartup({
  snapshots = [],
  restoreRecovery = false,
  lastSession = { projects: [], activeIndex: 0 },
  startupBehavior = 'restoreSession',
  requestedFile = null,
  projectExists,
}) {
  const open = [];
  const covered = (id) => open.some((item) => item.projectId === id);

  if (restoreRecovery) {
    const newestFirst = [...snapshots].sort((a, b) => b.writtenAt.localeCompare(a.writtenAt));
    for (const s of newestFirst) {
      // Two snapshots of the same project: the newest wins.
      if (s.projectId && covered(s.projectId)) continue;
      open.push({ kind: 'recovery', snapshotId: s.id, projectId: s.projectId ?? null });
    }
  }

  if (requestedFile) {
    open.push({ kind: 'import', path: requestedFile });
  } else if (startupBehavior === 'restoreSession') {
    const ids = lastSession.projects.map((p) => p.id);
    const active = ids[lastSession.activeIndex];
    const ordered = active ? [active, ...ids.filter((_, i) => i !== lastSession.activeIndex)] : ids;
    for (const id of ordered) {
      if (!covered(id) && await projectExists(id)) open.push({ kind: 'project', projectId: id });
    }
  }
  return { open };
}

module.exports = { planStartup };
