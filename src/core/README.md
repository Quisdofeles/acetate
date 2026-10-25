# src/core

The document model: how an Acetate design is stored in memory. Plain JavaScript (ES modules) with no knowledge of the DOM, Electron or the file system.

- `index.js` is the entry point. Import from here.
- `mutations.js` is the **only** code allowed to change a document. Undo/redo will wrap it.
- Still to come here: the `.acet` file format (save/open) and undo/redo.

The schema, rules and file layout are documented in the root `CLAUDE.md`.

Rule: nothing in this folder may touch the DOM, `window`, `document`, Electron, Node built-ins or rendering code. The renderer reads from the model, and the model never knows how it's drawn. That keeps rendering swappable (HTML/SVG first, canvas or WebGL later).
