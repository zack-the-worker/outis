// Local API routes of credentials: /vault, /credentials, /totp/preview and POST /profiles/:id/type-secret, plus the hooks
// that let a workflow run or an MCP call type a secret (`secretResolver`, `loginsFor`). src/api/api.mjs mounts them; a
// change is pushed to the UI on the `credentials` event (see `eventFor`).
//
// A secret only goes IN: into the page's input field. Never into a response, a log, a workflow result or an error.
// The table of every route is the header comment of src/api/api.mjs; keep the lines for these routes in step with
// the code below.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { VaultError, isValidFieldName, originAllowed } from './vault.mjs';
import { CredStateError, STATUSES } from './credstate.mjs';
import { TotpError, totp as totpOf } from './totp.mjs';
import { HttpError, readJson } from '../api/http.mjs';

/**
 * `root` is the data directory (audit log); `lib` the launcher (profile configs); `temps` the live temp profiles of the
 * server; `osKek`/`envKek` the automatic vault keys; `revealLimit` caps wrong vault-password attempts.
 */
export function createCredentialRoutes({
  root, lib, vault, credState, osKek, envKek, revealLimit, broadcast, temps, openBrowser, requireRunning,
}) {
  // The automatic key used when the vault has no password: the UI needs to know so it can warn about the "file" case.
  const keyInfo = () => ({ osKeyAvailable: !!osKek, envKeyAvailable: !!envKek, autoKey: osKek ? 'os' : envKek ? 'env' : 'file' });

  // --- credential vault ------------------------------------------------------------------

  const vaultGuard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof VaultError) {
        const st = {
          vault_uninitialized: 409, vault_locked: 423, not_found: 404, exists: 409, in_use: 409, vault_exists: 409,
          // 403 rather than 401: the UI reads 401 as a broken token.
          unlock_failed: 403, no_key_source: 409, would_lock_out: 409, broken: 409,
        }[e.code] ?? 400;
        throw Object.assign(new HttpError(st, e.code, e.message), e.details ? { details: e.details } : {});
      }
      if (e instanceof CredStateError) throw new HttpError(409, e.code, e.message);
      throw e;
    }
  };

  const auditFile = join(root, 'credential-audit.log');
  /** Secret-use log: which credential, which profile, which origin, when, with what result. No values. */
  function audit(entry) {
    try {
      mkdirSync(root, { recursive: true });
      appendFileSync(auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
    } catch (e) {
      console.error(`Could not write the credential log: ${e.message}`);
    }
  }
  const originOf = (u) => {
    try {
      return new URL(u).origin;
    } catch {
      return String(u).slice(0, 80);
    }
  };

  function credOfProfile(id, service) {
    if (temps.has(id)) {
      throw new HttpError(409, 'no_binding', `"${id}" is a temp profile; temp profiles never have credentials — use a saved profile`);
    }
    const cid = lib.confOf(id)?.credentials?.[service];
    if (!cid) throw new HttpError(409, 'no_binding', `Profile "${id}" has no credential assigned for service "${service}" (assign one in the profile config)`);
    return cid;
  }

  // The most recent TOTP window used by each credential: a code is typed only once, even from two profiles.
  const lastTotp = new Map();
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Hook attached to Browser.resolveSecret. This is the ONLY place a credential value leaves the vault, and
   * it only goes into the page's input field: the profile must have the assignment, and the tab and frame holding the field must match `origins`.
   */
  function secretResolver(id, via, used = null) {
    return async ({ service, field, topUrl, frameUrl }) => {
      const base = { profile: id, service, field, via, origin: originOf(topUrl), frame: frameUrl !== topUrl ? originOf(frameUrl) : undefined };
      let cid;
      try {
        cid = credOfProfile(id, service);
        base.credential = cid;
        if (!vault.isOpen()) throw new HttpError(423, 'vault_locked', 'The credential vault is locked — unlock it in the Credentials section');
        if (vault.serviceOf(cid) !== service) throw new HttpError(409, 'binding_mismatch', `Credential "${cid}" is not for service "${service}"`);
        const origins = vaultGuard(() => vault.originsOf(cid));
        if (!originAllowed(origins, topUrl) || !originAllowed(origins, frameUrl)) {
          throw new HttpError(
            403,
            'origin_denied',
            `Refusing to use ${service}.${field}: ${originOf(frameUrl)}${frameUrl !== topUrl ? ` (inside ${originOf(topUrl)})` : ''} is not one of ${origins.join(', ')}`,
          );
        }
        let value;
        if (field === 'totp') {
          // With under 4 seconds left, wait for a fresh code: typing 6 digits and pressing submit takes 1–2 seconds, and an old code expiring
          // midway means a failed login. A code already used (another profile just typed it) also waits.
          for (let i = 0; i < 3; i++) {
            const r = vaultGuard(() => vault.totpNow(cid));
            if (r.remaining >= 4 && lastTotp.get(cid) !== r.counter) {
              lastTotp.set(cid, r.counter);
              value = r.code;
              break;
            }
            await nap(r.remaining * 1000 + 300);
          }
          if (!value) throw new HttpError(409, 'totp_wait', 'Could not get a fresh TOTP code');
          used?.add(value);
        } else {
          const f = vaultGuard(() => vault.fieldOf(cid, field));
          value = f.value;
          // Ordinary fields (username, arbitrary non-secret fields) are shown in the UI anyway: do not mask.
          if (f.secret) used?.add(value);
        }
        audit({ ...base, ok: true });
        return value;
      } catch (e) {
        audit({ ...base, ok: false, reason: e.message });
        throw e;
      }
    };
  }

  function redactSecrets(obj, used) {
    if (!used.size) return obj;
    let txt = JSON.stringify(obj);
    for (const v of used) {
      if (String(v).length < 4) continue;
      txt = txt.replaceAll(JSON.stringify(String(v)).slice(1, -1), '«masked»');
    }
    return JSON.parse(txt);
  }

  /** Hook for ensureLogin: status per assignment (profile × credential). */
  function loginsFor(id) {
    return {
      async begin(service) {
        const cid = credOfProfile(id, service);
        if (!vault.isOpen()) throw new HttpError(423, 'vault_locked', 'The credential vault is locked — cannot log in automatically');
        try {
          return await credState.begin(id, cid);
        } finally {
          broadcast('credential');
        }
      },
      async report(service, status, extra = {}) {
        const cid = lib.confOf(id)?.credentials?.[service];
        if (!cid) return;
        const prev = credState.binding(id, cid);
        credState.report(id, cid, status, extra);
        if (prev.status !== status || status !== 'logged_in') broadcast('credential');
      },
    };
  }

  function credentialsPayload() {
    const st = { ...vault.status(), ...keyInfo() };
    if (st.state !== 'unlocked') return { vault: st, credentials: null };
    const list = vault.list().map((c) => ({ ...c, state: credState.summary(c.id, c.usedBy) }));
    return { vault: st, credentials: list };
  }

  // Limits wrong vault-password attempts on the endpoints that re-authenticate (reveal, export).
  const revealFails = [];
  function checkMasterPassword(password) {
    const now = Date.now();
    while (revealFails.length && revealFails[0] < now - revealLimit.windowMs) revealFails.shift();
    if (revealFails.length >= revealLimit.max) {
      throw new HttpError(429, 'too_many_attempts', `Wrong vault password ${revealLimit.max} times in a row; try again in a few minutes`);
    }
    if (!vault.status().hasPassword) {
      throw new HttpError(409, 'password_required', 'Set a vault password first (Credentials section → Vault) to use Reveal/Copy and Export');
    }
    if (!vault.verifyPassword(String(password ?? ''))) {
      revealFails.push(now);
      throw new HttpError(403, 'unlock_failed', 'The vault password is incorrect');
    }
  }

  async function typeSecretRoute(id, body) {
    const s = requireRunning(id);
    // Ask before connecting CDP: a temp profile certainly has nothing to type into.
    if (temps.has(id)) credOfProfile(id, '');
    const m = /^([a-z0-9][a-z0-9_-]{0,31})\.([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(String(body.secret ?? ''));
    if (!m) {
      throw new HttpError(400, 'invalid_secret', '"secret" must look like "<service>.<field>" (username, password, totp or an arbitrary field), e.g. "facebook.password"');
    }
    const ref = body.ref ?? {};
    if (typeof ref.targetId !== 'string' || !Number.isInteger(ref.backendNodeId)) {
      throw new HttpError(400, 'invalid_ref', '"ref" must be { targetId, backendNodeId, frameKey? } as produced by Browser.describeRef');
    }
    let b;
    try {
      b = await openBrowser(s.profile.wsUrl);
    } catch (e) {
      throw new HttpError(502, 'cdp_unreachable', `Could not connect to the browser: ${e.message}`);
    }
    try {
      b.resolveSecret = secretResolver(id, 'mcp');
      const p = body.pointer;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) b.pointer = { x: p.x, y: p.y };
      const local = await b.adoptRef({ targetId: ref.targetId, backendNodeId: ref.backendNodeId, frameKey: ref.frameKey ?? null });
      await b.typeSecret(local, { service: m[1], field: m[2] }, { clear: !!body.clear, submit: !!body.submit });
      return { ok: true, pointer: b.pointer ?? null };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(409, 'type_secret_failed', e.message);
    } finally {
      b.close();
    }
  }

  async function vaultRoute(action, body) {
    const keys = { osKek, envKek };
    const r = vaultGuard(() => {
      switch (action) {
        case 'setup':
          return vault.init({ ...keys, password: body.password ?? null });
        case 'unlock':
          // No password sent = open with the automatic key (only allowed when the vault has no password).
          return vault.unlock(body.password ? { password: body.password } : keys);
        case 'lock':
          return vault.lock('manual');
        case 'password':
          return vault.setPassword({ password: body.password, current: body.current ?? null });
        case 'remove-password':
          return vault.removePassword({ current: body.current, ...keys });
        case 'mode':
          return vault.setMode(body.mode, { password: body.password ?? null, ...keys });
        case 'autolock':
          return vault.setAutoLock(body.minutes);
        default:
          return null;
      }
    });
    if (r === null) {
      if (action === 'export') {
        checkMasterPassword(body.password);
        const bundle = vaultGuard(() => vault.exportBundle(body.passphrase));
        audit({ action: 'export', count: bundle.count });
        return bundle;
      }
      if (action === 'import') {
        const res = vaultGuard(() => vault.importBundle(body.bundle, String(body.passphrase ?? ''), { replace: !!body.replace }));
        audit({ action: 'import', added: res.added.length, replaced: res.replaced.length });
        broadcast('credential');
        return res;
      }
      throw new HttpError(404, 'not_found', 'No such path');
    }
    broadcast('credential');
    return { ...r, ...keyInfo() };
  }

  async function handle(req, { key, top, id, action, parts }) {
    if (top === 'profiles') {
      if (key === 'POST 3' && action === 'type-secret') return [200, await typeSecretRoute(id, await readJson(req))];
    }
    if (top === 'vault') {
      if (key === 'GET 1') return [200, { ...vault.status(), ...keyInfo() }];
      if (key === 'POST 2') return [200, await vaultRoute(id, await readJson(req, id === 'import' ? 4 << 20 : 65536))];
    }
    if (top === 'totp' && key === 'POST 2' && id === 'preview') {
      const body = await readJson(req);
      try {
        const { code, remaining, period } = totpOf(body.secret ?? '');
        return [200, { code, remaining, period }];
      } catch (e) {
        if (e instanceof TotpError) throw new HttpError(400, 'invalid_totp', e.message);
        throw e;
      }
    }
    if (top === 'credentials') {
      // `id` here is the credential name.
      if (key === 'GET 1') return [200, credentialsPayload()];
      if (key === 'POST 1') {
        const body = await readJson(req);
        const c = vaultGuard(() => vault.create(body));
        broadcast('credential');
        return [201, c];
      }
      if (key === 'GET 2') {
        const c = vaultGuard(() => vault.get(id));
        return [200, { ...c, state: credState.summary(id, c.usedBy) }];
      }
      if (key === 'PATCH 2') {
        const body = await readJson(req);
        const c = vaultGuard(() => vault.update(id, body));
        // Changing the password/username means the user has handled the "wrong password" flag.
        if (typeof body.password === 'string' && body.password !== '') credState.clearFlag(id);
        broadcast('credential');
        return [200, c];
      }
      if (key === 'DELETE 2') {
        vaultGuard(() => vault.remove(id));
        broadcast('credential');
        return [200, { id, deleted: true }];
      }
      if (key === 'GET 3' && action === 'totp') {
        const { code, remaining, period } = vaultGuard(() => vault.totpNow(id));
        return [200, { code, remaining, period }];
      }
      if (key === 'POST 3' && action === 'reveal') {
        const body = await readJson(req);
        const field = body.field ?? 'password';
        if (!['username', 'password'].includes(field) && !isValidFieldName(field)) {
          throw new HttpError(400, 'invalid_field', 'field must be username, password or the name of an arbitrary field (the TOTP secret is never shown again)');
        }
        checkMasterPassword(body.password);
        const value = vaultGuard(() => vault.secret(id, field));
        audit({ action: 'reveal', credential: id, field });
        return [200, { value }];
      }
      if (key === 'POST 3' && action === 'clear-flag') {
        vaultGuard(() => vault.get(id));
        credState.clearFlag(id);
        broadcast('credential');
        return [200, { id, cleared: true }];
      }
      // For a manual login, or a workflow/agent that does not go through ensureLogin, nobody reports the status and the card
      // keeps saying "Not logged in". Let the user and the agent report what they SEE on the page.
      // Accepted only for a profile that has this credential assigned. An account flag (wrong password, disabled)
      // pauses every profile sharing it, so an agent should report only when the page says so clearly.
      if (key === 'POST 5' && action === 'bindings' && parts[4] === 'report') {
        const c = vaultGuard(() => vault.get(id));
        if (!c.usedBy.includes(parts[3])) throw new HttpError(404, 'not_bound', `Profile "${parts[3]}" does not use this credential`);
        const body = await readJson(req);
        const status = body?.status;
        if (!STATUSES.includes(status)) throw new HttpError(400, 'invalid', `status must be one of: ${STATUSES.join(', ')}`);
        credState.report(parts[3], id, status, { error: typeof body.note === 'string' ? body.note : null });
        audit({ action: 'report_status', credential: id, profile: parts[3], status });
        broadcast('credential');
        return [200, { id, profile: parts[3], status }];
      }
      if (key === 'POST 5' && action === 'bindings' && parts[4] === 'clear') {
        credState.clearBinding(parts[3], id);
        broadcast('credential');
        return [200, { id, profile: parts[3], cleared: true }];
      }
    }
  }

  const eventFor = (reason) => (reason === 'credential' ? { event: 'credentials', data: credentialsPayload() } : null);

  return { handle, eventFor, secretResolver, loginsFor, redactSecrets };
}
