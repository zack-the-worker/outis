// How many profiles may run at once (count and free RAM), the ledger of live profiles, and the staggered launch queue.

// --- Limit on profiles running at once ---------------------------------------
// One Chrome profile eats 700 MB – 1 GB of RAM across ~10 processes (measured in the README), so opening 20 profiles
// is enough to hang the machine. There are two guards: a hard cap on the number of profiles, and the RAM left for the next profile.
export const MAX_PROFILES = Number(process.env.OUTIS_MAX_PROFILES ?? 8);
// Take the upper end of the measured range (700 MB – 1 GB) so we would rather refuse early than let the machine start swapping.
export const PROFILE_RAM = Number(process.env.OUTIS_PROFILE_RAM_MB ?? 1024) * 1024 * 1024;
// Reserved for the operating system and what the user is in the middle of. 4 GB because measured on this machine: macOS's wired
// memory alone is 3.3 GB, not counting the editor and the personal browser that are already open.
export const OS_RESERVE = 4 * 1024 ** 3;

export const gb = (bytes) => (Math.max(bytes, 0) / 1024 ** 3).toFixed(1).replace('.', ',');

// A pure function: every figure comes in through parameters so it can be tested without a real machine or Chrome.
// freeBytes (os.freemem()) on macOS is NOT reliable: it only counts completely empty pages and ignores
// compressed memory and reclaimable cache. Measured on this machine: freemem() reported 0.26 GB while
// `memory_pressure` reported 43% of 16 GB still free. So trust it in one direction only (if it reports a lot, there is
// certainly a lot left) and compare it with the estimate "total − the share reserved for the OS − the share already taken by
// running profiles", then take the larger number.
export function canLaunch({ running, totalBytes, freeBytes, perProfileBytes = PROFILE_RAM, max = MAX_PROFILES }) {
  // If no profile is running, always allow the launch: however weak the machine, it must not lock the user
  // out of their very first profile.
  if (running <= 0) return { ok: true };
  if (running >= max) {
    return {
      ok: false,
      reason: `${running} profile(s) are open, hitting the cap OUTIS_MAX_PROFILES=${max}. Close a profile and try again, or set OUTIS_MAX_PROFILES higher if the machine has RAM to spare.`,
    };
  }
  const usable = Math.max(freeBytes, totalBytes - OS_RESERVE - running * perProfileBytes);
  if (usable < perProfileBytes) {
    return {
      ok: false,
      reason: `About ${gb(usable)} GB of RAM is usable but each profile needs about ${gb(perProfileBytes)} GB. Close some open profiles (or other applications) and try again.`,
    };
  }
  return { ok: true };
}

// Profiles that this launcher has opened, or is in the middle of opening, and that have not been closed, with the promise of that launch.
// Counted here because the launcher is the only place that spawns engine processes; the layer above has its own list but
// calling startProfile(name) passes nothing down. We keep the promise and not just the name so a second call
// for the same name can reuse the result of the first, and so canLaunch() also counts the launches
// waiting in the queue; otherwise opening ten profiles at once, all ten would see "nobody is running".
export const live = new Map();
export const runningProfiles = () => [...live.keys()];

// --- Staggered launches ------------------------------------------------------
// Opening a dozen profiles at once means a dozen Chromes each unfolding ~10 processes, each reading the profile from disk, each
// building a GPU process, fighting over resources at the heaviest moment so every launch is slow, while the CDP port wait timeout
// is only 20 seconds. So launches queue up, with a pause between them.
// 1.2 seconds because that is how long Chrome takes to reach the point of having a CDP port, per the README measurements: past
// that mark the heaviest part of the previous launch is done, and the next one does not step on it.
export const LAUNCH_GAP_MS = Number(process.env.OUTIS_LAUNCH_GAP_MS ?? 1200);

// No unref: this pause is real work, and if Node exits midway that launch is lost.
export const nap = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Launch queue for profiles: reserves slots in call order, each slot gapMs after the previous one, and merges repeated
 * calls for the same name. It reserves slots and does NOT chain the launches one after another, so a launch that hangs for 20 seconds does not push back the
 * later ones, and a failed launch does not break the line: every launch is its own branch.
 * Fully separate from Chrome so it can be tested: inject a fake `open` function and it runs.
 * @param {(name:string, opts:object)=>Promise<any>} open the function that really opens a profile
 * @param {object} [cfg]
 * @param {number} [cfg.gapMs] pause between two launch STARTS
 * @param {Map} [cfg.book] register of profiles being opened/mid-open; defaults to the module's shared `live` register
 * @param {(ms:number)=>Promise<void>} [cfg.sleep] replaceable so tests need not really wait
 * @param {()=>number} [cfg.now]
 */
export function createLaunchQueue(open, { gapMs = LAUNCH_GAP_MS, book = live, sleep = nap, now = Date.now } = {}) {
  let nextSlot = 0;
  return function enqueue(name, opts) {
    // The same name already mid-open returns that very launch. Two Chromes on the same user-data-dir
    // means the second either fails to come up, or the two overwrite each other and corrupt the profile.
    const already = book.get(name);
    if (already) return already;
    // Reserve the slot at call time (synchronously) so slot order equals call order, even if the callers fire in parallel.
    const t = now();
    const slot = Math.max(nextSlot, t);
    nextSlot = slot + gapMs;
    const p = (slot > t ? sleep(slot - t) : Promise.resolve()).then(() => open(name, opts));
    book.set(name, p);
    // If the launch fails, remove the name from the register right away, so one failure does not lock that name for good. Catch on a separate branch
    // so the caller still receives its own error, and so the error does not become an unhandled rejection when
    // nobody is waiting (for example when a second call already shared this promise).
    p.catch(() => {
      if (book.get(name) === p) book.delete(name);
    });
    return p;
  };
}
