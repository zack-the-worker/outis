// Tests of the external engine store: user-installed browsers registered by path, never downloaded by Outis.
// Run: node --test src/engine/external.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createEngineStore, engineArgs, fieldsOf, isOwnedFlag, EngineError, PLACEHOLDERS, EXTERNAL_PLATFORMS,
} from './external.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'outis-ext-'));
// A real file to point `bin` at: the store checks that it exists when the engine is saved.
const fakeBin = (dir) => {
  const p = join(dir, 'browser-bin');
  writeFileSync(p, '');
  return p;
};
const store = (root = tmp(), opts = {}) => createEngineStore(root, opts);

test('owned flags are recognised with or without a value, one or two dashes, any case', () => {
  // These keep a profile isolated and behind its proxy: an engine record must never override them.
  for (const f of ['--user-data-dir=/x', '--proxy-server', '-proxy-server=socks5://h:1', '--Remote-Debugging-Port=9',
    '--host-resolver-rules=MAP * 1.2.3.4', '--use-mock-keychain', '--headless=new', '--disk-cache-dir=/c',
    '--force-webrtc-ip-handling-policy=default', '--remote-debugging-pipe', '--proxy-pac-url=x', '--no-proxy-server',
    '--proxy-bypass-list=*', '--remote-debugging-address=0.0.0.0']) {
    assert.equal(isOwnedFlag(f), true, f);
  }
  for (const f of ['--fingerprint=1', '--lang=en', '--proxy-serverx', '--disable-gpu']) assert.equal(isOwnedFlag(f), false, f);
});

test('engineArgs fills placeholders and drops an argument whose value is unset', () => {
  const args = ['--fingerprint={seed}', '--fingerprint-platform={platform}', '--v={platformVersion}', '--tz={timezone}', '--plain'];
  assert.deepEqual(engineArgs(args, { seed: 42, platform: 'windows', timezone: 'Asia/Ho_Chi_Minh' }),
    ['--fingerprint=42', '--fingerprint-platform=windows', '--tz=Asia/Ho_Chi_Minh', '--plain'],
    'a flag with no value to give is left out whole rather than passed as "--v=undefined"');
  assert.deepEqual(engineArgs(['--a={seed}-{cpuCores}'], { seed: 1, cpuCores: 4 }), ['--a=1-4'], 'several placeholders in one argument');
  assert.deepEqual(engineArgs(['--a={seed}-{cpuCores}'], { seed: 1 }), [], 'one missing value drops the whole argument');
  assert.deepEqual(engineArgs(['--s={seed}'], { seed: 0 }), ['--s=0'], '0 is a value, not "unset"');
});

test('fieldsOf maps placeholders to the profile settings the engine uses', () => {
  // The profile form only shows what the engine can receive; timezone and locale are always available.
  assert.deepEqual(fieldsOf({ args: ['--f={seed}', '--p={platform}'] }), ['fpSeed', 'fpPlatform']);
  assert.deepEqual(fieldsOf({ args: ['--v={platformVersion}', '--c={cpuCores}', '--t={timezone}'] }), ['fpPlatformVersion', 'fpCpuCores']);
  assert.deepEqual(fieldsOf({ args: [] }), []);
  assert.deepEqual(Object.keys(PLACEHOLDERS).sort(), ['cpuCores', 'locale', 'platform', 'platformVersion', 'seed', 'timezone']);
});

test('create stores a valid engine and returns its view', () => {
  const root = tmp();
  const bin = fakeBin(root);
  const s = store(root, { usersOf: () => ['p1'] });
  const v = s.create({ id: 'cloak', label: 'CloakBrowser', bin, args: ['--fingerprint={seed}'], platforms: ['macos', 'windows'] });
  assert.deepEqual(v, {
    id: 'cloak', label: 'CloakBrowser', bin, args: ['--fingerprint={seed}'], platforms: ['macos', 'windows'],
    fields: ['fpSeed'], kind: 'external', state: 'found', usedBy: ['p1'],
  });
  assert.equal(s.has('cloak'), true);
  assert.deepEqual(s.record('cloak'), { label: 'CloakBrowser', bin, args: ['--fingerprint={seed}'], platforms: ['macos', 'windows'] });
  assert.ok(existsSync(join(root, 'engines.json')), 'kept next to profiles.json, inside the data folder');
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'engines.json'), 'utf8')).cloak.bin, bin);
});

test('create fills defaults: the label is the id, no args, every platform', () => {
  const root = tmp();
  const v = store(root).create({ id: 'shard', bin: fakeBin(root) });
  assert.equal(v.label, 'shard');
  assert.deepEqual(v.args, []);
  assert.deepEqual(v.platforms, EXTERNAL_PLATFORMS);
});

test('create refuses what would break a profile or the machine', () => {
  const root = tmp();
  const bin = fakeBin(root);
  const s = store(root);
  const bad = (input, re, why) => assert.throws(() => s.create({ id: 'e', bin, ...input }), (e) => e instanceof EngineError && re.test(e.message), why);
  bad({ id: '../x' }, /Invalid engine id/, 'the id becomes a folder name');
  bad({ id: 'fingerprint-chromium' }, /reserved/, 'the managed engine keeps its id');
  bad({ id: 'chrome' }, /reserved/, 'old profiles.json files say engine "chrome" and mean fingerprint-chromium');
  bad({ bin: 'relative/chrome' }, /absolute path/, 'a relative path depends on where the server was started');
  bad({ bin: join(root, 'nope') }, /does not exist/, 'caught at save time, not when the user presses Start');
  bad({ args: '--x' }, /args must be a list/);
  bad({ args: ['--proxy-server=socks5://1.2.3.4:1'] }, /Outis sets --proxy-server itself/, 'an engine must not route around the proxy');
  bad({ args: ['https://example.com'] }, /must start with "-"/, 'a bare argument would open a page outside Outis');
  bad({ args: ['--f={brand}'] }, /Unknown placeholder \{brand\}/);
  bad({ args: ['--x'.padEnd(600, 'x')] }, /at most 512/);
  bad({ args: Array.from({ length: 65 }, (_, i) => `--a${i}`) }, /at most 64/);
  bad({ platforms: [] }, /platforms/);
  bad({ platforms: ['android'] }, /platforms/);
  bad({ platforms: ['macos', 'macos'] }, /platforms/);
  bad({ label: 'x'.repeat(65) }, /label/);
});

test('create refuses an app bundle with a hint to the executable inside', () => {
  const root = tmp();
  const app = join(root, 'Chromium.app');
  mkdirSync(app);
  assert.throws(() => store(root).create({ id: 'e', bin: app }), /Contents\/MacOS/);
});

test('create refuses an id that would collide with an existing folder under profiles/', () => {
  // Profiles from the stock-Chrome days live directly in profiles/<name>; an engine with that id would make their
  // inner folders (Default, ...) show up as profiles.
  const root = tmp();
  mkdirSync(join(root, 'profiles', 'old'), { recursive: true });
  assert.throws(() => store(root).create({ id: 'old', bin: fakeBin(root) }), /profiles\/old already exists/);
});

test('create refuses a duplicate id', () => {
  const root = tmp();
  const s = store(root);
  s.create({ id: 'e', bin: fakeBin(root) });
  assert.throws(() => s.create({ id: 'e', bin: fakeBin(root) }), /already exists/);
});

test('a view reports a binary that went away as missing', () => {
  const root = tmp();
  const bin = fakeBin(root);
  let there = true;
  const s = store(root, { exists: (p) => (p === bin ? there : existsSync(p)) });
  s.create({ id: 'e', bin });
  there = false;
  assert.equal(s.get('e').state, 'missing', 'the user uninstalled it: say so instead of failing at launch only');
});

test('update edits label, bin, args and platforms with the same checks', () => {
  const root = tmp();
  const s = store(root);
  s.create({ id: 'e', bin: fakeBin(root), args: ['--a'] });
  const v = s.update('e', { label: 'New', args: ['--f={seed}'], platforms: ['windows'] });
  assert.equal(v.label, 'New');
  assert.deepEqual(v.args, ['--f={seed}']);
  assert.deepEqual(v.platforms, ['windows']);
  assert.throws(() => s.update('e', { args: ['--user-data-dir=/x'] }), /Outis sets --user-data-dir itself/);
  assert.throws(() => s.update('e', { id: 'other' }), /Unsupported fields: id/, 'the id names folders on disk and cannot change');
  assert.throws(() => s.update('nope', { label: 'x' }), /No engine "nope"/);
});

test('update refuses to take away a setting or a platform that a profile relies on', () => {
  const root = tmp();
  const s = store(root, { needs: () => ({ fields: new Set(['fpSeed']), platforms: new Set(['windows']) }) });
  s.create({ id: 'e', bin: fakeBin(root), args: ['--f={seed}'], platforms: ['windows', 'macos'] });
  assert.throws(() => s.update('e', { args: [] }), /fpSeed/, 'a profile would lose its seed silently');
  assert.throws(() => s.update('e', { platforms: ['macos'] }), /windows/);
  assert.equal(s.update('e', { platforms: ['windows'] }).platforms[0], 'windows', 'narrowing to what is used is fine');
});

test('remove refuses an engine that profiles still use, and deletes one that none use', () => {
  const root = tmp();
  let users = ['p1', 'p2'];
  const s = store(root, { usersOf: () => users });
  s.create({ id: 'e', bin: fakeBin(root) });
  assert.throws(() => s.remove('e'), (e) => e.code === 'engine_in_use' && e.usedBy.join() === 'p1,p2');
  users = [];
  s.remove('e');
  assert.equal(s.has('e'), false);
  assert.throws(() => s.remove('e'), /No engine "e"/);
});

test('list is sorted by id and an empty store is an empty list', () => {
  const root = tmp();
  const s = store(root);
  assert.deepEqual(s.list(), []);
  s.create({ id: 'b', bin: fakeBin(root) });
  s.create({ id: 'a', bin: fakeBin(root) });
  assert.deepEqual(s.list().map((e) => e.id), ['a', 'b']);
  assert.deepEqual(s.ids(), ['a', 'b']);
  assert.equal(s.record('zz'), null);
});

test('a broken engines.json is reported by name, never overwritten, and does not hide the profiles', () => {
  const root = tmp();
  writeFileSync(join(root, 'engines.json'), '{ "cloak": { ,');
  const s = store(root);
  assert.throws(() => s.list(), /engines\.json is not valid JSON/, 'the Engines page says which file to fix');
  assert.throws(() => s.create({ id: 'e', bin: fakeBin(root) }), /not valid JSON/, 'a save must not replace what the user wrote');
  assert.equal(readFileSync(join(root, 'engines.json'), 'utf8'), '{ "cloak": { ,');
  // Listing profiles scans ids() and reads records: one typo must not take every profile route down with it.
  assert.deepEqual(s.ids(), []);
  assert.equal(s.record('cloak'), null);
});

test('update hands needs() the current record, so profiles that rely on a default can be protected', () => {
  const root = tmp();
  let seen = null;
  const s = store(root, { needs: (id, record) => ((seen = record), { fields: new Set(), platforms: new Set() }) });
  s.create({ id: 'e', bin: fakeBin(root), args: ['--p={platform}'], platforms: ['macos', 'windows'] });
  s.update('e', { platforms: ['windows'] });
  assert.deepEqual(seen.platforms, ['macos', 'windows'], 'needs() sees the record before the edit');
});

test('flags that make the browser run another program are refused', () => {
  // The token in the UI page can reach POST /engines; with these a Chromium binary runs any command line as the user.
  const root = tmp();
  const s = store(root);
  for (const f of ['--renderer-cmd-prefix=/bin/sh -c x', '--Utility-Cmd-Prefix=x', '--gpu-launcher=x', '--browser-subprocess-path=/x',
    '--plugin-launcher=x', '--ppapi-plugin-launcher=x', '--zygote-cmd-prefix=x', '--gpu-cmd-prefix=x', '-renderer-cmd-prefix=x']) {
    assert.throws(() => s.create({ id: 'e', bin: fakeBin(root), args: [f] }), /runs another program/, f);
  }
  assert.equal(existsSync(join(root, 'engines.json')), false, 'nothing was saved');
});
