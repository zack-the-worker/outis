// Test of the fingerprint-chromium installer, with a fake download and fake archives; touches no network.
// Run: node --test src/engine/engines.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tarCommand } from '../shared/platform.mjs';
import {
  FP_ENGINE, FP_RELEASES, createEngineInstaller, findBinary, installedBin, machoArchs, releaseFor, systemExtract,
} from './engines.mjs';

const scratch = (p) => mkdtempSync(join(tmpdir(), `sb-eng-${p}-`));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** A fetch that serves `body` in a few chunks, like a real download. */
const fakeFetch = (body, { status = 200, calls = [] } = {}) => async (url) => {
  calls.push(url);
  const chunks = [body.subarray(0, 3), body.subarray(3, 7), body.subarray(7)];
  return {
    ok: status === 200,
    status,
    body: (async function* () {
      for (const c of chunks) yield c;
    })(),
  };
};

/** A release whose "archive" is just `payload`, so the test controls size and checksum. */
const releaseOf = (payload, over = {}) => ({
  version: '148.0.1', url: 'https://example.test/fp.tar.xz', kind: 'tar.xz', size: payload.length, sha256: sha(payload), ...over,
});

/** An extractor that ignores the archive and lays out what the real one would: a binary inside a versioned folder. */
const fakeExtract = (platform = 'linux', calls = []) => async (file, dest, kind) => {
  calls.push({ file, dest, kind });
  const dir = join(dest, 'ungoogled-chromium-148-linux');
  mkdirSync(dir, { recursive: true });
  const bin = platform === 'win32' ? join(dir, 'chrome.exe') : join(dir, 'chrome');
  writeFileSync(bin, '#!/bin/sh\n');
  chmodSync(bin, 0o755);
};

test('releaseFor: one pinned build per OS, null where the project publishes none', () => {
  // The project only ships x86_64 for Linux and Windows; an arm64 Linux box must fall back to Chrome, not download junk.
  assert.equal(releaseFor('linux', 'x64').kind, 'tar.xz');
  assert.equal(releaseFor('win32', 'x64').kind, 'zip');
  assert.equal(releaseFor('darwin', 'arm64').kind, 'dmg');
  assert.equal(releaseFor('darwin', 'x64').kind, 'dmg');
  assert.equal(releaseFor('linux', 'arm64'), null);
  assert.equal(releaseFor('freebsd', 'x64'), null);
  // Every pinned build carries a sha256 and an exact size: the download is checked against them, not trusted.
  for (const r of Object.values(FP_RELEASES)) {
    assert.match(r.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(r.size) && r.size > 50e6);
    assert.match(r.url, /^https:\/\/github\.com\/adryfish\/fingerprint-chromium\/releases\/download\//);
  }
});

test('findBinary: finds the engine inside whatever top folder the archive has', () => {
  const root = scratch('find');
  assert.equal(findBinary(root, 'linux'), null, 'an empty folder has no binary');
  mkdirSync(join(root, 'Chromium.app', 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'), '');
  assert.equal(findBinary(root, 'darwin'), join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
  mkdirSync(join(root, 'ungoogled-x'), { recursive: true });
  writeFileSync(join(root, 'ungoogled-x', 'chrome'), '');
  assert.equal(findBinary(root, 'linux'), join(root, 'ungoogled-x', 'chrome'));
  writeFileSync(join(root, 'ungoogled-x', 'chrome.exe'), '');
  assert.equal(findBinary(root, 'win32'), join(root, 'ungoogled-x', 'chrome.exe'));
});

test('machoArchs: reads thin and fat Mach-O headers, null for anything else', () => {
  const thin = (cpu) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(0xfeedfacf, 0);
    b.writeUInt32LE(cpu, 4);
    return b;
  };
  assert.deepEqual(machoArchs(thin(0x0100000c)), ['arm64']);
  assert.deepEqual(machoArchs(thin(0x01000007)), ['x64']);
  const fat = Buffer.alloc(8 + 2 * 20);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(2, 4);
  fat.writeUInt32BE(0x01000007, 8);
  fat.writeUInt32BE(0x0100000c, 28);
  assert.deepEqual(machoArchs(fat), ['x64', 'arm64']);
  assert.equal(machoArchs(Buffer.from('#!/bin/sh\n')), null);
});

test('status: missing before install, unsupported where there is no build, env override wins', () => {
  const root = scratch('st');
  const a = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {} });
  assert.equal(a.status().state, 'missing');
  assert.equal(a.status().id, FP_ENGINE);
  assert.equal(createEngineInstaller({ root, platform: 'linux', arch: 'arm64', env: {} }).status().state, 'unsupported');
  // FP_CHROMIUM_BIN is a user's own build: report it as installed and never download over it.
  const own = join(root, 'own-chrome');
  writeFileSync(own, '');
  const s = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: { FP_CHROMIUM_BIN: own } }).status();
  assert.equal(s.state, 'installed');
  assert.equal(s.source, 'env');
  assert.equal(s.bin, own);
});

test('install: downloads, checks sha256, extracts, records the binary; installedBin then finds it', async () => {
  const root = scratch('ok');
  const payload = Buffer.from('pretend this is a 140 MB archive');
  const calls = [];
  const extracts = [];
  const seen = [];
  const inst = createEngineInstaller({
    root, platform: 'linux', arch: 'x64', env: {},
    release: releaseOf(payload), fetch: fakeFetch(payload, { calls }), extract: fakeExtract('linux', extracts),
  });
  inst.on('change', (s) => seen.push(s.state));
  const s = await inst.install();
  assert.equal(s.state, 'installed');
  assert.equal(s.version, '148.0.1');
  assert.deepEqual(calls, ['https://example.test/fp.tar.xz']);
  assert.equal(extracts[0].kind, 'tar.xz');
  assert.ok(existsSync(s.bin), 'the recorded binary exists');
  assert.ok(s.bin.startsWith(join(root, 'engines', FP_ENGINE, '148.0.1')), 'installed under the data dir, by version');
  assert.equal(installedBin(root), s.bin, 'the launcher finds the same binary from the record on disk');
  assert.ok(seen.includes('downloading') && seen.at(-1) === 'installed', `progress was reported: ${seen}`);
  // The 140 MB archive is not kept after a successful install.
  assert.deepEqual(readdirSync(join(root, 'engines', '.download')), []);
  // A second call is a no-op: it must not download again.
  await inst.install();
  assert.equal(calls.length, 1);
});

test('install: a tampered download is rejected and nothing is installed', async () => {
  const root = scratch('bad');
  const payload = Buffer.from('the real archive bytes');
  const evil = Buffer.from('the evil archive bytes'); // same length, different content
  const extracts = [];
  const inst = createEngineInstaller({
    root, platform: 'linux', arch: 'x64', env: {},
    release: releaseOf(payload), fetch: fakeFetch(evil), extract: fakeExtract('linux', extracts),
  });
  await assert.rejects(inst.install(), /checksum/i);
  assert.equal(extracts.length, 0, 'a file that fails the checksum is never unpacked');
  assert.equal(inst.status().state, 'error');
  assert.match(inst.status().error, /checksum/i);
  assert.equal(installedBin(root), null);
  assert.deepEqual(readdirSync(join(root, 'engines', '.download')), [], 'the bad file is deleted');
});

test('install: a download larger than the pinned size is cut off', async () => {
  const root = scratch('big');
  const payload = Buffer.from('short');
  const inst = createEngineInstaller({
    root, platform: 'linux', arch: 'x64', env: {},
    release: releaseOf(payload), fetch: fakeFetch(Buffer.from('much longer than expected')), extract: fakeExtract(),
  });
  await assert.rejects(inst.install(), /larger than expected/);
});

test('install: an HTTP error and an archive without the binary both end in a readable error', async () => {
  const payload = Buffer.from('whatever bytes here');
  const a = createEngineInstaller({
    root: scratch('http'), platform: 'linux', arch: 'x64', env: {},
    release: releaseOf(payload), fetch: fakeFetch(payload, { status: 404 }), extract: fakeExtract(),
  });
  await assert.rejects(a.install(), /HTTP 404/);

  const root = scratch('nobin');
  const b = createEngineInstaller({
    root, platform: 'linux', arch: 'x64', env: {},
    release: releaseOf(payload), fetch: fakeFetch(payload), extract: async (file, dest) => mkdirSync(dest, { recursive: true }),
  });
  await assert.rejects(b.install(), /no engine binary/i);
  assert.equal(installedBin(root), null);
  assert.ok(!existsSync(join(root, 'engines', FP_ENGINE, '148.0.1')), 'a half-unpacked folder is not left as installed');
});

test('install: two calls at once share one download; a failed install can be retried', async () => {
  const root = scratch('twice');
  const payload = Buffer.from('archive bytes for retry');
  const calls = [];
  let fail = true;
  const fetch = async (url) => {
    if (fail) {
      fail = false;
      throw new Error('getaddrinfo ENOTFOUND github.com');
    }
    return fakeFetch(payload, { calls })(url);
  };
  const inst = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {}, release: releaseOf(payload), fetch, extract: fakeExtract() });
  const [x, y] = await Promise.allSettled([inst.install(), inst.install()]);
  assert.equal(x.status, 'rejected');
  assert.equal(x.reason, y.reason, 'the same failure, so the same attempt');
  assert.match(inst.status().error, /ENOTFOUND/);
  assert.equal((await inst.install()).state, 'installed', 'the retry works');
  assert.equal(calls.length, 1);
});

test('install: macOS refuses an x86_64-only build on Apple Silicon without Rosetta', async () => {
  const root = scratch('arch');
  const payload = Buffer.from('dmg bytes for arch test');
  const x64 = Buffer.alloc(8);
  x64.writeUInt32LE(0xfeedfacf, 0);
  x64.writeUInt32LE(0x01000007, 4);
  const extract = async (file, dest) => {
    const d = join(dest, 'Chromium.app', 'Contents', 'MacOS');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'Chromium'), x64);
  };
  const inst = createEngineInstaller({
    root, platform: 'darwin', arch: 'arm64', env: {}, hasRosetta: () => false,
    release: releaseOf(payload, { kind: 'dmg' }), fetch: fakeFetch(payload), extract,
  });
  await assert.rejects(inst.install(), /Rosetta/);
  // With Rosetta the same build runs, so it is accepted.
  const ok = createEngineInstaller({
    root: scratch('arch2'), platform: 'darwin', arch: 'arm64', env: {}, hasRosetta: () => true,
    release: releaseOf(payload, { kind: 'dmg' }), fetch: fakeFetch(payload), extract,
  });
  assert.equal((await ok.install()).state, 'installed');
});

test('install: refuses on a platform with no build', async () => {
  const inst = createEngineInstaller({ root: scratch('uns'), platform: 'linux', arch: 'arm64', env: {} });
  await assert.rejects(inst.install(), /no fingerprint-chromium build/i);
});

test('installedBin: ignores a record whose binary is gone or that points outside the engine folder', () => {
  const root = scratch('rec');
  const dir = join(root, 'engines', FP_ENGINE);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ version: '1', bin: '1/chrome' }));
  assert.equal(installedBin(root), null, 'the binary was deleted by hand');
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ version: '1', bin: '../../../bin/sh' }));
  assert.equal(installedBin(root), null, 'a record must not make the launcher run an arbitrary program');
  writeFileSync(join(dir, 'installed.json'), 'not json');
  assert.equal(installedBin(root), null);
});

test('systemExtract: unpacks a real tar.xz with the system tar, also under a non-ASCII folder', async () => {
  // A data folder under a user name with accents: Windows tar mangles such paths when they are arguments.
  const src = scratch('tarsrc');
  mkdirSync(join(src, 'pkg'));
  writeFileSync(join(src, 'pkg', 'chrome'), 'bin');
  const archive = join(scratch('tarout'), 'a.tar.xz');
  execFileSync(tarCommand({ platform: process.platform, env: process.env, exists: existsSync }), ['-cJf', archive, '-C', src, 'pkg']);
  const dest = join(scratch('tardest'), 'ü ⚡ ø', 'x');
  await systemExtract(archive, dest, 'tar.xz');
  assert.equal(readFileSync(join(dest, 'pkg', 'chrome'), 'utf8'), 'bin');
  await assert.rejects(systemExtract(archive, dest, 'rar'), /Unknown archive kind/);
});

test('install: a download that stalls is aborted after the idle limit and can be retried', async () => {
  const root = scratch('stall');
  const payload = Buffer.from('bytes that never finish');
  // Sends the first chunk, then hangs forever, like a connection that died without a reset.
  const fetch = async () => ({
    ok: true,
    status: 200,
    body: (async function* () {
      yield payload.subarray(0, 4);
      await new Promise(() => {});
    })(),
  });
  const inst = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {}, release: releaseOf(payload), fetch, extract: fakeExtract(), idleMs: 50 });
  await assert.rejects(inst.install(), /stalled/i);
  assert.equal(inst.status().state, 'error', 'not stuck on downloading');
  assert.deepEqual(readdirSync(join(root, 'engines', '.download')), []);
});

test('install: two installers on one data folder do not destroy each other\'s work', async () => {
  // Two servers on the same OUTIS_DATA_DIR (a dev server restarting, the app plus npm run ui) can both download.
  const root = scratch('pair');
  const payload = Buffer.from('shared archive bytes');
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = async (file, dest, kind) => {
    await fakeExtract()(file, dest, kind);
    await gate; // A pauses mid-unpack while B runs from start to finish
  };
  const a = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {}, release: releaseOf(payload), fetch: fakeFetch(payload), extract: slow });
  const b = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {}, release: releaseOf(payload), fetch: fakeFetch(payload), extract: fakeExtract() });
  const pa = a.install();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await b.install()).state, 'installed');
  release();
  assert.equal((await pa).state, 'installed');
  assert.ok(installedBin(root));
});

test('install: a .part left by a crashed download is cleaned up, a fresh one is left alone', async () => {
  const root = scratch('stale');
  const dl = join(root, 'engines', '.download');
  mkdirSync(dl, { recursive: true });
  writeFileSync(join(dl, 'old.dmg.123.part'), 'x');
  const old = new Date(Date.now() - 3 * 3600_000);
  utimesSync(join(dl, 'old.dmg.123.part'), old, old);
  writeFileSync(join(dl, 'live.dmg.456.part'), 'y'); // another server downloading right now
  const payload = Buffer.from('archive for stale test');
  const inst = createEngineInstaller({ root, platform: 'linux', arch: 'x64', env: {}, release: releaseOf(payload), fetch: fakeFetch(payload), extract: fakeExtract() });
  await inst.install();
  assert.deepEqual(readdirSync(dl), ['live.dmg.456.part']);
});
