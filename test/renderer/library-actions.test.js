// The launcher's library actions (select mode and the right-click menu),
// wired to a REAL library in a temp folder through a stand-in for
// window.acetate, like document-controller.test.js.

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import libraryModule from '../../src/main/library.js';
import { LibraryActions } from '../../src/renderer/scripts/launcher/library-actions.js';
import { createDocument, createNode, createSession, serializeProject } from '../../src/core/index.js';
import { makeTempDir, removeDir } from '../main/helpers.js';

const { Library } = libraryModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const wrap = async (task) => {
  try { return { ok: true, ...(await task()) }; } catch (err) { return { ok: false, error: err.message }; }
};

async function setup() {
  const library = new Library({ dir, moveOptions: { retries: 1, retryDelayMs: 1 } });
  await library.load();
  const log = { dialogs: [], confirms: [] };
  const control = { openId: null, confirmAnswer: true };
  const api = {
    library: {
      list: async () => library.list(),
      createFolder: (name, parentId = null) => wrap(async () => ({ id: await library.createFolder(name, parentId) })),
      renameFolder: (id, name) => wrap(() => library.renameFolder(id, name)),
      deleteFolder: (id) => wrap(() => library.deleteFolder(id)),
      moveToFolder: (projectId, folderId) => wrap(() => library.moveProjectToFolder(projectId, folderId)),
      moveFolder: (id, parentId) => wrap(() => library.moveFolder(id, parentId)),
      setOrder: (items) => wrap(() => library.setOrder(items)),
      trash: (id) => wrap(async () => {
        if (id === control.openId) throw new Error("A project that's open can't be moved to the trash.");
        await library.trashProject(id);
      }),
      restore: (id) => wrap(() => library.restoreProject(id)),
    },
    dialogs: {
      showError: async (options) => { log.dialogs.push({ kind: 'error', ...options }); },
      showMessage: async (options) => { log.dialogs.push({ kind: 'message', ...options }); },
    },
  };
  const controller = { isProjectOpen: (id) => id === control.openId };
  const confirm = async (options) => { log.confirms.push(options); return control.confirmAnswer; };
  const actions = new LibraryActions({ api, controller, confirm });

  const ids = {};
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
    const session = createSession(createDocument({ name }));
    session.addNode(session.document.pages[0].id, createNode('rectangle'));
    const savedAt = new Date().toISOString();
    const { text } = serializeProject(session, { appVersion: '0.1.0', savedAt });
    ids[name] = await library.saveProject(null, { name, savedAt, content: text, images: {} });
  }
  return { library, actions, control, log, ids };
}

const p = (id) => ({ kind: 'project', id });
const folderOf = (library, id) => library.getProject(id)?.folderId ?? null;
const trashNames = (library) => library.list().trash.map((x) => x.name).sort();

test('group three projects into a new folder, then move one out', async () => {
  const { library, actions, ids } = await setup();
  const folderId = await actions.groupIntoFolder([p(ids.Alpha), p(ids.Beta), p(ids.Gamma)], '  Client work  ');
  assert.ok(folderId);
  assert.deepEqual(library.list().folders.map((f) => f.name), ['Client work'], 'name trimmed');
  for (const name of ['Alpha', 'Beta', 'Gamma']) assert.equal(folderOf(library, ids[name]), folderId);
  assert.equal(folderOf(library, ids.Delta), null);

  assert.equal(await actions.moveToFolder([p(ids.Beta)], null), true);
  assert.equal(folderOf(library, ids.Beta), null);
  assert.equal(folderOf(library, ids.Alpha), folderId);
});

test('group into folder refuses a blank name and creates nothing', async () => {
  const { library, actions, log, ids } = await setup();
  assert.equal(await actions.groupIntoFolder([p(ids.Alpha)], '   '), null);
  assert.match(log.dialogs.at(-1).message, /Folder name can't be empty/);
  assert.deepEqual(library.list().folders, []);
  assert.equal(folderOf(library, ids.Alpha), null);
});

test('move into an existing folder; folder rename rules', async () => {
  const { library, actions, log, ids } = await setup();
  const folderId = await actions.createFolder('Personal');
  assert.equal(await actions.moveToFolder([p(ids.Delta), p(ids.Gamma)], folderId), true);
  assert.equal(folderOf(library, ids.Delta), folderId);
  assert.equal(await actions.renameFolder(folderId, 'x'.repeat(201)), false);
  assert.match(log.dialogs.at(-1).message, /longer than 200/);
  assert.equal(await actions.renameFolder(folderId, ' Mine '), true);
  assert.equal(library.list().folders[0].name, 'Mine');
});

test('delete moves projects to the trash, and restore brings them back', async () => {
  const { library, actions, log, ids } = await setup();
  assert.equal(await actions.deleteItems([{ kind: 'project', id: ids.Alpha, name: 'Alpha' }, { kind: 'project', id: ids.Beta, name: 'Beta' }]), true);
  assert.deepEqual(trashNames(library), ['Alpha', 'Beta']);
  assert.deepEqual(log.confirms, [], 'projects go to the trash without asking (they can come back)');
  assert.equal(await actions.restore([ids.Alpha]), true);
  assert.equal(library.hasProject(ids.Alpha), true);
  assert.deepEqual(trashNames(library), ['Beta']);
});

test('deleting a folder with projects asks first, then trashes them and removes the folder', async () => {
  const { library, actions, control, log, ids } = await setup();
  const folderId = await actions.groupIntoFolder([p(ids.Alpha), p(ids.Beta)], 'Clients');
  const folder = { kind: 'folder', id: folderId, name: 'Clients' };

  control.confirmAnswer = false;
  assert.equal(await actions.deleteItems([folder]), false);
  assert.match(log.confirms[0].title, /Delete "Clients"\?/);
  assert.match(log.confirms[0].message, /2 projects inside will move to the trash/);
  assert.equal(library.list().folders.length, 1, 'cancelled: nothing changed');
  assert.deepEqual(trashNames(library), []);

  control.confirmAnswer = true;
  assert.equal(await actions.deleteItems([folder]), true);
  assert.deepEqual(library.list().folders, []);
  assert.deepEqual(trashNames(library), ['Alpha', 'Beta']);
  // Their folder is gone, so restoring puts them at the top level.
  await actions.restore([ids.Alpha]);
  assert.equal(folderOf(library, ids.Alpha), null);
});

test('an empty folder is deleted without asking', async () => {
  const { library, actions, log } = await setup();
  const folderId = await actions.createFolder('Empty');
  assert.equal(await actions.deleteItems([{ kind: 'folder', id: folderId, name: 'Empty' }]), true);
  assert.deepEqual(log.confirms, []);
  assert.deepEqual(library.list().folders, []);
});

test('the open project is never deleted: nothing is, and it says to close it first', async () => {
  const { library, actions, control, log, ids } = await setup();
  const folderId = await actions.groupIntoFolder([p(ids.Alpha), p(ids.Beta)], 'Clients');
  control.openId = ids.Beta;
  assert.equal(await actions.deleteItems([{ kind: 'project', id: ids.Gamma, name: 'Gamma' }, { kind: 'folder', id: folderId, name: 'Clients' }]), false);
  assert.match(log.dialogs.at(-1).title, /"Beta" is open/);
  assert.match(log.dialogs.at(-1).message, /Close it first/);
  assert.deepEqual(trashNames(library), [], 'not even the others');
  assert.equal(library.list().folders.length, 1);
});

test('folders nest: a folder moves into another, and deleting the outer one trashes everything inside, inside-out', async () => {
  const { library, actions, log, ids } = await setup();
  const clients = await actions.groupIntoFolder([p(ids.Alpha)], 'Clients');
  const acme = await actions.groupIntoFolder([p(ids.Beta)], 'Acme');
  assert.equal(await actions.moveToFolder([{ kind: 'folder', id: acme }], clients), true);
  assert.equal(library.list().folders.find((f) => f.id === acme).parentId, clients);
  const print = await actions.createFolder('Print', acme);
  await actions.moveToFolder([p(ids.Gamma)], print);

  // A folder can't go inside itself.
  assert.equal(await actions.moveToFolder([{ kind: 'folder', id: clients }], print), false);
  assert.match(log.dialogs.at(-1).message, /can't go inside itself/);

  assert.equal(await actions.deleteItems([{ kind: 'folder', id: clients, name: 'Clients' }]), true);
  assert.match(log.confirms.at(-1).message, /3 projects inside will move to the trash/);
  assert.deepEqual(library.list().folders, [], 'all three folders are gone');
  assert.deepEqual(trashNames(library), ['Alpha', 'Beta', 'Gamma']);
  assert.equal(folderOf(library, ids.Delta), null, 'the loose project is untouched');
});

test('group a folder and a project into a new folder inside the current one', async () => {
  const { library, actions, ids } = await setup();
  const outer = await actions.createFolder('Outer');
  const inner = await actions.createFolder('Inner', outer);
  await actions.moveToFolder([p(ids.Alpha)], outer);
  const group = await actions.groupIntoFolder([{ kind: 'folder', id: inner }, p(ids.Alpha)], 'Group', outer);
  const folders = library.list().folders;
  assert.equal(folders.find((f) => f.id === group).parentId, outer);
  assert.equal(folders.find((f) => f.id === inner).parentId, group);
  assert.equal(folderOf(library, ids.Alpha), group);
});

test('custom order is saved for the items given', async () => {
  const { library, actions, ids } = await setup();
  assert.equal(await actions.setOrder([p(ids.Delta), p(ids.Alpha)]), true);
  assert.equal(library.getProject(ids.Delta).rank, 0);
  assert.equal(library.getProject(ids.Alpha).rank, 1);
});
