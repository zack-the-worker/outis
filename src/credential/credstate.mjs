// Login state per ASSIGNMENT (profile × credential), and cross-profile blocking flags per credential.
//
// Why the state lives on the assignment, not the credential: Facebook/Google checkpoints judge the risk
// of the login CONTEXT (fingerprint, IP, device trust). It is common for profile 1 to hit a checkpoint
// on an account while profile 2 gets in normally. Only two things belong to the account:
// a wrong password and a disabled account — the site counts failed attempts per account, so five
// profiles typing the same stale password really does lock the account. Those two set a flag on the credential and pause
// auto-login on EVERY profile until the user deals with it.
//
// The file holds no secrets, so it sits apart in plain text: written continuously without touching the encrypted vault.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class CredStateError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export const STATUSES = [
  'logged_in', 'logged_out', 'checkpoint', 'captcha', 'needs_verification', 'wrong_password', 'disabled', 'failed',
];
/** Needs a person on THAT profile; other profiles are unaffected. */
export const NEEDS_HUMAN = ['checkpoint', 'captcha', 'needs_verification'];
/** Belongs to the account: blocks auto-login on every profile. */
export const ACCOUNT_FLAGS = ['wrong_password', 'disabled'];

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function createCredState(root, { now = Date.now, maxPerDay = Number(process.env.OUTIS_LOGIN_MAX_PER_DAY ?? 2) } = {}) {
  const file = join(root, 'credential-state.json');
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { bindings: {}, flags: {} });
  const write = (doc) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const key = (profile, credId) => `${profile}|${credId}`;
  // Per-credential lock, in RAM only: when two profiles both lose the session on one account they log in
  // one after the other. A TOTP code can usually be used only once within its 30-second window, so a second profile typing
  // the same code would be rejected and counted as a failed login.
  const locks = new Map();

  const api = {
    file,
    maxPerDay,

    binding(profile, credId) {
      return read().bindings[key(profile, credId)] ?? { status: 'logged_out' };
    },

    flagOf(credId) {
      return read().flags[credId] ?? null;
    },

    /** Every assignment of a credential: [{ profile, status, ... }]. */
    ofCredential(credId) {
      const doc = read();
      return Object.entries(doc.bindings)
        .filter(([k]) => k.endsWith(`|${credId}`))
        .map(([k, v]) => ({ profile: k.slice(0, k.lastIndexOf('|')), ...v }));
    },

    /** Summary for the credential card: number of profiles per status, and the flag if any. */
    summary(credId, profiles) {
      const doc = read();
      const counts = {};
      for (const p of profiles) {
        const s = doc.bindings[key(p, credId)]?.status ?? 'logged_out';
        counts[s] = (counts[s] ?? 0) + 1;
      }
      return {
        flag: doc.flags[credId] ?? null,
        counts,
        bindings: profiles.map((p) => ({ profile: p, ...(doc.bindings[key(p, credId)] ?? { status: 'logged_out' }) })),
      };
    },

    report(profile, credId, status, { error = null } = {}) {
      if (!STATUSES.includes(status)) throw new CredStateError(`Unknown status: ${status}`, 'invalid');
      const doc = read();
      const at = new Date(now()).toISOString();
      const k = key(profile, credId);
      const prev = doc.bindings[k] ?? {};
      doc.bindings[k] = {
        ...prev,
        status,
        at,
        error: error ? String(error).slice(0, 300) : null,
        ...(status === 'logged_in' ? { lastLoginAt: at } : {}),
      };
      if (ACCOUNT_FLAGS.includes(status)) doc.flags[credId] = { flag: status, at, profile };
      write(doc);
      return doc.bindings[k];
    },

    /** The user confirms they dealt with the account flag (changed the password, or "the password is still right"). */
    clearFlag(credId) {
      const doc = read();
      delete doc.flags[credId];
      // Any assignment carrying exactly that status goes back to logged_out, so it can be tried again next time.
      for (const [k, v] of Object.entries(doc.bindings)) {
        if (k.endsWith(`|${credId}`) && ACCOUNT_FLAGS.includes(v.status)) doc.bindings[k] = { ...v, status: 'logged_out', error: null };
      }
      write(doc);
    },

    /** The user dealt with the checkpoint on this profile themselves; allow auto-login again and reset the count. */
    clearBinding(profile, credId) {
      const doc = read();
      const k = key(profile, credId);
      if (doc.bindings[k]) doc.bindings[k] = { ...doc.bindings[k], status: 'logged_out', error: null, attempts: null };
      write(doc);
    },

    /** Clean up when a profile is deleted or unassigned. */
    forget(profile, credId = null) {
      const doc = read();
      for (const k of Object.keys(doc.bindings)) {
        if (credId ? k === key(profile, credId) : k.startsWith(`${profile}|`)) delete doc.bindings[k];
      }
      write(doc);
    },

    /**
     * Ask permission to log in automatically. Throws CredStateError if not allowed; if allowed it holds the credential's lock
     * and returns a function that releases it. Waits if another profile is logging in to the same account.
     */
    async begin(profile, credId) {
      const check = () => {
        const doc = read();
        const flag = doc.flags[credId];
        if (flag) {
          throw new CredStateError(
            `Auto-login for "${credId}" is paused on every profile: ${flag.flag === 'wrong_password' ? 'wrong password' : 'account is disabled'} (detected on profile ${flag.profile}). Fix the credential or press "Resolved" in the Credentials section`,
            'paused',
          );
        }
        const b = doc.bindings[key(profile, credId)];
        if (b && NEEDS_HUMAN.includes(b.status)) {
          throw new CredStateError(
            `Profile "${profile}" is in state ${b.status} with "${credId}" — a person must deal with it on this profile and then press "Resolved"`,
            'needs_human',
          );
        }
        const today = dayOf(now());
        const n = b?.attempts?.day === today ? b.attempts.count : 0;
        if (n >= maxPerDay) {
          throw new CredStateError(
            `Already auto-logged in to "${credId}" on profile "${profile}" ${n} time(s) today (cap ${maxPerDay}); repeated logins are the fastest way to get locked out`,
            'cap',
          );
        }
        return { doc, n, today };
      };
      check(); // refuse early, no need to queue
      const prev = locks.get(credId) ?? Promise.resolve();
      let release;
      const mine = new Promise((r) => (release = r));
      const chain = prev.then(() => mine);
      locks.set(credId, chain);
      await prev;
      try {
        // Ask again once it is our turn: the profile ahead may have just detected a wrong password.
        const { doc, n, today } = check();
        const k = key(profile, credId);
        doc.bindings[k] = { ...(doc.bindings[k] ?? { status: 'logged_out' }), attempts: { day: today, count: n + 1 } };
        write(doc);
      } catch (e) {
        release();
        if (locks.get(credId) === chain) locks.delete(credId);
        throw e;
      }
      return () => {
        release();
        if (locks.get(credId) === chain) locks.delete(credId);
      };
    },
  };
  return api;
}
