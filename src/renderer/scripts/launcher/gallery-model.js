// What the launcher gallery shows, worked out from the library listing.
// Pure: no DOM, no IPC, so it's unit-tested (test/renderer/gallery-model.test.js).
//
// A view is one of:
//   { kind: 'top' }                  loose projects and folders, side by side
//   { kind: 'folder', folderId }     one folder's folders and projects (folders nest, prompt 07)
//   { kind: 'trash' }                trashed projects

export const SORTS = Object.freeze([
  { id: 'lastOpened', label: 'Last opened' },
  { id: 'name', label: 'Name' },
  { id: 'created', label: 'Created' },
  { id: 'custom', label: 'Custom' }, // the order you drag things into
]);

// How many cards a folder shows: its most recently opened projects.
export const FOLDER_CARDS = 3;

// The box a project's placeholder preview is fitted into, inside its sheet (px).
export const PREVIEW_BOX = Object.freeze({ width: 152, height: 112 });
// A frame so thin it would vanish is drawn at least this thick (px).
const PREVIEW_MIN_SIDE = 10;
// No frame yet: a neutral square, this share of the box's short side.
const PREVIEW_SQUARE_SHARE = 0.8;

// A folder sorts by its newest project's last-opened time (when it was
// last "used"), falling back to when it was made.
const newest = (dates) => dates.reduce((a, b) => (b > a ? b : a), '');

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  || a.id.localeCompare(b.id);

const SORT_KEYS = {
  lastOpened: (item) => item.lastOpenedAt,
  created: (item) => item.createdAt,
};

// Custom: things placed by dragging (rank) in that order, after the ones not
// placed yet (new arrivals), which come newest first.
function byCustom(a, b) {
  const ra = a.rank ?? null;
  const rb = b.rank ?? null;
  if (ra === null && rb === null) return b.createdAt.localeCompare(a.createdAt) || byName(a, b);
  if (ra === null) return -1;
  if (rb === null) return 1;
  return ra - rb || byName(a, b);
}

// Newest first for dates, A→Z for names. Ties fall back to name, then id,
// so the order never jumps around between renders.
export function sortItems(items, sort) {
  if (sort === 'custom') return [...items].sort(byCustom);
  const key = SORT_KEYS[sort];
  return [...items].sort((a, b) => {
    if (!key) return byName(a, b);
    const diff = key(b).localeCompare(key(a));
    return diff || byName(a, b);
  });
}

const projectItem = (p) => ({
  kind: 'project',
  key: `project:${p.id}`,
  id: p.id,
  name: p.name,
  folderId: p.folderId,
  createdAt: p.createdAt,
  modifiedAt: p.modifiedAt,
  lastOpenedAt: p.lastOpenedAt,
  frame: p.frame ?? null,
  pageCount: p.pageCount ?? null,
  rank: p.rank ?? null,
});

// The ids of a folder and every folder inside it, at any depth.
export function folderTree(library, folderId) {
  const ids = new Set([folderId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of library.folders) {
      if (!ids.has(f.id) && ids.has(f.parentId)) { ids.add(f.id); grew = true; }
    }
  }
  return ids;
}

// Every project in a folder, at any depth.
export function projectsInFolder(library, folderId) {
  const tree = folderTree(library, folderId);
  return library.projects.filter((p) => tree.has(p.folderId));
}

// What a folder's card shows of a project.
const cardOf = (p, now) => ({ id: p.id, name: p.name, detail: itemDetail(p, now) });

// A folder tile: its count and cards cover everything inside it, at any
// depth. members: every project in it as a card, most recently opened first.
function folderItem(library, f, now) {
  const inside = projectsInFolder(library, f.id);
  const members = sortItems(inside.map(projectItem), 'lastOpened').map((p) => cardOf(p, now));
  return {
    kind: 'folder',
    key: `folder:${f.id}`,
    id: f.id,
    name: f.name,
    parentId: f.parentId ?? null,
    pattern: f.pattern ?? 'holo',
    rank: f.rank ?? null,
    count: inside.length,
    members,
    cards: members.slice(0, FOLDER_CARDS),
    createdAt: f.createdAt,
    lastOpenedAt: newest(inside.map((p) => p.lastOpenedAt)) || f.createdAt,
  };
}

// -> the tiles for a view, sorted. Folder items carry their project count,
// project ids and cards.
export function galleryItems(library, view, sort, now = new Date()) {
  if (view.kind === 'trash') {
    return sortItems(library.trash.map((p) => ({
      ...projectItem(p), kind: 'trashed', key: `trashed:${p.id}`, trashedAt: p.trashedAt,
    })), sort);
  }
  const container = view.kind === 'folder' ? view.folderId : null;
  const folders = library.folders.filter((f) => (f.parentId ?? null) === container).map((f) => folderItem(library, f, now));
  const projects = library.projects.filter((p) => p.folderId === container).map(projectItem);
  return sortItems([...folders, ...projects], sort);
}

// Every folder tile in the library, by folder id (for remembering what each
// showed while it's off screen).
export function allFolderItems(library, now = new Date()) {
  return new Map(library.folders.map((f) => [f.id, folderItem(library, f, now)]));
}

// A view that no longer exists (its folder was deleted) falls back to the top.
export function resolveView(library, view) {
  if (view.kind === 'folder' && !library.folders.some((f) => f.id === view.folderId)) return { kind: 'top' };
  return view;
}

// The folders from the top down to this one: [{ id, name }].
export function folderPath(library, folderId) {
  const path = [];
  const seen = new Set();
  for (let f = library.folders.find((x) => x.id === folderId); f && !seen.has(f.id); f = library.folders.find((x) => x.id === f.parentId)) {
    seen.add(f.id);
    path.unshift({ id: f.id, name: f.name });
  }
  return path;
}

// Going up a level: -> { view, focusKey } (the tile to focus: the folder you came from).
export function viewUp(library, view) {
  if (view.kind === 'trash') return { view: { kind: 'top' }, focusKey: 'trash' };
  if (view.kind !== 'folder') return { view, focusKey: null };
  const folder = library.folders.find((f) => f.id === view.folderId);
  const parentId = folder?.parentId ?? null;
  return {
    view: parentId ? { kind: 'folder', folderId: parentId } : { kind: 'top' },
    focusKey: `folder:${view.folderId}`,
  };
}

// Straight home, from anywhere. focusKey: the top-level folder you were in.
export function viewHome(library, view) {
  if (view.kind === 'trash') return { view: { kind: 'top' }, focusKey: 'trash' };
  if (view.kind !== 'folder') return { view: { kind: 'top' }, focusKey: null };
  const [top] = folderPath(library, view.folderId);
  return { view: { kind: 'top' }, focusKey: top ? `folder:${top.id}` : null };
}

// The container (folder id, or null for the top) a view shows.
export const viewContainer = (view) => (view.kind === 'folder' ? view.folderId : null);

// The size of a project's placeholder preview: its first frame's
// proportions fitted into the box, or a neutral square. -> { width, height } (px)
export function previewSize(frame, box = PREVIEW_BOX) {
  if (!frame || !(frame.width > 0) || !(frame.height > 0)) {
    const side = Math.round(Math.min(box.width, box.height) * PREVIEW_SQUARE_SHARE);
    return { width: side, height: side };
  }
  const scale = Math.min(box.width / frame.width, box.height / frame.height);
  return {
    width: Math.max(PREVIEW_MIN_SIDE, Math.round(frame.width * scale)),
    height: Math.max(PREVIEW_MIN_SIDE, Math.round(frame.height * scale)),
  };
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "JUST NOW", "5 MIN AGO", "2 HRS AGO", "YESTERDAY", "3 DAYS AGO", "19 AUG",
// "19 AUG 2025". Uppercase: it's set in mono as metadata.
export function timeAgo(iso, now = new Date()) {
  const then = new Date(iso);
  const minutes = Math.floor((now - then) / 60_000);
  if (!(minutes >= 1)) return 'JUST NOW'; // also a clock that's slightly ahead
  if (minutes < 60) return `${minutes} MIN AGO`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${plural(hours, 'HR', 'HRS')} AGO`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'YESTERDAY';
  if (days < 7) return `${days} DAYS AGO`;
  const date = `${then.getDate()} ${MONTHS[then.getMonth()]}`;
  return then.getFullYear() === now.getFullYear() ? date : `${date} ${then.getFullYear()}`;
}

// The mono line under a tile's name.
export function itemDetail(item, now = new Date()) {
  if (item.kind === 'folder') return item.count === 0 ? 'EMPTY' : plural(item.count, 'PROJECT', 'PROJECTS');
  if (item.kind === 'trashed') return `DELETED ${timeAgo(item.trashedAt, now)}`;
  return `EDITED ${timeAgo(item.modifiedAt, now)}`;
}

// What a screen reader announces for a tile (tiles have no visible buttons).
export function itemLabel(item, now = new Date()) {
  const what = { folder: 'Folder', project: 'Project', trashed: 'Deleted project' }[item.kind];
  return `${what} ${item.name}, ${itemDetail(item, now).toLowerCase()}`;
}

// What changed in a folder since its tile was last on screen. before:
// { members } as it was (or null for a folder that was just made, which
// starts empty); after: its folder item now. -> { arrivals, departures }
// as cards ({ id, name, detail }), at most FOLDER_CARDS of each (the rest
// only change the count).
export function folderChanges(before, after) {
  const was = new Map((before?.members ?? []).map((m) => [m.id, m]));
  const now = new Map(after.members.map((m) => [m.id, m]));
  // The newest arrivals land last, on top: oldest first, by last opened.
  const arrivals = after.members.filter((m) => !was.has(m.id)).slice(0, FOLDER_CARDS).reverse();
  const departures = [...was.values()].filter((m) => !now.has(m.id)).slice(0, FOLDER_CARDS);
  return { arrivals, departures };
}

// The header's mono line: "V0.1.0 · LOCAL · 7 PROJECTS · 3 FOLDERS".
export function headerLine(version, library) {
  return [
    `V${version}`,
    'LOCAL',
    plural(library.projects.length, 'PROJECT', 'PROJECTS'),
    plural(library.folders.length, 'FOLDER', 'FOLDERS'),
  ].join(' · ');
}

// What select mode's action bar offers for the selected items in a view.
// Folders nest (prompt 07), so folders can be grouped and moved too.
export function selectionActions(items, view) {
  if (view.kind === 'trash') return { restore: items.length > 0 };
  const any = items.length > 0;
  return {
    group: any,
    moveToFolder: any,
    moveOut: view.kind === 'folder' && any,
    delete: any,
  };
}

// ---- Drag and drop (prompt 07) ----------------------------------------------------

// Can these items move into folder `folderId` (null = the top)? Not if one
// is already directly there (it wouldn't move), or a folder would end up
// inside itself.
export function canMoveInto(library, items, folderId) {
  if (items.length === 0) return false;
  for (const item of items) {
    const container = item.kind === 'folder' ? (item.parentId ?? null) : (item.folderId ?? null);
    if (container === folderId) return false;
    if (item.kind === 'folder' && folderId !== null && folderTree(library, item.id).has(folderId)) return false;
  }
  return true;
}

// What dropping `dragged` items would do. target:
//   { kind: 'folder' | 'project' | 'trash', key, id } a tile, zone 'into' | 'before' | 'after'
//   { kind: 'place', folderId }  the back control or a breadcrumb part (null = the top)
// -> { kind: 'move', folderId } | { kind: 'group', id } | { kind: 'trash' }
//    | { kind: 'reorder', key, after } | null (nothing sensible)
export function dropAction(library, dragged, target, zone = 'into') {
  if (!target || dragged.length === 0) return null;
  if (target.kind === 'place') {
    return canMoveInto(library, dragged, target.folderId) ? { kind: 'move', folderId: target.folderId } : null;
  }
  if (target.kind === 'trash') return { kind: 'trash' };
  if (dragged.some((d) => d.key === target.key)) return null;
  if (zone === 'before' || zone === 'after') return { kind: 'reorder', key: target.key, after: zone === 'after' };
  if (target.kind === 'folder') {
    return canMoveInto(library, dragged, target.id) ? { kind: 'move', folderId: target.id } : null;
  }
  if (target.kind === 'project') return { kind: 'group', id: target.id };
  return null;
}

// Which part of a tile the pointer is over: its middle drops into (or onto)
// it, its sides place things before or after it. fx: 0..1 across the tile.
export const DROP_EDGE = 0.22;
export function dropZone(fx) {
  if (fx < DROP_EDGE) return 'before';
  if (fx > 1 - DROP_EDGE) return 'after';
  return 'into';
}

// The view's keys after moving `moved` (in their current order) before or
// after `targetKey`.
export function reorderKeys(keys, moved, targetKey, after) {
  const movedSet = new Set(moved);
  const rest = keys.filter((k) => !movedSet.has(k));
  const block = keys.filter((k) => movedSet.has(k));
  let at = rest.indexOf(targetKey);
  if (at === -1) return keys.slice();
  if (after) at += 1;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}
