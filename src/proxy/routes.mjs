// Local API routes of the shared proxy store: /proxies and /proxies/:id/test. src/api/api.mjs mounts them; a change is
// pushed to the UI on the `proxies` event (see `eventFor`).
// The table of every route is the header comment of src/api/api.mjs; keep the lines for these routes in step with
// the code below.
import { ProxyError } from './proxies.mjs';
import { HttpError, readJson } from '../api/http.mjs';

/** `lib` is the launcher (its `testProxy`); `broadcast(reason)` pushes the new state to every UI. */
export function createProxyRoutes({ proxies, lib, broadcast, maxProxyTests }) {
  // --- shared proxy store ----------------------------------------------------

  /**
   * ProxyError -> readable HTTP error. Kept apart from `wfGuard` because the status codes differ: deleting a
   * proxy that a profile uses is 409, not 400, and the UI must tell them apart to say
   * "still used by p4, px" instead of "invalid request".
   */
  const pxGuard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof ProxyError)) throw e;
      // Include the list as well: without it the UI would have to pick the profile names out of the Vietnamese
      // sentence to draw them, and the wording can change at any time.
      if (e.code === 'proxy_in_use') throw Object.assign(new HttpError(409, 'proxy_in_use', e.message), { details: { usedBy: e.usedBy } });
      if (/^No proxy/.test(e.message)) throw new HttpError(404, 'not_found', e.message);
      if (/^Proxy .* already exists/.test(e.message)) throw new HttpError(409, 'exists', e.message);
      throw new HttpError(400, 'invalid_proxy', e.message);
    }
  };

  /**
   * Test a saved proxy and record the result.
   *
   * The URL comes from the store, not from the body: taking it from the body would turn this endpoint into a port
   * scanner — anyone with the token could make it open connections to any address. Taking it from the store means it can only
   * test the paths the user declared themselves.
   */
  // Each test holds a forwarder route (a listening port) for up to 20 seconds, so a burst of clicks is capped.
  let proxyTestsRunning = 0;
  async function testProxyById(id) {
    pxGuard(() => proxies.get(id)); // does it exist? 404 if not
    if (typeof lib.testProxy !== 'function') throw new HttpError(501, 'not_supported', 'This launcher cannot test proxies');
    if (proxyTestsRunning >= maxProxyTests) {
      throw new HttpError(429, 'busy', `${maxProxyTests} proxy tests are already running; wait for one to finish`);
    }
    proxyTestsRunning++;
    try {
      const result = await lib.testProxy(pxGuard(() => proxies.urlOf(id)));
      proxies.recordTest(id, result);
      broadcast('proxy');
      return result;
    } finally {
      proxyTestsRunning--;
    }
  }

  async function handle(req, { key, top, id, action }) {
    if (top === 'proxies') {
      // `id` here is the proxy name in the store.
      if (key === 'GET 1') return [200, { proxies: pxGuard(() => proxies.list()) }];
      if (key === 'POST 1') {
        const body = await readJson(req);
        const p = pxGuard(() => proxies.create(body));
        broadcast('proxy');
        return [201, p];
      }
      if (key === 'GET 2') return [200, pxGuard(() => proxies.get(id))];
      if (key === 'PATCH 2') {
        const body = await readJson(req);
        const p = pxGuard(() => proxies.update(id, body));
        broadcast('proxy');
        return [200, p];
      }
      if (key === 'DELETE 2') {
        pxGuard(() => proxies.remove(id));
        broadcast('proxy');
        return [200, { id, deleted: true }];
      }
      if (key === 'POST 3' && action === 'test') return [200, await testProxyById(id)];
    }
  }

  // The proxy store travels in its OWN event: stuffing it into `profiles` would make every 2-second beat (RAM, CPU) drag
  // the whole proxy list along, while the store almost never changes.
  // The proxy store travels in its OWN event. Stuffing it into `profiles` would make every 2-second beat (RAM, CPU)
  // drag the whole proxy list along, while the store almost never changes.
  const eventFor = (reason) => (reason === 'proxy' ? { event: 'proxies', data: { proxies: pxGuard(() => proxies.list()) } } : null);

  return { handle, eventFor };
}
