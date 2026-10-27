# src/core

The document model: how an Acetate design is stored in memory. Plain JavaScript (ES modules) with no knowledge of the DOM, Electron or the file system.

- `index.js` is the entry point. Import from here.
- `session.js` (`DocumentSession`) is the **only** way to change a document. It applies changes through `mutations.js` and keeps the undo/redo history.
- `file-format.js` turns a document into `.acet` file text and back: the sharing format used by Export and Import.
- `project-format.js` does the same for a library project's `project.json` (images stored as separate files beside it). Neither touches the disk; the main process reads and writes.

The schema, rules and file layout are documented in the root `CLAUDE.md`.

Rule: nothing in this folder may touch the DOM, `window`, `document`, Electron, Node built-ins or rendering code. The renderer reads from the model, and the model never knows how it's drawn. That keeps rendering swappable (HTML/SVG first, canvas or WebGL later).
