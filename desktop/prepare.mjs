// Builds the "payload" for the desktop build: copies the source, the UI, the Node binary and the forwarder
// into the places Tauri expects.
//
// Why Node must be copied in: a packaged app cannot assume the user's machine has Node.
// Tauri calls these binaries "sidecars" and requires their names to end with the target triple, so
// the destination file is `sb-node-aarch64-apple-darwin`, not `sb-node` (`sb-node-x86_64-pc-windows-msvc.exe` on Windows).
// Run it on each OS you build for: the sidecars are this machine's own Node and forwarder.
//
// Run:  node desktop/prepare.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PAYLOAD = join(HERE, 'payload');
const BINARIES = join(HERE, 'src-tauri', 'binaries');

/** The Rust target triple of this machine; Tauri uses it to pick the right sidecar. */
function triple() {
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const m = out.match(/^host:\s*(\S+)$/m);
  if (!m) throw new Error('Could not read the host triple from `rustc -vV`');
  return m[1];
}

// Only what the app really needs at runtime. Deliberately NOT copied: profiles/, .api-token,
// profiles.json (data and secrets of the development machine), tests, out/, and the dev part of
// node_modules (the MCP runtime libraries are copied separately, see copyRuntimeLibs).
// The whole of src/ is copied (minus tests) rather than a hand-kept list: such a list once drifted from the code
// (vault.mjs, data.mjs... were missing) and the packaged build died on import. checkImports() still checks, at build
// time, that every relative import of the payload resolves, instead of finding out when the user opens the app.
// mcp.mjs at the root is the compatibility entry that MCP configs installed before the move to src/ still run.
const FILES = ['mcp.mjs', 'package.json'];
const DIRS = ['src', 'ui'];
const isTest = (src) => /\.test\.mjs$/.test(src);
// The per-folder guides for coding agents (src/<feature>/AGENTS.md, CLAUDE.md) are not part of the app.
const isAgentGuide = (src) => /(^|[\\/])(AGENTS|CLAUDE)\.md$/.test(src);

/** Every relative `import ... from './x.mjs'` in the payload must point at a file that is in the payload. */
function checkImports() {
  const missing = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p);
      } else if (e.name.endsWith('.mjs')) {
        for (const m of readFileSync(p, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+\.mjs)'/g)) {
          if (!existsSync(join(dirname(p), m[1]))) missing.push(`${m[1]} (imported by ${p.slice(PAYLOAD.length + 1)})`);
        }
      }
    }
  };
  walk(PAYLOAD);
  if (missing.length) throw new Error(`the payload is missing: ${missing.join(', ')}`);
}

/**
 * Runtime libraries of the MCP server (@modelcontextprotocol/server, zod). Only production
 * dependencies are copied, not the whole node_modules (Tailwind and the Tauri CLI are build tools).
 * Without them the app still opens, but the "MCP & Skill" button writes a command that cannot run.
 */
function copyRuntimeLibs() {
  // npm is npm.cmd on Windows, which Node only runs through a shell.
  const out = execFileSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
  const dirs = out.split('\n').map((l) => l.trim()).filter((l) => l && l !== ROOT && l.includes('node_modules'));
  for (const d of dirs) cpSync(d, join(PAYLOAD, d.slice(ROOT.length + 1)), { recursive: true });
  return dirs.length;
}
// The Outis skill, installed into AI apps by the "MCP & Skill" button (see skillSource in mcpinstall.mjs). It goes to
// the non-hidden payload path skills/outis so the bundler cannot skip it as a dotfile folder.
const SKILL_FROM = join('.agents', 'skills', 'outis');
const SKILL_TO = join('skills', 'outis');

function buildPayload() {
  rmSync(PAYLOAD, { recursive: true, force: true });
  mkdirSync(PAYLOAD, { recursive: true });
  for (const f of FILES) {
    if (!existsSync(join(ROOT, f))) throw new Error(`Missing ${f}`);
    cpSync(join(ROOT, f), join(PAYLOAD, f));
  }
  for (const d of DIRS) {
    // ui/src is the Tailwind source; the runtime only needs the built ui/dist. Tests and agent guides never ship.
    cpSync(join(ROOT, d), join(PAYLOAD, d), {
      recursive: true,
      filter: (src) => !src.includes(`ui${sep}src`) && !isTest(src) && !isAgentGuide(src),
    });
  }
  cpSync(join(ROOT, SKILL_FROM), join(PAYLOAD, SKILL_TO), {
    recursive: true,
    dereference: true,
    filter: (src) => !src.endsWith('.DS_Store'),
  });
  if (!existsSync(join(PAYLOAD, SKILL_TO, 'SKILL.md'))) throw new Error(`Missing ${SKILL_FROM}/SKILL.md`);
  checkImports();
  if (!existsSync(join(PAYLOAD, 'ui/dist/app.css'))) {
    throw new Error('CSS not built: run `npm run ui:build` first');
  }
}

function copyBinaries() {
  mkdirSync(BINARIES, { recursive: true });
  const t = triple();
  const exe = process.platform === 'win32' ? '.exe' : '';

  // Node: copy the binary that is running. The desktop build therefore always uses the exact Node version
  // the project has tested, regardless of what the user has installed.
  const node = join(BINARIES, `sb-node-${t}${exe}`);
  cpSync(process.execPath, node);
  chmodSync(node, 0o755);

  const fwdSrc = join(ROOT, 'forwarder', 'target', 'release', `forwarder${exe}`);
  if (!existsSync(fwdSrc)) {
    throw new Error('Forwarder not built: run `cargo build --release` in the forwarder directory');
  }
  const fwd = join(BINARIES, `sb-forwarder-${t}${exe}`);
  cpSync(fwdSrc, fwd);
  chmodSync(fwd, 0o755);

  return { t, node: statSync(node).size, fwd: statSync(fwd).size };
}

/** The app version is taken from package.json so it only needs changing in one place. */
function syncVersion() {
  const conf = join(HERE, 'src-tauri', 'tauri.conf.json');
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const c = JSON.parse(readFileSync(conf, 'utf8'));
  if (pkg.version && c.version !== pkg.version) {
    c.version = pkg.version;
    writeFileSync(conf, `${JSON.stringify(c, null, 2)}\n`);
  }
  return c.version;
}

const mb = (n) => `${(n / 1024 ** 2).toFixed(1)} MB`;
buildPayload();
const libCount = copyRuntimeLibs();
const bin = copyBinaries();
const version = syncVersion();
console.log(`payload: ${PAYLOAD} (${libCount} runtime libraries)`);
console.log(`sidecar (${bin.t}): node ${mb(bin.node)}, forwarder ${mb(bin.fwd)}`);
console.log(`version: ${version}`);
