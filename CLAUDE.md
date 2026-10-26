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
1. Foundations: document model, .acet save/open, undo/redo, window shell, app data, recent files, session restore, crash recovery.  ✅ COMPLETE (prompts 01–05, Oct 25, 2026)
2. Launcher: recent files, new project, glass folder-card look. This builds the reusable UI kit.  <-- NEXT (prompts 06–08)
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
                  main.js            lifecycle, single instance, window (restored bounds), close guard, Ctrl+Y,
                                     guarded reload, flush-before-quit
                  menu.js            application menu (File incl. Open Recent / Edit / View / Debug); items send commands to the page
                  ipc.js             IPC handlers behind the preload API: dialogs, file tokens, read/write, window state,
                                     settings, recent files, recovery snapshots, startup (recovery prompt + restore)
                  file-io.js         writeFileAtomic, readTextFile, cleanupStaleTempFiles, fileExists
                  json-store.js      versioned JSON file in app data with corrupt-file backup (used by the three stores below)
                  settings.js        SettingsStore (settings.json)
                  recent-files.js    RecentFiles (recent-files.json)
                  app-state.js       AppStateStore (app-state.json: window bounds + lastSession), fitWindowBounds
                  recovery.js        RecoveryStore (Recovery/ snapshots)
                  session-tracker.js which file is open -> recent files + lastSession
                  startup.js         planStartup: what opens at launch (pure)
                  paths.js           samePath (case-insensitive on Windows), acetFileFromArgv
                  logger.js          Logger (rotating log file), RateLimiter, path scrubbing; `log` = the app-wide instance
                Everything except main.js, menu.js and ipc.js is plain Node (no Electron) and unit-tested.
src/preload/    preload.js: the only bridge. Exposes window.acetate (see "Preload API").
src/renderer/   index.html, styles/ (tokens.css, base.css, debug.css TEMPORARY), scripts/ (ES modules):
                  app.js                  entry; loads settings, routes menu commands, runs startup
                  document-controller.js  owns the DocumentSession + startup/New/Open/Open Recent/Save/Save As/Undo/Redo/close, window title
                  recovery-snapshots.js   crash-recovery snapshots while there are unsaved changes (quick first one, then debounced)
                  log-bridge.js           forwards the page's console.warn/error and uncaught errors to the log file
                  debug-readout.js        TEMPORARY debug readout + "Add test shape"
                package.json {"type":"module"} so Node's test runner can load renderer modules (the browser ignores it).
src/core/       Document model + .acet format (ES modules). Must never touch the DOM, Electron or the file system.
assets/fonts/   Bundled brand fonts (once the brand kit exists).
assets/icons/   App icons (empty; .gitkeep holds the folder).
test/core/      node:test suites for src/core. test/main/ for the plain-Node main modules and recovery timing. (Outside src so they're never packaged.)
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
- A `{"type":"module"}` package.json in `src/core/`, `src/renderer/` and `test/` scopes ESM to those folders. The root package.json has no `type`, so main.js and preload.js stay CommonJS (the sandboxed preload must be CommonJS).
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
- **Unsaved flag:** `session.isDirty`. A new session is clean (unless created with `{ startDirty: true }`, used for work restored from a crash snapshot). Saving reads `session.historyPosition` before serializing and calls `session.markSaved({ position, savedAt, name })` after the write succeeds, so edits made during the write still count as unsaved. markSaved sets `modifiedAt` and `name` directly, outside the undo history (they describe the file, not the design), and fires a `saved` event. Undoing or redoing back to the saved point is clean again. Once the saved state can't be reached any more (new change after undoing past it, or its step dropped by the limit), the document stays dirty until saved. Changes inside an open group count as unsaved.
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
- **Safe save** (`writeFileAtomic` in src/main/file-io.js): write the whole file to `.<name>.<12 hex chars>.acetate-tmp` in the same folder, flush it to disk (fsync), then rename it over the real file. The rename is an atomic replace on the same drive, so a crash leaves either the old file or the new one, never half of one. On any failure the temp file is deleted and the original is untouched. A hard crash mid-write can leave a stray temp file; see "Stale temp cleanup". The same helper writes settings, recent files, app state and recovery snapshots.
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
recent.list()                             -> [{ id, name, lastOpenedAt, missing }] newest first (no paths)
recent.open(id)                           -> like files.open, or { canceled } if missing (main offers "Remove from Recent")
recent.remove(id) / recent.clear()
recent.onChange(cb) -> unsubscribe
settings.get()                            -> settings object
settings.update(partial)                  -> { ok, settings } | { ok: false, error }   (validated in main)
settings.onChange(cb) -> unsubscribe      cb(settings)
recovery.write(content, fileToken)        write this window's crash snapshot (.acet text)
recovery.discard()                        delete this window's snapshot
recovery.adopt(snapshotId)                after restoring a snapshot at startup, it becomes this window's snapshot
startup.begin()                           once per launch -> { items: [{ kind, token, fileName, content, snapshotId? }], missing, notOpened }
log.report(level, message, stack)         add a line to the log file (info | warn | error); rate-limited in main; never throws
dialogs.confirmUnsaved(fileName)          "Save changes to X?" -> 'save' | 'dontSave' | 'cancel'
dialogs.showMessage({ type, title, message, detail })   type: info | warning | error
dialogs.showError({ title, message, detail })
window.setDocumentState({ dirty, canUndo, canRedo, fileToken })   Undo/Redo greying, close prompt, which file is open
window.close()                            close without asking again (after the page confirmed)
onCommand(cb(command, payload)) -> unsubscribe   new, open, open-recent {id}, open-file {read result}, save, saveAs,
                                          undo, redo, debugAddShape, close-requested
```
Errors come back as `{ ok: false, error }` values, not rejected promises (Electron mangles rejected IPC errors).

## App data (prompt 05)
Everything lives in Electron's userData folder, `%APPDATA%\Acetate` (named from `productName`). Never in the user's documents or project folders.
```
%APPDATA%\Acetate\
  settings.json        { settingsVersion, ...settings }
  recent-files.json    { recentVersion, entries: [{ id, path, name, lastOpenedAt }] }
  app-state.json       { stateVersion, window: { x, y, width, height, maximized }, lastSession: { files: [{ path }], activeIndex } }
  Recovery\<uuid>.json crash-recovery snapshots (only exist while there's unsaved work, or after a crash)
  logs\acetate.log     the log file (+ acetate.1.log, acetate.2.log); see "Log file"
  *.corrupt-<time>.json backups of any of the above that were unreadable
  (plus Electron/Chromium's own folders: Cache, GPUCache, Local Storage, …)
```
- All three JSON files go through `JsonStore` (json-store.js): written with writeFileAtomic, queued in order, flushed before quit. **A corrupt file never stops Acetate:** it's renamed to `<name>.corrupt-<ISO time>.json`, defaults are used and a fresh file is written. Missing or invalid individual values fall back to their defaults (no backup needed). A file from a newer version is read as far as possible but not overwritten. Each has a version number and a `MIGRATIONS` hook (n → n+1), empty for now.

## Settings (prompt 05)
Stored only. There's no settings screen yet, and theme and reduceMotion aren't applied to the UI yet.
| key | values | default |
|---|---|---|
| theme | "system" \| "light" \| "dark" | "system" |
| reduceMotion | "system" \| "on" \| "off" | "system" |
| dotGridReactions | boolean | true |
| recoveryIntervalSeconds | integer 5–3600 | 30 |
| recentFilesLimit | integer 0–50 | 15 |
| startupBehavior | "restoreSession" \| "launcher" | "restoreSession" |
- Read and changed only in main (`SettingsStore`). The page reads via `settings.get()`, requests changes via `settings.update()` (unknown keys or invalid values are rejected), and hears `settings.onChange`. Unknown keys in the file are dropped.

## Recent files (prompt 05)
- Opening or saving a file moves it to the top (one entry per file, compared case-insensitively on Windows; the id stays the same). Capped at `recentFilesLimit`; lowering the limit trims the list. Also added to Windows' own recent documents (`app.addRecentDocument`); Clear Recent clears that too. (Jump-list entries need the .acet file type registered, which comes with packaging.)
- Main keeps paths. The page gets `{ id, name, lastOpenedAt, missing }` and opens by id.
- **Missing files are never removed automatically.** They're flagged `missing` (checked when the menu is rebuilt, including whenever the window gets focus) and shown greyed as "Name.acet (not found)" in Open Recent. Opening one says "Couldn't find X… moved, renamed or deleted, or on a drive that isn't connected" with **Remove from Recent** / **Keep in List**.
- File → **Open Recent** submenu (newest first, "No Recent Files" when empty) + **Clear Recent**.

## Window memory (prompt 05)
- Size, position and maximised state are saved to app-state.json (debounced 500 ms on move/resize/maximise, and on close). The un-maximised size is saved (`getNormalBounds`), so un-maximising after a relaunch goes back to the right size.
- On launch, `fitWindowBounds` checks that at least 100 px of the title bar is on some screen's work area. If not (monitor unplugged), the window opens centred on the main screen at the default size (1440×900, shrunk to fit). Sizes are never below the 1024×640 minimum.
- **Gotcha:** at fractional display scaling (125% on Robert's machine), Electron creates windows a few px off the requested size, so a restored window grew by 5–7 px every launch. `applySavedBounds` in main.js nudges the window by the measured error after creation. Verified stable across relaunches.

## Session restore (prompt 05)
- `lastSession` (in app-state.json) lists the open files, in order, plus which was active. It's a list even though there's one document per window today; tabs (prompt 09) will restore every entry.
- Updated by `SessionTracker` whenever a file is opened (including from Recent or recovery), saved (including Save As), or closed (New replaces it), and again on quit. Windows closing as part of quitting don't count as files being closed, so they reopen next time. Untitled, never-saved documents are never in the session (only crash recovery brings those back).
- At launch, main captures lastSession before any window exists. The page then calls `startup.begin()` (once per launch; a reload gets an empty plan). Main offers crash recovery first, then `planStartup` decides what opens:
  1. recovered snapshots (if Restore was chosen), newest first;
  2. a file passed on the command line, or else (with `startupBehavior: "restoreSession"`) the last session's files, active first. `"launcher"` restores nothing (for now that means an empty Untitled document; the launcher screen comes in prompt 07).
  A file covered by a recovery snapshot is never opened again from disk. Missing files are skipped, and the page shows **one** message listing everything that couldn't be opened. The rest still open.
- **One document per window until tabs:** only the first planned item opens. Any others are listed in an info message ("Acetate shows one document at a time for now"); saved files are in Open Recent, and unrestored snapshots stay on disk and are offered again next launch. With one window this can't really happen yet. It exists so the data model is right for tabs.

## Crash recovery (prompt 05)
- **Recovery snapshots, not autosave.** The user's .acet file is never written unless they save.
- **Timing** (`RecoverySnapshots`, renderer):
  - When the document goes from saved (clean) to unsaved, the **first** snapshot is written `FIRST_SNAPSHOT_DELAY_MS` (**5 s**, constant at the top of recovery-snapshots.js) after that first change. Further edits don't push it back. So an early crash still has something to restore (Revisions 01).
  - After that: `recoveryIntervalSeconds` after the last change (debounced), and at least every 5 × the interval during long unbroken editing.
  - Once the document is clean again (saved, or undone to the saved point), the next edit starts over with a quick 5 s first snapshot. A restored document (`startDirty`) already has a snapshot on disk, so it uses the normal interval. The snapshot is `serializeSession` output (so it includes images the undo history needs), sent to main, and written to `Recovery\<window's uuid>.json` as `{ recoveryVersion, writtenAt, originalPath, fileName, file: <the .acet JSON> }`. Main adds the original path from the window's file token; the page never sees it.
- Writing never blocks or interrupts the user: serializing is quick, the write is async in main, and a failure is logged and retried 30 s later. Recovery events (snapshot written, failed, found at launch, Restore/Discard chosen, restored, discarded) all go to the log file.
- The snapshot is deleted when the document has no unsaved changes any more (saved, or undone back to the saved point), when the document is replaced (Don't Save then New/Open), when Reload is confirmed, and when the window closes cleanly. Writes and deletes for one snapshot are queued, so a late write can't resurrect a deleted snapshot. A crashed page's snapshot is kept.
- **So a snapshot existing at launch means Acetate didn't close properly.** Main shows "Acetate didn't close properly. Restore your unsaved work?" listing each one (name and time), with **Restore** / **Discard** (Esc = Restore, so work is never thrown away by accident). Restore opens it as an unsaved document (`startDirty`), named after its original file if it had one, with a token for that path, so the next Save goes straight to the original file. That snapshot becomes the window's snapshot (`recovery.adopt`). Discard deletes all snapshots, then the session restores normally.
- Unreadable snapshots are renamed `<id>.corrupt-<time>.json` (kept, not offered). Snapshot ids must be UUIDs, so a bad id can never point outside the Recovery folder.

## Stale temp cleanup (prompt 05)
- `cleanupStaleTempFiles(dir)` deletes files in that one folder (no subfolders) that are **older than an hour** and match exactly `^\..+\.[0-9a-f]{12}\.acetate-tmp$`: Acetate's own temp-file name. Nothing else is ever touched, and it never throws.
- Runs after every successful save, on the project's folder, and at launch on the app data and Recovery folders.

## Single instance (prompt 05)
- `app.requestSingleInstanceLock()`: launching Acetate again just focuses the existing window (restoring it if minimised) and the second process exits (~0.1 s in testing).
- If the second launch was given an `.acet` path (ready for double-click opening once packaging registers the file type), main reads it and sends `open-file` to the page, which does the usual "Save changes?" check and opens it. At first launch, a file on the command line opens instead of the last session.

## Log file (Revisions 01)
- **Location:** `%APPDATA%\Acetate\logs\acetate.log`. **Help → Open Log Folder** opens the `logs` folder in File Explorer (`shell.openPath`).
- **Rotation:** when the next line would take acetate.log past ~1 MB, it's rotated: acetate.log → acetate.1.log → acetate.2.log, and the old .2 is deleted. So at most 3 files, ~3 MB. The current size is read from disk on first write, so the cap holds across launches.
- **Line format:** `2026-10-25T12:00:00.000Z WARN  [main] message`, with ISO UTC timestamp, level (INFO / WARN / ERROR), source (`main` or `page`) and message. Stack traces and multi-line messages follow on lines indented by 4 spaces.
- **What's logged:**
  - launch, with app version, Electron version, OS and architecture (`Acetate 0.1.0 starting (Electron 45.0.0, Windows_NT 10.0.26300 x64)`), and "Quit cleanly" at the end of a clean quit (so a missing one means a crash);
  - every `console.warn` / `console.error` in main (main.js routes them into the log, so modules just use console), plus uncaught exceptions (monitor only, so Electron's default handling is unchanged) and unhandled rejections;
  - every warning and error from the page, via `log-bridge.js` → `acetate.log.report` → main. **Rate-limited per window: 20 messages per 10 s**; the rest are dropped, and a "N more page message(s) were dropped" line is written when the window ends;
  - saves ("Saved X") and save failures with the error code, read/open failures, which document is open (file name), Drive-lock retries (`"X" is locked (EBUSY); retry 2 in 300 ms`, via `fileIoEvents` in file-io.js), the page process crashing or hanging;
  - recovery events (see Crash recovery), and corrupt app-data files being reset.
- **Never logged:** document content. For files, only the file name, never the folder or full path. As a safety net, the logger scrubs every line: any drive or UNC path ending in `.acet` / `.acetate-tmp` becomes just the file name, the app's own folder becomes `<app>` (keeps stack traces short), and the user's home folder becomes `~`. Don't log `FileFormatError.detail` or JSON parse error messages from document or snapshot text: they quote file content.
- **Never crashes or slows the app:** writes are async and queued (at most 500 pending lines; beyond that, lines are dropped), every failure is swallowed silently, and the logger never calls console itself. Lines logged before the logger is configured (very early startup) are held and written once it is. Only the instance holding the single-instance lock writes the log.

## Menu and shortcuts
- **File:** New (Ctrl+N), Open… (Ctrl+O), Open Recent ▸ (files…, Clear Recent), Save (Ctrl+S), Save As… (Ctrl+Shift+S), Exit.
- **Edit:** Undo (Ctrl+Z), Redo (Ctrl+Shift+Z; also Ctrl+Y, caught in main.js `before-input-event` because a Windows menu item can only show one accelerator). Greyed out when unavailable.
- **View:** Reload (Ctrl+R, asks first if there are unsaved changes), Toggle DevTools (Ctrl+Shift+I).
- **Debug (TEMPORARY):** Add test shape.
- **Help:** Open Log Folder.
- Menu items don't do the work; they send a command to the page, which owns the session. When text inputs exist, Ctrl+Z inside a text field will need to go to the field instead of the document.
- **Window title:** `Acetate — Untitled` / `Acetate — Poster.acet`, with a `• ` at the very front when there are unsaved changes (`• Acetate — Poster.acet`, Robert's choice). Set via `document.title`; Electron mirrors it to the window.
- **Closing with unsaved changes:** main's `close` handler sees `dirty` (pushed by the page) and asks the page, which shows "Save changes to X?" (Save / Don't Save / Cancel), saves if asked, then calls `window.close()`. New and Open use the same prompt. A clean window closes immediately, and a crashed page never blocks closing.

## TEMPORARY: debug readout and Debug menu (prompt 04)
- `src/renderer/scripts/debug-readout.js`, `src/renderer/styles/debug.css`, the `#debug-readout` element in index.html, the Debug menu in menu.js and the `debugAddShape` command in app.js. They show document name, page count, node count and Saved/Unsaved under the splash title, plus "Add test shape" (a random rectangle through the session).
- All marked `TEMPORARY` in code. **Remove them all when the real workspace UI arrives.**

## Notes for later (don't build yet)
- **The launcher will be a permanent "home" tab,** always first in the tab bar and one click away. It only shows on its own when nothing is open (first launch, or every file closed), or when `startupBehavior` is `"launcher"`.
- Tabs (prompt 09) must restore every lastSession entry and every recovered snapshot (the plan already lists them all), and set lastSession.activeIndex on switching.
- Keyboard shortcuts are wired through the menu for now. Revisit when the workspace exists (text fields, tool shortcuts).
- File associations (double-click an .acet) and jump lists come with packaging (electron-builder); the single-instance file hand-off is already in place.
- theme and reduceMotion settings are stored but not applied yet; apply them when there's a settings screen.

## Tests
- `npm test` runs `node --test "test/**/*.test.js"`. Node's built-in runner only, with no test dependencies.
- Test files: test/core/factory, query, mutations, json (round-trip and save-safety), session (undo/redo for every mutation, groups, limit, dirty flag, events, and a seeded stress test of 1000 random changes per seed, undone and redone fully), file-format (round trip, asset dedupe, image cleanup vs history, corrupt/wrong/missing/newer files). test/main/file-io (atomic write, lock retry, no leftover temp files, clear errors, stale temp cleanup pattern), settings (defaults, filling, corrupt backup, migration hook, newer version, update validation), recent-files (order, dedupe, limit, missing flag, clear, persistence), app-state (persistence, fitWindowBounds), session-restore (SessionTracker on open/save/close/quit, planStartup incl. missing files, launcher mode, recovery dedupe), recovery (RecoveryStore + the renderer's RecoverySnapshots timing with mock timers: quick 5 s first snapshot, then the normal interval and 5× cap, deleted after save/discard/undo-to-clean, found next launch, retry on failure), logger (line format, stack traces, path scrubbing, rotation and the 3-file cap, size picked up after restart, write failures swallowed, page rate limit incl. a 10,000-error flood).
- Test temp folders go in the OS temp dir via test/main/helpers.js.
- The Electron glue (main.js, menu.js, ipc.js, dialogs, title) isn't unit-tested. It's checked by driving the real app with scripted native dialogs (see the status log).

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
- Prompt 05 (Oct 25, 2026): app data, settings, recent files (Open Recent / Clear Recent, missing flagged), window memory (with a fix for size drift at 125% scaling), session restore, crash recovery snapshots + restore prompt, stale temp cleanup (temp suffix changed to `.acetate-tmp`), single instance with file hand-off. 156 tests pass. Checked by driving the real app across 7 launches sharing one scratch app-data folder (native dialogs and menu clicks scripted; the crash was a real `Stop-Process -Force`; the second launch was a real second process): reopen last file on relaunch, window size/position/maximised remembered, Open Recent reorders, Clear Recent, hard kill mid-edit → recovery prompt → Restore → Save goes to the original file → snapshot deleted, missing session file reported once and greyed in Open Recent, launcher mode starts empty, second launch hands its file to the running window. **Phase 1 (Foundations) complete.**
- Prompt 05 Revisions 01 (Oct 25, 2026): log file (`logs\acetate.log`, ~1 MB × 3 rotation, main + page with a page rate limit, path scrubbing, Help → Open Log Folder) and a quick first recovery snapshot 5 s after the document becomes unsaved. 172 tests pass. Checked in the real app: first snapshot appeared 5.1 s after the first edit; a failed save logged only the file name; a 500-error page loop logged 19 errors + 1 warning, then "482 more page message(s) were dropped"; no folder names or username in the log; across a real hard kill the log shows launch → snapshot written with no "Quit cleanly", then "Found 1 recovery snapshot(s)" → "User chose Restore" → restored → saved → discarded → "Quit cleanly"; a normal `npm start` logs "Acetate 0.1.0 starting".
