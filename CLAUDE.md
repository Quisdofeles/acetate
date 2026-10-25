# Acetate — CLAUDE.md

Single source of truth for this project. Read it at the start of every session. Update it at the end of every prompt.

## The app
Acetate is a HALFWIT Studios desktop design app by Robert Book. It replaces Figma Design for his own graphic design work. It's fully offline, with no accounts, cloud, subscription, collaboration, plugins or AI. Windows first. Polished and stable enough to daily drive and, maybe later, sell.

## Stack (locked)
- Electron + vanilla HTML, CSS and JavaScript. No frameworks, bundlers or TypeScript.
- Secure Electron: contextIsolation on, nodeIntegration off, sandbox on, everything through preload/contextBridge.
- Fully offline. Fonts will be bundled locally. Never load anything from the web.
- Packaging later with electron-builder (NSIS installer for Windows).

## Build order (agreed Oct 25, 2026)
1. Foundations: document model, .acet save/open, undo/redo, window shell.  <-- CURRENT PHASE
2. Launcher: recent files, new project, glass folder-card look. This builds the reusable UI kit.
3. Design workspace: canvas, layers panel, properties panel, core tools (frames, shapes, text, images). Graphic design only.
4. Decision point: prototyping and web features in or out.
5. Effects editors: glass, dither and more, each in its own window.
Don't jump ahead. Build only what the current prompt asks for.

## Architecture rules
- The document model lives in src/core and has NO knowledge of the DOM or rendering. The renderer reads from it. HTML/SVG rendering comes first, and it should stay swappable for canvas or WebGL later.
- Every object in the document has an `effects` array from day one, even when it's empty. Future effects (glass, dither) plug into it.
- Every change to the document goes through one central place, so undo/redo and saving can see it.
- Infinite canvas, absolute positioning, nesting frames, opt-in auto layout (later phases).
- One project per window, with tabs (later phase).

## File format
- Extension: .acet. Readable JSON with a version number at the top.
- Embedded assets (images) stored as base64 and deduped by SHA-256 hash, the same approach as Stylesheet_'s .S_ format.
- Saves only in its own format. Figma import is a late, lossy, optional phase. Never write .fig.
- App data (settings, recent files) goes in the user's app-data folder (%APPDATA%\Acetate on Windows).
- Projects must save cleanly inside Google Drive-synced folders. Never assume OneDrive.

## Look and feel
- Target: heavy glassmorphism, clean, bold, minimal, professional, animation-led. Light and dark themes share one look.
- The brand kit (fonts, colours) is NOT decided. tokens.css holds placeholder system fonts and neutral greys only. Never hard-code fonts or colours; always use the tokens, so the brand can be dropped in later from one file.
- Holo, foil and multicolour effects are HALFWIT brand accents. In the app they only appear on bold, title-level text.
- Motion: springy, 150–300ms, interruptible, transform and opacity only. Canvas manipulation (pan, zoom, drag) is never animated. Respect reduced motion.
- An animated dot-matrix grid sits behind the canvas and reacts to events later (save = ripple, export = scan line, file drop = dots gather, delete = scatter, undo/redo = ripple contract/expand, error = red flicker, working = breathing pulse).

## Working rules
- Robert reviews every report. Be honest about what's unfinished, untested or uncertain.
- Don't make git commits unless asked. Robert commits himself.
- Keep files small and well named. Comment the why, not the what.
- At the end of every prompt, update this file with anything that changed.

## Project layout
```
src/main/       Electron main process. main.js creates the window; menu.js is a stub (default Electron menu is used for now).
src/preload/    preload.js: the only bridge. Exposes window.acetate = { version }.
src/renderer/   index.html, styles/tokens.css (all design values), styles/base.css, scripts/app.js.
src/core/       Document model, file format, undo/redo. No code yet. Must never touch the DOM.
assets/fonts/   Bundled brand fonts (once the brand kit exists).
assets/icons/   App icons (empty; .gitkeep holds the folder).
```

## How things work (learned in setup)
- Run with `npm start`. Electron is pinned at ^45 in devDependencies (not dependencies), because electron-builder refuses to package when electron is a runtime dependency. The app ships no other npm packages.
- **ELECTRON_RUN_AS_NODE gotcha:** shells spawned by VS Code extensions (including Claude Code) inherit `ELECTRON_RUN_AS_NODE=1`, which makes Electron run as plain Node and crash with "Cannot read properties of undefined (reading 'whenReady')". Clear it first: PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE`. A normal terminal isn't affected.
- The Electron binary downloads on the first `npm start`, not during `npm install`, so the first launch needs internet once. After that it's offline.
- The sandboxed preload can't read files, so main.js passes the app version via `additionalArguments` (`--acetate-version=x.y.z`) and preload reads it from `process.argv`. Use the same pattern, or IPC, for any other startup values.
- The window's `backgroundColor` is hard-coded in main.js (`WINDOW_BG`) because it's needed before CSS loads. It follows the OS theme and **must be kept in sync with `--color-bg` in tokens.css** by hand. That's the one allowed exception to "no hard-coded colours".
- index.html has a strict Content-Security-Policy (`default-src 'self'`, no inline scripts or styles, `connect-src 'none'`). This enforces "never load from the web". Don't loosen it without a reason written here.
- main.js blocks all navigation (`will-navigate`) and new windows (`setWindowOpenHandler` denies). Later multi-window features should create windows from main, not from the page.
- tokens.css: light values on `:root`, dark values under `prefers-color-scheme: dark`, plus `data-theme="light"|"dark"` on `<html>` to force a theme later. Reduced motion sets durations to 0.01ms (not 0, so transitionend events still fire).

## Status log
- 0.1.0 (Oct 25, 2026): project scaffolded, empty window opens. Shows "Acetate" and the version from the preload. Verified on Windows 11 with Electron 45: window opens, no console errors, Node not reachable from the page. Placeholder tokens in place. No document model yet.
