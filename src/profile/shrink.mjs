// Shrink and clone profiles: compress when idle, unpack when needed, create a new profile by
// copy-on-write clone from a template, and survey which files in a profile really need to be kept.
//
// This module deliberately does NOT import launcher.mjs: the launcher is being edited in parallel, and all we need here is
// directory paths, not anything about the engine. The price is that the cache list
// (DISPOSABLE) is duplicated; see the note where it is declared.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants as fsc, copyFileSync, createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readSync, closeSync, readdirSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { tarCommand, whichCommand } from '../shared/platform.mjs';

// ---------------------------------------------------------------------------
// Path safety
// ---------------------------------------------------------------------------

// Profile names are chosen by the user, so they may contain spaces, quotes, even "..".
// Every system command here is spawned with an argument array (no shell), so command injection is not a concern;
// the remaining risk is a path pointing outside the target directory, so every delete must go through this function.
// realpath is used for the part of the path that already exists so a symlink cannot slip outside.
function realOf(p) {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    // Does not exist yet: take the realpath of the parent directory and join the rest back on, so a symlink in the middle is still caught.
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(realOf(parent), abs.slice(parent.length + 1));
  }
}

export function assertInside(root, target) {
  const r = realOf(root);
  const t = realOf(target);
  if (t !== r && !t.startsWith(r + sep)) {
    throw new Error(`Path is outside the allowed directory: ${t} is not under ${r}`);
  }
  return t;
}

// Delete a relative path inside root. Never deletes root itself, never goes outside root.
export function removeInside(root, rel) {
  const target = assertInside(root, join(root, rel));
  if (target === realOf(root)) throw new Error('Refusing to delete the profile directory itself');
  rmSync(target, { recursive: true, force: true });
}

// Empty out a directory while keeping the directory itself (used before unpacking an archive over it).
function emptyDir(dir) {
  const root = realOf(dir);
  for (const name of readdirSync(root)) removeInside(root, name);
}

// The destination of restore/clone must be an empty directory, or not exist yet. Foreign files are not accepted:
// overwriting into somebody's home directory by mistake cannot be undone.
function prepareTarget(dir, { force }) {
  const abs = resolve(dir);
  if (existsSync(abs)) {
    const st = lstatSync(abs);
    if (!st.isDirectory()) throw new Error(`Destination exists and is not a directory: ${abs}`);
    if (readdirSync(abs).length) {
      if (!force) throw new Error(`Destination directory is not empty: ${abs} (pass force: true to overwrite)`);
      emptyDir(abs);
    }
  } else {
    mkdirSync(abs, { recursive: true });
  }
  return abs;
}

// ---------------------------------------------------------------------------
// Running system commands
// ---------------------------------------------------------------------------

const TAR = tarCommand({ platform: process.platform, env: process.env, exists: existsSync });

// `which` on macOS/Linux, `where` on Windows; both exit 0 only when the tool is on PATH.
export function hasTool(name) {
  return spawnSync(whichCommand(process.platform), [name], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).status === 0;
}

// Resolves when the process exits 0; otherwise rejects with its stderr. For tar running beside a zlib stream.
function exited(p, label) {
  return new Promise((res, rej) => {
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.once('error', rej);
    p.once('close', (code) => (code === 0 ? res() : rej(new Error(`${label} failed with exit code ${code}: ${err.trim()}`))));
  });
}

// Errors of a write into a reader that has closed its end of the pipe.
const CLOSED_EARLY = new Set(['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE']);

// Wait for both the process and the stream chain; when both fail, the process's own error explains more than EPIPE.
// readerMayStopEarly: the process reads the streams and may close its stdin once it has what it needs (tar stops at
// the end-of-archive marker, before the record padding after it). When it then exits 0, the closed pipe is not an error.
async function both(proc, streams, { readerMayStopEarly = false } = {}) {
  const [p, s] = await Promise.allSettled([proc, streams]);
  if (p.status === 'rejected') throw p.reason;
  if (s.status === 'rejected' && !(readerMayStopEarly && CLOSED_EARLY.has(s.reason?.code))) throw s.reason;
}

// Pipe a's stdout into b's stdin and wait for both. Used for `tar | zstd`: tar cannot compress with zstd
// (the bsdtar on this machine is built without libzstd), so two processes have to be chained.
function pipeline(a, b) {
  return new Promise((res, rej) => {
    let errA = '';
    let errB = '';
    a.stderr.on('data', (d) => (errA += d));
    b.stderr.on('data', (d) => (errB += d));
    a.stdout.pipe(b.stdin);
    // EPIPE when the later process dies first: the real error is already in errB, do not let it become uncaught.
    a.stdout.on('error', () => {});
    b.stdin.on('error', () => {});
    let left = 2;
    const codes = {};
    const done = (k) => (code) => {
      codes[k] = code;
      if (--left) return;
      if (codes.a === 0 && codes.b === 0) return res();
      rej(new Error(`${codes.a !== 0 ? `tar failed with exit code ${codes.a}: ${errA.trim()}` : ''} ${codes.b !== 0 ? `compression/decompression failed with exit code ${codes.b}: ${errB.trim()}` : ''}`.trim()));
    };
    a.once('error', rej);
    b.once('error', rej);
    a.once('close', done('a'));
    b.once('close', done('b'));
  });
}

// ---------------------------------------------------------------------------
// Measuring size
// ---------------------------------------------------------------------------

// apparentBytes: the total size of the files (like profileInfo in the launcher).
// diskBytes: the number of blocks actually occupied on disk (st_blocks). The two numbers often differ a lot when a
// profile has many small files, and only diskBytes can tell whether a copy-on-write clone costs disk space.
export function dirUsage(dir) {
  let apparentBytes = 0;
  let diskBytes = 0;
  let files = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      if (!e.isFile()) continue;
      try {
        const st = lstatSync(p);
        apparentBytes += st.size;
        diskBytes += st.blocks * 512;
        files += 1;
      } catch {}
    }
  };
  if (existsSync(dir)) walk(resolve(dir));
  return { apparentBytes, diskBytes, files };
}

// Free space available to this user on the volume that holds path (in bytes); statfs works on every OS, df does not.
export function diskFreeBytes(path) {
  const st = statfsSync(resolve(path));
  return Number(st.bavail) * Number(st.bsize);
}

// Hash the whole file tree to prove that unpacking loses no data.
// It hashes the relative path and the mode too, so a rename or a permission change shows up as well.
export async function hashTree(dir) {
  const root = resolve(dir);
  const entries = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        entries.push({ rel: relative(root, p), kind: 'd', mode: lstatSync(p).mode & 0o7777 });
        walk(p);
      } else if (e.isFile()) {
        entries.push({ rel: relative(root, p), kind: 'f', mode: lstatSync(p).mode & 0o7777 });
      } else {
        entries.push({ rel: relative(root, p), kind: '?', mode: 0 });
      }
    }
  };
  walk(root);
  const all = createHash('sha256');
  const files = [];
  for (const e of entries) {
    all.update(`${e.kind} ${e.mode.toString(8)} ${e.rel}\n`);
    if (e.kind !== 'f') continue;
    const h = createHash('sha256');
    await new Promise((res, rej) =>
      createReadStream(join(root, e.rel)).on('data', (d) => h.update(d)).once('end', res).once('error', rej));
    const digest = h.digest('hex');
    files.push({ rel: e.rel, sha256: digest });
    all.update(digest + '\n');
  }
  return { root: all.digest('hex'), files, entries: entries.length };
}

// ---------------------------------------------------------------------------
// Compress / unpack
// ---------------------------------------------------------------------------

// zstd compresses faster than gzip at the same ratio, but not every machine has it; detect it at run time instead of
// making the user install anything. gzip is done by Node's zlib, so it only needs a plain `tar` (bsdtar on macOS and
// Windows 10+, GNU tar on Linux: only the flags the two share are used).
export function pickCodec(prefer) {
  if (prefer === 'gzip') return 'gzip';
  if (prefer === 'zstd' || prefer == null) {
    if (hasTool('zstd')) return 'zstd';
    if (prefer === 'zstd') throw new Error('zstd is not available on this machine');
  }
  return 'gzip';
}

const MAGIC = { zstd: [0x28, 0xb5, 0x2f, 0xfd], gzip: [0x1f, 0x8b] };

// Detect by magic bytes rather than by extension: a file someone renamed still unpacks correctly.
export function codecOf(archive) {
  const fd = openSync(resolve(archive), 'r');
  try {
    const buf = Buffer.alloc(4);
    readSync(fd, buf, 0, 4, 0);
    for (const [name, sig] of Object.entries(MAGIC)) {
      if (sig.every((b, i) => buf[i] === b)) return name;
    }
  } finally {
    closeSync(fd);
  }
  throw new Error(`Unrecognized compression format of ${archive}`);
}

const EXT = { zstd: '.tar.zst', gzip: '.tar.gz' };

/**
 * Compress a profile directory into one file.
 * @param {string} dir profile directory (user-data-dir)
 * @param {object} [opts]
 * @param {string} [opts.out] destination file path; defaults to `<dir>.tar.zst` (or .tar.gz)
 * @param {'zstd'|'gzip'} [opts.codec] force a codec; defaults to zstd if the machine has it
 * @param {number} [opts.level] compression level (zstd 1..19, gzip 1..9); defaults to zstd 10, gzip 6
 * @param {boolean} [opts.force] allow overwriting an existing destination file
 * @returns {Promise<{archive:string, codec:string, level:number, srcBytes:number, archiveBytes:number, ratio:number, ms:number}>}
 */
export async function archiveProfile(dir, opts = {}) {
  const src = resolve(dir);
  if (!existsSync(src) || !statSync(src).isDirectory()) throw new Error(`Profile directory not found: ${src}`);
  const codec = pickCodec(opts.codec);
  const level = opts.level ?? (codec === 'zstd' ? 10 : 6);
  const archive = resolve(opts.out ?? src + EXT[codec]);
  if (existsSync(archive) && !opts.force) throw new Error(`Destination file already exists: ${archive} (pass force: true to overwrite)`);
  if (archive === src || archive.startsWith(src + sep)) throw new Error('Refusing to write the archive inside the profile itself');

  const { apparentBytes: srcBytes } = dirUsage(src);
  // Write to a temp file then rename: if interrupted midway, no half-written archive is left for someone to mistake for a good one.
  const tmp = `${archive}.part`;
  mkdirSync(dirname(archive), { recursive: true });
  const t0 = performance.now();
  try {
    // Run inside src and archive `.`: the archive carries no profile name, so it can be unpacked under any name. The
    // path goes in as cwd, never as an argument: Windows tar reads arguments in the ANSI code page and mangles accents.
    const tarArgs = ['--create', '--file', '-', '.'];
    const tarOpts = { cwd: src, windowsHide: true };
    if (codec === 'zstd') {
      // zstd only ever sees pipes, never a file name: on Windows it cannot open a path with non-ASCII characters.
      const zstd = spawn('zstd', ['-q', `-${level}`, '-T0', '-c'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await both(
        pipeline(spawn(TAR, tarArgs, { ...tarOpts, stdio: ['ignore', 'pipe', 'pipe'] }), zstd),
        streamPipeline(zstd.stdout, createWriteStream(tmp)),
      );
    } else {
      const tar = spawn(TAR, tarArgs, { ...tarOpts, stdio: ['ignore', 'pipe', 'pipe'] });
      await both(exited(tar, 'tar'), streamPipeline(tar.stdout, createGzip({ level }), createWriteStream(tmp)));
    }
    renameSync(tmp, archive);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  const ms = performance.now() - t0;
  const archiveBytes = statSync(archive).size;
  return { archive, codec, level, srcBytes, archiveBytes, ratio: srcBytes / archiveBytes, ms };
}

/**
 * Unpack an archive back into a profile directory.
 * @param {string} archive file created by archiveProfile
 * @param {string} dir destination directory; must not exist yet or must be empty, unless force
 * @param {object} [opts]
 * @param {boolean} [opts.force] wipe the destination directory before unpacking
 * @returns {Promise<{dir:string, codec:string, bytes:number, files:number, ms:number}>}
 */
export async function restoreProfile(archive, dir, opts = {}) {
  const src = resolve(archive);
  if (!existsSync(src)) throw new Error(`Archive not found: ${src}`);
  const codec = codecOf(src);
  const dst = prepareTarget(dir, { force: !!opts.force });
  const t0 = performance.now();
  // -p: keep file permissions. Chrome sets 0700 on Default/ itself; losing that would not be fatal, but the
  // profile would differ from the original, and the goal of this function is to unpack to an identical result.
  // dst goes in as cwd, not --directory, for the same Windows code-page reason as in archiveProfile.
  const tarArgs = ['--extract', '--file', '-', '-p'];
  const tarOpts = { cwd: dst, windowsHide: true };
  try {
    if (codec === 'zstd') {
      const zstd = spawn('zstd', ['-q', '-d', '-c'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await both(
        pipeline(zstd, spawn(TAR, tarArgs, { ...tarOpts, stdio: ['pipe', 'ignore', 'pipe'] })),
        streamPipeline(createReadStream(src), zstd.stdin),
      );
    } else {
      const tar = spawn(TAR, tarArgs, { ...tarOpts, stdio: ['pipe', 'ignore', 'pipe'] });
      await both(exited(tar, 'tar'), streamPipeline(createReadStream(src), createGunzip(), tar.stdin), { readerMayStopEarly: true });
    }
  } catch (e) {
    // A half-unpacked profile is broken; delete it right away so nobody opens it by accident.
    emptyDir(dst);
    throw e;
  }
  const ms = performance.now() - t0;
  const { apparentBytes, files } = dirUsage(dst);
  return { dir: dst, codec, bytes: apparentBytes, files, ms };
}

// ---------------------------------------------------------------------------
// Clone copy-on-write
// ---------------------------------------------------------------------------

// Try a real clonefile on the very volume that will be used, because APFS/HFS+/network volumes differ and there is
// no way to ask beforehand with certainty. It is tried on a 1-byte file, so it costs almost nothing.
export function canClone(dir) {
  const base = existsSync(dir) ? resolve(dir) : dirname(resolve(dir));
  let probe;
  try {
    probe = mkdtempSync(join(base, '.cow-probe-'));
    writeFileSync(join(probe, 'a'), 'x');
    // FICLONE_FORCE fails instead of falling back to a copy: clonefile on APFS, FICLONE on btrfs/XFS, ReFS block cloning.
    copyFileSync(join(probe, 'a'), join(probe, 'b'), fsc.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
}

/**
 * Create a new profile from a template by copy-on-write clone (APFS clonefile, btrfs/XFS reflink) when the volume supports it.
 * The new files share blocks with the template until they are written, so at first it costs almost no disk.
 * @param {string} src template directory
 * @param {string} dst new profile directory; must not exist yet or must be empty, unless force
 * @param {object} [opts]
 * @param {boolean} [opts.cow=true] false to force a plain copy (used when measuring, or when you want the blocks fully separate)
 * @param {boolean} [opts.force] wipe the destination directory before cloning
 * @param {boolean} [opts.prune=true] also delete the rebuildable caches after cloning
 * @param {boolean} [opts.resetIdentity=true] delete the per-profile identity files (see IDENTITY)
 * @returns {Promise<{dir:string, mode:'clonefile'|'copy', ms:number, bytes:number, diskBytes:number, pruned:string[], reset:string[]}>}
 */
export async function cloneProfile(src, dst, opts = {}) {
  const from = resolve(src);
  if (!existsSync(from) || !statSync(from).isDirectory()) throw new Error(`Template not found: ${from}`);
  const to = prepareTarget(dst, { force: !!opts.force });
  if (realOf(to) === realOf(from) || realOf(to).startsWith(realOf(from) + sep)) {
    throw new Error('Refusing to clone a profile into itself');
  }
  const wantCow = opts.cow !== false;

  // Node's cp pours the contents into the pre-created dst on every OS. Copy-on-write uses FICLONE_FORCE (APFS clonefile,
  // btrfs/XFS reflink), which fails rather than silently copying, so `mode` reports what really happened.
  const copy = async (cow) => {
    await cp(from, to, {
      recursive: true,
      preserveTimestamps: true,
      verbatimSymlinks: true,
      mode: cow ? fsc.COPYFILE_FICLONE_FORCE : 0,
    });
  };

  const t0 = performance.now();
  let mode = 'copy';
  if (wantCow) {
    try {
      await copy(true);
      mode = 'clonefile';
    } catch {
      // FICLONE_FORCE does not fall back to a plain copy, it fails midway, so we have to clean up and copy again.
      emptyDir(to);
      await copy(false);
    }
  } else {
    await copy(false);
  }
  const ms = performance.now() - t0;

  const pruned = [];
  if (opts.prune !== false) {
    for (const rel of DISPOSABLE) {
      if (existsSync(join(to, rel))) {
        removeInside(to, rel);
        pruned.push(rel);
      }
    }
  }
  const reset = [];
  if (opts.resetIdentity !== false) {
    for (const rel of IDENTITY) {
      if (existsSync(join(to, rel))) {
        removeInside(to, rel);
        reset.push(rel);
      }
    }
  }
  const { apparentBytes, diskBytes } = dirUsage(to);
  return { dir: to, mode, ms, bytes: apparentBytes, diskBytes, pruned, reset };
}

// ---------------------------------------------------------------------------
// Survey: what to keep, what can be dropped
// ---------------------------------------------------------------------------

// Caches and engine data that can be rebuilt on their own. Same as DISPOSABLE in launcher.mjs (duplicated because
// the launcher does not export it, and this module does not want to depend on a file being edited in parallel), plus
// a few entries that were inspected in place; see the per-line notes.
export const DISPOSABLE = [
  'GraphiteDawnCache',
  'GPUPersistentCache',
  'GrShaderCache',
  'ShaderCache',
  'BrowserMetrics',
  'BrowserMetrics-spare.pma',
  'Crashpad',
  'component_crx_cache',
  'extensions_crx_cache',
  'optimization_guide_model_store',
  'Default/Cache',
  'Default/Code Cache',
  'Default/GPUCache',
  'Default/DawnWebGPUCache',
  'Default/DawnGraphiteCache',
  'Default/Shared Dictionary',
  'Default/Service Worker/CacheStorage',
  // Added relative to the launcher:
  // Only the PNG icons of the 7 Google web apps that come preinstalled. The sha256 of the whole tree was compared across p1..p4: identical
  // byte for byte, independent of what the profile browsed. ~952 KB, i.e. ~31% of a cleaned-up profile.
  'Default/Web Applications',
  'Default/Service Worker/ScriptCache', // Service worker JS code, can be re-downloaded; Database/ is kept
  'Default/blob_storage',               // temporary blobs for the session, Chrome deletes them on restart
  'Default/LOG',
  'Default/LOG.old',
  'Default/LOCK',

  // --- Classified after surveying p2–p5, px, px2 with surveyProfile (read-only) ---
  //
  // Group 1: packages downloaded by the component updater, at profile level. Every directory has a manifest.json
  // and _metadata/verified_contents.json: that is data Google signs ahead of time, identical on every Chrome
  // of the same version, NOT produced by the user browsing the web, and a web page has no way to read it.
  // The strongest evidence: 5 of 6 real profiles (p3, p4, p5, px, px2, created after
  // --disable-component-update existed) have no directory from this group at all, and they are exactly the set of
  // profiles that passed deviceandbrowserinfo, browserscan bot-detection and BrowserScan 90%. So
  // "absent" is already the normal state for this POC; deleting only pulls p2 into line with the other profiles.
  // p2 alone (created before the flag existed) is carrying about 23 MB because of this group.
  // CRLSet, 9.3 MB. The user decided to drop it (2026-12-04): the trade-off is "no more automatic updates of certificate
  // revocation", which was already accepted when --disable-component-update was turned on, and p3–px2 never had it.
  // Do not move it back to the keep group without asking again.
  'CertificateRevocation',
  'OnDeviceHeadSuggestModel',  // suggestion model for the address bar, 7.7 MB
  'ActorSafetyLists',          // 2,5 MB
  'ZxcvbnData',                // password strength dictionary, 1.6 MB
  'OptimizationHints',         // same family as optimization_guide_model_store above; the feature is turned off by a flag
  'OptGuidePredictionModels',
  'OptimizationGuideModelsManifest',
  'PKIMetadata',               // CT log list, pins, Chrome Root Store; if missing it falls back to the copy inside the binary
  'Subresource Filter',        // ad-blocking ruleset for abusive sites
  'FileTypePolicies',
  'TrustTokenKeyCommitments',  // issuers' public keys; the real tokens live in Default/Trust Tokens (KEEP)
  'SSLErrorAssistant',
  'Default/optimization_guide_hint_cache_store',

  // Group 2: Chrome's measurement ledgers, which go to Google rather than to the web page. The README settled on the same
  // argument for Local State.user_experience_metrics: an id that a web page cannot read is
  // not within the scope of this POC's concerns.
  'segmentation_platform',     // only holds ukm_db (URL-Keyed Metrics), ~50 KB in all 6 profiles
  // Inspected the log contents of px: all the keys are feature-reminder counters (seen_count/dismissed_count/
  // activated_count), the shopping bookmark count, and the url_visit_resumption_ranker configuration. No key
  // reaches a web page. ~66 KB per profile, the heaviest remaining unknown entry. This is a SHARED store for
  // many Chrome subsystems, so look at it again when upgrading Chrome.
  'Default/shared_proto_db',
  // Cache of linked-data (which apps/sites share a password) downloaded from Google's affiliation service,
  // with a last_update_time column so it can be fetched again. Empty in all 6 real profiles yet it still takes 52 KB. If lost, the
  // password manager asks Google again, and no page sees a difference. Login Data stays in KEEP.
  'Default/Affiliation Database',
];

// Identifiers generated per profile. Cloning from a template would copy these too, meaning two "different"
// profiles would share one value, exactly what this POC wants to avoid. Chrome recreates them when missing.
export const IDENTITY = [
  // Salt used to derive the deviceId in enumerateDevices(), stored per origin. Opened the file: table
  // media_device_salts(storage_key, creation_time, salt), and p4 has a row for deviceandbrowserinfo.com.
  'Default/MediaDeviceSalts',
  'Default/MediaDeviceSalts-journal',
];

// Whitelist: what truly has to be kept so the profile remains the same "identity".
// Each line is a relative path; it matches exactly that name or everything inside it.
export const KEEP = [
  // Profile level
  'Local State',            // browser-wide prefs + the metrics layer id
  '.sb-cookie-key',         // launcher marker: cookies encrypted with the real Keychain, see ensureOsCookieKey
  '.outis-last-url',        // the launcher's last web page URL, see lasturl.mjs (createProfile deletes it on clone)
  'Last Version',
  'ChromeFeatureState',
  'Variations',
  'VariationsSeedV2',
  'VariationsSafeSeedV2',
  // User data
  'Default/Cookies',
  'Default/Preferences',
  'Default/Secure Preferences',
  'Default/Local Storage',
  'Default/Session Storage',
  'Default/IndexedDB',
  'Default/File System',
  'Default/WebStorage',              // per-origin storage quota
  'Default/Service Worker/Database', // service worker registrations; the ScriptCache part is in DISPOSABLE
  'Default/History',
  'Default/Favicons',
  'Default/Top Sites',
  'Default/Shortcuts',
  'Default/Web Data',                // autofill, search engine
  'Default/Account Web Data',
  'Default/Login Data',
  'Default/Login Data For Account',
  'Default/Sessions',                // open tabs
  'Default/Sessions_Encrypted',
  'Default/Extension State',
  'Default/Extension Rules',
  'Default/Extension Scripts',
  'Default/Network Persistent State', // HTTP/3, ALPN seen for each host
  'Default/TransportSecurity',        // HSTS: both state and something a site can probe
  'Default/Trust Tokens',
  'Default/MediaDeviceSalts',         // kept for this profile, but NOT carried over to a clone (see IDENTITY)
  'Default/README',

  // --- Classified after surveying p2–p5, px, px2 ---
  // Criterion: if it is deleted, can a WEB PAGE see a brand-new profile? The entries below are all small
  // (about 0.25 MB in total) and the answer is "yes", so they are written straight into the whitelist instead of being mixed into the
  // undecided group, so that nobody later mistakes them for a cache and cleans them up.
  //
  // Bounce Tracking Protection. Measured on px: the bounces table has 3 rows with real interaction timestamps
  // (google.com, 2captcha.com, whatismyipaddress.com). Deleting it makes Chrome itself forget that the
  // user ever interacted with those sites and later clean up their storage, i.e. Chrome would itself
  // make the site see a brand-new profile. Exactly what this POC fears most.
  'Default/DIPS',
  // NEL + Reporting API. Measured: px has 89 reporting_endpoints, p4 has 4 nel_policies and 21 endpoints.
  // The origins themselves install these policies via headers and then receive reports back at their own collector.
  // Deleting it makes the origin stop receiving reports and have to reinstall the policy on the next visit, exactly the
  // trace of a client that has never been seen before.
  'Default/Reporting and NEL',
  // DBSC: binds a login session to a key held on the machine (table dbsc_session_tbl). It is empty in all 6
  // profiles only because none of them has logged into a DBSC site yet. Deleting it cancels the binding and the site makes
  // the user log in from scratch, the strongest "unknown machine" signal possible.
  'Default/Device Bound Sessions',
  // NOT a certificate cache as the README says. Opened the file: certificates(sha256hash_hex, der_cert,
  // trust_settings): this is a trust store set by the USER for this profile alone (adding/blocking certificates
  // in the Certificate Manager). Empty in all 6 profiles, 20 KB. Deleting it silently changes how the profile
  // validates TLS, and it cannot be recovered from anywhere.
  'Default/ServerCertificate',
  // Address bar predictions + prefetch/preconnect + LCP. Measured on px: resource_prefetch_predictor_origin
  // has 2 rows, lcp_critical_path_predictor has 3. A real person's Chrome returning to a site will preconnect
  // straight to the origins learned on the previous visit; the server sees that difference. Deleting it makes every visit
  // look like the first.
  'Default/Network Action Predictor',
  // Same family as Reporting and NEL: policies(origin, capture_early_failures) are set by the origin itself,
  // reports(origin, payload) are sent back to that origin.
  'Default/declarative_performance_observer.db',
  // Video decode history. navigator.mediaCapabilities.decodingInfo() returns smooth/powerEfficient
  // inferred from these two stores, so this is a fingerprint surface readable from JavaScript: a clean profile
  // returns the defaults, a profile that has watched video returns the learned values.
  'Default/VideoDecodeStats',
  'Default/WebrtcVideoStats',
  'Default/PersistentOriginTrials',   // origin trials the site enabled for this profile; if lost the feature is off on the next visit
  'Default/ClientCertificates',       // client certificates for authentication; losing them means losing access to the site
  'Default/GCM Store',                // Web Push registrations; if lost the site's push endpoint dies
  'Default/Sync Data',                // sync state when the profile is signed in to Chrome
];

// SQLite keeps auxiliary files next to the main file: "-journal" in rollback mode, "-wal" and "-shm" in
// WAL mode (Default/DIPS-wal, 8.1 KB, was seen in px and p2). They must share the fate of the main file,
// because keeping the main file but dropping the WAL loses exactly the newest data.
const SIDECAR = ['-journal', '-wal', '-shm'];
const match = (rel, rules) =>
  rules.some((r) => rel === r || SIDECAR.some((s) => rel === r + s) || rel.startsWith(`${r}/`));

/**
 * Classify a relative path inside a profile.
 * @returns {'keep'|'drop'|'unknown'} 'unknown' = not enough evidence, so keep it.
 */
export function classifyPath(rel) {
  const p = rel.split(sep).join('/').replace(/^\.?\//, '');
  if (match(p, DISPOSABLE)) return 'drop';
  if (match(p, KEEP)) return 'keep';
  return 'unknown';
}

/**
 * Should this path be kept when moving to a whitelist?
 * Deliberately returns true for the 'unknown' group too: when unsure, do not delete.
 */
export const shouldKeep = (rel) => classifyPath(rel) !== 'drop';

/**
 * Survey a profile: how each decision-level entry is classified and how heavy it is.
 * Used to answer "how much would dropping this save" with real numbers, and to list
 * the entries that are still 'unknown' for the reader to decide.
 * @param {string} dir profile directory
 * @returns {{dir:string, totals:{keep:number, drop:number, unknown:number, bytes:number},
 *            entries:Array<{rel:string, verdict:string, bytes:number, files:number}>}}
 */
export function surveyProfile(dir) {
  const root = resolve(dir);
  if (!existsSync(root)) throw new Error(`Profile directory not found: ${root}`);
  const entries = [];
  // Walk top-down and stop as soon as an entry has a verdict: classify at the very level the
  // launcher will delete (the whole directory) rather than splintering into individual files.
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      const rel = relative(root, p).split(sep).join('/');
      const verdict = classifyPath(rel);
      if (verdict === 'unknown' && e.isDirectory()) {
        // Unknown directory: try one level down, in case it contains an entry that is already classified
        // (for example Default/Service Worker holds both Database and ScriptCache).
        const inner = readdirSync(p, { withFileTypes: true });
        if (inner.some((c) => classifyPath(`${rel}/${c.name}`) !== 'unknown')) {
          walk(p);
          continue;
        }
      }
      const u = e.isDirectory() ? dirUsage(p) : { apparentBytes: statSync(p).size, files: 1 };
      entries.push({ rel, verdict, bytes: u.apparentBytes, files: u.files });
    }
  };
  walk(root);
  const totals = { keep: 0, drop: 0, unknown: 0, bytes: 0 };
  for (const e of entries) {
    totals[e.verdict] += e.bytes;
    totals.bytes += e.bytes;
  }
  return { dir: root, totals, entries: entries.sort((a, b) => b.bytes - a.bytes) };
}

/**
 * Delete the entries in the 'drop' group from a profile. Only call this once the engine has fully exited.
 * The 'unknown' group is never touched.
 * @returns {{removed:string[], freedBytes:number}}
 */
export function pruneProfile(dir, { dryRun = false } = {}) {
  const root = resolve(dir);
  const removed = [];
  let freedBytes = 0;
  for (const e of surveyProfile(root).entries) {
    if (e.verdict !== 'drop') continue;
    freedBytes += e.bytes;
    removed.push(e.rel);
    if (!dryRun) removeInside(root, e.rel);
  }
  return { removed, freedBytes };
}
