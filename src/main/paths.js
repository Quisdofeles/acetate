'use strict';

const path = require('node:path');

// The first .acet file in a command line (for double-click importing and for
// a second launch while Acetate is running). Ignores switches.
function acetFileFromArgv(argv, cwd = process.cwd()) {
  const candidates = argv.slice(1).filter((arg) => !arg.startsWith('-') && arg.toLowerCase().endsWith('.acet'));
  return candidates.length ? path.resolve(cwd, candidates[candidates.length - 1]) : null;
}

module.exports = { acetFileFromArgv };
