// Local API routes of workflows: /workflows, POST /profiles/:id/workflows/:name/run and GET /profiles/:id/downloads.
// src/api/api.mjs mounts them.
// The table of every route is the header comment of src/api/api.mjs; keep the lines for these routes in step with
// the code below.
import { join } from 'node:path';
import { WorkflowError, runWorkflow } from './workflow.mjs';
import { downloadDirOf } from '../profile/launcher.mjs';
import { HttpError, readJson } from '../api/http.mjs';

/**
 * `store` holds the workflow files; `lib` is the launcher (proxy tunnel of a profile); `dataLayer` is the data layer of
 * the loadData/http ops; `credentials` gives the secret hooks of a run (createCredentialRoutes).
 */
export function createWorkflowRoutes({
  store, lib, dataRoot, openBrowser, dataLayer, allowLocalHttp, requireProfile, requireRunning, credentials,
}) {
  const { secretResolver, loginsFor, redactSecrets } = credentials;
  // --- Workflow -------------------------------------------------------------
  // Turn WorkflowError (a user error: wrong name, wrong step, missing parameter)
  // into a 4xx. Any other error is a 500.
  const wfGuard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof WorkflowError) {
        throw new HttpError(/^No workflow/.test(e.message) ? 404 : 400, 'invalid_workflow', e.message);
      }
      throw e;
    }
  };

  const listWorkflows = () => ({
    workflows: store.list().map((n) => {
      try {
        const w = store.read(n);
        return { name: n, description: w.description ?? '', params: w.params, steps: w.steps.length, updatedAt: w.updatedAt ?? null };
      } catch (e) {
        // One broken file must not take down the whole list.
        return { name: n, broken: e.message };
      }
    }),
  });

  /**
   * Tunnel for the `http` op of a profile: a SOCKS5 socket to the port of that profile's own
   * forwarder. null when the profile uses no proxy, in which case httpRequest goes direct as before.
   *
   * Returns a FUNCTION, not the port, because the port can change midway: if the profile is shut off and turned back on
   * while a long workflow is running, the forwarder hands out a different port. Looking it up on every
   * request keeps later requests on the right path.
   */
  function tunnelFor(id) {
    if (typeof lib.proxyPortOf !== 'function' || lib.proxyPortOf(id) == null) return null;
    return (host, port) => {
      const proxyPort = lib.proxyPortOf(id);
      if (proxyPort == null) throw new Error(`Profile "${id}" has no open proxy path any more`);
      return lib.socksConnect(proxyPort, host, port);
    };
  }

  /** The download folder of a profile, on THIS server's data root (tests point it at a scratch folder). */
  const downloadDir = (id) => downloadDirOf(id, dataRoot);

  // Run a workflow on a profile that is OPEN. It does not open one for you: opening a profile is
  // heavy and may have to unpack an archive, so the caller should do it on purpose.
  async function runFlow(id, name, body) {
    const s = requireRunning(id);
    const wf = wfGuard(() => store.read(name));
    let b;
    try {
      b = await openBrowser(s.profile.wsUrl);
    } catch (e) {
      throw new HttpError(502, 'cdp_unreachable', `Could not connect to the browser: ${e.message}`);
    }
    const used = new Set();
    b.resolveSecret = secretResolver(id, 'workflow', used);
    try {
      const r = await runWorkflow(b, wf, {
        params: body.params ?? {},
        data: dataLayer,
        allowLocalHttp,
        // The `http` op shares the path with the tab. `proxyPortOf` returns null when the profile has no
        // proxy, in which case `tunnel` is null and httpRequest goes direct as before.
        tunnel: tunnelFor(id),
        screenshotDir: join(dataRoot, 'screenshots'),
        exportDir: join(dataRoot, 'exports'),
        downloads: { dir: downloadDir(id), list: () => dataLayer.listDownloads(downloadDir(id)) },
        loadWorkflow: (n) => store.read(n),
        logins: loginsFor(id),
      });
      // Mask every secret typed in this run out of the result: `script` can read `input.value`,
      // and a failure snapshot may contain the field that was just typed into. This result goes straight into the model's context.
      return redactSecrets({ id, workflow: name, ...r }, used);
    } catch (e) {
      if (e instanceof WorkflowError) throw new HttpError(400, 'invalid_workflow', e.message);
      throw new HttpError(500, 'run_failed', e.message);
    } finally {
      b.close();
    }
  }

  async function handle(req, { key, top, id, action, parts }) {
    if (top === 'profiles') {
      if (key === 'GET 3' && action === 'downloads') {
        requireProfile(id);
        const dir = downloadDir(id);
        return [200, { dir, files: dataLayer.listDownloads(dir) }];
      }
      // profiles/:id/workflows/:name/run
      if (key === 'POST 5' && action === 'workflows' && parts[4] === 'run') {
        return [200, await runFlow(id, parts[3], await readJson(req))];
      }
    }
    if (top === 'workflows') {
      // `id` here is the workflow name.
      if (key === 'GET 1') return [200, listWorkflows()];
      if (key === 'GET 2') return [200, wfGuard(() => store.read(id))];
      if (key === 'PUT 2') {
        const body = await readJson(req);
        return [200, wfGuard(() => store.write(id, body))];
      }
      if (key === 'DELETE 2') return wfGuard(() => store.remove(id)), [200, { name: id, deleted: true }];
    }
  }

  return { handle };
}
