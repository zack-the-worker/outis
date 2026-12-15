// Encrypt a whole file with AES-256-GCM, streaming: a profile archive can be hundreds of MB, and reading it all into RAM
// is not an option. Used for profile archives at rest (src/profile/storage.mjs).
//
// Format: "SBENC1\n" (7 bytes) · 12-byte iv · ciphertext · 16-byte tag.
// The header is part of the AAD, so changing the magic/version breaks the tag instead of being silently decrypted wrongly.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, openSync, readSync, closeSync, fstatSync, renameSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('SBENC1\n');
const IV = 12;
const TAG = 16;

export const isEncryptedFile = (file) => {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(MAGIC.length);
    return readSync(fd, b, 0, b.length, 0) === b.length && b.equals(MAGIC);
  } finally {
    closeSync(fd);
  }
};

/** Encrypt `src` into `dst` (writes a temp file then renames it, mode 600). */
export async function encryptFile(src, dst, key) {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(MAGIC);
  const tmp = `${dst}.tmp`;
  try {
    await pipeline(
      createReadStream(src),
      c,
      async function* (body) {
        yield Buffer.concat([MAGIC, iv]);
        for await (const chunk of body) yield chunk;
        // By this point the cipher has finished final(), so the tag is available.
        yield c.getAuthTag();
      },
      createWriteStream(tmp, { mode: 0o600 }),
    );
    renameSync(tmp, dst);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Decrypt `src` into `dst`. A wrong key or a modified file throws, and leaves no `dst` behind. */
export async function decryptFile(src, dst, key) {
  const fd = openSync(src, 'r');
  let iv, tag, size;
  try {
    size = fstatSync(fd).size;
    if (size < MAGIC.length + IV + TAG) throw new Error('Encrypted file is truncated');
    const head = Buffer.alloc(MAGIC.length + IV);
    readSync(fd, head, 0, head.length, 0);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not an encrypted file from this tool');
    iv = head.subarray(MAGIC.length);
    tag = Buffer.alloc(TAG);
    readSync(fd, tag, 0, TAG, size - TAG);
  } finally {
    closeSync(fd);
  }
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAAD(MAGIC);
  d.setAuthTag(tag);
  const tmp = `${dst}.tmp`;
  try {
    const start = MAGIC.length + IV;
    const end = size - TAG - 1;
    const src$ = end >= start ? createReadStream(src, { start, end }) : (async function* () {})();
    await pipeline(src$, d, createWriteStream(tmp, { mode: 0o600 }));
    renameSync(tmp, dst);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(/auth|unable to authenticate/i.test(e.message) ? 'Wrong key or the file has been modified' : e.message);
  }
}
