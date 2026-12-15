// Test of the launcher's compress/unpack/clone part, on fake directories; does not open a browser.
// Run: node --test src/profile/launcher.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

// The launcher reads OUTIS_DATA_DIR at module load, so the variable must be set first and the import done dynamically afterwards.
const DATA = mkdtempSync(join(tmpdir(), 'sb-launcher-test-'));
process.env.OUTIS_DATA_DIR = DATA;
// A developer's own fingerprint-chromium build would override the engine path these tests check.
delete process.env.FP_CHROMIUM_BIN;
// The pause between two launches is also read once at module load. Lowered to 20 ms so the test suite does not sit
// waiting 1.2 seconds on every startProfile call; the staggering tests pass their own gapMs.
process.env.OUTIS_LAUNCH_GAP_MS = '20';
// The polling interval for the pid of an adopted Chrome; lowered so tests do not sit waiting half a second.
process.env.OUTIS_ADOPT_WATCH_MS = '25';
const L = await import('./launcher.mjs');
const { LAST_URL_FILE, writeLastUrl } = await import('./lasturl.mjs');
const { killHint } = await import('../shared/platform.mjs');
// Chrome's SingletonLock is a symlink on macOS/Linux only; on Windows it is a locked file and the launcher does not read it.
const NO_SINGLETON_SYMLINK = process.platform === 'win32' && 'Windows has no SingletonLock symlink';

test('ROOT is the repo root, not the folder of launcher.mjs', () => {
  // forwarder/, ui/ and the default data directory (profiles/, profiles.json) all hang off ROOT; if it pointed at
  // src/profile/, the forwarder would be "not built" and every user's profiles would seem to vanish.
  assert.ok(existsSync(join(L.ROOT, 'package.json')), `ROOT=${L.ROOT} has no package.json`);
  assert.ok(existsSync(join(L.ROOT, 'forwarder', 'Cargo.toml')), `ROOT=${L.ROOT} has no forwarder/`);
});

// A minimal "profile": a few files to keep, a droppable cache directory, and one identity file.
function fakeProfile(name, { cookie = 'cookie-jar' } = {}) {
  const dir = L.profileDir(name);
  mkdirSync(join(dir, 'Default'), { recursive: true });
  mkdirSync(join(dir, 'ShaderCache'), { recursive: true });
  writeFileSync(join(dir, 'Local State'), '{"sys":"tem"}');
  writeFileSync(join(dir, 'Default', 'Cookies'), cookie);
  writeFileSync(join(dir, 'Default', 'MediaDeviceSalts'), `salt-of-${name}`);
  writeFileSync(join(dir, 'ShaderCache', 'x.bin'), 'x'.repeat(2048));
  return dir;
}

// A profile that is fully closed: stopProfile skips the CDP branch and goes straight to cleanup.
const closedProfile = (name, extra = {}) => ({
  name,
  dataDir: L.profileDir(name),
  proc: Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null }),
  ...extra,
});

before(async () => {
  mkdirSync(join(DATA, 'profiles'), { recursive: true });
  // Pin the "real" orphaned-Chrome sweep right now while run/ is still empty, so the later tests can inject
  // fake records without the real sweep (port probing, reading the machine's pids) getting in the way.
  await L.ensureAdopted();
});
after(() => rmSync(DATA, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(join(DATA, 'profiles'), { recursive: true, force: true });
  rmSync(join(DATA, 'profiles.json'), { force: true });
  rmSync(L.RUN_DIR, { recursive: true, force: true });
  mkdirSync(join(DATA, 'profiles'), { recursive: true });
});

test('normalizeConf accepts compress as a boolean and rejects anything else', () => {
  assert.deepEqual(L.normalizeConf({ compress: true }), { compress: true });
  assert.deepEqual(L.normalizeConf({ compress: false }), { compress: false });
  for (const bad of ['true', 1, {}]) {
    assert.throws(() => L.normalizeConf({ compress: bad }), /compress must be true or false/);
  }
});

test('normalizeConf accepts reopenLast as a boolean and rejects anything else', () => {
  assert.deepEqual(L.normalizeConf({ reopenLast: false }), { reopenLast: false });
  assert.deepEqual(L.normalizeConf({ reopenLast: true }), { reopenLast: true });
  assert.deepEqual(L.normalizeConf({}), {}, 'unset = on, nothing is written into the config');
  for (const bad of ['false', 0, {}]) {
    assert.throws(() => L.normalizeConf({ reopenLast: bad }), /reopenLast must be true or false/);
  }
});

test('normalizeConf accepts headless as a boolean and rejects anything else', () => {
  assert.deepEqual(L.normalizeConf({ headless: true }), { headless: true });
  assert.deepEqual(L.normalizeConf({ headless: false }), { headless: false });
  for (const bad of ['true', 1, {}]) {
    assert.throws(() => L.normalizeConf({ headless: bad }), /headless must be true or false/);
  }
});

test('launchTargets: macOS headless keeps -AppleLanguages but moves the start page to CDP', () => {
  // Headless Chrome exits with code 13 ("Multiple targets are not supported in headless mode") when argv holds more
  // than one non-switch argument, and the AppleLanguages value "(vi-VN,\"^\")" counts as one (measured, Chrome 158).
  // Dropping AppleLanguages instead leaves Intl on en-US while navigator.language says vi-VN: a mismatch.
  const apple = ['-AppleLanguages', '(vi-VN,"^")'];
  assert.deepEqual(L.launchTargets({ locale: 'vi-VN', platform: 'darwin', headless: true, startUrl: 'https://a.example/' }),
    { args: apple, navigateTo: 'https://a.example/' });
  assert.deepEqual(L.launchTargets({ locale: 'vi-VN', platform: 'darwin', headless: true, startUrl: null }),
    { args: apple, navigateTo: 'about:blank' });
  // With a window the start page stays on the command line, as before.
  assert.deepEqual(L.launchTargets({ locale: 'vi-VN', platform: 'darwin', headless: false, startUrl: null }),
    { args: [...apple, 'about:blank'], navigateTo: null });
  // No AppleLanguages to pass (no locale, or not macOS): one target, so headless keeps it on the command line too.
  assert.deepEqual(L.launchTargets({ locale: null, platform: 'darwin', headless: true, startUrl: 'https://a.example/' }),
    { args: ['https://a.example/'], navigateTo: null });
  assert.deepEqual(L.launchTargets({ locale: 'vi-VN', platform: 'linux', headless: true, startUrl: null }),
    { args: ['about:blank'], navigateTo: null });
});

test('tempConf accepts headless: a one-off scrape is the typical use of both', () => {
  assert.equal(L.tempConf({ headless: true }).headless, true);
  assert.equal('headless' in L.tempConf({}), false, 'unset stays unset, so the default (a window) applies');
});

test('startUrlFor: reopens the last URL by default; turning it off clears the remembered URL; a temporary profile never does', () => {
  const dir = fakeProfile('reopen');
  writeLastUrl(dir, 'https://shop.example/cart');
  assert.equal(L.startUrlFor(dir, {}), 'https://shop.example/cart');
  assert.equal(L.startUrlFor(dir, { reopenLast: true }), 'https://shop.example/cart');
  assert.equal(L.startUrlFor(dir, {}, { temp: true }), null);
  assert.equal(existsSync(join(dir, LAST_URL_FILE)), true, 'a temporary profile does not touch the file');
  assert.equal(L.startUrlFor(dir, { reopenLast: false }), null);
  assert.equal(existsSync(join(dir, LAST_URL_FILE)), false, 'turned off means browsing history is not kept');
  assert.equal(L.startUrlFor(dir, {}), null, 'turning it back on later does not open the stale URL');
});

test('startUrlFor: a page handed over by a reopen wins, for temporary profiles and with reopenLast off too', () => {
  const dir = fakeProfile('reopen-2');
  writeLastUrl(dir, 'https://shop.example/old');
  // Reopening a headless run with a window must land on the checkpoint it was stuck on, not on an older page.
  assert.equal(L.startUrlFor(dir, {}, { override: 'https://shop.example/checkpoint' }), 'https://shop.example/checkpoint');
  assert.equal(L.startUrlFor(dir, { reopenLast: false }, { override: 'https://shop.example/checkpoint' }), 'https://shop.example/checkpoint');
  // Only a web page: anything else would reach Chrome's argv, so it falls back to the usual rule.
  assert.equal(L.startUrlFor(dir, {}, { override: '--remote-debugging-address=0.0.0.0' }), 'https://shop.example/old');
});

test('stopProfile stops tracking the URL before closing', async () => {
  fakeProfile('stop-me');
  let stopped = 0;
  await L.stopProfile(closedProfile('stop-me', { urlTracker: { stop: () => stopped++ } }));
  assert.equal(stopped, 1);
});

test('the last URL travels with the archive when compressing, but not into a profile cloned from a template', async () => {
  const dir = fakeProfile('template-url');
  L.saveConf('template-url', { compress: true });
  writeLastUrl(dir, 'https://a.example/');
  await L.stopProfile(closedProfile('template-url', { compress: true }));
  assert.equal(existsSync(dir), false);
  await L.restoreIfArchived(dir);
  assert.equal(L.startUrlFor(dir, {}), 'https://a.example/');

  await L.createProfile('child-url', {}, { template: 'template-url' });
  assert.equal(existsSync(join(L.profileDir('child-url'), LAST_URL_FILE)), false);
});

test('stopProfile with compress: exactly one archive file remains, the directory disappears', async () => {
  const dir = fakeProfile('pz');
  L.saveConf('pz', { compress: true });
  const res = await L.stopProfile(closedProfile('pz', { compress: true }));

  assert.equal(existsSync(dir), false, 'the profile directory must be deleted after compressing');
  assert.ok(existsSync(res.archive), 'there must be an archive file');
  assert.equal(res.archive.startsWith(dir), true, 'the archive sits next to the directory, with the same name prefix');
  // cleanProfile runs before compressing so the cache is not packed in.
  assert.ok(res.srcBytes < 2048, `the cache must be dropped before compressing, srcBytes=${res.srcBytes}`);

  // The archive file must NOT be counted as a separate profile, and the profile must still be in the list.
  assert.deepEqual(L.listProfileNames(), ['pz']);
  const info = L.profileInfo('pz');
  assert.equal(info.archived, true);
  assert.equal(info.sizeBytes, res.archiveBytes);
});

test('without compress the directory is kept as it is', async () => {
  const dir = fakeProfile('pk');
  L.saveConf('pk', {});
  assert.equal(await L.stopProfile(closedProfile('pk')), null);
  assert.equal(existsSync(join(dir, 'Default', 'Cookies')), true);
  assert.equal(L.profileInfo('pk').archived, false);
});

test('restoreIfArchived unpacks the exact content and then deletes the archive', async () => {
  const dir = fakeProfile('pr');
  const { archive } = await L.archiveAndRemove(dir);

  const res = await L.restoreIfArchived(dir);
  assert.ok(res, 'it must really unpack');
  assert.equal(existsSync(archive), false, 'after unpacking the archive is deleted');
  assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'cookie-jar');
  assert.equal(readFileSync(join(dir, 'Local State'), 'utf8'), '{"sys":"tem"}');

  // With no archive it is a no-op and touches nothing.
  assert.equal(await L.restoreIfArchived(dir), null);
  assert.equal(existsSync(join(dir, 'Default', 'Cookies')), true);
});

test('when the directory is still there, it is not unpacked over: the copy in the directory is the newest', async () => {
  const dir = fakeProfile('pm', { cookie: 'old' });
  const { archive } = await L.archiveAndRemove(dir);
  // Simulate the last close having finished compressing but not yet deleting the directory, and then the next session writing more.
  fakeProfile('pm', { cookie: 'new' });

  assert.equal(await L.restoreIfArchived(dir), null);
  assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'new');
  assert.equal(existsSync(archive), true, 'the old archive is still there, the next close will overwrite it');
});

test('a broken archive: the error says which file, and the file is not deleted', async () => {
  const dir = L.profileDir('ph');
  mkdirSync(dirname(dir), { recursive: true });
  const archive = `${dir}.tar.zst`;
  writeFileSync(archive, 'this-is-not-an-archive');

  await assert.rejects(L.restoreIfArchived(dir), (e) => {
    assert.match(e.message, /Could not unpack the profile/);
    assert.match(e.message, /ph\.tar\.zst/);
    return true;
  });
  assert.equal(existsSync(archive), true, 'the broken archive must be kept, it is the only copy');
});

test('startProfile unpacks before opening; a missing engine gives an engine error and does not lose data', async () => {
  const dir = fakeProfile('ps');
  await L.archiveAndRemove(dir);
  L.saveConf('ps', { engine: 'fingerprint-chromium' });

  // This engine has no binary on the test machine, so startProfile stops even before the unpack step. The message
  // must say how to get it, not just print a path the user never chose.
  await assert.rejects(L.startProfile('ps'), /fingerprint-chromium is not installed yet.*FP_CHROMIUM_BIN/s);
  assert.equal(existsSync(`${dir}.tar.zst`) || existsSync(`${dir}.tar.gz`), true);
});

test('the engine path follows an install made after the launcher loaded', () => {
  // The app downloads fingerprint-chromium in the background after start-up; profiles opened afterwards must use it
  // without restarting the server.
  const dir = join(DATA, 'engines', 'fingerprint-chromium');
  assert.equal(L.ENGINE.bin, join(dir, 'not-installed'), 'nothing installed yet');
  mkdirSync(join(dir, '1.0', 'pkg'), { recursive: true });
  writeFileSync(join(dir, '1.0', 'pkg', 'chrome'), '');
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ version: '1.0', bin: '1.0/pkg/chrome' }));
  try {
    assert.equal(L.ENGINE.bin, join(dir, '1.0', 'pkg', 'chrome'));
  } finally {
    rmSync(join(DATA, 'engines'), { recursive: true, force: true });
  }
});

test('createProfile with a template: clones the content, drops the cache, changes the identity', async () => {
  fakeProfile('base');
  L.saveConf('base', {});
  await L.createProfile('copy', { locale: 'vi-VN' }, { template: 'base' });

  const dir = L.profileDir('copy');
  assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'cookie-jar', 'the cookie must come along');
  assert.equal(existsSync(join(dir, 'ShaderCache')), false, 'rebuildable caches are not copied');
  assert.equal(existsSync(join(dir, 'Default', 'MediaDeviceSalts')), false, 'the identity must be deleted');
  assert.deepEqual(L.confOf('copy'), { locale: 'vi-VN' });
  assert.deepEqual(L.listProfileNames(), ['base', 'copy']);
});

test('createProfile with a missing template: reports an error and leaves no half-built directory', async () => {
  await assert.rejects(L.createProfile('copy', {}, { template: 'missing' }), /Template not found/);
  assert.equal(existsSync(L.profileDir('copy')), false);
  assert.equal(L.confOf('copy').locale, undefined);
  const root = dirname(L.profileDir('copy'));
  assert.deepEqual(existsSync(root) ? readdirSync(root) : [], []);
});

test('full lifecycle: create from a template, compress, unpack, content unchanged', async () => {
  fakeProfile('template');
  L.saveConf('template', {});
  await L.createProfile('work', { compress: true }, { template: 'template' });
  // The "running" session writes one more thing, then closes.
  const dir = L.profileDir('work');
  writeFileSync(join(dir, 'Default', 'Cookies'), 'after-a-session');
  await L.stopProfile(closedProfile('work', { compress: true }));
  assert.equal(existsSync(dir), false);

  await L.restoreIfArchived(dir);
  assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'after-a-session');
  assert.equal(existsSync(join(dir, 'Default', 'MediaDeviceSalts')), false);
});

// --- canLaunch: a pure function, touches neither the real machine nor Chrome ----------------
const GB = 1024 ** 3;
// Pass perProfileBytes and max in every case so the test does not depend on the OUTIS_* of the machine running it.
const room = (extra) => L.canLaunch({ perProfileBytes: GB, max: 8, ...extra });

test('canLaunch: allows the launch when there is room', () => {
  assert.deepEqual(room({ running: 2, totalBytes: 32 * GB, freeBytes: 20 * GB }), { ok: true });
});

test('canLaunch: out of RAM is refused and says what to do', () => {
  const res = room({ running: 4, totalBytes: 8 * GB, freeBytes: 0.2 * GB });
  assert.equal(res.ok, false);
  assert.match(res.reason, /RAM is usable/);
  assert.match(res.reason, /Close some open profiles/);
});

test('canLaunch: freemem() is low but the estimate from totalmem is still enough, so allow the launch', () => {
  // Exactly the situation measured on this machine: 16 GB, two profiles running, freemem() reporting 0.26 GB.
  assert.deepEqual(room({ running: 2, totalBytes: 16 * GB, freeBytes: 0.26 * GB }), { ok: true });
});

test('canLaunch: hitting the hard cap is refused even when RAM is spare', () => {
  const res = room({ running: 8, totalBytes: 64 * GB, freeBytes: 40 * GB });
  assert.equal(res.ok, false);
  assert.match(res.reason, /OUTIS_MAX_PROFILES=8/);
});

test('canLaunch: when no profile is running, always allow the launch', () => {
  // A machine completely out of RAM and a hard cap set to 0 must still not lock the user out of their first profile.
  assert.deepEqual(L.canLaunch({ running: 0, totalBytes: 0, freeBytes: 0, perProfileBytes: GB, max: 0 }), { ok: true });
});

// --- Staggered launch queue --------------------------------------------------
// A fake "open" function is injected so Chrome is not needed; the clock and the sleep are fake too, so what is checked is
// how long the nth launch asks to back off before starting, and not a test sitting there really waiting.
function fakeQueue(open, { gapMs = 1000 } = {}) {
  const slept = [];
  const book = new Map();
  const q = L.createLaunchQueue(open, {
    gapMs,
    book,
    now: () => 10_000, // standing still: the next slot depends only on gapMs
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  });
  return { q, slept, book };
}

test('the pause comes from OUTIS_LAUNCH_GAP_MS', () => {
  assert.equal(L.LAUNCH_GAP_MS, 20);
});

test('queue: parallel calls are staggered, and everyone gets their own profile', async () => {
  const order = [];
  const { q, slept } = fakeQueue(async (name) => {
    order.push(name);
    return { name };
  });

  const names = ['a', 'b', 'c', 'd'];
  const got = await Promise.all(names.map((n) => q(n)));

  assert.deepEqual(got.map((p) => p.name), names, 'each call must receive its own profile');
  assert.deepEqual(order, names, 'opened in call order');
  assert.deepEqual(slept, [1000, 2000, 3000], 'the first goes right away, each later one backs off by one more pause');
});

test('queue: one failed launch does not break another launch', async () => {
  const { q, slept, book } = fakeQueue(async (name) => {
    if (name === 'bad') throw new Error('Chrome failed to start');
    return { name };
  });

  const res = await Promise.allSettled([q('a'), q('bad'), q('b')]);
  assert.deepEqual(res.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.match(res[1].reason.message, /Chrome failed to start/);
  assert.equal(res[2].value.name, 'b', 'the one queued behind the failure still opens');
  assert.deepEqual(slept, [1000, 2000], 'the failure in the middle does not shift the later one\'s slot');
  assert.deepEqual([...book.keys()], ['a', 'b'], 'the name of the failed launch must be returned to the register');
});

test('queue: the same name only opens once, and both callers share the result', async () => {
  let opened = 0;
  const { q, slept, book } = fakeQueue(async (name) => {
    opened += 1;
    return { name };
  });

  const first = q('p');
  const second = q('p');
  assert.equal(book.size, 1, 'one name holds only one place in the line');
  assert.deepEqual(slept, [], 'a repeated-name call asks for no new slot so nobody has to pause');

  const [a, b] = await Promise.all([first, second]);
  assert.equal(opened, 1, 'a second Chrome must not be spawned for the same user-data-dir');
  assert.equal(a, b, 'both callers receive the very same profile');
});

test('queue: a failed launch returns the name, and it can be opened again later', async () => {
  let attempt = 0;
  const { q, book } = fakeQueue(async (name) => {
    attempt += 1;
    if (attempt === 1) throw new Error('first attempt failed');
    return { name, attempt };
  });

  await assert.rejects(q('p'), /first attempt failed/);
  assert.equal(book.size, 0, 'one failure must not lock that name for good');
  assert.equal((await q('p')).attempt, 2);
});

test('queue with a real clock: the later launch comes exactly one pause after the previous one', async () => {
  const at = [];
  const q = L.createLaunchQueue(
    async (name) => {
      at.push(performance.now());
      return { name };
    },
    { gapMs: 100, book: new Map() },
  );

  await Promise.all(['a', 'b', 'c'].map((n) => q(n)));
  assert.equal(at.length, 3);
  // Slack for the timer: on Windows the clock ticks every ~15.6 ms and libuv starts a timer from its cached loop time,
  // so a 100 ms sleep can measure as ~85 ms.
  assert.ok(at[1] - at[0] >= 80, `two launches are ${Math.round(at[1] - at[0])} ms apart`);
  assert.ok(at[2] - at[1] >= 80, `two launches are ${Math.round(at[2] - at[1])} ms apart`);
});

test('startProfile: two calls with the same name are the same launch, and a failure does not leave the name in the register', async () => {
  // This engine has no binary on the test machine so the launch fails right away, which is just enough to examine the queue
  // without opening a real Chrome.
  L.saveConf('pq', { engine: 'fingerprint-chromium' });
  const [a, b] = await Promise.allSettled([L.startProfile('pq'), L.startProfile('pq')]);

  assert.equal(a.status, 'rejected');
  assert.equal(b.status, 'rejected');
  assert.equal(a.reason, b.reason, 'the same error means the same launch, not two');
  assert.deepEqual(L.runningProfiles(), [], 'a failed launch does not keep the name in the register');
});

// --- Adopting orphaned Chromes -----------------------------------------------
// planAdoption is a pure function: the three functions that ask the real machine (pid alive, connect CDP, read SingletonLock) are all
// injected, so every scenario below can be built without Chrome.
const rec = (name, extra = {}) => ({
  name,
  pid: 4242,
  cdpPort: 51234,
  wsUrl: `ws://127.0.0.1:51234/devtools/browser/uuid-of-${name}`,
  dataDir: L.profileDir(name),
  cacheDir: join(DATA, 'cache', name),
  compress: false,
  ...extra,
});

const probes = ({ alive = () => true, cdp = async () => null, lock = () => null } = {}) => ({
  isAlive: alive,
  probeCdp: cdp,
  singletonPid: lock,
});

const waitFor = async (fn, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return fn();
};

// A port that surely nobody is listening on: opened and closed right away, and the operating system does not hand it out again immediately.
const closedPort = async () => {
  const { createServer } = await import('node:net');
  const srv = createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
};

// SingletonLock points at a name that does not exist on disk, so existsSync (which follows the symlink)
// always says "absent". lstat is required.
const hasLock = (dir) => !!lstatSync(join(dir, 'SingletonLock'), { throwIfNoEntry: false });

const lockFor = (name, pid) => {
  const dir = L.profileDir(name);
  mkdirSync(dir, { recursive: true });
  symlinkSync(`some-machine-${pid}`, join(dir, 'SingletonLock'));
  return dir;
};

test('adopt: the pid is alive and the CDP port returns the same old wsUrl', async () => {
  const r = rec('pa');
  const asked = [];
  const res = await L.planAdoption([r], probes({
    cdp: async (port) => {
      asked.push(port);
      return { wsUrl: r.wsUrl };
    },
  }));
  assert.deepEqual(res.adopt, [r]);
  assert.deepEqual(res.hold, []);
  assert.deepEqual(res.drop, []);
  assert.deepEqual(asked, [51234], 'it must ask the CDP port that was recorded, not guess');
});

test('drop a record whose pid is dead, and do not even probe its port', async () => {
  let doCdp = 0;
  const res = await L.planAdoption([rec('pb')], probes({
    alive: () => false,
    cdp: async () => {
      doCdp += 1;
      return null;
    },
  }));
  assert.deepEqual(res.adopt, []);
  assert.equal(res.drop.length, 1);
  assert.match(res.drop[0].reason, /pid 4242 is dead/);
  assert.equal(doCdp, 0, 'once the pid is dead that port may already belong to someone else, do not connect to it');
});

test('pid reused by another process: alive but CDP silent means do NOT adopt', async () => {
  const res = await L.planAdoption([rec('pc')], probes({ alive: () => true, cdp: async () => null }));
  assert.deepEqual(res.adopt, []);
  assert.deepEqual(res.hold, []);
  assert.match(res.drop[0].reason, /is not this profile's Chrome/);
});

test('a heavier kind of pid reuse: the old port now belongs to a different Chrome, still do NOT adopt', async () => {
  // Exactly why the wsUrl must be compared, and not just "does anyone answer on that port": this string
  // carries a UUID generated fresh for each run of the browser.
  const res = await L.planAdoption([rec('pd')], probes({
    cdp: async () => ({ wsUrl: 'ws://127.0.0.1:51234/devtools/browser/another-chrome' }),
  }));
  assert.deepEqual(res.adopt, []);
  assert.match(res.drop[0].reason, /different browser/);
});

test('a frozen Chrome: CDP silent but SingletonLock still belongs to that pid, so keep it and do not drop', async () => {
  const r = rec('pe');
  const res = await L.planAdoption([r], probes({ cdp: async () => null, lock: () => r.pid }));
  assert.deepEqual(res.adopt, []);
  assert.deepEqual(res.drop, [], 'the record must not be dropped: a real Chrome is still holding the user-data-dir');
  assert.equal(res.hold.length, 1);
  assert.match(res.hold[0].reason, /SingletonLock/);
});

test('a record with missing fields or wrong types is dropped, does not throw', async () => {
  const malformed = [
    null,
    'not-an-object',
    {},
    rec('pf', { name: '..' }),
    rec('pf', { pid: -1 }),
    rec('pf', { cdpPort: 99999 }),
    rec('pf', { wsUrl: 'http://127.0.0.1:1' }),
    rec('pf', { dataDir: '' }),
  ];
  const res = await L.planAdoption(malformed, probes({ cdp: async () => ({ wsUrl: 'ws://a/b' }) }));
  assert.deepEqual(res.adopt, []);
  assert.equal(res.drop.length, malformed.length);
  for (const d of res.drop) assert.match(d.reason, /corrupt record/);
});

test('readRecords: broken JSON, a leftover temp file, a mismatched name: skipped, does not bring down startup', () => {
  L.writeRecord(rec('pg'));
  mkdirSync(L.RUN_DIR, { recursive: true });
  writeFileSync(join(L.RUN_DIR, 'ph.json'), '{"name":"ph", this is garbage');
  writeFileSync(join(L.RUN_DIR, 'pi.json'), JSON.stringify(rec('other-name')));
  writeFileSync(join(L.RUN_DIR, 'pj.json.tmp'), JSON.stringify(rec('pj')));
  writeFileSync(join(L.RUN_DIR, 'misc.txt'), 'hello');

  const got = L.readRecords();
  assert.deepEqual(got.map((r) => r.name), ['pg'], 'only the healthy record may be read');
  assert.equal(L.recordProblem(got[0]), null);
});

test('atomic write by mechanism: writes a temp file then renames, instead of opening the destination file to overwrite it', { skip: process.platform === 'win32' && 'Windows refuses to rename over a read-only file' }, () => {
  L.writeRecord(rec('pv'));
  const file = join(L.RUN_DIR, 'pv.json');
  // This is where the two ways of writing are told apart decisively: with a read-only destination file, writing DIRECTLY into it is
  // EACCES, while a rename over it still works (rename needs permission on the DIRECTORY, not the file). The
  // kill -9 test below is end-to-end evidence but depends on timing luck; this test does not.
  chmodSync(file, 0o400);
  L.writeRecord(rec('pv', { pid: 777 }));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 777, 'it must be overwritable by rename');
  assert.deepEqual(readdirSync(L.RUN_DIR).filter((f) => f.endsWith('.tmp')), [], 'no temp file left behind');
});

test('writing a record is atomic: kill -9 midway leaves no half-written file', async () => {
  // Really kill in the middle of a continuous write loop. Catching the exact moment of truncation is a matter of
  // luck, so this test stands guard: after each SIGKILL the destination file is still readable and the fragment of the
  // interrupted write (the .tmp file) does not get into the list.
  const script = join(DATA, 'write-continuously.mjs');
  writeFileSync(
    script,
    [
      'process.env.OUTIS_DATA_DIR = process.argv[2];',
      "const L = await import(process.argv[3]);",
      "const pad = 'x'.repeat(200_000);",
      'for (let i = 0; ; i++) {',
      "  L.writeRecord({ name: 'pw', pid: 1, cdpPort: 1, wsUrl: 'ws://127.0.0.1:1/devtools/browser/u',",
      "    dataDir: '/tmp/d', pad: pad.slice(0, (i * 9973) % 200_000) });",
      '}',
    ].join('\n'),
  );
  const moduleUrl = new URL('./launcher.mjs', import.meta.url).href;

  for (let attempt = 0; attempt < 3; attempt++) {
    const child = spawn(process.execPath, [script, DATA, moduleUrl], { stdio: 'ignore' });
    const exited = new Promise((r) => child.once('exit', r));
    // Wait until it has finished writing the first record and only then kill, rather than a hard timer: when the machine is busy
    // Node takes long to start, and a hard timer would kill before even the first write and the test would become meaningless.
    assert.ok(await waitFor(() => existsSync(join(L.RUN_DIR, 'pw.json'))), 'the child must manage to write the first record');
    await new Promise((r) => setTimeout(r, 15 + attempt * 20)); // lands in the middle of a later write
    child.kill('SIGKILL');
    await exited;

    // The destination file must always be readable: either the old version or the new one, never a half-written one.
    const file = join(L.RUN_DIR, 'pw.json');
    assert.equal(existsSync(file), true, `attempt ${attempt}: there must be a record`);
    const doc = JSON.parse(readFileSync(file, 'utf8')); // throwing here means the write is not atomic
    assert.equal(doc.name, 'pw');
    assert.equal(L.recordProblem(doc), null);
    // A fragment of an interrupted write (if any) must not get into the list.
    assert.deepEqual(L.readRecords().map((r) => r.name), ['pw']);
  }
  rmSync(join(L.RUN_DIR, 'pw.json'), { force: true });
});

test('startup sweep: drops dead records, deletes the record file and cleans up an orphaned SingletonLock', { skip: NO_SINGLETON_SYMLINK }, async () => {
  const dir = lockFor('pk', 999999);
  L.writeRecord(rec('pk', { pid: 999999, dataDir: dir }));

  const book = new Map();
  const res = await L.adoptOrphans({
    records: L.readRecords(), names: [], book,
    isAlive: () => false, probeCdp: async () => null, lockPid: () => 999999,
  });

  assert.deepEqual(res.adopted, []);
  assert.deepEqual(res.dropped.map((d) => d.name), ['pk']);
  assert.equal(existsSync(join(L.RUN_DIR, 'pk.json')), false, 'the dead record must be deleted');
  assert.equal(hasLock(dir), false, 'the orphaned lock must be cleaned up');
  assert.equal(book.size, 0);
});

test('startup sweep: a lock whose pid is STILL ALIVE is not touched', { skip: NO_SINGLETON_SYMLINK }, async () => {
  const dir = lockFor('pl', process.pid);
  L.writeRecord(rec('pl', { pid: process.pid, dataDir: dir }));

  const res = await L.adoptOrphans({
    records: L.readRecords(), names: [], book: new Map(),
    isAlive: () => true, probeCdp: async () => null, lockPid: () => process.pid,
  });

  assert.deepEqual(res.adopted, []);
  assert.deepEqual(res.held.map((h) => h.name), ['pl']);
  assert.equal(existsSync(join(L.RUN_DIR, 'pl.json')), true, 'if it is not certainly dead, keep the record');
  assert.equal(hasLock(dir), true, 'the lock of a live Chrome must not be deleted');
});

test('with no record but a live SingletonLock (a crash while Chrome was coming up), it must be kept too', { skip: NO_SINGLETON_SYMLINK }, async () => {
  lockFor('pn', process.pid);
  const res = await L.adoptOrphans({
    records: [], names: ['pn'], book: new Map(),
    isAlive: () => true, lockPid: () => process.pid,
  });
  assert.deepEqual(res.held.map((h) => h.name), ['pn']);
  assert.ok(L.heldNames().includes('pn'));
});

test('startProfile refuses to open when the profile is being held, and says the pid and how to clear it', { skip: NO_SINGLETON_SYMLINK }, async () => {
  const dir = lockFor('po', process.pid);
  const port = await closedPort();
  L.writeRecord(rec('po', { pid: process.pid, dataDir: dir, cdpPort: port }));
  await L.adoptOrphans({
    records: L.readRecords(), names: [], book: new Map(),
    isAlive: () => true, probeCdp: async () => null, lockPid: () => process.pid,
  });

  // This time use the real probe functions: the port is closed so CDP is silent, while the real SingletonLock still points at a live pid.
  await assert.rejects(L.startProfile('po'), (e) => {
    assert.match(e.message, /Not opening a second Chrome/);
    assert.match(e.message, new RegExp(killHint(process.pid, process.platform)));
    return true;
  });
});

test('once adopted, startProfile returns that same old session, and when Chrome dies it drops out of the register by itself', async () => {
  // A real process stands in for Chrome: it has a real pid to ask alive/dead, and can be killed.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  const r = rec('pt', { pid: child.pid, proxyPort: 40404 });
  L.writeRecord(r);

  const res = await L.adoptOrphans({
    records: L.readRecords(), names: [],
    isAlive: () => true, probeCdp: async () => ({ wsUrl: r.wsUrl }), probeProxy: async () => true,
  });
  assert.deepEqual(res.adopted, ['pt']);
  assert.ok(L.runningProfiles().includes('pt'), 'it must be in the `live` register like a normal profile');

  // This is what blocks a second Chrome: the queue sees the name already in the register and returns the old session.
  const p = await L.startProfile('pt');
  assert.equal(p.name, 'pt');
  assert.equal(p.adopted, true);
  assert.equal(p.wsUrl, r.wsUrl);
  assert.equal(p.proc.pid, child.pid, 'freeze/stop use this pid');
  assert.equal(p.proxyPort, 40404);
  assert.equal(p.proxyAlive, true, 'if the old forwarder is alive, reuse the old port and do not open a second one');

  child.kill('SIGKILL');
  assert.ok(await waitFor(() => !L.runningProfiles().includes('pt')), 'when the pid dies it must be removed from the register');
  assert.equal(existsSync(join(L.RUN_DIR, 'pt.json')), false, 'and the record is removed too');
});

test('an orphaned forwarder that has died: the adopted profile is marked as having lost its proxy route', async () => {
  const r = rec('pu', { pid: process.pid, proxyPort: 40405 });
  const book = new Map();
  await L.adoptOrphans({
    records: [r], names: [], book,
    isAlive: () => true, probeCdp: async () => ({ wsUrl: r.wsUrl }), probeProxy: async () => false,
  });
  const p = await book.get('pu');
  assert.equal(p.proxyAlive, false);
  // If the old forwarder cannot be reached there are no numbers to show either; proxyStats must not throw.
  assert.equal(await L.proxyStats('pu'), null);
});

test("'auto' with no proxy follows the machine and does not throw", async () => {
  const { machineLocale, normalizeLocale } = await import('./launcher.mjs');

  // The UI's "New profile" template pre-fills `auto` for both timezone and language, and most
  // test profiles have no proxy. Previously the application's most default path
  // ended in an error; now it must produce a usable value.
  const machine = machineLocale();
  assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: machine.timezone }), 'must be an IANA name that Chrome accepts');
  assert.match(machine.locale, /^[A-Za-z]{2,3}-[A-Za-z0-9]{2,8}$/, 'Chrome needs the language-REGION form');

  // ICU returns all kinds of forms; normalizing must cut the extension suffix and fill in a missing region.
  assert.equal(normalizeLocale('vi-VN'), 'vi-VN');
  assert.equal(normalizeLocale('en-US-u-ca-gregory'), 'en-US', 'cuts the -u- suffix');
  assert.equal(normalizeLocale('ja'), 'ja-JP', 'a missing region is inferred');
  assert.equal(normalizeLocale('not a locale'), 'en-US', 'if broken, fall back to the default, do not throw');
});

// ── Cookie encryption key ────────────────────────────────────────────────────────────────────────

test('cookieKeyMode: a new profile is os, an old profile that has Cookies but no marker is mock', () => {
  const fresh = L.profileDir('ck-new');
  mkdirSync(fresh, { recursive: true });
  assert.equal(L.cookieKeyMode(fresh), 'os');
  const legacy = fakeProfile('ck-old');
  assert.equal(L.cookieKeyMode(legacy), 'mock');
  writeFileSync(join(legacy, L.COOKIE_KEY_MARKER), 'os\n');
  assert.equal(L.cookieKeyMode(legacy), 'os');
});

test('cookieToParam: host-only is written with url, a domain cookie keeps its domain, a session cookie has no expires', () => {
  const hostOnly = L.cookieToParam({ name: 'a', value: '1', domain: 'm.facebook.com', path: '/x', secure: true, httpOnly: true, session: false, expires: 2e9, sameSite: 'None', priority: 'Medium' });
  assert.equal(hostOnly.url, 'https://m.facebook.com/x');
  assert.equal(hostOnly.domain, undefined, 'setting domain would widen the cookie scope to every subdomain');
  assert.equal(hostOnly.expires, 2e9);
  assert.equal(hostOnly.sameSite, 'None');
  const param = L.cookieToParam({ name: 'c_user', value: '9', domain: '.facebook.com', path: '/', secure: true, httpOnly: false, session: true, expires: -1 });
  assert.equal(param.domain, '.facebook.com');
  assert.equal(param.url, undefined);
  assert.equal(param.expires, undefined, 'a session cookie given an expires becomes a persistent cookie');
  assert.equal(L.cookieToParam({ name: 'p', value: '1', domain: 'x.com', path: '/', partitionKeyOpaque: true }), null);
});

// Fake Chrome: a cookie jar where each "key" (mock/os) can read only its own part, like the real Chrome;
// opening with a different key shows no cookies at all.
function fakeChrome({ cookies, failSet = false }) {
  const jar = { mock: cookies.map((c) => ({ ...c })), os: [] };
  const calls = [];
  const open = async (_eng, _dir, _cache, mock) => {
    const k = mock ? 'mock' : 'os';
    calls.push(k);
    return {
      cdp: {
        send: async (m, p) => {
          if (m === 'Storage.getCookies') return { cookies: jar[k].map((c) => ({ ...c })) };
          if (m === 'Storage.setCookies') {
            for (const c of p.cookies) {
              if (failSet && c.name === 'broken') continue;
              jar[k].push({ ...c, domain: c.domain ?? new URL(c.url).hostname, session: c.expires === undefined });
            }
            return {};
          }
          throw new Error(m);
        },
      },
      close: async () => {},
    };
  };
  return { open, jar, calls };
}

test('ensureOsCookieKey: a new profile only gets the marker written, Chrome is not opened', async () => {
  const dir = L.profileDir('ck-blank');
  mkdirSync(dir, { recursive: true });
  const f = fakeChrome({ cookies: [] });
  assert.deepEqual(await L.ensureOsCookieKey({ dataDir: dir, open: f.open }), { migrated: false });
  assert.deepEqual(f.calls, []);
  assert.equal(readFileSync(join(dir, L.COOKIE_KEY_MARKER), 'utf8').trim(), 'os');
});

test('ensureOsCookieKey: an old profile has its cookies migrated to the Keychain, leaving no backup copy', async () => {
  const dir = fakeProfile('ck-migrate');
  const f = fakeChrome({ cookies: [
    { name: 'c_user', value: '9', domain: '.facebook.com', path: '/', secure: true, httpOnly: false, session: false, expires: 2e9 },
    { name: 'sid', value: 'x', domain: 'accounts.google.com', path: '/', secure: true, httpOnly: true, session: true, expires: -1 },
  ] });
  const r = await L.ensureOsCookieKey({ dataDir: dir, open: f.open, platform: 'darwin' });
  assert.deepEqual(r, { migrated: true, cookies: 2 });
  assert.deepEqual(f.calls, ['mock', 'os'], 'read with the old key first, write with the Keychain after');
  assert.deepEqual(f.jar.os.map((c) => c.name).sort(), ['c_user', 'sid']);
  assert.equal(L.cookieKeyMode(dir), 'os');
  assert.ok(!readdirSync(join(dir, 'Default')).some((n) => n.includes('sb-mock-backup')), 'a backup using the fixed key = plain text');
  // The next launch does not migrate again.
  assert.deepEqual(await L.ensureOsCookieKey({ dataDir: dir, open: f.open, platform: 'darwin' }), { migrated: false });
  assert.deepEqual(f.calls, ['mock', 'os']);
});

test('ensureOsCookieKey: off macOS there is no mock keychain to migrate from, so an existing profile is only marked', async () => {
  // --use-mock-keychain is a macOS-only switch: a Windows (DPAPI) or Linux (Secret Service) profile was never encrypted
  // with the fixed key, and opening Chrome twice to "migrate" it would only slow every first launch.
  for (const platform of ['win32', 'linux']) {
    const dir = fakeProfile(`ck-${platform}`);
    const f = fakeChrome({ cookies: [] });
    assert.deepEqual(await L.ensureOsCookieKey({ dataDir: dir, open: f.open, platform }), { migrated: false });
    assert.deepEqual(f.calls, [], `${platform}: Chrome must not be opened`);
    assert.equal(L.cookieKeyMode(dir), 'os');
  }
});

test('ensureOsCookieKey: when writing back misses cookies, the Cookies file is restored to its original state and an error is thrown', async () => {
  const dir = fakeProfile('ck-broken', { cookie: 'original-content' });
  const f = fakeChrome({ cookies: [
    { name: 'ok', value: '1', domain: '.a.com', path: '/', secure: true, httpOnly: false, session: true, expires: -1 },
    { name: 'broken', value: '2', domain: '.a.com', path: '/', secure: true, httpOnly: false, session: true, expires: -1 },
  ], failSet: true });
  // The real Chrome overwrites the Cookies file during the migration; simulate that.
  const open = async (...a) => {
    const b = await f.open(...a);
    writeFileSync(join(dir, 'Default', 'Cookies'), 'overwritten');
    return b;
  };
  await assert.rejects(L.ensureOsCookieKey({ dataDir: dir, open, platform: 'darwin' }), /left unchanged: 1\/2 cookies/);
  assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'original-content');
  assert.equal(L.cookieKeyMode(dir), 'mock', 'if the migration did not finish, the next launch must retry from the old key');
  assert.ok(!readdirSync(join(dir, 'Default')).some((n) => n.includes('sb-mock-backup')));
});

// ── Encrypted archives at rest ───────────────────────────────────────────────────────────────────

test('archive: with the vault open it compresses with encryption and leaves no plain copy; without the key it does not unpack and keeps the archive intact', async () => {
  const { randomBytes } = await import('node:crypto');
  const key = randomBytes(32);
  const dir = fakeProfile('enc1', { cookie: 'session-cookie-VERY-PRECIOUS' });
  L.setArchiveKeySource(() => key);
  try {
    const res = await L.archiveAndRemove(dir);
    assert.ok(res.archive.endsWith('.tar.sbenc'));
    assert.equal(res.encrypted, true);
    assert.ok(!existsSync(dir));
    assert.deepEqual(readdirSync(dirname(L.profileDir('enc1'))).filter((n) => n.startsWith('enc1')), ['enc1.tar.sbenc'], 'no plain compressed copy is left');
    assert.ok(L.listProfileNames().includes('enc1'), 'an encrypted compressed profile is still in the list');
    assert.equal(L.profileInfo('enc1').archived, true);

    L.setArchiveKeySource(() => null);
    await assert.rejects(L.restoreIfArchived(dir), /unlock the credential vault first/);
    L.setArchiveKeySource(() => randomBytes(32));
    await assert.rejects(L.restoreIfArchived(dir), /Wrong key or the file has been modified/);
    assert.ok(existsSync(`${dir}.tar.sbenc`), 'when unpacking fails the archive remains intact');
    assert.ok(!existsSync(`${dir}.tar.dec`), 'no half-decrypted copy is left');

    L.setArchiveKeySource(() => key);
    await L.restoreIfArchived(dir);
    assert.equal(readFileSync(join(dir, 'Default', 'Cookies'), 'utf8'), 'session-cookie-VERY-PRECIOUS');
    assert.ok(!existsSync(`${dir}.tar.sbenc`));
  } finally {
    L.setArchiveKeySource(null);
  }
});

test('archive: with the vault locked it compresses plainly as before, and opens without needing a key', async () => {
  const dir = fakeProfile('enc2');
  L.setArchiveKeySource(() => null);
  const res = await L.archiveAndRemove(dir);
  assert.ok(!res.archive.endsWith('.sbenc'));
  await L.restoreIfArchived(dir);
  assert.ok(existsSync(join(dir, 'Default', 'Cookies')));
});

test('disablePasswordSaving: writes into Preferences, keeps the other settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-prefs-'));
  try {
    mkdirSync(join(dir, 'Default'), { recursive: true });
    writeFileSync(join(dir, 'Default', 'Preferences'), JSON.stringify({ homepage: 'x', profile: { name: 'A', password_manager_enabled: true } }));
    assert.equal(L.disablePasswordSaving(dir), true);
    const p = JSON.parse(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8'));
    assert.equal(p.credentials_enable_service, false);
    assert.equal(p.profile.password_manager_enabled, false);
    assert.equal(p.profile.name, 'A');
    assert.equal(p.homepage, 'x');
    assert.equal(p.autofill.credit_card_enabled, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('downloadDirOf: saved profiles download OUTSIDE the profile folder, temporary ones inside it', () => {
  // A saved profile may be archived when stopped: files inside it would vanish into the archive. A temporary
  // profile is deleted for good, and its downloads with it, as its description promises.
  assert.equal(L.downloadDirOf('p1'), join(DATA, 'downloads', 'p1'));
  assert.equal(L.downloadDirOf('tmp-0011aabb'), join(L.tempDir('tmp-0011aabb'), 'Downloads'));
});

test('disablePasswordSaving: with a download folder it also points Chrome there and turns off the "Save as" prompt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-prefs-'));
  try {
    assert.equal(L.disablePasswordSaving(dir, { downloadDir: '/data/downloads/p1' }), true);
    const p = JSON.parse(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8'));
    // The OS "Save as" dialog is outside the page: CDP cannot click it and the run would stall on it.
    assert.deepEqual(p.download, { default_directory: '/data/downloads/p1', prompt_for_download: false, directory_upgrade: true });
    assert.equal(p.savefile.default_directory, '/data/downloads/p1');
    assert.equal(p.credentials_enable_service, false, 'the password settings are still written');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('disablePasswordSaving: a new profile gets the file created; a broken file is left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-prefs-'));
  try {
    assert.equal(L.disablePasswordSaving(dir), true);
    assert.equal(JSON.parse(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8')).credentials_enable_service, false);
    writeFileSync(join(dir, 'Default', 'Preferences'), '{broken');
    assert.equal(L.disablePasswordSaving(dir), false);
    assert.equal(readFileSync(join(dir, 'Default', 'Preferences'), 'utf8'), '{broken');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- Temporary profiles --------------------------------------------------------------------------

test('temporary profile: the name is reserved, nobody opens it by mistake with startProfile', async () => {
  const n = L.newTempName();
  assert.ok(L.isTempName(n) && L.isValidName(n), n);
  assert.notEqual(L.newTempName(), n);
  assert.equal(L.isTempName('tmp-xyz'), false);
  assert.equal(L.isReservedName('TMP-mine'), true);
  assert.equal(L.isReservedName('p1'), false);
  await assert.rejects(L.startProfile(n), /temporary profile name/);
  assert.ok(L.tempDir(n).startsWith(join(DATA, 'temp')), 'sits outside profiles/');
});

test('temporary profile: tempConf draws at random, accepts options, and called again returns the same thing', () => {
  let i = 0;
  const rand = (min, max) => [123456, 2][i++] % max;
  const c = L.tempConf({}, { rand });
  assert.equal(c.fpSeed, 123456);
  assert.equal(c.windowSize, L.TEMP_WINDOW_SIZES[2]);
  assert.equal(c.timezone, 'auto');
  assert.equal(c.locale, 'auto');
  assert.ok(L.FP_PLATFORMS.includes(c.fpPlatform));
  assert.equal(Object.hasOwn(c, 'engine'), false, 'there is a single engine, so a temporary profile records none');
  assert.deepEqual(L.tempConf(c), c, 'the layer above can build it first and then pass it down to the launcher');
  const a = L.tempConf({});
  const b = L.tempConf({});
  assert.notEqual(a.fpSeed, b.fpSeed, 'every time is a different identity');
  assert.equal(L.tempConf({ fpPlatform: 'linux', proxyId: 'vn-1', windowSize: '1366,768' }).proxyId, 'vn-1');
  for (const bad of [{ compress: true }, { credentials: { g: 'x' } }, { reopenLast: true }, { la: 1 }, { windowSize: '1366x768' }, { fpPlatform: 'ios' }]) {
    assert.throws(() => L.tempConf(bad), undefined, JSON.stringify(bad));
  }
});

test('temporary profile: cleanProfile deletes the directory and the record outright', () => {
  const name = L.newTempName();
  const dataDir = L.tempDir(name);
  mkdirSync(join(dataDir, 'Default'), { recursive: true });
  writeFileSync(join(dataDir, 'Default', 'Cookies'), 'x');
  L.writeRecord({ name, pid: 1, cdpPort: 1, wsUrl: 'ws://x', dataDir, temp: true });
  L.cleanProfile({ name, dataDir, cacheDir: null, temp: true });
  assert.equal(existsSync(dataDir), false);
  assert.equal(existsSync(join(L.RUN_DIR, `${name}.json`)), false);
});

test('temporary profile: the startup sweep closes and deletes orphans, and does not touch another process that is still alive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sb-temp-sweep-'));
  const [dead, alive, otherOwner, noRecord, fresh] = Array.from({ length: 5 }, () => L.newTempName());
  for (const n of [dead, alive, otherOwner, noRecord, fresh]) mkdirSync(join(root, n), { recursive: true });
  // A directory 10 minutes old: past the 2-minute threshold, so it counts as an orphan if nobody is holding it.
  const { utimesSync } = await import('node:fs');
  const old = new Date(Date.now() - 10 * 60_000);
  for (const n of [dead, alive, otherOwner, noRecord]) utimesSync(join(root, n), old, old);
  const r = (name, extra) => ({ name, pid: 7001, cdpPort: 9222, wsUrl: `ws://127.0.0.1:9222/devtools/browser/${name}`, temp: true, ...extra });
  const closed = [];
  const alivePids = new Set([7002, 7003, 8000]);
  const cleaned = await L.sweepTemp(
    [
      r(dead, { pid: 7001 }), // Chrome has died
      r(alive, { pid: 7002 }), // Chrome alive, CDP matches -> close then delete
      r(otherOwner, { pid: 7003, ownerPid: 8000 }), // the owner process is alive -> leave alone
    ],
    {
      root,
      isAlive: (pid) => alivePids.has(pid),
      probeCdp: async () => ({ wsUrl: `ws://127.0.0.1:9222/devtools/browser/${alive}` }),
      lockPid: () => null,
      closeBrowser: async (rec) => void closed.push(rec.name),
      book: new Map(),
    },
  );
  assert.deepEqual(closed, [alive]);
  assert.deepEqual(cleaned.sort(), [dead, noRecord, alive].sort());
  assert.deepEqual(readdirSync(root).sort(), [otherOwner, fresh].sort(), 'the newly created directory (maybe mid-open) is left alone');
  rmSync(root, { recursive: true, force: true });
});

// --- profile proxy: store lookup, proxy test, connecting through SOCKS --------------------

test('resolveProxy: a direct URL beats proxyId; no proxy is null; a proxyId missing from the store throws instead of opening with the real IP', () => {
  L.proxyStore.create({ id: 'rp-1', url: 'socks5://u:secret@10.0.0.1:1080' });
  try {
    assert.equal(L.resolveProxy({ proxy: 'http://h:1', proxyId: 'rp-1' }), 'http://h:1');
    assert.equal(L.resolveProxy({}), null);
    assert.equal(L.resolveProxy({ proxyId: 'rp-1' }), 'socks5://u:secret@10.0.0.1:1080');
    assert.throws(
      () => L.resolveProxy({ proxyId: 'deleted' }),
      (e) => /"deleted".*proxy store no longer has/.test(e.message),
    );
  } finally {
    L.proxyStore.remove('rp-1');
  }
});

test('deleteProfile: deletes the directory, archive and config of exactly that profile, and does not touch other profiles', async () => {
  fakeProfile('del-a');
  fakeProfile('del-ab');
  L.saveConf('del-a', { compress: true });
  L.saveConf('del-ab', {});
  await L.archiveAndRemove(L.profileDir('del-a'));
  fakeProfile('del-a'); // has both an archive and a directory: both must go
  const r = L.deleteProfile('del-a');
  assert.equal(existsSync(L.profileDir('del-a')), false);
  assert.ok(r.removed.archives.length >= 1);
  for (const a of r.removed.archives) assert.equal(existsSync(a), false);
  assert.ok(!L.listProfileNames().includes('del-a'));
  assert.deepEqual(L.confOf('del-a'), {}, 'no config entry is left pointing at a directory that is gone');
  assert.ok(existsSync(L.profileDir('del-ab')), 'a profile whose name starts the same is still intact');
  L.deleteProfile('del-ab');
});

test('testProxy: when the forwarder is not built it returns ok:false and does not throw', async () => {
  const prev = process.env.FORWARDER_BIN;
  process.env.FORWARDER_BIN = join(DATA, 'missing-forwarder');
  try {
    const r = await L.testProxy('socks5://u:secret@127.0.0.1:1');
    assert.equal(r.ok, false);
    assert.match(r.error, /forwarder is not built/);
  } finally {
    if (prev === undefined) delete process.env.FORWARDER_BIN;
    else process.env.FORWARDER_BIN = prev;
  }
});

test('testProxy: a URL with whitespace is blocked before reaching the forwarder (the command line is split on spaces)', async () => {
  const r = await L.testProxy('socks5://u:top secret@127.0.0.1:1');
  assert.equal(r.ok, false);
  assert.match(r.error, /whitespace/);
  assert.ok(!r.error.includes('top secret'));
});

test('testProxy: a dead upstream gives a "dead" answer with a reason, and the error text never contains the password', async () => {
  const pw = 'proxy-password-7731';
  // Port 1 on localhost: nobody listens, and the forwarder fails to connect to the upstream immediately.
  const dead = await L.testProxy(`socks5://u:${pw}@127.0.0.1:1`, { timeoutMs: 5000 });
  assert.equal(dead.ok, false);
  assert.match(dead.error, /SOCKS code/);
  assert.ok(Number.isFinite(dead.ms));
  assert.ok(!JSON.stringify(dead).includes(pw), `password leaked: ${JSON.stringify(dead)}`);
  // The temporary route is closed: there is nothing left to ask for numbers.
  assert.equal(await L.proxyStats('#test'), null);
  await forwarderGone();
});

// The forwarder is a child process; once there are no routes it must exit, otherwise it holds Node's event loop forever
// (MCP, scripts and the test suite would never finish by themselves). Node reports a live child process as 'ProcessWrap'.
async function forwarderGone(ms = 3000) {
  const end = Date.now() + ms;
  while (process.getActiveResourcesInfo().includes('ProcessWrap')) {
    if (Date.now() > end) assert.fail('the forwarder is still running even though there are no routes left');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('testProxy: when the forwarder rejects the URL (add command fails) it reports the reason, does not leak the password, and the forwarder exits', async () => {
  const pw = 'proxy-password-7731';
  const bad = await L.testProxy(`ftp://u:${pw}@h:1`);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /unsupported scheme/);
  assert.ok(!JSON.stringify(bad).includes(pw));
  await forwarderGone();
});

test('socksConnect: after the SOCKS5 handshake it returns a usable socket; when the upstream refuses it throws with the code', async () => {
  const { createServer } = await import('node:net');
  const { startSocks5 } = await import('../../forwarder/fake-upstream.mjs');
  const echo = createServer((c) => c.on('data', (d) => c.end(`echo:${d}`)));
  await new Promise((r) => echo.listen(0, '127.0.0.1', r));
  const target = echo.address().port;
  const socks = await startSocks5({ route: (host) => ({ host: '127.0.0.1', port: host === 'alive.test' ? target : 1 }) });
  try {
    const s = await L.socksConnect(socks.port, 'alive.test', 80);
    const reply = await new Promise((res) => {
      let out = '';
      s.on('data', (d) => (out += d));
      s.on('end', () => res(out));
      s.write('hello-there');
    });
    assert.equal(reply, 'echo:hello-there');
    // atyp 3 = domain name: DNS is resolved on the proxy side, and this machine does not leak DNS queries to the outside.
    assert.deepEqual(socks.seen.at(-1), { atyp: 3, host: 'alive.test', port: 80 }, 'the domain name goes to the proxy unchanged, it is not resolved on this machine');
    await assert.rejects(L.socksConnect(socks.port, 'dead.test', 443), /could not reach dead\.test, SOCKS code/);
  } finally {
    socks.close();
    echo.close();
  }
});

test('deleteProfile: also deletes the profile download folder, so a new profile with that name does not inherit the files', () => {
  fakeProfile('del-dl');
  L.saveConf('del-dl', {});
  const dl = L.downloadDirOf('del-dl');
  mkdirSync(dl, { recursive: true });
  writeFileSync(join(dl, 'statement.pdf'), 'x');
  mkdirSync(L.downloadDirOf('del-dl2'), { recursive: true });
  // Saved profiles download outside their own folder; leaving them would hand a deleted account's files to the next "del-dl".
  L.deleteProfile('del-dl');
  assert.equal(existsSync(dl), false);
  assert.ok(existsSync(L.downloadDirOf('del-dl2')), 'another profile\'s downloads are untouched');
});

test('stock Chrome cannot be picked any more; fingerprint-chromium is the default engine', () => {
  // Stock Chrome shows the real device to every site (and, headless, an empty set of client hints). The only engines are
  // fingerprint-chromium and the external ones a user registers (see config.test.mjs); "chrome" is none of them.
  assert.equal(L.ENGINES, undefined);
  assert.throws(() => L.normalizeConf({ engine: 'chrome' }), /No engine "chrome"/);
  assert.deepEqual(L.normalizeConf({ engine: 'fingerprint-chromium' }), {}, 'the default engine is not written');
  assert.deepEqual(L.normalizeConf({ engine: 'chrome', locale: 'vi-VN' }, { strict: false }), { locale: 'vi-VN' },
    'a legacy engine saved in profiles.json is ignored when the profile is read back');
});

test('every profile lives in profiles/fingerprint-chromium/<name>, whatever a legacy engine field says', () => {
  // profiles/<name> was written by stock Chrome: a newer Chrome, with cookies sealed by another key. fingerprint-chromium
  // must not open it, so a profile that used to be a Chrome one starts fresh in the engine's own folder.
  L.saveConf('old-chrome', { engine: 'chrome' });
  assert.equal(L.profileDir('old-chrome'), join(DATA, 'profiles', 'fingerprint-chromium', 'old-chrome'));
  mkdirSync(join(DATA, 'profiles', 'chrome-old'), { recursive: true });
  mkdirSync(L.profileDir('fp-new'), { recursive: true });
  writeFileSync(`${L.profileDir('fp-packed')}.tar.zst`, '');
  const names = L.listProfileNames();
  assert.ok(names.includes('fp-new'), 'a folder of the engine is a profile');
  assert.ok(names.includes('fp-packed'), 'so is a compressed one');
  assert.ok(names.includes('old-chrome'), 'a profile with saved settings stays listed');
  assert.ok(!names.includes('chrome-old'), 'a folder left by stock Chrome is not a profile any more');
  assert.ok(!names.includes('fingerprint-chromium'));
  // Only the engine's folder or archive counts as data: a template check relies on it.
  assert.equal(L.hasProfileData('fp-new'), true);
  assert.equal(L.hasProfileData('fp-packed'), true);
  assert.equal(L.hasProfileData('old-chrome'), false, 'settings alone are no data to clone');
});

// --- One server per data folder -------------------------------------------------
// Two Local API servers on the same DATA_ROOT both adopt the same Chrome and both believe they own it.
test('acquireServerLock: a second server on the same data folder is refused, naming the owner pid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-lock-'));
  const a = L.acquireServerLock({ dir, pid: 1111, isAlive: () => true, bootTime: 5000 });
  assert.throws(() => L.acquireServerLock({ dir, pid: 2222, isAlive: () => true, bootTime: 5000 }), (e) => {
    assert.equal(e.code, 'ELOCKED');
    assert.match(e.message, /pid 1111/);
    return true;
  });
  a.release();
  const b = L.acquireServerLock({ dir, pid: 2222, isAlive: () => true, bootTime: 5000 });
  b.release();
  rmSync(dir, { recursive: true, force: true });
});

test('acquireServerLock: a lock left by a dead server, or by a previous boot, is taken over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-lock-'));
  L.acquireServerLock({ dir, pid: 1111, isAlive: () => true, bootTime: 5000 }); // never released: kill -9
  // Owner died: its lock must not block the next start forever.
  const b = L.acquireServerLock({ dir, pid: 2222, isAlive: (p) => p !== 1111, bootTime: 5000 });
  // After a reboot the old pid may belong to an unrelated live process; the boot time tells them apart.
  const c = L.acquireServerLock({ dir, pid: 3333, isAlive: () => true, bootTime: 9000 });
  assert.equal(JSON.parse(readFileSync(c.file, 'utf8')).pid, 3333);
  b.release(); // b no longer owns it: releasing must not delete c's lock
  assert.ok(existsSync(c.file), 'release only removes a lock this server still owns');
  c.release();
  assert.ok(!existsSync(c.file));
  rmSync(dir, { recursive: true, force: true });
});

test('acquireServerLock: when the boot time cannot be read, a live owner still blocks and a dead one does not', () => {
  // Some sandboxes refuse os.uptime(); the lock must still work on the pid alone.
  const dir = mkdtempSync(join(tmpdir(), 'sb-lock-'));
  L.acquireServerLock({ dir, pid: 1111, isAlive: () => true, bootTime: null });
  assert.throws(() => L.acquireServerLock({ dir, pid: 2222, isAlive: () => true, bootTime: 5000 }), { code: 'ELOCKED' });
  L.acquireServerLock({ dir, pid: 2222, isAlive: (p) => p !== 1111, bootTime: null }).release();
  rmSync(dir, { recursive: true, force: true });
});

test('acquireServerLock: on a volume without hard links (exFAT, some shares) it still locks', () => {
  // link() throws EPERM/ENOTSUP there; refusing to start would make such a data folder unusable.
  const dir = mkdtempSync(join(tmpdir(), 'sb-lock-'));
  const noLink = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); };
  const a = L.acquireServerLock({ dir, pid: 1111, isAlive: () => true, bootTime: 5000, link: noLink });
  assert.throws(() => L.acquireServerLock({ dir, pid: 2222, isAlive: () => true, bootTime: 5000, link: noLink }), { code: 'ELOCKED' });
  a.release();
  rmSync(dir, { recursive: true, force: true });
});

test('fingerprint-chromium claims the real OS by default, not always macOS', () => {
  // A Linux box announcing macOS has fonts, GPU and keyboard that contradict it: what check pages catch first.
  assert.equal(L.hostPlatform('darwin'), 'macos');
  assert.equal(L.hostPlatform('win32'), 'windows');
  assert.equal(L.hostPlatform('linux'), 'linux');
  const flags = L.ENGINE.flags('px', {});
  assert.ok(flags.includes(`--fingerprint-platform=${L.hostPlatform(process.platform)}`), flags.join(' '));
  assert.ok(L.ENGINE.flags('px', { fpPlatform: 'windows' }).includes('--fingerprint-platform=windows'));
});

test('canvas spoofing is off, because it makes measureText() return a width of about 0', () => {
  // Measured on fingerprint-chromium 148 (macOS): with canvas spoofing on, measureText('Outis').width is ~0.000 for
  // every seed, a value no real browser returns and one that breaks canvas text layout. No switch turns off the text
  // noise alone, and Fingerprint.com's visitor ID did not follow the canvas noise anyway.
  const flags = L.ENGINE.flags('px', {});
  assert.ok(flags.includes('--disable-spoofing=canvas'), flags.join(' '));
});

// --- Fingerprint options and reset --------------------------------------------
// Each option maps to a switch that was measured to change what the page sees on fingerprint-chromium 148.

test('normalizeConf accepts the fingerprint options the engine supports and rejects the rest', () => {
  assert.deepEqual(
    L.normalizeConf({ fpPlatformVersion: '15.2.0', fpCpuCores: 8, fpBrand: 'Edge', fpKeepReal: ['audio', 'gpu'] }),
    { fpPlatformVersion: '15.2.0', fpCpuCores: 8, fpBrand: 'Edge', fpKeepReal: ['audio', 'gpu'] },
  );
  assert.deepEqual(L.normalizeConf({ fpCpuCores: '12' }), { fpCpuCores: 12 }, 'a form sends numbers as text');
  assert.deepEqual(L.normalizeConf({ fpKeepReal: [] }), {}, 'an empty list is the default, not a setting');
  assert.deepEqual(L.normalizeConf({ fpPlatformVersion: '15' }), { fpPlatformVersion: '15' });
  for (const bad of ['15.2.0.1', 'abc', '', 15]) {
    assert.throws(() => L.normalizeConf({ fpPlatformVersion: bad }), /fpPlatformVersion/, String(bad));
  }
  for (const bad of [0, 129, 2.5, 'x']) assert.throws(() => L.normalizeConf({ fpCpuCores: bad }), /fpCpuCores/, String(bad));
  // Opera and Vivaldi only drop their name from the client hints, and Chromium breaks the UA: not offered.
  for (const bad of ['Opera', 'Vivaldi', 'Chromium', 'edge']) {
    assert.throws(() => L.normalizeConf({ fpBrand: bad }), /fpBrand must be one of: Chrome, Edge/, bad);
  }
  // canvas is always real (see the canvas test above); font and clientrects changed nothing that was measured.
  for (const bad of [['canvas'], ['font'], 'audio', ['audio', 'audio']]) {
    assert.throws(() => L.normalizeConf({ fpKeepReal: bad }), /fpKeepReal/, JSON.stringify(bad));
  }
});

test('the fingerprint options become engine switches', () => {
  const flags = L.ENGINE.flags('px', { fpPlatformVersion: '14.6.1', fpCpuCores: 6, fpBrand: 'Edge', fpKeepReal: ['audio', 'gpu'] });
  for (const f of ['--fingerprint-platform-version=14.6.1', '--fingerprint-hardware-concurrency=6', '--fingerprint-brand=Edge', '--disable-spoofing=canvas,audio,gpu']) {
    assert.ok(flags.includes(f), `${f} missing from ${flags.join(' ')}`);
  }
  assert.ok(!flags.includes('--fingerprint-brand=Chrome'), 'one brand switch only');
  const plain = L.ENGINE.flags('px', {});
  assert.ok(!plain.some((f) => /platform-version|hardware-concurrency/.test(f)), 'unset options leave the choice to the seed');
});

test('freshFingerprint: a new seed in another memory group, overrides dropped, everything else kept', () => {
  const conf = { proxyId: 'vn-1', timezone: 'auto', fpPlatform: 'windows', fpSeed: 9, fpCpuCores: 8, fpBrand: 'Edge', fpPlatformVersion: '19.0.0', fpKeepReal: ['gpu'] };
  // rand returns 12, which is in the same group as 9 (mod 3): Fingerprint.com's visitor ID followed seed mod 3, so the
  // new seed is moved to the next group, or the "new device" would be the same visitor.
  const next = L.freshFingerprint(conf, 'p1', { rand: () => 12 });
  assert.equal(next.fpSeed, 13);
  assert.deepEqual({ ...next, fpSeed: 0 }, { proxyId: 'vn-1', timezone: 'auto', fpPlatform: 'windows', fpSeed: 0 }, 'the OS and the network stay');
  // Without an fpSeed the profile used the seed of its name.
  const fromName = L.freshFingerprint({}, 'p1', { rand: () => L.seedOf('p1') });
  assert.notEqual(fromName.fpSeed % 3, L.seedOf('p1') % 3);
  const top = L.freshFingerprint({ fpSeed: 2147483646 }, 'p1', { rand: () => 2147483646 }).fpSeed;
  assert.ok(top <= 2147483646 && top % 3 !== 2147483646 % 3, `${top} stays in range and leaves the group`);
});

test('clearProfileData empties the browser data and its archive, and keeps the downloads', () => {
  const dir = L.profileDir('reset-me');
  mkdirSync(join(dir, 'Default'), { recursive: true });
  writeFileSync(join(dir, 'Default', 'Cookies'), 'x');
  writeFileSync(`${dir}.tar.zst`, 'old');
  mkdirSync(L.downloadDirOf('reset-me'), { recursive: true });
  writeFileSync(join(L.downloadDirOf('reset-me'), 'report.pdf'), 'pdf');
  L.saveConf('reset-me', { fpSeed: 5 });
  L.clearProfileData('reset-me');
  assert.deepEqual(readdirSync(dir), [], 'cookies, sessions and history are gone, the profile stays listed');
  assert.equal(existsSync(`${dir}.tar.zst`), false, 'an archive would bring the old data back on the next open');
  assert.equal(existsSync(join(L.downloadDirOf('reset-me'), 'report.pdf')), true, 'downloaded files are the user\'s');
  assert.deepEqual(L.confOf('reset-me'), { fpSeed: 5 }, 'the settings are not data');
});

// --- Settings that would give the profile away ------------------------------------
// A setting that contradicts another one is worse than no setting: the page sees a device that cannot exist.

test('fpCheck refuses device settings that contradict each other', () => {
  const host = 'macos';
  const codes = (conf) => L.fpCheck(conf, { host }).errors.map((e) => e.code);
  assert.deepEqual(codes({}), [], 'the defaults are consistent');
  // The real GPU of a Mac (Apple M5) under a Windows User-Agent: no such machine exists.
  assert.deepEqual(codes({ fpPlatform: 'windows', fpKeepReal: ['gpu'] }), ['real_gpu_other_os']);
  assert.deepEqual(codes({ fpPlatform: 'macos', fpKeepReal: ['gpu'] }), [], 'the host\'s own GPU fits the host\'s OS');
  assert.deepEqual(codes({ fpKeepReal: ['audio'] }), []);
  // OS versions that the claimed OS never reports in its client hints.
  // Chrome 148 needs macOS 12 and Windows 10: an older version is as impossible as one that never existed.
  for (const [fpPlatform, v] of [['macos', '19.0.0'], ['macos', '10.16'], ['macos', '10.15.7'], ['macos', '11.7'], ['macos', '9.1'], ['windows', '15.2.0'], ['windows', '11.0.0'], ['windows', '0.3.0'], ['linux', '15.2.0']]) {
    assert.deepEqual(codes({ fpPlatform, fpPlatformVersion: v }), ['os_version_mismatch'], `${fpPlatform} ${v}`);
  }
  for (const [fpPlatform, v] of [['macos', '15.2.0'], ['macos', '26.1'], ['macos', '12.7.6'], ['windows', '19.0.0'], ['windows', '10.0.0'], ['windows', '1.0.0'], ['linux', '6.8.0']]) {
    assert.deepEqual(codes({ fpPlatform, fpPlatformVersion: v }), [], `${fpPlatform} ${v}`);
  }
  // Unset fpPlatform means the host's OS.
  assert.deepEqual(codes({ fpPlatformVersion: '19.0.0' }), ['os_version_mismatch']);
});

test('fpCheck warns about settings that work but are easy to spot', () => {
  const warn = (conf) => L.fpCheck(conf, { host: 'macos' }).warnings.map((w) => w.code);
  assert.deepEqual(warn({}), []);
  // Fonts, keyboard layout and GPU features stay the Mac's: the README calls this the first thing check pages catch.
  assert.deepEqual(warn({ fpPlatform: 'windows' }), ['platform_not_host']);
  // A fixed timezone or language behind a proxy disagrees with the exit IP as soon as the proxy changes country.
  assert.deepEqual(warn({ proxyId: 'vn-1', timezone: 'Asia/Tokyo', locale: 'auto' }), ['timezone_not_auto']);
  assert.deepEqual(warn({ proxy: 'socks5://h:1', timezone: 'auto', locale: 'ja-JP' }), ['locale_not_auto']);
  assert.deepEqual(warn({ timezone: 'Asia/Tokyo' }), [], 'with no proxy the site sees this machine, nothing to follow');
  assert.ok(L.fpCheck({ fpPlatform: 'windows' }, { host: 'macos' }).warnings[0].message.length > 20, 'each warning explains itself');
});

test('a temporary profile with contradicting settings is refused before it opens', () => {
  assert.throws(() => L.tempConf({ fpPlatform: L.hostPlatform(process.platform) === 'windows' ? 'macos' : 'windows', fpKeepReal: ['gpu'] }), /real GPU/);
});
