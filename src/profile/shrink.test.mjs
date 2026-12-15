// Tests for shrink.mjs. Everything runs in an OS temp directory; the real profiles/ is never touched.
//   node --test src/profile/shrink.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DISPOSABLE, IDENTITY, KEEP, archiveProfile, assertInside, canClone, classifyPath, cloneProfile,
  codecOf, diskFreeBytes, dirUsage, hashTree, hasTool, pickCodec, pruneProfile, removeInside, restoreProfile,
  shouldKeep, surveyProfile,
} from './shrink.mjs';

// A fresh temp directory for each test, removed automatically when the test finishes.
function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shrink-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Fake profile: covers the keep / drop / unknown groups, with binary files and nested directories.
function fakeProfile(dir) {
  const w = (rel, data) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), data);
  };
  mkdirSync(dir, { recursive: true });
  w('Local State', JSON.stringify({ profile: { x: 1 } }));
  w('Default/Cookies', Buffer.from('SQLite format 3\0' + 'c'.repeat(4096)));
  w('Default/Cookies-journal', '');
  w('Default/Preferences', JSON.stringify({ a: 'b'.repeat(500) }));
  w('Default/History', Buffer.alloc(8192, 7));
  w('Default/Local Storage/leveldb/CURRENT', 'MANIFEST-000001\n');
  w('Default/Local Storage/leveldb/000003.log', 'log'.repeat(300));
  w('Default/Service Worker/Database/CURRENT', 'x');
  w('Default/Service Worker/ScriptCache/data_1', Buffer.alloc(4096, 3));
  w('Default/Web Applications/Manifest Resources/abc/Icons/48.png', Buffer.alloc(2048, 9));
  w('Default/GPUCache/data_0', Buffer.alloc(16384, 1));
  w('Default/MediaDeviceSalts', Buffer.from('salt'));
  w('GrShaderCache/data_1', Buffer.alloc(4096, 2));
  // State a site can see: must survive every cleanup operation.
  w('Default/DIPS', Buffer.alloc(1024, 4));
  w('Default/DIPS-wal', Buffer.alloc(512, 4));
  w('Default/Reporting and NEL', Buffer.alloc(1024, 6));
  // Component packages and Chrome's measurement ledgers: can be dropped.
  w('CertificateRevocation/10958/crl-set', Buffer.alloc(8192, 8));
  w('Default/Affiliation Database', Buffer.alloc(1024, 5));
  w('Default/Affiliation Database-journal', '');
  // Unclassified group: must survive every cleanup operation.
  w('Default/chrome_cart_db/000001.log', 'cart');
  w('Default/Site Characteristics Database/CURRENT', 'x');
  mkdirSync(join(dir, 'Safe Browsing'), { recursive: true });
  return dir;
}

test('archive then restore gives back exactly the same thing (zstd and gzip)', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const before = await hashTree(src);

  for (const codec of hasTool('zstd') ? ['zstd', 'gzip'] : ['gzip']) {
    const a = await archiveProfile(src, { out: join(box, `a-${codec}`), codec });
    assert.equal(a.codec, codec);
    assert.equal(codecOf(a.archive), codec);
    assert.ok(a.archiveBytes > 0);
    assert.ok(a.ratio > 1, `it must get smaller, ratio=${a.ratio}`);

    const r = await restoreProfile(a.archive, join(box, `out-${codec}`));
    const after = await hashTree(r.dir);
    assert.equal(after.root, before.root, 'the file tree after unpacking must match the original sha256');
    assert.equal(after.files.length, before.files.length);
  }
});

test('detects the codec by magic bytes, not by file extension', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  // Deliberately use the wrong extension.
  const a = await archiveProfile(src, { out: join(box, 'no-extension.bin'), codec: 'gzip' });
  assert.equal(codecOf(a.archive), 'gzip');
  const r = await restoreProfile(a.archive, join(box, 'out'));
  assert.equal(r.codec, 'gzip');
  assert.ok(r.files > 0);
});

test('gzip restore: tar stopping at the end-of-archive marker before reading the padding is not an error', async (t) => {
  // tar exits 0 as soon as it reads the end marker and closes its stdin; the rest of the stream (record padding,
  // here made large so the pipe buffer cannot hide it) then has nowhere to go. That used to fail the restore with
  // ERR_STREAM_PREMATURE_CLOSE, at random on CI, although every file had been unpacked.
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const before = await hashTree(src);
  const a = await archiveProfile(src, { out: join(box, 'a.tar.gz'), codec: 'gzip' });
  const padded = Buffer.concat([gunzipSync(readFileSync(a.archive)), Buffer.alloc(4 * 1024 * 1024)]);
  writeFileSync(a.archive, gzipSync(padded));
  const r = await restoreProfile(a.archive, join(box, 'out'));
  assert.equal((await hashTree(r.dir)).root, before.root);
});

test('a profile name with odd characters can still be compressed, unpacked and cloned', async (t) => {
  const box = sandbox(t);
  for (const name of ["pro file 'có' dấu", '-dashstart', 'tên có khoảng trắng & $(echo hack)', 'ký tự ⚡ unicode']) { // lang-exempt: Vietnamese diacritics in profile names are the point of this case
    const src = fakeProfile(join(box, name));
    const before = await hashTree(src);
    const a = await archiveProfile(src, { out: join(box, `${name}.tar`) });
    const r = await restoreProfile(a.archive, join(box, `restore ${name}`));
    assert.equal((await hashTree(r.dir)).root, before.root, `unpacking went wrong for the name "${name}"`);
    const c = await cloneProfile(src, join(box, `clone ${name}`), { prune: false, resetIdentity: false });
    assert.equal((await hashTree(c.dir)).root, before.root, `clone went wrong for the name "${name}"`);
  }
});

test('archive does not overwrite unless allowed, and does not write inside the profile itself', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const out = join(box, 'a.tar.zst');
  await archiveProfile(src, { out });
  await assert.rejects(() => archiveProfile(src, { out }), /already exists/);
  await archiveProfile(src, { out, force: true });
  await assert.rejects(() => archiveProfile(src, { out: join(src, 'a.tar') }), /inside the profile itself/);
  await assert.rejects(() => archiveProfile(join(box, 'does-not-exist'), {}), /Profile directory not found/);
});

test('restore does not silently overwrite an existing directory', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const a = await archiveProfile(src, { out: join(box, 'a.tar.zst') });

  const busy = join(box, 'has-data');
  mkdirSync(busy, { recursive: true });
  writeFileSync(join(busy, 'important.txt'), 'do not delete me');
  await assert.rejects(() => restoreProfile(a.archive, busy), /not empty/);
  assert.ok(existsSync(join(busy, 'important.txt')), 'the old file must remain intact when restore is refused');

  await restoreProfile(a.archive, busy, { force: true });
  assert.ok(!existsSync(join(busy, 'important.txt')));
  assert.ok(existsSync(join(busy, 'Default', 'Cookies')));

  // An empty directory does not need force.
  const empty = join(box, 'empty');
  mkdirSync(empty);
  await restoreProfile(a.archive, empty);
  assert.ok(existsSync(join(empty, 'Local State')));

  await assert.rejects(() => restoreProfile(join(box, 'missing.zst'), join(box, 'x')), /Archive not found/);
});

test('clone preserves the content and reports the right mode', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'template'));
  const before = await hashTree(src);

  const c = await cloneProfile(src, join(box, 'clone'), { prune: false, resetIdentity: false });
  assert.equal((await hashTree(c.dir)).root, before.root);
  assert.equal(c.mode, canClone(box) ? 'clonefile' : 'copy');
  assert.ok(c.bytes > 0);

  // Force a plain copy: the result must be identical, only the mode differs.
  const p = await cloneProfile(src, join(box, 'clone2'), { cow: false, prune: false, resetIdentity: false });
  assert.equal(p.mode, 'copy');
  assert.equal((await hashTree(p.dir)).root, before.root);
});

test('clone with cleanup: drops caches, removes identity, keeps the unclassified group intact', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'template'));
  const c = await cloneProfile(src, join(box, 'clone'));

  assert.ok(!existsSync(join(c.dir, 'Default/Web Applications')));
  assert.ok(!existsSync(join(c.dir, 'Default/GPUCache')));
  assert.ok(!existsSync(join(c.dir, 'GrShaderCache')));
  assert.ok(!existsSync(join(c.dir, 'Default/Service Worker/ScriptCache')));
  assert.ok(!existsSync(join(c.dir, 'Default/MediaDeviceSalts')), 'the salt must be deleted so the clone does not share a deviceId');
  assert.deepEqual(c.reset, ['Default/MediaDeviceSalts']);

  // User data and the unclassified group must remain.
  for (const rel of ['Default/Cookies', 'Default/History', 'Default/Local Storage/leveldb/CURRENT',
    'Default/Service Worker/Database/CURRENT', 'Default/DIPS', 'Default/Reporting and NEL',
    'Default/chrome_cart_db/000001.log']) {
    assert.ok(existsSync(join(c.dir, rel)), `${rel} must remain after the clone`);
  }
  // The template must not be touched.
  assert.ok(existsSync(join(src, 'Default/Web Applications')));
  assert.ok(existsSync(join(src, 'Default/MediaDeviceSalts')));
});

test('clone rejects a non-empty destination and rejects cloning into itself', async (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'template'));
  const busy = join(box, 'busy');
  mkdirSync(busy);
  writeFileSync(join(busy, 'keep-me'), 'x');
  await assert.rejects(() => cloneProfile(src, busy), /not empty/);
  assert.ok(existsSync(join(busy, 'keep-me')));

  await assert.rejects(() => cloneProfile(src, join(src, 'inside')), /into itself/);
  await assert.rejects(() => cloneProfile(src, src, { force: true }), /into itself/);
  await assert.rejects(() => cloneProfile(join(box, 'missing'), join(box, 'x')), /Template not found/);
});

test('path classification: keep / drop / unknown', () => {
  assert.equal(classifyPath('Default/Cookies'), 'keep');
  assert.equal(classifyPath('Default/Cookies-journal'), 'keep', 'a -journal file follows the main file');
  assert.equal(classifyPath('Default/Local Storage/leveldb/000003.log'), 'keep');
  assert.equal(classifyPath('Default/Web Applications'), 'drop');
  assert.equal(classifyPath('Default/Web Applications/Manifest Resources/x/Icons/48.png'), 'drop');
  assert.equal(classifyPath('Default/Service Worker/ScriptCache'), 'drop');
  assert.equal(classifyPath('Default/Service Worker/Database'), 'keep', 'service worker registrations are kept');
  assert.equal(classifyPath('Default/chrome_cart_db'), 'unknown');
  assert.equal(classifyPath('./Default/Cookies'), 'keep', 'the ./ form is accepted too');

  // The most important rule: when unsure, keep.
  assert.equal(shouldKeep('Default/chrome_cart_db'), true);
  assert.equal(shouldKeep('Default/Cookies'), true);
  assert.equal(shouldKeep('Default/GPUCache'), false);

  // No entry is in both KEEP and DISPOSABLE.
  for (const k of KEEP) assert.ok(!DISPOSABLE.includes(k), `${k} is in both lists`);
  for (const i of IDENTITY) assert.equal(typeof i, 'string');
});

test('SQLite sidecar files share the fate of the main file', () => {
  // The WAL holds exactly the newest data, so dropping it while keeping the main file loses data.
  for (const s of ['-journal', '-wal', '-shm']) {
    assert.equal(classifyPath(`Default/DIPS${s}`), 'keep', `Default/DIPS${s} must follow Default/DIPS`);
    assert.equal(classifyPath(`Default/Affiliation Database${s}`), 'drop');
  }
});

test('state that a site can see is kept, even when it is empty', () => {
  // The four entries the README marked "needs a person to decide": classified only after inspecting the files in place, the reasons are written in shrink.mjs.
  for (const rel of ['Default/DIPS', 'Default/Reporting and NEL', 'Default/Device Bound Sessions',
    'Default/ServerCertificate']) {
    assert.equal(classifyPath(rel), 'keep', `${rel} deleting it makes the site see a brand-new profile`);
  }
  // mediaCapabilities.decodingInfo() can read these two stores, so this is a fingerprint surface.
  assert.equal(classifyPath('Default/VideoDecodeStats'), 'keep');
  assert.equal(classifyPath('Default/WebrtcVideoStats'), 'keep');
  // Prefetch/preconnect learned from earlier visits; the server sees that difference.
  assert.equal(classifyPath('Default/Network Action Predictor'), 'keep');
});

test('component packages and Chrome measurement ledgers are dropped', () => {
  // None of the entries in this group come from browsing the web, and a web page cannot read them.
  for (const rel of ['CertificateRevocation', 'CertificateRevocation/10958/crl-set', 'OnDeviceHeadSuggestModel',
    'ZxcvbnData', 'Subresource Filter/Indexed Rules/38/9.74.0/Ruleset Data', 'PKIMetadata', 'OptimizationHints',
    'segmentation_platform/ukm_db', 'Default/shared_proto_db', 'Default/Affiliation Database']) {
    assert.equal(classifyPath(rel), 'drop', `${rel} must be droppable`);
  }
});

test('entries deliberately left alone stay in the unclassified group', () => {
  // Left out for lack of evidence, not because they were forgotten: extensions are the README branch that is still open, and the
  // rest are small and nobody knows who reads them. Better to leave a few KB behind than delete the wrong thing.
  for (const rel of ['Default/Extensions', 'Default/Local Extension Settings', 'Default/Storage',
    'Default/Site Characteristics Database', 'Default/heavy_ad_intervention_opt_out.db', 'Safe Browsing']) {
    assert.equal(classifyPath(rel), 'unknown', `${rel} is undecided so it must be left alone`);
    assert.equal(shouldKeep(rel), true);
  }
});

test('surveyProfile adds up the size correctly by group', (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const s = surveyProfile(src);
  const sum = s.totals.keep + s.totals.drop + s.totals.unknown;
  assert.equal(sum, s.totals.bytes);
  assert.equal(s.totals.bytes, dirUsage(src).apparentBytes);
  assert.ok(s.totals.drop > 0 && s.totals.keep > 0 && s.totals.unknown > 0);

  const rels = s.entries.map((e) => e.rel);
  assert.ok(rels.includes('Default/Web Applications'));
  assert.ok(rels.includes('Default/Service Worker/ScriptCache'), 'must descend when the parent directory is unclassified');
  assert.ok(rels.includes('Default/Service Worker/Database'));
  // No entry is counted twice (parent and child both appearing).
  for (const a of rels) for (const b of rels) assert.ok(a === b || !b.startsWith(a + '/'), `${b} is inside ${a}`);
});

test('pruneProfile only deletes the drop group, and dryRun deletes nothing', (t) => {
  const box = sandbox(t);
  const src = fakeProfile(join(box, 'p'));
  const dry = pruneProfile(src, { dryRun: true });
  assert.ok(dry.freedBytes > 0);
  assert.ok(existsSync(join(src, 'Default/Web Applications')));

  const real = pruneProfile(src);
  assert.deepEqual(real.removed.sort(), dry.removed.sort());
  assert.ok(!existsSync(join(src, 'Default/Web Applications')));
  assert.ok(!existsSync(join(src, 'GrShaderCache')));
  assert.ok(existsSync(join(src, 'Default/Cookies')));
  assert.ok(existsSync(join(src, 'Default/chrome_cart_db')), 'the unknown group must not be touched');
  assert.ok(!existsSync(join(src, 'CertificateRevocation')), 'component packages are dropped');
  assert.ok(!existsSync(join(src, 'Default/Affiliation Database-journal')), 'the sidecar file follows the main file');
  assert.ok(existsSync(join(src, 'Default/DIPS-wal')), 'the DIPS WAL must stay together with DIPS');
  assert.equal(surveyProfile(src).totals.drop, 0);
});

test('no operation can reach outside the profile directory', (t) => {
  const box = sandbox(t);
  const root = join(box, 'profile');
  mkdirSync(root, { recursive: true });
  const outside = join(box, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'must not be deleted');

  assert.throws(() => assertInside(root, join(root, '..', 'outside')), /outside the allowed/);
  assert.throws(() => removeInside(root, '../outside'), /outside the allowed/);
  assert.throws(() => removeInside(root, '../outside/secret.txt'), /outside the allowed/);
  assert.throws(() => removeInside(root, '.'), /Refusing to delete the profile directory itself/);
  assert.throws(() => removeInside(root, ''), /Refusing to delete the profile directory itself/);

  // A symlink pointing outside cannot slip through either.
  symlinkSync(outside, join(root, 'way-out'));
  assert.throws(() => removeInside(root, 'way-out/secret.txt'), /outside the allowed/);
  assert.ok(existsSync(join(outside, 'secret.txt')));

  // Inside the boundary it can be deleted.
  writeFileSync(join(root, 'junk.txt'), 'x');
  removeInside(root, 'junk.txt');
  assert.ok(!existsSync(join(root, 'junk.txt')));
});

test('pickCodec and dirUsage', (t) => {
  const box = sandbox(t);
  assert.equal(pickCodec('gzip'), 'gzip');
  assert.equal(pickCodec(), hasTool('zstd') ? 'zstd' : 'gzip');
  if (!hasTool('zstd')) assert.throws(() => pickCodec('zstd'), /not available/);

  const src = fakeProfile(join(box, 'p'));
  const u = dirUsage(src);
  assert.ok(u.files >= 14);
  assert.ok(u.apparentBytes > 0);
  assert.ok(u.diskBytes >= u.apparentBytes, 'disk is allocated by block so it is never smaller than the total size');
  assert.deepEqual(dirUsage(join(box, 'does-not-exist')), { apparentBytes: 0, diskBytes: 0, files: 0 });
  assert.equal(readdirSync(src).length > 0, true);
});

test('hasTool and diskFreeBytes work without macOS-only binaries (/usr/bin/which, /bin/df)', (t) => {
  // Both used to shell out to fixed macOS paths; on Windows neither exists and every answer was "no tool"/a crash.
  const box = sandbox(t);
  assert.equal(hasTool('node'), true, 'node is on PATH while the test suite runs');
  assert.equal(hasTool('outis-no-such-tool-xyz'), false);
  const free = diskFreeBytes(box);
  assert.ok(Number.isFinite(free) && free > 0, `free space is a positive number, got ${free}`);
});
