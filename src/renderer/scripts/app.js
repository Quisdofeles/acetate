'use strict';

// window.acetate is the only bridge to the main process (see preload.js).
const versionEl = document.getElementById('app-version');
versionEl.textContent = `v${window.acetate.version}`;
