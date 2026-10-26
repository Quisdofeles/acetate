'use strict';

const path = require('node:path');

// Windows paths are case-insensitive, so C:\A.acet and c:\a.ACET are one file.
function samePath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  if (platform === 'win32') return path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase();
  return path.resolve(a) === path.resolve(b);
}

// The first .acet file in a command line (for double-click opening and for a
// second launch while Acetate is running). Ignores switches.
function acetFileFromArgv(argv, cwd = process.cwd()) {
  const candidates = argv.slice(1).filter((arg) => !arg.startsWith('-') && arg.toLowerCase().endsWith('.acet'));
  return candidates.length ? path.resolve(cwd, candidates[candidates.length - 1]) : null;
}

module.exports = { samePath, acetFileFromArgv };
