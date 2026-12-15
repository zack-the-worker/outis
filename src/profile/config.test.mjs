// Tests of profiles bound to an engine: fingerprint-chromium (managed) or an external engine the user registered.
// A fake engine (a small Node script that answers /json/version) stands in for a browser where a real spawn is needed.
// Run: node --test src/profile/config.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// config.mjs reads OUTIS_DATA_DIR at load time: set it first, import afterwards.
const DATA = mkdtempSync(join(tmpdir(), 'outis-engine-binding-'));
process.env.OUTIS_DATA_DIR = DATA;
delete process.env.FP_CHROMIUM_BIN;
process.env.OUTIS_LAUNCH_GAP_MS = '20';
const L = await import('./launcher.mjs');
const { tempConf } = await import('./temp.mjs');
after(() => rmSync(DATA, { recursive: true, force: true }));

const NO_SHEBANG = process.platform === 'win32' && 'Windows does not run a script through its #! line';

// A fake browser: records its arguments, serves /json/version on --remote-debugging-port, or exits with FAKE_EXIT.
const FAKE = join(DATA, 'fake-engine.mjs');
writeFileSync(FAKE, `#!/usr/bin/env node
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (process.env.FAKE_ARGS_OUT) writeFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify(args));
if (process.env.FAKE_EXIT) process.exit(Number(process.env.FAKE_EXIT));
const port = Number(args.find((a) => a.startsWith('--remote-debugging-port=')).split('=')[1]);
createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/browser/fake' }));
}).listen(port, '127.0.0.1');
`);
chmodSync(FAKE, 0o755);

const ARGS = ['--fingerprint={seed}', '--fingerprint-platform={platform}', '--fingerprint-timezone={timezone}', '--x-locale={locale}'];
L.engineStore.create({ id: 'cloak', label: 'Cloak', bin: FAKE, args: ARGS, platforms: ['macos', 'windows'] });
L.engineStore.create({ id: 'bare', bin: FAKE });

test('a profile with no engine, a legacy "chrome" or "fingerprint-chromium" runs fingerprint-chromium', () => {
  // Every profiles.json written before external engines existed must keep opening from the same folder.
  for (const conf of [{}, { engine: 'chrome' }, { engine: 'fingerprint-chromium' }]) assert.equal(L.engineIdOf(conf), 'fingerprint-chromium');
  assert.equal(L.engineIdOf({ engine: 'cloak' }), 'cloak');
  L.saveConf('legacy', { engine: 'chrome' });
  assert.equal(L.profileDir('legacy'), join(DATA, 'profiles', 'fingerprint-chromium', 'legacy'));
});

test('normalizeConf: the managed engine is the default and is not written; an external one must be registered', () => {
  assert.deepEqual(L.normalizeConf({ engine: 'fingerprint-chromium' }), {}, 'the default leaves profiles.json as it was');
  assert.deepEqual(L.normalizeConf({ engine: 'cloak', fpSeed: 5 }), { engine: 'cloak', fpSeed: 5 });
  assert.throws(() => L.normalizeConf({ engine: 'nope' }), /No engine "nope"/, 'a typo must not create a profile that never opens');
  assert.throws(() => L.normalizeConf({ engine: 'chrome' }), /No engine "chrome"/, 'stock Chrome is not offered any more');
  assert.throws(() => L.normalizeConf({ engine: 3 }), /engine/);
  // Read back leniently: the legacy value is dropped, an unregistered id is kept so the launch can say what is wrong.
  assert.deepEqual(L.normalizeConf({ engine: 'chrome', locale: 'vi-VN' }, { strict: false }), { locale: 'vi-VN' });
  assert.deepEqual(L.normalizeConf({ engine: 'gone' }, { strict: false }), { engine: 'gone' });
});

test('normalizeConf refuses a setting the external engine cannot receive', () => {
  // A setting with no placeholder would be silently ignored: the user would think the device changed when it did not.
  assert.throws(() => L.normalizeConf({ engine: 'cloak', fpBrand: 'Edge' }), /fpBrand is not used by engine "cloak"/);
  assert.throws(() => L.normalizeConf({ engine: 'cloak', fpKeepReal: ['audio'] }), /fpKeepReal is not used/);
  assert.throws(() => L.normalizeConf({ engine: 'cloak', fpCpuCores: 4 }), /fpCpuCores is not used/);
  assert.throws(() => L.normalizeConf({ engine: 'bare', fpSeed: 1 }), /fpSeed is not used by engine "bare"/);
  assert.throws(() => L.normalizeConf({ engine: 'cloak', fpPlatform: 'linux' }), /engine "cloak" only offers macos, windows/);
  assert.deepEqual(L.normalizeConf({ engine: 'cloak', fpPlatform: 'windows', timezone: 'UTC', locale: 'en-US' }),
    { engine: 'cloak', fpPlatform: 'windows', timezone: 'UTC', locale: 'en-US' }, 'timezone and locale always apply');
  // Read back leniently (the engine's args may have changed by hand): the setting is dropped, not thrown.
  assert.deepEqual(L.normalizeConf({ engine: 'bare', fpSeed: 1, fpBrand: 'Edge' }, { strict: false }), { engine: 'bare' });
});

test('engineFor: the external engine gets its own filled args and none of fingerprint-chromium\'s flags', () => {
  const eng = L.engineFor({ engine: 'cloak' });
  assert.equal(eng.external, true);
  assert.equal(eng.bin, FAKE);
  assert.equal(eng.id, 'cloak');
  const host = L.hostPlatform(process.platform);
  const want = ['macos', 'windows'].includes(host) ? host : 'macos';
  assert.deepEqual(eng.flags('p1', { fpSeed: 7, timezone: 'Asia/Tokyo', locale: 'ja-JP' }),
    ['--fingerprint=7', `--fingerprint-platform=${want}`, '--fingerprint-timezone=Asia/Tokyo', '--x-locale=ja-JP'],
    'the platform defaults to the host when the engine offers it, else its first platform');
  assert.ok(eng.flags('p1', {}).includes(`--fingerprint=${L.seedOf('p1')}`), 'no seed set: the one derived from the name, stable across launches');
  assert.deepEqual(L.engineFor({ engine: 'bare' }).flags('p1', { timezone: 'UTC' }), []);
  assert.equal(L.engineFor({}).external, false);
  assert.equal(L.engineFor({}), L.ENGINE, 'the managed engine is unchanged');
  assert.throws(() => L.engineFor({ engine: 'gone' }), /engine "gone", which is not registered/);
});

test('fpCheck does not apply fingerprint-chromium\'s rules to an external engine', () => {
  // The OS-version rule was measured on Chrome 148; another engine may report other versions.
  assert.equal(L.fpCheck({ fpPlatform: 'macos', fpPlatformVersion: '99.0.0' }, { host: 'macos' }).errors.length, 1);
  assert.deepEqual(L.fpCheck({ engine: 'cloak', fpPlatform: 'macos', fpPlatformVersion: '99.0.0' }, { host: 'macos' }).errors, []);
});

test('profiles live in profiles/<engine>/<name>; names are listed across engines', async () => {
  await L.createProfile('ext1', L.normalizeConf({ engine: 'cloak' }));
  assert.ok(existsSync(join(DATA, 'profiles', 'cloak', 'ext1')));
  assert.equal(L.profileDir('ext1'), join(DATA, 'profiles', 'cloak', 'ext1'));
  // A folder with no profiles.json entry (settings lost) still counts, like for the managed engine.
  mkdirSync(join(DATA, 'profiles', 'bare', 'orphan'), { recursive: true });
  const names = L.listProfileNames();
  assert.ok(names.includes('ext1') && names.includes('orphan'), names.join());
  assert.ok(!names.includes('cloak'), 'an engine folder is not a profile');
});

test('createProfile refuses to clone a template from another engine', async () => {
  // A folder written by one Chromium version must not be opened by another.
  mkdirSync(join(L.profileDir('fp-base', 'fingerprint-chromium'), 'Default'), { recursive: true });
  L.saveConf('fp-base', {});
  await assert.rejects(L.createProfile('x-clone', { engine: 'cloak' }, { template: 'fp-base' }), /runs on fingerprint-chromium.*same engine/);
  assert.equal(existsSync(join(DATA, 'profiles', 'cloak', 'x-clone')), false);
});

test('the engine store knows which profiles use an engine and what they set', () => {
  L.saveConf('ext2', { engine: 'cloak', fpSeed: 3, fpPlatform: 'windows' });
  assert.ok(L.engineStore.get('cloak').usedBy.includes('ext2'));
  assert.throws(() => L.engineStore.remove('cloak'), /used by/);
  assert.throws(() => L.engineStore.update('cloak', { args: ['--fingerprint-platform={platform}'] }), /fpSeed/);
  assert.throws(() => L.engineStore.update('cloak', { platforms: ['macos'] }), /windows/);
  L.saveConf('ext2', null);
});

test('ensureOsCookieKey never opens an external engine a second time', async () => {
  // Some engines count every start against a license; the old mock-keychain migration only concerns fingerprint-chromium.
  const dir = join(DATA, 'ck-ext');
  mkdirSync(join(dir, 'Default'), { recursive: true });
  writeFileSync(join(dir, 'Default', 'Cookies'), 'x');
  let opened = false;
  const res = await L.ensureOsCookieKey({ eng: L.engineFor({ engine: 'cloak' }), dataDir: dir, open: async () => { opened = true; }, platform: 'darwin' });
  assert.deepEqual(res, { migrated: false });
  assert.equal(opened, false);
});

test('tempConf draws only the settings the engine uses', () => {
  const rand = (min, max) => min;
  const c = tempConf({ engine: 'cloak' }, { rand });
  assert.equal(c.engine, 'cloak');
  assert.equal(c.fpSeed, 0);
  assert.ok(['macos', 'windows'].includes(c.fpPlatform), 'never a platform the engine does not offer');
  const b = tempConf({ engine: 'bare' }, { rand });
  assert.equal(b.fpSeed, undefined, 'no {seed}: nothing to draw');
  assert.equal(b.fpPlatform, undefined);
  assert.deepEqual(tempConf(b, { rand }), b, 'calling it again on its own result returns the same thing');
  assert.throws(() => tempConf({ engine: 'bare', fpSeed: 2 }), /fpSeed is not used/);
});

test('a missing binary or an unregistered engine stops the launch with a clear message', async () => {
  L.engineStore.create({ id: 'vanish', bin: FAKE });
  const rec = JSON.parse(readFileSync(L.engineStore.file, 'utf8'));
  rec.vanish.bin = join(DATA, 'uninstalled');
  writeFileSync(L.engineStore.file, JSON.stringify(rec));
  L.saveConf('v1', { engine: 'vanish' });
  await assert.rejects(L.startProfile('v1'), /External engine "vanish": .*uninstalled not found.*does not install external engines/s);
  L.saveConf('g1', { engine: 'gone' });
  await assert.rejects(L.startProfile('g1'), /engine "gone", which is not registered/);
});

test('an external profile launches with Outis\'s own flags plus the engine args', { skip: NO_SHEBANG }, async () => {
  const out = join(DATA, 'args.json');
  process.env.FAKE_ARGS_OUT = out;
  L.saveConf('run1', { engine: 'cloak', fpSeed: 11, fpPlatform: 'windows', timezone: 'Europe/Paris', locale: 'fr-FR', reopenLast: false });
  const p = await L.startProfile('run1');
  try {
    const args = JSON.parse(readFileSync(out, 'utf8'));
    assert.ok(args.includes(`--user-data-dir=${join(DATA, 'profiles', 'cloak', 'run1')}`));
    assert.ok(args.some((a) => a.startsWith('--remote-debugging-port=')));
    assert.ok(args.includes('--disk-cache-dir=' + join(tmpdir(), 'sb-cache', 'cloak', 'run1')), 'the cache is per engine too');
    for (const a of ['--fingerprint=11', '--fingerprint-platform=windows', '--fingerprint-timezone=Europe/Paris', '--x-locale=fr-FR', '--lang=fr-FR']) {
      assert.ok(args.includes(a), `${a} in ${args.join(' ')}`);
    }
    for (const a of args) {
      assert.ok(!/^--(fingerprint-brand|disable-spoofing|timezone)=/.test(a), `fingerprint-chromium flag ${a} must not reach another engine`);
    }
  } finally {
    await L.stopProfile(p);
    delete process.env.FAKE_ARGS_OUT;
  }
});

test('an external engine that exits early names itself and points at the engine, not Outis', { skip: NO_SHEBANG }, async () => {
  process.env.FAKE_EXIT = '77';
  L.saveConf('run2', { engine: 'bare', reopenLast: false });
  try {
    await assert.rejects(L.startProfile('run2'), /External engine "bare" exited early \(code 77\).*license/s);
  } finally {
    delete process.env.FAKE_EXIT;
  }
});

test('a profile that sets no platform keeps the one it announces: an engine edit cannot move it', () => {
  const usage = L.engineUsage(() => ({ a: { engine: 'e' }, b: { engine: 'other', fpPlatform: 'linux' } }));
  const rec = { label: 'E', bin: FAKE, args: ['--p={platform}'], platforms: ['linux', 'windows'] };
  // Without fpPlatform the profile claims the engine's default; dropping it from platforms would switch its OS silently.
  assert.deepEqual([...usage.needs('e', rec).platforms], [L.externalDefaultPlatform(rec)]);
  // An engine without {platform} announces nothing Outis chose, so there is nothing to protect.
  assert.deepEqual([...usage.needs('e', { ...rec, args: [] }).platforms], []);
});

test('a display name can hold spaces and accents, and is cleaned before it is stored', () => {
  const name = (n) => L.normalizeConf({ name: n }).name;
  assert.equal(name('Facebook Shop 1'), 'Facebook Shop 1');
  assert.equal(name('  two   spaces '), 'two spaces', 'stray spaces would make two names look the same');
  assert.equal(name('ö'), 'ö', 'composed form, so the same text typed two ways compares equal');
  assert.equal(name('\u{1F98A} fox'), '\u{1F98A} fox');
  assert.equal(name('x'.repeat(64)).length, 64);
  // A newline would forge a line in the text outis_list_profiles gives the model; bidi controls disguise a name.
  for (const bad of ['', '   ', 'a\nb', 'a‮b', '​', 'x'.repeat(65), 7, {}]) {
    assert.throws(() => L.normalizeConf({ name: bad }), /name must be/, JSON.stringify(bad));
  }
});

test('two names that look the same are the same name, and a name must show something', () => {
  // Pasted text can carry zero-width characters: "Shop" twice in the list would send a person into the wrong accounts.
  assert.ok(L.sameName('Sh\u200Bop', 'shop'));
  assert.ok(L.sameName('Sh\u00ADop\u2060', 'Shop'));
  assert.ok(!L.sameName('Shop', 'Shop 2'));
  assert.equal(L.cleanName('\u3164'), null, 'a Hangul filler counts as a letter but draws nothing');
  assert.equal(L.cleanName('\u2800'), null, 'a blank braille cell counts as a symbol but draws nothing');
  assert.ok(L.sameName('Shop\u28001', 'Shop 1'), 'and looks like a space inside a name');
  assert.ok(L.isReservedName('\u200Btmp-x') && L.isReservedName('\u2800tmp-x'), 'a name that reads as a temporary profile is one');
  assert.equal(L.cleanName('\u{1F468}\u200D\u{1F4BB} dev'), '\u{1F468}\u200D\u{1F4BB} dev', 'a joined emoji stays whole');
});

test('a bad name edited into profiles.json by hand never stops the profile from opening', () => {
  assert.deepEqual(L.normalizeConf({ name: 'a\nb', locale: 'ja-JP' }, { strict: false }), { locale: 'ja-JP' });
});

test('a temporary profile takes no name: it is gone when it stops', () => {
  assert.throws(() => tempConf({ name: 'Shop' }), /does not accept "name"/);
});

test('idFromName: a plain name is the id itself, any other becomes a safe folder name', () => {
  assert.equal(L.idFromName('shop-us-01', []), 'shop-us-01', 'callers that always sent a plain name get the id they asked for');
  assert.equal(L.idFromName('Facebook Shop 1', []), 'facebook-shop-1');
  assert.equal(L.idFromName('Cửa hàng Đà Nẵng', []), 'cua-hang-da-nang'); // lang-exempt: folding a Vietnamese name
  assert.equal(L.idFromName('店舗', []), 'profile', 'a script with no Latin letters still gets a folder');
  assert.equal(L.idFromName('Facebook Shop 1', ['Facebook-Shop-1', 'facebook-shop-1-2']), 'facebook-shop-1-3', 'macOS and Windows folders ignore case');
  assert.equal(L.idFromName('Tmp one', []), 'profile-tmp-one', '"tmp-" belongs to temporary profiles');
  assert.ok(L.idFromName('ö' + ' a'.repeat(31), ['o' + '-a'.repeat(31)]).length <= 64);
  // Windows opens the device instead of a folder with one of these names, whatever the extension.
  for (const [n, id] of [['C\u00f4n', 'profile-con'], ['AUX', 'profile-aux'], ['com1', 'profile-com1'], ['nul.txt', 'nul-txt']]) assert.equal(L.idFromName(n, []), id);
  assert.equal(L.idFromName('console', []), 'console');
  // Windows drops a trailing dot: "Inc." and "Inc" would be one folder, so one set of logins.
  assert.equal(L.idFromName('Inc.', ['Inc']), 'inc-2');
  assert.equal(L.idFromName('v1.2', []), 'v1.2');
  for (const n of ['../../etc', '-x', 'a/b', '. .', '--flag x']) assert.ok(L.isValidName(L.idFromName(n, [])), n);
});
