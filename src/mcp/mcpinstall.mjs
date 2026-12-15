// Install the Outis MCP server into AI apps (Claude, Codex/ChatGPT, Gemini, Cursor...).
//
// Each client keeps its list of MCP servers in its own config file in the user's home
// directory. This module does one thing: add/edit/remove exactly ONE entry named "outis" in that file, leaving
// everything else untouched. If there is no file it creates one; if the file exists but cannot be read (JSON with comments,
// bad syntax) it refuses to write and returns the config snippet for the user to paste by hand — overwriting a config
// file that someone else wrote by hand would destroy their data.
//
// The entry written does NOT contain a token: mcp.mjs reads .api-token in the data directory itself, so only
// OUTIS_DATA_DIR is needed. The Local API port is not pinned either (the desktop shell picks a random port each launch):
// api.mjs writes the port it listens on to <data>/.api-port and mcp.mjs reads it back from there.
//
// Written as write-temp-file-then-rename: a running client that reads the file midway still sees either
// the complete old version or the complete new one, never half a file.
//
// The same button also installs the Outis skill (.agents/skills/outis): the MCP tools alone work, but the model uses
// them much better with the skill, and users download the app instead of cloning the repo. The skill folder is COPIED
// (not symlinked) into the folder where each app reads user-level skills, because the app bundle can move or be
// replaced by an update; a copy that differs from the bundled one shows as "outdated". Claude Desktop has no skills
// folder on disk (skills are uploaded in the app), so it gets a zip instead.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { dirname, join, relative, sep } from 'node:path';

export const SERVER_NAME = 'outis';
export const SKILL_NAME = 'outis';

export class McpInstallError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The command that runs the MCP server: absolute node + absolute src/mcp/mcp.mjs + the environment variables needed. */
export function launchSpec({ node, root, dataDir, forwarderBin = null }) {
  const env = { OUTIS_DATA_DIR: dataDir };
  // The desktop shell passes the forwarder through this variable; an embedded Local API that MCP opens itself (when the app is not open) needs it too.
  if (forwarderBin) env.FORWARDER_BIN = forwarderBin;
  return { command: node, args: [join(root, 'src', 'mcp', 'mcp.mjs')], env };
}

// Config directory per operating system, in the style of macOS "Application Support".
function appConfigDir(home, platform, env) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA ?? join(home, 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME ?? join(home, '.config');
}

/**
 * The clients we know how to install into. `format`:
 *   json   — object `<key>.outis = { command, args, env }` (adds `type: "stdio"` if `typed`)
 *   toml   — table `[mcp_servers.outis]` (Codex)
 *   manual — no shared file to write; only gives the config snippet
 * `detect` is a directory whose presence means the app is considered installed on the machine.
 * `skills` is the folder where the app reads user-level Agent Skills (the skill goes in `<skills>/outis`), or
 * 'upload' when the app only takes skills uploaded in its own UI; no `skills` means the app has no skill support.
 */
export function clientList({ home, platform = process.platform, env = process.env }) {
  const app = appConfigDir(home, platform, env);
  const codexHome = env.CODEX_HOME ?? join(home, '.codex');
  return [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      format: 'json',
      key: 'mcpServers',
      path: join(app, 'Claude', 'claude_desktop_config.json'),
      detect: join(app, 'Claude'),
      skills: 'upload',
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      format: 'json',
      key: 'mcpServers',
      typed: true,
      path: join(home, '.claude.json'),
      detect: join(home, '.claude'),
      skills: join(home, '.claude', 'skills'),
    },
    {
      id: 'codex',
      name: 'Codex (OpenAI / ChatGPT)',
      format: 'toml',
      path: join(codexHome, 'config.toml'),
      detect: codexHome,
      // Codex documents ~/.agents/skills as its user-level skills folder (Gemini, Cursor and Copilot read it too).
      skills: join(home, '.agents', 'skills'),
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      format: 'json',
      key: 'mcpServers',
      path: join(home, '.gemini', 'settings.json'),
      detect: join(home, '.gemini'),
      skills: join(home, '.gemini', 'skills'),
    },
    {
      id: 'cursor',
      name: 'Cursor',
      format: 'json',
      key: 'mcpServers',
      path: join(home, '.cursor', 'mcp.json'),
      detect: join(home, '.cursor'),
      skills: join(home, '.cursor', 'skills'),
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      format: 'json',
      key: 'mcpServers',
      path: join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      detect: join(home, '.codeium', 'windsurf'),
      skills: join(home, '.codeium', 'windsurf', 'skills'),
    },
    {
      id: 'vscode',
      name: 'VS Code (Copilot)',
      format: 'json',
      key: 'servers',
      typed: true,
      path: join(app, 'Code', 'User', 'mcp.json'),
      detect: join(app, 'Code'),
      skills: join(home, '.copilot', 'skills'),
    },
    {
      id: 'lm-studio',
      name: 'LM Studio',
      format: 'json',
      key: 'mcpServers',
      path: join(home, '.lmstudio', 'mcp.json'),
      detect: join(home, '.lmstudio'),
    },
    // ChatGPT (web/desktop) only connects to remote MCP servers over HTTPS and cannot run a local server
    // over stdio; the way to use Outis with ChatGPT is Codex above. Other clients (Cline, Zed, Orca...)
    // we do not know where their config file lives: the "other" entry gives a prompt (installPrompt) for the user
    // to paste into the chat, and that app's own agent installs it.
    { id: 'other', name: 'other', format: 'manual', key: 'mcpServers', path: null, detect: null },
  ];
}

const entryOf = (client, spec) => (client.typed ? { type: 'stdio', ...spec } : { ...spec });

// Comparison that does not depend on key order.
const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
      : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// ---------- TOML (Codex) ----------
//
// We do not pull in a TOML library for a single table: we only need to cut out the old
// `[mcp_servers.outis]` / `[mcp_servers.outis.*]` tables and append the new table at the end.
// Strings are written with JSON.stringify: the escapes it produces (\" \\ \n \uXXXX) are all valid in a
// basic TOML string.
const tomlStr = (s) => JSON.stringify(String(s));
const HEADER = /^\s*\[\[?([^\]]*)\]\]?\s*(#.*)?$/;
const ourTable = (raw) => {
  const k = raw.replace(/["'\s]/g, '');
  return k === `mcp_servers.${SERVER_NAME}` || k.startsWith(`mcp_servers.${SERVER_NAME}.`);
};

export function tomlBlock(spec) {
  const lines = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlStr(spec.command)}`,
    `args = [${spec.args.map(tomlStr).join(', ')}]`,
  ];
  const env = Object.entries(spec.env ?? {});
  if (env.length) {
    lines.push('', `[mcp_servers.${SERVER_NAME}.env]`);
    for (const [k, v] of env) lines.push(`${/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlStr(k)} = ${tomlStr(v)}`);
  }
  return lines.join('\n') + '\n';
}

/** Split text into [the remainder, the lines belonging to our table]. */
function tomlSplit(text) {
  const rest = [];
  const ours = [];
  let inOurs = false;
  for (const line of text.split('\n')) {
    const m = HEADER.exec(line);
    if (m) inOurs = ourTable(m[1]);
    (inOurs ? ours : rest).push(line);
  }
  return [rest.join('\n'), ours];
}

const meaningful = (lines) => lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

// ---------- Reading/writing files ----------

function readText(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  // Keep the permissions of the old file (~/.claude.json is usually 600).
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o644;
  const tmp = `${path}.outis-${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

function parseJson(client, text) {
  if (text === null || text.trim() === '') return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
    return v;
  } catch {
    throw new McpInstallError(
      'unparseable',
      `${client.path} is not plain JSON (it has comments or a syntax error); not overwriting. Paste the config snippet by hand.`,
    );
  }
}

/** Config snippet to paste by hand — exactly what would be written into the file. */
export function snippet(client, spec) {
  if (client.format === 'toml') return tomlBlock(spec);
  return JSON.stringify({ [client.key]: { [SERVER_NAME]: entryOf(client, spec) } }, null, 2);
}

/**
 * A prompt for the user to paste into the chat box of an AI app whose config file Outis does not know
 * (Cline, Zed, Orca...): the agent in that app finds its own MCP config file and adds the
 * "outis" entry. Written in English because the reader is a model (same reason as the MCP tool descriptions).
 */
export function installPrompt(spec, skillSrc = null) {
  const json = JSON.stringify({ mcpServers: { [SERVER_NAME]: spec } }, null, 2);
  return [
    `Please install the Outis MCP server (a local browser-automation server) into your own MCP configuration.`,
    ``,
    `Server name: ${SERVER_NAME}`,
    `Transport: stdio`,
    `Command: ${spec.command}`,
    `Args: ${JSON.stringify(spec.args)}`,
    `Env: ${JSON.stringify(spec.env)}`,
    ``,
    `In the common "mcpServers" JSON form:`,
    ``,
    json,
    ``,
    `Steps:`,
    `1. Find the MCP config file this app uses (user/global scope unless I say otherwise). If this app has its own command for adding MCP servers, use it. If you are not sure where the config is, ask me instead of guessing.`,
    `2. Add or replace only the "${SERVER_NAME}" entry and keep every other server and setting unchanged. Adapt the format to what this app expects (for example a "servers" key, TOML, or a "type": "stdio" field).`,
    `3. Use the command, args and env exactly as given. Do not add any token or API key: the server reads its own token from OUTIS_DATA_DIR.`,
    `4. Tell me which file you changed and whether I need to restart the app or reload its MCP servers.`,
    ...(skillSrc
      ? [
          ``,
          `Outis also ships a skill that teaches you how to use these tools well, in the open Agent Skills format (a folder with a SKILL.md):`,
          ``,
          `Skill folder: ${skillSrc}`,
          ``,
          `5. If this app supports Agent Skills, copy that whole folder into the folder where this app reads user-level skills, named "${SKILL_NAME}" (replace an older "${SKILL_NAME}" skill if there is one). If you are not sure where that is, ask me. If this app does not support skills, skip this step and say so.`,
        ]
      : []),
  ].join('\n');
}

/** state: absent | installed | outdated | unreadable | manual; `skill.state`: see skillStatus. */
export function statusOf(client, spec, skillSrc = null) {
  const base = {
    id: client.id,
    name: client.name,
    format: client.format,
    path: client.path,
    detected: client.detect ? existsSync(client.detect) : null,
    snippet: snippet(client, spec),
    skill: skillStatus(client, skillSrc),
  };
  if (client.format === 'manual') return { ...base, state: 'manual', prompt: installPrompt(spec, skillSrc) };
  try {
    const text = readText(client.path);
    if (client.format === 'toml') {
      if (text === null) return { ...base, state: 'absent' };
      const [, ours] = tomlSplit(text);
      if (!ours.length) return { ...base, state: 'absent' };
      const ok = same(meaningful(ours), meaningful(tomlBlock(spec).split('\n')));
      return { ...base, state: ok ? 'installed' : 'outdated' };
    }
    const cur = parseJson(client, text)?.[client.key]?.[SERVER_NAME];
    if (!cur) return { ...base, state: 'absent' };
    return { ...base, state: same(cur, entryOf(client, spec)) ? 'installed' : 'outdated' };
  } catch (e) {
    return { ...base, state: 'unreadable', error: e.message };
  }
}

export function install(client, spec, skillSrc = null) {
  if (client.format === 'manual') throw new McpInstallError('manual', 'This client has no shared config file; paste the config snippet by hand.');
  // The skill goes first: a config file Outis refuses to overwrite (comments) should not also cost the user the skill.
  if (skillSrc && isSkillDir(client.skills)) installSkillDir(skillSrc, skillTarget(client));
  const text = readText(client.path);
  if (client.format === 'toml') {
    const [rest] = tomlSplit(text ?? '');
    const head = rest.replace(/\s+$/, '');
    writeAtomic(client.path, (head ? head + '\n\n' : '') + tomlBlock(spec));
  } else {
    const conf = parseJson(client, text);
    const servers = conf[client.key] && typeof conf[client.key] === 'object' ? conf[client.key] : {};
    conf[client.key] = { ...servers, [SERVER_NAME]: entryOf(client, spec) };
    writeAtomic(client.path, JSON.stringify(conf, null, 2) + '\n');
  }
  return statusOf(client, spec, skillSrc);
}

export function uninstall(client, spec, skillSrc = null) {
  if (client.format === 'manual') throw new McpInstallError('manual', 'This client has no shared config file.');
  if (isSkillDir(client.skills)) removeSkillDir(skillTarget(client));
  const text = readText(client.path);
  if (text === null) return statusOf(client, spec, skillSrc);
  if (client.format === 'toml') {
    const [rest, ours] = tomlSplit(text);
    if (ours.length) writeAtomic(client.path, rest.replace(/\s+$/, '') + '\n');
  } else {
    const conf = parseJson(client, text);
    if (conf[client.key]?.[SERVER_NAME]) {
      delete conf[client.key][SERVER_NAME];
      writeAtomic(client.path, JSON.stringify(conf, null, 2) + '\n');
    }
  }
  return statusOf(client, spec, skillSrc);
}

/** An installer bound to one home, one fixed launch command and one skill source; api.mjs uses this. */
export function createMcpInstaller({ home, spec, skillSrc = null, platform = process.platform, env = process.env }) {
  const clients = () => clientList({ home, platform, env });
  const find = (id) => {
    const c = clients().find((x) => x.id === id);
    if (!c) throw new McpInstallError('not_found', `No client "${id}"`);
    return c;
  };
  return {
    spec,
    skillSrc,
    list: () => clients().map((c) => statusOf(c, spec, skillSrc)),
    install: (id) => install(find(id), spec, skillSrc),
    uninstall: (id) => uninstall(find(id), spec, skillSrc),
    /** Only the skill, leaving the MCP config alone (for a config file Outis will not overwrite). */
    installSkill: (id) => {
      const c = find(id);
      if (!isSkillDir(c.skills)) throw new McpInstallError('unsupported', `${c.name} has no skills folder Outis can write to.`);
      if (!skillSrc) throw new McpInstallError('unavailable', 'The Outis skill is not bundled with this build.');
      installSkillDir(skillSrc, skillTarget(c));
      return statusOf(c, spec, skillSrc);
    },
    /** The skill as a zip, for clients that take uploaded skills (Claude Desktop); `id` only checks the client exists. */
    skillZip: (id) => {
      if (id !== undefined) find(id);
      if (!skillSrc) throw new McpInstallError('unavailable', 'The Outis skill is not bundled with this build.');
      return zipStore(skillFiles(skillSrc).map(([rel, data]) => [`${SKILL_NAME}/${rel}`, data]));
    },
  };
}

// ---------- The Outis skill ----------

/**
 * Where the skill to install lives: the canonical repo copy (.agents/skills/outis) in development, or the copy
 * desktop/prepare.mjs puts in the payload (skills/outis, a non-hidden path so the app bundler keeps it).
 */
export function skillSource(root) {
  for (const dir of [join(root, '.agents', 'skills', SKILL_NAME), join(root, 'skills', SKILL_NAME)]) {
    if (existsSync(join(dir, 'SKILL.md'))) return dir;
  }
  return null;
}

const isSkillDir = (skills) => typeof skills === 'string' && skills !== 'upload';
const skillTarget = (client) => join(client.skills, SKILL_NAME);
const JUNK = new Set(['.DS_Store', 'Thumbs.db']);

/** Every file of a skill folder as [relative path with "/", contents], sorted; follows a symlinked top folder. */
function skillFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => !JUNK.has(d.name) && statSync(join(d.parentPath, d.name)).isFile())
    .map((d) => {
      const abs = join(d.parentPath, d.name);
      return [relative(dir, abs).split(sep).join('/'), readFileSync(abs)];
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const sameFiles = (a, b) => a.length === b.length && a.every(([p, d], i) => b[i][0] === p && d.equals(b[i][1]));

/** state: installed | outdated | absent | upload (Claude Desktop) | unsupported | unavailable (skill not bundled) */
export function skillStatus(client, skillSrc) {
  if (client.skills === 'upload') return { state: 'upload', path: null };
  if (!isSkillDir(client.skills)) return { state: 'unsupported', path: null };
  const path = skillTarget(client);
  if (!skillSrc) return { state: 'unavailable', path };
  if (!existsSync(path)) return { state: 'absent', path };
  try {
    return { state: sameFiles(skillFiles(path), skillFiles(skillSrc)) ? 'installed' : 'outdated', path };
  } catch {
    return { state: 'outdated', path };
  }
}

/**
 * Copy into a temp folder next to the target, then swap: an agent that reads the skill midway sees the old or the
 * new version, not half of each. A symlink at the target (a developer pointing at a checkout) is unlinked, never
 * followed, so the checkout itself is left alone.
 */
function installSkillDir(src, target) {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.outis-${process.pid}.tmp`;
  const bak = `${target}.outis-${process.pid}.bak`;
  rmSync(tmp, { recursive: true, force: true });
  cpSync(src, tmp, { recursive: true, dereference: true, filter: (p) => !JUNK.has(p.split(sep).pop()) });
  const cur = lstatOrNull(target);
  if (cur?.isSymbolicLink()) unlinkSync(target);
  else if (cur) renameSync(target, bak);
  renameSync(tmp, target);
  rmSync(bak, { recursive: true, force: true });
}

/** Remove only what is ours: a symlink (unlinked) or a folder whose SKILL.md declares `name: outis`. */
function removeSkillDir(target) {
  const cur = lstatOrNull(target);
  if (!cur) return;
  if (cur.isSymbolicLink()) return unlinkSync(target);
  const md = readText(join(target, 'SKILL.md')) ?? '';
  if (new RegExp(`^name:\\s*${SKILL_NAME}\\s*$`, 'm').test(md)) rmSync(target, { recursive: true, force: true });
}

function lstatOrNull(p) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

// ---------- A minimal ZIP writer (for uploading the skill into Claude Desktop) ----------
//
// No dependency: local file headers + central directory + end record, deflate from node:zlib. Enough for a handful
// of small text files; no ZIP64, no timestamps (DOS date 1980-01-01).
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(8, 8); // deflate
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0x21, 12); // 1980-01-01
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    head.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    head.copy(cen, 8, 6, 30); // flags, method, time, date, crc, sizes, name length, extra length
    cen.writeUInt32LE(offset, 42);
    locals.push(head, nameBuf, packed);
    centrals.push(cen, nameBuf);
    offset += head.length + nameBuf.length + packed.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

// ---------- The running Local API port ----------
//
// The desktop shell picks a random port, so the MCP config does not pin one. api.mjs writes the port it listens on
// into this file at startup and deletes it at shutdown; mcp.mjs reads it to find the right server instead of opening a
// second embedded one on the same data directory.
export const portFile = (dataDir) => join(dataDir, '.api-port');

export function readApiPort(dataDir, { alive = pidAlive } = {}) {
  try {
    const { port, pid } = JSON.parse(readFileSync(portFile(dataDir), 'utf8'));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    if (Number.isInteger(pid) && !alive(pid)) return null; // the server died without getting to delete the file
    return port;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // the process exists but we lack permission to signal it: still alive
  }
}
