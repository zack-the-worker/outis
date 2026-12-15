#!/usr/bin/env node
// Run the UI for development: restart the Local API automatically when server code changes, and rebuild the CSS.
//
//   npm run dev        (PORT, OUTIS_DATA_DIR... are passed straight down to src/api/api.mjs, as with `npm run ui`)
//
// Why not simply `node --watch api.mjs`: a restart is a SIGTERM, and api.mjs treats SIGTERM as
// "CLOSE EVERY OPEN PROFILE". Editing one line would lose the session you are in the middle of. A hard kill (SIGKILL) to
// keep Chrome alive and re-adopt it does not work either: the proxy forwarder dies with the server, and the re-adopted Chrome would lose its network.
// So here: when code changes while profiles are open, WAIT, and restart only once they are all closed.
//
// UI files (ui/lib, ui/index.html) need no restart: the server re-reads them from disk on every
// request, so a page reload is enough. CSS does need a build, so `tailwindcss --watch` runs alongside.

import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { loadToken } from '../src/api/api.mjs';

const ROOT = join(import.meta.dirname, '..');
const PORT = Number(process.env.PORT ?? 7777);
const log = (...a) => console.log('\x1b[36m[dev]\x1b[0m', ...a);

// Only code that runs inside the server process: src/, minus tests. The UI, scripts, e2e and the desktop shell do not count.
const isServerCode = (rel) => rel.split(sep)[0] === 'src' && rel.endsWith('.mjs') && !rel.endsWith('.test.mjs');

let child = null;
let pending = new Set(); // files changed since the last restart
let waitTimer = null;
let waitNoticeShown = false;
let stopping = false;

function startServer() {
  child = spawn(process.execPath, [join(ROOT, 'src', 'api', 'api.mjs'), '--ui'], { cwd: ROOT, stdio: 'inherit', env: process.env });
  const me = child;
  me.on('exit', (code, sig) => {
    if (child === me) child = null;
    // Died on its own (syntax error, threw at startup): do not respawn in a loop, wait for the next edit.
    if (!stopping && !me.restarting) log(`server exited (${sig ?? code}) — fix the code and save, it will restart automatically`);
  });
}

async function runningProfiles() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/profiles`, {
      headers: { authorization: `Bearer ${loadToken().token}` },
      signal: AbortSignal.timeout(3000),
    });
    const { profiles } = await r.json();
    return profiles.filter((p) => p.status !== 'stopped').map((p) => p.id);
  } catch {
    return []; // server is down or not up yet: restart right away
  }
}

async function restart() {
  clearTimeout(waitTimer);
  if (!pending.size || stopping) return;
  if (child) {
    const openProfiles = await runningProfiles();
    if (openProfiles.length) {
      if (!waitNoticeShown) {
        log(`code changed, but ${openProfiles.join(', ')} is open — will restart once everything is closed (restarting now would close those profiles)`);
        waitNoticeShown = true;
      }
      waitTimer = setTimeout(restart, 3000);
      return;
    }
  }
  const files = [...pending].join(', ');
  pending = new Set();
  waitNoticeShown = false;
  if (child) {
    const old = child;
    old.restarting = true;
    await new Promise((res) => {
      old.once('exit', res);
      old.kill('SIGTERM');
    });
  }
  log(`restarting because of changes in: ${files}`);
  startServer();
}

let debounce = null;
watch(ROOT, { recursive: true }, (_ev, file) => {
  if (!file) return;
  const rel = relative(ROOT, join(ROOT, file));
  if (!isServerCode(rel)) return;
  pending.add(rel);
  clearTimeout(debounce);
  debounce = setTimeout(restart, 300); // editors often write a file several times in a row
});

const css = spawn(join(ROOT, 'node_modules', '.bin', 'tailwindcss'), ['-i', 'ui/src/app.css', '-o', 'ui/dist/app.css', '--watch'], {
  cwd: ROOT,
  stdio: ['ignore', 'ignore', 'inherit'],
});
css.on('error', (e) => log(`could not run tailwindcss --watch: ${e.message}`));

startServer();
log('watching server code (*.mjs at the repo root) and CSS; for UI files just reload the page');

// Ctrl+C: shut the server down normally (it closes its own profiles), then exit.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    css.kill();
    if (!child) process.exit(0);
    child.once('exit', () => process.exit(0));
    child.kill('SIGTERM');
  });
}
