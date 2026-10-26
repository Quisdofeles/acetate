import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import fileIo from '../../src/main/file-io.js';

const { writeFileAtomic, readTextFile, FileIoError } = fileIo;

let dir;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acetate-io-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const listDir = () => fs.readdir(dir);

// Real fs, but rename fails with `code` for the first `failures` calls.
function flakyRename(code, failures) {
  let calls = 0;
  return {
    fsImpl: {
      ...fs,
      rename: async (from, to) => {
        calls++;
        if (calls <= failures) throw Object.assign(new Error(`${code}: simulated`), { code });
        return fs.rename(from, to);
      },
    },
    calls: () => calls,
  };
}

test('writes a new file and leaves no temp file behind', async () => {
  const target = path.join(dir, 'Poster.acet');
  await writeFileAtomic(target, '{"hello":"wörld"}\n');
  assert.equal(await fs.readFile(target, 'utf8'), '{"hello":"wörld"}\n');
  assert.deepEqual(await listDir(), ['Poster.acet']);
});

test('replaces an existing file completely', async () => {
  const target = path.join(dir, 'Poster.acet');
  await fs.writeFile(target, 'old content that is longer than the new content');
  await writeFileAtomic(target, 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'new');
  assert.deepEqual(await listDir(), ['Poster.acet']);
});

test('works in folders with spaces and unicode in the path', async () => {
  const sub = path.join(dir, 'My Drive', 'Désign — files');
  await fs.mkdir(sub, { recursive: true });
  const target = path.join(sub, 'Ünïcode name.acet');
  await writeFileAtomic(target, 'ok');
  assert.equal(await readTextFile(target), 'ok');
});

test('retries when the file is briefly locked, then succeeds', async () => {
  const target = path.join(dir, 'Locked.acet');
  await fs.writeFile(target, 'original');
  const flaky = flakyRename('EBUSY', 3);
  await writeFileAtomic(target, 'updated', { fsImpl: flaky.fsImpl, retryDelayMs: 5 });
  assert.equal(flaky.calls(), 4);
  assert.equal(await fs.readFile(target, 'utf8'), 'updated');
  assert.deepEqual(await listDir(), ['Locked.acet']);
});

test('gives up after the retries with a clear error, keeping the original intact', async () => {
  const target = path.join(dir, 'Stuck.acet');
  await fs.writeFile(target, 'original');
  const flaky = flakyRename('EPERM', Infinity);
  await assert.rejects(
    writeFileAtomic(target, 'updated', { fsImpl: flaky.fsImpl, retries: 3, retryDelayMs: 5 }),
    (err) => err instanceof FileIoError && /locked or read-only/.test(err.message) && /Google Drive/.test(err.message),
  );
  assert.equal(flaky.calls(), 4, 'one try plus three retries');
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await listDir(), ['Stuck.acet'], 'temp file cleaned up');
});

test('does not retry errors that are not locks', async () => {
  const target = path.join(dir, 'Other.acet');
  const flaky = flakyRename('EXDEV', Infinity);
  await assert.rejects(writeFileAtomic(target, 'x', { fsImpl: flaky.fsImpl, retryDelayMs: 5 }), FileIoError);
  assert.equal(flaky.calls(), 1);
  assert.deepEqual(await listDir(), []);
});

test('a failure while writing the temp file leaves the original untouched', async () => {
  const target = path.join(dir, 'Half.acet');
  await fs.writeFile(target, 'original');
  const fsImpl = {
    ...fs,
    open: async (p, flags) => {
      const handle = await fs.open(p, flags);
      return {
        writeFile: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
  };
  await assert.rejects(writeFileAtomic(target, 'new', { fsImpl }), /enough disk space/);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await listDir(), ['Half.acet']);
});

test('saving into a folder that no longer exists fails clearly', async () => {
  const target = path.join(dir, 'gone', 'File.acet');
  await assert.rejects(writeFileAtomic(target, 'x'), /no longer exists/);
});

test('readTextFile reports a missing file clearly', async () => {
  await assert.rejects(readTextFile(path.join(dir, 'nope.acet')), /couldn't be found/);
});
