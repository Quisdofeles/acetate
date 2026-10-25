# src/core

This folder will hold the heart of Acetate:

- **Document model**: the tree of frames, shapes, text and images that makes up a project.
- **File format**: reading and writing `.acet` files (versioned JSON, with embedded assets deduped by SHA-256).
- **Undo/redo**: the central place every document change goes through.

There's no code here yet.

Rule: nothing in this folder may touch the DOM, `window`, `document` or any rendering code. The renderer reads from the model, and the model never knows how it's drawn. That keeps rendering swappable (HTML/SVG first, canvas or WebGL later).
