// Everything that differs between macOS, Windows and Linux, as pure functions of the platform name.
//
// Why one module: the per-OS branches used to be hard-coded macOS paths scattered over the launcher, the API and the
// archiver. Keeping them here, with `platform`/`env`/`exists` passed in, lets one test run check all three OSes on
// whichever machine runs the suite. Callers pass `process.platform`.
import { win32 } from 'node:path';

/** Executable file name: cargo and every Windows tool add `.exe`. */
export const exeName = (name, platform) => (platform === 'win32' ? `${name}.exe` : name);

/**
 * Command that lists every process as "pid ppid rssKb [cpu%]" lines. `-A` rather than `-e`: on macOS `-e` means
 * "show the environment". Windows has no ps; CIM gives the working set but no instant CPU figure, so that column is left out.
 */
export function processListCommand(platform) {
  if (platform === 'win32') {
    return {
      cmd: 'powershell.exe',
      args: [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, [int64]($_.WorkingSetSize / 1024) }",
      ],
    };
  }
  return { cmd: 'ps', args: ['-Ao', 'pid=,ppid=,rss=,pcpu='] };
}

/** Parse processListCommand output into { self: pid -> { rssKb, cpu }, kids: ppid -> [pid] }. cpu is null when unknown. */
export function parseProcessList(text) {
  const self = new Map();
  const kids = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+([\d.]+))?\s*$/.exec(line);
    if (!m) continue;
    const [pid, ppid] = [Number(m[1]), Number(m[2])];
    self.set(pid, { rssKb: Number(m[3]), cpu: m[4] === undefined ? null : Number(m[4]) });
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  return { self, kids };
}

/** Freezing a profile is SIGSTOP/SIGCONT, which Windows does not have. */
export const canFreeze = (platform) => platform !== 'win32';

/** Command a user can run to kill a hung process (and its children on Windows). */
export const killHint = (pid, platform) => (platform === 'win32' ? `taskkill /PID ${pid} /T /F` : `kill -9 ${pid}`);

/** Command to resume a frozen process; null on Windows, where nothing is ever frozen. */
export const unfreezeHint = (pid, platform) => (canFreeze(platform) ? `kill -CONT ${pid}` : null);

/**
 * The tar to run. On Windows, the bsdtar shipped in System32 (Windows 10 1803+): Git for Windows puts GNU tar on
 * PATH, which takes "C:\\..." for a remote host and cannot read .zip. Elsewhere, the tar on PATH.
 */
export function tarCommand({ platform, env = {}, exists }) {
  if (platform !== 'win32') return 'tar';
  const sys = win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return exists(sys) ? sys : 'tar';
}

/** Program that answers "is this tool on PATH". */
export const whichCommand = (platform) => (platform === 'win32' ? 'where' : 'which');

/** Chrome marks a profile in use with a SingletonLock symlink "<host>-<pid>" on macOS/Linux; Windows uses a locked file. */
export const usesSingletonSymlink = (platform) => platform !== 'win32';
