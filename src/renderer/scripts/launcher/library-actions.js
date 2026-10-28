// The launcher's actions on the library: folders, moving projects in and out
// of them, delete (to the trash) and restore. Shared by the right-click menu
// and select mode. Every refusal or failure is explained in one dialog.
//
// Deleting a folder that has projects in it (at any depth) asks first, then
// moves its projects to the trash and removes it and the folders inside it
// (Robert's choice, prompt 06). Restored projects land at the top level,
// since their folder is gone.
//
// Folders nest (prompt 07), so "items" are { kind: 'project' | 'folder', id }
// throughout, and folders move like projects.
//
// api: window.acetate. controller: the DocumentController (which project is
// open). confirm({ title, message, confirmLabel }) -> Promise<boolean>.

import { checkName } from '../names.js';
import { folderTree } from './gallery-model.js';

const quote = (name) => `"${name}"`;

// How deep a folder is (0 = top level), so folders are deleted inside-out.
function depthOf(folders, id) {
  let depth = 0;
  const seen = new Set();
  for (let f = folders.find((x) => x.id === id); f?.parentId && !seen.has(f.id); f = folders.find((x) => x.id === f.parentId)) {
    seen.add(f.id);
    depth++;
  }
  return depth;
}

export class LibraryActions {
  #api;
  #controller;
  #confirm;

  constructor({ api, controller, confirm }) {
    this.#api = api;
    this.#controller = controller;
    this.#confirm = confirm;
  }

  // parentId: the folder it goes in (null = top level).
  // -> the new folder's id, or null (reported).
  async createFolder(name, parentId = null) {
    const clean = await this.#checkName(name, 'Folder name', "Couldn't create the folder");
    if (clean === null) return null;
    const result = await this.#api.library.createFolder(clean, parentId);
    if (!result.ok) {
      await this.#error("Couldn't create the folder", result.error);
      return null;
    }
    return result.id;
  }

  // -> true if renamed.
  async renameFolder(id, name) {
    const clean = await this.#checkName(name, 'Folder name', "Couldn't rename the folder");
    if (clean === null) return false;
    const result = await this.#api.library.renameFolder(id, clean);
    if (!result.ok) await this.#error("Couldn't rename the folder", result.error);
    return result.ok;
  }

  // A new folder named `name`, in parentId, holding these items. -> its id, or null.
  async groupIntoFolder(items, name, parentId = null) {
    const folderId = await this.createFolder(name, parentId);
    if (folderId === null) return null;
    await this.moveToFolder(items, folderId);
    return folderId;
  }

  // Moves projects and folders into folderId (null = the top level).
  // -> true if all moved.
  async moveToFolder(items, folderId) {
    const failures = [];
    for (const item of items) {
      const result = item.kind === 'folder'
        ? await this.#api.library.moveFolder(item.id, folderId)
        : await this.#api.library.moveToFolder(item.id, folderId);
      if (!result.ok) failures.push(result.error);
    }
    if (failures.length) await this.#error("Couldn't move everything", failures[0]);
    return failures.length === 0;
  }

  // The launcher's Custom order for one view: items in their new order.
  async setOrder(items) {
    const result = await this.#api.library.setOrder(items.map(({ kind, id }) => ({ kind, id })));
    if (!result.ok) await this.#error("Couldn't reorder", result.error);
    return result.ok;
  }

  // items: [{ kind: 'project' | 'folder', id, name }]. Projects go to the
  // trash; folders go (with the folders inside them), and their projects go
  // to the trash (after asking, if there are any). The open project is never
  // trashed: it has to be closed first, and nothing is deleted if it's among
  // them. -> true if done.
  async deleteItems(items) {
    const library = await this.#api.library.list();
    const all = library.projects;
    const inTree = (folderId) => {
      const tree = folderTree(library, folderId);
      return all.filter((p) => tree.has(p.folderId));
    };
    const folders = items.filter((i) => i.kind === 'folder');
    const projectIds = new Set(items.filter((i) => i.kind === 'project').map((i) => i.id));
    for (const f of folders) for (const p of inTree(f.id)) projectIds.add(p.id);

    const open = [...projectIds].map((id) => all.find((p) => p.id === id)).find((p) => p && this.#controller.isProjectOpen(p.id));
    if (open) {
      await this.#api.dialogs.showMessage({
        type: 'info',
        title: `${quote(open.name)} is open`,
        message: 'Close it first (File → Close Project), then delete it.',
      });
      return false;
    }

    const filled = folders.filter((f) => inTree(f.id).length > 0);
    if (filled.length) {
      const count = filled.reduce((n, f) => n + inTree(f.id).length, 0);
      const ok = await this.#confirm({
        title: filled.length === 1 && folders.length === 1 ? `Delete ${quote(filled[0].name)}?` : `Delete ${folders.length} folders?`,
        message: count === 1
          ? 'The project inside will move to the trash. You can restore it from there.'
          : `The ${count} projects inside will move to the trash. You can restore them from there.`,
        confirmLabel: 'Delete',
      });
      if (!ok) return false;
    }

    const failures = [];
    for (const id of projectIds) {
      const result = await this.#api.library.trash(id);
      if (!result.ok) failures.push(result.error);
    }
    // Folders go inside-out, each only once everything in it has; otherwise
    // what's left would silently move up a level.
    const doomed = new Set();
    for (const f of folders) for (const id of folderTree(library, f.id)) doomed.add(id);
    const order = [...doomed].sort((a, b) => depthOf(library.folders, b) - depthOf(library.folders, a));
    for (const id of order) {
      const now = await this.#api.library.list();
      const left = now.projects.some((p) => p.folderId === id) || now.folders.some((f) => f.parentId === id);
      if (left) continue;
      const result = await this.#api.library.deleteFolder(id);
      if (!result.ok) failures.push(result.error);
    }
    if (failures.length) await this.#error("Couldn't delete everything", failures[0]);
    return failures.length === 0;
  }

  // -> true if all restored.
  async restore(projectIds) {
    const failures = [];
    for (const id of projectIds) {
      const result = await this.#api.library.restore(id);
      if (!result.ok) failures.push(result.error);
    }
    if (failures.length) await this.#error("Couldn't restore everything", failures[0]);
    return failures.length === 0;
  }

  async #checkName(name, what, title) {
    try {
      return checkName(name, what);
    } catch (err) {
      await this.#error(title, err.message);
      return null;
    }
  }

  #error(title, message) {
    return this.#api.dialogs.showError({ title, message });
  }
}
