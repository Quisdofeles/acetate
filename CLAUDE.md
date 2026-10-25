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
src/core/       Document model (ES modules). Must never touch the DOM, Electron or the file system.
assets/fonts/   Bundled brand fonts (once the brand kit exists).
assets/icons/   App icons (empty; .gitkeep holds the folder).
test/core/      node:test suites for src/core (outside src so they're never packaged).
```

### src/core layout
```
index.js       Public entry point. Import core from here only. Mutations are exported as a namespace: `mutations.addNode(...)`.
mutations.js   THE ONLY CODE THAT CHANGES A DOCUMENT. addNode, removeNode, moveNode, updateNode, duplicateNode,
               addPage, removePage, updatePage, updateDocument. Each mutates in place and returns a plain record
               of what changed (with old values / old position) so undo can invert it. Rejected calls leave the doc untouched.
factory.js     createDocument, createPage, createNode(type, overrides), cloneNodeWithNewIds. Build new data; not mutations.
query.js       Read-only: walk, walkDocument, findNode, findPage, locateNode, getParent, findContainer, isSelfOrDescendant, collectIds.
validate.js    validateNode, validatePage, validateDocument, validateUpdate. Rejects anything not JSON-safe (NaN, Infinity, Map, functions).
schema.js      FORMAT, FORMAT_VERSION, enums, per-type defaults. A type's defaults() keys ARE its property list.
paint.js       createColor, createSolidPaint, COLORS.
ids.js         createId() = crypto.randomUUID().
errors.js      ModelError: thrown for every rule violation.
package.json   {"type":"module"} so Node treats core as ESM while main/preload stay CommonJS.
```

### Module format
- src/core is **ES modules** (`import`/`export`, `.js` files, explicit `./file.js` extensions). The renderer loads it with `<script type="module">` (verified working over file:// in the sandboxed renderer with Electron 45, including `crypto.randomUUID`). Node's test runner loads it natively.
- A `{"type":"module"}` package.json in `src/core/` and `test/` scopes ESM to those folders. The root package.json has no `type`, so main.js and preload.js stay CommonJS (the sandboxed preload must be CommonJS).
- Main process code that later needs core (e.g. saving) must use `await import()`, since CommonJS can't `require` ESM reliably.

## Document model (formatVersion 1)
Plain JSON-safe data only: no classes, functions, Maps or cycles. What's in memory is what gets saved.
```
Document  { format: "acetate", formatVersion: 1, id, name, createdAt, modifiedAt (ISO strings),
            pages: Page[] (>= 1), assets: { [sha256hex]: ... } (empty for now), styles: {} }
Page      { id, name, children: Node[] }
Node base { id, type, name, x, y, width, height, rotation, opacity, visible, locked, blendMode, effects: [] }
frame     + children, clipContent, fills, strokes, strokeWidth, strokeAlign, cornerRadius, layout: null
group     + children
rectangle + fills, strokes, strokeWidth, strokeAlign, cornerRadius
ellipse   + fills, strokes, strokeWidth, strokeAlign
text      + characters, fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, textAlign, fills
image     + assetHash (sha256 hex or null), fit: "fill" | "fit" | "crop"
vector    + paths (string[]), fills, strokes, strokeWidth, strokeAlign
Paint     { type: "solid", color: { r, g, b, a }, opacity, visible }   (other paint types later)
Effect    { type: string, ...settings }   (any JSON-safe object; no effect types are built yet)
```
- **Units:** x/y/width/height/strokeWidth/cornerRadius/letterSpacing/fontSize in px. x/y are relative to the parent. rotation in degrees. opacity 0–1. **Colour channels r, g, b, a are 0–1 floats, not 0–255.** lineHeight is a multiplier of fontSize (1.2 = 120%). fontWeight 1–1000.
- blendMode uses CSS mix-blend-mode names (`normal`, `multiply`, `screen`, …) so the HTML/SVG renderer can apply them directly.
- strokeAlign: `inside` | `center` | `outside`. textAlign: `left` | `center` | `right` | `justify`.
- Ids are UUIDs, unique across the whole document. Pages and nodes share one id space, so a "parent id" can be a page id or a container node id.
- Every node must have exactly its type's properties. Unknown keys are rejected, so adding a property means adding it to the type's defaults in schema.js (and bumping formatVersion with a migration once files exist in the wild).
- Defaults: frame 100×100 white fill, clips content. rectangle/ellipse 100×100 #D9D9D9. text "Text", Arial 16/400, line height 1.2, black. vector has a black 1px center stroke. group is 0×0.

## Model rules (decided in prompt 02)
- Only mutations.js changes documents. Query functions return live objects for speed; treat them as read-only.
- addNode/addPage/updateNode copy their inputs in, so callers never hold a reference into the document.
- moveNode `index` counts positions after the node is removed from its old place. x/y are not adjusted when reparenting yet. Keeping the visual position needs absolute transforms, which come with the canvas.
- Moving a node into itself or its own descendant is rejected.
- `children` can't be set through updateNode; use add/remove/move. `id` and `type` can never change.
- Mutations don't touch `modifiedAt`; the save code (prompt 04) owns it.
- Locked nodes aren't protected in the model. Locking is a UI rule, and undo needs to be able to change them.
- Removing an image node doesn't remove its asset. Unused assets will be garbage-collected at save time.
- Duplicate places the copy directly after the original in the same parent, with new ids throughout. Copies share assetHash.

## Tests
- `npm test` runs `node --test "test/**/*.test.js"`. Node's built-in runner only, with no test dependencies.
- Test files: test/core/factory, query, mutations, json (round-trip and save-safety).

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
- Prompt 02 (Oct 25, 2026): document model in src/core (schema, factory, query, validate, mutations). 43 node:test tests pass. Core verified loading as an ES module in the sandboxed renderer. No UI changes. Not built yet: undo/redo, saving, effects.
