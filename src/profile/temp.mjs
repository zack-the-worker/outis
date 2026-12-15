// Temporary profiles: tmp-xxxxxxxx names, their folders, and the random config (window size, seed) they are drawn with.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomInt } from 'node:crypto';
import { DATA_ROOT, hostPlatform, normalizeConf, assertConsistent, engineIdOf, engineStore, externalDefaultPlatform, visible } from './config.mjs';
import { FP_ENGINE } from '../engine/engines.mjs';
import { fieldsOf } from '../engine/external.mjs';


// --- Temporary profiles -------------------------------------------------------
// A throwaway profile for an agent's odd jobs: no entry in profiles.json, the directory lives at
// <DATA_ROOT>/temp/<name> (outside profiles/, so listProfileNames() does not see it) and closing it deletes
// everything. Every launch is a new identity: the fingerprint seed and the window size are drawn at random.
//
// The name is "tmp-" + 8 hex characters. It is still valid under isValidName (the session record and the forwarder route
// both use the name), and the "tmp-" prefix is forbidden for regular profiles (the Local API blocks it at creation) so they never clash.
export const TEMP_ROOT = join(DATA_ROOT, 'temp');
export const isTempName = (name) => typeof name === 'string' && /^tmp-[0-9a-f]{8}$/.test(name);
export const isReservedName = (name) => typeof name === 'string' && /^tmp-/i.test(visible(name));
export const newTempName = () => `tmp-${randomBytes(4).toString('hex')}`;
export const tempDir = (name) => join(TEMP_ROOT, name);

/**
 * Where a profile's downloads go. A saved profile downloads OUTSIDE its own folder, because that folder may be
 * archived when the profile stops and the files would disappear into the archive. A temporary profile keeps them
 * inside its folder, so they are deleted with it (its tool description promises exactly that).
 */
export const downloadDirOf = (name, root = DATA_ROOT) =>
  isTempName(name) ? join(root, 'temp', name, 'Downloads') : join(root, 'downloads', name);
export const tempCacheDir = (name) => join(tmpdir(), 'sb-cache', 'temp', name);

// Window sizes common on laptops/desktops: the window is part of the identity too (innerWidth, outerWidth).
export const TEMP_WINDOW_SIZES = ['1280,800', '1280,900', '1366,768', '1440,900', '1536,864', '1600,900'];

// The operating system the site sees: defaults to matching the real machine. If drawn at random among three systems, the fonts, GPU and
// keyboard behavior of the real machine would disagree with the declared system, the kind of mismatch a check page catches first.
export const HOST_PLATFORM = hostPlatform(process.platform);

/**
 * Config for a temporary profile: accepts the fields that make sense for one-off use and draws the
 * rest at random. It does not accept `name` (its id is all it has), `compress` (the directory is deleted, not compressed), `credentials` (credentials
 * are assigned to persistent profiles) or `reopenLast` (there is no later launch to reopen). Calling it again on its own result returns the same thing, so the layer above can build
 * it first for display and then pass it down to startTempProfile.
 * `rand(min, max)` returns an integer in [min, max); injected for tests.
 */
export function tempConf(input = {}, { rand = randomInt, engines = engineStore } = {}) {
  const { windowSize, ...rest } = input ?? {};
  for (const k of ['name', 'compress', 'credentials', 'reopenLast']) {
    if (rest[k] != null) throw new Error(`A temporary profile does not accept "${k}"`);
  }
  const conf = normalizeConf(rest, { engines });
  if (windowSize != null && (typeof windowSize !== 'string' || !/^\d{3,4},\d{3,4}$/.test(windowSize))) {
    throw new Error('windowSize must look like "1366,768"');
  }
  assertConsistent(conf);
  // An external engine only gets the device settings its args have a placeholder for (normalizeConf refuses the others).
  const record = engineIdOf(conf) === FP_ENGINE ? null : engines.record(conf.engine);
  const uses = (f) => !record || fieldsOf(record).includes(f);
  return {
    ...conf,
    timezone: conf.timezone ?? 'auto',
    locale: conf.locale ?? 'auto',
    ...(uses('fpPlatform') ? { fpPlatform: conf.fpPlatform ?? (record ? externalDefaultPlatform(record, HOST_PLATFORM) : HOST_PLATFORM) } : {}),
    ...(uses('fpSeed') ? { fpSeed: conf.fpSeed ?? rand(0, 2147483647) } : {}),
    windowSize: windowSize ?? TEMP_WINDOW_SIZES[rand(0, TEMP_WINDOW_SIZES.length)],
  };
}
