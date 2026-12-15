// Encrypted credential vault. Full design and reasoning are in docs/credentials.md; this only restates what is
// needed to read the code.
//
// Envelope encryption: each record is encrypted with AES-256-GCM under a DEK (32 random bytes). The DEK is never
// stored in the clear on disk; it is WRAPPED by one or more KEKs, one per source:
//   - `os`       : a KEK the desktop shell takes from the OS keystore (Keychain / Credential Manager /
//                  Secret Service) and sends over stdin. Node never touches the keystore itself.
//   - `env`      : a KEK from the OUTIS_VAULT_KEY variable, for servers without a UI.
//   - `file`     : a random KEK in the `.vault-key` file next to the vault (mode 600). Used only when there is no
//                  os/env and the user chose not to set a vault password: convenient, but anyone who can copy the whole
//                  data directory can open the vault.
//   - `password` : a KEK derived from the vault password with scrypt.
// It opens with ANY wrap layer. "Convenient" = has an os/env/file layer (opens itself when the server starts); "high
// security" = only the password layer remains, and the vault locks itself after N idle minutes. The vault password is OPTIONAL.
//
// Metadata (service, origins) is in plain text so it can be listed, but it goes into the record's AAD:
// anyone who edits `origins` on disk to evil.com makes the record undecryptable, instead of silently
// allowing the password to be typed into evil.com.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTotp, totp, TotpError } from './totp.mjs';

export class VaultError extends Error {
  constructor(message, code = 'invalid', details) {
    super(message);
    this.code = code;
    if (details) this.details = details;
  }
}

/** Same naming rule as profiles and proxies. */
export const isValidCredentialId = (s) =>
  typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(s) && !s.includes('..');

/** Service name: lowercase, used in `{{cred.<service>.password}}`, so no dots. */
export const isValidService = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(s);

/** Built-in fields of every credential. Besides these, each credential can have arbitrary fields (`fields`). */
export const FIELDS = ['username', 'password', 'totp'];

/**
 * Arbitrary field name, e.g. `api_key`, `client_secret`. Used in `{{cred.<service>.<name>}}`, so
 * no dots or whitespace, and it must not collide with the three built-in fields.
 */
export const isValidFieldName = (s) =>
  typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(s) && !FIELDS.includes(s.toLowerCase());

/**
 * Default domains for a few common services, so the form does not make users invent them. Only a
 * hint at creation time: the record stores the real list, which is editable.
 */
export const KNOWN_SERVICES = {
  facebook: ['facebook.com'],
  instagram: ['instagram.com'],
  google: ['google.com'],
  tiktok: ['tiktok.com'],
  x: ['x.com', 'twitter.com'],
  threads: ['threads.net', 'threads.com'],
  linkedin: ['linkedin.com'],
  shopee: ['shopee.vn'],
  zalo: ['zalo.me'],
  telegram: ['telegram.org'],
  discord: ['discord.com'],
  reddit: ['reddit.com'],
  youtube: ['youtube.com', 'google.com'],
};

/**
 * One `origins` entry:
 *   - a bare domain ("facebook.com"): https only, matches itself and every subdomain, with a dot
 *     boundary (`facebook.com.evil.com` does not match);
 *   - a full origin ("http://127.0.0.1:4321"): matches exactly that origin. Used for test pages on this machine.
 */
export function normalizeOrigin(entry) {
  const s = String(entry ?? '').trim().toLowerCase();
  if (s.includes('://')) {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (!['http:', 'https:'].includes(u.protocol) || u.pathname !== '/' || u.search || u.hash || u.username) return null;
    return u.origin;
  }
  const host = s.replace(/^\*\./, '').replace(/\.$/, '');
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host)) return null;
  return host;
}

export function originAllowed(origins, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return origins.some((o) =>
    o.includes('://') ? u.origin === o : u.protocol === 'https:' && (u.hostname === o || u.hostname.endsWith(`.${o}`)),
  );
}

const DEFAULT_SCRYPT = { N: 2 ** 17, r: 8, p: 1 };
const b64 = (b) => Buffer.from(b).toString('base64');
const unb64 = (s) => Buffer.from(String(s), 'base64');

function seal(key, plain, aad) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv: b64(iv), ct: b64(ct), tag: b64(c.getAuthTag()) };
}

function open(key, box, aad) {
  const d = createDecipheriv('aes-256-gcm', key, unb64(box.iv));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(unb64(box.tag));
  return Buffer.concat([d.update(unb64(box.ct)), d.final()]);
}

const kdf = (password, salt, { N, r, p }) =>
  scryptSync(String(password).normalize('NFC'), salt, 32, { N, r, p, maxmem: 256 * N * r * p + 1024 * 1024 });

/** A KEK from a 64-character hex string or base64 of 32 bytes. null if it is neither. */
export function parseKek(s) {
  if (Buffer.isBuffer(s)) return s.length === 32 ? s : null;
  const t = String(s ?? '').trim();
  if (/^[0-9a-f]{64}$/i.test(t)) return Buffer.from(t, 'hex');
  const b = Buffer.from(t, 'base64');
  return b.length === 32 ? b : null;
}

const DEK_AAD = 'sb-vault-dek-v1';

/**
 * Fallback key kept in a file, for machines without a keystore whose user does not want a vault password.
 * `load` returns null when there is no file yet; `ensure` creates it if missing.
 */
export function fileKeyAt(path) {
  return {
    path,
    load() {
      if (!existsSync(path)) return null;
      return parseKek(readFileSync(path, 'utf8'));
    },
    ensure() {
      const loaded = this.load();
      if (loaded) return loaded;
      const k = randomBytes(32);
      writeFileSync(`${path}.tmp`, k.toString('hex') + '\n', { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
      return k;
    },
    remove() {
      rmSync(path, { force: true });
    },
  };
}
const recAad = (id, service, origins) => JSON.stringify(['sb-cred-v1', id, service, origins]);

/**
 * @param {string} root data directory (DATA_ROOT)
 * @param {object} [o]
 * @param {(id:string)=>string[]} [o.usersOf] which profiles have this credential assigned
 * @param {{N:number,r:number,p:number}} [o.scrypt] scrypt parameters; tests lower them for speed
 * @param {()=>number} [o.now]
 * @param {ReturnType<typeof fileKeyAt>|null} [o.fileKey] fallback key in a file; null = not used
 */
export function createVault(root, { usersOf = () => [], scrypt = DEFAULT_SCRYPT, now = Date.now, onLock = () => {}, fileKey = null } = {}) {
  const file = join(root, 'credentials.json');
  let dek = null; // only in RAM while the vault is open
  let lockTimer = null;
  let unlockedBy = null;

  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  const write = (doc) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const need = () => {
    const doc = read();
    if (!doc) throw new VaultError('The credential vault has not been set up', 'vault_uninitialized');
    return doc;
  };
  const needOpen = () => {
    const doc = need();
    if (!dek) throw new VaultError('The credential vault is locked — unlock it first', 'vault_locked');
    touch(doc);
    return doc;
  };

  const AUTO = ['os', 'env', 'file'];
  const hasAuto = (doc) => AUTO.some((k) => doc.wraps[k]);
  const modeOf = (doc) => (hasAuto(doc) ? 'convenient' : 'secure');

  /**
   * Add the automatic wrap layer: os/env if available, otherwise the file key. Returns false if there is no source at all.
   */
  function addAutoWraps(doc, key, { osKek = null, envKek = null } = {}) {
    if (osKek) doc.wraps.os = seal(osKek, key, DEK_AAD);
    if (envKek) doc.wraps.env = seal(envKek, key, DEK_AAD);
    if (!osKek && !envKek) {
      if (!fileKey) return false;
      doc.wraps.file = seal(fileKey.ensure(), key, DEK_AAD);
    }
    return true;
  }

  // High-security mode: locks itself after N minutes of NO use. Each use of the vault restarts the count.
  function touch(doc = read()) {
    if (lockTimer) clearTimeout(lockTimer);
    lockTimer = null;
    if (!dek || !doc || modeOf(doc) !== 'secure') return;
    const ms = (doc.autoLockMinutes ?? 15) * 60_000;
    lockTimer = setTimeout(() => api.lock('auto'), ms);
    lockTimer.unref?.();
  }

  const wrapPassword = (password, key) => {
    if (typeof password !== 'string' || password.length < 8) throw new VaultError('The vault password must be at least 8 characters');
    const salt = randomBytes(16);
    return { ...seal(kdf(password, salt, scrypt), key, DEK_AAD), salt: b64(salt), ...scrypt };
  };

  /** Try to open the DEK with the sources supplied. Returns the DEK or null. */
  function tryUnwrap(doc, { osKek, envKek, password, useFile = false }) {
    const tries = [];
    if (osKek && doc.wraps.os) tries.push(['os', () => open(osKek, doc.wraps.os, DEK_AAD)]);
    if (envKek && doc.wraps.env) tries.push(['env', () => open(envKek, doc.wraps.env, DEK_AAD)]);
    if (useFile && doc.wraps.file && fileKey) {
      tries.push(['file', () => {
        const k = fileKey.load();
        if (!k) throw new Error('key file is missing');
        return open(k, doc.wraps.file, DEK_AAD);
      }]);
    }
    if (password != null && doc.wraps.password) {
      const w = doc.wraps.password;
      tries.push(['password', () => open(kdf(password, unb64(w.salt), w), w, DEK_AAD)]);
    }
    for (const [by, f] of tries) {
      try {
        return { key: f(), by };
      } catch {}
    }
    return null;
  }

  const decRec = (id, r) => JSON.parse(open(dek, r.enc, recAad(id, r.service, r.origins)).toString('utf8'));
  const encRec = (id, r, payload) => seal(dek, Buffer.from(JSON.stringify(payload)), recAad(id, r.service, r.origins));

  const view = (id, r) => {
    let payload = null;
    try {
      payload = decRec(id, r);
    } catch {}
    return {
      id,
      service: r.service,
      label: r.label ?? '',
      origins: r.origins,
      username: payload?.username ?? '',
      hasPassword: !!payload?.password,
      hasTotp: !!payload?.totp,
      // Arbitrary fields: a secret field has only its name, an ordinary one has its value too (like username).
      fields: (payload?.fields ?? []).map((f) => (f.secret ? { name: f.name, secret: true, hasValue: !!f.value } : { name: f.name, secret: false, value: f.value })),
      note: payload?.note ?? '',
      // A record edited on disk (origins, service) or broken: show it so the user sees it, do not hide it.
      broken: payload === null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      usedBy: usersOf(id),
    };
  };

  function checkOrigins(list, service) {
    const raw = list === undefined || list === null || (Array.isArray(list) && !list.length) ? KNOWN_SERVICES[service] : list;
    if (!Array.isArray(raw) || !raw.length) {
      throw new VaultError(`Service "${service}" has no default domain — enter "origins" (e.g. ["${service}.com"])`);
    }
    const out = [];
    for (const e of raw) {
      const n = normalizeOrigin(e);
      if (!n) throw new VaultError(`Invalid domain in origins: "${e}"`);
      if (!out.includes(n)) out.push(n);
    }
    return out;
  }

  const totpOrThrow = (v) => {
    try {
      return parseTotp(v);
    } catch (e) {
      if (e instanceof TotpError) throw new VaultError(`TOTP: ${e.message}`);
      throw e;
    }
  };

  const nowIso = () => new Date(now()).toISOString();

  /**
   * Normalise `fields` [{ name, value, secret }]. `old` is the stored list: a secret field sent
   * with an empty/missing value and the same name as an old field keeps the old value (the UI never has
   * the secret value to send back). Dropping a field from the array = deleting it.
   */
  function checkFields(list, old = []) {
    if (list === undefined || list === null) return old;
    if (!Array.isArray(list)) throw new VaultError('fields must be an array [{ name, value, secret }]');
    if (list.length > 50) throw new VaultError('At most 50 fields per credential');
    const out = [];
    for (const f of list) {
      const name = String(f?.name ?? '').trim();
      if (!isValidFieldName(name)) {
        throw new VaultError(`Invalid field name: "${name}" — start with a letter, only letters/digits/_/-, and not username/password/totp`);
      }
      if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new VaultError(`Duplicate field name "${name}"`);
      const secret = f.secret !== false;
      let value = f.value === undefined || f.value === null ? '' : String(f.value);
      if (value.length > 8192) throw new VaultError(`Value of field "${name}" is too long (at most 8192 characters)`);
      if (value === '') value = old.find((x) => x.name === name)?.value ?? '';
      out.push({ name, value, secret });
    }
    return out;
  }

  const hasAnyValue = (p) => !!(p.username || p.password || p.totp || p.fields?.some((f) => f.value));
  const EMPTY_MSG = 'At least one value is required: username, password, TOTP or an arbitrary field';

  const api = {
    file,

    status() {
      const doc = read();
      if (!doc) return { state: 'uninitialized', credentials: 0 };
      return {
        state: dek ? 'unlocked' : 'locked',
        mode: modeOf(doc),
        unlockedBy: dek ? unlockedBy : null,
        hasPassword: !!doc.wraps.password,
        wraps: Object.keys(doc.wraps).sort(),
        autoLockMinutes: doc.autoLockMinutes ?? 15,
        credentials: Object.keys(doc.records).length,
      };
    },

    isOpen: () => !!dek,

    /**
     * Create a new vault. The vault password is optional: without one the vault opens itself with os/env, and if neither
     * exists then with the file key (`fileKey`).
     */
    init({ osKek = null, envKek = null, password = null } = {}) {
      if (read()) throw new VaultError('The credential vault already exists', 'vault_exists');
      const key = randomBytes(32);
      const doc = { format: 'sb-vault', version: 1, wraps: {}, autoLockMinutes: 15, records: {} };
      // With a password and no os/env, do NOT add a file key automatically: the user chose to open with a password.
      if (osKek || envKek || password == null) {
        if (!addAutoWraps(doc, key, { osKek, envKek })) {
          throw new VaultError('No key source: run in the desktop app, set OUTIS_VAULT_KEY, or set a vault password', 'no_key_source');
        }
      }
      if (password != null) doc.wraps.password = wrapPassword(password, key);
      write(doc);
      dek = key;
      unlockedBy = osKek ? 'os' : envKek ? 'env' : doc.wraps.file ? 'file' : 'password';
      touch();
      return api.status();
    },

    /**
     * With `password`, only the password is tried. Without it, the automatic keys (os/env/file) are tried — but
     * only when the vault has NO password: a user who set a password and pressed "Lock now" wants to have to type it
     * again to reopen, and anyone holding the API token must not be able to open it for them.
     */
    unlock(src = {}) {
      const doc = need();
      if (dek) return api.status();
      const r =
        src.password != null
          ? tryUnwrap(doc, { password: src.password })
          : doc.wraps.password
            ? null
            : tryUnwrap(doc, { osKek: src.osKek, envKek: src.envKek, useFile: true });
      if (!r) {
        throw new VaultError(
          src.password != null ? 'Wrong vault password' : doc.wraps.password ? 'Enter the vault password to unlock' : 'Could not open the vault with this key',
          'unlock_failed',
        );
      }
      dek = r.key;
      unlockedBy = r.by;
      touch(doc);
      return api.status();
    },

    /**
     * Open automatically when the server starts: if a vault exists, try os/env/file. If there is no vault but there is os/env, create one right away;
     * with only a file key, do not, so the user chooses whether to set a password.
     */
    autoUnlock({ osKek = null, envKek = null } = {}) {
      const doc = read();
      if (!doc) return osKek || envKek ? api.init({ osKek, envKek }) : api.status();
      if (!dek) {
        const r = tryUnwrap(doc, { osKek, envKek, useFile: true });
        if (r) {
          dek = r.key;
          unlockedBy = r.by;
          touch(doc);
        }
      }
      return api.status();
    },

    lock(reason = 'manual') {
      if (lockTimer) clearTimeout(lockTimer);
      lockTimer = null;
      const was = !!dek;
      dek = null;
      unlockedBy = null;
      if (was) onLock(reason);
      return api.status();
    },

    verifyPassword(password) {
      const doc = need();
      if (!doc.wraps.password) return false;
      return !!tryUnwrap(doc, { password });
    },

    /**
     * Set or change the vault password. Changing requires the old password: an open vault is not enough, because anyone holding the
     * API token can call this endpoint while the vault is open.
     */
    setPassword({ password, current = null }) {
      const doc = needOpen();
      if (doc.wraps.password && !tryUnwrap(doc, { password: current ?? '' })) {
        throw new VaultError('The current vault password is incorrect', 'unlock_failed');
      }
      doc.wraps.password = wrapPassword(password, dek);
      write(doc);
      return api.status();
    },

    /**
     * Turn off the vault password. In high-security mode (only the password layer) it switches to convenient
     * first — adding an os/env layer, or a file key if there is none — so the way to open the vault is not lost.
     */
    removePassword({ current, osKek = null, envKek = null } = {}) {
      const doc = needOpen();
      if (!doc.wraps.password) return api.status();
      if (!tryUnwrap(doc, { password: current ?? '' })) throw new VaultError('The current vault password is incorrect', 'unlock_failed');
      if (!hasAuto(doc) && !addAutoWraps(doc, dek, { osKek, envKek })) {
        throw new VaultError('No automatic key is available to replace the vault password: removing the password would lock the vault for good', 'would_lock_out');
      }
      delete doc.wraps.password;
      write(doc);
      touch(doc);
      return api.status();
    },

    /**
     * 'secure': remove the os/env/file layers, leaving only the vault password. 'convenient': add layers using the
     * automatic keys available (os supplied by the desktop shell, env from OUTIS_VAULT_KEY), or the file key if there are none.
     */
    setMode(mode, { password = null, osKek = null, envKek = null } = {}) {
      const doc = needOpen();
      if (mode === 'secure') {
        if (!doc.wraps.password) {
          if (password == null) throw new VaultError('High-security mode needs the vault password', 'password_required');
          doc.wraps.password = wrapPassword(password, dek);
        } else if (!tryUnwrap(doc, { password: password ?? '' })) {
          throw new VaultError('The vault password is incorrect', 'unlock_failed');
        }
        for (const k of AUTO) delete doc.wraps[k];
        // Once the file layer is removed the key file is useless; leaving it would only give a thief one more thing to pick up.
        fileKey?.remove();
      } else if (mode === 'convenient') {
        if (!addAutoWraps(doc, dek, { osKek, envKek })) {
          throw new VaultError('No automatic key is available: convenient mode needs the desktop app (the OS keystore) or OUTIS_VAULT_KEY', 'no_key_source');
        }
      } else {
        throw new VaultError('mode must be "secure" or "convenient"');
      }
      write(doc);
      touch(doc);
      return api.status();
    },

    setAutoLock(minutes) {
      const doc = needOpen();
      const m = Number(minutes);
      if (!(Number.isInteger(m) && m >= 1 && m <= 1440)) throw new VaultError('autoLockMinutes must be between 1 and 1440');
      doc.autoLockMinutes = m;
      write(doc);
      touch(doc);
      return api.status();
    },

    // --- credential -------------------------------------------------------------------------

    list() {
      const doc = needOpen();
      return Object.keys(doc.records).sort().map((id) => view(id, doc.records[id]));
    },

    has(id) {
      return !!read()?.records?.[id];
    },

    /** Metadata that does not need the vault open: the service of a credential (to check profile assignment while locked). */
    serviceOf(id) {
      return read()?.records?.[id]?.service ?? null;
    },

    get(id) {
      const doc = needOpen();
      if (!doc.records[id]) throw new VaultError(`No credential "${id}"`, 'not_found');
      return view(id, doc.records[id]);
    },

    create(body = {}) {
      const doc = needOpen();
      const { id, service, label = '', origins, username = '', password = '', totp: t = null, note = '', fields } = body;
      if (!isValidCredentialId(id)) throw new VaultError(`Invalid credential name: "${id}"`);
      if (doc.records[id]) throw new VaultError(`Credential "${id}" already exists`, 'exists');
      if (!isValidService(service)) throw new VaultError('service must be lowercase letters/digits/_/-, e.g. "facebook"');
      const r = { service, label: String(label), origins: checkOrigins(origins, service), createdAt: nowIso(), updatedAt: nowIso() };
      const payload = {
        username: String(username ?? ''),
        password: String(password ?? ''),
        totp: t ? totpOrThrow(t) : null,
        fields: checkFields(fields ?? []),
        note: String(note ?? ''),
      };
      if (!hasAnyValue(payload)) throw new VaultError(EMPTY_MSG);
      r.enc = encRec(id, r, payload);
      doc.records[id] = r;
      write(doc);
      return view(id, r);
    },

    /**
     * Edit. `password`/`totp` empty or not sent = keep as is (the UI never has the old
     * value to send back); `null` = delete. Changing service/origins re-encrypts because they are in the AAD.
     */
    update(id, patch = {}) {
      const doc = needOpen();
      const r = doc.records[id];
      if (!r) throw new VaultError(`No credential "${id}"`, 'not_found');
      let payload;
      try {
        payload = decRec(id, r);
      } catch {
        throw new VaultError(`Credential "${id}" cannot be decrypted (the file was edited or is corrupt); delete it and create it again`, 'broken');
      }
      const next = { ...r };
      if (patch.service !== undefined) {
        if (!isValidService(patch.service)) throw new VaultError('invalid service');
        if (patch.service !== r.service && usersOf(id).length) {
          throw new VaultError(`Changing the service while profiles are assigned (${usersOf(id).join(', ')}) would leave assignments in the wrong place — unassign them first`, 'in_use');
        }
        next.service = patch.service;
      }
      if (patch.origins !== undefined) next.origins = checkOrigins(patch.origins, next.service);
      if (patch.label !== undefined) next.label = String(patch.label);
      if (patch.username !== undefined && patch.username !== null) payload.username = String(patch.username);
      if (patch.password === null) payload.password = '';
      else if (typeof patch.password === 'string' && patch.password !== '') payload.password = patch.password;
      if (patch.totp === null) payload.totp = null;
      else if (patch.totp !== undefined && patch.totp !== '') payload.totp = totpOrThrow(patch.totp);
      if (patch.note !== undefined && patch.note !== null) payload.note = String(patch.note);
      payload.fields = checkFields(patch.fields, payload.fields ?? []);
      if (!hasAnyValue(payload)) throw new VaultError(EMPTY_MSG);
      next.updatedAt = nowIso();
      next.enc = encRec(id, next, payload);
      doc.records[id] = next;
      write(doc);
      return view(id, next);
    },

    remove(id) {
      const doc = need();
      if (!doc.records[id]) throw new VaultError(`No credential "${id}"`, 'not_found');
      const users = usersOf(id);
      if (users.length) {
        throw new VaultError(`Credential "${id}" is still assigned to ${users.length} profile(s): ${users.join(', ')}`, 'in_use', { usedBy: users });
      }
      delete doc.records[id];
      write(doc);
    },

    /**
     * The real value of a field. ONLY for use inside this process: typed into a page, or the Reveal button after
     * re-authentication. Never hand it straight to an endpoint that needs only a token.
     */
    secret(id, field) {
      return api.fieldOf(id, field).value;
    },

    /**
     * { value, secret } of a field: built-in (username/password/totp) or arbitrary.
     * `secret` false means the value is shown in the UI anyway (username, ordinary fields), so it
     * does not need masking in workflow results.
     */
    fieldOf(id, field) {
      const doc = needOpen();
      const r = doc.records[id];
      if (!r) throw new VaultError(`No credential "${id}"`, 'not_found');
      let p;
      try {
        p = decRec(id, r);
      } catch {
        throw new VaultError(`Credential "${id}" cannot be decrypted (the file was edited or is corrupt)`, 'broken');
      }
      if (field === 'totp') {
        if (!p.totp) throw new VaultError(`Credential "${id}" has no TOTP`, 'no_totp');
        return { value: p.totp, secret: true };
      }
      if (FIELDS.includes(field)) {
        if (!p[field]) throw new VaultError(`Credential "${id}" has no ${field}`, `no_${field}`);
        return { value: p[field], secret: field !== 'username' };
      }
      const f = (p.fields ?? []).find((x) => x.name === field);
      if (!f) {
        const fields = [...FIELDS, ...(p.fields ?? []).map((x) => x.name)];
        throw new VaultError(`Credential "${id}" has no field "${field}"; it has: ${fields.join(', ')}`, 'no_field');
      }
      if (!f.value) throw new VaultError(`Field "${field}" of "${id}" is empty`, 'no_field');
      return { value: f.value, secret: f.secret };
    },

    originsOf(id) {
      const r = needOpen().records[id];
      if (!r) throw new VaultError(`No credential "${id}"`, 'not_found');
      return r.origins;
    },

    /** The current TOTP code. The code is derived, lives for one period, so it may be shown; the secret may not. */
    totpNow(id) {
      const { code, remaining, period, counter } = totp(api.secret(id, 'totp'), now());
      return { code, remaining, period, counter };
    },

    // --- backup / moving machines -------------------------------------------------------------------

    /**
     * Bundle every credential, encrypted with a separate passphrase. The keystore key is tied to the machine, so this
     * is the only way to carry the vault to another machine.
     */
    exportBundle(passphrase) {
      const doc = needOpen();
      if (typeof passphrase !== 'string' || passphrase.length < 8) throw new VaultError('The passphrase must be at least 8 characters');
      const items = Object.entries(doc.records).map(([id, r]) => ({
        id, service: r.service, label: r.label, origins: r.origins, createdAt: r.createdAt, ...decRec(id, r),
      }));
      const salt = randomBytes(16);
      return {
        format: 'sb-credentials-export',
        version: 1,
        createdAt: nowIso(),
        count: items.length,
        kdf: { salt: b64(salt), ...scrypt },
        data: seal(kdf(passphrase, salt, scrypt), Buffer.from(JSON.stringify(items)), 'sb-export-v1'),
      };
    },

    importBundle(bundle, passphrase, { replace = false } = {}) {
      needOpen();
      if (bundle?.format !== 'sb-credentials-export' || !bundle.kdf || !bundle.data) throw new VaultError('Not a credential export file');
      let items;
      try {
        items = JSON.parse(open(kdf(passphrase, unb64(bundle.kdf.salt), bundle.kdf), bundle.data, 'sb-export-v1').toString('utf8'));
      } catch {
        throw new VaultError('Wrong passphrase or the file is corrupt', 'unlock_failed');
      }
      const res = { added: [], replaced: [], skipped: [] };
      for (const it of items) {
        const exists = api.has(it.id);
        if (exists && !replace) {
          res.skipped.push(it.id);
          continue;
        }
        if (exists) {
          const doc = read();
          delete doc.records[it.id];
          write(doc);
        }
        api.create({
          id: it.id, service: it.service, label: it.label, origins: it.origins,
          username: it.username, password: it.password, totp: it.totp, fields: it.fields ?? [], note: it.note,
        });
        (exists ? res.replaced : res.added).push(it.id);
      }
      return res;
    },

    /** Sub-key for profile archives at rest. null when the vault is locked. */
    archiveKey() {
      if (!dek) return null;
      return Buffer.from(hkdfSync('sha256', dek, Buffer.alloc(0), 'sb-profile-archive-v1', 32));
    },
  };
  return api;
}
