// Pure per-OS decisions: every function takes the platform (and env/exists) as parameters, so macOS, Windows and Linux
// are all covered on whichever machine runs the suite.
// Run: node --test src/shared/platform.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { win32, posix } from 'node:path';
import {
  exeName, processListCommand, parseProcessList,
  canFreeze, unfreezeHint, killHint, whichCommand, usesSingletonSymlink, tarCommand,
} from './platform.mjs';

test('exeName: Windows executables carry .exe (cargo builds forwarder.exe there)', () => {
  assert.equal(exeName('forwarder', 'win32'), 'forwarder.exe');
  assert.equal(exeName('forwarder', 'linux'), 'forwarder');
  assert.equal(exeName('forwarder', 'darwin'), 'forwarder');
});

test('processListCommand: ps -A on macOS and Linux (-e means "show environment" on macOS), PowerShell CIM on Windows', () => {
  assert.deepEqual(processListCommand('darwin'), { cmd: 'ps', args: ['-Ao', 'pid=,ppid=,rss=,pcpu='] });
  assert.deepEqual(processListCommand('linux'), { cmd: 'ps', args: ['-Ao', 'pid=,ppid=,rss=,pcpu='] });
  const w = processListCommand('win32');
  assert.equal(w.cmd, 'powershell.exe');
  assert.ok(w.args.includes('-NoProfile') && w.args.includes('-NonInteractive'), 'no user profile scripts, never waits for input');
  assert.match(w.args.at(-1), /Win32_Process/);
});

test('parseProcessList: 4 columns from ps, 3 from Windows (no instant CPU there: cpu is null, not a fake 0)', () => {
  const ps = parseProcessList('  10     1  2048  1.5\n  11    10  1024  0.0\ngarbage\n');
  assert.deepEqual(ps.self.get(10), { rssKb: 2048, cpu: 1.5 });
  assert.deepEqual(ps.kids.get(10), [11]);
  const win = parseProcessList('20 4 4096\r\n21 20 100\r\n');
  assert.deepEqual(win.self.get(20), { rssKb: 4096, cpu: null });
  assert.deepEqual(win.kids.get(20), [21]);
});

test('canFreeze: SIGSTOP/SIGCONT exist on macOS and Linux only', () => {
  assert.equal(canFreeze('darwin'), true);
  assert.equal(canFreeze('linux'), true);
  assert.equal(canFreeze('win32'), false);
});

test('the hints in error messages use commands that exist on that OS', () => {
  assert.equal(killHint(42, 'darwin'), 'kill -9 42');
  assert.equal(killHint(42, 'win32'), 'taskkill /PID 42 /T /F');
  assert.equal(unfreezeHint(42, 'linux'), 'kill -CONT 42');
  assert.equal(unfreezeHint(42, 'win32'), null, 'Windows profiles are never frozen');
});

test('whichCommand: where on Windows, which elsewhere', () => {
  assert.equal(whichCommand('win32'), 'where');
  assert.equal(whichCommand('linux'), 'which');
});

test('usesSingletonSymlink: Chrome locks the profile with a SingletonLock symlink on macOS/Linux, not on Windows', () => {
  assert.equal(usesSingletonSymlink('darwin'), true);
  assert.equal(usesSingletonSymlink('linux'), true);
  assert.equal(usesSingletonSymlink('win32'), false);
});

test('tarCommand: the bsdtar Windows ships in System32, not whichever tar comes first on PATH', () => {
  // Git for Windows puts GNU tar on PATH; it reads "C:\\..." as a remote host and cannot unpack the .zip engine build.
  const sys = win32.join('C:\\Windows', 'System32', 'tar.exe');
  assert.equal(tarCommand({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: (p) => p === sys }), sys);
  assert.equal(tarCommand({ platform: 'win32', env: {}, exists: (p) => p === sys }), sys, 'SystemRoot unset: the default Windows folder');
  assert.equal(tarCommand({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: () => false }), 'tar', 'no System32 tar (old Windows): fall back to PATH');
  assert.equal(tarCommand({ platform: 'linux', env: {}, exists: () => true }), 'tar');
  assert.equal(tarCommand({ platform: 'darwin', env: {}, exists: () => true }), 'tar');
});
