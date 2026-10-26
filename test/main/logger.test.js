import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import loggerModule from '../../src/main/logger.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { Logger, RateLimiter, formatLine, makeScrubber } = loggerModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const read = (name = 'acetate.log') => fs.readFile(path.join(dir, name), 'utf8');

// ---- Line format --------------------------------------------------------------

test('line format: timestamp, level, source, message', () => {
  const line = formatLine({ time: new Date('2026-10-25T12:00:00.000Z'), level: 'warn', source: 'main', message: 'Disk busy' });
  assert.equal(line, '2026-10-25T12:00:00.000Z WARN  [main] Disk busy\n');
  const info = formatLine({ time: new Date('2026-10-25T12:00:00.000Z'), level: 'info', source: 'page', message: 'Hi' });
  assert.equal(info, '2026-10-25T12:00:00.000Z INFO  [page] Hi\n');
});

test('errors include their stack trace, indented under the line', () => {
  const err = new Error('boom');
  const line = formatLine({ time: new Date(0), level: 'error', source: 'main', message: 'Save failed', error: err });
  const lines = line.trimEnd().split('\n');
  assert.equal(lines[0], '1970-01-01T00:00:00.000Z ERROR [main] Save failed');
  assert.match(lines[1], /^ {4}Error: boom$/);
  assert.ok(lines.slice(2).every((l) => l.startsWith('    at ')), 'stack frames are indented');
});

test('the logger writes lines to logs/acetate.log', async () => {
  const log = new Logger({ dir, now: fakeClock('2026-10-25T08:00:00.000Z') });
  log.info('main', 'Acetate 0.1.0 starting');
  log.warn('page', 'Something odd');
  log.error('main', 'Broken', new Error('bad'));
  await log.flush();
  const text = await read();
  assert.match(text, /^2026-10-25T08:00:00.000Z INFO {2}\[main\] Acetate 0.1.0 starting\n/);
  assert.match(text, /WARN {2}\[page\] Something odd\n/);
  assert.match(text, /ERROR \[main\] Broken\n {4}Error: bad\n/);
});

test('lines logged before configure() are kept and written once configured', async () => {
  const log = new Logger();
  log.info('main', 'early bird');
  log.configure({ dir });
  await log.flush();
  assert.match(await read(), /early bird/);
});

// ---- Privacy ---------------------------------------------------------------------

test('full document paths are reduced to the file name; home folder becomes ~', () => {
  const scrub = makeScrubber({ appRoot: 'C:\\Code\\acetate', homeDir: 'C:\\Users\\robert' });
  assert.equal(
    scrub("ENOENT: no such file, open 'C:\\Users\\robert\\My Drive\\Client Work\\Poster v2.acet'"),
    "ENOENT: no such file, open 'Poster v2.acet'",
  );
  assert.equal(scrub('rename G:\\Shared drives\\Team\\.Logo.acet.0123456789ab.acetate-tmp failed'),
    'rename .Logo.acet.0123456789ab.acetate-tmp failed');
  assert.equal(scrub('\\\\nas\\share\\folder\\Deck.acet is locked'), 'Deck.acet is locked');
  assert.equal(scrub('at save (C:\\Code\\acetate\\src\\main\\ipc.js:10:5)'), 'at save (<app>\\src\\main\\ipc.js:10:5)');
  assert.equal(scrub('at x (file:///C:/Code/acetate/src/renderer/scripts/app.js:3:1)'), 'at x (<app>/src/renderer/scripts/app.js:3:1)');
  assert.equal(scrub('settings in C:\\Users\\robert\\AppData\\Roaming\\Acetate'), 'settings in ~\\AppData\\Roaming\\Acetate');
});

test('the logger applies scrubbing to everything it writes', async () => {
  const log = new Logger({ dir, homeDir: 'C:\\Users\\robert' });
  log.warn('main', 'Save failed', new Error("EBUSY: resource busy, rename 'C:\\Users\\robert\\Designs\\Secret Plan.acet'"));
  await log.flush();
  const text = await read();
  assert.ok(text.includes("'Secret Plan.acet'"));
  assert.ok(!text.includes('Designs'), 'folder names are gone');
});

// ---- Rotation ----------------------------------------------------------------------

test('rotates at the size cap and keeps only 3 files', async () => {
  const log = new Logger({ dir, maxBytes: 1000 });
  const filler = 'x'.repeat(150);
  for (let i = 0; i < 40; i++) log.info('main', `line ${String(i).padStart(2, '0')} ${filler}`);
  await log.flush();

  const names = (await fs.readdir(dir)).sort();
  assert.deepEqual(names, ['acetate.1.log', 'acetate.2.log', 'acetate.log']);
  for (const name of names) {
    const { size } = await fs.stat(path.join(dir, name));
    assert.ok(size <= 1000, `${name} is ${size} bytes`);
  }
  // Newest lines in acetate.log, older in .1, older still in .2; oldest gone.
  const current = await read();
  const older = await read('acetate.1.log');
  const oldest = await read('acetate.2.log');
  assert.match(current, /line 39/);
  assert.ok(Number(/line (\d+)/.exec(older)[1]) < Number(/line (\d+)/.exec(current)[1]));
  assert.ok(Number(/line (\d+)/.exec(oldest)[1]) < Number(/line (\d+)/.exec(older)[1]));
  assert.ok(!`${current}${older}${oldest}`.includes('line 00'), 'the oldest lines were dropped');
});

test('picks up the existing size of the log after a restart', async () => {
  await fs.writeFile(path.join(dir, 'acetate.log'), 'y'.repeat(950));
  const log = new Logger({ dir, maxBytes: 1000 });
  log.info('main', 'this line would push it over the cap');
  await log.flush();
  assert.equal((await read('acetate.1.log')).length, 950);
  assert.match(await read(), /push it over/);
});

// ---- Failure safety ----------------------------------------------------------------

test('a write failure is swallowed: no throw, no rejection, later lines still tried', async () => {
  let fail = true;
  let attempts = 0;
  const fsImpl = {
    ...fs,
    appendFile: async (...args) => {
      attempts++;
      if (fail) throw Object.assign(new Error('disk gone'), { code: 'EIO' });
      return fs.appendFile(...args);
    },
  };
  const log = new Logger({ dir, fsImpl });
  assert.doesNotThrow(() => log.error('main', 'first'));
  await log.flush(); // resolves, doesn't reject
  fail = false;
  log.info('main', 'second');
  await log.flush();
  assert.equal(attempts, 2);
  assert.match(await read(), /second/);
  assert.ok(!(await read()).includes('first'));
});

test('an unwritable log folder never throws', async () => {
  const fsImpl = { ...fs, mkdir: async () => { throw new Error('denied'); } };
  const log = new Logger({ dir: path.join(dir, 'nope'), fsImpl });
  log.warn('main', 'hello');
  await log.flush();
});

test('odd input (unknown level, non-string message) is handled', async () => {
  const log = new Logger({ dir });
  log.write('shout', 'main', { not: 'a string' });
  log.write('info', 'main', undefined);
  await log.flush();
  assert.match(await read(), /INFO {2}\[main\] \[object Object\]/);
});

// ---- Page rate limit -----------------------------------------------------------------

test('page messages are rate limited per window, and drops are reported once', () => {
  const clock = fakeClock();
  const limiter = new RateLimiter({ max: 3, windowMs: 10_000, now: () => clock().getTime() });
  const results = [];
  for (let i = 0; i < 10; i++) results.push(limiter.take().allowed);
  assert.deepEqual(results, [true, true, true, false, false, false, false, false, false, false]);

  clock.advance(10_000);
  const next = limiter.take();
  assert.deepEqual(next, { allowed: true, droppedBefore: 7 });
  assert.deepEqual(limiter.take(), { allowed: true, droppedBefore: 0 });
});

test('takeDropped reports drops once (for when the page goes quiet after a burst)', () => {
  const clock = fakeClock();
  const limiter = new RateLimiter({ max: 2, windowMs: 10_000, now: () => clock().getTime() });
  for (let i = 0; i < 5; i++) limiter.take();
  assert.equal(limiter.takeDropped(), 3);
  assert.equal(limiter.takeDropped(), 0);
  clock.advance(10_000);
  assert.deepEqual(limiter.take(), { allowed: true, droppedBefore: 0 }, 'not reported twice');
});

test('a flood of 10,000 page errors writes only a handful of lines', async () => {
  const clock = fakeClock();
  const limiter = new RateLimiter({ max: 20, windowMs: 10_000, now: () => clock().getTime() });
  const log = new Logger({ dir });
  for (let i = 0; i < 10_000; i++) {
    const { allowed } = limiter.take();
    if (allowed) log.error('page', `loop error ${i}`);
  }
  await log.flush();
  const lines = (await read()).trim().split('\n');
  assert.equal(lines.length, 20);
});
