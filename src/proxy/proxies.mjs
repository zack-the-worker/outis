// Shared proxy store: give a proxy route a name, then point many profiles at the same name.
//
// Why this is separate from profiles.json: in the old version, the proxy URL WITH ITS PASSWORD was copied verbatim
// into every profile. Buy one proxy plan and build 20 profiles and that password lives in 20 places; when the
// provider changes the password (they really do, periodically) you have to fix all 20, and missing one means a
// profile silently cannot get online. With a name and references, the password lives in exactly one place.
//
// The principle throughout this file: **passwords only go in, never out**. `list()` and `view()`
// never return the password: the API, the UI and the logs only ever see `user` and `hasPassword`. Whoever
// needs the real URL to open a route calls `urlOf()`, and the only caller is the launcher when it starts a
// profile. There is no path for the UI to read a stored password back; to change it, enter it again.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class ProxyError extends Error {}

/** Same naming rule as profiles: a letter/digit first, then letters/digits/_/./- , at most 64 characters. */
export const isValidProxyId = (s) =>
  typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(s) && !s.includes('..');

/**
 * Split a proxy URL into its parts. Returns `null` when it is not a valid proxy URL.
 *
 * Do not use `new URL()` alone: it accepts `http://host` without a port, but for a proxy the port is
 * mandatory; a missing port only fails when the route is opened, by which time the user has left the form.
 */
export function parseProxyUrl(raw) {
  if (typeof raw !== 'string' || /\s/.test(raw)) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const scheme = u.protocol.replace(':', '');
  if (!['socks5', 'socks5h', 'http'].includes(scheme)) return null;
  if (!u.hostname || !u.port) return null;
  const port = Number(u.port);
  if (!(port >= 1 && port <= 65535)) return null;
  // decodeURIComponent: proxy passwords often contain characters that must be encoded in a URL (`@`, `:`, `/`).
  // Keeping the encoded form would encode it twice when reassembling the URL to send to the forwarder.
  const de = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return {
    scheme,
    host: u.hostname,
    port,
    user: u.username ? de(u.username) : '',
    password: u.password ? de(u.password) : '',
  };
}

const buildUrl = ({ scheme, host, port, user, password }) => {
  const auth = user ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ''}@` : '';
  return `${scheme}://${auth}${host}:${port}`;
};

/** A form that is safe to print and log: it has the user, and never the password. */
export const redact = (p) =>
  `${p.scheme}://${p.user ? `${p.user}:***@` : ''}${p.host}:${p.port}`;

const now = () => new Date().toISOString();

export function createProxyStore(root, { usersOf = () => [] } = {}) {
  const file = join(root, 'proxies.json');
  const readAll = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  const writeAll = (all) => {
    mkdirSync(root, { recursive: true });
    // Write a temp file then rename it: never leave a half-written file. mode 600 because this file holds
    // the proxy passwords in plain text, just like profiles.json.
    writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };

  /** Record -> the shape returned outward. This is the ONLY barrier that keeps the password in. */
  const view = (id, r) => ({
    id,
    label: r.label ?? '',
    scheme: r.scheme,
    host: r.host,
    port: r.port,
    user: r.user ?? '',
    hasPassword: !!r.password,
    note: r.note ?? '',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    lastTest: r.lastTest ?? null,
    usedBy: usersOf(id),
  });

  const need = (all, id) => {
    if (!Object.hasOwn(all, id)) throw new ProxyError(`No proxy "${id}"`);
    return all[id];
  };

  return {
    file,

    list() {
      const all = readAll();
      return Object.keys(all)
        .sort()
        .map((id) => view(id, all[id]));
    },

    has(id) {
      return Object.hasOwn(readAll(), id);
    },

    get(id) {
      return view(id, need(readAll(), id));
    },

    /**
     * The password-redacted form of a proxy, or null when the store does not have it.
     *
     * This is a separate function because `GET /profiles` calls it for EVERY profile on each state push; combining
     * `has()` with `urlOf()` would be two file reads per profile, per tick.
     */
    refOf(id) {
      const all = readAll();
      return Object.hasOwn(all, id) ? redact(all[id]) : null;
    },

    /** The full URL WITH the password. Only the launcher calls this, only when opening a route. */
    urlOf(id) {
      return buildUrl(need(readAll(), id));
    },

    create({ id, url, label = '', note = '' }) {
      if (!isValidProxyId(id)) throw new ProxyError(`Invalid proxy name: "${id}"`);
      const all = readAll();
      if (Object.hasOwn(all, id)) throw new ProxyError(`Proxy "${id}" already exists`);
      const parts = parseProxyUrl(url);
      if (!parts) throw new ProxyError('The proxy URL must look like socks5://[user:pass@]host:port or http://[user:pass@]host:port');
      all[id] = { ...parts, label: String(label), note: String(note), createdAt: now(), updatedAt: now(), lastTest: null };
      writeAll(all);
      return view(id, all[id]);
    },

    update(id, patch) {
      const all = readAll();
      const prev = need(all, id);
      const next = { ...prev };
      if (patch.url !== undefined) {
        const parts = parseProxyUrl(patch.url);
        if (!parts) throw new ProxyError('The proxy URL must look like socks5://[user:pass@]host:port or http://[user:pass@]host:port');
        Object.assign(next, parts);
        // Changing the URL means the old test result describes a different route. Keeping it would be lying: the screen
        // would still show "exit IP in Japan" while the proxy now points somewhere else.
        next.lastTest = null;
      }
      if (patch.label !== undefined) next.label = String(patch.label);
      if (patch.note !== undefined) next.note = String(patch.note);
      next.updatedAt = now();
      all[id] = next;
      writeAll(all);
      return view(id, next);
    },

    remove(id) {
      const all = readAll();
      need(all, id);
      const users = usersOf(id);
      if (users.length) {
        throw Object.assign(new ProxyError(`Proxy "${id}" is still used by ${users.length} profile(s): ${users.join(', ')}`), {
          code: 'proxy_in_use',
          usedBy: users,
        });
      }
      delete all[id];
      writeAll(all);
    },

    /** Record the latest test result. Does not throw if the proxy was deleted in the meantime. */
    recordTest(id, result) {
      const all = readAll();
      if (!Object.hasOwn(all, id)) return null;
      all[id] = { ...all[id], lastTest: { at: now(), ...result } };
      writeAll(all);
      return view(id, all[id]);
    },
  };
}
