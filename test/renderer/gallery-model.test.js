import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  galleryItems, sortItems, resolveView, previewSize, timeAgo, itemDetail, itemLabel,
  headerLine, selectionActions, PREVIEW_BOX, folderPath, folderTree, viewUp, viewHome, viewContainer,
  folderChanges, dropAction, dropZone, reorderKeys, canMoveInto,
} from '../../src/renderer/scripts/launcher/gallery-model.js';
import { checkName } from '../../src/renderer/scripts/names.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (d, h = 12) => `2026-10-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;

function project(n, name, { folderId = null, created = 1, opened = 1, modified = opened } = {}) {
  return {
    id: id(n), name, folderId, createdAt: day(created), modifiedAt: day(modified), lastOpenedAt: day(opened), pageCount: 1, frame: null,
  };
}

// Clients (Alpha, Beta) · Personal (empty) · loose: Gamma, delta, Epsilon 10, Epsilon 9 · trash: Old
const CLIENTS = id(100);
const PERSONAL = id(101);
const library = {
  folders: [
    { id: CLIENTS, name: 'Clients', createdAt: day(2) },
    { id: PERSONAL, name: 'Personal', createdAt: day(9) },
  ],
  projects: [
    project(1, 'Alpha', { folderId: CLIENTS, created: 1, opened: 20 }),
    project(2, 'Beta', { folderId: CLIENTS, created: 3, opened: 5 }),
    project(3, 'Gamma', { created: 4, opened: 10 }),
    project(4, 'delta', { created: 8, opened: 15 }),
    project(5, 'Epsilon 10', { created: 6, opened: 12 }),
    project(6, 'Epsilon 9', { created: 7, opened: 12 }),
  ],
  trash: [{ ...project(7, 'Old', { created: 1, opened: 2 }), trashedAt: day(21) }],
};
const names = (items) => items.map((i) => i.name);

test('the top view shows folders and loose projects side by side, never projects that are in a folder', () => {
  const items = galleryItems(library, { kind: 'top' }, 'name');
  assert.deepEqual(names(items), ['Clients', 'delta', 'Epsilon 9', 'Epsilon 10', 'Gamma', 'Personal']);
  const clients = items.find((i) => i.name === 'Clients');
  assert.equal(clients.kind, 'folder');
  assert.equal(clients.count, 2);
  assert.equal(items.find((i) => i.name === 'Personal').count, 0);
});

test('sort by name: case-insensitive, numbers in number order', () => {
  assert.deepEqual(names(galleryItems(library, { kind: 'top' }, 'name')).slice(1, 4), ['delta', 'Epsilon 9', 'Epsilon 10']);
});

test('sort by last opened: newest first; a folder counts as opened when its newest project was', () => {
  // Clients' newest project (Alpha) was opened on day 20; empty Personal falls back to when it was made (day 9).
  // Epsilon 9 and 10 tie (day 12) and fall back to name order.
  assert.deepEqual(names(galleryItems(library, { kind: 'top' }, 'lastOpened')), [
    'Clients', 'delta', 'Epsilon 9', 'Epsilon 10', 'Gamma', 'Personal',
  ]);
});

test('sort by created: newest first, folders by when they were made', () => {
  assert.deepEqual(names(galleryItems(library, { kind: 'top' }, 'created')), [
    'Personal', 'delta', 'Epsilon 9', 'Epsilon 10', 'Gamma', 'Clients',
  ]);
});

test('sortItems never changes its input and is stable across renders', () => {
  const items = galleryItems(library, { kind: 'top' }, 'name');
  const copy = structuredClone(items);
  const once = sortItems(items, 'lastOpened');
  assert.deepEqual(items, copy);
  assert.deepEqual(sortItems(once, 'lastOpened'), once);
});

test('the folder view shows only that folder\'s projects', () => {
  assert.deepEqual(names(galleryItems(library, { kind: 'folder', folderId: CLIENTS }, 'name')), ['Alpha', 'Beta']);
  assert.deepEqual(names(galleryItems(library, { kind: 'folder', folderId: CLIENTS }, 'lastOpened')), ['Alpha', 'Beta']);
  assert.deepEqual(galleryItems(library, { kind: 'folder', folderId: PERSONAL }, 'name'), []);
});

test('the trash view shows trashed projects, and only those', () => {
  const items = galleryItems(library, { kind: 'trash' }, 'name');
  assert.deepEqual(names(items), ['Old']);
  assert.equal(items[0].kind, 'trashed');
  assert.equal(items[0].trashedAt, day(21));
});

test('a folder view whose folder is gone falls back to the top', () => {
  assert.deepEqual(resolveView(library, { kind: 'folder', folderId: id(999) }), { kind: 'top' });
  assert.deepEqual(resolveView(library, { kind: 'folder', folderId: CLIENTS }), { kind: 'folder', folderId: CLIENTS });
  assert.deepEqual(resolveView(library, { kind: 'trash' }), { kind: 'trash' });
});

test('preview proportions: portrait poster, wide deck, square icon, all fitted to the box', () => {
  const box = { width: 152, height: 112 };
  assert.deepEqual(previewSize({ width: 1080, height: 1350 }, box), { width: 90, height: 112 }, 'portrait: full height');
  assert.deepEqual(previewSize({ width: 1920, height: 1080 }, box), { width: 152, height: 86 }, 'wide: full width');
  assert.deepEqual(previewSize({ width: 512, height: 512 }, box), { width: 112, height: 112 });
  assert.deepEqual(previewSize({ width: 10, height: 10 }, box), { width: 112, height: 112 }, 'small frames scale up');
});

test('preview: no frame is a neutral square; a sliver stays visible', () => {
  const square = previewSize(null);
  assert.equal(square.width, square.height);
  assert.ok(square.width < Math.min(PREVIEW_BOX.width, PREVIEW_BOX.height));
  assert.deepEqual(previewSize({ width: 0, height: 100 }), square, 'unusable sizes are treated as none');
  const sliver = previewSize({ width: 10000, height: 1 });
  assert.equal(sliver.width, PREVIEW_BOX.width);
  assert.equal(sliver.height, 10);
});

test('timeAgo', () => {
  const now = new Date('2026-10-27T12:00:00.000Z');
  const ago = (ms) => timeAgo(new Date(now - ms).toISOString(), now);
  assert.equal(ago(20_000), 'JUST NOW');
  assert.equal(ago(-60_000), 'JUST NOW', 'a clock a little ahead');
  assert.equal(ago(5 * 60_000), '5 MIN AGO');
  assert.equal(ago(60 * 60_000), '1 HR AGO');
  assert.equal(ago(2.5 * 3600_000), '2 HRS AGO');
  assert.equal(ago(30 * 3600_000), 'YESTERDAY');
  assert.equal(ago(3 * 86400_000), '3 DAYS AGO');
  assert.match(ago(30 * 86400_000), /^\d{1,2} SEP$/);
  assert.match(timeAgo('2025-08-19T12:00:00.000Z', now), /^\d{1,2} AUG 2025$/);
});

test('tile details and accessible labels', () => {
  const now = new Date(day(21));
  const [clients, delta] = galleryItems(library, { kind: 'top' }, 'name');
  assert.equal(itemDetail(clients, now), '2 PROJECTS');
  assert.equal(itemDetail({ kind: 'folder', count: 1 }, now), '1 PROJECT');
  assert.equal(itemDetail({ kind: 'folder', count: 0 }, now), 'EMPTY');
  assert.equal(itemDetail(delta, now), '6 DAYS AGO'.replace(/^/, 'EDITED '));
  const [old] = galleryItems(library, { kind: 'trash' }, 'name');
  assert.equal(itemDetail(old, now), 'DELETED JUST NOW');
  assert.equal(itemLabel(clients, now), 'Folder Clients, 2 projects');
  assert.equal(itemLabel(delta, now), 'Project delta, edited 6 days ago');
});

test('a folder\'s cards are its three most recently opened projects', () => {
  const now = new Date(day(21));
  const [clients] = galleryItems(library, { kind: 'top' }, 'name', now);
  assert.deepEqual(clients.cards.map((c) => c.name), ['Alpha', 'Beta']);
  assert.equal(clients.cards[0].detail, 'EDITED YESTERDAY');
  const many = {
    folders: [{ id: CLIENTS, name: 'Clients', createdAt: day(1) }],
    projects: [1, 2, 3, 4, 5].map((n) => project(n, `P${n}`, { folderId: CLIENTS, opened: n })),
    trash: [],
  };
  const [folder] = galleryItems(many, { kind: 'top' }, 'name', now);
  assert.deepEqual(folder.cards.map((c) => c.name), ['P5', 'P4', 'P3']);
  assert.equal(folder.count, 5);
  assert.equal(folder.members.length, 5);
  assert.equal(folder.pattern, 'holo', 'every folder is holo foil for now');
});

test('the header line counts projects and folders (not the trash)', () => {
  assert.equal(headerLine('0.1.0', library), 'V0.1.0 · LOCAL · 6 PROJECTS · 2 FOLDERS');
  assert.equal(headerLine('0.1.0', { projects: [library.projects[0]], folders: [library.folders[0]] }), 'V0.1.0 · LOCAL · 1 PROJECT · 1 FOLDER');
});

test('select mode offers only the actions that fit the selection', () => {
  const top = galleryItems(library, { kind: 'top' }, 'name');
  const folder = top.find((i) => i.kind === 'folder');
  const loose = top.filter((i) => i.kind === 'project');
  assert.deepEqual(selectionActions(loose, { kind: 'top' }), { group: true, moveToFolder: true, moveOut: false, delete: true });
  assert.deepEqual(selectionActions([folder, loose[0]], { kind: 'top' }), { group: true, moveToFolder: true, moveOut: false, delete: true },
    'folders nest, so they group and move like projects');
  assert.deepEqual(selectionActions([], { kind: 'top' }), { group: false, moveToFolder: false, moveOut: false, delete: false });
  const inside = galleryItems(library, { kind: 'folder', folderId: CLIENTS }, 'name');
  assert.equal(selectionActions(inside, { kind: 'folder', folderId: CLIENTS }).moveOut, true);
  assert.deepEqual(selectionActions(galleryItems(library, { kind: 'trash' }, 'name'), { kind: 'trash' }), { restore: true });
});

// ---- Nested folders, navigation, folder changes, drag and drop (prompt 07) ----------

// Clients ⊃ Acme ⊃ Print. Alpha in Clients, Beta in Acme, Gamma in Print, Delta loose.
const ACME = id(102);
const PRINT = id(103);
const nested = {
  folders: [
    { id: CLIENTS, name: 'Clients', createdAt: day(2), parentId: null, pattern: 'holo', rank: null },
    { id: ACME, name: 'Acme', createdAt: day(3), parentId: CLIENTS, pattern: 'holo', rank: null },
    { id: PRINT, name: 'Print', createdAt: day(4), parentId: ACME, pattern: 'holo', rank: null },
  ],
  projects: [
    project(1, 'Alpha', { folderId: CLIENTS, opened: 5 }),
    project(2, 'Beta', { folderId: ACME, opened: 9 }),
    project(3, 'Gamma', { folderId: PRINT, opened: 7 }),
    project(4, 'Delta', { opened: 1 }),
  ],
  trash: [],
};

test('nested folders: each view shows its own folders and projects; counts and cards go all the way down', () => {
  assert.deepEqual(names(galleryItems(nested, { kind: 'top' }, 'name')), ['Clients', 'Delta']);
  assert.deepEqual(names(galleryItems(nested, { kind: 'folder', folderId: CLIENTS }, 'name')), ['Acme', 'Alpha']);
  assert.deepEqual(names(galleryItems(nested, { kind: 'folder', folderId: ACME }, 'name')), ['Beta', 'Print']);
  const [clients] = galleryItems(nested, { kind: 'top' }, 'name');
  assert.equal(clients.count, 3);
  assert.deepEqual(clients.cards.map((c) => c.name), ['Beta', 'Gamma', 'Alpha']);
  assert.deepEqual([...folderTree(nested, CLIENTS)].sort(), [CLIENTS, ACME, PRINT].sort());
  assert.deepEqual(folderPath(nested, PRINT).map((f) => f.name), ['Clients', 'Acme', 'Print']);
});

test('custom order: placed things by rank, after unplaced ones (newest first)', () => {
  const items = [
    { kind: 'project', key: 'a', id: 'a', name: 'A', createdAt: day(1), rank: 1 },
    { kind: 'project', key: 'b', id: 'b', name: 'B', createdAt: day(2), rank: 0 },
    { kind: 'folder', key: 'c', id: 'c', name: 'C', createdAt: day(3), rank: null },
    { kind: 'project', key: 'd', id: 'd', name: 'D', createdAt: day(4), rank: null },
  ];
  assert.deepEqual(names(sortItems(items, 'custom')), ['D', 'C', 'B', 'A']);
});

test('navigation: up a level focuses the folder you came from; Home goes to the top, focused on the top-level folder', () => {
  assert.deepEqual(viewUp(nested, { kind: 'folder', folderId: PRINT }), { view: { kind: 'folder', folderId: ACME }, focusKey: `folder:${PRINT}` });
  assert.deepEqual(viewUp(nested, { kind: 'folder', folderId: CLIENTS }), { view: { kind: 'top' }, focusKey: `folder:${CLIENTS}` });
  assert.deepEqual(viewUp(nested, { kind: 'trash' }), { view: { kind: 'top' }, focusKey: 'trash' });
  assert.deepEqual(viewUp(nested, { kind: 'top' }), { view: { kind: 'top' }, focusKey: null }, 'nowhere further up');
  assert.deepEqual(viewHome(nested, { kind: 'folder', folderId: PRINT }), { view: { kind: 'top' }, focusKey: `folder:${CLIENTS}` });
  assert.deepEqual(viewHome(nested, { kind: 'trash' }), { view: { kind: 'top' }, focusKey: 'trash' });
  assert.equal(viewContainer({ kind: 'folder', folderId: ACME }), ACME);
  assert.equal(viewContainer({ kind: 'top' }), null);
});

test('folder changes: what arrived and left since it was last on screen', () => {
  const card = (n) => ({ id: id(n), name: `P${n}`, detail: '' });
  const after = { members: [card(5), card(4), card(1)] }; // most recently opened first
  const changes = folderChanges({ members: [card(1), card(2)] }, after);
  assert.deepEqual(changes.arrivals.map((c) => c.name), ['P4', 'P5'], 'oldest first, so the newest lands on top');
  assert.deepEqual(changes.departures.map((c) => c.name), ['P2']);
  assert.deepEqual(folderChanges(null, after).arrivals.map((c) => c.name), ['P1', 'P4', 'P5'],
    'a folder just made: everything drops in, newest last');
  const lots = { members: [1, 2, 3, 4, 5, 6].map(card) };
  assert.equal(folderChanges({ members: [] }, lots).arrivals.length, 3, 'at most three drop in; the count says the rest');
  assert.deepEqual(folderChanges({ members: after.members }, after), { arrivals: [], departures: [] });
});

test('drop zones: the middle of a tile drops into it, its sides reorder', () => {
  assert.equal(dropZone(0.1), 'before');
  assert.equal(dropZone(0.5), 'into');
  assert.equal(dropZone(0.9), 'after');
});

test('drop actions: into a folder, onto a project, onto the Trash, to a place, or reorder', () => {
  const top = galleryItems(nested, { kind: 'top' }, 'name');
  const [clients, delta] = top;
  const inClients = galleryItems(nested, { kind: 'folder', folderId: CLIENTS }, 'name');
  const [acme, alpha] = inClients;
  const target = (item) => ({ kind: item.kind, key: item.key, id: item.id });

  assert.deepEqual(dropAction(nested, [delta], target(clients)), { kind: 'move', folderId: CLIENTS });
  assert.deepEqual(dropAction(nested, [alpha], target(acme)), { kind: 'move', folderId: ACME });
  assert.deepEqual(dropAction(nested, [acme], target(alpha)), { kind: 'group', id: alpha.id }, 'a folder onto a project groups them');
  assert.deepEqual(dropAction(nested, [delta], { kind: 'trash', key: 'trash' }), { kind: 'trash' });
  assert.deepEqual(dropAction(nested, [delta], target(clients), 'after'), { kind: 'reorder', key: clients.key, after: true });
  assert.equal(dropAction(nested, [delta], target(delta)), null, 'onto itself');
  assert.equal(dropAction(nested, [clients], target(clients)), null);

  // Out to the back control / breadcrumb.
  assert.deepEqual(dropAction(nested, [alpha], { kind: 'place', folderId: null }), { kind: 'move', folderId: null });
  assert.equal(dropAction(nested, [delta], { kind: 'place', folderId: null }), null, 'already at the top');
  // A folder can't go inside itself or anything in it.
  assert.equal(canMoveInto(nested, [{ kind: 'folder', id: CLIENTS, key: `folder:${CLIENTS}`, parentId: null }], PRINT), false);
  assert.equal(canMoveInto(nested, [{ kind: 'folder', id: PRINT, key: `folder:${PRINT}`, parentId: ACME }], null), true);
});

test('reorder keeps the moved block together, before or after the target', () => {
  const keys = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(reorderKeys(keys, ['e'], 'b', false), ['a', 'e', 'b', 'c', 'd']);
  assert.deepEqual(reorderKeys(keys, ['a'], 'c', true), ['b', 'c', 'a', 'd', 'e']);
  assert.deepEqual(reorderKeys(keys, ['b', 'd'], 'e', true), ['a', 'c', 'e', 'b', 'd']);
  assert.deepEqual(reorderKeys(keys, ['a'], 'zzz', true), keys, 'an unknown target changes nothing');
});

test('inline rename rules: trimmed, not empty, at most 200 characters, duplicates fine', () => {
  assert.equal(checkName('  Poster v2  ', 'Project name'), 'Poster v2');
  assert.throws(() => checkName('   ', 'Project name'), /Project name can't be empty/);
  assert.throws(() => checkName('', 'Folder name'), /Folder name can't be empty/);
  assert.throws(() => checkName('x'.repeat(201), 'Folder name'), /longer than 200/);
  assert.equal(checkName('x'.repeat(200)), 'x'.repeat(200));
  assert.equal(checkName('Gamma'), 'Gamma', 'a name already in use is allowed');
});
