// The DocumentController wired to a REAL library in a temp folder, through a
// stand-in for window.acetate that calls the main-process modules directly
// (like the preload/IPC do). Dialogs are scripted.

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import libraryModule from '../../src/main/library.js';
import { DocumentController } from '../../src/renderer/scripts/document-controller.js';
import {
  createDocument, createNode, createAsset, createSession, serializeDocument, parseDocumentFile, parseProjectFile,
} from '../../src/core/index.js';
import { makeTempDir, removeDir } from '../main/helpers.js';

const { Library } = libraryModule;

let dir;
beforeEach(async () => {
  dir = await makeTempDir();
  // Autosave timers never fire on their own here; tests flush explicitly.
  mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.document = { title: '' }; // the controller sets the window title
});
afterEach(async () => {
  mock.timers.reset();
  delete globalThis.document;
  await removeDir(dir);
});

async function setup({ openNew = true } = {}) {
  const library = new Library({ dir });
  await library.load();
  const control = {
    failSaves: false,
    failSnapshots: false,
    saveFailedChoices: [], // answers for the "Couldn't save" dialog
    nextImport: { canceled: true },
  };
  const log = { dialogs: [], closed: 0, reloads: 0, snapshots: [], discards: 0, releases: 0, exported: {}, states: [] };
  const api = {
    version: '0.1.0',
    library: {
      open: async (id) => {
        try { return { ok: true, ...(await library.readProject(id)) }; } catch (err) { return { ok: false, error: err.message }; }
      },
      save: async (id, payload) => {
        if (control.failSaves) return { ok: false, error: 'The drive is full.' };
        try { return { ok: true, id: await library.saveProject(id, payload) }; } catch (err) { return { ok: false, error: err.message }; }
      },
      setAside: async (id) => { await library.setAside(id); return { ok: true }; },
      rename: async (id, name) => {
        try { return { ok: true, name: await library.renameProject(id, name) }; } catch (err) { return { ok: false, error: err.message }; }
      },
    },
    // (library.save also takes folderId: the stand-in passes the payload straight through.)
    files: {
      import: async () => control.nextImport,
      chooseExportPath: async (name) => ({ ok: true, token: 'export-token', fileName: `${name}.acet` }),
      write: async (token, content) => { log.exported[token] = content; return { ok: true }; },
    },
    recovery: {
      write: async (content, projectId, name) => {
        log.snapshots.push({ projectId, name });
        return { ok: !control.failSnapshots };
      },
      discard: async () => { log.discards++; },
      release: async () => { log.releases++; },
      adopt: async () => {},
    },
    dialogs: {
      saveFailed: async (options) => {
        log.dialogs.push({ kind: 'saveFailed', ...options });
        return control.saveFailedChoices.shift() ?? 'cancel';
      },
      showMessage: async (options) => { log.dialogs.push({ kind: 'message', ...options }); },
      showError: async (options) => { log.dialogs.push({ kind: 'error', ...options }); },
    },
    window: {
      setDocumentState: (state) => log.states.push(state),
      close: () => { log.closed++; },
      reload: () => { log.reloads++; },
    },
  };
  const controller = new DocumentController(api);
  // Most tests start where File → New leaves you: an open, untitled project.
  if (openNew) await controller.newProject();
  return { library, controller, control, log };
}

const addShape = (controller, name = 'Box') => {
  const { session } = controller;
  session.addNode(session.document.pages[0].id, createNode('rectangle', { name }));
};

async function readFromLibrary(library, id) {
  const read = await library.readProject(id);
  return (await parseProjectFile(read.content, read.images)).document;
}

async function acetFile(name = 'Poster') {
  const session = createSession(createDocument({ name }));
  const pageId = session.document.pages[0].id;
  const { hash, asset } = await createAsset(new Uint8Array([7, 7, 7]), 'image/png');
  session.addAsset(hash, asset);
  session.addNode(pageId, createNode('image', { name: 'Photo', assetHash: hash }));
  return serializeDocument(session.document, { appVersion: '0.1.0', savedAt: '2026-10-26T09:00:00.000Z' });
}

// ---- New / first save ---------------------------------------------------------

test('a new project only reaches the library once something changes', async () => {
  const { library, controller } = await setup();
  assert.equal(controller.projectId, null);
  await controller.saveNow(); // nothing to save
  assert.deepEqual(library.list().projects, []);
  assert.equal(globalThis.document.title, 'Acetate — Untitled');

  addShape(controller);
  assert.equal(globalThis.document.title, '• Acetate — Untitled', 'a save is pending');
  await controller.saveNow();
  assert.equal(globalThis.document.title, 'Acetate — Untitled');
  assert.equal(library.list().projects.length, 1);
  const doc = await readFromLibrary(library, controller.projectId);
  assert.equal(doc.pages[0].children[0].name, 'Box');
});

// ---- Import -------------------------------------------------------------------

test('import copies the .acet into the library as a new project; importing twice makes two', async () => {
  const { library, controller, control } = await setup();
  const content = await acetFile();
  control.nextImport = { ok: true, fileName: 'Poster.acet', content };
  await controller.importFile();
  const first = controller.projectId;
  assert.ok(first, 'created right away');
  await controller.importFile();
  const second = controller.projectId;
  assert.notEqual(first, second);
  assert.deepEqual(library.list().projects.map((p) => p.name), ['Poster', 'Poster']);
  const a = await readFromLibrary(library, first);
  const b = await readFromLibrary(library, second);
  assert.notEqual(a.id, b.id, 'separate documents');
  assert.equal(a.pages[0].children[0].name, 'Photo');
  assert.equal(Object.keys(a.assets).length, 1, 'the embedded image became an image file');
});

test('import from the launcher adds the project in the folder shown, without opening it', async () => {
  const { library, controller, control } = await setup({ openNew: false });
  const folderId = await library.createFolder('Clients');
  const events = [];
  controller.onActivity((event) => events.push(`${event.kind}:${event.phase}${event.phase === 'end' ? `:${event.ok}` : ''}`));
  control.nextImport = { ok: true, fileName: 'Poster.acet', content: await acetFile() };
  const id = await controller.importFile({ open: false, folderId });
  assert.ok(id);
  assert.equal(controller.isOpen, false, 'not opened');
  assert.equal(controller.view, 'launcher');
  assert.equal(library.getProject(id).folderId, folderId);
  assert.equal(library.getProject(id).name, 'Poster');
  assert.equal(Object.keys((await readFromLibrary(library, id)).assets).length, 1, 'with its image');
  assert.deepEqual(events, ['import:start', 'import:end:true']);
});

test('dropped .acet files are imported together; a bad one is reported and the rest still land', async () => {
  const { library, controller, log } = await setup({ openNew: false });
  const events = [];
  controller.onActivity((event) => events.push(`${event.kind}:${event.phase}`));
  const ids = await controller.importFiles([
    { fileName: 'One.acet', content: await acetFile('One') },
    { fileName: 'Broken.acet', content: '{ nope' },
    { fileName: 'Two.acet', content: await acetFile('Two') },
  ]);
  assert.equal(ids.length, 2);
  assert.deepEqual(library.list().projects.map((p) => p.name).sort(), ['One', 'Two']);
  assert.match(log.dialogs.at(-1).title, /Broken\.acet/);
  assert.deepEqual(events, ['import:start', 'import:end'], 'one piece of work, start to end');
});

test('export tells activity listeners when it starts and ends', async () => {
  const { controller, log } = await setup();
  addShape(controller);
  const events = [];
  controller.onActivity((event) => events.push(event));
  await controller.exportFile();
  assert.ok(log.exported['export-token']);
  assert.deepEqual(events.map((e) => `${e.kind}:${e.phase}`), ['export:start', 'export:end']);
  assert.equal(events[1].ok, true);
});

test('importing a bad file shows the reason and leaves the open project alone', async () => {
  const { library, controller, control, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  const before = controller.projectId;
  const newer = JSON.parse(await acetFile());
  newer.formatVersion = 99;
  for (const [content, pattern] of [
    ['{ not json', /damaged/],
    [JSON.stringify({ format: 'figma' }), /isn't an Acetate file/],
    [JSON.stringify(newer), /newer version/],
  ]) {
    control.nextImport = { ok: true, fileName: 'Bad.acet', content };
    await controller.importFile();
    assert.match(log.dialogs.at(-1).message, pattern);
    assert.equal(controller.projectId, before);
  }
  assert.equal(library.list().projects.length, 1, 'nothing was added');
});

test('an .acet from the command line / a second launch is imported the same way', async () => {
  const { library, controller } = await setup();
  await controller.importFromSystem({ ok: true, fileName: 'Shared.acet', content: await acetFile('Ignored') });
  assert.deepEqual(library.list().projects.map((p) => p.name), ['Shared'], 'named after the file');
});

// ---- Switching projects --------------------------------------------------------

test('opening another project saves the current one first', async () => {
  const { library, controller } = await setup();
  addShape(controller, 'First');
  await controller.saveNow();
  const a = controller.projectId;
  await controller.newProject();
  addShape(controller, 'Second');
  await controller.saveNow();
  const b = controller.projectId;

  await controller.openProject(a);
  addShape(controller, 'Added to A'); // pending, not saved yet
  await controller.openProject(b); // flushes A before switching
  assert.equal(controller.projectId, b);
  const docA = await readFromLibrary(library, a);
  assert.deepEqual(docA.pages[0].children.map((n) => n.name), ['First', 'Added to A']);
});

test('a damaged project is set aside when opened, and reported', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  const id = controller.projectId;
  await controller.newProject();
  await fs.writeFile(path.join(dir, 'Projects', id, 'project.json'), '{ broken');
  await controller.openProject(id);
  assert.equal(controller.projectId, null, 'still on the new project');
  assert.equal(library.hasProject(id), false);
  assert.match(log.dialogs.at(-1).detail, /Damaged folder/);
});

// ---- Duplicate ------------------------------------------------------------------

test('Duplicate makes a copy in the library and opens it; the original is untouched', async () => {
  const { library, controller } = await setup();
  await controller.importFromSystem({ ok: true, fileName: 'Poster.acet', content: await acetFile() });
  const original = controller.projectId;
  await controller.duplicate();
  const copy = controller.projectId;
  assert.notEqual(copy, original);
  assert.deepEqual(library.list().projects.map((p) => p.name).sort(), ['Poster', 'Poster copy']);
  addShape(controller, 'Only in the copy');
  await controller.saveNow();
  const docOriginal = await readFromLibrary(library, original);
  const docCopy = await readFromLibrary(library, copy);
  assert.equal(docOriginal.pages[0].children.length, 1);
  assert.equal(docCopy.pages[0].children.length, 2);
  assert.equal(Object.keys(docCopy.assets).length, 1, 'the copy has its own image files');
  assert.equal(controller.session.canUndo, true);
});

// ---- Export ----------------------------------------------------------------------

test('Export writes one self-contained .acet that imports back as the same design', async () => {
  const { controller, log } = await setup();
  await controller.importFromSystem({ ok: true, fileName: 'Poster.acet', content: await acetFile() });
  addShape(controller);
  await controller.exportFile();
  const { document } = await parseDocumentFile(log.exported['export-token']);
  assert.deepEqual(document.pages, controller.session.document.pages);
  assert.equal(Object.keys(document.assets).length, 1, 'image embedded');
});

// ---- Rename --------------------------------------------------------------------------

test('rename: no undo step, not an edit, title and library update at once', async () => {
  const { library, controller } = await setup();
  addShape(controller);
  await controller.saveNow();
  const id = controller.projectId;
  const undoCount = controller.session.undoCount;
  assert.equal(await controller.renameProject('  Spring poster  '), true);
  assert.equal(globalThis.document.title, 'Acetate — Spring poster');
  assert.equal(controller.session.document.name, 'Spring poster');
  assert.equal(controller.session.undoCount, undoCount, 'not an undo step');
  assert.equal(controller.session.isDirty, false, 'not an edit to the design');
  assert.equal(controller.saveStatus, 'saved');
  assert.equal(library.getProject(id).name, 'Spring poster');
  controller.undo();
  assert.equal(controller.session.document.name, 'Spring poster', 'undo leaves the name alone');
});

test('a refused name shows why and changes nothing', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  assert.equal(await controller.renameProject('   '), false);
  assert.match(log.dialogs.at(-1).message, /can't be empty/);
  assert.equal(library.getProject(controller.projectId).name, 'Untitled');
  assert.equal(globalThis.document.title, 'Acetate — Untitled');
});

test('Export and Duplicate use the current name; reopening shows it', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  const id = controller.projectId;
  await controller.renameProject('Spring poster');
  await controller.exportFile();
  assert.equal((await parseDocumentFile(log.exported['export-token'])).document.name, 'Spring poster');
  await controller.duplicate();
  assert.equal(library.getProject(controller.projectId).name, 'Spring poster copy');
  await controller.openProject(id);
  assert.equal(globalThis.document.title, 'Acetate — Spring poster');
});

test('renaming a project that is not in the library yet: it is created with that name', async () => {
  const { library, controller } = await setup();
  await controller.renameProject('Fresh idea');
  assert.deepEqual(library.list().projects, [], 'still not created: a rename is not an edit');
  assert.equal(globalThis.document.title, 'Acetate — Fresh idea');
  addShape(controller);
  await controller.saveNow();
  assert.equal(library.getProject(controller.projectId).name, 'Fresh idea');
});

// ---- Launcher (prompt 06) ------------------------------------------------------------

test('with nothing open the window shows the launcher; nothing reaches the library', async () => {
  const { library, controller, log } = await setup({ openNew: false });
  assert.equal(controller.view, 'launcher');
  assert.equal(controller.isOpen, false);
  assert.equal(globalThis.document.title, 'Acetate — Home');
  assert.equal(log.states.at(-1).projectOpen, false);
  assert.equal(log.states.at(-1).view, 'launcher');
  await controller.closeProject(); // nothing to close
  assert.deepEqual(library.list().projects, []);
});

test('Home keeps the project open behind the launcher; undo waits for the project view', async () => {
  const { controller, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  const id = controller.projectId;
  controller.goHome();
  assert.equal(controller.view, 'launcher');
  assert.equal(controller.isOpen, true);
  assert.equal(controller.isProjectOpen(id), true);
  assert.equal(globalThis.document.title, 'Acetate — Home');
  assert.equal(log.states.at(-1).canUndo, false, 'Undo is greyed out on the launcher');
  assert.equal(log.states.at(-1).projectId, id, 'still open: main keeps it out of the trash');
  controller.undo();
  assert.equal(controller.session.document.pages[0].children.length, 1, 'undo did nothing on the launcher');

  await controller.openProject(id); // opening it again just shows it
  assert.equal(controller.view, 'project');
  assert.equal(controller.session.canUndo, true, 'same session, history intact');
});

test('Close Project saves, closes and shows the launcher', async () => {
  const { library, controller, log } = await setup();
  addShape(controller); // pending
  const states = log.states.length;
  await controller.closeProject();
  assert.equal(controller.view, 'launcher');
  assert.equal(controller.isOpen, false);
  assert.equal(library.list().projects.length, 1, 'saved before closing');
  assert.equal(log.states.at(-1).projectId, null);
  assert.ok(log.states.length > states);
});

test('New inside a folder view creates the project in that folder on its first change', async () => {
  const { library, controller } = await setup({ openNew: false });
  const folderId = await library.createFolder('Clients');
  await controller.newProject({ folderId });
  assert.equal(controller.view, 'project');
  addShape(controller);
  await controller.saveNow();
  assert.equal(library.getProject(controller.projectId).folderId, folderId);
});

test('renaming from the launcher: the open project hears it, others change in the library only', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  const open = controller.projectId;
  await controller.newProject();
  addShape(controller);
  await controller.saveNow();
  const other = controller.projectId;
  await controller.openProject(open);
  controller.goHome();

  assert.equal(await controller.renameLibraryProject(open, 'Poster'), true);
  assert.equal(controller.session.document.name, 'Poster', 'the open session is renamed too');
  assert.equal(library.getProject(open).name, 'Poster');
  assert.equal(await controller.renameLibraryProject(other, ' Flyer '), true);
  assert.equal(library.getProject(other).name, 'Flyer');
  assert.equal(controller.session.document.name, 'Poster');
  assert.equal(await controller.renameLibraryProject(other, ''), false);
  assert.match(log.dialogs.at(-1).message, /can't be empty/);
  assert.equal(library.getProject(other).name, 'Flyer');
});

test('Duplicate from the launcher copies a project that is not open, into the same folder, without opening it', async () => {
  const { library, controller } = await setup();
  await controller.importFromSystem({ ok: true, fileName: 'Poster.acet', content: await acetFile() });
  const original = controller.projectId;
  const folderId = await library.createFolder('Clients');
  await library.moveProjectToFolder(original, folderId);
  await controller.closeProject();

  const copy = await controller.duplicateLibraryProject(original, { folderId });
  assert.ok(copy);
  assert.equal(controller.isOpen, false, 'not opened');
  assert.equal(library.getProject(copy).name, 'Poster copy');
  assert.equal(library.getProject(copy).folderId, folderId);
  const a = await readFromLibrary(library, original);
  const b = await readFromLibrary(library, copy);
  assert.notEqual(a.id, b.id, 'a separate document');
  assert.deepEqual(b.pages, a.pages);
  assert.equal(Object.keys(b.assets).length, 1, 'images copied');
});

test('Duplicate of the open project copies its latest state', async () => {
  const { library, controller } = await setup();
  addShape(controller, 'Saved');
  await controller.saveNow();
  addShape(controller, 'Pending'); // not saved yet
  const copy = await controller.duplicateLibraryProject(controller.projectId);
  const doc = await readFromLibrary(library, copy);
  assert.deepEqual(doc.pages[0].children.map((n) => n.name), ['Saved', 'Pending']);
  assert.notEqual(controller.projectId, copy, 'the original stays open');
});

test('Export from the launcher writes a project that is not open', async () => {
  const { controller, log } = await setup();
  await controller.importFromSystem({ ok: true, fileName: 'Poster.acet', content: await acetFile() });
  const id = controller.projectId;
  await controller.closeProject();
  await controller.exportLibraryProject(id);
  const { document } = await parseDocumentFile(log.exported['export-token']);
  assert.equal(document.name, 'Poster');
  assert.equal(document.pages[0].children[0].name, 'Photo');
});

// ---- Closing / reloading -----------------------------------------------------------

test('closing saves pending work first, without asking', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.requestClose();
  assert.equal(log.closed, 1);
  assert.deepEqual(log.dialogs, [], 'no "Save changes?" prompt');
  assert.equal(library.list().projects.length, 1);
});

test('reloading saves first, then reloads', async () => {
  const { library, controller, log } = await setup();
  addShape(controller);
  await controller.requestReload();
  assert.equal(log.reloads, 1);
  assert.equal(library.list().projects.length, 1);
});

test('if saving fails on close: Try Again, then Close Anyway keeps the work as a recovery snapshot', async () => {
  const { controller, control, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  control.failSaves = true;
  addShape(controller, 'Unsaved');
  control.saveFailedChoices = ['retry', 'proceed'];
  await controller.requestClose();
  const asked = log.dialogs.filter((d) => d.kind === 'saveFailed');
  assert.equal(asked.length, 2, 'asked again after Try Again failed');
  assert.equal(asked[0].action, 'close');
  assert.equal(asked[0].kept, true);
  assert.equal(log.closed, 1);
  assert.ok(log.snapshots.length >= 1, 'snapshot written');
  assert.equal(log.snapshots.at(-1).projectId, controller.projectId);
  assert.equal(log.releases, 1, 'kept for the next launch');
  assert.equal(log.discards, 0);
});

test('if saving fails on close and the user cancels, the window stays open', async () => {
  const { controller, control, log } = await setup();
  control.failSaves = true;
  addShape(controller);
  control.saveFailedChoices = ['cancel'];
  await controller.requestClose();
  assert.equal(log.closed, 0);
  assert.equal(controller.session.isDirty, true, 'the work is still in memory');
});

test('the dialog says when the work could not be kept as recovery data either', async () => {
  const { controller, control, log } = await setup();
  control.failSaves = true;
  control.failSnapshots = true;
  addShape(controller);
  control.saveFailedChoices = ['cancel'];
  await controller.requestClose();
  assert.equal(log.dialogs.find((d) => d.kind === 'saveFailed').kept, false);
});

// ---- Save failures while working --------------------------------------------------

test('an autosave failure in the background gets exactly one notice, however many retries fail', async () => {
  const { controller, control, log } = await setup();
  control.failSaves = true;
  addShape(controller);
  mock.timers.tick(1000); // the autosave fires
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  mock.timers.tick(2000); // first retry
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  mock.timers.tick(5000); // second retry
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  const notices = log.dialogs.filter((d) => d.kind === 'message');
  assert.equal(notices.length, 1);
  assert.match(notices[0].title, /Couldn't save "Untitled"/);
  assert.match(notices[0].detail, /keep trying/);
  assert.equal(log.snapshots.length, 3, 'a fresh snapshot after each failed attempt');
});

test('a save failure shows one notice, the title says "not saved", and the snapshot goes once it works', async () => {
  const { library, controller, control, log } = await setup();
  addShape(controller);
  await controller.saveNow();
  control.failSaves = true;
  addShape(controller, 'Second');
  await controller.saveNow(); // asked for: reports the error
  assert.equal(log.dialogs.length, 1, 'one dialog, not the error plus the notice');
  assert.equal(log.dialogs[0].kind, 'error');
  assert.match(globalThis.document.title, /\(not saved\)$/);
  assert.equal(log.states.at(-1).saveStatus, 'failed');
  assert.ok(log.snapshots.length >= 1);

  control.failSaves = false;
  await controller.saveNow();
  assert.equal(globalThis.document.title, 'Acetate — Untitled');
  assert.equal(log.discards, 1, 'recovery snapshot removed once the work is in the library');
  const doc = await readFromLibrary(library, controller.projectId);
  assert.equal(doc.pages[0].children.length, 2);
});
