# Acetate — CLAUDE.md

Single source of truth for this project. Read it at the start of every session. Update it at the end of every prompt.

## The app
Acetate is a HALFWIT Studios desktop design app by Robert Book. It replaces Figma Design for his own graphic design work. It's fully offline, with no accounts, cloud, subscription, collaboration, plugins or AI. Windows first. Polished and stable enough to daily drive and, maybe later, sell.

## Stack (locked)
- Electron + vanilla HTML, CSS and JavaScript. No frameworks, bundlers or TypeScript.
- Secure Electron: contextIsolation on, nodeIntegration off, sandbox on, everything through preload/contextBridge.
- Fully offline. Fonts are bundled locally. Never load anything from the web.
- Packaging later with electron-builder (NSIS installer for Windows). **The build must include `assets/fonts/` (fonts + OFL licence files)**; tokens.css loads them by relative path.

## Build order (agreed Oct 25, 2026)
1. Foundations: document model, save/open, undo/redo, window shell, app data, recent files, session restore, crash recovery.  ✅ COMPLETE (prompts 01–05, Oct 25, 2026; revised by Revisions 02, Oct 26, 2026: library + autosave + brand fonts)
2. Launcher: recent files, new project, glass folder-card look. This builds the reusable UI kit.
   - Prompt 06: launcher gallery + UI kit. ✅ (Oct 27, 2026)
   - Prompt 07: folder reskin, folder motion, living dot grid (+ nested folders, drag and drop, custom order). ✅ (Oct 27, 2026)
   - Prompt 07 Revisions 01: UI reverted to bare bones (all 06–07 styling and animation removed, every behaviour kept). ✅ (Nov 25, 2026)
   - Prompt 08: tabs, with the launcher as the permanent first (home) tab. <-- NEXT
   (Renumbered in prompt 06: the old prompts 06 and 07 were merged, so everything after shifted down by one. Real thumbnails are prompt 20.)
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

## Files and saving: the model (Revisions 02)
Acetate works like Figma with a local library instead of the cloud. **Acetate owns the files.** There are no save dialogs, no save locations and no missing files.
- **The library** (`%LOCALAPPDATA%\Acetate\Library` by default) holds every project. See "Library".
- **Autosave** writes every change to the library about a second after you stop. Ctrl+S just saves now. Closing never asks "Save changes?". See "Autosave".
- **.acet is the sharing format only:** Export .acet… writes one self-contained file; Import .acet… copies one into the library as a new project. See ".acet file format".
- Never write .fig. Figma import is a late, lossy, optional phase.

## Look and feel
- **The visual direction is being redesigned around the HALFWIT Studios brand** (Robert, Prompt 07 Revisions 01). Until the new design is planned, **the UI is deliberately bare bones**: plain, browser-default-looking HTML, native controls, no animation, the 05 placeholder tokens. Don't add a skin system, theme layers or hooks for the future design; it will be planned separately.
- The 06–07 look (glass UI kit, holo folder recipe, folder motion, living dot grid) was removed in Prompt 07 Revisions 01 and lives in git history at the 07 commit (`392fb1e`).
- **Brand fonts (Revisions 02):** bundled in `assets/fonts/` as variable TTFs (weight axis 300–700), each with its OFL licence file beside it (`OFL Text.txt`, `OFL Mono.txt`).
  - **Red Hat Text** is the UI font everywhere, including titles and the wordmark (`--font-ui`).
  - **Red Hat Mono** is for metadata, numbers, sizes and shortcuts (`--font-mono`, or the `.meta` class, which also turns on tabular figures). Use `.tabular` for numbers in the UI font that must line up.
  - **Red Hat Display is NOT part of the brand and is not used.** Its files (`RedHatDisplay-*.ttf`, `OFL Display.txt`) stay in `assets/fonts/` on purpose, in case the direction changes. Don't reference them and don't delete them (Robert's decision).
  - Type scale, weights, line heights and tracking are tokens in tokens.css (`--text-2xs` … `--text-display`, `--weight-light` … `--weight-max`, `--leading-*`, `--tracking-*`). The fonts stop at 700, so `--weight-max` is 700.
- **The wordmark:** ACETATE, all caps, Red Hat Text at its maximum weight (700), tracked to **−0.105em** (`--tracking-wordmark`). Measured on the glyphs: E→T closes at −0.08em, T→E and C→E at −0.10em. At exactly −0.10em Robert could still see a hairline between the last T and E on screen, so he set it to −0.105em (Revisions 02 follow-up). Defined once as the `.wordmark` class (tokens.css), used on the splash title. Live text for now; it becomes an outlined SVG later.
- **Colours are NOT decided.** tokens.css has the 05 neutral placeholder greys (light and dark, following the OS). Never hard-code fonts or colours; always use the tokens, so the brand can be dropped in from one file.
- Holo, foil and multicolour effects are HALFWIT brand accents. In the app they only appear on bold, title-level text.
- Motion (for whenever it comes back with the new design): canvas manipulation (pan, zoom, drag) is never animated; respect reduced motion; **never animate saves** (Acetate autosaves constantly). There is no animation in the app right now.

## Working rules
- Robert reviews every report. Be honest about what's unfinished, untested or uncertain.
- **Ask when unclear.** If anything in a prompt is unclear, or you'd have to guess at something that changes how the app looks, feels or behaves for Robert, stop and ask before going ahead. Purely technical choices (naming, file structure, internal approach) you can decide yourself, but mention them in the report.
- Don't make git commits unless asked. Robert commits himself.
- Keep files small and well named. Comment the why, not the what.
- At the end of every prompt, update this file with anything that changed.
- **When driving the real app, never touch Robert's real app data or library.** See "Driving the real app" below.

## Project layout
```
src/main/       Electron main process (CommonJS).
                  main.js            lifecycle, single instance, window (restored bounds), close guard, Ctrl+Y,
                                     reload via the page, flush-before-quit, default library path, Open Recent menu
                  menu.js            application menu (File / Edit / View / Debug / Help); items send commands to the page;
                                     updateMenuState greys out what doesn't apply (launcher vs project)
                  ipc.js             IPC handlers behind the preload API: library, import/export dialogs, message boxes,
                                     window state, settings, recovery snapshots, startup (recovery prompt + restore)
                  library.js         Library: project folders, images, trash, Damaged, reconcile/rebuild on load
                  library-index.js   LibraryIndex (library.json): projects, folders, trash
                  file-io.js         writeFileAtomic, moveWithRetry, readTextFile, cleanupStaleTempFiles, fileExists
                  json-store.js      versioned JSON file with corrupt-file backup (settings, app state, library index)
                  settings.js        SettingsStore (settings.json)
                  app-state.js       AppStateStore (app-state.json: window bounds + lastSession), fitWindowBounds
                  recovery.js        RecoveryStore (Recovery/ snapshots, the fallback when the library can't be written)
                  session-tracker.js which project is open -> lastSession + the project's lastOpenedAt
                  startup.js         planStartup: what opens at launch (pure)
                  paths.js           acetFileFromArgv
                  logger.js          Logger (rotating log file), RateLimiter, path scrubbing; `log` = the app-wide instance
                Everything except main.js, menu.js and ipc.js is plain Node (no Electron) and unit-tested.
src/preload/    preload.js: the only bridge. Exposes window.acetate (see "Preload API").
src/renderer/   index.html, styles/ (tokens.css, base.css, launcher.css = the plain launcher/menu/dialog styles, debug.css TEMPORARY),
                scripts/ (ES modules):
                  app.js                  entry; routes menu commands, switches launcher / project view, runs startup
                  document-controller.js  owns the DocumentSession + startup/New/Import/Open Recent/Save Now/Duplicate/
                                          Export/Undo/Redo/Home/Close Project/close/reload, the view, window title,
                                          recovery snapshots on save failure, and the launcher's rename/duplicate/export
                                          of library projects
                  autosave.js             Autosaver: WHEN to save (debounce, ceiling, groups, retries); no IPC
                  names.js                checkName: the rules for names a person types (page-side copy of validateName)
                  log-bridge.js           forwards the page's console.warn/error and uncaught errors to the log file
                  launcher/launcher.js    the launcher screen (DOM, events, menus, select mode, inline rename, navigation,
                                          drop resolution, file drop)
                  launcher/gallery-model.js  pure: views (nested), sorting (incl. Custom), navigation (viewUp/viewHome),
                                          drop actions/zones, reorder, tile text, select-mode actions
                  launcher/library-actions.js  folders (nested), move items in/out, group, delete to trash (folders too), restore, setOrder
                  launcher/drag.js        pointer side of drag and drop (copy following the cursor, threshold, auto-scroll, Esc cancel, drop line)
                  ui/tiles.js             plain folder / project / trash tiles (kind line, name, detail)
                  ui/context-menu.js      plain context menu (submenus, keyboard)
                  ui/dialog.js            plain in-page askName / confirm dialogs
                  debug-readout.js        TEMPORARY debug readout + "Add test shape"
                package.json {"type":"module"} so Node's test runner can load renderer modules (the browser ignores it).
src/core/       Document model + .acet and project formats (ES modules). Must never touch the DOM, Electron or the file system.
assets/fonts/   Red Hat Text + Red Hat Mono (used), Red Hat Display (kept, unused), each with its OFL licence file.
assets/icons/   App icons (empty; .gitkeep holds the folder).
test/core/      node:test suites for src/core. test/main/ for the plain-Node main modules. test/renderer/ for autosave,
                the DocumentController and the launcher's library actions (wired to a real library in a temp folder),
                and the launcher's gallery model. (Outside src so never packaged.)
.gitattributes  `* text=auto eol=lf`: LF line endings on every machine, so Git stops warning about LF/CRLF.
```

### src/core layout
```
index.js          Public entry point. Import core from here only. Does NOT export mutations.js.
session.js        DocumentSession: holds one open document and is THE ONLY WAY TO CHANGE IT. Undo/redo, groups,
                  history limit (HISTORY_LIMIT), unsaved flag, events. See "Change history" below.
inverse.js        How to reverse each mutation record (used by session.js for undo/redo).
file-format.js    .acet: serializeDocument, serializeSession, parseDocumentFile, FileFormatError (with .kind), migrations.
project-format.js Library project.json: serializeProject, parseProjectFile, assetBytes, PROJECT_FORMAT.
assets.js         createAsset(bytes, mimeType) -> { hash, asset }, sha256Hex, base64 helpers, findAssetHashes.
mutations.js      The low-level change functions: addNode, removeNode, moveNode, updateNode, duplicateNode,
                  addPage, removePage, updatePage, updateDocument, addAsset, removeAsset. Each mutates in place and returns a plain record
                  of what changed (with old values / old position). Rejected calls leave the doc untouched.
                  Only session.js and inverse.js may call these (tests too). A new mutation needs an inverse in inverse.js.
factory.js        createDocument, createPage, createNode(type, overrides), cloneNodeWithNewIds. Build new data; not mutations.
query.js          Read-only: walk, walkDocument, findNode, findPage, locateNode, getParent, findContainer, isSelfOrDescendant, collectIds.
validate.js       validateNode, validatePage, validateDocument, validateUpdate. Rejects anything not JSON-safe (NaN, Infinity, Map, functions).
schema.js         FORMAT, FORMAT_VERSION, enums, per-type defaults. A type's defaults() keys ARE its property list.
paint.js          createColor, createSolidPaint, COLORS.
ids.js            createId() = crypto.randomUUID().
errors.js         ModelError: thrown for every rule violation.
package.json      {"type":"module"} so Node treats core as ESM while main/preload stay CommonJS.
```

### Module format
- src/core is **ES modules** (`import`/`export`, `.js` files, explicit `./file.js` extensions). The renderer loads it with `<script type="module">` (verified working over file:// in the sandboxed renderer with Electron 45, including `crypto.randomUUID`). Node's test runner loads it natively.
- A `{"type":"module"}` package.json in `src/core/`, `src/renderer/` and `test/` scopes ESM to those folders. The root package.json has no `type`, so main.js and preload.js stay CommonJS (the sandboxed preload must be CommonJS).
- Main process code that needs core must use `await import()`, since CommonJS can't `require` ESM reliably. (Main still never needs core: the page serializes and validates; main only moves text and bytes to and from disk, reading project.json just for its name, dates and image list.)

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
- The document `id` is not the library project id. Import and Duplicate give the document a fresh `id`.

## Model rules (decided in prompt 02)
- Only a DocumentSession changes documents (it calls mutations.js internally). Query functions return live objects for speed; treat them as read-only.
- addNode/addPage/updateNode copy their inputs in, so callers never hold a reference into the document.
- moveNode `index` counts positions after the node is removed from its old place. x/y are not adjusted when reparenting yet. Keeping the visual position needs absolute transforms, which come with the canvas.
- Moving a node into itself or its own descendant is rejected.
- `children` can't be set through updateNode; use add/remove/move. `id` and `type` can never change.
- Mutations don't touch `modifiedAt`; saving sets it via `session.markSaved({ savedAt })`.
- Locked nodes aren't protected in the model. Locking is a UI rule, and undo needs to be able to change them.
- Removing an image node doesn't remove its asset from memory. Assets are never removed from the in-memory document; unused ones are just left out when saving.
- Adding an image: `const { hash, asset } = await createAsset(bytes, mimeType); session.addAsset(hash, asset);` then set `assetHash: hash` on an image node. Adding the same image again is a no-op (no undo step), so each image is stored once.
- Duplicate places the copy directly after the original in the same parent, with new ids throughout. Copies share assetHash.

## Change history (prompt 03)
- `const session = createSession(doc)` (or `new DocumentSession(doc, options)`). The session takes its own copy of the doc; read it via `session.document` (read-only by convention). From now on, **every change to a document goes through a session**: `session.addNode(...)`, `session.updateNode(...)` and so on, one method per mutation, generated automatically from mutations.js. Each returns a copy of the change record (e.g. `.nodeId` of a new node).
- **How undo works:** each undo step is a list of change records. Undo reverses them newest-first; reversing a record runs the opposite mutation, which returns a record that reverses the reversal. Redo is the same operation run on that result. So undo restores the exact previous document (same ids, order, every property), and redo brings back the same ids too (a duplicate's copy keeps its ids).
- **Groups:** `session.group('Label', () => { ...changes... })` makes everything inside one undo step. If the callback throws (a ModelError or any other error), everything it did is rolled back and the error re-thrown. The callback must be synchronous. For long actions like a drag: `beginGroup('Move')` at the start, changes during, `endGroup()` at the end, or `cancelGroup()` (e.g. Esc) to roll the whole group back. A single rejected change inside an open group does NOT cancel the group; the caller decides. Groups nest; only the outermost becomes a step. Undo/redo/markSaved throw while a group is open. Empty groups add no step.
- A new change clears the redo stack (when its step is committed, so a cancelled group keeps redo). Changes that change nothing (setting a value to what it already is, moving to the same place) aren't recorded.
- **History limit:** `HISTORY_LIMIT = 200` at the top of session.js. Override per session with `{ historyLimit }` (tests use Infinity). Oldest steps drop off.
- **Unsaved flag:** `session.isDirty` now means "not yet written to the library". A new session is clean (unless created with `{ startDirty: true }`, used for imported, duplicated and recovered work, which isn't in the library yet). Autosave reads `session.historyPosition` before serializing and calls `session.markSaved({ position, savedAt })` after the write succeeds, so edits made during the write still count as unsaved. markSaved sets `modifiedAt` (and optionally `name`) directly, outside the undo history, and fires a `saved` event. Undoing or redoing back to the saved point is clean again. Changes inside an open group count as unsaved.
- **Events:** `const off = session.on(event, fn)`.
  - `change` `{ action: 'apply' | 'undo' | 'redo' | 'rollback', label, records, inGroup }`. 'apply' fires for every change, including each change inside a group (so a drag can redraw live). 'rollback' fires when a group is cancelled or fails. markSaved and endGroup don't fire `change`.
  - `history` `{ canUndo, canRedo, undoLabel, redoLabel }`, only when one of these changes.
  - `dirty` `{ dirty }`, only when it flips.
  - `saved` `{ savedAt, name }`, after markSaved.
  - `renamed` `{ name }`, after `session.rename(name)` (Revisions 03): sets the document name outside the undo history and doesn't touch the unsaved flag, because the name belongs to the project (the library), not the design. Empty names throw.
  - Listeners get copies. A throwing listener doesn't break the session or other listeners; the error goes to the `onListenerError` option (default: re-thrown on its own microtask).
- `canUndo`, `canRedo`, `undoLabel`, `redoLabel`, `undoCount`, `redoCount` for menus. Labels are the mutation name (`updateNode`) or the group label; the UI will turn them into words like "Undo Move".
- View state (selection, zoom, scroll) must never go through the session.
- **Undo history lives in memory only.** Reopening a project starts with an empty history.

## Library (Revisions 02, recovery copies + rename in Revisions 03)
```
%LOCALAPPDATA%\Acetate\Library\          (default; stored in settings.libraryPath)
  library.json                          the index (see below): what the app reads
  folders.json                          recovery copy of the folder list (Revisions 03)
  Projects\<project uuid>\
    project.json                        the design (see "Project file"), no image data
    meta.json                           recovery copy of this project's index entry (Revisions 03)
    images\<sha256 hex>                 each image once, raw bytes, named by its hash
    thumbnail.png                       RESERVED for a cached thumbnail (not generated yet; comes with the canvas)
  Trash\<project uuid>\                 deleted projects. Never deleted for real.
  Damaged\<project uuid>-<time>\        projects that couldn't be read, set aside (never deleted)
```
- **Location (Robert approved, Revisions 02):** `%LOCALAPPDATA%\Acetate\Library`, i.e. `C:\Users\<you>\AppData\Local\Acetate\Library`. Local and always present, never redirected or synced (Robert's Documents folder is OneDrive-redirected, so `Documents\Acetate` would have landed in OneDrive), the standard Windows place for an app's own large data, untouched by updates/uninstall, hidden from casual tidying. Trade-off: nothing backs it up; Export .acet and normal PC backups cover that until the library can be moved (e.g. into Google Drive, which it's built to work in). Off Windows: `<userData>/Library`.
- The path is the `libraryPath` setting, filled in with the default at first launch (`defaultLibraryPath()` in main.js). It's main-only: the page can't read or change it. Moving UI comes later.
- Project folders are named by **id, not name**, so renaming never touches the disk layout.
- **Index (`library.json`):** `{ libraryVersion: 1, projects: [{ id, name, folderId, createdAt, modifiedAt, lastOpenedAt, pageCount, frame, rank }], folders: [{ id, name, createdAt, parentId, pattern, rank }], trash: [{ ...project, trashedAt }] }`, via JsonStore (atomic, corrupt-backup, `MIGRATIONS`). It's the fast lookup the app reads; the recovery copies are only read when rebuilding.
- **Prompt 07 additions (additive, `libraryVersion` stays 1):**
  - **Folders nest** (Robert, prompt 07; this ended the one-level Procreate-stack rule). `parentId` = the folder it's in, or null (top). Normalize drops parents that don't exist and breaks loops (a folder that leads back to itself goes to the top). `createFolder(name, parentId)`, `moveFolder(id, parentId)` (refuses "A folder can't go inside itself." for itself or anything inside it).
  - `deleteFolder` now moves what was in it (folders, projects, trashed projects) **up to its parent**, not to the top. It still never touches projects.
  - **`pattern`** on every folder (`"holo"`, `FOLDER_PATTERNS`; anything else becomes holo). It was the art behind the 07 folder's glass; since Prompt 07 Revisions 01 it's **stored but not shown**, kept so existing library.json / folders.json files stay as they are (my call: dropping it would rewrite every library and lose nothing useful by keeping it). Older libraries get it on their next launch (JsonStore rewrites library.json and folders.json when normalizing changed them).
  - **`rank`** (number or null) on projects and folders: their place in the launcher's **Custom** order within their container. `setOrder(items)` (`library.setOrder`, index `setRanks`) gives ranks 0, 1, 2… in the order given (all checked first; a bad id changes nothing). **Moving something to another container clears its rank** (null = not placed yet = shows first).
  - Recovery copies carry all of it: folders.json has parentId/pattern/rank; meta.json has `rank`. `setOrder` writes meta.json only for projects whose rank changed. A rebuilt library keeps nesting and Custom order (tested).
- **Recovery copies (Revisions 03): a rebuilt library loses nothing.** Everything the index knows also lives beside what it describes:
  - `Projects\<id>\meta.json` (or `Trash\<id>\meta.json`): `{ metaVersion: 1, id, name, folderId, createdAt, lastOpenedAt, trashedAt, rank }`. Written when the project is created, opened (lastOpenedAt), renamed, moved to/from a folder, its folder is deleted, trashed or restored. **Never by an ordinary autosave** (modifiedAt comes back from project.json's `savedAt`), so autosave isn't slowed. Tested: 5 autosaves write no meta.json.
  - `folders.json`: `{ foldersVersion: 1, folders: [{ id, name, createdAt, parentId, pattern, rank }] }`, in order. Written only when folders change (create, rename, delete) and only if it differs from the index. **Why a separate file rather than a backup copy of the index:** a whole-index backup goes stale on every open and autosave (lastOpenedAt, modifiedAt) unless it's rewritten as often as the index, while the folder list changes rarely; and the per-project facts already live in meta.json, so folders.json only has to hold what no project folder can: the folders themselves (names, order).
  - Whether a project is trashed is also its location (`Trash\` vs `Projects\`); location wins over meta.json.
  - A library from before Revisions 03 (no folders.json) gets folders.json and a meta.json for every project, once, on its next launch (from its index).
- **Load = reconcile** (`Library.load()`, at launch): folders on disk the index doesn't know are read and added from project.json overlaid with meta.json (so a **missing or corrupt index is rebuilt exactly**: names, folders and their order, which project is in which folder, last-opened times, trash). If the index was lost, the folder list comes from folders.json. A project whose folder no longer exists lands at the top level. A missing or broken meta.json just means less is recovered (project.json's name, top level, lastOpenedAt = modifiedAt), never a damaged project. Entries whose folder is gone are dropped (logged); a project whose project.json can't be read is moved to `Damaged\` and **reported once at startup** ("moved to the Damaged folder… Nothing was deleted"). A folder with no project.json at all (a first save that never finished) is set aside quietly. If the library folder can't be reached or listed, the index is left untouched (it would otherwise look like everything vanished) and the page shows "Acetate can't reach your library".
- A project found damaged when **opened** (full check in the page) is also moved to `Damaged\` and reported.
- **Saving a project** (`saveProject(id | null, { name, savedAt, content, images })`): new image files first (skipped if already on disk with the right size; bytes must match their hash), then project.json, then the index. `id: null` creates the project (new uuid) with `name`; after that, saves never change the name (only `renameProject` does), so an in-flight autosave can't undo a rename. **Images are written once; autosaves never rewrite them.** The page tracks which hashes it already sent, so image bytes cross IPC once per project.
- **Opening** (`readProject(id)`) returns project.json text and the image bytes it lists, and deletes image files project.json no longer lists (nothing can need them once the undo history is gone). If project.json is unreadable, nothing is deleted.
- **Trash:** `trashProject(id)` moves the folder to `Trash\` (refused while the project is open), `restoreProject(id)` moves it back. No UI yet.
- **Rename (Revisions 03):** `renameProject(id, name)`. The name lives in the library (index + meta.json); the folder keeps its id and project.json isn't rewritten. Its `document.name` copy can be older, so opening a project always uses the library's name (`parseProjectFile(..., { name })`). Not an undo step and not an edit: the page calls `session.rename`, so the title updates at once and nothing is autosaved. Open Recent updates via the index change; the session is by id so nothing changes there. Export uses the current name; Duplicate makes "<name> copy". A project not in the library yet is renamed in the page only and created with that name on its first change (if a rename lands while that first save is writing, the page passes the new name on).
- **Name rules** (`validateName` in library-index.js, for names a person types): trimmed; empty refused ("… can't be empty."); over 200 characters refused ("… can't be longer than 200 characters."); duplicates allowed, like Figma. The same rules apply to `createFolder` and `renameFolder` (Revisions 03: creating a folder with a blank name used to fall back to "Folder"; now it's refused). Names that come from files (import, rebuild) are cleaned leniently instead (trimmed, cut to 200, "Untitled" if empty).
- **Folders** (nested since prompt 07; UI in the launcher): `createFolder(name, parentId)`, `renameFolder`, `moveFolder(id, parentId)`, `deleteFolder` (its contents move up to its parent; projects are never touched), `moveProjectToFolder(projectId, folderId | null)`, `setOrder(items)`. All async; each also updates folders.json / the affected meta.json. Note: the **launcher's** Delete on a folder trashes every project inside it (at any depth) first and then removes its folders inside-out (see "Launcher"); `deleteFolder` itself still never touches projects.
- **Tile summary (prompt 06):** each index entry (projects and trash) also has `pageCount` (int or null) and `frame` (`{ width, height }` of the first top-level frame on the first page, or null), for the launcher's tiles. `summarizeDocument` (library.js) computes it from project.json on every save (main parses the JSON it's writing; cheap) and on a rebuild. Entries from before prompt 06 (no `pageCount`) get it once at load. Not in meta.json (it comes back from project.json). Additive: `libraryVersion` stays 1.
- **Create in a folder (prompt 06):** `saveProject(null, { …, folderId })` creates the project in that folder (ignored if the folder doesn't exist). Used by New inside a folder view and by the launcher's Duplicate.
- Every write uses writeFileAtomic (Drive lock retry). Moving folders (trash, restore, set aside) uses `moveWithRetry`, the same 6-step lock retry.

## Project file (`project.json`)
```
{ "format": "acetate-project", "formatVersion": 1, "appVersion", "savedAt",
  "document": { ...same as in .acet... },
  "assets": { "<sha256 hex>": { "mimeType": "image/png" } } }
```
- Same layout and versioning as .acet (shares `FORMAT_VERSION` and `MIGRATIONS`) but images are listed, not embedded. `assets` lists every image the session needs, including ones only the undo history references at save time.
- `serializeProject(session, { appVersion, savedAt })` → `{ text, assetHashes }`. It never touches image data (validates against empty stand-ins), so its cost grows with the design, not the images. `assetBytes(doc, hash)` gives raw bytes to write.
- `parseProjectFile(text, images)` rebuilds the .acet-shaped object and runs every .acet check (hashes included). A missing image file = damaged.

## .acet file format: the sharing format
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
- One self-contained file, written only by **Export .acet…** and read only by **Import .acet…** (and the command line / second launch). Never used for the library.
- Pretty-printed JSON, 2-space indent, UTF-8, trailing newline. A UTF-8 BOM is tolerated on open.
- `document` is the in-memory document minus `format`, `formatVersion` and `assets`, which live only at the top level.
- **Export** uses `serializeDocument(doc, …)`: only the images the design uses right now (undo-only images are left out). Written with writeFileAtomic to the path picked in the Export dialog (token-based, see Security).
- **Import:** `parseDocumentFile(text, { name })` (async: verifies hashes with crypto.subtle) checks JSON, `format`, version, top-level fields, the whole document, that every image's asset is present and matches its hash. Problems throw `FileFormatError` with a readable `message`, a technical `detail` and a `kind`: `'damaged'` ("This file is damaged and can't be opened."), `'foreign'` ("This isn't an Acetate file."), `'newer'` ("…made with a newer version of Acetate…"). It never returns partial data; a bad import leaves the open project alone.
- The imported project is named after the file (stem), gets a fresh document id, and is written into the library immediately. **Importing the same file twice makes two projects.** The original file is never touched.
- **Where it lands (prompt 07, Robert's choice):** Import from the **launcher** (header button, Ctrl+O / File → Import while the launcher shows, right-click Import…, or .acet files dropped on the window) adds the project to the folder being shown **without opening it** (`controller.importFile({ open: false, folderId })`, `controller.importFiles(files, { folderId })`), and its tile is selected and focused. File → Import from the project view, the command line and a second launch still open it, as before. Dropped non-.acet files are refused in one message ("Only .acet files can be imported."); a bad file among several is reported and the rest still land.
- **Versioning:** `MIGRATIONS` in file-format.js maps version n → a function that upgrades a parsed file to n+1. Empty for now (only v1). When FORMAT_VERSION goes up, add a migration; never edit old ones. A newer version is refused, never guessed at.

## Autosave (Revisions 02)
- `Autosaver` (src/renderer/scripts/autosave.js) decides **when**; `DocumentController.#writeToLibrary` does the write (serializeProject → `library.save`).
- **Timing** (constants at the top of autosave.js):
  - `SAVE_DELAY_MS = 1000` after the last change (debounced),
  - `SAVE_MAX_WAIT_MS = 3000`: never more than 3 s after the first unsaved change, so long unbroken editing still saves every few seconds,
  - **never while an undo group is open** (mid-drag): it rechecks every `GROUP_RECHECK_MS = 250` and saves once the group ends. A cancelled group (Esc) leaves nothing to save.
  - One save at a time; changes made during a write are saved next.
- So a crash loses at most ~3 s of work (plus an in-progress drag). Verified with a real hard kill.
- **Flush** (save now, even mid-group, where the in-progress state is written but still counts as unsaved) runs on Ctrl+S, before switching project (New, Import, Open Recent, Duplicate), on close, on reload and so on quit.
- **Failure:** the work stays in memory; it retries on its own after 2 s, 5 s, 10 s, then every 30 s (`RETRY_DELAYS_MS`); edits don't trigger extra attempts while failing. After each failed attempt the page writes a **recovery snapshot** (see Recovery). The first failure in a row shows **one** warning ("Couldn't save X to your library … Acetate will keep trying … Don't quit until the title stops saying 'not saved'"), never repeated while retrying, and deferred until any open command finishes so dialogs never stack. Ctrl+S that fails shows the error instead (once).
- **Leaving a project whose save fails** (close, reload, switching): "Couldn't save X to your library" with **Try Again / Close Anyway (or Reload Anyway / Continue Anyway) / Cancel** (Robert's choice). The detail says whether the latest changes are kept as recovery data. Going anyway keeps the snapshot for the next launch (`recovery.release`). Never closes silently with unsaved work.
- New project: an empty Untitled isn't in the library until its **first change** (Robert's choice), so empty projects never pile up. The first save creates it.
- Successful saves aren't logged (one a second would flood the log); creations, failures and recovery are.

## Saving-related UI (Revisions 02)
- **Window title** (Robert asked me to pick and report):
  - saved: `Acetate — Poster`
  - change waiting / saving: `• Acetate — Poster` (the dot shows for about a second after each edit)
  - save failing: `• Acetate — Poster (not saved)` until a save succeeds.
  Set via `document.title`; Electron mirrors it to the window.
- **Closing:** main's `close` handler lets the window close at once when the page reports `saveStatus: 'saved'`; otherwise it asks the page, which flushes and then calls `window.close()`. A crashed page never blocks closing.
- **Reload (Ctrl+R):** the page flushes, then main reloads it, and the reloaded page reopens the same project.

## Security
- File paths never reach the page. Library projects are referred to by **id**; main builds every path from a validated UUID (`isId`), and image file names must be 64-hex hashes, so the page can't point a write outside the library. For Export, main gives the page an opaque **token** for the file picked in the dialog; the page can only write through tokens it was given. Import returns file content, never the path.
- `libraryPath` is a main-only setting: `settings.getForPage()` leaves it out, and `update(…, { fromPage: true })` refuses it.
- IPC handlers reject calls from anything but the window's main frame.

## Preload API (window.acetate)
```
version                                   app version string
library.list()                            -> { projects: [{ id, name, folderId, createdAt, modifiedAt, lastOpenedAt, pageCount, frame, rank }],
                                               folders: [{ id, name, createdAt, parentId, pattern, rank }], trash: [{ ...project, trashedAt }] }
library.open(id)                          -> { ok, id, name, content (project.json), images: { hash: Uint8Array } } | { ok: false, error }
library.save(id | null, { name, savedAt, content, images, folderId })   -> { ok, id } | { ok: false, error }
                                          (null creates, in folderId if given)
library.rename(id, name)                  -> { ok, name } (trimmed) | { ok: false, error }   not a design edit
library.setAside(id)                      a project found damaged -> Damaged folder
library.trash(id) / library.restore(id)   -> { ok } | { ok: false, error }   (trash refuses an open project)
library.createFolder(name, parentId | null) -> { ok, id };  renameFolder(id, name);  deleteFolder(id);
library.moveToFolder(projectId, folderId | null);  moveFolder(id, parentId | null)
library.setOrder([{ kind: 'project' | 'folder', id }])   the launcher's Custom order within one container
library.onChange(cb) -> unsubscribe
files.import()                            Import dialog + read -> { canceled } | { ok, fileName, content } | { ok: false, fileName, error }
files.chooseExportPath(suggestedName)     Export dialog      -> { canceled } | { ok, token, fileName }
files.write(token, content)               safe write          -> { ok: true } | { ok: false, error }
settings.get()                            -> settings object (without libraryPath)
settings.update(partial)                  -> { ok, settings } | { ok: false, error }   (validated in main)
settings.onChange(cb) -> unsubscribe      cb(settings)
recovery.write(content, projectId, name)  write this window's recovery snapshot (.acet text)
recovery.discard()                        delete it (the work is in the library again)
recovery.release()                        keep it for next launch and stop tracking it (left a project that couldn't be saved)
recovery.adopt(snapshotId)                after restoring a snapshot at startup, it becomes this window's snapshot
startup.begin()                           once per launch (a reload gets its project back)
                                          -> { items: [{ kind: 'recovery' | 'import' | 'project', ... }], problems, damaged, notOpened, libraryError }
log.report(level, message, stack)         add a line to the log file (info | warn | error); rate-limited in main; never throws
dialogs.saveFailed({ name, error, action, kept })   -> 'retry' | 'proceed' | 'cancel'   (action: close | reload | switch)
dialogs.showMessage({ type, title, message, detail })   type: info | warning | error
dialogs.showError({ title, message, detail })
window.setDocumentState({ saveStatus, canUndo, canRedo, projectId, view, projectOpen })   menu greying, close guard,
                                          which project is open (view: 'launcher' | 'project'; projectOpen: maybe behind the launcher)
window.close()                            close without asking again (after the page saved or the user chose to go)
window.reload()                           reload (after the page saved)
onCommand(cb(command, payload)) -> unsubscribe   home, new, import, import-file {read result}, open-project {id}, save,
                                          duplicate, export, undo, redo, close-project, debugAddShape, close-requested,
                                          reload-requested
```
Errors come back as `{ ok: false, error }` values, not rejected promises (Electron mangles rejected IPC errors).

## App data (prompt 05, updated Revisions 02)
Settings and state live in Electron's userData folder, `%APPDATA%\Acetate` (named from `productName`). Projects live in the library (above), never here, and never in the user's documents.
```
%APPDATA%\Acetate\
  settings.json        { settingsVersion, ...settings }
  app-state.json       { stateVersion: 2, window: { x, y, width, height, maximized }, lastSession: { projects: [{ id }], activeIndex } }
  Recovery\<uuid>.json recovery snapshots (only exist while work couldn't be saved to the library)
  logs\acetate.log     the log file (+ acetate.1.log, acetate.2.log); see "Log file"
  *.corrupt-<time>.json backups of any of the above that were unreadable
  recent-files.json    LEFT OVER from before Revisions 02; no longer read or written (harmless)
  (plus Electron/Chromium's own folders: Cache, GPUCache, Local Storage, …)
```
- All JSON files go through `JsonStore` (json-store.js): written with writeFileAtomic, queued in order, flushed before quit. **A corrupt file never stops Acetate:** it's renamed to `<name>.corrupt-<ISO time>.json`, defaults are used and a fresh file is written. Missing or invalid individual values fall back to their defaults. A file from a newer version is read as far as possible but not overwritten. Each has a version number and a `MIGRATIONS` hook (n → n+1).
- **app-state.json v1 → v2** (Revisions 02): the old path-based lastSession is dropped (old .acet files aren't library projects; import them). Window bounds are kept.

## Settings (prompt 05, updated Revisions 02, prompt 07 and 07 Revisions 01)
There's no settings screen yet. **theme, reduceMotion and dotGridReactions are stored but unused** (07 applied the last two to the dot grid and folder motion; both were removed in 07 Revisions 01, and the settings stay in settings.json so nothing breaks). launcherSort is used.
| key | values | default |
|---|---|---|
| theme | "system" \| "light" \| "dark" | "system" |
| reduceMotion | "system" \| "on" \| "off" | "system" |
| dotGridReactions | boolean | true |
| recentFilesLimit | integer 0–50 (how many projects File → Open Recent lists) | 15 |
| startupBehavior | "restoreSession" \| "launcher" | "restoreSession" |
| launcherSort | "lastOpened" \| "name" \| "created" \| "custom" (the launcher's sort control; prompt 06; custom = the order you drag things into, prompt 07) | "lastOpened" |
| libraryPath | absolute path, or "" before first launch fills it in. **Main-only.** | "" → `%LOCALAPPDATA%\Acetate\Library` |
- `recoveryIntervalSeconds` was removed in Revisions 02 (autosave replaced timed snapshots); it's dropped from old files like any unknown key.
- Read and changed only in main (`SettingsStore`). The page reads via `settings.get()` (`getForPage`), requests changes via `settings.update()` (unknown keys, main-only keys or invalid values are rejected), and hears `settings.onChange`.

## Open Recent (Revisions 02)
- File → **Open Recent** lists library projects by `lastOpenedAt`, newest first, up to `recentFilesLimit` ("No Projects Yet" when empty). There's no Clear Recent and no missing-file handling: projects can't go missing. A project's `lastOpenedAt` is set whenever it becomes a window's project (opened, created, imported, duplicated, restored).
- The menu is rebuilt only when the list it shows changes (every autosave touches the index).

## Session restore (prompt 05, updated Revisions 02)
- `lastSession` (app-state.json) lists the open **project ids**, in order, plus which was active. It's a list even though there's one project per window today; tabs (prompt 08) will restore every entry. A project open behind the launcher (Home) still counts as open; Close Project removes it.
- Updated by `SessionTracker` whenever a window's project changes (opened, created by its first save, imported, duplicated, restored) or it goes back to an untitled one (New), and again on quit. Windows closing as part of quitting don't count, so they reopen next time. An untitled project not yet in the library is never in the session.
- At launch the page calls `startup.begin()` (once per launch; a reload gets its own project back). Main offers recovery first, then `planStartup` decides what opens:
  1. recovered snapshots (if Restore was chosen), newest first;
  2. an `.acet` on the command line (imported as a new project), or else (with `startupBehavior: "restoreSession"`) the last session's projects, active first. Projects no longer in the library (trashed) are skipped silently. `"launcher"` restores nothing. When nothing opens, the launcher shows (prompt 06).
  A project covered by a recovery snapshot isn't opened again from the library.
- **One project per window until tabs:** only the first planned item opens; others are listed in an info message.

## Recovery snapshots (Revisions 02: now the fallback for autosave)
- Decision (Robert asked me to choose): **kept, but only as the fallback for when the library can't be written.** Autosave covers crashes on its own (≤ ~3 s lost), so there are no timed snapshots any more. Snapshots go to app data, a different folder (usually a different place) from the library, so they still work when the library's drive is locked, full or unreachable.
- When a save fails, the page writes the whole project (`serializeSession` output, so undo-needed images too) as a snapshot: `Recovery\<window uuid>.json` = `{ recoveryVersion: 2, writtenAt, projectId, projectName, file: <.acet JSON> }`. Rewritten after every failed attempt; deleted as soon as a save succeeds (or the work is undone back to what's in the library).
- Leaving the project anyway (Close / Reload / Continue Anyway) keeps the snapshot (`recovery.release`). Main **no longer deletes snapshots when a window closes**; the page decides.
- **So a snapshot at launch is work that never reached the library.** Main shows "Some work wasn't saved to your library last time. Restore it?" listing each (name and time), with **Restore** / **Discard** (Esc = Restore). Restore opens it as unsaved work attached to its project (if still in the library, else as a new project), and autosave writes it straight into the library, which then removes the snapshot. Discard deletes all snapshots.
- Version 1 snapshots (from before the library: `originalPath`/`fileName`) are still read and restore as new projects.
- Unreadable snapshots are renamed `<id>.corrupt-<time>.json` (kept, not offered). Snapshot ids must be UUIDs.

## Stale temp cleanup (prompt 05)
- `cleanupStaleTempFiles(dir)` deletes files in that one folder (no subfolders) that are **older than an hour** and match exactly `^\..+\.[0-9a-f]{12}\.acetate-tmp$`: Acetate's own temp-file name. Nothing else is ever touched, and it never throws.
- Runs at launch on the app data, Recovery and library folders; on a project's folder and images folder when it's opened; and after every successful export, on its folder.

## Single instance (prompt 05)
- `app.requestSingleInstanceLock()`: launching Acetate again just focuses the existing window (restoring it if minimised) and the second process exits (~0.1 s).
- If the second launch was given an `.acet` path (ready for double-click once packaging registers the file type), main reads it and sends `import-file`; the page saves the current project and imports it as a new project. At first launch, a file on the command line is imported instead of restoring the last session.
- The lock is per userData folder: two Acetates with different userData don't see each other (matters when driving the app; see below).

## Log file (Revisions 01)
- **Location:** `%APPDATA%\Acetate\logs\acetate.log`. **Help → Open Log Folder** opens the `logs` folder in File Explorer (`shell.openPath`).
- **Rotation:** when the next line would take acetate.log past ~1 MB, it's rotated: acetate.log → acetate.1.log → acetate.2.log, and the old .2 is deleted. So at most 3 files, ~3 MB. The current size is read from disk on first write, so the cap holds across launches.
- **Line format:** `2026-10-25T12:00:00.000Z WARN  [main] message`, with ISO UTC timestamp, level (INFO / WARN / ERROR), source (`main` or `page`) and message. Stack traces and multi-line messages follow on lines indented by 4 spaces.
- **What's logged:**
  - launch, with app version, Electron version, OS and architecture, and "Quit cleanly" at the end of a clean quit (so a missing one means a crash);
  - every `console.warn` / `console.error` in main, plus uncaught exceptions (monitor only) and unhandled rejections;
  - every warning and error from the page, via `log-bridge.js` → `acetate.log.report` → main. **Rate-limited per window: 20 messages per 10 s**; a "N more page message(s) were dropped" line is written when the window ends;
  - library: projects created ("Created project X in the library"), which project is open, **save failures with the reason** ("Saving X failed: …"), saving working again, exports, trash, damaged projects set aside, index rebuilt/corrupt, project folders gone; Drive-lock retries; the page process crashing or hanging. Individual successful autosaves are NOT logged;
  - recovery events (snapshot written, kept for next launch, found at launch, Restore/Discard chosen, restored, discarded).
- **Never logged:** document content or paths. Projects are named by name or id. As a safety net, the logger scrubs every line: drive or UNC paths ending in `.acet` / `.acetate-tmp` become the file name, the app's own folder becomes `<app>`, and the user's home folder becomes `~`. Don't log `FileFormatError.detail` or JSON parse error messages from document, project or snapshot text: they quote content.
- **Never crashes or slows the app:** writes are async and queued (at most 500 pending lines), every failure is swallowed silently, and the logger never calls console itself. Only the instance holding the single-instance lock writes the log.

## Launcher (prompt 06)
The home screen: `src/renderer/scripts/launcher/` (launcher.js = DOM and wiring, gallery-model.js = pure logic, library-actions.js = folder/trash actions, drag.js = dragging). Bare bones since 07 Revisions 01 (see "Look and feel"); this section is the behaviour, which is unchanged from 06–07.
- **When it shows:** at launch when nothing opens (empty library, nothing to restore, `startupBehavior: "launcher"`), after File → Home, after Close Project. The window shows either the launcher or the project view (`#launcher` / `#project-view` in index.html); `DocumentController.view` decides (`'launcher' | 'project'`), `onViewChange` tells app.js.
- **Projects stay open behind it (Robert, prompt 06):** Home never closes the project; it keeps autosaving and can't be deleted. The header shows **Back to <name>** (text button) while a project is open; double-clicking its tile also returns. Until tabs, opening a different project replaces the open one (saving it first). `controller.isOpen` / `isProjectOpen(id)`; with nothing open the controller holds a blank Untitled stand-in that never reaches the library (`ctx.open = false`).
- **Window title on the launcher:** `Acetate — Home`, with the open project's dot while it saves, and `(Poster not saved)` if its saves are failing.
- **Layout (top to bottom, plain):** header (the `ACETATE` `.wordmark`, the mono line `V0.1.0 · LOCAL · 7 PROJECTS · 3 FOLDERS`; right: native buttons Back to <name> (only when open), Select, Import… `Ctrl+O`, New `Ctrl+N`); section bar (breadcrumb `Projects` / `Projects / Client work` / `Projects / Trash`, sort button `Sort: Last opened ▾`, a line); the gallery (scrolls): a plain grid of boxes (`auto-fill, minmax(180px, 1fr)`). No footer, no background. Usable from 1440×900 (7 columns) down to 1024×640 (5 columns), no horizontal overflow.
- **Tiles:** each a box with a kind line (`Folder` / `Project` / `Deleted project` / `Trash`, mono), the name and the detail line. Folders also have a stronger border; the Trash tile a dashed one. Selected = a filled background; keyboard focus = a 2px outline (`:focus-visible`). The name only covers its own text (and tiles are at least 96px tall), so there's room to double-click a tile to open it without hitting the name, which renames.
- **Gallery:** folders and loose projects side by side, sorted together; a **Trash** tile at the end (top level only, once the library isn't empty or the trash has something). Views: top, one folder (its folders and projects; folders nest since prompt 07), trash (trashed projects). A folder view whose folder vanished falls back to the top.
- **Sort** (`launcherSort` setting, remembered): Last opened (newest first; a folder counts as opened when its newest project at any depth was, else when it was made), Name (A→Z, case-insensitive, numbers in number order), Created (newest first), **Custom** (prompt 07: by rank; things not placed yet come first, newest created first). Ties fall back to name, then id. **Dragging a tile between others reorders and switches the sort to Custom.**
- Tiles are rebuilt on every render. Library refreshes wait while an action runs or a drag is in progress, then catch up.
- **No New tile** (Robert, prompt 06: redundant with the header's New and the right-click menu).
- **Tile text:** folders `3 PROJECTS` / `1 PROJECT` / `EMPTY` (counts every project inside, at any depth; a folder holding only empty folders says EMPTY); projects `EDITED 2 HRS AGO` (my pick of the two options; `timeAgo`: JUST NOW, N MIN AGO, N HR(S) AGO, YESTERDAY, N DAYS AGO, 19 AUG, 19 AUG 2025); trashed `DELETED …`. (The index still records `pageCount` and `frame` for each project; nothing shows them since the 06 preview was removed.)
- **Interactions** (no buttons on tiles, ever):
  - Click selects (one). Click on empty space clears. Double-click opens: a project → project view, a folder → folder view, Trash → trash view. **Double-click the name renames** instead.
  - Right-click (or Shift+F10 / the Menu key on a focused tile) opens the menu (a plain in-page menu). Folder: Open, Rename, Move to folder ▸, Move out of folder (when in one), Delete. Project: Open, Rename, Duplicate, Export .acet…, Move to folder ▸, Move out of folder (when in one), Delete. "Move to folder ▸" lists every folder by path ("Clients / Acme"), except where the item already is and (for folders) itself and what's inside it, plus New folder…. "Move out of folder" moves one level up. Trashed project: Restore. Trash tile: Open. Empty space: New project, New folder… (in the folder shown), Import… (none in the trash view).
  - Keyboard: every tile is a Tab stop; arrows move (and select), Home/End, Enter opens, Space selects (toggles in select mode), F2 renames, Delete deletes, Ctrl+A selects all in select mode. **Esc, Backspace and Alt+← work anywhere on the launcher** (not just in the gallery; never while typing, in a menu/dialog or mid-drag): Esc leaves select mode → clears the selection → goes up a level; Backspace / Alt+← go up. The gallery is a `listbox`; tiles are `option`s with `aria-label` like "Folder Client work, 3 projects".
  - **Inline rename:** the name becomes a field with the name selected. Enter saves, Esc cancels, clicking away saves. A refused name (same rules as before, `names.js` `checkName`, main has the final say) shows the error; after Enter the field stays to fix it, after clicking away the old name stays. Renaming the open project also renames its session (title updates at once).
  - **Select mode** (Select button, which reads Cancel while on): click tiles to toggle. The action bar (a plain box along the bottom) shows `N selected`, Group into folder… (asks for a name in an in-page dialog, default "New folder"; the new folder is made in the folder shown), Move to folder (menu above the button), Move out of folder (folder view only; one level up), Delete, Done. Folders group and move like projects (they nest). In the trash: Restore, Done. Select mode ends after an action.
  - **Delete:** projects go to the trash (no question; they can be restored). **A folder with projects (at any depth) asks first (in-page confirm), then trashes them and removes the folder and every folder inside it, inside-out** (Robert's choice, prompt 06); an empty folder goes without asking. Restored projects whose folder is gone land at the top level. **The open project is never deleted**: if it's in the selection nothing is deleted and a message says to close it first (File → Close Project). No permanent delete yet.
  - **Duplicate** (right-click): a copy named "<name> copy" in the same folder, not opened, selected afterwards. Of the open project: saved first, so the copy is current. **Export .acet…** (right-click): any project, open or not.
  - No hover or press effects.
- **Inside a folder (prompt 07):** the gallery is replaced by the folder's contents in the same grid. The breadcrumb reads `Projects / Clients / Acme`, every part above the current one a button. Above the grid, the **folder heading**: a `← Projects` button (or `← <parent>` when nested), then the folder's name. The trash view gets the same heading ("Trash").
- **Ways out** (each goes up one level and focuses the folder you came from, scrolled into view): Esc, Backspace, Alt+←, the mouse's back button (`mouseup` button 3), `← Projects`, a breadcrumb part (jumps to that level, focusing the folder leading back down). **File → Home (Alt+Home) goes straight to the top** from any depth, focusing the top-level folder you were in (also when coming back from a project).
- Views switch at once (no transition). Going in or out closes any menu and leaves select mode.
- **Drag and drop (prompt 07, Robert asked for it):** see "Drag and drop" below.
- **Empty states:** empty library: "Nothing here yet" / "Your projects live in a library on this computer and save themselves as you work. Start a new one, or import an .acet file someone shared with you." with New and Import… (Select is disabled). Empty folder: `THIS FOLDER IS EMPTY · DRAG PROJECTS HERE, OR USE THEIR RIGHT-CLICK MENU`. Empty trash: `TRASH IS EMPTY`.
- **Refreshing:** the launcher re-reads `library.list()` on `library.onChange` (debounced 80 ms) and re-renders only if it changed (autosave touches the index every second), never while a rename field is open (it catches up after), and every minute for the "… AGO" labels. Focus stays on the same tile (or its neighbour) across re-renders.

## Removed in Prompt 07 Revisions 01
The 06–07 UI kit (glass, buttons, tiles), the holo folder recipe, the folder motion and the living dot grid were removed in Prompt 07 Revisions 01; they live in git history at the 07 commit (`392fb1e`).

## Drag and drop (prompt 07, Robert asked for it)
The page's own pointer events (launcher/drag.js), not HTML drag and drop, so the launcher decides every drop target itself. Decisions by `dropAction` / `dropZone` / `reorderKeys` in gallery-model.js (unit-tested); DOM hit-testing in launcher.js (`#resolveDrop`).
- A press that moves 6px becomes a drag (projects and folders only; not trashed projects, not in the trash view, not while renaming). A plain copy of the tile follows the cursor; the originals dim. Several selected tiles drag together, with an "N items" line. The gallery auto-scrolls near its top/bottom edge. Esc, or letting go over nothing, cancels (nothing moves). The click that ends a drag is swallowed.
- **Targets:** the middle of a tile drops onto it, its outer 22% on each side places before/after it (`DROP_EDGE`); gaps between tiles reorder relative to the nearest tile in that row. Targets are marked with a dashed outline; a reorder shows a line between tiles.
  - **Folder:** move in. Refused if already there or a folder would go inside itself.
  - **Project:** a new folder holding both (asks for a name, like Group into folder). In Custom order it takes the target's place.
  - **Trash tile:** delete, same rules and confirmation as Delete.
  - **`← Projects` / a breadcrumb part** (`data-drop-folder`): move to that level.
  - **Before/after a tile:** reorder. Saves the whole view's order (`setOrder`) and switches the sort to Custom.
- **Files from outside:** dragging files over the launcher shows the copy cursor; dropping imports the .acet files into the folder shown, without opening them (see ".acet file format"). Elsewhere (project view) drops are ignored; nothing ever navigates.

## Menu and shortcuts (Revisions 02, updated prompt 06)
- **File:** Home (Alt+Home), New (Ctrl+N), Import .acet… (Ctrl+O), Open Recent ▸ (library projects), Save Now (Ctrl+S), Duplicate (no shortcut; Ctrl+D is kept free for duplicating layers later), Export .acet… (Ctrl+Shift+E), Close Project (Ctrl+W), Exit.
  - **Home** shows the launcher at its **top level** (prompt 07: also from inside a folder); the project stays open behind it. **Alt+Home** is the Windows convention for "go home" (browsers, Explorer) and keeps the Ctrl+Shift letters free for design tools (my pick, prompt 06).
  - **Import .acet…** on the launcher adds the project there without opening it (prompt 07); from the project view it opens, as before.
  - **Close Project** saves the project, closes it and shows the launcher (needed because Home keeps projects open; a project has to be closed before it can be deleted).
  - **Duplicate** (replaces Save As) makes a copy in the library named "<name> copy" and opens the copy (like Save As used to: you carry on in the copy; the original is saved first and untouched). The copy starts with an empty undo history. (The launcher's right-click Duplicate is different: it doesn't open the copy.)
  - On the launcher, Duplicate, Export, Undo and Redo are greyed out (they act on the design); Close Project is greyed out when nothing is open. `updateMenuState` in menu.js, fed by the page's `setDocumentState({ view, projectOpen, … })`.
  - New on the launcher inside a folder view creates the project in that folder.
- **Edit:** Undo (Ctrl+Z), Redo (Ctrl+Shift+Z; also Ctrl+Y, caught in main.js `before-input-event` because a Windows menu item can only show one accelerator). Greyed out when unavailable. **While a text field has focus** (a tile's rename field, a dialog's name field), Undo/Redo go to the field (`document.execCommand`) instead of the design.
- **View:** Reload (Ctrl+R; the page saves first and reopens the same project), Toggle DevTools (Ctrl+Shift+I).
- **Debug (TEMPORARY):** Add test shape (only acts while a project is showing).
- **Help:** Open Log Folder.
- Menu items don't do the work; they send a command to the page, which owns the session.
- The launcher's own keys (arrows, Enter, F2, Delete, Esc, Shift+F10…) are handled in the page, not the menu (see "Launcher").

## TEMPORARY: debug readout and Debug menu (prompt 04)
- `src/renderer/scripts/debug-readout.js`, `src/renderer/styles/debug.css`, the `#debug-readout` element in index.html, the Debug menu in menu.js and the `debugAddShape` command in app.js. They show project name, library id (first 8 chars, or "(not created yet)"), page count, node count and autosave status (Saved / Waiting to save / Saving… / Not saved (retrying)) under the splash wordmark in the project view, plus "Add test shape" (a random rectangle through the session).
- The TEMPORARY Rename Project… (Revisions 03) was removed in prompt 06; renaming lives in the launcher.
- All marked `TEMPORARY` in code. **Remove them all when the real workspace UI arrives.**

## Notes for later (don't build yet)
- **The launcher becomes the permanent "home" tab in prompt 08,** always first in the tab bar and one click away. Today it's a screen the window switches to (File → Home) with a "Back to <name>" text button in its header standing in for tabs; remove that button when tabs land. Opening another project from the launcher currently replaces the open one (one project per window); with tabs it should open a tab. It shows on its own when nothing is open, or with `startupBehavior: "launcher"`.
- **Status blip:** a small coloured dot before project names (in tabs and the gallery) that shows a project's state through colour, like a notification blip. What it shows is still being decided now that saving is automatic (ideas: changed since last export, save error, currently open, newly imported). The gallery doesn't mark the open project yet.
- **Renaming a project that's open in another window/tab** (tabs, prompt 08) will need that window's session told too (`session.rename`). Today `renameLibraryProject` handles this window's open project.
- **Thumbnails (prompt 20):** `Projects\<id>\thumbnail.png` is reserved; generate it with the canvas. The index's `pageCount`/`frame` are there for tiles if the new design wants them.
- **The new visual design** (HALFWIT Studios brand) is being planned separately; the UI is bare bones until then. The 06–07 look is in git at `392fb1e` if anything from it is wanted back.
- **Theme:** the page follows the OS (light or dark placeholder greys) again since 07 Revisions 01; the 06 light pin (`data-theme="light"`, `FORCE_LIGHT`) was removed with the rest of 06's look.
- **Moving the library** (e.g. into Google Drive): change `libraryPath` from main only, move the folder with the Drive lock retry, then reload the library. Not built.
- Tabs (prompt 08) must restore every lastSession entry and every recovered snapshot (the plan already lists them all), and set lastSession.activeIndex on switching.
- Keyboard shortcuts are wired through the menu for now. Revisit when the workspace exists (text fields, tool shortcuts).
- File associations (double-click an .acet = import) and jump lists come with packaging (electron-builder); the single-instance hand-off is already in place. Packaging must ship `assets/fonts/`.
- The theme, reduceMotion and dotGridReactions settings are stored but unused; apply them when there's a settings screen and something they control.

## Tests
- `npm test` runs `node --test "test/**/*.test.js"`. Node's built-in runner only, with no test dependencies. **273 tests.**
- Prompt 07 Revisions 01 removed 28 tests that checked removed styling or animation: all of folder-geometry (10) and dot-grid-model (14), the two preview-size tests and "folder changes" (gallery-model), and "export tells activity listeners…" (document-controller; the activity events only fed the dot grid). Mixed tests kept their behaviour part: "a folder counts every project in it" (was "a folder's cards…"), the nested-folders test without its cards line, and the two import tests without their activity-event lines.
- Prompt 07 added: **gallery-model** (nested views, counts at any depth, Custom sort, viewUp/viewHome focus, drop zones, drop actions incl. place/trash/group/reorder/refusals, reorderKeys; folders group/move in select mode); **library** (nesting, moveFolder can't go inside itself, deleteFolder moves contents up a level, pattern default + backfill of an older library, ranks persist + survive a rebuild + cleared on move); **library-actions** (nested move/delete inside-out with the confirm count, group a folder and a project inside the current folder, setOrder); **document-controller** (import from the launcher into a folder without opening, dropped files incl. a broken one).
- Prompt 06 added: **gallery-model** (top view = folders + loose projects only, the three sorts incl. folder last-opened and ties, sort doesn't mutate, folder view filter, trash view, vanished folder → top, timeAgo, tile details and aria labels, header line, which select-mode actions apply, inline rename rules via checkName); **library-actions** on a real library (group three into a new folder then move one out, blank folder name refused, move into a folder + folder rename rules, delete to trash + restore, folder with projects asks then trashes them and restores to the top level, empty folder without asking, the open project blocks the whole delete); **library** (summary: page count + first top-level frame, kept current on save, no frame; summarizeDocument edge cases; summary survives a rebuild and is backfilled for an old index; create straight into a folder incl. meta.json, unknown folder → top); **document-controller** (launcher when nothing is open, Home keeps the project open and undo waits, reopening the open project just shows it, Close Project saves and closes, New in a folder, rename from the launcher for the open and other projects, Duplicate of a closed project into its folder without opening, Duplicate of the open project includes unsaved edits, Export of a closed project). The controller tests now start from File → New (`setup({ openNew })`).
- Revisions 03 added: library rebuild after the index is deleted and after it's corrupted (folders, names, order, projects in folders, last-opened order and trash all identical), projects whose folder no longer exists → top level, deleting a folder updates the recovery copies, an older library gets its recovery copies backfilled, a broken meta.json still recovers the project, ordinary autosaves write no meta.json, rename rules / duplicates / persistence / autosave can't overwrite a rename, folder name rules; session.rename (no undo step, not dirty); controller rename (no undo step, title, refused name, Export and Duplicate names, reopen uses the library name, renaming before the project exists).
- test/core: factory, query, mutations, json, session (incl. the 1000-change seeded stress test), file-format (.acet round trip, asset dedupe, image cleanup vs history, corrupt/wrong/missing/newer files), **project-format** (project.json round trip, no image data in it, missing/corrupted image files = damaged, error kinds, export → import round trip).
- test/main: file-io (atomic write, lock retry, stale temp cleanup), settings (incl. libraryPath main-only), app-state (incl. the v1 → v2 migration), session-restore (SessionTracker by project id, planStartup), recovery (RecoveryStore v2 + reading v1), logger, **library** (new library, create/save/read, index persistence, images written once, hash checks, invalid ids, orphan image cleanup, rebuild from missing and corrupt index, corrupt project set aside and reported, unfinished folder set aside quietly, entries whose folder is gone, set aside on open, unreachable library leaves the index alone, trash + restore, Drive-lock retry on trash, folders).
- test/renderer: **autosave** (debounce, ceiling, nothing mid-group then save after, cancelled group, undo to clean, flush, mid-group flush, edits during a write, failure + retry schedule + one first-failure report, throwing save function, startDirty, re-attach after failure), **document-controller** wired to a real library in a temp folder (first change creates the project, import twice = two projects, bad imports, command-line import, switching flushes first, damaged project set aside on open, Duplicate, Export round trip, close and reload save first without asking, save failure on close: Try Again / Close Anyway keeps a snapshot / Cancel stays open / "couldn't keep" wording, one notice for background failures, snapshot removed once saving works).
- Test temp folders go in the OS temp dir via test/main/helpers.js.
- The Electron glue (main.js, menu.js, ipc.js, dialogs, title) isn't unit-tested. It's checked by driving the real app (see the status log).

## How things work (learned in setup)
- Run with `npm start`. Electron is pinned at ^45 in devDependencies (not dependencies), because electron-builder refuses to package when electron is a runtime dependency. The app ships no other npm packages.
- **ELECTRON_RUN_AS_NODE gotcha:** shells spawned by VS Code extensions (including Claude Code) inherit `ELECTRON_RUN_AS_NODE=1`, which makes Electron run as plain Node and crash with "Cannot read properties of undefined (reading 'whenReady')". Clear it first: PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE`. A normal terminal isn't affected.
- The Electron binary downloads on the first `npm start`, not during `npm install`, so the first launch needs internet once. After that it's offline.
- The sandboxed preload can't read files, so main.js passes the app version via `additionalArguments` (`--acetate-version=x.y.z`) and preload reads it from `process.argv`. Use the same pattern, or IPC, for any other startup values.
- The window's `backgroundColor` is hard-coded in main.js (`WINDOW_BG`) because it's needed before CSS loads. It follows the OS theme and **must be kept in sync with `--color-bg` in tokens.css** by hand. That's the one allowed exception to "no hard-coded colours".
- index.html has a strict Content-Security-Policy (`default-src 'self'`, no inline scripts or styles, `connect-src 'none'`, `font-src 'self'`). The bundled fonts load under it from `../../../assets/fonts/` (file://). Don't loosen it without a reason written here.
  - So **no `style="…"` attributes** (and no innerHTML with them): set per-element values through the CSSOM (`el.style.width = …`), which the CSP allows (drag.js positions the dragged copy this way).
- Robert's Windows is in dark mode, so the bare-bones page shows the dark placeholder greys there.
- main.js blocks all navigation (`will-navigate`) and new windows (`setWindowOpenHandler` denies). Later multi-window features should create windows from main, not from the page.
- tokens.css: `@font-face` rules, then light values on `:root`, dark values under `prefers-color-scheme: dark`, plus `data-theme="light"|"dark"` on `<html>` to force a theme later. Reduced motion sets durations to 0.01ms (not 0, so transitionend events still fire). It also holds the type-role classes `.wordmark`, `.meta`, `.tabular`. It's back to its 05 content (07 Revisions 01).
- **Windows PowerShell 5.1 and UTF-8:** `Get-Content -Raw` + `Set-Content` re-encodes files (turned `…` into mojibake and added a BOM). Edit source files with the editor tools, not PowerShell text replacement.

### Driving the real app (for checks)
- **Electron ignores the `APPDATA` environment variable** for userData (it asks Windows directly). Setting `APPDATA` to a scratch folder does NOT isolate a test run: it writes to Robert's real `%APPDATA%\Acetate`. (This happened once in Revisions 02 and was cleaned up by hand.) `LOCALAPPDATA` IS read from the environment by `defaultLibraryPath()`, but only at first launch, after which the path is stored in settings.
- What works: a driver loaded with `NODE_OPTIONS=--require driver.js` that hooks the first `require('electron')` (Module._load) and calls `app.setPath('userData', <scratch>)` before main.js reads any path, plus `LOCALAPPDATA=<scratch>` for the library. `require('electron')` can't be called directly from the `--require` file (the module isn't registered yet). The driver stubs `dialog.showMessageBox/showOpenDialog/showSaveDialog`, clicks real menu items (`Menu.getApplicationMenu().getMenuItemById(id).click(...)`), and reads the page with `executeJavaScript`.
- **Every process in the test needs the driver**, including a second launch for the single-instance test: the lock is per userData, so a second launch without it becomes a separate full app on the real data.
- Check afterwards that the real `settings.json` / `app-state.json` hashes didn't change.
- **Call `win.setIgnoreMouseEvents(true)` in the driver (prompt 07):** otherwise Robert's real mouse over the test window sends pointer moves that spoil the checks. Injected `sendInputEvent` input still arrives.
- **Start the test app with `disable-features=CalculateNativeWinOcclusion`, `disable-backgrounding-occluded-windows` and `disable-renderer-backgrounding` (07 Revisions 01).** When Robert's other windows cover the test window, Windows occlusion stops its frames: `capturePage()` returns stale pictures, and injected mouse moves during a drag only arrive with the release. (07's animated dot grid hid this by keeping frames going.)
- `:focus-visible` only matches while the window has OS focus: call `win.focus()` before checking focus rings.
- Robert's display runs at **165 Hz** (125% scaling). Frame intervals can be measured with a page-side rAF loop. `sendInputEvent` can't press the mouse's back button or drop OS files: dispatch a `MouseEvent('mouseup', { button: 3 })` / a `DragEvent('drop')` with a real `File` in the page instead (scripted, say so).
- Real input (prompt 06): `webContents.sendInputEvent` (mouseMove/mouseDown/mouseUp with `clickCount` 2 for double-clicks, `button: 'right'` for the context menu, keyDown/keyUp with `modifiers`), `webContents.insertText` for typing, `capturePage()` for screenshots (they come out at the display scale: 1440×900 → 1800×1127 at 125%). `win.setSize(1024, 640)` is the minimum window (content 1012×578).

## Status log
- 0.1.0 (Oct 25, 2026): project scaffolded, empty window opens. Shows "Acetate" and the version from the preload. Verified on Windows 11 with Electron 45: window opens, no console errors, Node not reachable from the page. Placeholder tokens in place. No document model yet.
- Prompt 02 (Oct 25, 2026): document model in src/core (schema, factory, query, validate, mutations). 43 node:test tests pass. Core verified loading as an ES module in the sandboxed renderer. No UI changes. Not built yet: undo/redo, saving, effects.
- Prompt 03 (Oct 25, 2026): change history. DocumentSession in src/core/session.js is now the only way to change a document (undo/redo, groups with rollback, 200-step limit, unsaved flag, events). mutations removed from the public core exports. 75 tests pass. No UI changes. Not built yet: saving, effects.
- Prompt 04 (Oct 25, 2026): save and open .acet files. File format + image cleanup in core, safe atomic writes with Drive lock retry in main, token-based preload file API, real menu (File/Edit/View + TEMPORARY Debug), title with unsaved dot, unsaved-changes prompt on close/New/Open, TEMPORARY debug readout, .gitattributes. 100 tests pass. Checked by driving the real app.
- Prompt 05 (Oct 25, 2026): app data, settings, recent files, window memory (with a fix for size drift at 125% scaling), session restore, crash recovery snapshots + restore prompt, stale temp cleanup, single instance with file hand-off. 156 tests pass. Checked by driving the real app across 7 launches. **Phase 1 (Foundations) complete.**
- Prompt 05 Revisions 01 (Oct 25, 2026): log file (rotation, page rate limit, path scrubbing, Help → Open Log Folder) and a quick first recovery snapshot 5 s after the document became unsaved. 172 tests pass. Checked in the real app.
- **Revisions 02 (Oct 26, 2026): library, autosave and brand fonts.**
  - Fonts: Red Hat Text + Mono bundled and wired into tokens.css (type scale, weights, leading, tracking, `.meta`/`.tabular`); `.wordmark` (700, −0.1em, measured so the E/T junctions just close; then −0.105em, Robert's call after he spotted a hairline between the last T and E) on the splash. Red Hat Display kept but unused; fonts README deleted.
  - Library in `%LOCALAPPDATA%\Acetate\Library` (Robert approved): project folders by id, project.json + images by hash (written once), index with folders and trash, rebuild/reconcile on load, damaged projects set aside. Autosave (1 s debounce, 3 s ceiling, never mid-group, retries, flush on switch/close/reload/quit, Ctrl+S = save now). .acet is now Export/Import only (import = new project; command line and second launch import too). Save As → Duplicate. Recent files → library (Open Recent). Session restore by project id (app-state v2). Recovery snapshots are now only the fallback when the library can't be written. Settings: `libraryPath` (main-only) added, `recoveryIntervalSeconds` removed. recent-files.js and recovery-snapshots.js deleted.
  - 211 tests pass.
  - Checked by driving the real app across 7 launches with an isolated scratch userData + library (dialogs scripted, menu clicks real, the kill a real `Stop-Process -Force`, the second launch a real second process): fonts load (Red Hat Text + Mono) and the wordmark renders as intended; first change creates the project and it's saved ~1.6 s after the edit; Export writes a valid .acet; importing it twice makes two projects and leaves the file untouched; Duplicate opens "Shared Poster copy"; Open Recent lists by last opened and switches; closing right after an edit saves it with no prompt; relaunch reopens the same project; hard kill after autosave loses nothing and shows no prompt; a read-only project.json → one notice, title "(not saved)", snapshot written, close → Try Again / Close Anyway / Cancel → Close Anyway → next launch "Restore it?" → restored and saved, snapshot removed; corrupt library.json → backed up and rebuilt with all 4 projects; second launch with an .acet → exits in ~0.1 s and the running window imports it. Log has no paths or usernames.
  - **Mishap during testing (cleaned up):** the first driver runs set `APPDATA` to isolate app data, which Electron ignores, so they used Robert's real `%APPDATA%\Acetate`: settings.json got the scratch `libraryPath` and app-state.json a scratch project id (both reset by hand to `""` / empty session), the window bounds were overwritten by the test window (Robert's previous size/position are lost), and test lines were appended to the real `logs\acetate.log`. Robert's real library was never created or touched. See "Driving the real app" for the safe method.
  - Not yet checked by a person: real native dialogs, and the feel of the title dot flicking on for a second after each edit.
- **Revisions 03 (Oct 27, 2026): a rebuild that loses nothing, and rename.**
  - Per-project `meta.json` + library-level `folders.json` as recovery copies, written only when that information changes; the rebuild reads them. `library.renameProject` / `library.rename` (name lives in the library; saves no longer change it), `session.rename` + `renamed` event (no undo step, not dirty), strict name rules shared with folders (blank folder names are now refused). TEMPORARY File → Rename Project… with a plain text field in the debug readout.
  - 226 tests pass.
  - Checked by driving the real app across 3 launches with the safe scratch userData + library (driver loaded in every process; real `settings.json`/`app-state.json` hashes unchanged): made Alpha, Beta, Gamma, Delta, each named through Rename Project… (the field appeared focused with the current name, Enter renamed, title updated at once); made folders Clients (Alpha, Beta) and Personal (Gamma) through the real preload API; opened Gamma, Alpha, Delta, Beta via Open Recent; trashed Gamma. Deleted library.json and relaunched: folders (names, order), projects in folders, Open Recent order (Beta, Delta, Alpha) and trash ("Gamma, was in Personal") all came back; the index was identical except Beta's lastOpenedAt, which the relaunch itself legitimately updated by reopening Beta. Renamed Beta → "Beta final": title and Open Recent updated at once, and both survived another relaunch.
  - Scripted, not by hand: typing in the rename field (the driver set its value and submitted), and Esc/Ctrl+Z inside the field. Not checked in the real app: a refused name's error dialog (covered by tests).
- **Prompt 06 (Oct 27, 2026): launcher gallery and the UI kit.**
  - The launcher (home screen): header with wordmark + counts + Select / Import / New, section bar with breadcrumb and sort, a Procreate-style grid of glass folders and project sheets (plus a Trash tile), film-edge footer, dot grid. Folder view, trash view with restore, inline rename (double-click the name, F2, or right-click), a custom glass right-click menu (also Shift+F10 / Menu key), select mode with a glass action bar (group into folder, move to folder, move out, delete, restore), keyboard navigation with focus ring and screen-reader labels, empty states. Robert's calls: no New tile; Home keeps the project open (tabs in prompt 08), so File → Close Project (Ctrl+W) was added; deleting a folder with projects asks, then trashes them.
  - UI kit in tokens.css + ui-kit.css: glass (Robert's recipe, scaled for tiles), the folder's shapes as `path()` tokens, buttons (dark, glass, text), fields, tiles, selection/focus states, context menu, action bar, glass dialogs, dot grid, scrollbars, `.label`.
  - Library index gains a tile summary (`pageCount`, first-frame `frame`) and create-in-folder; `launcherSort` setting; File → Home (Alt+Home) and Close Project; Duplicate/Export/Undo/Redo greyed on the launcher. TEMPORARY Rename Project… removed. Light pinned until dark is designed. Prompt numbers shifted (tabs = 08, thumbnails = 20).
  - 261 tests pass.
  - Checked by driving the real app with the safe scratch userData + library (driver loaded; real `settings.json`/`app-state.json` hashes unchanged; Robert's real library untouched), using real mouse and keyboard events (`sendInputEvent`), real menu items and stubbed native dialogs: 48 checks, all passing. Empty library; a seeded library (8 projects with frames of different shapes, 3 folders, 1 trashed); 1440×900 (5 columns) and 1024×640 (4 columns, scrolls, no horizontal overflow); double-click a folder open, back via the breadcrumb and via Esc; rename by double-clicking the name and from the right-click menu; a blank name refused (field stays), Esc cancels; select mode → group three into "Print" via the glass name dialog; move one out from the right-click menu; Delete key → trash → trash view → Restore; Export .acet… from the right-click menu (file written and valid); Duplicate (not opened); sort by Name / Created / Last opened (remembered in settings); empty folder deleted without asking; folder with a project → glass confirm → project in the trash; arrow keys, aria labels, Shift+F10 opens exactly one menu, Esc closes it, F2; open a project, File → Home → "Back to Flyer", the open project can't be deleted (explained), Back, Close Project, New. Screenshots compared with the reference.
  - Not checked by a person yet: how it feels by hand (hover/press, double-click timing, the menu with a real mouse), real native dialogs (error / Export save dialog), and the look on a real display vs. the reference. Typing was `insertText`, not keystrokes.
- **Prompt 07 (Oct 27, 2026): folder reskin, folder motion, the living dot grid (+ nested folders, drag and drop, Custom order).**
  - Folder tile rebuilt to Robert's recipe (holo art behind frosted glass, generated shapes, cards hidden at rest, label on the glass) with hover/focus rise + tilt, drop in, lift out, count crossfade. All numbers in `motion-config.js` / tokens.css.
  - Living dot grid on a canvas behind the launcher: springs, cursor pull, click/object/open ripples, export scan, import gather + release, delete scatter, error red flicker, working pulse. No save animation. Stops drawing when idle; reactions-off and reduce motion honoured (both settings now applied).
  - Folder view: breadcrumb path, `← Projects` heading with a mini holo folder, 200ms crossfades; out via Esc / Backspace / Alt+← / mouse back / `←` / breadcrumb; Home goes straight to the top; focus returns to the folder.
  - Robert's answers to my questions: off-screen folder changes **play on return**; **Import from the launcher stays on the launcher**; **add drag and drop** (files to import, projects into folders, folders around), and also **Custom order, project-onto-project grouping, drag to the Trash (delete scatter from the Trash), and folders inside folders**; the drag look is my default (lifted ghost, stack with count, folder rises under it, Esc springs back); folder cards are **last opened only**.
  - Library: folders nest (`parentId`), `pattern` (holo), `rank` for Custom order, `moveFolder`, `setOrder`; deleteFolder moves contents up a level; recovery copies carry all of it.
  - 301 tests pass.
  - Checked by driving the real app (safe scratch userData + library, real `settings.json`/`app-state.json` hashes unchanged, Robert's library untouched; real menu clicks, real mouse/keyboard via `sendInputEvent`, stubbed native dialogs): **45 checks, all passing.** Covered: gallery and folder rendering, idle (0 redraws), hover in/out quickly (smooth reversal sampled mid-flight), click ripple then idle, open a folder and leave it 7 ways with focus back on it, New inside a folder then the drop-in on return, group three via select mode, move one out from inside (lift-out on return), delete inside a folder (scatter), drag onto a folder / onto the Trash / to reorder (→ Custom) / onto a project (new folder in its place) / a folder into a folder / out onto `← Projects`, Esc cancels a drag, export (file written, scan), import stays on the launcher, a dropped .acet, an error's red flicker (canvas pixels), reduce motion (instant), reactions off (0 redraws), 1024×640 without horizontal overflow, no page errors. Frame sequences + contact sheets of hover, drop-in, group, lift-out, click ripple, export scan and import; screenshots at 1440×900, 1024×640 and a folder view.
  - Fixed during the checks: turning reactions off left the frame loop running until the dots settled, and pointer moves redrew the static grid.
  - Scripted, not real: the mouse back button (a page `MouseEvent`), the dropped file (a page `DragEvent` with a real `File`), typing names into dialogs (value set, then a real Enter). Not checked by a person yet: the feel of hover/drop-in/drag by hand, the dot grid's strength (at intensity caps ripples are bold), the mini folder in the heading (36px reads more like a swatch), and that keyboard-focused folders stay raised after coming back out.
- **Prompt 07 Revisions 01 (Nov 25, 2026): UI reverted to bare bones; every behaviour kept.**
  - Robert is redesigning the visual direction around the HALFWIT Studios brand, so all 06–07 styling and animation was deleted (it's in git at `392fb1e`): the glass UI kit (ui-kit.css, grain images), the holo folder (ui/folder.js, ui/folder-geometry.js), motion-config.js, the living dot grid (dot-grid/), the folder memory / play-on-return animations, the navigation crossfade, hover/press effects, the project-sheet preview, the mini folder, the film-edge footer, the error-flicker wrapper in app.js and the controller's activity events. tokens.css is back to its 05 content; the light pin (`data-theme`, `FORCE_LIGHT`) went too, so the page follows the OS theme again.
  - What's left is plain: native buttons, boxes for tiles (kind line, name, detail), a plain in-page menu, dialogs and action bar, a visible focus ring, one small launcher.css on the 05 tokens. No new tokens.
  - Kept: every behaviour from Phase 1 and 06–07 (library, autosave, import/export incl. dropped files, duplicate, rename, trash/restore, nested folders, every way in and out of a folder with focus returning, select mode, grouping, moving, drag and drop onto folders/projects/Trash/back control/breadcrumb, reorder + Custom sort, menus, keyboard, empty states, Back to <project>). The settings reduceMotion and dotGridReactions stay stored, unused. The library's folder `pattern` stays stored, not shown.
  - Found and fixed during the checks: on plain tiles the name row spanned the tile's centre, so double-clicking a tile renamed it instead of opening it; the name now only covers its text and tiles are at least 96px tall.
  - 273 tests pass (28 removed, listed under "Tests").
  - Checked by driving the real app with the safe scratch userData + library (real `settings.json`/`app-state.json` hashes unchanged; Robert's library untouched), real menu clicks and real mouse/keyboard via `sendInputEvent`: **52 checks, all passing**: empty state; no canvas, glass or animation left; create (New + an edit) and Back to <project>; plain tiles with folders told apart; arrows/Home/End/Shift+F10/Esc and a visible focus ring; rename inline, from the menu, F2, a blank name refused, Esc cancels; duplicate; delete → trash view → restore; open a folder and leave it 7 ways with focus back on it; a folder inside a folder, nested breadcrumb and back control, New inside it, File → Home to the top; select mode → group three; move out from inside; move into a folder from the menu; drag onto a folder, the Trash, a project (new folder), a folder into a folder, out onto `← Projects` and onto the breadcrumb (copy follows, target marked); Esc cancels a drag; sorts Name / Created / Last opened (remembered) and drag-to-reorder → Custom (remembered); export; import by menu (not opened, selected); import by dropping an .acet; a dropped .txt refused; an empty folder's note; 1024×640 without horizontal overflow; no page errors. Screenshots of the empty state, the launcher (1440×900, 1024×640), a folder view, a right-click menu and select mode.
  - Harness lesson (see "Driving the real app"): the test window must keep rendering while covered, or captures go stale and drag moves arrive late. Before that was found, the drag code was also compared against the 07 commit in a temporary git worktree (same behaviour) to rule out a regression.
  - Scripted, not real: the mouse back button (a page `MouseEvent`), the dropped files (page `DragEvent`s with real `File`s), typing names (field value set, then a real Enter). Not checked by a person yet: anything by hand.
