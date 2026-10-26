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
- **Ask when unclear.** If anything in a prompt is unclear, or you'd have to guess at something that changes how the app looks, feels or behaves for Robert, stop and ask before going ahead. Purely technical choices (naming, file structure, internal approach) you can decide yourself, but mention them in the report.
- Don't make git commits unless asked. Robert commits himself.
- Keep files small and well named. Comment the why, not the what.
- At the end of every prompt, update this file with anything that changed.

## Project layout
```
src/main/       Electron main process (CommonJS).
                  main.js     window, close guard, Ctrl+Y, guarded reload
                  menu.js     application menu (File/Edit/View/Debug); items send commands to the page
                  ipc.js      IPC handlers behind the preload API: dialogs, file tokens, read/write, window state
                  file-io.js  writeFileAtomic + readTextFile (plain Node, no Electron, unit-tested)
src/preload/    preload.js: the only bridge. Exposes window.acetate (see "Preload API").
src/renderer/   index.html, styles/ (tokens.css, base.css, debug.css TEMPORARY), scripts/ (ES modules):
                  app.js                  entry; routes menu commands
                  document-controller.js  owns the DocumentSession + New/Open/Save/Save As/Undo/Redo/close flow, window title
                  debug-readout.js        TEMPORARY debug readout + "Add test shape"
src/core/       Document model + .acet format (ES modules). Must never touch the DOM, Electron or the file system.
assets/fonts/   Bundled brand fonts (once the brand kit exists).
assets/icons/   App icons (empty; .gitkeep holds the folder).
test/core/      node:test suites for src/core. test/main/ for src/main/file-io.js. (Outside src so they're never packaged.)
.gitattributes  `* text=auto eol=lf`: LF line endings on every machine, so Git stops warning about LF/CRLF.
```

### src/core layout
```
index.js       Public entry point. Import core from here only. Does NOT export mutations.js.
session.js     DocumentSession: holds one open document and is THE ONLY WAY TO CHANGE IT. Undo/redo, groups,
               history limit (HISTORY_LIMIT), unsaved flag, events. See "Change history" below.
inverse.js     How to reverse each mutation record (used by session.js for undo/redo).
file-format.js serializeDocument, serializeSession, parseDocumentFile, FileFormatError, migrations. See ".acet file format".
assets.js      createAsset(bytes, mimeType) -> { hash, asset }, sha256Hex, base64 helpers, findAssetHashes.
mutations.js   The low-level change functions: addNode, removeNode, moveNode, updateNode, duplicateNode,
               addPage, removePage, updatePage, updateDocument, addAsset, removeAsset. Each mutates in place and returns a plain record
               of what changed (with old values / old position). Rejected calls leave the doc untouched.
               Only session.js and inverse.js may call these (tests too). A new mutation needs an inverse in inverse.js.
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
- Main process code that needs core must use `await import()`, since CommonJS can't `require` ESM reliably. (Currently main never needs core: serializing and parsing happen in the renderer, and main only moves text to and from disk.)

## Document model (formatVersion 1)
Plain JSON-safe data only: no classes, functions, Maps or cycles. What's in memory is what gets saved.
```
Document  { format: "acetate", formatVersion: 1, id, name, createdAt, modifiedAt (ISO strings),
            pages: Page[] (>= 1), assets: { [sha256hex]: Asset }, styles: {} }
Asset     { mimeType: "image/...", data: base64 string }   keyed by SHA-256 hex of the raw bytes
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
- Only a DocumentSession changes documents (it calls mutations.js internally). Query functions return live objects for speed; treat them as read-only.
- addNode/addPage/updateNode copy their inputs in, so callers never hold a reference into the document.
- moveNode `index` counts positions after the node is removed from its old place. x/y are not adjusted when reparenting yet. Keeping the visual position needs absolute transforms, which come with the canvas.
- Moving a node into itself or its own descendant is rejected.
- `children` can't be set through updateNode; use add/remove/move. `id` and `type` can never change.
- Mutations don't touch `modifiedAt`; saving sets it via `session.markSaved({ savedAt })`.
- Locked nodes aren't protected in the model. Locking is a UI rule, and undo needs to be able to change them.
- Removing an image node doesn't remove its asset from memory. Assets are never removed from the in-memory document; unused ones are just left out of the file when saving.
- Adding an image: `const { hash, asset } = await createAsset(bytes, mimeType); session.addAsset(hash, asset);` then set `assetHash: hash` on an image node. Adding the same image again is a no-op (no undo step), so each image is stored once.
- Duplicate places the copy directly after the original in the same parent, with new ids throughout. Copies share assetHash.

## Change history (prompt 03)
- `const session = createSession(doc)` (or `new DocumentSession(doc, options)`). The session takes its own copy of the doc; read it via `session.document` (read-only by convention). From now on, **every change to a document goes through a session**: `session.addNode(...)`, `session.updateNode(...)` and so on, one method per mutation, generated automatically from mutations.js. Each returns a copy of the change record (e.g. `.nodeId` of a new node).
- **How undo works:** each undo step is a list of change records. Undo reverses them newest-first; reversing a record runs the opposite mutation, which returns a record that reverses the reversal. Redo is the same operation run on that result. So undo restores the exact previous document (same ids, order, every property), and redo brings back the same ids too (a duplicate's copy keeps its ids).
- **Groups:** `session.group('Label', () => { ...changes... })` makes everything inside one undo step. If the callback throws (a ModelError or any other error), everything it did is rolled back and the error re-thrown. The callback must be synchronous. For long actions like a drag: `beginGroup('Move')` at the start, changes during, `endGroup()` at the end, or `cancelGroup()` (e.g. Esc) to roll the whole group back. A single rejected change inside an open group does NOT cancel the group; the caller decides. Groups nest; only the outermost becomes a step. Undo/redo/markSaved throw while a group is open. Empty groups add no step.
- A new change clears the redo stack (when its step is committed, so a cancelled group keeps redo). Changes that change nothing (setting a value to what it already is, moving to the same place) aren't recorded.
- **History limit:** `HISTORY_LIMIT = 200` at the top of session.js. Override per session with `{ historyLimit }` (tests use Infinity). Oldest steps drop off.
- **Unsaved flag:** `session.isDirty`. A new session is clean. Saving reads `session.historyPosition` before serializing and calls `session.markSaved({ position, savedAt, name })` after the write succeeds, so edits made during the write still count as unsaved. markSaved sets `modifiedAt` and `name` directly, outside the undo history (they describe the file, not the design), and fires a `saved` event. Undoing or redoing back to the saved point is clean again. Once the saved state can't be reached any more (new change after undoing past it, or its step dropped by the limit), the document stays dirty until saved. Changes inside an open group count as unsaved.
- **Events:** `const off = session.on(event, fn)`.
  - `change` `{ action: 'apply' | 'undo' | 'redo' | 'rollback', label, records, inGroup }`. 'apply' fires for every change, including each change inside a group (so a drag can redraw live). 'rollback' fires when a group is cancelled or fails.
  - `history` `{ canUndo, canRedo, undoLabel, redoLabel }`, only when one of these changes.
  - `dirty` `{ dirty }`, only when it flips.
  - `saved` `{ savedAt, name }`, after markSaved.
  - Listeners get copies. A throwing listener doesn't break the session or other listeners; the error goes to the `onListenerError` option (default: re-thrown on its own microtask).
- `canUndo`, `canRedo`, `undoLabel`, `redoLabel`, `undoCount`, `redoCount` for menus. Labels are the mutation name (`updateNode`) or the group label; the UI will turn them into words like "Undo Move".
- View state (selection, zoom, scroll) must never go through the session.

## .acet file format (prompt 04)
```
{
  "format": "acetate",
  "formatVersion": 1,
  "appVersion": "0.1.0",
  "savedAt": "2026-10-25T12:00:00.000Z",
  "document": { id, name, createdAt, modifiedAt, pages, styles },
  "assets": { "<sha256 hex>": { "mimeType": "image/png", "data": "<base64>" } }
}
```
- Pretty-printed JSON, 2-space indent, UTF-8, trailing newline. A UTF-8 BOM is tolerated on open.
- `document` is the in-memory document minus `format`, `formatVersion` and `assets`, which live only at the top level. On open they're put back.
- Saving sets `document.modifiedAt` to `savedAt`.
- **Image cleanup:** `serializeSession(session, …)` writes only assets in `session.assetHashesInUse()`: hashes used by the document OR referenced anywhere in the undo/redo stacks (found by scanning records for `assetHash`). So delete image → save → undo still has the image, in memory and in the next save. Assets nothing references are left out. `serializeDocument(doc, …)` (no history) keeps only what the document uses.
- **Opening:** `parseDocumentFile(text, { name })` (async, because it verifies hashes with crypto.subtle). It checks JSON, `format`, version, the exact top-level fields, the whole document (validateDocument), that every image's asset is present, and that every asset's data matches its SHA-256 hash. Any problem throws `FileFormatError` with a readable `message` ("This file is damaged and can't be opened.", "This isn't an Acetate file.", "…made with a newer version of Acetate…") and a technical `detail`. It never returns partial data.
- **Versioning:** `MIGRATIONS` in file-format.js maps version n → a function that upgrades a parsed file to n+1. Empty for now (only v1). When FORMAT_VERSION goes up, add a migration; never edit old ones. A file with a newer version than the app reads is refused, never guessed at.
- **Document name follows the filename** (Robert's decision, prompt 04). Save As writes the filename stem as `document.name`; opening sets the name to the filename stem (in case the file was renamed in Explorer). This isn't an undo step and doesn't make the document dirty.

## Saving and opening (prompt 04)
- Serializing and parsing happen in the renderer (`document-controller.js`), and main only moves text to and from disk.
- **Safe save** (`writeFileAtomic` in src/main/file-io.js): write the whole file to `.<name>.acet.<random>.tmp` in the same folder, flush it to disk (fsync), then rename it over the real file. The rename is an atomic replace on the same drive, so a crash leaves either the old file or the new one, never half of one. On any failure the temp file is deleted and the original is untouched. (A hard crash mid-write could leave a stray `.tmp` beside the file, but the .acet itself is always intact.)
- **Google Drive-safe:** if the rename fails with EBUSY/EPERM/EACCES (Drive, antivirus or the indexer briefly holding the file), it retries 6 times with a growing wait (150 ms, 300 ms, … about 3 s total), then gives up with "…is locked or read-only… Google Drive does this briefly while syncing. Wait a moment and try again." Never assume OneDrive.
- Dialogs filter to `.acet` and start in the user's Documents folder. Save As adds `.acet` if it's missing.
- Save on a never-saved document acts as Save As. File commands ignore new commands while one is in progress (dialogs are open).
- If Open fails (bad file), the current document stays as it was, even if the user chose "Don't Save" at the prompt.
- **Security:** file paths never reach the page. After a dialog, main gives the page an opaque token for that file (stored per window in ipc.js). The page can only read and write files through tokens it was given. IPC handlers reject calls from anything but the window's main frame.

## Preload API (window.acetate)
```
version                                   app version string
files.open()                              Open dialog + read -> { canceled } | { ok, token, fileName, content } | { ok: false, fileName, error }
files.chooseSavePath(suggestedName)       Save As dialog     -> { canceled } | { ok, token, fileName }
files.write(token, content)               safe write          -> { ok: true } | { ok: false, error }
dialogs.confirmUnsaved(fileName)          "Save changes to X?" -> 'save' | 'dontSave' | 'cancel'
dialogs.showError({ title, message, detail })
window.setDocumentState({ dirty, canUndo, canRedo })   main uses it for Undo/Redo greying and the close prompt
window.close()                            close without asking again (after the page confirmed)
onCommand(callback) -> unsubscribe        menu commands: new, open, save, saveAs, undo, redo, debugAddShape, close-requested
```
Errors come back as `{ ok: false, error }` values, not rejected promises (Electron mangles rejected IPC errors).

## Menu and shortcuts
- **File:** New (Ctrl+N), Open… (Ctrl+O), Save (Ctrl+S), Save As… (Ctrl+Shift+S), Exit.
- **Edit:** Undo (Ctrl+Z), Redo (Ctrl+Shift+Z; also Ctrl+Y, caught in main.js `before-input-event` because a Windows menu item can only show one accelerator). Greyed out when unavailable.
- **View:** Reload (Ctrl+R, asks first if there are unsaved changes), Toggle DevTools (Ctrl+Shift+I).
- **Debug (TEMPORARY):** Add test shape.
- Menu items don't do the work; they send a command to the page, which owns the session. When text inputs exist, Ctrl+Z inside a text field will need to go to the field instead of the document.
- **Window title:** `Acetate — Untitled` / `Acetate — Poster.acet`, with a `• ` at the very front when there are unsaved changes (`• Acetate — Poster.acet`, Robert's choice). Set via `document.title`; Electron mirrors it to the window.
- **Closing with unsaved changes:** main's `close` handler sees `dirty` (pushed by the page) and asks the page, which shows "Save changes to X?" (Save / Don't Save / Cancel), saves if asked, then calls `window.close()`. New and Open use the same prompt. A clean window closes immediately, and a crashed page never blocks closing.

## TEMPORARY: debug readout and Debug menu (prompt 04)
- `src/renderer/scripts/debug-readout.js`, `src/renderer/styles/debug.css`, the `#debug-readout` element in index.html, the Debug menu in menu.js and the `debugAddShape` command in app.js. They show document name, page count, node count and Saved/Unsaved under the splash title, plus "Add test shape" (a random rectangle through the session).
- All marked `TEMPORARY` in code. **Remove them all when the real workspace UI arrives.**

## Notes for later (don't build yet)
- Image cleanup vs undo history: done in prompt 04 (see ".acet file format").
- Keyboard shortcuts are wired through the menu for now. Revisit when the workspace exists (text fields, tool shortcuts).
- No recent files, autosave or settings yet (prompt 05). No file associations (packaging).

## Tests
- `npm test` runs `node --test "test/**/*.test.js"`. Node's built-in runner only, with no test dependencies.
- Test files: test/core/factory, query, mutations, json (round-trip and save-safety), session (undo/redo for every mutation, groups, limit, dirty flag, events, and a seeded stress test of 1000 random changes per seed, undone and redone fully), file-format (round trip, asset dedupe, image cleanup vs history, corrupt/wrong/missing/newer files). test/main/file-io (atomic write in a temp folder, lock retry, no leftover temp files, clear errors).
- The Electron parts (menu, dialogs, IPC, title) aren't unit-tested. They were checked by driving the real app with scripted dialog answers (see the status log).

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
- Prompt 03 (Oct 25, 2026): change history. DocumentSession in src/core/session.js is now the only way to change a document (undo/redo, groups with rollback, 200-step limit, unsaved flag, events). mutations removed from the public core exports. 75 tests pass. No UI changes. Not built yet: saving, effects.
- Prompt 04 (Oct 25, 2026): save and open .acet files. File format + image cleanup in core, safe atomic writes with Drive lock retry in main, token-based preload file API, real menu (File/Edit/View + TEMPORARY Debug), title with unsaved dot, unsaved-changes prompt on close/New/Open, TEMPORARY debug readout, .gitattributes. 100 tests pass. Checked by driving the real app (real menus, IPC, renderer and disk writes; only native dialogs scripted): add shapes, save, undo/redo, Ctrl+Y, New with Cancel/Don't Save, reopen, close with Cancel and Save, and opening damaged, newer-version and non-Acetate files. Not yet checked with real native dialogs by a person.
