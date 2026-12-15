// Downloads and installs the patched engine (fingerprint-chromium) into the data folder, so a fresh install of Outis
// gets per-profile fingerprints without the user hunting for a binary. No external dependencies: Node's fetch for
// the download, the system's tar / hdiutil for unpacking.
//
// Supply chain: the build is PINNED (exact URL, size and sha256 below, copied from the GitHub release API). The file
// is hashed while it downloads and is never unpacked unless the hash matches, so a swapped release asset or a
// tampered mirror cannot run code on the user's machine. Moving to a newer build means editing FP_RELEASES by hand.
import { EventEmitter, once } from 'node:events';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { tarCommand } from '../shared/platform.mjs';

const run = promisify(execFile);

export const FP_ENGINE = 'fingerprint-chromium';

const GH = 'https://github.com/adryfish/fingerprint-chromium/releases/download';

/**
 * One pinned build per OS. The macOS build stops at 148 (the project publishes no macOS 150); Linux and Windows only
 * exist for x86_64. Sizes and digests are the ones the GitHub release API reports for each asset.
 */
export const FP_RELEASES = {
  darwin: {
    version: '148.0.7778.215',
    url: `${GH}/148.0.7778.215/ungoogled-chromium_148.0.7778.215-1.1_macos.dmg`,
    kind: 'dmg',
    size: 140187500,
    sha256: 'b72f091e2e1a7583eed389c4b8e3534ed355e568af8c8bbf8fc30a25e23ca679',
  },
  'linux-x64': {
    version: '150.0.7871.186',
    url: `${GH}/150.0.7871.186/ungoogled-chromium-150.0.7871.186-1-x86_64_linux.tar.xz`,
    kind: 'tar.xz',
    size: 145806232,
    sha256: '48eff860053efd9ad498d51370f0a1f59f983df39c02a72ad2a8682cdead4055',
  },
  'win32-x64': {
    version: '150.0.7871.186',
    url: `${GH}/150.0.7871.186/ungoogled-chromium_150.0.7871.186-1.1_windows_x64.zip`,
    kind: 'zip',
    size: 193743241,
    sha256: '4d549c326e51ebbabf562fd365eb5380d9d4a81200da2c60f075c688d9a77e03',
  },
};

/** The build for this OS/CPU, or null when the project publishes none (profiles then need FP_CHROMIUM_BIN). */
export function releaseFor(platform, arch) {
  if (platform === 'darwin') return FP_RELEASES.darwin;
  return FP_RELEASES[`${platform}-${arch}`] ?? null;
}

const engineDir = (root) => join(root, 'engines', FP_ENGINE);
const recordFile = (root) => join(engineDir(root), 'installed.json');

/**
 * The binary recorded by the last successful install, or null. The record is a file on disk that the launcher will
 * execute, so a path escaping the engine folder is ignored rather than run.
 */
export function installedBin(root) {
  const dir = engineDir(root);
  try {
    const { bin } = JSON.parse(readFileSync(recordFile(root), 'utf8'));
    const abs = resolve(dir, bin);
    if (typeof bin !== 'string' || !abs.startsWith(dir + sep) || !existsSync(abs)) return null;
    return abs;
  } catch {
    return null;
  }
}

const readRecord = (root) => {
  try {
    return JSON.parse(readFileSync(recordFile(root), 'utf8'));
  } catch {
    return null;
  }
};

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Finds the engine executable in an unpacked archive. The top folder name changes with every release
 * (ungoogled-chromium-150.0...-x86_64_linux/), so look up to two levels down instead of hard-coding it.
 */
export function findBinary(dir, platform) {
  let level = [dir];
  for (let depth = 0; depth <= 2 && level.length; depth++) {
    const next = [];
    for (const d of level) {
      let names;
      try {
        names = readdirSync(d).sort();
      } catch {
        continue;
      }
      for (const n of names) {
        const p = join(d, n);
        if (platform === 'darwin') {
          if (n.endsWith('.app') && isDir(p)) {
            const macos = join(p, 'Contents', 'MacOS');
            const want = join(macos, n.slice(0, -4));
            if (existsSync(want)) return want;
          }
        } else if (n === (platform === 'win32' ? 'chrome.exe' : 'chrome') && !isDir(p)) {
          return p;
        }
        if (isDir(p) && !n.endsWith('.app')) next.push(p);
      }
    }
    level = next;
  }
  return null;
}

const CPU = { 0x01000007: 'x64', 0x0100000c: 'arm64' };

/** The CPU architectures in a Mach-O header (thin or universal), or null if the bytes are not Mach-O. */
export function machoArchs(buf) {
  if (buf.length < 8) return null;
  const le = buf.readUInt32LE(0);
  if (le === 0xfeedfacf || le === 0xfeedface) return [CPU[buf.readUInt32LE(4)] ?? 'other'];
  const be = buf.readUInt32BE(0);
  if (be === 0xcafebabe || be === 0xcafebabf) {
    const entry = be === 0xcafebabe ? 20 : 32;
    const n = buf.readUInt32BE(4);
    const out = [];
    for (let i = 0; i < n && 8 + i * entry + 4 <= buf.length; i++) out.push(CPU[buf.readUInt32BE(8 + i * entry)] ?? 'other');
    return out;
  }
  return null;
}

const headOf = (file, n = 4096) => {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    return buf.subarray(0, readSync(fd, buf, 0, n, 0));
  } finally {
    closeSync(fd);
  }
};

/** Unpacks with the tools the OS already has: tar (bsdtar on macOS/Windows reads zip too) and hdiutil for a .dmg. */
export async function systemExtract(file, dest, kind) {
  if (kind === 'tar.xz' || kind === 'zip') {
    mkdirSync(dest, { recursive: true });
    const tar = tarCommand({ platform: process.platform, env: process.env, exists: existsSync });
    // Paths go in as cwd plus a relative name (both live under <data>/engines/, so it is plain ASCII): Windows tar
    // reads arguments in the ANSI code page and cannot open a data folder under a user name with accents.
    await run(tar, [kind === 'zip' ? '-xf' : '-xJf', relative(dest, file)], { cwd: dest, maxBuffer: 16 << 20, windowsHide: true });
    return;
  }
  if (kind === 'dmg') {
    const mnt = mkdtempSync(join(tmpdir(), 'outis-dmg-'));
    await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, file]);
    try {
      const apps = readdirSync(mnt).filter((n) => n.endsWith('.app'));
      if (!apps.length) throw new Error('The disk image holds no .app');
      mkdirSync(dest, { recursive: true });
      // ditto keeps the bundle's symlinks, extended attributes and code signature intact.
      for (const a of apps) await run('ditto', [join(mnt, a), join(dest, a)]);
    } finally {
      await run('hdiutil', ['detach', mnt, '-force']).catch(() => {});
      rmSync(mnt, { recursive: true, force: true });
    }
    return;
  }
  throw new Error(`Unknown archive kind "${kind}"`);
}

const defaultRosetta = () => existsSync('/Library/Apple/usr/share/rosetta/rosetta');

/**
 * The installer for one data folder. `status()` is cheap (a stat and a small JSON read) so the API can call it on
 * every request; `install()` runs at most one download at a time and emits 'change' as it progresses.
 * Everything that touches the outside world is injectable so tests run with no network and no real archive.
 */
export function createEngineInstaller({
  root,
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  release = releaseFor(platform, arch),
  fetch = globalThis.fetch,
  extract = systemExtract,
  hasRosetta = defaultRosetta,
  // A connection that dies without a reset would otherwise leave the job on "downloading" forever, and Retry would
  // only ever return that same stuck promise.
  idleMs = 60_000,
} = {}) {
  const ee = new EventEmitter();
  let job = null; // { state: 'downloading' | 'extracting', received, total, promise }
  let lastError = null;

  function status() {
    const base = { id: FP_ENGINE, version: release?.version ?? null, url: release?.url ?? null };
    if (env.FP_CHROMIUM_BIN) {
      const bin = env.FP_CHROMIUM_BIN;
      return existsSync(bin)
        ? { ...base, state: 'installed', source: 'env', bin, version: null }
        : { ...base, state: 'error', source: 'env', bin, error: `FP_CHROMIUM_BIN points at ${bin}, which does not exist` };
    }
    if (job) return { ...base, state: job.state, received: job.received, total: job.total };
    const bin = installedBin(root);
    if (bin) return { ...base, state: 'installed', source: 'download', bin, version: readRecord(root)?.version ?? null };
    if (lastError) return { ...base, state: 'error', error: lastError };
    if (!release) return { ...base, state: 'unsupported' };
    return { ...base, state: 'missing' };
  }

  const emit = () => ee.emit('change', status());

  async function download(file) {
    const res = await fetch(release.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    const hash = createHash('sha256');
    const out = createWriteStream(file);
    let pct = -1;
    const it = res.body[Symbol.asyncIterator]();
    let timer;
    const stalled = () =>
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error(`The download stalled (no data for ${Math.round(idleMs / 1000)} s)`)), idleMs);
      });
    try {
      for (;;) {
        const step = await Promise.race([it.next(), stalled()]).finally(() => clearTimeout(timer));
        if (step.done) break;
        const chunk = step.value;
        job.received += chunk.length;
        if (job.received > release.size) throw new Error('The download is larger than expected; stopped');
        hash.update(chunk);
        if (!out.write(chunk)) await once(out, 'drain');
        // At most one event per percent: 140 MB arrives in tens of thousands of chunks.
        const now = Math.floor((job.received * 100) / job.total);
        if (now !== pct) {
          pct = now;
          emit();
        }
      }
      await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));
    } catch (e) {
      out.destroy();
      it.return?.().catch?.(() => {});
      throw e;
    }
    if (job.received !== release.size || hash.digest('hex') !== release.sha256) {
      throw new Error('The downloaded file does not match the pinned checksum; not installed');
    }
  }

  async function unpack(file) {
    const dir = engineDir(root);
    const final = join(dir, release.version);
    // Unique per attempt: two servers on one data folder must not unpack into (or delete) the same folder.
    const tmp = `${final}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    try {
      await extract(file, tmp, release.kind);
      const found = findBinary(tmp, platform);
      if (!found) throw new Error('The archive holds no engine binary');
      if (platform === 'darwin') {
        const archs = machoArchs(headOf(found));
        const rosetta = arch === 'arm64' && archs?.includes('x64') && hasRosetta();
        if (archs && !archs.includes(arch) && !rosetta) {
          throw new Error(
            `This fingerprint-chromium build is for ${archs.join('/')} only` +
              (arch === 'arm64' ? '; on Apple Silicon it needs Rosetta 2 (softwareupdate --install-rosetta), then retry' : ''),
          );
        }
      }
      // Another installer finished the same version first: keep its copy, which a running profile may be using.
      if (installedBin(root)?.startsWith(final + sep)) return;
      rmSync(final, { recursive: true, force: true });
      renameSync(tmp, final);
      const bin = join(final, relative(tmp, found));
      writeFileSync(`${recordFile(root)}.tmp`, JSON.stringify({ version: release.version, bin: relative(dir, bin) }, null, 2) + '\n');
      renameSync(`${recordFile(root)}.tmp`, recordFile(root));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  async function work() {
    const dlDir = join(root, 'engines', '.download');
    mkdirSync(dlDir, { recursive: true });
    mkdirSync(engineDir(root), { recursive: true });
    // A download killed mid-way leaves a 140 MB .part behind. One untouched for an hour is dead (a live one is
    // written every second); a fresh one may belong to another server downloading right now.
    for (const n of readdirSync(dlDir)) {
      const p = join(dlDir, n);
      try {
        if (n.endsWith('.part') && Date.now() - statSync(p).mtimeMs > 3600_000) rmSync(p, { force: true });
      } catch {}
    }
    const file = join(dlDir, `${basename(new URL(release.url).pathname)}.${process.pid}-${randomBytes(4).toString('hex')}.part`);
    try {
      await download(file);
      job.state = 'extracting';
      emit();
      await unpack(file);
    } finally {
      rmSync(file, { force: true });
    }
  }

  function install() {
    if (env.FP_CHROMIUM_BIN || installedBin(root)) return Promise.resolve(status());
    if (!release) return Promise.reject(new Error(`There is no fingerprint-chromium build for ${platform}/${arch}`));
    if (job) return job.promise;
    lastError = null;
    job = { state: 'downloading', received: 0, total: release.size };
    job.promise = work().then(
      () => {
        job = null;
        emit();
        return status();
      },
      (e) => {
        job = null;
        lastError = e.message;
        emit();
        throw e;
      },
    );
    emit();
    return job.promise;
  }

  return Object.assign(ee, { status, install });
}
