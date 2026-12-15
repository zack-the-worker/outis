// Where profiles live and what a profile's configuration may contain: ROOT/DATA_ROOT, profiles.json,
// normalizeConf, the shared proxy store and the engine flags (fingerprint seed, platform).
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { randomInt } from 'node:crypto';
import { createProxyStore, isValidProxyId } from '../proxy/proxies.mjs';
import { isValidCredentialId, isValidService } from '../credential/vault.mjs';
import { FP_ENGINE, installedBin } from '../engine/engines.mjs';
import { createEngineStore, engineArgs, fieldsOf, EXTERNAL_PLATFORMS } from '../engine/external.mjs';

// The repo root (two levels up from src/profile/): forwarder/, ui/ and the default data directory live there.
export const ROOT = resolve(import.meta.dirname, '..', '..');
// Where profiles/ and profiles.json live; override with OUTIS_DATA_DIR to experiment without touching real data.
export const DATA_ROOT = process.env.OUTIS_DATA_DIR ? resolve(process.env.OUTIS_DATA_DIR) : ROOT;

// Persistent per-profile configuration (optional): { "p5": { "proxy": "socks5://user:pass@host:1080", "timezone": "auto", "locale": "auto" } }
// This file holds proxy credentials in plain text; do not commit it.
export const CONF = join(DATA_ROOT, 'profiles.json');
export const readAllConf = () => (existsSync(CONF) ? JSON.parse(readFileSync(CONF, 'utf8')) : {});
export const confOf = (name) => {
  const all = readAllConf();
  return Object.hasOwn(all, name) ? all[name] : {};
};
export function saveConf(name, conf) {
  const all = readAllConf();
  if (conf === null) delete all[name];
  else all[name] = conf;
  // Write to a temp file then rename, so a half-written file is never left behind.
  mkdirSync(DATA_ROOT, { recursive: true });
  writeFileSync(`${CONF}.tmp`, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${CONF}.tmp`, CONF);
}

/**
 * The shared proxy store for this DATA_ROOT. `usersOf` returns the profiles that point at a
 * proxy: the store itself does not know who uses it, but that information is needed to stop someone
 * deleting a proxy that 20 running profiles depend on.
 */
export const proxyStore = createProxyStore(DATA_ROOT, {
  usersOf: (id) =>
    Object.entries(readAllConf())
      .filter(([, c]) => c?.proxyId === id)
      .map(([name]) => name)
      .sort(),
});

/**
 * Profile config -> the real proxy URL used to open the route.
 *
 * `proxy` (a direct URL, the old way) still works, so profiles that already exist need no changes. `proxyId`
 * is looked up in the store. If the lookup fails it throws right away and does NOT quietly open the profile without a proxy: a profile
 * configured to go through a proxy but opened with the real IP is exactly what this tool exists to avoid.
 */
export function resolveProxy(conf) {
  if (conf.proxy) return conf.proxy;
  if (!conf.proxyId) return null;
  try {
    return proxyStore.urlOf(conf.proxyId);
  } catch (e) {
    throw new Error(`Profile points at proxy "${conf.proxyId}" but the proxy store no longer has it — fix the profile or recreate that proxy`);
  }
}

// A seed fixed by the profile name so the fingerprint does not change between launches.
export const seedOf = (name) => {
  let h = 2166136261;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) % 2147483647;
};

export const freePort = () =>
  new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });

// Flags per the fingerprint-chromium README.
//
// `fpSeed` and `fpPlatform` let you change the device identity WITHOUT renaming the profile.
// By default the seed is derived from the name, so two profiles with the same name on two machines get the same fingerprint:
// handy for comparing, but nobody wants to rename a folder just to ask for a different device.
//
// The other fp* options pin what the seed would otherwise pick; each switch was measured to change what the page sees
// on 148 (docs/engineering-notes.md). Memory and the GPU vendor have no switch: the seed picks them.
export const fpFlags = (defaultPlatform) => (name, { timezone, fpPlatform, fpSeed, fpPlatformVersion, fpCpuCores, fpBrand, fpKeepReal } = {}) => [
  `--fingerprint=${fpSeed ?? seedOf(name)}`,
  `--fingerprint-platform=${fpPlatform ?? defaultPlatform}`,
  ...(fpPlatformVersion ? [`--fingerprint-platform-version=${fpPlatformVersion}`] : []),
  ...(fpCpuCores ? [`--fingerprint-hardware-concurrency=${fpCpuCores}`] : []),
  `--fingerprint-brand=${fpBrand ?? 'Chrome'}`,
  // Canvas spoofing makes measureText() return a width of about 0 (measured on 148), a value no real browser gives and
  // one that breaks canvas text layout; no switch turns off only the text part. See docs/engineering-notes.md.
  `--disable-spoofing=${['canvas', ...(fpKeepReal ?? [])].join(',')}`,
  ...(timezone ? [`--timezone=${timezone}`] : []),
];

/** The fingerprint-chromium platform name of an OS (process.platform value). */
export const hostPlatform = (platform) => ({ darwin: 'macos', win32: 'windows' })[platform] ?? 'linux';

/** The operating system the site sees. Exactly the set that fingerprint-chromium accepts. */
export const FP_PLATFORMS = EXTERNAL_PLATFORMS;
// Brands the engine reports consistently. It also takes Opera and Vivaldi, but then only drops its name from the client
// hints with no "OPR/" in the UA, and "Chromium" turns the UA into "chromium/chromium" (measured on 148).
export const FP_BRANDS = ['Chrome', 'Edge'];
// Signals that can be left at the machine's real value (--disable-spoofing). Canvas is always real; font and
// clientrects changed nothing that was measured, so they are not offered.
export const FP_KEEP_REAL = ['audio', 'gpu'];
const FP_FIELDS = ['fpSeed', 'fpPlatformVersion', 'fpCpuCores', 'fpBrand', 'fpKeepReal'];
// Device settings an external engine can receive through a placeholder (fieldsOf), and the two it never can.
const DEVICE_FIELDS = ['fpSeed', 'fpPlatform', 'fpPlatformVersion', 'fpCpuCores', 'fpBrand', 'fpKeepReal'];

// OS versions each OS reports in the client-hint platformVersion AND that Chrome 148 runs on (macOS 12+, Windows 10+).
// macOS went from 15 to 26; Windows reports "<major>.0.0" (1-10 for Windows 10, 13 and up for Windows 11); Linux
// reports the kernel version.
const OS_VERSION_OK = {
  macos: (maj) => (maj >= 12 && maj <= 15) || (maj >= 26 && maj <= 30),
  windows: (maj, min, patch) => ((maj >= 1 && maj <= 10) || (maj >= 13 && maj <= 25)) && !min && !patch,
  linux: (maj) => maj >= 3 && maj <= 7,
};

/**
 * Settings that would give the profile away. `errors` describe a device that cannot exist (refused on save and at
 * launch); `warnings` work but are easy to spot, so the UI shows them. Each has a `code` and an English `message`.
 * `host` is this machine's fingerprint-chromium platform; an unset fpPlatform means the host's.
 */
export function fpCheck(conf, { host = hostPlatform(process.platform) } = {}) {
  const errors = [];
  const warnings = [];
  const os = conf.fpPlatform ?? host;
  // The errors below were measured on fingerprint-chromium; they say nothing about an engine the user brought.
  const managed = engineIdOf(conf) === FP_ENGINE;
  if (managed && conf.fpKeepReal?.includes('gpu') && os !== host) {
    errors.push({ code: 'real_gpu_other_os', message: `Keeping the real GPU shows this ${host} machine's GPU under a ${os} User-Agent; drop "gpu" from fpKeepReal or use fpPlatform ${host}` });
  }
  if (managed && conf.fpPlatformVersion) {
    const [maj, min, patch] = conf.fpPlatformVersion.split('.').map(Number);
    if (!OS_VERSION_OK[os](maj, min, patch)) {
      errors.push({ code: 'os_version_mismatch', message: `fpPlatformVersion "${conf.fpPlatformVersion}" is not a version ${os} reports (e.g. ${{ macos: '15.2.0', windows: '19.0.0', linux: '6.8.0' }[os]})` });
    }
  }
  if (conf.fpPlatform && conf.fpPlatform !== host) {
    warnings.push({ code: 'platform_not_host', message: `The site is told ${conf.fpPlatform}, but the fonts, keyboard layout and GPU features stay this ${host} machine's` });
  }
  if (conf.proxy || conf.proxyId) {
    if (conf.timezone && conf.timezone !== 'auto') {
      warnings.push({ code: 'timezone_not_auto', message: 'A fixed timezone behind a proxy disagrees with the exit IP if the proxy changes country; "auto" follows it' });
    }
    if (conf.locale && conf.locale !== 'auto') {
      warnings.push({ code: 'locale_not_auto', message: 'A fixed language behind a proxy disagrees with the exit IP if the proxy changes country; "auto" follows it' });
    }
  }
  return { errors, warnings };
}

/** Throws the first contradiction fpCheck finds, so no path can save or launch one. */
export function assertConsistent(conf, opts) {
  const [first] = fpCheck(conf, opts).errors;
  if (first) throw Object.assign(new Error(first.message), { code: first.code });
}

/**
 * The configuration with a brand-new device: a new seed and none of the fp* overrides. The OS (`fpPlatform`) stays,
 * as do the proxy, timezone and language, which follow the network rather than the device.
 *
 * The new seed lands in another group of seed mod 3: on 148 the seed picks deviceMemory by it, and Fingerprint.com's
 * visitor ID followed exactly that, so a seed in the same group would come back as the same visitor.
 */
export function freshFingerprint(conf, name, { rand = () => randomInt(0, 2147483647) } = {}) {
  const old = conf.fpSeed ?? seedOf(name);
  let seed = rand();
  if (seed % 3 === old % 3) seed = seed + 1 > 2147483646 ? seed - 2 : seed + 1;
  const next = Object.fromEntries(Object.entries(conf).filter(([k]) => !FP_FIELDS.includes(k)));
  return { ...next, fpSeed: seed };
}

// The engine Outis manages and the default for every profile: fingerprint-chromium. Stock Chrome is not offered, because it shows the real device to
// every site. A getter, not a fixed path: the app downloads the engine into <data>/engines/ in the background after
// start-up (engines.mjs), and profiles opened after that must pick it up without a restart. FP_CHROMIUM_BIN still wins.
export const ENGINE = {
  id: FP_ENGINE,
  external: false,
  get bin() {
    return process.env.FP_CHROMIUM_BIN ?? installedBin(DATA_ROOT) ?? join(DATA_ROOT, 'engines', FP_ENGINE, 'not-installed');
  },
  // Defaults to the real OS: announcing macOS from a Linux box contradicts its fonts, GPU and keyboard.
  flags: fpFlags(hostPlatform(process.platform)),
};

// A profile's id becomes a folder name, a forwarder id and a command-line argument, so it must start with a letter/digit
// (which blocks "." and ".."). It never changes: the fingerprint seed, the logins and the bindings all hang off it.
export const isValidName = (name) => typeof name === 'string' && /^[A-Za-z0-9][\w.-]{0,63}$/.test(name);

/**
 * The name people see (`name` in profiles.json), free text unlike the id: spaces, accents and emoji are fine. Returns it
 * cleaned, or null when it cannot be a name. Control characters and line breaks would forge lines in the text the MCP
 * tools give a model, and bidi controls disguise one name as another.
 */
export function cleanName(name) {
  if (typeof name !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(name)) return null;
  const s = name.normalize('NFC').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}\p{S}]/u.test(visible(s)) && [...s].length <= 64 ? s : null;
}

/**
 * A name as a person reads it. Zero-width characters and fillers draw nothing, and the blank braille cell (U+2800) looks
 * like a space. They may stay in a name (emoji are joined with one), but must not be all there is to it, nor all that
 * tells two names apart.
 */
export const visible = (s) => s.replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/[\s\u2800]+/g, ' ').trim();

/** Names and ids compare without case: macOS and Windows folders do, and so does a person reading a list. */
export const sameName = (a, b) => {
  const key = (s) => visible(s).normalize('NFC').toLowerCase();
  return key(a) === key(b);
};

// Windows opens a device, not a folder, under these names, with or without an extension. It also drops a trailing dot,
// so "Inc." and "Inc" would share one folder.
const isDeviceName = (s) => /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s);
const isSafeFolder = (s) => !isDeviceName(s) && !s.endsWith('.');

/** The id of a new profile: the name itself when it can be one, else a folder-safe form of it that is not in `taken`. */
export function idFromName(name, taken) {
  if (isValidName(name) && isSafeFolder(name)) return name;
  const slug = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u0111\u0110]/g, 'd') // the Vietnamese d with stroke has no decomposition
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
  // "tmp-" belongs to temporary profiles (temp.mjs).
  const base = !slug ? 'profile' : slug.startsWith('tmp-') || isDeviceName(slug) ? `profile-${slug}` : slug;
  let id = base;
  for (let i = 2; taken.some((x) => sameName(x, id)); i++) id = `${base}-${i}`;
  return id;
}

/**
 * The engine a profile runs. Missing means fingerprint-chromium, and so does "chrome": profiles.json files from the
 * stock-Chrome days carry it, and those profiles have opened with fingerprint-chromium ever since.
 */
export const engineIdOf = (conf) => {
  const e = conf?.engine;
  return e == null || e === 'chrome' || e === FP_ENGINE ? FP_ENGINE : e;
};
export const engineOf = (name) => engineIdOf(confOf(name));

/**
 * External engines the user registered (src/engine/external.mjs). It knows which profiles use each engine and which
 * settings and platforms they rely on, so an engine in use cannot be removed or have those taken away.
 */
export const engineUsage = (readAll) => ({
  usersOf: (id) =>
    Object.entries(readAll())
      .filter(([, c]) => engineIdOf(c) === id)
      .map(([name]) => name)
      .sort(),
  needs: (id, record = null) => {
    const fields = new Set();
    const platforms = new Set();
    // A profile with no fpPlatform announces the engine's default one: an edit must not move it to another OS silently.
    const fallback = record && fieldsOf(record).includes('fpPlatform') ? externalDefaultPlatform(record) : null;
    for (const c of Object.values(readAll())) {
      if (engineIdOf(c) !== id) continue;
      for (const f of DEVICE_FIELDS) if (c[f] != null) fields.add(f);
      if (c.fpPlatform) platforms.add(c.fpPlatform);
      else if (fallback) platforms.add(fallback);
    }
    return { fields, platforms };
  },
});
export const engineStore = createEngineStore(DATA_ROOT, engineUsage(readAllConf));

/** The platform an external profile announces when it sets none: the host's if the engine offers it, else its first. */
export const externalDefaultPlatform = (record, host = hostPlatform(process.platform)) =>
  record.platforms.includes(host) ? host : record.platforms[0];

/** The launcher's view of a registered external engine: its binary, and its args with the profile's values filled. */
export const externalEngine = (id, record) => ({
  id,
  label: record.label,
  external: true,
  bin: record.bin,
  flags: (name, { timezone, locale, fpPlatform, fpSeed, fpPlatformVersion, fpCpuCores } = {}) =>
    engineArgs(record.args, {
      seed: fpSeed ?? seedOf(name),
      platform: fpPlatform ?? externalDefaultPlatform(record),
      platformVersion: fpPlatformVersion,
      cpuCores: fpCpuCores,
      timezone,
      locale,
    }),
});

/** The engine to launch a profile with. An external id that is no longer registered stops the launch, never falls back. */
export function engineFor(conf, { engines = engineStore } = {}) {
  const id = engineIdOf(conf);
  if (id === FP_ENGINE) return ENGINE;
  const record = engines.record(id);
  if (!record) {
    throw new Error(`This profile uses engine "${id}", which is not registered any more; register it again (Engines) or create a new profile`);
  }
  return externalEngine(id, record);
}

// Profiles live in profiles/<engine>/<name>: profiles/fingerprint-chromium/<name> for the managed engine. A folder directly
// under profiles/ was written by stock Chrome when Outis still offered it: a newer Chrome whose cookies are sealed by another
// key, which fingerprint-chromium must not open, so it is left alone and no longer listed.
export const PROFILES_ROOT = (engine = FP_ENGINE) => join(DATA_ROOT, 'profiles', engine);
export const profileDir = (name, engine = engineOf(name)) => join(PROFILES_ROOT(engine), name);

// Validate a profile config; returns a copy holding only the valid fields. strict: error out when there are unknown fields.
export function normalizeConf(input, { strict = true, engines = engineStore } = {}) {
  const { name, engine, proxy, proxyId, timezone, locale, compress, reopenLast, headless, fpPlatform, fpSeed, fpPlatformVersion, fpCpuCores, fpBrand, fpKeepReal, credentials, ...rest } = input ?? {};
  if (strict && Object.keys(rest).length) throw new Error(`Unsupported fields: ${Object.keys(rest).join(', ')}`);
  const out = {};
  if (name != null) {
    const clean = cleanName(name);
    if (clean) out.name = clean;
    // Read back leniently: a name edited by hand into something odd must not stop the profile from opening.
    else if (strict) throw new Error('name must be 1 to 64 characters on one line, with at least one letter, digit or symbol');
  }
  if (proxy != null) {
    if (typeof proxy !== 'string' || !/^(socks5h?|http):\/\/[^\s/]+:\d{1,5}\/?$/.test(proxy)) {
      throw new Error('proxy must look like socks5://[user:pass@]host:port or http://[user:pass@]host:port');
    }
    out.proxy = proxy;
  }
  if (proxyId != null) {
    // `null` means delete, so we only get here when the caller really set a name. The shape of the name is checked
    // here; whether the name exists in the store is checked at launch time, because the store can change after saving.
    if (!isValidProxyId(proxyId)) throw new Error(`Invalid proxy name: "${proxyId}"`);
    if (proxy != null) throw new Error('Set only one of "proxy" (a direct URL) or "proxyId" (a name in the proxy store)');
    out.proxyId = proxyId;
  }
  if (timezone != null) {
    if (timezone !== 'auto') {
      try {
        if (typeof timezone !== 'string' || !/^[A-Za-z0-9_+\-/]+$/.test(timezone)) throw 0;
        new Intl.DateTimeFormat('en', { timeZone: timezone });
      } catch {
        throw new Error(`invalid timezone: "${timezone}" (use an IANA name or "auto")`);
      }
    }
    out.timezone = timezone;
  }
  if (locale != null) {
    if (locale !== 'auto' && (typeof locale !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale))) {
      throw new Error(`invalid locale: "${locale}" (for example "vi-VN" or "auto")`);
    }
    out.locale = locale;
  }
  if (fpPlatform != null) {
    if (!FP_PLATFORMS.includes(fpPlatform)) {
      throw new Error(`fpPlatform must be one of: ${FP_PLATFORMS.join(', ')}`);
    }
    out.fpPlatform = fpPlatform;
  }
  if (fpSeed != null) {
    // Same range as seedOf() so the two paths produce the same kind of value; the engine takes an integer.
    const n = Number(fpSeed);
    if (!Number.isInteger(n) || n < 0 || n > 2147483646) {
      throw new Error('fpSeed must be an integer in 0–2147483646');
    }
    out.fpSeed = n;
  }
  if (fpPlatformVersion != null) {
    // The OS version in the client hints, e.g. "15.2.0" for macOS or "19.0.0" for Windows 11. The UA string keeps
    // its frozen "10_15_7" / "10.0" as real Chrome does.
    if (typeof fpPlatformVersion !== 'string' || !/^\d{1,2}(\.\d{1,3}){0,2}$/.test(fpPlatformVersion)) {
      throw new Error('fpPlatformVersion must look like "15.2.0" (one to three numbers)');
    }
    out.fpPlatformVersion = fpPlatformVersion;
  }
  if (fpCpuCores != null) {
    const n = Number(fpCpuCores);
    if (!Number.isInteger(n) || n < 1 || n > 128) throw new Error('fpCpuCores must be an integer in 1–128');
    out.fpCpuCores = n;
  }
  if (fpBrand != null) {
    if (!FP_BRANDS.includes(fpBrand)) throw new Error(`fpBrand must be one of: ${FP_BRANDS.join(', ')}`);
    out.fpBrand = fpBrand;
  }
  if (fpKeepReal != null) {
    if (!Array.isArray(fpKeepReal) || fpKeepReal.some((x) => !FP_KEEP_REAL.includes(x)) || new Set(fpKeepReal).size !== fpKeepReal.length) {
      throw new Error(`fpKeepReal must be a list of distinct values from: ${FP_KEEP_REAL.join(', ')}`);
    }
    if (fpKeepReal.length) out.fpKeepReal = [...fpKeepReal];
  }
  if (compress != null) {
    if (typeof compress !== 'boolean') throw new Error('compress must be true or false');
    out.compress = compress;
  }
  if (reopenLast != null) {
    // Reopen the last web page when opening the profile (see lasturl.mjs). Unset = on.
    if (typeof reopenLast !== 'boolean') throw new Error('reopenLast must be true or false');
    out.reopenLast = reopenLast;
  }
  if (headless != null) {
    // Run with no window (see headless.mjs for what that changes and how it is hidden from the site). Unset = a window.
    if (typeof headless !== 'boolean') throw new Error('headless must be true or false');
    out.headless = headless;
  }
  if (credentials != null) {
    // Credential assignment: { "<service>": "<credentialId>" }. Mapped by service, so each profile has at most
    // ONE credential per service, and `{{cred.facebook.password}}` always points at exactly one
    // account. One credential can be assigned to many profiles. Whether the credential really exists and belongs to the right service
    // is checked by the Local API at save time, because the launcher knows nothing about the store.
    if (typeof credentials !== 'object' || Array.isArray(credentials)) {
      throw new Error('credentials must be an object { "<service>": "<credentialId>" }');
    }
    const map = {};
    for (const [svc, id] of Object.entries(credentials)) {
      if (!isValidService(svc)) throw new Error(`Invalid service name in credentials: "${svc}"`);
      if (!isValidCredentialId(id)) throw new Error(`Invalid credential name for "${svc}": "${id}"`);
      map[svc] = id;
    }
    if (Object.keys(map).length) out.credentials = map;
  }
  return withEngine(out, engine, { strict, engines });
}

/**
 * Adds the engine to a normalized config and drops (lenient) or refuses (strict) the settings it cannot receive. The
 * managed engine is the default and is not written, so profiles.json stays as it was for everyone who never picks one.
 */
function withEngine(out, engine, { strict, engines }) {
  if (engine == null) return out;
  if (typeof engine !== 'string') throw new Error('engine must be the id of a registered engine, or "fingerprint-chromium"');
  if (engine === FP_ENGINE) return out;
  const record = engine === 'chrome' ? null : engines.record(engine);
  if (!record) {
    if (strict) throw new Error(`No engine "${engine}"; register it first (GET /engines lists the engines)`);
    // Read back leniently: the legacy "chrome" means fingerprint-chromium; any other id is kept so the launch says what is wrong.
    return engine === 'chrome' ? out : { ...out, engine };
  }
  const allowed = fieldsOf(record);
  for (const f of DEVICE_FIELDS) {
    if (out[f] === undefined || allowed.includes(f)) continue;
    if (strict) throw new Error(`${f} is not used by engine "${engine}" (its args have no placeholder for it)`);
    delete out[f];
  }
  if (out.fpPlatform && !record.platforms.includes(out.fpPlatform)) {
    if (strict) throw new Error(`engine "${engine}" only offers ${record.platforms.join(', ')}`);
    delete out.fpPlatform;
  }
  return { engine, ...out };
}
