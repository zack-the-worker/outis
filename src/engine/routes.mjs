// Local API routes of the engines: fingerprint-chromium's download (GET /engines, POST
// /engines/fingerprint-chromium/install) and the external engines the user registers (POST /engines, PATCH and DELETE
// /engines/:id). src/api/api.mjs mounts them and pushes `payload()` on the `engines` event.
// The table of every route is the header comment of src/api/api.mjs; keep the lines for these routes in step with
// the code below.
import { FP_ENGINE } from './engines.mjs';
import { EngineError } from './external.mjs';
import { HttpError, readJson } from '../api/http.mjs';

/**
 * `engines` is the installer (createEngineInstaller); `autoInstallEngine` lets `ensureEngine()` start the download on
 * first launch. `external` is the store of user-registered engines (external.mjs); `broadcast(reason)` pushes the new
 * state after a change.
 */
export function createEngineRoutes({ engines, autoInstallEngine, external, broadcast = () => {} }) {
  // The managed engine first, then the ones the user brought. Outis installs only the first.
  const enginesPayload = () => ({ engines: [{ ...engines.status(), kind: 'managed' }, ...(external?.list() ?? [])] });

  // Every caller of a running install gets the same promise; log its failure once, not once per click.
  const loggedInstalls = new WeakSet();
  const installEngine = () => {
    const p = engines.install();
    if (!loggedInstalls.has(p)) {
      loggedInstalls.add(p);
      p.catch((e) => console.error(`Could not install ${FP_ENGINE}: ${e.message}`));
    }
    return p;
  };
  /** First launch: start the download in the background when the engine is missing. Never throws. */
  const ensureEngine = async () => {
    if (!autoInstallEngine || engines.status().state !== 'missing') return;
    installEngine().catch(() => {});
  };

  /** EngineError -> HTTP: 409 for an engine in use (with the profiles, for the UI) or a duplicate, 404 unknown, else 400. */
  const guard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof EngineError)) throw e;
      if (e.code === 'engine_in_use') throw Object.assign(new HttpError(409, 'engine_in_use', e.message), { details: { usedBy: e.usedBy } });
      if (/^No engine/.test(e.message)) throw new HttpError(404, 'not_found', e.message);
      if (/already exists$/.test(e.message)) throw new HttpError(409, 'exists', e.message);
      throw new HttpError(400, 'invalid_engine', e.message);
    }
  };

  async function handle(req, { key, top, id, action }) {
    if (top !== 'engines') return;
    if (key === 'GET 1') return [200, enginesPayload()];
    if (key === 'POST 3' && action === 'install') {
      if (id !== FP_ENGINE) throw new HttpError(404, 'not_installable', `Outis does not install engine "${id}"`);
      const st = engines.status().state;
      if (st === 'unsupported') throw new HttpError(409, 'unsupported', `There is no ${FP_ENGINE} build for this OS/CPU`);
      if (st !== 'installed') installEngine().catch(() => {});
      return [202, engines.status()];
    }
    if (!external) return;
    if (key === 'POST 1') {
      const body = await readJson(req);
      const e = guard(() => external.create(body));
      broadcast('engine');
      return [201, e];
    }
    if (key === 'PATCH 2') {
      const body = await readJson(req);
      const e = guard(() => external.update(id, body));
      broadcast('engine');
      return [200, e];
    }
    if (key === 'DELETE 2') {
      guard(() => external.remove(id));
      broadcast('engine');
      return [200, { id, deleted: true }];
    }
  }

  /** After a change to the external engines, the UI gets the whole list again on the `engines` event. */
  const eventFor = (reason) => (reason === 'engine' ? { event: 'engines', data: enginesPayload() } : null);

  return { handle, payload: enginesPayload, ensureEngine, eventFor };
}
