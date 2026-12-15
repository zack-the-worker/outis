// External engines: Chromium-based browsers the USER installed (CloakBrowser, ShardBrowser, a build of their own) and
// registered by path. Outis never downloads, updates, verifies or licenses them, and holds no code that knows a
// particular one: a record is a path plus the flags the user wants, with placeholders for the profile's settings.
// See docs/multi-engine.md.
//
// What Outis does keep is its own side of every launch: the profile's folders, its CDP port and its proxy. Those
// flags are refused in a record (OWNED_FLAGS), so an engine record can never route a profile around its proxy.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export class EngineError extends Error {}

/** Placeholder -> the profile setting that fills it (null: always available, not a device setting). */
export const PLACEHOLDERS = {
  seed: 'fpSeed',
  platform: 'fpPlatform',
  platformVersion: 'fpPlatformVersion',
  cpuCores: 'fpCpuCores',
  timezone: null,
  locale: null,
};

/** The operating systems a site can be told; an engine record may narrow it (CloakBrowser has no linux). */
export const EXTERNAL_PLATFORMS = ['macos', 'windows', 'linux'];

// Flags the launcher sets for every profile. Overriding one would share a profile folder, hand the CDP port to someone
// else, send traffic around the proxy (the real IP) or seal cookies with a key built into the binary.
const OWNED_FLAGS = [
  'user-data-dir', 'disk-cache-dir',
  'remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address',
  'proxy-server', 'proxy-pac-url', 'proxy-bypass-list', 'no-proxy-server', 'host-resolver-rules',
  'force-webrtc-ip-handling-policy',
  'use-mock-keychain',
  'headless',
];

// Flags that make Chromium start another program (a wrapper around its child processes, or another binary for them).
// The API token sits in the UI page, which a prompt-injected agent driving a profile could load; with one of these an
// engine record would be a way to run any command line as the user.
const LAUNCHER_FLAGS = [
  'renderer-cmd-prefix', 'utility-cmd-prefix', 'gpu-cmd-prefix', 'zygote-cmd-prefix',
  'gpu-launcher', 'plugin-launcher', 'ppapi-plugin-launcher', 'browser-subprocess-path',
];

/** The switch name of a command-line flag: "--Proxy-Server=x" -> "proxy-server". Chromium takes one or two dashes. */
const switchName = (arg) => arg.replace(/^-{1,2}/, '').split('=')[0].toLowerCase();

export const isOwnedFlag = (arg) => OWNED_FLAGS.includes(switchName(arg));

// Reserved ids: the managed engine, and "chrome", which old profiles.json files carry and which now means fingerprint-chromium.
const RESERVED = ['fingerprint-chromium', 'chrome'];
// The id becomes a folder name (profiles/<id>, the disk cache) and goes into run records: same rule as a profile name.
const isValidEngineId = (s) => typeof s === 'string' && /^[A-Za-z0-9][\w.-]{0,63}$/.test(s) && !s.includes('..');

const placeholdersIn = (arg) => [...arg.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

/**
 * The record's args with the profile's values filled in. An argument whose placeholder has no value is left out
 * whole: "--fingerprint-platform-version=" with nothing after it is worse than no flag at all.
 */
export function engineArgs(args, values) {
  const out = [];
  for (const arg of args) {
    const names = placeholdersIn(arg);
    if (names.some((n) => values[n] == null)) continue;
    out.push(arg.replace(/\{(\w+)\}/g, (_, n) => String(values[n])));
  }
  return out;
}

/** The profile settings (fp* fields) an engine receives, in placeholder order. Timezone and locale always apply. */
export function fieldsOf(record) {
  const out = [];
  for (const arg of record.args ?? []) {
    for (const n of placeholdersIn(arg)) {
      const f = PLACEHOLDERS[n];
      if (f && !out.includes(f)) out.push(f);
    }
  }
  return out;
}

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function checkLabel(label) {
  if (typeof label !== 'string' || !label.trim() || label.length > 64) throw new EngineError('label must be 1-64 characters');
  return label.trim();
}

function checkBin(bin, exists) {
  if (typeof bin !== 'string' || !isAbsolute(bin)) throw new EngineError('bin must be an absolute path to the browser executable');
  if (!exists(bin)) throw new EngineError(`bin ${bin} does not exist`);
  if (isDir(bin)) {
    const hint = bin.endsWith('.app') ? ` (on macOS, the executable inside: ${bin}/Contents/MacOS/<name>)` : '';
    throw new EngineError(`bin must be the executable file, not a folder${hint}`);
  }
  return bin;
}

function checkArgs(args) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new EngineError('args must be a list of strings');
  if (args.length > 64) throw new EngineError('args may hold at most 64 flags');
  for (const a of args) {
    if (a.length > 512) throw new EngineError('each flag may be at most 512 characters');
    if (!a.startsWith('-')) throw new EngineError(`"${a}" must start with "-": only flags are accepted, Outis opens the first page itself`);
    if (a.includes('\0')) throw new EngineError('a flag may not contain a NUL character');
    if (isOwnedFlag(a)) throw new EngineError(`Outis sets --${switchName(a)} itself for every profile; remove it from args`);
    if (LAUNCHER_FLAGS.includes(switchName(a))) {
      throw new EngineError(`--${switchName(a)} runs another program alongside the browser; Outis does not accept it`);
    }
    for (const n of placeholdersIn(a)) {
      if (!Object.hasOwn(PLACEHOLDERS, n)) {
        throw new EngineError(`Unknown placeholder {${n}}; use ${Object.keys(PLACEHOLDERS).map((k) => `{${k}}`).join(', ')}`);
      }
    }
  }
  return [...args];
}

function checkPlatforms(platforms) {
  if (
    !Array.isArray(platforms) || !platforms.length || new Set(platforms).size !== platforms.length ||
    platforms.some((p) => !EXTERNAL_PLATFORMS.includes(p))
  ) {
    throw new EngineError(`platforms must be a non-empty list of distinct values from: ${EXTERNAL_PLATFORMS.join(', ')}`);
  }
  return [...platforms];
}

/**
 * The store of registered external engines, in <root>/engines.json.
 * `usersOf(id)` lists the profiles on an engine (removal is refused while there are any); `needs(id)` returns the
 * settings and platforms those profiles use ({ fields: Set, platforms: Set }), so an edit cannot take them away; it gets
 * the record as it is before the edit, for profiles that rely on one of its defaults.
 */
export function createEngineStore(root, { usersOf = () => [], needs = () => ({ fields: new Set(), platforms: new Set() }), exists = existsSync } = {}) {
  const file = join(root, 'engines.json');
  const readAll = () => {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new EngineError(`${file} is not valid JSON (${e.message}); fix it by hand or delete it`);
    }
  };
  // For listing profiles and launching: a typo in engines.json must not take every profile route down with it. The
  // engine then reads as not registered, and the launch of a profile on it says so.
  const readSafe = () => {
    try {
      return readAll();
    } catch {
      return {};
    }
  };
  const writeAll = (all) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2) + '\n');
    renameSync(`${file}.tmp`, file);
  };
  const need = (all, id) => {
    if (!Object.hasOwn(all, id)) throw new EngineError(`No engine "${id}"`);
    return all[id];
  };
  const view = (id, r) => ({
    id,
    label: r.label,
    bin: r.bin,
    args: [...r.args],
    platforms: [...r.platforms],
    fields: fieldsOf(r),
    kind: 'external',
    state: exists(r.bin) ? 'found' : 'missing',
    usedBy: usersOf(id),
  });

  return {
    file,
    list() {
      const all = readAll();
      return Object.keys(all).sort().map((id) => view(id, all[id]));
    },
    has(id) {
      return Object.hasOwn(readAll(), id);
    },
    /** The registered ids, sorted: cheaper than list(), which looks at every binary and every profile. */
    ids() {
      return Object.keys(readSafe()).sort();
    },
    get(id) {
      return view(id, need(readAll(), id));
    },
    /** The raw record the launcher spawns from, or null. */
    record(id) {
      const all = readSafe();
      return Object.hasOwn(all, id) ? all[id] : null;
    },
    create({ id, label, bin, args = [], platforms = EXTERNAL_PLATFORMS, ...rest } = {}) {
      if (Object.keys(rest).length) throw new EngineError(`Unsupported fields: ${Object.keys(rest).join(', ')}`);
      if (!isValidEngineId(id)) throw new EngineError(`Invalid engine id: "${id}" (a letter or digit first, then letters, digits, "_", "." or "-")`);
      if (RESERVED.includes(id.toLowerCase())) throw new EngineError(`The engine id "${id}" is reserved`);
      const all = readAll();
      if (Object.hasOwn(all, id)) throw new EngineError(`Engine "${id}" already exists`);
      if (existsSync(join(root, 'profiles', id))) {
        throw new EngineError(`A folder profiles/${id} already exists (an old profile); pick another engine id`);
      }
      all[id] = {
        label: checkLabel(label ?? id),
        bin: checkBin(bin, exists),
        args: checkArgs(args),
        platforms: checkPlatforms(platforms),
      };
      writeAll(all);
      return view(id, all[id]);
    },
    update(id, patch = {}) {
      const { label, bin, args, platforms, ...rest } = patch;
      if (Object.keys(rest).length) throw new EngineError(`Unsupported fields: ${Object.keys(rest).join(', ')}`);
      const all = readAll();
      const next = { ...need(all, id) };
      if (label !== undefined) next.label = checkLabel(label);
      if (bin !== undefined) next.bin = checkBin(bin, exists);
      if (args !== undefined) next.args = checkArgs(args);
      if (platforms !== undefined) next.platforms = checkPlatforms(platforms);
      const used = needs(id, all[id]);
      const kept = fieldsOf(next);
      for (const f of used.fields) {
        if (!kept.includes(f)) throw new EngineError(`Profiles on "${id}" set ${f}; keep its placeholder in args or clear it from those profiles first`);
      }
      for (const p of used.platforms) {
        if (!next.platforms.includes(p)) throw new EngineError(`Profiles on "${id}" use platform ${p}; keep it in platforms`);
      }
      all[id] = next;
      writeAll(all);
      return view(id, next);
    },
    remove(id) {
      const all = readAll();
      need(all, id);
      const users = usersOf(id);
      if (users.length) {
        throw Object.assign(new EngineError(`Engine "${id}" is used by ${users.join(', ')}; delete or recreate those profiles first`), {
          code: 'engine_in_use', usedBy: users,
        });
      }
      delete all[id];
      writeAll(all);
    },
  };
}
