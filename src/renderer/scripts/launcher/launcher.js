// The launcher: Acetate's home screen. Header (wordmark, counts, Back to
// <project> / Select / Import / New), section bar (breadcrumb, sort) and the
// gallery of folders and projects (or one folder's contents, or the trash).
// Deliberately plain for now (Prompt 07 Revisions 01): the look is being
// redesigned.
//
// Tiles have no buttons: click selects, double-click opens (double-click the
// name renames), right-click or Shift+F10 / the Menu key opens a menu,
// Select mode adds an action bar for several at once, and tiles can be
// dragged (into folders, onto projects to group them, onto the Trash, out
// to the back control or the breadcrumb, or between others to reorder).
// The logic of what shows lives in gallery-model.js, library actions in
// library-actions.js and the pointer side of dragging in drag.js; this file
// is the DOM and the wiring.
//
// Folders nest. Opening one replaces the gallery with its contents; Esc,
// Backspace, Alt+←, the mouse's back button, the "← Projects" control and
// the breadcrumb go back up.

import {
  SORTS, galleryItems, resolveView, headerLine, selectionActions, folderPath, viewUp, viewHome,
  viewContainer, folderTree, dropAction, dropZone, reorderKeys,
} from './gallery-model.js';
import { itemTile, trashTile } from '../ui/tiles.js';
import { openMenu, openMenuAt, closeMenu, isMenuOpen } from '../ui/context-menu.js';
import { askName, confirm } from '../ui/dialog.js';
import { LibraryActions } from './library-actions.js';
import { TileDrag } from './drag.js';

const REFRESH_DELAY_MS = 80; // coalesce bursts of library changes
const CLOCK_MS = 60_000; // "EDITED 5 MIN AGO" stays roughly true
const ACET = '.acet';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, shortcut) {
  const node = el('button');
  node.type = 'button';
  node.append(el('span', '', label));
  if (shortcut) node.append(el('span', 'btn__shortcut meta', shortcut));
  return node;
}

const ref = (item) => ({ kind: item.kind, id: item.id, key: item.key, name: item.name, folderId: item.folderId, parentId: item.parentId });

export class Launcher {
  #api;
  #controller;
  #actions;
  #root;
  #parts = {};
  #drag;
  #library = { projects: [], folders: [], trash: [] };
  #libraryKey = '';
  #view = { kind: 'top' };
  #sort = 'lastOpened';
  #items = [];
  #selection = new Set(); // tile keys
  #selectMode = false;
  #renaming = null; // { key, input, committing }
  #renderOwed = false;
  #focusKey = null; // tile to focus after the next render
  #refreshTimer = null;
  #refreshOwed = false;
  #clockTimer = null;
  #keyboardMenuAt = 0;
  #busy = false;

  constructor({ api, controller, root }) {
    this.#api = api;
    this.#controller = controller;
    this.#root = root;
    this.#actions = new LibraryActions({ api, controller, confirm });
    this.#build();
    this.#drag = new TileDrag({ scroll: this.#parts.scroll, hooks: this.#dragHooks() });
    api.library.onChange(() => this.#scheduleRefresh());
    api.settings.onChange((settings) => this.#applySort(settings.launcherSort));
    controller.onSessionReplaced((session) => {
      session.on('renamed', () => this.#renderHeader());
      this.#renderHeader();
    });
    this.#listenGlobally();
  }

  get visible() { return !this.#root.hidden; }

  async show() {
    this.#root.hidden = false;
    closeMenu();
    const settings = await this.#api.settings.get();
    this.#sort = SORTS.some((s) => s.id === settings.launcherSort) ? settings.launcherSort : 'lastOpened';
    await this.#refresh({ force: true });
    clearInterval(this.#clockTimer);
    this.#clockTimer = setInterval(() => this.#render(), CLOCK_MS);
    const target = this.#tile(this.#focusKey) ?? this.#tile([...this.#selection][0]);
    target?.focus({ preventScroll: true });
  }

  hide() {
    this.#root.hidden = true;
    closeMenu();
    this.#drag.cancel();
    clearInterval(this.#clockTimer);
    if (this.#renaming) this.#endRename();
    this.#setSelectMode(false);
  }

  // The header's New / Import (also Ctrl+N / Ctrl+O): a new project lands in
  // the folder being shown.
  newProject() {
    return this.#controller.newProject({ folderId: viewContainer(this.#view) });
  }

  // Import from the launcher adds the project here without opening it.
  importFile() {
    return this.#run(async () => {
      const id = await this.#controller.importFile({ open: false, folderId: viewContainer(this.#view) });
      if (id) await this.#afterImport([id]);
    });
  }

  // File → Home: straight to the top level, focused on where you were.
  goHome() {
    if (this.#view.kind === 'top') return;
    const { view, focusKey } = viewHome(this.#library, this.#view);
    if (this.visible) this.#setView(view, focusKey);
    else {
      this.#view = view;
      this.#focusKey = focusKey;
    }
  }

  // ---- Building ------------------------------------------------------------------

  #build() {
    const root = this.#root;
    root.classList.add('launcher');
    root.replaceChildren();

    // Header
    const header = el('header', 'launcher__header');
    const brand = el('div', 'launcher__brand');
    const wordmark = el('h1', 'launcher__wordmark wordmark', 'Acetate');
    const line = el('p', 'launcher__line meta');
    brand.append(wordmark, line);
    const actions = el('div', 'launcher__actions');
    const back = button('Back');
    back.hidden = true;
    const select = button('Select');
    const importButton = button('Import…', 'Ctrl+O');
    const newButton = button('New', 'Ctrl+N');
    actions.append(back, select, importButton, newButton);
    header.append(brand, actions);

    // Section bar
    const bar = el('div', 'section-bar');
    const crumbs = el('nav', 'breadcrumb');
    crumbs.setAttribute('aria-label', 'Location');
    const sortButton = button('');
    sortButton.setAttribute('aria-haspopup', 'menu');
    bar.append(crumbs, sortButton);

    // Gallery (with the folder view's heading above it)
    const scroll = el('div', 'launcher__scroll');
    const heading = el('div', 'folder-heading');
    heading.hidden = true;
    const gallery = el('div', 'gallery');
    gallery.setAttribute('role', 'listbox');
    scroll.append(heading, gallery);

    // Select mode's action bar
    const actionBar = el('div', 'action-bar');
    actionBar.setAttribute('role', 'toolbar');
    actionBar.setAttribute('aria-label', 'Selected items');
    actionBar.hidden = true;

    root.append(header, bar, scroll, actionBar);
    this.#parts = { line, back, select, importButton, newButton, crumbs, sortButton, scroll, heading, gallery, actionBar };

    back.addEventListener('click', () => this.#controller.showProject());
    select.addEventListener('click', () => this.#setSelectMode(!this.#selectMode));
    importButton.addEventListener('click', () => this.importFile());
    newButton.addEventListener('click', () => this.#run(() => this.newProject()));
    sortButton.addEventListener('click', () => this.#openSortMenu());

    scroll.addEventListener('click', (event) => this.#onClick(event));
    scroll.addEventListener('dblclick', (event) => this.#onDoubleClick(event));
    scroll.addEventListener('contextmenu', (event) => this.#onContextMenu(event));
    gallery.addEventListener('keydown', (event) => this.#onKeyDown(event));
    gallery.addEventListener('focusin', (event) => {
      const tile = event.target.closest?.('.tile');
      if (tile) this.#focusKey = tile.dataset.key;
    });
  }

  // Keys and buttons that work anywhere on the launcher, not just in the gallery.
  #listenGlobally() {
    window.addEventListener('keydown', (event) => {
      if (!this.visible || event.defaultPrevented || this.#renaming || this.#drag.dragging) return;
      if (event.target.closest?.('input, textarea, .menu, .dialog-scrim') || document.querySelector('.dialog-scrim')) return;
      if (event.key === 'Escape') {
        if (this.#selectMode) this.#setSelectMode(false);
        else if (this.#selection.size) this.#select(null);
        else this.#goUp();
      } else if (event.key === 'Backspace' || (event.key === 'ArrowLeft' && event.altKey)) {
        this.#goUp();
      } else {
        return;
      }
      event.preventDefault();
    });
    // The mouse's back button.
    window.addEventListener('mouseup', (event) => {
      if (event.button !== 3 || !this.visible || this.#renaming || this.#drag.dragging) return;
      event.preventDefault();
      if (!isMenuOpen() && !document.querySelector('.dialog-scrim')) this.#goUp();
    });
    // .acet files dropped on the launcher are imported here.
    window.addEventListener('dragover', (event) => {
      if (!this.visible || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = this.#busy ? 'none' : 'copy';
    });
    window.addEventListener('drop', (event) => {
      if (!this.visible || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      this.#importDropped([...event.dataTransfer.files]);
    });
  }

  // ---- Data ------------------------------------------------------------------------

  #scheduleRefresh() {
    clearTimeout(this.#refreshTimer);
    this.#refreshTimer = setTimeout(() => {
      // Mid-action (several library changes in a row) or mid-drag: catch up after.
      if (this.#busy || this.#drag.dragging) this.#refreshOwed = true;
      else this.#refresh();
    }, REFRESH_DELAY_MS);
  }

  async #refresh({ force = false } = {}) {
    this.#refreshOwed = false;
    const library = await this.#api.library.list();
    const key = JSON.stringify(library);
    if (!force && key === this.#libraryKey) return;
    this.#libraryKey = key;
    this.#library = library;
    this.#render();
  }

  #applySort(sort) {
    if (!sort || sort === this.#sort) return;
    this.#sort = sort;
    this.#render();
  }

  // ---- Rendering -------------------------------------------------------------------

  #render() {
    if (this.#root.hidden) return;
    if (this.#renaming) {
      this.#renderOwed = true; // don't pull the field out from under the typing
      return;
    }
    this.#renderOwed = false;
    this.#view = resolveView(this.#library, this.#view);
    this.#items = galleryItems(this.#library, this.#view, this.#sort);
    const keys = new Set(this.#items.map((i) => i.key));
    for (const key of this.#selection) if (!keys.has(key)) this.#selection.delete(key);

    this.#renderHeader();
    this.#renderSectionBar();
    this.#renderHeading();
    this.#renderGallery();
    this.#renderActionBar();
  }

  #renderHeader() {
    const { line, back, select } = this.#parts;
    line.textContent = headerLine(this.#api.version, this.#library);
    // Until tabs (prompt 08): the way back to the project open behind the launcher.
    back.hidden = !this.#controller.isOpen;
    back.firstChild.textContent = `Back to ${this.#controller.session.document.name}`;
    select.firstChild.textContent = this.#selectMode ? 'Cancel' : 'Select';
    select.setAttribute('aria-pressed', String(this.#selectMode));
    select.disabled = !this.#selectMode && this.#items.length === 0;
  }

  // Each place above this one is a button (and a drop target: dropping
  // there moves things to it).
  #renderSectionBar() {
    const { crumbs, sortButton } = this.#parts;
    crumbs.replaceChildren();
    const place = (label, folderId) => {
      const b = button(label);
      b.className = 'breadcrumb__link';
      b.dataset.dropFolder = folderId ?? '';
      b.addEventListener('click', () => this.#setView(
        folderId ? { kind: 'folder', folderId } : { kind: 'top' },
        this.#childKeyToward(folderId),
      ));
      return b;
    };
    const current = (label) => {
      const span = el('span', 'breadcrumb__current', label);
      span.setAttribute('aria-current', 'page');
      return span;
    };
    if (this.#view.kind === 'top') {
      crumbs.append(el('span', 'breadcrumb__current', 'Projects'));
    } else if (this.#view.kind === 'trash') {
      crumbs.append(place('Projects', null), el('span', '', '/'), current('Trash'));
    } else {
      const path = folderPath(this.#library, this.#view.folderId);
      crumbs.append(place('Projects', null));
      path.forEach((f, i) => {
        crumbs.append(el('span', '', '/'), i === path.length - 1 ? current(f.name) : place(f.name, f.id));
      });
    }
    const sortLabel = SORTS.find((s) => s.id === this.#sort)?.label ?? '';
    sortButton.firstChild.textContent = `Sort: ${sortLabel} ▾`;
  }

  // Inside a folder (or the trash): "← Projects" and the folder's name.
  #renderHeading() {
    const { heading } = this.#parts;
    if (this.#view.kind === 'top') {
      heading.hidden = true;
      heading.replaceChildren();
      return;
    }
    heading.hidden = false;
    const inFolder = this.#view.kind === 'folder';
    const path = inFolder ? folderPath(this.#library, this.#view.folderId) : [];
    const parent = path.length > 1 ? path[path.length - 2] : null;
    const backTo = button(`← ${parent ? parent.name : 'Projects'}`);
    backTo.className = 'folder-heading__back';
    backTo.dataset.dropFolder = parent?.id ?? '';
    backTo.setAttribute('aria-label', `Back to ${parent ? parent.name : 'Projects'}`);
    backTo.addEventListener('click', () => this.#goUp());
    heading.replaceChildren(backTo, el('h2', 'folder-heading__name', inFolder ? path.at(-1)?.name ?? '' : 'Trash'));
  }

  #renderGallery() {
    const { gallery, scroll } = this.#parts;
    const now = new Date();
    const hadFocus = gallery.contains(document.activeElement);
    const focusKey = this.#focusKey;
    const oldIndex = [...gallery.children].findIndex((t) => t.dataset.key === focusKey);

    scroll.querySelector('.empty-state')?.remove();
    scroll.querySelector('.gallery__note')?.remove();
    const tiles = this.#items.map((item) => itemTile(item, now));
    if (this.#view.kind === 'top' && this.#library.trash.length + this.#items.length > 0) {
      tiles.push(trashTile(this.#library.trash.length));
    }
    for (const tile of tiles) {
      tile.tabIndex = 0;
      tile.setAttribute('aria-selected', String(this.#selection.has(tile.dataset.key)));
    }
    gallery.replaceChildren(...tiles);
    gallery.setAttribute('aria-multiselectable', String(this.#selectMode));
    gallery.setAttribute('aria-label', this.#view.kind === 'top' ? 'Projects' : this.#parts.crumbs.lastChild.textContent);

    if (this.#items.length === 0) {
      if (this.#view.kind === 'top') scroll.insertBefore(this.#emptyState(), gallery);
      else {
        const note = this.#view.kind === 'trash' ? 'Trash is empty' : 'This folder is empty · Drag projects here, or use their right-click menu';
        scroll.append(el('p', 'gallery__note', note));
      }
    }

    // Keep focus where it was (or on its neighbour if that tile went away).
    if (hadFocus || this.#tile(focusKey)) {
      const target = this.#tile(focusKey) ?? gallery.children[Math.min(Math.max(oldIndex, 0), gallery.children.length - 1)];
      if (hadFocus) target?.focus({ preventScroll: false });
    }
  }

  #emptyState() {
    const wrap = el('div', 'empty-state');
    wrap.append(
      el('h2', '', 'Nothing here yet'),
      el('p', '', 'Your projects live in a library on this computer and save themselves as you work. Start a new one, or import an .acet file someone shared with you.'),
    );
    const buttons = el('div', 'empty-state__buttons');
    const create = button('New', 'Ctrl+N');
    const importButton = button('Import…', 'Ctrl+O');
    create.addEventListener('click', () => this.#run(() => this.newProject()));
    importButton.addEventListener('click', () => this.importFile());
    buttons.append(create, importButton);
    wrap.append(buttons);
    return wrap;
  }

  #renderActionBar() {
    const { actionBar } = this.#parts;
    actionBar.hidden = !this.#selectMode;
    if (!this.#selectMode) return;
    const selected = this.#selectedItems();
    const can = selectionActions(selected, this.#view);
    const add = (label, enabled, onClick) => {
      const b = button(label);
      b.disabled = !enabled;
      b.addEventListener('click', (event) => onClick(event.currentTarget));
      actionBar.append(b);
      return b;
    };
    actionBar.replaceChildren(el('span', 'meta', `${selected.length} selected`));
    if (this.#view.kind === 'trash') {
      add('Restore', can.restore, () => this.#run(() => this.#restore(selected)));
    } else {
      add('Group into folder…', can.group, () => this.#run(() => this.#groupIntoFolder(selected)));
      add('Move to folder', can.moveToFolder, (anchor) => this.#openMoveMenu(selected, anchor));
      if (this.#view.kind === 'folder') add('Move out of folder', can.moveOut, () => this.#run(() => this.#moveOut(selected)));
      add('Delete', can.delete, () => this.#run(() => this.#delete(selected)));
    }
    add('Done', true, () => this.#setSelectMode(false));
  }

  // ---- Lookups ---------------------------------------------------------------------

  #folder(id) { return this.#library.folders.find((f) => f.id === id) ?? null; }
  #item(key) { return this.#items.find((i) => i.key === key) ?? (key === 'trash' ? { kind: 'trash', key } : null); }
  #tile(key) { return key ? this.#parts.gallery.querySelector(`[data-key="${CSS.escape(key)}"]`) : null; }
  #tiles() { return [...this.#parts.gallery.querySelectorAll('.tile')]; }
  #selectedItems() { return this.#items.filter((i) => this.#selection.has(i.key)); }

  // The folder one level up from where things are now (null = the top).
  #parentContainer() {
    const here = viewContainer(this.#view);
    return here ? this.#folder(here)?.parentId ?? null : null;
  }

  // Going to `folderId` from here: the tile there that leads back down
  // toward where we are (to focus it).
  #childKeyToward(folderId) {
    if (this.#view.kind === 'trash') return 'trash';
    if (this.#view.kind !== 'folder') return null;
    const path = folderPath(this.#library, this.#view.folderId);
    const at = folderId === null ? 0 : path.findIndex((f) => f.id === folderId) + 1;
    const child = path[at];
    return child ? `folder:${child.id}` : null;
  }

  // ---- Selection -----------------------------------------------------------------

  #setSelectMode(on) {
    if (this.#selectMode === on && !on) return;
    this.#selectMode = on;
    this.#selection.clear();
    closeMenu();
    this.#render();
  }

  #select(key, { toggle = false } = {}) {
    if (key === 'trash' && this.#selectMode) return; // not something to act on
    if (toggle) {
      if (this.#selection.has(key)) this.#selection.delete(key);
      else this.#selection.add(key);
    } else {
      this.#selection = new Set(key ? [key] : []);
    }
    for (const tile of this.#tiles()) tile.setAttribute('aria-selected', String(this.#selection.has(tile.dataset.key)));
    if (this.#selectMode) this.#renderActionBar();
  }

  // ---- Pointer ---------------------------------------------------------------------

  #onClick(event) {
    if (this.#renaming?.input.contains(event.target)) return;
    const tile = event.target.closest('.tile');
    if (!tile) {
      if (!this.#selectMode && !event.target.closest('button')) this.#select(null);
      return;
    }
    this.#select(tile.dataset.key, { toggle: this.#selectMode });
  }

  #onDoubleClick(event) {
    if (this.#selectMode || this.#renaming?.input.contains(event.target)) return;
    const tile = event.target.closest('.tile');
    if (!tile) return;
    const item = this.#item(tile.dataset.key);
    // The name renames; anywhere else on the tile opens.
    if (event.target.closest('.tile__name') && (item.kind === 'project' || item.kind === 'folder')) this.#startRename(item.key);
    else this.#open(item);
  }

  #onContextMenu(event) {
    event.preventDefault();
    if (performance.now() - this.#keyboardMenuAt < 500) return; // the keyboard already opened it
    if (this.#renaming) return;
    const tile = event.target.closest('.tile');
    if (tile) {
      if (!this.#selection.has(tile.dataset.key) && !this.#selectMode) this.#select(tile.dataset.key);
      tile.focus({ preventScroll: true });
      const items = this.#menuFor(this.#item(tile.dataset.key));
      if (items.length) openMenu(items, { x: event.clientX, y: event.clientY });
    } else {
      const items = this.#spaceMenu();
      if (items.length) openMenu(items, { x: event.clientX, y: event.clientY });
    }
  }

  // ---- Keyboard --------------------------------------------------------------------
  // (Esc, Backspace and Alt+← are handled for the whole launcher: #listenGlobally.)

  #onKeyDown(event) {
    if (this.#renaming) return; // the field handles its own keys
    const tile = event.target.closest('.tile');
    const item = tile ? this.#item(tile.dataset.key) : null;
    const key = event.key;

    if ((key === 'F10' && event.shiftKey) || key === 'ContextMenu') {
      this.#keyboardMenuAt = performance.now();
      const items = item ? this.#menuFor(item) : this.#spaceMenu();
      if (items.length) openMenuAt(tile ?? this.#parts.gallery, items);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key) && !event.altKey) {
      this.#moveFocus(tile, key);
    } else if (key === 'Enter' && item) {
      this.#open(item);
    } else if (key === ' ' && item) {
      this.#select(item.key, { toggle: this.#selectMode });
    } else if (key === 'F2' && item && (item.kind === 'project' || item.kind === 'folder')) {
      this.#startRename(item.key);
    } else if (key === 'Delete' && !this.#selectMode && item && (item.kind === 'project' || item.kind === 'folder')) {
      this.#run(() => this.#delete([item]));
    } else if (key === 'Delete' && this.#selectMode && this.#selection.size && this.#view.kind !== 'trash') {
      this.#run(() => this.#delete(this.#selectedItems()));
    } else if (key === 'a' && event.ctrlKey && this.#selectMode) {
      this.#selection = new Set(this.#items.map((i) => i.key));
      this.#render();
    } else {
      return;
    }
    event.preventDefault();
  }

  #moveFocus(tile, key) {
    const tiles = this.#tiles();
    if (!tiles.length) return;
    let index = tile ? tiles.indexOf(tile) : -1;
    const top = tiles[0].offsetTop;
    const columns = Math.max(1, tiles.filter((t) => t.offsetTop === top).length);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[key];
    if (key === 'Home') index = 0;
    else if (key === 'End') index = tiles.length - 1;
    else if (index === -1) index = 0;
    else index = Math.min(tiles.length - 1, Math.max(0, index + step));
    const target = tiles[index];
    target.focus();
    if (!this.#selectMode) this.#select(target.dataset.key);
  }

  // ---- Navigation ------------------------------------------------------------------

  #setView(view, focusKey = null) {
    closeMenu();
    if (this.#selectMode) this.#setSelectMode(false);
    this.#view = view;
    this.#selection.clear();
    this.#focusKey = focusKey;
    this.#render();
    const target = this.#tile(focusKey) ?? this.#tiles()[0];
    if (target) target.focus({ preventScroll: true });
    else this.#parts.gallery.focus?.();
    this.#parts.scroll.scrollTop = 0;
    if (focusKey && this.#tile(focusKey)) this.#tile(focusKey).scrollIntoView({ block: 'nearest' });
  }

  #goUp() {
    if (this.#view.kind === 'top') return;
    const { view, focusKey } = viewUp(this.#library, this.#view);
    this.#setView(view, focusKey);
  }

  #open(item) {
    if (!item) return;
    if (item.kind === 'folder') this.#setView({ kind: 'folder', folderId: item.id });
    else if (item.kind === 'trash') this.#setView({ kind: 'trash' });
    else if (item.kind === 'project') this.#run(() => this.#controller.openProject(item.id));
  }

  // ---- Menus -----------------------------------------------------------------------

  #menuFor(item) {
    if (!item) return [];
    if (item.kind === 'trash') return [{ label: 'Open', hint: 'Enter', action: () => this.#open(item) }];
    if (item.kind === 'trashed') return [{ label: 'Restore', action: () => this.#run(() => this.#restore([item])) }];
    const items = [
      { label: 'Open', hint: 'Enter', action: () => this.#open(item) },
      { label: 'Rename', hint: 'F2', action: () => this.#startRename(item.key) },
    ];
    if (item.kind === 'project') {
      items.push(
        { label: 'Duplicate', action: () => this.#run(() => this.#duplicate(item)) },
        { label: 'Export .acet…', action: () => this.#run(() => this.#controller.exportLibraryProject(item.id)) },
      );
    }
    items.push({ separator: true }, { label: 'Move to folder', submenu: this.#folderChoices([item]) });
    if (this.#view.kind === 'folder') items.push({ label: 'Move out of folder', action: () => this.#run(() => this.#moveOut([item])) });
    items.push({ separator: true }, { label: 'Delete', hint: 'Del', action: () => this.#run(() => this.#delete([item])) });
    return items;
  }

  // Right-click on empty gallery space.
  #spaceMenu() {
    if (this.#view.kind === 'trash') return [];
    return [
      { label: 'New project', hint: 'Ctrl+N', action: () => this.#run(() => this.newProject()) },
      { label: 'New folder…', action: () => this.#run(() => this.#newFolder()) },
      { label: 'Import…', hint: 'Ctrl+O', action: () => this.importFile() },
    ];
  }

  // Where these items could move: every folder except where they already
  // are and (for folders) themselves and what's inside them, plus a new one.
  // Labelled by path ("Clients / Acme") since folders nest.
  #folderChoices(items) {
    const here = viewContainer(this.#view);
    const excluded = new Set(here ? [here] : []);
    for (const item of items) if (item.kind === 'folder') for (const id of folderTree(this.#library, item.id)) excluded.add(id);
    const pathName = (id) => folderPath(this.#library, id).map((f) => f.name).join(' / ');
    const folders = this.#library.folders
      .filter((f) => !excluded.has(f.id))
      .map((f) => ({ id: f.id, label: pathName(f.id) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
    const refs = items.map(ref);
    const choices = folders.map((f) => ({ label: f.label, action: () => this.#run(() => this.#moveTo(refs, f.id)) }));
    if (choices.length) choices.push({ separator: true });
    choices.push({ label: 'New folder…', action: () => this.#run(() => this.#groupIntoFolder(items)) });
    return choices;
  }

  #openMoveMenu(selected, anchor) {
    const rect = anchor.getBoundingClientRect();
    openMenu(this.#folderChoices(selected), { x: rect.left, y: rect.top - 8, above: true, label: 'Move to folder' });
  }

  #openSortMenu() {
    const rect = this.#parts.sortButton.getBoundingClientRect();
    openMenu(SORTS.map((s) => ({
      label: s.label,
      checked: s.id === this.#sort,
      action: () => this.#setSort(s.id),
    })), { x: rect.right, y: rect.bottom + 6, alignRight: true, label: 'Sort' });
  }

  #setSort(sort) {
    this.#applySort(sort);
    this.#api.settings.update({ launcherSort: sort });
  }

  // ---- Actions ---------------------------------------------------------------------

  // One action at a time; errors are reported, never thrown at the user.
  async #run(task) {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await task();
    } catch (err) {
      console.error(err);
      await this.#api.dialogs.showError({ title: 'Something went wrong', message: err.message });
    } finally {
      this.#busy = false;
      if (this.#refreshOwed) this.#refresh();
    }
  }

  async #afterChange(focusKey = null) {
    if (this.#selectMode) this.#setSelectMode(false);
    if (focusKey) this.#focusKey = focusKey;
    await this.#refresh();
    if (focusKey) {
      this.#select(focusKey);
      this.#tile(focusKey)?.focus();
    }
  }

  async #newFolder() {
    const name = await askName({ title: 'New folder', value: 'New folder', label: 'Folder name' });
    if (name === null) return;
    const id = await this.#actions.createFolder(name, viewContainer(this.#view));
    if (id) await this.#afterChange(`folder:${id}`);
  }

  // A new folder here holding these items. In Custom order it takes the
  // place of `at` (the project something was dropped on).
  async #groupIntoFolder(items, { at = null } = {}) {
    const name = await askName({
      title: 'Group into a new folder',
      message: `${items.length === 1 ? 'It' : `${items.length} items`} will move into it.`,
      value: 'New folder',
      label: 'Folder name',
    });
    if (name === null) return;
    const before = this.#items.map((i) => i.key);
    const id = await this.#actions.groupIntoFolder(items.map(ref), name, viewContainer(this.#view));
    if (!id) return;
    if (this.#sort === 'custom' && at) {
      const gone = new Set(items.map((i) => i.key));
      const order = before.map((k) => (k === at ? `folder:${id}` : k)).filter((k) => !gone.has(k));
      await this.#saveOrder(order);
    }
    await this.#afterChange(`folder:${id}`);
  }

  async #moveTo(items, folderId) {
    await this.#actions.moveToFolder(items, folderId);
    await this.#afterChange();
  }

  async #moveOut(items) {
    await this.#actions.moveToFolder(items.map(ref), this.#parentContainer());
    await this.#afterChange();
  }

  async #delete(items) {
    if (await this.#actions.deleteItems(items.map(ref))) await this.#afterChange();
  }

  async #restore(items) {
    await this.#actions.restore(items.map((i) => i.id));
    await this.#afterChange();
  }

  async #duplicate(item) {
    const id = await this.#controller.duplicateLibraryProject(item.id, { folderId: item.folderId });
    if (id) await this.#afterChange(`project:${id}`);
  }

  // Custom order for this view, from tile keys.
  async #saveOrder(keys) {
    const items = keys
      .map((key) => {
        const [kind, id] = key.split(':');
        return kind === 'folder' || kind === 'project' ? { kind, id } : null;
      })
      .filter(Boolean);
    await this.#actions.setOrder(items);
  }

  // ---- Import ------------------------------------------------------------------------

  // Imported projects show up here, the first one selected and focused.
  async #afterImport(ids) {
    const key = `project:${ids[0]}`;
    await this.#refresh();
    const tile = this.#tile(key);
    if (!tile) return;
    tile.scrollIntoView({ block: 'nearest' });
    this.#select(key);
    tile.focus({ preventScroll: true });
  }

  // .acet files dropped on the window. Anything else is refused, in one message.
  #importDropped(files) {
    this.#run(async () => {
      const acet = files.filter((f) => f.name.toLowerCase().endsWith(ACET));
      const others = files.filter((f) => !f.name.toLowerCase().endsWith(ACET));
      if (others.length) {
        await this.#api.dialogs.showError({
          title: others.length === 1 ? `Couldn't import "${others[0].name}"` : `Couldn't import ${others.length} files`,
          message: 'Only .acet files can be imported.',
        });
      }
      if (!acet.length) return;
      const read = await Promise.all(acet.map(async (f) => ({ fileName: f.name, content: await f.text() })));
      const ids = await this.#controller.importFiles(read, { folderId: viewContainer(this.#view) });
      if (ids.length) await this.#afterImport(ids);
    });
  }

  // ---- Drag and drop --------------------------------------------------------------

  #dragHooks() {
    return {
      canStart: (tile) => {
        const item = this.#item(tile.dataset.key);
        return !this.#busy && !this.#renaming && (item?.kind === 'project' || item?.kind === 'folder');
      },
      itemsFor: (tile) => {
        const key = tile.dataset.key;
        const selected = this.#selectedItems();
        if (this.#selection.has(key) && selected.length > 1) return selected;
        if (!this.#selectMode) this.#select(key);
        return [this.#item(key)];
      },
      resolve: (x, y, items) => this.#resolveDrop(x, y, items),
      drop: (items, action) => this.#run(() => this.#performDrop(items, action)),
      onStart: () => closeMenu(),
      onEnd: () => {
        if (this.#refreshOwed && !this.#busy) this.#refresh();
      },
    };
  }

  // What's under the pointer, and what dropping there would do.
  #resolveDrop(x, y, items) {
    const under = document.elementFromPoint(x, y);
    const placeEl = under?.closest('[data-drop-folder]');
    if (placeEl) {
      const folderId = placeEl.dataset.dropFolder || null;
      const action = dropAction(this.#library, items, { kind: 'place', folderId });
      if (!action) return null;
      return { action, highlight: (on) => placeEl.classList.toggle('is-drop-target', on), bar: null };
    }
    const { gallery } = this.#parts;
    let tile = under?.closest('.tile');
    let zone = null;
    if (!tile || !gallery.contains(tile)) {
      // Between tiles: the nearest tile in that row, before or after it.
      tile = null;
      const g = gallery.getBoundingClientRect();
      if (x < g.left || x > g.right + 40 || y < g.top || y > g.bottom) return null;
      let best = Infinity;
      for (const t of this.#tiles()) {
        const r = t.getBoundingClientRect();
        if (y < r.top || y > r.bottom) continue;
        const d = Math.abs(x - (r.left + r.right) / 2);
        if (d < best) { best = d; tile = t; }
      }
      if (!tile) return null;
      const r = tile.getBoundingClientRect();
      zone = x < (r.left + r.right) / 2 ? 'before' : 'after';
    }
    const item = this.#item(tile.dataset.key);
    if (!item || item.kind === 'trashed') return null;
    if (item.kind === 'trash') {
      if (zone) return null;
      return { action: { kind: 'trash' }, highlight: (on) => tile.classList.toggle('tile--drop-target', on), bar: null };
    }
    const r = tile.getBoundingClientRect();
    zone ??= dropZone((x - r.left) / r.width);
    const action = dropAction(this.#library, items, { kind: item.kind, key: item.key, id: item.id }, zone);
    if (!action) return null;
    if (action.kind === 'reorder') {
      const gap = parseFloat(getComputedStyle(gallery).columnGap) || 0;
      const left = action.after ? r.right + gap / 2 : r.left - gap / 2;
      return { action, highlight: null, bar: { left, top: r.top, height: r.height } };
    }
    return { action, highlight: (on) => tile.classList.toggle('tile--drop-target', on), bar: null };
  }

  async #performDrop(items, action) {
    const refs = items.map(ref);
    if (action.kind === 'move') {
      await this.#moveTo(refs, action.folderId);
    } else if (action.kind === 'trash') {
      await this.#delete(items);
    } else if (action.kind === 'group') {
      const target = this.#item(`project:${action.id}`);
      if (target) await this.#groupIntoFolder([target, ...items], { at: target.key });
    } else if (action.kind === 'reorder') {
      // Reordering by hand switches the gallery to Custom order.
      const keys = this.#items.map((i) => i.key);
      const order = reorderKeys(keys, items.map((i) => i.key), action.key, action.after);
      await this.#saveOrder(order);
      if (this.#sort !== 'custom') this.#setSort('custom');
      await this.#afterChange();
    }
  }

  // ---- Inline rename ---------------------------------------------------------------

  #startRename(key) {
    closeMenu();
    const item = this.#item(key);
    const tile = this.#tile(key);
    const nameEl = tile?.querySelector('.tile__name');
    if (!item || !nameEl || this.#renaming) return;
    const input = document.createElement('input');
    input.className = 'tile__rename';
    input.type = 'text';
    input.maxLength = 200;
    input.spellcheck = false;
    input.value = item.name;
    input.setAttribute('aria-label', item.kind === 'folder' ? 'Folder name' : 'Project name');
    nameEl.replaceWith(input);
    this.#renaming = { key, item, input, nameEl, committing: false };
    input.focus();
    input.select();
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); this.#commitRename(); }
      if (event.key === 'Escape') { event.preventDefault(); this.#endRename(); }
    });
    input.addEventListener('blur', () => this.#commitRename({ onBlur: true }));
    // Clicks inside the field shouldn't select, open or drag the tile.
    for (const type of ['click', 'dblclick', 'pointerdown']) input.addEventListener(type, (event) => event.stopPropagation());
  }

  async #commitRename({ onBlur = false } = {}) {
    const state = this.#renaming;
    if (!state || state.committing) return;
    const value = state.input.value;
    if (value.trim() === state.item.name) {
      this.#endRename();
      return;
    }
    state.committing = true;
    const ok = state.item.kind === 'folder'
      ? await this.#actions.renameFolder(state.item.id, value)
      : await this.#controller.renameLibraryProject(state.item.id, value);
    if (this.#renaming !== state) return;
    if (ok || onBlur) {
      // Refused on the way out (clicked elsewhere): the old name stays.
      this.#endRename();
      await this.#refresh();
      return;
    }
    // Refused after Enter: the dialog said why; the field stays to fix it.
    state.committing = false;
    state.input.focus();
    state.input.select();
  }

  #endRename() {
    const state = this.#renaming;
    if (!state) return;
    this.#renaming = null;
    const hadFocus = document.activeElement === state.input;
    if (state.input.isConnected) state.input.replaceWith(state.nameEl);
    if (hadFocus) this.#tile(state.key)?.focus({ preventScroll: true });
    if (this.#renderOwed) this.#render();
  }

  // While typing a name, Ctrl+Z belongs to the field, not the design.
  get isEditingText() { return this.#renaming !== null; }
}
