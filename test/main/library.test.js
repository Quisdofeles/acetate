import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import libraryModule from '../../src/main/library.js';
import {
  createDocument, createNode, createPage, createSession, createAsset, serializeProject, parseProjectFile,
} from '../../src/core/index.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { Library } = libraryModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const SAVED_AT = '2026-10-26T10:00:00.000Z';
const FAST_RETRY = { retries: 3, retryDelayMs: 1 };

async function openLibrary(options = {}) {
  const library = new Library({ dir, moveOptions: FAST_RETRY, ...options });
  const result = await library.load();
  return { library, result };
}

// A project as the page would save it: project.json text + image bytes.
async function projectPayload(name = 'Poster', { imageBytes = [1, 2, 3, 4] } = {}) {
  const session = createSession(createDocument({ name }));
  const pageId = session.document.pages[0].id;
  session.addNode(pageId, createNode('rectangle', { name: 'Box' }));
  const images = {};
  if (imageBytes) {
    const { hash, asset } = await createAsset(new Uint8Array(imageBytes), 'image/png');
    session.addAsset(hash, asset);
    session.addNode(pageId, createNode('image', { assetHash: hash }));
    images[hash] = new Uint8Array(imageBytes);
  }
  const { text } = serializeProject(session, { appVersion: '0.1.0', savedAt: SAVED_AT });
  return { session, payload: { name, savedAt: SAVED_AT, content: text, images } };
}

async function saveNew(library, name, options) {
  const { payload } = await projectPayload(name, options);
  return library.saveProject(null, payload);
}

const projectNames = (library) => library.list().projects.map((p) => p.name).sort();
const ls = (...parts) => fs.readdir(path.join(dir, ...parts));

// ---- Basics ----------------------------------------------------------------

test('a new library creates its folders and an empty index', async () => {
  const { library, result } = await openLibrary();
  assert.equal(result.indexStatus, 'missing');
  assert.deepEqual(result.damaged, []);
  assert.equal(result.error, null);
  assert.deepEqual(library.list(), { projects: [], folders: [], trash: [] });
  const names = await ls();
  for (const name of ['library.json', 'Projects', 'Trash']) assert.ok(names.includes(name), names.join(', '));
  const index = JSON.parse(await fs.readFile(path.join(dir, 'library.json'), 'utf8'));
  assert.equal(index.libraryVersion, 1);
});

test('saving a new project creates its folder (named by id), project.json, images and index entry', async () => {
  const { library } = await openLibrary({ now: fakeClock(SAVED_AT) });
  const { session, payload } = await projectPayload('Poster');
  const id = await library.saveProject(null, payload);
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await ls('Projects'), [id]);
  const [hash] = Object.keys(payload.images);
  assert.deepEqual(await ls('Projects', id, 'images'), [hash]);
  assert.deepEqual([...await fs.readFile(path.join(dir, 'Projects', id, 'images', hash))], [1, 2, 3, 4]);
  assert.deepEqual(library.list().projects, [{
    id, name: 'Poster', folderId: null, createdAt: SAVED_AT, modifiedAt: SAVED_AT, lastOpenedAt: SAVED_AT, pageCount: 1, frame: null, rank: null,
  }]);

  // Round trip: what the library hands back opens as the same document.
  const read = await library.readProject(id);
  assert.equal(read.name, 'Poster');
  const { document } = await parseProjectFile(read.content, read.images);
  assert.deepEqual(document, { ...session.document, modifiedAt: SAVED_AT });
});

test('the index persists across launches and renaming never touches the disk layout', async () => {
  const { library } = await openLibrary();
  const id = await saveNew(library, 'Poster');
  const { payload } = await projectPayload('Poster', { imageBytes: null });
  await library.saveProject(id, { ...payload, savedAt: '2026-10-26T11:00:00.000Z' });
  await library.renameProject(id, 'Renamed poster');
  await library.flush();

  const { library: again, result } = await openLibrary();
  assert.equal(result.indexStatus, 'ok');
  assert.deepEqual(projectNames(again), ['Renamed poster']);
  assert.equal(again.getProject(id).modifiedAt, '2026-10-26T11:00:00.000Z');
  assert.deepEqual(await ls('Projects'), [id]);
});

test('images are written once: later saves never rewrite them', async () => {
  const opened = [];
  const spyFs = { ...fs, open: (p, ...rest) => { opened.push(p); return fs.open(p, ...rest); } };
  const { library } = await openLibrary({ fsImpl: spyFs });
  const { payload } = await projectPayload('Poster');
  const id = await library.saveProject(null, payload);
  const imageWrites = () => opened.filter((p) => p.includes(`${path.sep}images${path.sep}`)).length;
  assert.equal(imageWrites(), 1);
  // Even if the page sends the same image again, the file on disk is kept.
  await library.saveProject(id, payload);
  await library.saveProject(id, { ...payload, images: {} });
  assert.equal(imageWrites(), 1);
});

test('image files must be named by a valid hash that matches their bytes', async () => {
  const { library } = await openLibrary();
  const { payload } = await projectPayload('Poster');
  const [hash] = Object.keys(payload.images);
  await assert.rejects(library.saveProject(null, { ...payload, images: { [hash]: new Uint8Array([9, 9]) } }), /doesn't match its hash/);
  await assert.rejects(library.saveProject(null, { ...payload, images: { '..\\evil': new Uint8Array([1]) } }), /Invalid image hash/);
});

test('project ids must be UUIDs and in the library', async () => {
  const { library } = await openLibrary();
  const { payload } = await projectPayload('Poster');
  await assert.rejects(library.saveProject('..\\..\\Windows', payload), /no longer in the library/);
  await assert.rejects(library.readProject('../x'), /no longer in the library/);
  await assert.rejects(library.saveProject('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', payload), /no longer in the library/);
  assert.throws(() => library.projectDir('nope'), /Invalid project id/);
});

test('opening a project deletes image files it no longer lists, keeping the rest', async () => {
  const { library } = await openLibrary();
  const id = await saveNew(library, 'Poster');
  const [kept] = await ls('Projects', id, 'images');
  const stray = 'f'.repeat(64);
  await fs.writeFile(path.join(dir, 'Projects', id, 'images', stray), 'old image');
  await fs.writeFile(path.join(dir, 'Projects', id, 'images', 'notes.txt'), 'not ours');
  const read = await library.readProject(id);
  assert.deepEqual(Object.keys(read.images), [kept]);
  assert.deepEqual((await ls('Projects', id, 'images')).sort(), [kept, 'notes.txt'].sort());
});

test('an unreadable project.json is handed to the page as-is, and no images are deleted', async () => {
  const { library } = await openLibrary();
  const id = await saveNew(library, 'Poster');
  await fs.writeFile(path.join(dir, 'Projects', id, 'project.json'), '{ broken');
  const read = await library.readProject(id);
  assert.equal(read.content, '{ broken');
  assert.equal((await ls('Projects', id, 'images')).length, 1);
  await assert.rejects(parseProjectFile(read.content, read.images), (err) => err.kind === 'damaged');
});

// ---- Robustness: rebuilding the index, damaged projects -----------------------

test('a missing index is rebuilt by scanning the project folders', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha');
  const b = await saveNew(library, 'Beta', { imageBytes: null });
  await library.flush();
  await fs.unlink(path.join(dir, 'library.json'));

  const { library: rebuilt, result } = await openLibrary();
  assert.equal(result.indexStatus, 'missing');
  assert.deepEqual(projectNames(rebuilt), ['Alpha', 'Beta']);
  assert.equal(rebuilt.getProject(a).modifiedAt, SAVED_AT);
  assert.ok(rebuilt.hasProject(b));
  const onDisk = JSON.parse(await fs.readFile(path.join(dir, 'library.json'), 'utf8'));
  assert.equal(onDisk.projects.length, 2, 'the rebuilt index is written');
});

test('a corrupt index is backed up and rebuilt; trashed projects come back as trashed', async () => {
  const { library } = await openLibrary();
  await saveNew(library, 'Alpha');
  const t = await saveNew(library, 'Old idea', { imageBytes: null });
  await library.trashProject(t);
  await library.flush();
  await fs.writeFile(path.join(dir, 'library.json'), '{ "projects": [ oops');

  const { library: rebuilt, result } = await openLibrary();
  assert.equal(result.indexStatus, 'corrupt');
  assert.deepEqual(projectNames(rebuilt), ['Alpha']);
  assert.deepEqual(rebuilt.list().trash.map((p) => p.name), ['Old idea']);
  assert.ok((await ls()).some((n) => n.startsWith('library.corrupt-')), 'the broken index is kept');
});

test('a corrupt project is set aside and reported; the rest of the library still loads', async () => {
  const { library } = await openLibrary();
  await saveNew(library, 'Good');
  const bad = await saveNew(library, 'Bad', { imageBytes: null });
  await library.flush();
  await fs.unlink(path.join(dir, 'library.json')); // force a full scan
  await fs.writeFile(path.join(dir, 'Projects', bad, 'project.json'), 'garbage');

  const { library: again, result } = await openLibrary();
  assert.deepEqual(projectNames(again), ['Good']);
  assert.deepEqual(result.damaged.map((d) => d.id), [bad]);
  assert.ok(!(await ls('Projects')).includes(bad));
  const damaged = await ls('Damaged');
  assert.equal(damaged.length, 1);
  assert.ok(damaged[0].startsWith(bad));
  assert.equal(await fs.readFile(path.join(dir, 'Damaged', damaged[0], 'project.json'), 'utf8'), 'garbage', 'kept, not deleted');
});

test('a folder with no project.json (a first save that never finished) is set aside quietly', async () => {
  const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  await fs.mkdir(path.join(dir, 'Projects', id, 'images'), { recursive: true });
  const { library, result } = await openLibrary();
  assert.deepEqual(result.damaged, [], 'nothing to report');
  assert.deepEqual(library.list().projects, []);
  assert.equal((await ls('Damaged')).length, 1);
});

test('an index entry whose folder is gone is dropped', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha');
  await saveNew(library, 'Beta');
  await library.flush();
  await fs.rm(path.join(dir, 'Projects', a), { recursive: true });
  const { library: again } = await openLibrary();
  assert.deepEqual(projectNames(again), ['Beta']);
});

test('the page can set aside a project it found damaged; it is moved, never deleted', async () => {
  const { library } = await openLibrary();
  const id = await saveNew(library, 'Poster');
  const entry = await library.setAside(id);
  assert.equal(entry.name, 'Poster');
  assert.equal(library.hasProject(id), false);
  assert.equal((await ls('Damaged')).length, 1);
});

test('an unreachable library reports an error and leaves the index alone', async () => {
  // A file where the library folder should be: nothing can be created inside it.
  const blocked = path.join(dir, 'blocked');
  await fs.writeFile(blocked, 'not a folder');
  const library = new Library({ dir: blocked });
  const result = await library.load();
  assert.match(result.error, /can't be created or reached/);
  assert.deepEqual(library.list().projects, []);
  const { payload } = await projectPayload('Poster');
  await assert.rejects(library.saveProject(null, payload));
});

// ---- Trash -------------------------------------------------------------------

test('deleting moves a project to the trash (never deleted); restore brings it back', async () => {
  const { library } = await openLibrary({ now: fakeClock('2026-10-26T12:00:00.000Z') });
  const id = await saveNew(library, 'Poster');
  await library.trashProject(id);
  assert.equal(library.hasProject(id), false);
  assert.deepEqual(library.list().trash.map((p) => [p.id, p.name, p.trashedAt]), [[id, 'Poster', '2026-10-26T12:00:00.000Z']]);
  assert.deepEqual(await ls('Trash'), [id]);
  assert.deepEqual(await ls('Projects'), []);
  await assert.rejects(library.readProject(id), /no longer in the library/);
  const { payload } = await projectPayload('Poster');
  await assert.rejects(library.saveProject(id, payload), /no longer in the library/);

  await library.restoreProject(id);
  assert.equal(library.hasProject(id), true);
  assert.deepEqual(library.list().trash, []);
  assert.deepEqual(await ls('Projects'), [id]);
  const read = await library.readProject(id);
  const { document } = await parseProjectFile(read.content, read.images);
  assert.equal(document.name, 'Poster');
});

test('moving to the trash retries while Google Drive briefly locks the folder', async () => {
  let failures = 2;
  const lockyFs = {
    ...fs,
    rename: async (from, to) => {
      // Only the folder move (not a temp file landing inside Trash).
      const folderMove = to.includes(`${path.sep}Trash${path.sep}`) && !from.endsWith('.acetate-tmp');
      if (folderMove && failures-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return fs.rename(from, to);
    },
  };
  const { library } = await openLibrary({ fsImpl: lockyFs });
  const id = await saveNew(library, 'Poster');
  await library.trashProject(id);
  assert.deepEqual(await ls('Trash'), [id]);
  assert.equal(failures, -1, 'it hit the lock twice and then got through');
});

// ---- Folders -------------------------------------------------------------------

test('folders: create, rename, move projects in and out, delete (projects survive)', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha');
  const b = await saveNew(library, 'Beta');
  const folder = await library.createFolder('  Client work  ');
  assert.deepEqual(library.list().folders.map((f) => f.name), ['Client work']);

  await library.moveProjectToFolder(a, folder);
  await library.moveProjectToFolder(b, folder);
  await library.moveProjectToFolder(b, null);
  assert.equal(library.getProject(a).folderId, folder);
  assert.equal(library.getProject(b).folderId, null);

  await library.renameFolder(folder, 'Clients');
  await library.flush();
  const { library: again } = await openLibrary();
  assert.deepEqual(again.list().folders.map((f) => f.name), ['Clients']);
  assert.equal(again.getProject(a).folderId, folder, 'folders persist');

  await again.deleteFolder(folder);
  assert.deepEqual(again.list().folders, []);
  assert.equal(again.getProject(a).folderId, null, 'its projects move to the top level');
  assert.deepEqual(projectNames(again), ['Alpha', 'Beta']);
  assert.deepEqual((await ls('Projects')).sort(), [a, b].sort(), 'no project folder was touched');
});

test('folder operations reject unknown folders and projects', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha');
  const missing = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  await assert.rejects(library.renameFolder(missing, 'x'), /does not exist/);
  await assert.rejects(library.deleteFolder(missing), /does not exist/);
  await assert.rejects(library.moveProjectToFolder(a, missing), /does not exist/);
  await assert.rejects(library.moveProjectToFolder(missing, null), /not in the library/);
});

test('folder names follow the project name rules: trimmed, not empty, not too long, duplicates fine', async () => {
  const { library } = await openLibrary();
  await assert.rejects(library.createFolder('   '), /can't be empty/);
  await assert.rejects(library.createFolder('x'.repeat(201)), /longer than 200/);
  const a = await library.createFolder('  Posters ');
  const b = await library.createFolder('Posters');
  await assert.rejects(library.renameFolder(a, ''), /can't be empty/);
  await assert.rejects(library.renameFolder(a, 'y'.repeat(201)), /longer than 200/);
  await library.renameFolder(a, '  Old posters  ');
  assert.deepEqual(library.list().folders.map((f) => [f.id, f.name]), [[a, 'Old posters'], [b, 'Posters']]);
});

test('folders nest; a folder can never go inside itself; deleting one moves its contents up a level', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha', { imageBytes: null });
  const clients = await library.createFolder('Clients');
  const acme = await library.createFolder('Acme', clients);
  const print = await library.createFolder('Print', acme);
  await library.moveProjectToFolder(a, print);
  assert.equal(library.list().folders.find((f) => f.id === print).parentId, acme);

  await assert.rejects(library.moveFolder(clients, print), /can't go inside itself/);
  await assert.rejects(library.moveFolder(clients, clients), /can't go inside itself/);
  await assert.rejects(library.createFolder('X', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'), /does not exist/);
  await library.moveFolder(print, clients);
  assert.equal(library.list().folders.find((f) => f.id === print).parentId, clients);

  await library.deleteFolder(clients);
  const after = library.list();
  assert.deepEqual(after.folders.map((f) => [f.name, f.parentId]), [['Acme', null], ['Print', null]], 'its folders move up to its parent (the top)');
  assert.equal(library.getProject(a).folderId, print, 'projects deeper down stay where they are');
  await library.deleteFolder(print);
  assert.equal(library.getProject(a).folderId, null, 'the project moves up to the deleted folder\'s parent');
});

test('every folder carries a pattern (holo); an older library gets it on its next launch', async () => {
  const { library } = await openLibrary();
  const id = await library.createFolder('Clients');
  assert.equal(library.list().folders[0].pattern, 'holo');
  await library.flush();
  // Simulate a prompt 06 library: folders without pattern / parentId / rank.
  for (const file of ['library.json', 'folders.json']) {
    const raw = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    raw.folders = raw.folders.map(({ id: fid, name, createdAt }) => ({ id: fid, name, createdAt }));
    await fs.writeFile(path.join(dir, file), JSON.stringify(raw));
  }
  const { library: again } = await openLibrary();
  await again.flush();
  assert.deepEqual(again.list().folders[0], { id, name: 'Clients', createdAt: again.list().folders[0].createdAt, parentId: null, pattern: 'holo', rank: null });
  for (const file of ['library.json', 'folders.json']) {
    const raw = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    assert.equal(raw.folders[0].pattern, 'holo', `${file} was rewritten with it`);
  }
});

test('custom order: ranks persist, survive a rebuild, and moving to another folder clears the rank', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha', { imageBytes: null });
  const b = await saveNew(library, 'Beta', { imageBytes: null });
  const f = await library.createFolder('Clients');
  await library.setOrder([{ kind: 'project', id: b }, { kind: 'folder', id: f }, { kind: 'project', id: a }]);
  assert.equal(library.getProject(b).rank, 0);
  assert.equal(library.list().folders[0].rank, 1);
  assert.equal(library.getProject(a).rank, 2);
  await assert.rejects(library.setOrder([{ kind: 'project', id: a }, { kind: 'project', id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }]), /not in the library/);
  assert.equal(library.getProject(a).rank, 2, 'a bad id changes nothing');

  await library.flush();
  await fs.unlink(path.join(dir, 'library.json'));
  const { library: rebuilt } = await openLibrary();
  assert.equal(rebuilt.getProject(b).rank, 0, 'from meta.json');
  assert.equal(rebuilt.list().folders[0].rank, 1, 'from folders.json');

  await rebuilt.moveProjectToFolder(a, f);
  assert.equal(rebuilt.getProject(a).rank, null, 'it arrives unplaced, at the front');
});

// ---- Rename -------------------------------------------------------------------------

test('rename: trimmed, empty and over-long refused, duplicates allowed, folder on disk unchanged', async () => {
  const { library } = await openLibrary();
  const a = await saveNew(library, 'Alpha');
  const b = await saveNew(library, 'Beta', { imageBytes: null });
  assert.equal(await library.renameProject(a, '  Poster v2  '), 'Poster v2');
  await assert.rejects(library.renameProject(a, '   '), /can't be empty/);
  await assert.rejects(library.renameProject(a, 'z'.repeat(201)), /longer than 200/);
  await assert.rejects(library.renameProject('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'X'), /no longer in the library/);
  await library.renameProject(b, 'Poster v2');
  assert.deepEqual(projectNames(library), ['Poster v2', 'Poster v2']);
  assert.deepEqual((await ls('Projects')).sort(), [a, b].sort(), 'folders keep their ids');
});

test('a rename persists across a relaunch, and later autosaves never overwrite it', async () => {
  const { library } = await openLibrary();
  const id = await saveNew(library, 'Alpha');
  await library.renameProject(id, 'Renamed');
  // An autosave whose project.json still carries the old document name.
  const { payload } = await projectPayload('Alpha', { imageBytes: null });
  await library.saveProject(id, { ...payload, savedAt: '2026-10-26T11:00:00.000Z' });
  assert.equal(library.getProject(id).name, 'Renamed');
  await library.flush();
  const { library: again } = await openLibrary();
  assert.equal(again.getProject(id).name, 'Renamed');
  assert.equal((await again.readProject(id)).name, 'Renamed', 'what the page gets to open');
});

test('ordinary autosaves never write meta.json; only real changes do', async () => {
  const written = [];
  const spyFs = { ...fs, open: (p, ...rest) => { written.push(p); return fs.open(p, ...rest); } };
  const { library } = await openLibrary({ fsImpl: spyFs });
  const id = await saveNew(library, 'Alpha');
  const metaWrites = () => written.filter((p) => p.includes(`${path.sep}.meta.json.`)).length;
  const afterCreate = metaWrites();
  assert.equal(afterCreate, 1, 'written once when the project is created');
  const { payload } = await projectPayload('Alpha', { imageBytes: null });
  for (let i = 0; i < 5; i++) await library.saveProject(id, payload);
  assert.equal(metaWrites(), afterCreate);
  await library.renameProject(id, 'Beta');
  assert.equal(metaWrites(), afterCreate + 1);
});

// ---- A rebuild loses nothing ----------------------------------------------------------

// A library with everything the index knows: two folders, projects in and out
// of them, different last-opened times, and a trashed project from a folder.
async function richLibrary() {
  const clock = fakeClock('2026-10-26T09:00:00.000Z');
  const { library } = await openLibrary({ now: clock });
  const ids = {};
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Old idea']) ids[name] = await saveNew(library, name, { imageBytes: null });
  const clients = await library.createFolder('Clients');
  const personal = await library.createFolder('Personal');
  await library.renameFolder(clients, 'Client work');
  await library.moveProjectToFolder(ids.Alpha, clients);
  await library.moveProjectToFolder(ids.Beta, clients);
  await library.moveProjectToFolder(ids.Gamma, personal);
  await library.moveProjectToFolder(ids['Old idea'], personal);
  await library.renameProject(ids.Delta, 'Delta renamed');
  for (const name of ['Gamma', 'Alpha', 'Delta', 'Beta']) { // opened in this order
    clock.advance(60_000);
    await library.markOpened(ids[name]);
  }
  clock.advance(60_000);
  await library.trashProject(ids['Old idea']);
  await library.flush();
  return { library, ids, before: library.list() };
}

const recentOrder = (list) => [...list.projects].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt)).map((p) => p.name);

test('a deleted index is rebuilt exactly: folders, names, projects in folders, last-opened order, trash', async () => {
  const { before } = await richLibrary();
  await fs.unlink(path.join(dir, 'library.json'));
  const { library: rebuilt, result } = await openLibrary();
  assert.equal(result.indexStatus, 'missing');
  const after = rebuilt.list();
  const byId = (list) => Object.fromEntries(list.map((p) => [p.id, p]));
  assert.deepEqual(after.folders, before.folders, 'same folders, names and order');
  assert.deepEqual(byId(after.projects), byId(before.projects), 'every project entry identical');
  assert.deepEqual(byId(after.trash), byId(before.trash), 'trash identical');
  assert.deepEqual(recentOrder(after), ['Beta', 'Delta renamed', 'Alpha', 'Gamma']);
});

test('a corrupt index is rebuilt exactly too', async () => {
  const { before } = await richLibrary();
  await fs.writeFile(path.join(dir, 'library.json'), '{ "projects": [ nope');
  const { library: rebuilt, result } = await openLibrary();
  assert.equal(result.indexStatus, 'corrupt');
  const after = rebuilt.list();
  assert.deepEqual(after.folders, before.folders);
  assert.deepEqual([...after.projects].sort((a, b) => a.id.localeCompare(b.id)), [...before.projects].sort((a, b) => a.id.localeCompare(b.id)));
  assert.deepEqual(after.trash, before.trash);
});

test('a project whose folder no longer exists lands at the top level', async () => {
  const { ids } = await richLibrary();
  // Index and folder list both lost: the projects still remember their folder ids.
  await fs.unlink(path.join(dir, 'library.json'));
  await fs.unlink(path.join(dir, 'folders.json'));
  const { library: rebuilt } = await openLibrary();
  const list = rebuilt.list();
  assert.deepEqual(list.folders, []);
  assert.ok(list.projects.every((p) => p.folderId === null));
  assert.equal(rebuilt.getProject(ids.Alpha).name, 'Alpha', 'everything else still comes back');
  assert.equal(list.trash[0].name, 'Old idea');
});

test('deleting a folder updates the recovery copies of the projects that were in it', async () => {
  const { library, ids, before } = await richLibrary();
  const clients = before.folders.find((f) => f.name === 'Client work').id;
  await library.deleteFolder(clients);
  await library.flush();
  await fs.unlink(path.join(dir, 'library.json'));
  const { library: rebuilt } = await openLibrary();
  assert.deepEqual(rebuilt.list().folders.map((f) => f.name), ['Personal']);
  assert.equal(rebuilt.getProject(ids.Alpha).folderId, null);
});

test('a library from before the recovery copies gets them on its next launch', async () => {
  const { library, ids } = await richLibrary();
  await library.flush();
  // Simulate a Revisions 02 library: no folders.json, no meta.json anywhere.
  await fs.unlink(path.join(dir, 'folders.json'));
  for (const [where, id] of [...Object.values(ids).map((id) => ['Projects', id])]) {
    await fs.rm(path.join(dir, where, id, 'meta.json'), { force: true });
  }
  await fs.rm(path.join(dir, 'Trash', ids['Old idea'], 'meta.json'), { force: true });
  const { library: upgraded } = await openLibrary(); // index fine: it backfills
  const before = upgraded.list();
  await upgraded.flush();
  assert.ok((await ls()).includes('folders.json'));
  assert.ok((await ls('Projects', ids.Alpha)).includes('meta.json'));
  assert.ok((await ls('Trash', ids['Old idea'])).includes('meta.json'));
  await fs.unlink(path.join(dir, 'library.json'));
  const { library: rebuilt } = await openLibrary();
  assert.deepEqual(rebuilt.list().folders, before.folders);
  assert.equal(rebuilt.getProject(ids.Alpha).folderId, before.projects.find((p) => p.id === ids.Alpha).folderId);
});

test('a broken meta.json only means less is recovered; project.json still lists the project', async () => {
  const { ids } = await richLibrary();
  await fs.writeFile(path.join(dir, 'Projects', ids.Alpha, 'meta.json'), '{ garbage');
  await fs.unlink(path.join(dir, 'library.json'));
  const { library: rebuilt, result } = await openLibrary();
  assert.deepEqual(result.damaged, []);
  const alpha = rebuilt.getProject(ids.Alpha);
  assert.equal(alpha.name, 'Alpha');
  assert.equal(alpha.folderId, null);
});

// ---- Launcher summary (prompt 06) ----------------------------------------------

// A project whose first page has, in order: a rectangle, a 1080x1350 frame, a 1920x1080 frame.
async function posterPayload(name = 'Poster', { pages = 1 } = {}) {
  const session = createSession(createDocument({ name }));
  const pageId = session.document.pages[0].id;
  session.addNode(pageId, createNode('rectangle', { name: 'Box' }));
  session.addNode(pageId, createNode('frame', { name: 'Poster', width: 1080, height: 1350 }));
  session.addNode(pageId, createNode('frame', { name: 'Slide', width: 1920, height: 1080 }));
  for (let i = 1; i < pages; i++) session.addPage(createPage({ name: `Page ${i + 1}` }));
  const { text } = serializeProject(session, { appVersion: '0.1.0', savedAt: SAVED_AT });
  return { session, payload: { name, savedAt: SAVED_AT, content: text, images: {} } };
}

test('the index keeps a summary for tiles: page count and the first top-level frame', async () => {
  const { library } = await openLibrary();
  const { session, payload } = await posterPayload('Poster', { pages: 2 });
  const id = await library.saveProject(null, payload);
  assert.equal(library.getProject(id).pageCount, 2);
  assert.deepEqual(library.getProject(id).frame, { width: 1080, height: 1350 }, 'the first frame, not the rectangle before it');

  // Every save keeps it current.
  const frameId = session.document.pages[0].children[1].id;
  session.updateNode(frameId, { width: 1080, height: 1080 });
  const { text } = serializeProject(session, { appVersion: '0.1.0', savedAt: SAVED_AT });
  await library.saveProject(id, { ...payload, content: text });
  assert.deepEqual(library.getProject(id).frame, { width: 1080, height: 1080 });

  // A design with no frames: no frame (the tile shows a neutral square).
  const plain = await saveNew(library, 'Plain', { imageBytes: null });
  assert.equal(library.getProject(plain).frame, null);
  assert.equal(library.getProject(plain).pageCount, 1);
});

test('summarizeDocument ignores anything that is not a usable frame', () => {
  const { summarizeDocument } = libraryModule;
  assert.deepEqual(summarizeDocument(undefined), { pageCount: null, frame: null });
  assert.deepEqual(summarizeDocument({ pages: [] }), { pageCount: null, frame: null });
  assert.deepEqual(summarizeDocument({ pages: [{ children: [{ type: 'frame', width: 0, height: 10 }] }] }), { pageCount: 1, frame: null });
  assert.deepEqual(summarizeDocument({ pages: [{ children: [{ type: 'group' }, { type: 'frame', width: 40, height: 10 }] }, {}] }), {
    pageCount: 2, frame: { width: 40, height: 10 },
  });
});

test('the summary survives a rebuild, and an index from before it gets one on load', async () => {
  const { library } = await openLibrary();
  const id = await library.saveProject(null, (await posterPayload()).payload);
  await library.flush();
  // An older index: no summary fields at all.
  const indexPath = path.join(dir, 'library.json');
  const index = JSON.parse(await fs.readFile(indexPath, 'utf8'));
  for (const p of index.projects) { delete p.pageCount; delete p.frame; }
  await fs.writeFile(indexPath, JSON.stringify(index));
  const { library: reopened } = await openLibrary();
  assert.deepEqual(reopened.getProject(id).frame, { width: 1080, height: 1350 });
  assert.equal(reopened.getProject(id).pageCount, 1);

  await reopened.flush();
  await fs.unlink(indexPath);
  const { library: rebuilt } = await openLibrary();
  assert.deepEqual(rebuilt.getProject(id).frame, { width: 1080, height: 1350 });
});

test('a new project can be created straight into a folder (New inside a folder view)', async () => {
  const { library } = await openLibrary();
  const folderId = await library.createFolder('Clients');
  const { payload } = await projectPayload('Logo', { imageBytes: null });
  const id = await library.saveProject(null, { ...payload, folderId });
  assert.equal(library.getProject(id).folderId, folderId);
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'Projects', id, 'meta.json'), 'utf8'));
  assert.equal(meta.folderId, folderId, 'the recovery copy knows too');
  // A folder that doesn't exist (deleted meanwhile): top level.
  const other = await library.saveProject(null, { ...payload, folderId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' });
  assert.equal(library.getProject(other).folderId, null);
});
