// RAM and CPU of a profile's whole process tree (one `ps` for the machine, cached briefly), and signalling the tree
// (freeze/unfreeze, stop).
import { execFile } from 'node:child_process';
import { parseProcessList, processListCommand } from '../shared/platform.mjs';

// ---------------------------------------------------------------------------
// RAM and CPU of a profile
//
// Chrome spawns a process tree (renderer, GPU, network...), so the RSS of the
// parent process alone says very little. Call `ps` once for the whole machine, then sum by tree.
// The result is kept for 1.5 seconds so a steady stream of GET /profiles does not fire `ps` constantly.
// ---------------------------------------------------------------------------
export const PS_TTL_MS = 1500;

// Never throws: the environment may forbid spawn (sandbox) or have no ps.
// In that case usage is null and the UI shows "—" instead of the whole request failing.
// ps on macOS/Linux, PowerShell CIM on Windows (see platform.mjs); windowsHide so no console window flashes every 1.5 s.
export const ps = () =>
  new Promise((ok) => {
    try {
      const { cmd, args } = processListCommand(process.platform);
      execFile(cmd, args, { maxBuffer: 4 << 20, windowsHide: true, timeout: 10_000 }, (err, out) => ok(err ? '' : out));
    } catch {
      ok('');
    }
  });

/**
 * The process tree, listed at most once per `ttlMs`. Concurrent readers share the listing in flight: GET /profiles asks
 * once per running profile at the same moment, and on Windows each listing starts PowerShell. `invalidate()` after a
 * signal; a listing that was already in flight then is not cached, since it may predate the signal.
 */
export function processTreeCache({ list = ps, ttlMs = PS_TTL_MS, now = Date.now } = {}) {
  let at = 0;
  let tree = null;
  let inflight = null;
  let gen = 0;
  return {
    get() {
      if (tree && now() - at < ttlMs) return Promise.resolve(tree);
      if (inflight) return inflight;
      const mine = gen;
      inflight = Promise.resolve(list())
        .then((out) => {
          const t = parseProcessList(out);
          if (mine === gen) [tree, at] = [t, now()];
          return t;
        })
        .finally(() => {
          if (mine === gen) inflight = null;
        });
      return inflight;
    },
    invalidate() {
      gen++;
      tree = null;
      inflight = null;
    },
  };
}
export const treeCache = processTreeCache();
export const processTree = () => treeCache.get();

/** Sum RSS and %CPU of `pid` and all its descendants. null if the process is gone. */
export async function usageOf(pid) {
  const { self, kids } = await processTree();
  if (!self.has(pid)) return null;
  let rssKb = 0;
  let cpu = 0; // stays null on Windows, which reports no instant CPU figure
  const seen = new Set();
  const stack = [pid];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p)) continue; // ppid loops back (a pid got reused): stop, do not loop forever
    seen.add(p);
    const s = self.get(p);
    if (!s) continue;
    rssKb += s.rssKb;
    cpu = s.cpu == null || cpu == null ? null : cpu + s.cpu;
    for (const k of kids.get(p) ?? []) stack.push(k);
  }
  return { rssBytes: rssKb * 1024, cpuPct: cpu == null ? null : Math.round(cpu * 10) / 10, processes: seen.size };
}

/** Send a signal to `pid` and all its descendants. Returns the number of processes signalled. */
export async function signalTree(pid, sig) {
  const { self, kids } = await processTree();
  const seen = new Set();
  const stack = [pid];
  const order = [];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p) || !self.has(p)) continue;
    seen.add(p);
    order.push(p);
    for (const k of kids.get(p) ?? []) stack.push(k);
  }
  // `order` is currently parent first, then children. Stopping must go the other way — children first,
  // then the parent — so the parent cannot spawn more children after we have walked past it.
  // On resume keep the order: the parent wakes up first.
  if (sig !== 'SIGCONT') order.reverse();
  let sent = 0;
  for (const p of order) {
    try {
      process.kill(p, sig);
      sent++;
    } catch {}
  }
  treeCache.invalidate(); // the tree just changed state, do not reuse the cached copy
  return sent;
}
