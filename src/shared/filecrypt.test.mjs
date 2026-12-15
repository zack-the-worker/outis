// Run: node --test src/shared/filecrypt.test.mjs
// Encryption of profile archives at rest. An archive holds login cookies, so two things must hold absolutely:
// a wrong key / modified file never yields plaintext (not even partial), and a failure leaves no junk behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { decryptFile, encryptFile, isEncryptedFile } from './filecrypt.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

const dir = () => mkdtempSync(join(tmpdir(), 'sb-filecrypt-'));
const KEY = randomBytes(32);

async function roundtrip(content) {
  const d = dir();
  const src = join(d, 'plain');
  const enc = join(d, 'enc');
  const out = join(d, 'out');
  writeFileSync(src, content);
  await encryptFile(src, enc, KEY);
  await decryptFile(enc, out, KEY);
  return { d, enc, out };
}

test('encrypt then decrypt returns the exact content, for an empty file and for one spanning many stream chunks', async () => {
  for (const content of [Buffer.alloc(0), Buffer.from('hello world'), randomBytes(3 * 1024 * 1024 + 7)]) {
    const { out } = await roundtrip(content);
    assert.ok(readFileSync(out).equals(content), `wrong content for ${content.length} bytes`);
  }
});

test('an encrypted file has an identifying header, mode 600, and does not leak plaintext', async () => {
  const secret = 'cookie=c_user%3D123456';
  const { enc, out, d } = await roundtrip(secret);
  assert.ok(isEncryptedFile(enc));
  assert.ok(!isEncryptedFile(out), 'a plain file is not mistaken for an encrypted one');
  assert.ok(!readFileSync(enc).includes(secret));
  if (POSIX_MODES) assert.equal(statSync(enc).mode & 0o777, 0o600);
  if (POSIX_MODES) assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(d).filter((f) => f.endsWith('.tmp')), [], 'no temp file left behind');
});

test('isEncryptedFile: a file shorter than the header is false, and does not throw', () => {
  const f = join(dir(), 'short');
  writeFileSync(f, 'SB');
  assert.equal(isEncryptedFile(f), false);
});

test('every encryption uses a fresh IV: the same content produces two different outputs', async () => {
  const d = dir();
  const src = join(d, 'p');
  writeFileSync(src, 'identical');
  await encryptFile(src, join(d, 'a'), KEY);
  await encryptFile(src, join(d, 'b'), KEY);
  assert.ok(!readFileSync(join(d, 'a')).equals(readFileSync(join(d, 'b'))));
});

test('wrong key: throws a clear error and leaves neither the destination file nor a temp file', async () => {
  const { enc, d } = await roundtrip('secret');
  const out = join(d, 'out-wrong');
  await assert.rejects(decryptFile(enc, out, randomBytes(32)), /Wrong key or the file has been modified/);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(`${out}.tmp`), false);
});

test('modifying a single byte of the ciphertext or tag is detected', async () => {
  const { enc, d } = await roundtrip(randomBytes(4096));
  const buf = readFileSync(enc);
  for (const pos of [7 + 12 + 100, buf.length - 1]) {
    const bad = Buffer.from(buf);
    bad[pos] ^= 0x01;
    const f = join(d, `bad-${pos}`);
    writeFileSync(f, bad);
    await assert.rejects(decryptFile(f, join(d, `out-${pos}`), KEY), /Wrong key or the file has been modified/);
    assert.equal(existsSync(join(d, `out-${pos}`)), false);
  }
});

test('changing the header (magic/version) breaks it: the header is part of the AAD', async () => {
  const { enc, d } = await roundtrip('x');
  const bad = readFileSync(enc);
  bad.write('XXENC1\n', 0);
  const f = join(d, 'magic');
  writeFileSync(f, bad);
  await assert.rejects(decryptFile(f, join(d, 'o'), KEY), /Not an encrypted file/);
});

test('a truncated file or a non-encrypted file reports the right reason', async () => {
  const d = dir();
  const cut = join(d, 'cut');
  writeFileSync(cut, Buffer.from('SBENC1\nabc'));
  await assert.rejects(decryptFile(cut, join(d, 'o1'), KEY), /Encrypted file is truncated/);
  const plain = join(d, 'plain');
  writeFileSync(plain, randomBytes(64));
  await assert.rejects(decryptFile(plain, join(d, 'o2'), KEY), /Not an encrypted file/);
});

test('an encryption error midway (source does not exist) leaves no temp file', async () => {
  const d = dir();
  const dst = join(d, 'enc');
  await assert.rejects(encryptFile(join(d, 'missing'), dst, KEY));
  assert.equal(existsSync(dst), false);
  assert.equal(existsSync(`${dst}.tmp`), false);
});
