import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import settingsModule from '../../src/main/settings.js';
import { makeTempDir, removeDir, fakeClock } from './helpers.js';

const { SettingsStore, DEFAULT_SETTINGS, SETTINGS_VERSION } = settingsModule;

let dir;
beforeEach(async () => { dir = await makeTempDir(); });
afterEach(async () => { await removeDir(dir); });

const file = () => path.join(dir, 'settings.json');
const readFile = async () => JSON.parse(await fs.readFile(file(), 'utf8'));

test('defaults match the spec', () => {
  assert.deepEqual(DEFAULT_SETTINGS, {
    theme: 'system',
    reduceMotion: 'system',
    dotGridReactions: true,
    recentFilesLimit: 15,
    startupBehavior: 'restoreSession',
    launcherSort: 'lastOpened',
    libraryPath: '',
  });
});

test('first launch: no file -> defaults, and the file is created with a version', async () => {
  const store = new SettingsStore({ dir });
  const result = await store.load();
  assert.equal(result.status, 'missing');
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
  const saved = await readFile();
  assert.equal(saved.settingsVersion, SETTINGS_VERSION);
  assert.equal(Object.keys(saved)[0], 'settingsVersion');
  assert.equal(saved.theme, 'system');
});

test('missing and invalid keys are filled with defaults; valid ones kept; unknown dropped', async () => {
  await fs.writeFile(file(), JSON.stringify({
    settingsVersion: 1, theme: 'dark', recentFilesLimit: -3, libraryPath: 'relative\\path', mystery: 1,
    recoveryIntervalSeconds: 30, // removed in Revisions 02: dropped like any unknown key
  }));
  const store = new SettingsStore({ dir });
  assert.equal((await store.load()).status, 'ok');
  assert.deepEqual(store.get(), { ...DEFAULT_SETTINGS, theme: 'dark' });
  const saved = await readFile();
  assert.equal(saved.recentFilesLimit, 15, 'the repaired settings are written back');
  assert.equal(saved.mystery, undefined);
  assert.equal(saved.recoveryIntervalSeconds, undefined);
});

test('a clean, complete file is not rewritten on load', async () => {
  const store = new SettingsStore({ dir });
  await store.load();
  const before = (await fs.stat(file())).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  await new SettingsStore({ dir }).load();
  assert.equal((await fs.stat(file())).mtimeMs, before);
});

test('corrupt settings: backed up, replaced with defaults, never throws', async () => {
  await fs.writeFile(file(), '{ "theme": "dark", oops');
  const store = new SettingsStore({ dir, now: fakeClock('2026-10-25T09:30:00.000Z') });
  const result = await store.load();
  assert.equal(result.status, 'corrupt');
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
  const names = await fs.readdir(dir);
  assert.ok(names.includes('settings.corrupt-2026-10-25T09-30-00-000Z.json'), names.join(', '));
  assert.equal(await fs.readFile(path.join(dir, 'settings.corrupt-2026-10-25T09-30-00-000Z.json'), 'utf8'),
    '{ "theme": "dark", oops', 'the broken file is kept as-is');
  assert.deepEqual((await readFile()).theme, 'system');
});

test('a non-object JSON file counts as corrupt', async () => {
  await fs.writeFile(file(), '[1, 2, 3]');
  const store = new SettingsStore({ dir });
  assert.equal((await store.load()).status, 'corrupt');
  assert.deepEqual(store.get(), DEFAULT_SETTINGS);
});

test('version migration hook runs for older files', async () => {
  // Pretend the current version is 1 and a v0-style file used an old key name.
  await fs.writeFile(file(), JSON.stringify({ settingsVersion: 0, colourTheme: 'light' }));
  let ran = false;
  const store = new SettingsStore({
    dir,
    migrations: { 0: (raw) => { ran = true; return { ...raw, theme: raw.colourTheme }; } },
  });
  await store.load();
  assert.ok(ran);
  assert.equal(store.get().theme, 'light');
  assert.equal((await readFile()).settingsVersion, SETTINGS_VERSION);
});

test('settings from a newer version are read but not overwritten', async () => {
  const newer = JSON.stringify({ settingsVersion: 99, theme: 'dark', futureThing: true });
  await fs.writeFile(file(), newer);
  const store = new SettingsStore({ dir });
  assert.equal((await store.load()).status, 'newer');
  assert.equal(store.get().theme, 'dark');
  assert.equal(await fs.readFile(file(), 'utf8'), newer);
});

test('update validates, saves, and emits change', async () => {
  const store = new SettingsStore({ dir });
  await store.load();
  const seen = [];
  store.on('change', (s) => seen.push(s.theme));
  await store.update({ theme: 'light', recentFilesLimit: 20 });
  assert.equal(store.get().theme, 'light');
  assert.equal((await readFile()).recentFilesLimit, 20);
  assert.deepEqual(seen, ['light']);
  await assert.rejects(store.update({ theme: 'purple' }), /Invalid value/);
  await assert.rejects(store.update({ nope: 1 }), /Unknown setting/);
  await assert.rejects(store.update({ recentFilesLimit: 2.5 }), /Invalid value/);
  assert.equal(store.get().theme, 'light', 'rejected updates change nothing');
});

test('libraryPath: main can set it, the page can neither see nor change it', async () => {
  const store = new SettingsStore({ dir });
  await store.load();
  const libraryPath = path.join(dir, 'Library');
  await store.update({ libraryPath });
  assert.equal(store.get().libraryPath, libraryPath);
  assert.equal(store.getForPage().libraryPath, undefined, 'paths never reach the page');
  await assert.rejects(store.update({ libraryPath: 'C:\\Elsewhere' }, { fromPage: true }), /Unknown setting/);
  await assert.rejects(store.update({ libraryPath: 'not\\absolute' }), /Invalid value/);
  assert.equal(store.get().libraryPath, libraryPath);
});
