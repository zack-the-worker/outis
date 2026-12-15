// Surviving a crash of the server: run records of open profiles, re-adopting (or closing) the Chromes left behind,
// the one-server-per-data-folder lock, and the profiles held because their Chrome is still owned elsewhere.
import { mkdirSync, existsSync, rmSync, readFileSync, writeFileSync, renameSync, readdirSync, readlinkSync, linkSync, lstatSync, statSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { dirname, join } from 'node:path';
import { uptime } from 'node:os';
import { connect as netConnect } from 'node:net';
import { trackLastUrl } from './lasturl.mjs';
import { killHint, unfreezeHint, usesSingletonSymlink } from '../shared/platform.mjs';
import { DATA_ROOT, confOf, isValidName, profileDir } from './config.mjs';
import { listProfileNames } from './storage.mjs';
import { TEMP_ROOT, isTempName, tempCacheDir } from './temp.mjs';
import { live, nap } from './limits.mjs';
import { connect } from './cdp.mjs';


// --- Adopting orphaned Chromes -----------------------------------------------
// Everything the launcher knows about a running profile (pid, CDP port, forwarder port) lives in RAM.
// When the managing process is `kill -9`ed, Chrome stays alive while that knowledge is lost completely: the next run
// thinks the profile is closed, and pressing Start spawns a second Chrome on the same `user-data-dir`, which either
// fails to come up or overwrites the first and corrupts the profile. So every launch writes a
// record to disk, and the next run reads them back and adopts the ones still alive into `live`.
//
// WHERE IT IS WRITTEN: `<DATA_ROOT>/run/<name>.json`, one file per profile.
//  - Next to `profiles/` and `profiles.json` and not in /tmp, for three reasons. (1) The record describes data that
//    lives in DATA_ROOT, and follows it when `OUTIS_DATA_DIR` changes (the desktop shell points DATA_ROOT at
//    ~/Library/Application Support), instead of depending on TMPDIR, which differs on every run. (2) /tmp is a
//    directory anyone can write to: another user on the machine planting a file there would get to hand us
//    an arbitrary pid and port, and we connect to that port and sometimes send signals to that pid.
//    DATA_ROOT/run is mode 0700, files 0600. (3) When the machine restarts Chrome dies too, so the old record
//    is just junk and is cleaned up on the very first sweep, with no need for /tmp to clean it for us.
//  - ONE file per profile, not a single shared file: writing/deleting one profile does not have to read-modify-write
//    the whole list (two profiles closing at the same time would swallow each other's changes), and a corrupt file
//    loses only one profile and not the whole register.
//  - Write a temp file then `rename`: `rename` within the same directory is atomic, so a reader
//    sees only the intact old version or the intact new version, never a half-written file. A crash is
//    exactly when a write is in flight, so this is mandatory. No `fsync`: what we guard against is
//    the process dying (the data is still in the operating system's page cache, and rename is still correct); on a
//    power loss Chrome dies too, and the lost record is only junk, not harmful.
export const RUN_DIR = join(DATA_ROOT, 'run');
export const RECORD_V = 1;
export const recordFile = (name) => join(RUN_DIR, `${name}.json`);

export function writeRecord(rec) {
  mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  const file = recordFile(rec.name);
  writeFileSync(`${file}.tmp`, JSON.stringify({ v: RECORD_V, ...rec }) + '\n', { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export function dropRecord(name) {
  if (!isValidName(name)) return;
  rmSync(recordFile(name), { force: true });
  rmSync(`${recordFile(name)}.tmp`, { force: true });
}

// Read every record. Never throws: a junk file in run/ must not bring down startup.
export function readRecords() {
  if (!existsSync(RUN_DIR)) return [];
  const out = [];
  for (const f of readdirSync(RUN_DIR)) {
    // The file of an interrupted write is named "<name>.json.tmp" so it falls out of this filter by itself.
    if (!f.endsWith('.json')) continue;
    try {
      const rec = JSON.parse(readFileSync(join(RUN_DIR, f), 'utf8'));
      // The name inside the file must match the file name, so a file with an odd name cannot control a different profile.
      if (rec?.name === f.slice(0, -'.json'.length)) out.push(rec);
    } catch {}
  }
  return out;
}

export const posInt = (v) => Number.isInteger(v) && v > 0;

// null means the record is usable. A string is the reason for dropping it.
export function recordProblem(rec) {
  if (!rec || typeof rec !== 'object') return 'not an object';
  if (!isValidName(rec.name)) return 'invalid profile name';
  if (!posInt(rec.pid)) return 'missing pid';
  if (!posInt(rec.cdpPort) || rec.cdpPort > 65535) return 'missing CDP port';
  if (typeof rec.wsUrl !== 'string' || !rec.wsUrl.startsWith('ws://')) return 'missing CDP endpoint';
  if (typeof rec.dataDir !== 'string' || !rec.dataDir) return 'missing user-data-dir';
  return null;
}

/**
 * A pure function: look at the list of records and decide which to adopt and which to drop. It does not read disk, does not
 * spawn, does not touch `live`: everything that asks the real machine goes through three injected functions, so it can be tested
 * without Chrome.
 *
 * HOW IT VERIFIES, and why: the pid alone is NOT enough. pids get reused by the operating system, so "the pid is still
 * alive" may well be a completely different process: adopting it by mistake means we would SIGSTOP/SIGKILL somebody else's process and still leave the real Chrome orphaned.
 * So the main evidence is CDP: at launch we record the
 * `webSocketDebuggerUrl` that Chrome returned; that string contains a UUID freshly generated for each run of the
 * browser. If we ask `/json/version` again on the same old port and get the same old string, then it IS
 * that very Chrome instance, not another Chrome that happened to take the port, and not a reused pid.
 * We adopt only when we have both (pid alive + UUID matches).
 *
 * The in-between case: the pid is alive but CDP is silent. It may be that the pid was reused, but it may also be that very
 * Chrome being `freeze`d (SIGSTOP) or hung: the port still accepts but nobody answers. The two
 * must be told apart, because guessing wrong in the "it's dead" direction means opening a second Chrome on a profile
 * that has a real Chrome sitting there. The second signal, independent of our record, is the `SingletonLock`
 * in the user-data-dir: Chrome itself creates it, as a symlink pointing at "<host>-<pid>". If the lock still points at exactly
 * that pid it goes into `hold`: NOT adopted (we cannot control it), but we also do NOT delete the record and
 * we forbid reopening that profile. If the lock is missing or points at a different pid, then that pid is not this profile's
 * Chrome: drop it.
 */
export async function planAdoption(records, { isAlive, probeCdp, singletonPid = () => null }) {
  const adopt = [];
  const hold = [];
  const drop = [];
  for (const rec of records ?? []) {
    const bad = recordProblem(rec);
    if (bad) {
      drop.push({ rec, reason: `corrupt record (${bad})` });
      continue;
    }
    if (!isAlive(rec.pid)) {
      drop.push({ rec, reason: `pid ${rec.pid} is dead` });
      continue;
    }
    let seen = null;
    try {
      seen = await probeCdp(rec.cdpPort);
    } catch {}
    if (seen?.wsUrl === rec.wsUrl) {
      adopt.push(rec);
      continue;
    }
    let lock = null;
    try {
      lock = singletonPid(rec.dataDir);
    } catch {}
    const what = seen ? `CDP port ${rec.cdpPort} now belongs to a different browser` : `could not connect to CDP port ${rec.cdpPort}`;
    if (lock === rec.pid) hold.push({ rec, reason: `${what}, but SingletonLock is still held by pid ${rec.pid}` });
    else drop.push({ rec, reason: `${what}; pid ${rec.pid} is not this profile's Chrome` });
  }
  return { adopt, hold, drop };
}

// --- One server per data folder ----------------------------------------------
// Two Local API servers (or an API and the server MCP embeds) on the same DATA_ROOT would both adopt the same Chrome,
// both send it signals and both rewrite its record. The first server takes run/server.lock; the next one is refused.
//
// The lock holds the owner's pid and the machine's boot time. A lock is stale when its pid is dead or it was written in a
// previous boot (after a reboot the old pid may belong to an unrelated process). It is created with link(), which fails
// atomically when the file exists, so two servers starting together cannot both win (an exclusive create where the
// volume has no hard links). Taking over a stale lock is best
// effort: two servers starting in the very same instant after a crash could still race on the rmSync.
export const SERVER_LOCK = 'server.lock';
// null when the OS will not say (some sandboxes refuse uptime with EPERM); then only the pid decides.
export const bootSeconds = () => {
  try {
    return Math.round(Date.now() / 1000 - uptime());
  } catch {
    return null;
  }
};

export function acquireServerLock({ dir = RUN_DIR, pid = process.pid, isAlive = pidAlive, bootTime = bootSeconds(), link = linkSync } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, SERVER_LOCK);
  const tmp = `${file}.${pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ pid, boot: bootTime }) + '\n', { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        try {
          link(tmp, file);
        } catch (e) {
          // No hard links on this volume (exFAT, FAT32, some network shares): an exclusive create is the next best thing;
          // it is atomic too, only a reader may briefly see the file before its content is written.
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(e.code)) throw e;
          writeFileSync(file, readFileSync(tmp), { flag: 'wx', mode: 0o600 });
        }
        const release = () => {
          try {
            if (JSON.parse(readFileSync(file, 'utf8')).pid === pid) rmSync(file, { force: true });
          } catch {}
        };
        return { file, release };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      let owner = null;
      try {
        owner = JSON.parse(readFileSync(file, 'utf8'));
      } catch {}
      // Uptime drifts by a second or two between reads, so only a clear gap counts as another boot.
      const sameBoot = !Number.isFinite(owner?.boot) || !Number.isFinite(bootTime) || Math.abs(owner.boot - bootTime) < 120;
      if (owner && posInt(owner.pid) && owner.pid !== pid && sameBoot && isAlive(owner.pid)) {
        throw Object.assign(
          new Error(
            `Another Outis server (pid ${owner.pid}) is already using ${dirname(dir)}. Use that one, or stop it first. ` +
              `If pid ${owner.pid} is not an Outis server, delete ${file}.`,
          ),
          { code: 'ELOCKED', pid: owner.pid },
        );
      }
      rmSync(file, { force: true }); // stale: its owner died or the machine rebooted
    }
    throw new Error(`Could not take ${file}`);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// --- Asking the real machine -------------------------------------------------
// Signal 0 sends nothing, it only asks "does this pid exist". EPERM = it exists but belongs to
// another user; that still counts as "alive", and since it is not our Chrome the CDP step will rule it out.
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// A hung Chrome still accepts on the port but does not answer, so there has to be a timeout, otherwise one frozen profile
// would hang the whole startup.
export async function probeCdpVersion(port) {
  const info = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
    .then((r) => r.json())
    .catch(() => null);
  return info?.webSocketDebuggerUrl ? { wsUrl: info.webSocketDebuggerUrl } : null;
}

export const SINGLETONS = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

// SingletonLock is a symlink "<hostname>-<pid>"; read the pid from it. Returns null when there is no lock, and always on
// Windows, where Chrome locks the profile with an open file instead (a second Chrome there just hands over to the first).
export function singletonPid(dataDir, { platform = process.platform } = {}) {
  if (!usesSingletonSymlink(platform)) return null;
  try {
    const target = readlinkSync(join(dataDir, 'SingletonLock'));
    const pid = Number(target.slice(target.lastIndexOf('-') + 1));
    return posInt(pid) ? pid : null;
  } catch {
    return null;
  }
}

// Clean up an orphaned lock: only when the pid in the lock is dead (or the lock cannot be read). If it is alive leave it
// alone: it may be a real Chrome holding the profile, and deleting its lock invites a second Chrome in.
export function clearStaleSingleton(dataDir) {
  // lstat and not existsSync: SingletonLock is a symlink pointing at "<host>-<pid>", a name that does
  // NOT exist on disk at all, so existsSync (which follows the symlink) always returns false.
  if (!dataDir || !lstatSync(join(dataDir, 'SingletonLock'), { throwIfNoEntry: false })) return false;
  const pid = singletonPid(dataDir);
  if (pid && pidAlive(pid)) return false;
  for (const f of SINGLETONS) rmSync(join(dataDir, f), { force: true });
  return true;
}

// Orphaned forwarder: is anyone still listening on the old port. Do the "no auth" SOCKS5 handshake and not just a TCP
// connect, so it is not confused with some arbitrary process occupying that port.
export function probeForwarder(port) {
  return new Promise((res) => {
    const s = netConnect(port, '127.0.0.1');
    const done = (v) => {
      s.destroy();
      res(v);
    };
    s.setTimeout(1000, () => done(false));
    s.once('error', () => done(false));
    s.once('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.once('data', (d) => done(d[0] === 5 && d[1] === 0));
  });
}

// --- Turning a record back into a usable profile -----------------------------
export const WATCH_MS = Number(process.env.OUTIS_ADOPT_WATCH_MS ?? 500);

// An adopted Chrome is NOT a child of this process: there is no OS 'exit' event, and no
// `wait()` to learn the exit code. So we build a stand-in with exactly what the layer above uses
// (`pid`, `exitCode`/`signalCode`, `kill`, the 'exit' event) and poll the pid on a timer to learn when it died.
export function watchPid(pid, { onGone, isAlive = pidAlive } = {}) {
  const proc = Object.assign(new EventEmitter(), {
    pid,
    exitCode: null,
    signalCode: null,
    adopted: true,
    kill(sig = 'SIGTERM') {
      try {
        process.kill(pid, sig);
        return true;
      } catch {
        return false; // already dead: count it as done, do not throw
      }
    },
  });
  const timer = setInterval(() => {
    if (isAlive(pid)) return;
    clearInterval(timer);
    // The real exit code is unknown (it is not our child). The layer above only checks "not null".
    proc.exitCode = 0;
    onGone?.();
    proc.emit('exit', 0, null);
  }, WATCH_MS);
  // By default do not hold the event loop: an adopted profile nobody touches must not stop `node
  // check.mjs` from exiting. Whoever registered to listen for 'exit' (stopProfile, api.mjs) is really waiting for it,
  // and only then do we hold it, just as a real child process holds the event loop until it exits.
  timer.unref();
  proc.on('newListener', (ev) => ev === 'exit' && timer.ref());
  return proc;
}

// A running profile that this launcher adopted but cannot control (see `hold` above).
// name -> { rec, reason }
export const heldProfiles = new Map();
export const heldNames = () => [...heldProfiles.keys()];

export const heldError = ({ rec, reason }, platform = process.platform) => {
  const resume = unfreezeHint(rec.pid, platform);
  return new Error(
    `Profile "${rec.name}" has a Chrome (pid ${rec.pid}) still running: ${reason}. ` +
      'Not opening a second Chrome on the same user-data-dir because it would corrupt the profile. ' +
      (resume ? `If it is frozen run "${resume}" and try again; if` : 'If') +
      ` it is completely hung run "${killHint(rec.pid, platform)}".`,
  );
};

// Track the last URL for an adopted profile: a freshly restarted API session must still remember the last page.
export const trackAdopted = (rec) =>
  rec.reopenLast && rec.dataDir && existsSync(rec.dataDir) && isValidName(rec.name) && confOf(rec.name).reopenLast !== false
    ? trackLastUrl({ wsUrl: rec.wsUrl, dataDir: rec.dataDir, connect })
    : null;

export async function adoptInto(rec, { book = live, probeProxy = probeForwarder, track = trackAdopted } = {}) {
  const profile = {
    name: rec.name,
    dataDir: rec.dataDir,
    cacheDir: rec.cacheDir ?? null,
    wsUrl: rec.wsUrl,
    proxyPort: rec.proxyPort ?? undefined,
    geo: rec.geo ?? undefined,
    timezone: rec.timezone ?? undefined,
    locale: rec.locale ?? undefined,
    compress: rec.compress ?? false,
    headless: rec.headless === true,
    adopted: true,
    startedAt: rec.startedAt ?? null,
    // The forwarder exits when its stdin closes, and its stdin is a pipe to the process that just died, so
    // it almost certainly went with it. Chrome still points `--proxy-server` at the old port, so the adopted profile's
    // network path counts as cut (fail closed: `--host-resolver-rules` does not let
    // Chrome resolve DNS itself, so a cut proxy means nothing loads, NOT that the real IP leaks).
    // Do not open a new route for it: the forwarder hands out a free port (bind to port 0), so a new route would sit at
    // a different port that Chrome knows nothing about: useless, and it would leave behind an open port nobody uses.
    proxyAlive: rec.proxyPort ? await probeProxy(rec.proxyPort) : null,
  };
  const p = Promise.resolve(profile);
  profile.urlTracker = track(rec);
  profile.proc = watchPid(rec.pid, {
    onGone: () => {
      profile.urlTracker?.stop();
      // The user closed the window themselves: remove it from the register and drop the record, just like the real spawn branch.
      if (book.get(rec.name) === p) book.delete(rec.name);
      dropRecord(rec.name);
    },
  });
  book.set(rec.name, p);
  return profile;
}

/**
 * Re-sweep all the records and adopt the Chromes that are still alive into `live`. Everything that touches the real machine can be injected
 * for tests. Never throws: if this fails the worst case is that nothing is adopted, and it
 * must not kill startup.
 */
export async function adoptOrphans({
  records = readRecords(),
  names = listProfileNames(),
  dirOf = (name) => profileDir(name),
  isAlive = pidAlive,
  probeCdp = probeCdpVersion,
  lockPid = singletonPid,
  probeProxy = probeForwarder,
  book = live,
  closeBrowser = closeOrphanBrowser,
  tempRoot = TEMP_ROOT,
} = {}) {
  const unseen = records.filter((r) => !book.has(r?.name));
  // Temporary profiles are not adopted: nobody needs a one-off identity back, and the layer above has no
  // config from which to rebuild it. Close and delete, see sweepTemp.
  const fresh = unseen.filter((r) => !r?.temp);
  const tempCleaned = await sweepTemp(unseen.filter((r) => r?.temp), { isAlive, probeCdp, lockPid, closeBrowser, book, root: tempRoot });
  const { adopt, hold, drop } = await planAdoption(fresh, { isAlive, probeCdp, singletonPid: lockPid });

  for (const d of drop) {
    if (isValidName(d.rec?.name)) dropRecord(d.rec.name);
    // A Chrome that died abruptly leaves a SingletonLock behind; while the lock remains, the next Chrome reports "the profile is
    // in use by another process". Only delete it when the pid in the lock is dead; that check is inside the function.
    try {
      clearStaleSingleton(d.rec?.dataDir ?? dirOf(d.rec?.name));
    } catch {}
  }
  for (const h of hold) heldProfiles.set(h.rec.name, h);

  // A Chrome opened between the spawn and the moment the CDP port is up (~1.2 seconds) has no record yet:
  // the record can only be written once wsUrl is known. If a crash happens in that window, what is left is a completely
  // anonymous Chrome: it cannot be adopted, but we must at least know it is still there so we do not open a second one.
  // The only trace is Chrome's own SingletonLock.
  const known = new Set([...fresh.map((r) => r?.name), ...book.keys()]);
  for (const name of names) {
    if (known.has(name) || heldProfiles.has(name)) continue;
    let pid = null;
    try {
      pid = lockPid(dirOf(name));
    } catch {}
    if (!pid || !isAlive(pid)) continue;
    const rec = { name, pid };
    const h = { rec, reason: 'SingletonLock is still held by this pid but there is no CDP port record' };
    heldProfiles.set(name, h);
    hold.push(h);
  }

  const adopted = [];
  for (const rec of adopt) {
    try {
      await adoptInto(rec, { book, probeProxy });
      adopted.push(rec.name);
    } catch {}
  }
  return {
    adopted,
    held: hold.map((h) => ({ name: h.rec.name, pid: h.rec.pid, reason: h.reason })),
    dropped: drop.map((d) => ({ name: d.rec?.name ?? null, reason: d.reason })),
    tempCleaned,
  };
}

// Close an orphaned Chrome verified through CDP (the exact wsUrl in the record): ask it to close politely, and after
// 5 seconds SIGKILL. Only called for records planAdoption placed in `adopt`, so the pid is certainly
// our Chrome and not a pid reused by the operating system.
export async function closeOrphanBrowser(rec, { isAlive = pidAlive } = {}) {
  try {
    const cdp = await connect(rec.wsUrl);
    await cdp.send('Browser.close').catch(() => {});
    cdp.close();
  } catch {}
  for (let i = 0; i < 50 && isAlive(rec.pid); i++) await nap(100);
  if (isAlive(rec.pid)) {
    try {
      process.kill(rec.pid, 'SIGKILL');
    } catch {}
    for (let i = 0; i < 20 && isAlive(rec.pid); i++) await nap(100);
  }
  if (isAlive(rec.pid)) throw new Error(`pid ${rec.pid} refused to exit`);
}

/**
 * Clean up temporary profiles left behind after the process that opened them died abruptly. Returns the names cleaned.
 *
 * Does not touch the temporary profile of a DIFFERENT process that is still alive (another Local API or MCP on the same
 * DATA_ROOT): the record has an `ownerPid`, and if the owner is alive it is not an orphan. A Chrome that is alive while CDP is
 * silent (frozen) is left alone, like the `hold` branch of a regular profile. A directory with no record
 * is only deleted when it is older than 2 minutes and has no live SingletonLock: it may be a temporary profile being opened
 * in another process that has not yet written its record.
 */
export async function sweepTemp(recs, { isAlive = pidAlive, probeCdp = probeCdpVersion, lockPid = singletonPid, closeBrowser = closeOrphanBrowser, book = live, root = TEMP_ROOT, now = Date.now } = {}) {
  const cleaned = [];
  const seen = new Set();
  const wipe = (name) => {
    dropRecord(name);
    rmSync(join(root, name), { recursive: true, force: true });
    rmSync(tempCacheDir(name), { recursive: true, force: true });
    cleaned.push(name);
  };
  for (const rec of recs ?? []) {
    if (!isTempName(rec?.name)) continue;
    seen.add(rec.name);
    if (posInt(rec.ownerPid) && rec.ownerPid !== process.pid && isAlive(rec.ownerPid)) continue;
    const { adopt, hold } = await planAdoption([{ ...rec, dataDir: rec.dataDir ?? join(root, rec.name) }], {
      isAlive, probeCdp, singletonPid: lockPid,
    });
    if (hold.length) continue;
    if (adopt.length) {
      try {
        await closeBrowser(rec, { isAlive });
      } catch {
        continue;
      }
    }
    wipe(rec.name);
  }
  if (!existsSync(root)) return cleaned;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !isTempName(d.name) || seen.has(d.name) || book.has(d.name)) continue;
    const dir = join(root, d.name);
    try {
      if (now() - statSync(dir).mtimeMs < 120_000) continue;
    } catch {
      continue;
    }
    const pid = lockPid(dir);
    if (pid && isAlive(pid)) continue;
    wipe(d.name);
  }
  return cleaned;
}

// Sweep once per run, right before the first profile launch, and not at module load,
// so `import` does not drag in a few port probes and so tests that load the module stay fast.
export let adoption;
export function ensureAdopted() {
  return (adoption ??= adoptOrphans().catch((e) => {
    console.error(`Could not sweep for orphaned Chrome: ${e.message}`);
    return null;
  }));
}

// Re-check a profile that is being held: if it was just `kill -CONT`ed adopt it right away, and if it died for good drop
// the record and let it be opened again as normal. Returns the entry still held, or null if it is clear.
export async function recheckHeld(name, deps = {}) {
  const h = heldProfiles.get(name);
  if (!h) return null;
  const { isAlive = pidAlive, probeCdp = probeCdpVersion, lockPid = singletonPid, probeProxy = probeForwarder } = deps;
  if (!h.rec.wsUrl) {
    // A record built from SingletonLock: there is nothing to connect to, just check whether the pid is alive.
    const pid = lockPid(h.rec.dataDir ?? profileDir(name));
    if (pid === h.rec.pid && isAlive(pid)) return h;
    heldProfiles.delete(name);
    return null;
  }
  const { adopt, hold } = await planAdoption([h.rec], { isAlive, probeCdp, singletonPid: lockPid });
  if (adopt.length) {
    heldProfiles.delete(name);
    await adoptInto(adopt[0], { probeProxy });
    return null;
  }
  if (hold.length) {
    heldProfiles.set(name, hold[0]);
    return hold[0];
  }
  heldProfiles.delete(name);
  dropRecord(name);
  try {
    clearStaleSingleton(h.rec.dataDir);
  } catch {}
  return null;
}
