import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, createPage, createNode, createSession, findNode, getParent, validateDocument,
  HISTORY_LIMIT, ModelError,
} from '../../src/core/index.js';
import * as coreIndex from '../../src/core/index.js';
import * as mutations from '../../src/core/mutations.js';
import { INVERTIBLE_TYPES } from '../../src/core/inverse.js';

// page > frame > [A, B, C]
function setup(options) {
  const session = createSession(createDocument(), options);
  const doc = session.document;
  const pageId = doc.pages[0].id;
  const frameId = session.addNode(pageId, createNode('frame')).nodeId;
  const ids = ['A', 'B', 'C'].map((name) => session.addNode(frameId, createNode('rectangle', { name })).nodeId);
  return { session, doc, pageId, frameId, ids };
}

const copy = (doc) => structuredClone(doc);

// Applies `change`, then checks undo restores the exact before state and redo
// the exact after state, twice over to catch anything that drifts.
function assertUndoRedo(session, change) {
  const before = copy(session.document);
  change();
  const after = copy(session.document);
  assert.notDeepEqual(after, before, 'the change should do something');
  for (let i = 0; i < 2; i++) {
    assert.ok(session.undo());
    assert.deepEqual(session.document, before);
    assert.ok(session.redo());
    assert.deepEqual(session.document, after);
  }
}

test('every mutation has an inverse and a session method', () => {
  for (const name of Object.keys(mutations)) {
    assert.ok(INVERTIBLE_TYPES.includes(name), `no inverse for ${name}`);
    assert.equal(typeof createSession()[name], 'function', `no session method for ${name}`);
  }
});

test('mutations are not exported from the core entry point', () => {
  assert.equal(coreIndex.mutations, undefined);
});

test('the session owns a copy of the document it was given', () => {
  const doc = createDocument();
  const session = createSession(doc);
  doc.name = 'changed outside';
  assert.equal(session.document.name, 'Untitled');
});

test('undo/redo: addNode', () => {
  const { session, frameId } = setup();
  assertUndoRedo(session, () => session.addNode(frameId, createNode('ellipse'), 1));
});

test('undo/redo: removeNode, including a whole subtree', () => {
  const { session, frameId, ids } = setup();
  assertUndoRedo(session, () => session.removeNode(ids[1]));
  assertUndoRedo(session, () => session.removeNode(frameId));
});

test('undo/redo: moveNode within a parent, across parents and across pages', () => {
  const { session, pageId, frameId, ids } = setup();
  assertUndoRedo(session, () => session.moveNode(ids[0], frameId, 2));
  assertUndoRedo(session, () => session.moveNode(ids[2], frameId, 0));
  assertUndoRedo(session, () => session.moveNode(ids[1], pageId, 0));
  const page2 = session.addPage(createPage({ name: 'Two' })).pageId;
  assertUndoRedo(session, () => session.moveNode(frameId, page2));
});

test('undo/redo: updateNode, including nested paint data', () => {
  const { session, ids } = setup();
  assertUndoRedo(session, () => session.updateNode(ids[0], { x: 12, y: -4, rotation: 45, opacity: 0.3 }));
  assertUndoRedo(session, () => session.updateNode(ids[0], {
    fills: [{ type: 'solid', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 0.5, visible: true }],
  }));
});

test('undo/redo: duplicateNode restores the same copy ids on redo', () => {
  const { session, frameId } = setup();
  assertUndoRedo(session, () => session.duplicateNode(frameId));
});

test('undo/redo: page add, remove and rename, and document rename', () => {
  const { session, pageId } = setup();
  assertUndoRedo(session, () => session.addPage(createPage({ name: 'Two' }), 0));
  assertUndoRedo(session, () => session.updatePage(pageId, { name: 'Cover' }));
  assertUndoRedo(session, () => session.updateDocument({ name: 'Poster' }));
  assertUndoRedo(session, () => session.removePage(pageId));
});

test('undo and redo return false when there is nothing to do', () => {
  const session = createSession();
  assert.equal(session.canUndo, false);
  assert.equal(session.canRedo, false);
  assert.equal(session.undo(), false);
  assert.equal(session.redo(), false);
});

test('rejected changes add no history and leave the document alone', () => {
  const { session, ids } = setup();
  const before = copy(session.document);
  const count = session.undoCount;
  assert.throws(() => session.updateNode(ids[0], { opacity: 5 }), ModelError);
  assert.throws(() => session.removeNode('nope'), ModelError);
  assert.equal(session.undoCount, count);
  assert.deepEqual(session.document, before);
});

test('changes that change nothing are not recorded', () => {
  const { session, frameId, ids } = setup();
  const count = session.undoCount;
  session.updateNode(ids[0], { x: 0 });
  session.moveNode(ids[0], frameId, 0);
  assert.equal(session.undoCount, count);
});

test('a grouped step undoes and redoes as one', () => {
  const { session, frameId, ids } = setup();
  const before = copy(session.document);
  const count = session.undoCount;
  session.group('Duplicate and move', () => {
    const dup = session.duplicateNode(ids[0]).nodeId;
    for (let x = 1; x <= 20; x++) session.updateNode(dup, { x });
    session.moveNode(dup, frameId, 0);
  });
  const after = copy(session.document);
  assert.equal(session.undoCount, count + 1);
  assert.equal(session.undoLabel, 'Duplicate and move');
  session.undo();
  assert.deepEqual(session.document, before);
  session.redo();
  assert.deepEqual(session.document, after);
});

test('beginGroup/endGroup, nesting, and empty groups', () => {
  const { session, ids } = setup();
  const count = session.undoCount;
  session.beginGroup('drag');
  session.updateNode(ids[0], { x: 1 });
  session.beginGroup('inner');
  session.updateNode(ids[0], { x: 2 });
  session.endGroup();
  assert.equal(session.canUndo, false, 'no undo while a group is open');
  assert.throws(() => session.undo(), ModelError);
  session.endGroup();
  assert.equal(session.undoCount, count + 1);
  assert.equal(session.undoLabel, 'drag');
  session.beginGroup();
  session.endGroup();
  assert.equal(session.undoCount, count + 1, 'an empty group adds no step');
  assert.throws(() => session.endGroup(), ModelError);
});

test('a failed group rolls back completely and adds no step', () => {
  const { session, frameId, ids } = setup();
  session.undo();
  const before = copy(session.document);
  const undoCount = session.undoCount;
  const redoCount = session.redoCount;
  assert.throws(() => session.group(() => {
    session.duplicateNode(frameId);
    session.updateNode(ids[0], { x: 50 });
    session.removeNode(ids[0]);
    session.updateNode(ids[1], { opacity: 7 }); // invalid: throws
  }), ModelError);
  assert.deepEqual(session.document, before);
  assert.equal(session.undoCount, undoCount);
  assert.equal(session.redoCount, redoCount, 'a cancelled group keeps the redo stack');
  assert.equal(session.inGroup, false);
});

test('a non-model error inside a group also rolls back', () => {
  const { session, ids } = setup();
  const before = copy(session.document);
  assert.throws(() => session.group(() => {
    session.updateNode(ids[0], { x: 99 });
    throw new Error('boom');
  }), /boom/);
  assert.deepEqual(session.document, before);
});

test('cancelGroup on an inner group only reverses the inner changes', () => {
  const { session, ids } = setup();
  session.beginGroup('outer');
  session.updateNode(ids[0], { x: 1 });
  session.beginGroup('inner');
  session.updateNode(ids[0], { x: 2 });
  session.updateNode(ids[1], { x: 3 });
  session.cancelGroup();
  assert.equal(findNode(session.document, ids[0]).x, 1);
  assert.equal(findNode(session.document, ids[1]).x, 0);
  session.endGroup();
  session.undo();
  assert.equal(findNode(session.document, ids[0]).x, 0);
});

test('async group callbacks are rejected and rolled back', () => {
  const { session, ids } = setup();
  const before = copy(session.document);
  assert.throws(() => session.group(async () => { session.updateNode(ids[0], { x: 1 }); }), /synchronous/);
  assert.deepEqual(session.document, before);
});

test('a new change after undo clears redo', () => {
  const { session, ids } = setup();
  session.updateNode(ids[0], { x: 10 });
  session.updateNode(ids[0], { x: 20 });
  session.undo();
  assert.equal(session.canRedo, true);
  session.updateNode(ids[1], { x: 5 });
  assert.equal(session.canRedo, false);
  assert.equal(session.redo(), false);
});

test('the history limit defaults to 200 and drops the oldest steps', () => {
  assert.equal(HISTORY_LIMIT, 200);
  assert.equal(createSession().historyLimit, 200);
  const { session, ids } = setup({ historyLimit: 5 });
  assert.equal(session.undoCount, 4); // frame + 3 rectangles
  for (let x = 1; x <= 10; x++) session.updateNode(ids[0], { x });
  assert.equal(session.undoCount, 5);
  while (session.undo());
  // Only the last five moves could be undone; the shapes are still there.
  assert.equal(findNode(session.document, ids[0]).x, 5);
});

test('unsaved flag: change, save, undo to the saved point, redo', () => {
  const { session, ids } = setup();
  const events = [];
  session.on('dirty', (e) => events.push(e.dirty));
  assert.equal(session.isDirty, true, 'changes since opening are unsaved');
  session.markSaved();
  assert.equal(session.isDirty, false);
  session.updateNode(ids[0], { x: 10 });
  assert.equal(session.isDirty, true);
  session.undo();
  assert.equal(session.isDirty, false, 'undoing back to the saved point is clean');
  session.redo();
  assert.equal(session.isDirty, true);
  session.undo();
  session.undo();
  assert.equal(session.isDirty, true, 'undoing past the saved point is dirty again');
  session.redo();
  assert.equal(session.isDirty, false);
  assert.deepEqual(events, [false, true, false, true, false, true, false]);
});

test('unsaved flag: a new session is clean, and a saved state lost from redo stays dirty', () => {
  const session = createSession();
  assert.equal(session.isDirty, false);
  const pageId = session.document.pages[0].id;
  session.addNode(pageId, createNode('rectangle'));
  session.markSaved();
  session.undo();
  session.addNode(pageId, createNode('ellipse')); // saved state can no longer be reached
  session.undo();
  assert.equal(session.isDirty, true);
});

test('unsaved flag: changes inside an open group count as unsaved', () => {
  const { session, ids } = setup();
  session.markSaved();
  session.beginGroup();
  session.updateNode(ids[0], { x: 3 });
  assert.equal(session.isDirty, true);
  session.cancelGroup();
  assert.equal(session.isDirty, false);
});

test('unsaved flag: saved point dropped by the history limit stays dirty', () => {
  const { session, ids } = setup({ historyLimit: 2 });
  session.markSaved();
  for (let x = 1; x <= 3; x++) session.updateNode(ids[0], { x });
  while (session.undo());
  assert.equal(session.isDirty, true);
});

test('change events say what happened', () => {
  const { session, ids } = setup();
  const seen = [];
  session.on('change', (e) => seen.push([e.action, e.label, e.inGroup, e.records.map((r) => r.type)]));
  session.updateNode(ids[0], { x: 1 });
  session.undo();
  session.redo();
  session.beginGroup('nudge');
  session.updateNode(ids[0], { x: 2 });
  session.cancelGroup();
  assert.deepEqual(seen, [
    ['apply', 'updateNode', false, ['updateNode']],
    ['undo', 'updateNode', false, ['updateNode']],
    ['redo', 'updateNode', false, ['updateNode']],
    ['apply', 'nudge', true, ['updateNode']],
    ['rollback', 'nudge', false, ['updateNode']],
  ]);
});

test('history events fire when undo/redo availability changes', () => {
  const session = createSession();
  const seen = [];
  session.on('history', (e) => seen.push(e));
  const pageId = session.document.pages[0].id;
  session.addNode(pageId, createNode('rectangle'));
  session.undo();
  assert.deepEqual(seen, [
    { canUndo: true, canRedo: false, undoLabel: 'addNode', redoLabel: null },
    { canUndo: false, canRedo: true, undoLabel: null, redoLabel: 'addNode' },
  ]);
});

test('unsubscribe works, and a throwing listener does not break the session', () => {
  const errors = [];
  const { session, ids } = setup({ onListenerError: (err) => errors.push(err.message) });
  let calls = 0;
  const off = session.on('change', () => calls++);
  session.on('change', () => { throw new Error('listener bug'); });
  let after = 0;
  session.on('change', () => after++);
  session.updateNode(ids[0], { x: 1 });
  assert.deepEqual(errors, ['listener bug']);
  assert.equal(after, 1, 'later listeners still run');
  off();
  session.undo();
  assert.equal(calls, 1);
  assert.equal(findNode(session.document, ids[0]).x, 0);
  assert.throws(() => session.on('nope', () => {}), ModelError);
});

test('returned and emitted records are copies that cannot corrupt history', () => {
  const { session, ids } = setup();
  const before = copy(session.document);
  let emitted;
  session.on('change', (e) => { emitted = e; });
  const record = session.removeNode(ids[0]);
  record.node.name = 'tampered';
  emitted.records[0].node.name = 'tampered too';
  session.undo();
  assert.deepEqual(session.document, before);
});

test('effects arrays survive undo and redo', () => {
  const { session, frameId, ids } = setup();
  const glass = [{ type: 'glass', blur: 20, tint: { r: 1, g: 1, b: 1, a: 0.1 } }];
  session.updateNode(ids[0], { effects: glass });
  session.updateNode(ids[0], { effects: [] });
  session.undo();
  assert.deepEqual(findNode(session.document, ids[0]).effects, glass);
  session.removeNode(frameId);
  session.undo();
  assert.deepEqual(findNode(session.document, ids[0]).effects, glass);
  session.undo();
  assert.deepEqual(findNode(session.document, ids[0]).effects, []);
  session.redo();
  assert.deepEqual(findNode(session.document, ids[0]).effects, glass);
});

// ---------------------------------------------------------------------------
// Stress test
// ---------------------------------------------------------------------------

// Small seeded PRNG so a failure can be reproduced from its seed.
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function allNodes(doc) {
  const out = [];
  const visit = (container) => {
    for (const n of container.children) {
      out.push(n);
      if (n.children) visit(n);
    }
  };
  doc.pages.forEach(visit);
  return out;
}

function randomChange(session, rand) {
  const doc = session.document;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const nodes = allNodes(doc);
  const containers = [...doc.pages, ...nodes.filter((n) => n.children)];
  const types = ['frame', 'group', 'rectangle', 'ellipse', 'text', 'image', 'vector'];
  const parent = pick(containers);
  const node = nodes.length ? pick(nodes) : null;
  const roll = rand();

  if (!node || roll < 0.25) {
    return session.addNode(parent.id, createNode(pick(types), { x: Math.round(rand() * 500) }),
      Math.floor(rand() * (parent.children.length + 1)));
  }
  if (roll < 0.35) return session.removeNode(node.id);
  if (roll < 0.5) {
    // May pick an invalid target (inside itself); the session must reject it cleanly.
    const target = pick(containers);
    const size = target.children.length - (getParent(doc, node.id) === target ? 1 : 0);
    return session.moveNode(node.id, target.id, Math.floor(rand() * (size + 1)));
  }
  if (roll < 0.75) {
    const props = { x: Math.round(rand() * 1000) - 500, opacity: Math.round(rand() * 100) / 100 };
    if (rand() < 0.3) props.effects = [{ type: pick(['glass', 'dither', 'blur']), amount: rand() }];
    if (rand() < 0.2) props.name = `n${Math.floor(rand() * 1000)}`;
    return session.updateNode(node.id, props);
  }
  if (roll < 0.83) return session.duplicateNode(node.id);
  if (roll < 0.88) return session.addPage(createPage({ name: `P${doc.pages.length}` }));
  if (roll < 0.91) return session.removePage(pick(doc.pages).id); // rejected on the last page
  if (roll < 0.94) return session.updatePage(pick(doc.pages).id, { name: `Page ${Math.floor(rand() * 99)}` });
  if (roll < 0.96) return session.updateDocument({ name: `Doc ${Math.floor(rand() * 99)}` });
  // A grouped step of a few changes.
  return session.group('batch', () => {
    for (let i = 0; i < 3; i++) randomChange(session, rand);
  });
}

for (const seed of [1, 42, 2026]) {
  test(`stress: 1000 random changes, undo all, redo all (seed ${seed})`, () => {
    const rand = mulberry32(seed);
    const session = createSession(createDocument(), { historyLimit: Infinity });
    const original = copy(session.document);
    let rejected = 0;
    for (let i = 0; i < 1000; i++) {
      try {
        randomChange(session, rand);
      } catch (err) {
        if (!(err instanceof ModelError)) throw err;
        rejected++;
      }
    }
    const final = copy(session.document);
    validateDocument(final);
    assert.ok(allNodes(final).length > 0, 'the run should build something');
    const steps = session.undoCount;
    assert.ok(steps > 500, `expected most changes to apply, got ${steps} (${rejected} rejected)`);

    while (session.undo());
    assert.deepEqual(session.document, original);
    assert.equal(session.isDirty, false);

    while (session.redo());
    assert.deepEqual(session.document, final);
    assert.equal(session.undoCount, steps);
    validateDocument(session.document);
  });
}
