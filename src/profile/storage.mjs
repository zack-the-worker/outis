// Profiles on disk: list, create (optionally cloned from a template), delete, size/info, and the compressed or
// encrypted archive a profile is packed into while closed.
import { mkdirSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { archiveProfile, restoreProfile, cloneProfile } from './shrink.mjs';
import { clearLastUrl } from './lasturl.mjs';
import { encryptFile, decryptFile } from '../shared/filecrypt.mjs';
import { readAllConf, saveConf, isValidName, PROFILES_ROOT, profileDir, engineIdOf, engineOf, engineStore } from './config.mjs';
import { FP_ENGINE } from '../engine/engines.mjs';
import { downloadDirOf } from './temp.mjs';


// --- Compressed profiles ----------------------------------------------------
// A profile with `compress` on is left, after closing, as a single file sitting NEXT TO the directory:
// profiles/<name>.tar.zst. listProfileNames() only accepts directories, so this file is not counted as
// a separate profile; its name is derived separately below.
// `.tar.sbenc`: an archive encrypted with a subkey of the credential vault (filecrypt.mjs). The suffix still
// starts with `.tar` so listProfileNames() derives the profile name the same way as for any other archive.
export const ENC_EXT = '.tar.sbenc';
export const ARCHIVE_EXT = [ENC_EXT, '.tar.zst', '.tar.gz'];

// The key source for encrypted archives. The launcher knows nothing about the credential vault: the Local API sets this function,
// and it returns a 32-byte Buffer when the vault is open and null when it is locked or not set up.
export let archiveKeyOf = () => null;
export function setArchiveKeySource(fn) {
  archiveKeyOf = typeof fn === 'function' ? fn : () => null;
}

export const archivesOf = (dir) => ARCHIVE_EXT.map((ext) => dir + ext).filter(existsSync);

// Normally there is only one file. If both suffixes exist (last time the machine had zstd, this time not) take the newest file.
export function findArchive(dir) {
  const files = archivesOf(dir);
  if (files.length < 2) return files[0] ?? null;
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

export const isEmptyDir = (dir) => !existsSync(dir) || readdirSync(dir).length === 0;

// Unpack the archive back into a directory, then delete the archive. Only done when the directory does not exist or is empty:
// if the directory is still there, the last close was interrupted while compressing, and the copy in the directory is the newest.
export async function restoreIfArchived(dir) {
  if (!isEmptyDir(dir)) return null;
  const archive = findArchive(dir);
  if (!archive) return null;
  let res;
  let plain = archive;
  try {
    if (archive.endsWith(ENC_EXT)) {
      const key = archiveKeyOf();
      if (!key) throw new Error('the profile was compressed with encryption; unlock the credential vault first');
      plain = `${dir}.tar.dec`;
      await decryptFile(archive, plain, key);
    }
    // The codec is detected by magic bytes in restoreProfile, not by file extension.
    res = await restoreProfile(plain, dir, { force: true });
  } catch (e) {
    // Keep the archive: it is the only copy that still has the data, so even when broken do not delete it yourself.
    throw new Error(`Could not unpack the profile from ${archive}: ${e.message}`);
  } finally {
    if (plain !== archive) rmSync(plain, { force: true });
  }
  rmSync(archive, { force: true });
  return res;
}

// Compress the directory, then delete it. Order matters: only delete the directory once the archive is fully WRITTEN, so if we die midway
// the directory is still intact and the next launch can still use it.
//
// When the credential vault is open the archive is encrypted: the session cookies in a profile are the most valuable thing on
// disk (straight into the account, no password or 2FA needed), and the archive is the form a profile sits in longest.
// When the vault is locked or not set up it compresses plainly as before, rather than refusing to compress.
export async function archiveAndRemove(dir) {
  if (!existsSync(dir)) return null;
  const res = await archiveProfile(dir, { force: true });
  const key = archiveKeyOf();
  if (key) {
    const enc = dir + ENC_EXT;
    try {
      await encryptFile(res.archive, enc, key);
    } finally {
      rmSync(res.archive, { force: true });
    }
    res.archive = enc;
    res.encrypted = true;
  }
  // If the machine switched from zstd to gzip (or the other way round), clean up the old file, so the next launch does not unpack the stale copy.
  for (const old of archivesOf(dir)) if (old !== res.archive) rmSync(old, { force: true });
  rmSync(dir, { recursive: true, force: true });
  return res;
}

// A profile exists when there is a directory in profiles/<engine>/ (fingerprint-chromium or a registered external engine),
// an archive next to it, or an entry in profiles.json. Names are unique across engines.
export function listProfileNames() {
  const names = [];
  for (const engine of [FP_ENGINE, ...engineStore.ids()]) {
    const base = PROFILES_ROOT(engine);
    const entries = existsSync(base) ? readdirSync(base, { withFileTypes: true }) : [];
    names.push(...entries.filter((d) => d.isDirectory()).map((d) => d.name));
    // A compressed profile has no directory; take the name from "<name>.tar.zst" so it does not vanish from the list.
    names.push(...entries
      .filter((d) => d.isFile() && ARCHIVE_EXT.some((ext) => d.name.endsWith(ext)))
      .map((d) => d.name.slice(0, d.name.lastIndexOf('.tar'))));
  }
  return [...new Set([...names, ...Object.keys(readAllConf())])].filter(isValidName).sort();
}

// template: the name of an existing profile; its content is copied into the new profile by copy-on-write clone.
// cloneProfile keeps the defaults prune + resetIdentity, so the copy carries neither the caches nor the
// template's MediaDeviceSalts (the thing that makes two profiles return the same deviceId for the same site).
export async function createProfile(name, conf = {}, { template } = {}) {
  const engine = engineIdOf(conf);
  const dir = profileDir(name, engine);
  if (template != null) {
    // A folder written by one Chromium version must not be opened by another, and cookies are sealed per engine.
    const from = engineOf(template);
    if (from !== engine) throw new Error(`Template "${template}" runs on ${from}; a clone must use the same engine`);
    const src = profileDir(template);
    try {
      await cloneProfile(src, dir);
    } catch (e) {
      // A clone that fails midway leaves a half-built directory; delete it before reporting the error, so nobody later mistakes it for a good profile.
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    // The last URL is the template's browsing history, not the new profile's.
    clearLastUrl(dir);
  }
  saveConf(name, conf);
  mkdirSync(dir, { recursive: true });
}

// Delete a profile completely: the directory, the archive next to it, and the entry in profiles.json.
// Calling this loses data and it cannot be recovered; the layer above must be sure the
// profile is closed, because deleting the directory under a running Chrome makes it keep writing
// into the directory that just vanished and leave junk behind.
export function deleteProfile(name) {
  const dir = profileDir(name);
  const archives = archivesOf(dir);
  // Delete the config first: if the file delete fails midway we are left with an orphan directory,
  // which is still better than a config entry pointing at a directory that no longer exists.
  saveConf(name, null);
  for (const a of archives) rmSync(a, { force: true });
  rmSync(dir, { recursive: true, force: true });
  // Saved profiles download outside their own folder (see downloadDirOf): those files belong to this identity too.
  const downloads = downloadDirOf(name);
  rmSync(downloads, { recursive: true, force: true });
  return { removed: { dir: dir, archives, downloads } };
}

// Empty a profile's browser data (cookies, sessions, history, the last URL) and drop its archive, keeping the settings
// and the download folder. The layer above must make sure the profile is closed, as for deleteProfile.
export function clearProfileData(name) {
  const dir = profileDir(name);
  const archives = archivesOf(dir);
  for (const a of archives) rmSync(a, { force: true });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return { removed: { dir, archives } };
}

// Whether the profile has anything on disk (its folder or an archive of it). A profile from the stock Chrome days can be
// listed for its settings alone, with nothing in the engine's folder yet.
export const hasProfileData = (name) => existsSync(profileDir(name)) || archivesOf(profileDir(name)).length > 0;

// The size is the total file size, not the number of disk blocks as `du` reports.
// A compressed profile reports the archive file size and archived: true.
export function profileInfo(name) {
  const dir = profileDir(name);
  let sizeBytes = 0;
  let lastOpenedAt = null;
  if (existsSync(dir)) {
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      try {
        sizeBytes += statSync(join(e.parentPath, e.name)).size;
      } catch {}
    }
    const state = join(dir, 'Local State');
    if (existsSync(state)) lastOpenedAt = statSync(state).mtime.toISOString();
  }
  const archive = isEmptyDir(dir) ? findArchive(dir) : null;
  if (archive) {
    const st = statSync(archive);
    return { sizeBytes: st.size, lastOpenedAt: st.mtime.toISOString(), archived: true };
  }
  return { sizeBytes, lastOpenedAt, archived: false };
}
