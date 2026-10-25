'use strict';

const { contextBridge } = require('electron');

// main.js passes the version as a command-line switch because a sandboxed
// preload has no file system access to read package.json.
function readVersion() {
  const prefix = '--acetate-version=';
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : 'unknown';
}

contextBridge.exposeInMainWorld('acetate', {
  version: readVersion(),
});
