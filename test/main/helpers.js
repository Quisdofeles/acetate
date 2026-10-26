import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function makeTempDir(prefix = 'acetate-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(dir) {
  await fs.rm(dir, { recursive: true, force: true });
}

// A clock the test controls.
export function fakeClock(startIso = '2026-10-25T12:00:00.000Z') {
  let ms = Date.parse(startIso);
  const now = () => new Date(ms);
  now.advance = (deltaMs) => { ms += deltaMs; };
  return now;
}
