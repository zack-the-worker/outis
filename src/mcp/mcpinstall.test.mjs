// Test installing MCP into AI apps. Every file lives in a temporary "home": tests must NEVER
// touch the real ~/.claude.json, ~/.cursor... of the machine running them.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMcpInstaller, installPrompt, launchSpec, portFile, readApiPort, skillSource, tomlBlock } from './mcpinstall.mjs';
import { unzip } from '../workflow/data.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

const base = mkdtempSync(join(tmpdir(), 'mcpinst-'));
let home, inst;
const spec = launchSpec({ node: '/opt/node/bin/node', root: '/app/outis', dataDir: '/data/outis "x"' });
// A small stand-in for the bundled skill: SKILL.md + one reference, like .agents/skills/outis.
const skillSrc = join(base, 'src-skill', 'outis');
mkdirSync(join(skillSrc, 'references'), { recursive: true });
writeFileSync(join(skillSrc, 'SKILL.md'), '---\nname: outis\ndescription: test\n---\n# Outis\n');
writeFileSync(join(skillSrc, 'references', 'local-api.md'), '# API\n');
writeFileSync(join(skillSrc, '.DS_Store'), 'junk');
const put = (rel, text) => {
  const p = join(home, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
};
const read = (rel) => readFileSync(join(home, rel), 'utf8');
const byId = (id) => inst.list().find((c) => c.id === id);
const readdirNames = (dir) => readdirSync(dir).filter((n) => n !== '.DS_Store').sort();

beforeEach(() => {
  home = mkdtempSync(join(base, 'home-'));
  inst = createMcpInstaller({ home, spec, skillSrc, platform: 'darwin', env: {} });
});
after(() => rmSync(base, { recursive: true, force: true }));

test('launchSpec: absolute node + src/mcp/mcp.mjs, only OUTIS_DATA_DIR, no token', () => {
  assert.deepEqual(spec, { command: '/opt/node/bin/node', args: [join('/app/outis', 'src', 'mcp', 'mcp.mjs')], env: { OUTIS_DATA_DIR: '/data/outis "x"' } });
  const fwd = launchSpec({ node: 'n', root: '/r', dataDir: '/d', forwarderBin: '/bin/fwd' });
  assert.equal(fwd.env.FORWARDER_BIN, '/bin/fwd');
});

test('the list has Claude, Codex, Gemini, Cursor... and the paste-by-hand entry', () => {
  const ids = inst.list().map((c) => c.id);
  for (const id of ['claude-desktop', 'claude-code', 'codex', 'gemini-cli', 'cursor', 'windsurf', 'vscode', 'lm-studio', 'other']) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(byId('claude-desktop').path, join(home, 'Library/Application Support/Claude/claude_desktop_config.json'));
  assert.equal(byId('other').state, 'manual');
  assert.equal(byId('cursor').state, 'absent');
  assert.equal(byId('cursor').detected, false);
  mkdirSync(join(home, '.cursor'));
  assert.equal(byId('cursor').detected, true);
});

test('JSON: creates a new file when there is none', () => {
  const st = inst.install('cursor');
  assert.equal(st.state, 'installed');
  assert.deepEqual(JSON.parse(read('.cursor/mcp.json')), { mcpServers: { outis: spec } });
});

test('JSON: keeps other entries, overwrites the old outis entry, keeps file permissions', () => {
  const p = join(home, '.claude.json');
  writeFileSync(p, JSON.stringify({ numStartups: 3, mcpServers: { other: { command: 'x' }, outis: { command: 'old' } } }), { mode: 0o600 });
  assert.equal(byId('claude-code').state, 'outdated');
  inst.install('claude-code');
  const conf = JSON.parse(read('.claude.json'));
  assert.equal(conf.numStartups, 3);
  assert.deepEqual(conf.mcpServers.other, { command: 'x' });
  // Claude Code and VS Code need type: "stdio"
  assert.deepEqual(conf.mcpServers.outis, { type: 'stdio', ...spec });
  if (POSIX_MODES) assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.equal(byId('claude-code').state, 'installed');
});

test('VS Code uses the "servers" key', () => {
  inst.install('vscode');
  const conf = JSON.parse(read('Library/Application Support/Code/User/mcp.json'));
  assert.deepEqual(conf.servers.outis, { type: 'stdio', ...spec });
});

test('JSON with comments: not overwritten, reports unreadable with the paste-by-hand snippet', () => {
  const text = '{\n  // user comment\n  "mcpServers": {}\n}\n';
  put('.gemini/settings.json', text);
  assert.equal(byId('gemini-cli').state, 'unreadable');
  assert.throws(() => inst.install('gemini-cli'), (e) => e.code === 'unparseable');
  assert.equal(read('.gemini/settings.json'), text, 'the file is not touched');
  assert.match(byId('gemini-cli').snippet, /"mcpServers"/);
});

test('remove: deletes only the outis entry', () => {
  put('.cursor/mcp.json', JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  inst.install('cursor');
  assert.equal(inst.uninstall('cursor').state, 'absent');
  assert.deepEqual(JSON.parse(read('.cursor/mcp.json')), { mcpServers: { other: { command: 'x' } } });
  // Removing when there is no file: does not create one
  assert.equal(inst.uninstall('windsurf').state, 'absent');
  assert.equal(existsSync(join(home, '.codeium')), false);
});

test('TOML (Codex): add, update, remove while keeping other tables', () => {
  const original = 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.outis]\ncommand = "old"\n\n[mcp_servers.outis.env]\nA = "1"\n\n[profiles.p]\nmodel = "y"\n';
  put('.codex/config.toml', original);
  assert.equal(byId('codex').state, 'outdated');
  inst.install('codex');
  const text = read('.codex/config.toml');
  assert.ok(text.includes('[mcp_servers.other]\ncommand = "x"'));
  assert.ok(text.includes('[profiles.p]\nmodel = "y"'));
  assert.ok(!text.includes('command = "old"'));
  assert.ok(!text.includes('A = "1"'));
  assert.ok(text.endsWith(tomlBlock(spec)));
  // a string with quotes is escaped
  assert.ok(text.includes('OUTIS_DATA_DIR = "/data/outis \\"x\\""'));
  assert.equal(byId('codex').state, 'installed');
  // reinstalling does not duplicate the table
  inst.install('codex');
  assert.equal(read('.codex/config.toml').match(/\[mcp_servers\.outis\]/g).length, 1);
  inst.uninstall('codex');
  const after = read('.codex/config.toml');
  assert.ok(!after.includes('mcp_servers.outis'));
  assert.ok(after.includes('[profiles.p]'));
  assert.equal(byId('codex').state, 'absent');
});

test('CODEX_HOME and APPDATA (Windows) are honoured', () => {
  const w = createMcpInstaller({ home, spec, platform: 'win32', env: { APPDATA: join(home, 'Roaming'), CODEX_HOME: join(home, 'cx') } });
  const ids = Object.fromEntries(w.list().map((c) => [c.id, c.path]));
  assert.equal(ids['claude-desktop'], join(home, 'Roaming', 'Claude', 'claude_desktop_config.json'));
  assert.equal(ids.codex, join(home, 'cx', 'config.toml'));
});

test('an unknown id gives not_found; the "other" entry cannot be installed', () => {
  assert.throws(() => inst.install('no-such-app'), (e) => e.code === 'not_found');
  assert.throws(() => inst.install('other'), (e) => e.code === 'manual');
});

test('readApiPort: reads the port, ignores a corrupt file or a dead server', () => {
  const dir = mkdtempSync(join(base, 'data-'));
  assert.equal(readApiPort(dir), null);
  writeFileSync(portFile(dir), JSON.stringify({ port: 51234, pid: process.pid }));
  assert.equal(readApiPort(dir), 51234);
  assert.equal(readApiPort(dir, { alive: () => false }), null);
  writeFileSync(portFile(dir), 'junk');
  assert.equal(readApiPort(dir), null);
  writeFileSync(portFile(dir), JSON.stringify({ port: 99999 }));
  assert.equal(readApiPort(dir), null);
});

test('other clients: a prompt to paste into chat, with the command/args/env, no token, tells it to keep other entries', () => {
  const p = byId('other').prompt;
  assert.equal(p, installPrompt(spec, skillSrc));
  assert.ok(p.includes(spec.command));
  assert.ok(p.includes(JSON.stringify(spec.args)));
  assert.ok(p.includes(JSON.stringify(spec.env)));
  // The JSON snippet in the prompt must be valid JSON, exactly the entry that will be written
  const json = JSON.parse(p.slice(p.indexOf('{\n'), p.indexOf('\n}\n') + 2));
  assert.deepEqual(json, { mcpServers: { outis: spec } });
  assert.match(p, /keep every other server/);
  assert.match(p, /Do not add any token/);
  assert.match(p, /ask me instead of guessing/);
  // A client that has a config file does not need the prompt
  assert.equal(byId('cursor').prompt, undefined);
});

// ---------- The Outis skill, installed next to the MCP entry ----------
// Users download the app and never clone the repo, so the button has to put the skill where each AI app reads skills.

test('skill folder per client: where each app reads user-level skills', () => {
  const dirs = Object.fromEntries(inst.list().map((c) => [c.id, c.skill]));
  assert.equal(dirs['claude-code'].path, join(home, '.claude', 'skills', 'outis'));
  assert.equal(dirs.codex.path, join(home, '.agents', 'skills', 'outis'), 'Codex reads user skills from ~/.agents/skills');
  assert.equal(dirs['gemini-cli'].path, join(home, '.gemini', 'skills', 'outis'));
  assert.equal(dirs.cursor.path, join(home, '.cursor', 'skills', 'outis'));
  assert.equal(dirs.windsurf.path, join(home, '.codeium', 'windsurf', 'skills', 'outis'));
  assert.equal(dirs.vscode.path, join(home, '.copilot', 'skills', 'outis'));
  // Claude Desktop has no skills folder on disk: the skill is uploaded as a zip in the app
  assert.equal(dirs['claude-desktop'].state, 'upload');
  assert.equal(dirs['lm-studio'].state, 'unsupported');
  assert.equal(dirs.cursor.state, 'absent');
});

test('install writes the MCP entry AND copies the skill; .DS_Store is not copied', () => {
  const st = inst.install('claude-code');
  assert.equal(st.state, 'installed');
  assert.equal(st.skill.state, 'installed');
  const dst = join(home, '.claude', 'skills', 'outis');
  assert.equal(readFileSync(join(dst, 'SKILL.md'), 'utf8'), readFileSync(join(skillSrc, 'SKILL.md'), 'utf8'));
  assert.ok(existsSync(join(dst, 'references', 'local-api.md')));
  assert.equal(existsSync(join(dst, '.DS_Store')), false);
  assert.equal(lstatSync(dst).isSymbolicLink(), false, 'a real copy: the app bundle can move or be updated');
});

test('skill outdated after the app ships a new version; reinstall replaces it without leftovers', () => {
  inst.install('cursor');
  const dst = join(home, '.cursor', 'skills', 'outis');
  writeFileSync(join(dst, 'references', 'old.md'), 'from an older version');
  assert.equal(byId('cursor').skill.state, 'outdated');
  inst.install('cursor');
  assert.equal(byId('cursor').skill.state, 'installed');
  assert.equal(existsSync(join(dst, 'references', 'old.md')), false);
  assert.deepEqual(
    readdirNames(join(home, '.cursor', 'skills')),
    ['outis'],
    'no temp or backup folder is left next to the skill',
  );
});

test('a symlinked skill (developer checkout) counts as installed and is replaced, not followed, when outdated', () => {
  const dir = join(home, '.claude', 'skills');
  mkdirSync(dir, { recursive: true });
  symlinkSync(skillSrc, join(dir, 'outis'));
  assert.equal(byId('claude-code').skill.state, 'installed');
  const other = join(base, 'dev-skill-' + Math.random().toString(36).slice(2));
  mkdirSync(other);
  writeFileSync(join(other, 'SKILL.md'), '---\nname: outis\ndescription: dev\n---\n');
  rmSync(join(dir, 'outis'));
  symlinkSync(other, join(dir, 'outis'));
  assert.equal(byId('claude-code').skill.state, 'outdated');
  inst.install('claude-code');
  assert.equal(lstatSync(join(dir, 'outis')).isSymbolicLink(), false);
  assert.match(readFileSync(join(other, 'SKILL.md'), 'utf8'), /description: dev/, 'the link target is left untouched');
});

test('remove deletes the MCP entry and the skill; a symlink is unlinked, its target kept', () => {
  inst.install('gemini-cli');
  const st = inst.uninstall('gemini-cli');
  assert.equal(st.state, 'absent');
  assert.equal(st.skill.state, 'absent');
  assert.equal(existsSync(join(home, '.gemini', 'skills', 'outis')), false);

  const dir = join(home, '.cursor', 'skills');
  mkdirSync(dir, { recursive: true });
  symlinkSync(skillSrc, join(dir, 'outis'));
  inst.uninstall('cursor');
  assert.equal(existsSync(join(dir, 'outis')), false);
  assert.ok(existsSync(join(skillSrc, 'SKILL.md')), 'never delete through a symlink');
});

test('remove keeps an "outis" folder that is not the Outis skill', () => {
  const dir = join(home, '.cursor', 'skills', 'outis');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'notes.txt'), 'the user\'s own files');
  inst.uninstall('cursor');
  assert.ok(existsSync(join(dir, 'notes.txt')));
});

test('installSkill installs only the skill (for a client whose MCP config is unreadable)', () => {
  const text = '{\n  // comment\n  "servers": {}\n}\n';
  put('Library/Application Support/Code/User/mcp.json', text);
  const st = inst.installSkill('vscode');
  assert.equal(st.state, 'unreadable');
  assert.equal(st.skill.state, 'installed');
  assert.equal(read('Library/Application Support/Code/User/mcp.json'), text, 'the config file is not touched');
  assert.throws(() => inst.installSkill('lm-studio'), (e) => e.code === 'unsupported');
});

test('without a bundled skill: the state says so and install still writes the MCP entry', () => {
  const bare = createMcpInstaller({ home, spec, skillSrc: null, platform: 'darwin', env: {} });
  const st = bare.install('cursor');
  assert.equal(st.state, 'installed');
  assert.equal(st.skill.state, 'unavailable');
  assert.equal(existsSync(join(home, '.cursor', 'skills')), false);
});

test('skillZip: a zip holding outis/SKILL.md and the references, for uploading into Claude Desktop', () => {
  const files = unzip(inst.skillZip());
  assert.deepEqual([...files.keys()].sort(), ['outis/SKILL.md', 'outis/references/local-api.md']);
  assert.equal(files.get('outis/SKILL.md').toString('utf8'), readFileSync(join(skillSrc, 'SKILL.md'), 'utf8'));
  const bare = createMcpInstaller({ home, spec, skillSrc: null, platform: 'darwin', env: {} });
  assert.throws(() => bare.skillZip(), (e) => e.code === 'unavailable');
});

test('skillSource: the repo copy in development, the bundled copy in the desktop payload', () => {
  const dev = mkdtempSync(join(base, 'root-'));
  assert.equal(skillSource(dev), null);
  mkdirSync(join(dev, 'skills', 'outis'), { recursive: true });
  writeFileSync(join(dev, 'skills', 'outis', 'SKILL.md'), 'x');
  assert.equal(skillSource(dev), join(dev, 'skills', 'outis'));
  mkdirSync(join(dev, '.agents', 'skills', 'outis'), { recursive: true });
  writeFileSync(join(dev, '.agents', 'skills', 'outis', 'SKILL.md'), 'x');
  assert.equal(skillSource(dev), join(dev, '.agents', 'skills', 'outis'), 'the canonical repo copy wins');
  assert.ok(skillSource(join(import.meta.dirname, '..', '..')), 'this repo ships the skill');
});

test('the "other" prompt also tells the AI where the skill folder is', () => {
  const p = byId('other').prompt;
  assert.ok(p.includes(skillSrc));
  assert.match(p, /Agent Skills/);
});

test('the old entry <root>/mcp.mjs still starts the MCP server', () => {
  // MCP configs written before the code moved to src/ point at <root>/mcp.mjs (desktop payload included). Removing that
  // file would break every existing install silently: the AI app would just show "outis: failed to start".
  const shim = join(import.meta.dirname, '..', '..', 'mcp.mjs');
  assert.ok(existsSync(shim), 'mcp.mjs at the repo root is gone');
  assert.match(readFileSync(shim, 'utf8'), /^import '\.\/src\/mcp\/mcp\.mjs';$/m);
});
