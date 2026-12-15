// Keeping the state fresh: the SSE stream GET /events, the polling fallback, and run() for actions.
import { showToast } from '../components.mjs';
import * as api from '../api.mjs';
import { state, live } from './state.mjs';
import { loadEngines, setEngines } from './sidebar.mjs';
import { loadMcp } from './mcp.mjs';
import { render } from './render.mjs';

// -----------------------------------------------------------------------------
// Fetching data
//
// The main path is the SSE stream GET /events: connecting yields the full state at once,
// then the server pushes on every change (start, stop, create, edit, delete, freeze,
// or the user closing the Chrome window themselves) and on a beat for RAM/CPU.
//
// The fallback is the old polling loop. When the stream drops (server shut down, machine woke from sleep, proxy cut it)
// the polling loop starts right away so the UI stays alive, while reconnecting is retried with
// increasing backoff. Once reconnected the polling loop is switched off. Without this fallback
// a single dropped stream would leave the screen frozen in its old state.
// -----------------------------------------------------------------------------

export const RETRY_MIN_MS = 1000;
export const RETRY_MAX_MS = 30000;

export let stream = null; // the open stream; null while the connection is lost
export let pollTimer = null; // polling loop, only runs while the stream is down
export let pollRun = 0; // polling loop id, see poll()
export let retryTimer = null;
export let retryMs = RETRY_MIN_MS;

export function connect() {
  clearTimeout(retryTimer);
  stream?.close(); // never let two streams run at once
  stream = api.openProfileStream({
    onProfiles(profiles, reason) {
      state.profiles = profiles;
      state.apiError = null;
      state.loaded = true;
      retryMs = RETRY_MIN_MS; // once the stream is back, backoff resets to its first value
      stopPolling();
      // Engine status is not part of the stream's first frame: read it once per (re)connect, then follow the events.
      if (reason === 'hello') {
        loadEngines();
        loadMcp();
      }
      render();
      // The proxy store arrives in the separate `proxies` event just below, not here.
      void reason;
    },
    // If the proxy store changes anywhere (another window, curl) the open page sees it right away,
    // with no need to press Reload. Only recorded once the Proxies page has been loaded: if it never was,
    // leave it as `null` for `loadProxies()` to handle, including the loading and error states.
    onProxies(proxies) {
      if (state.proxies === null) return;
      state.proxies = proxies;
      render();
    },
    // fingerprint-chromium download progress.
    onEngines(engines) {
      setEngines(engines);
      // The Engines page lists them all; elsewhere only the download banner needs the news.
      if (state.nav === 'engines') render();
    },
    // If the credential store changes (add, edit, lock, login state of an assignment), redraw right away.
    onCredentials(d) {
      if (state.creds === null) return;
      state.creds = d;
      state.credsError = null;
      render();
    },
    onError(e) {
      stream = null;
      // The error banner reads state.apiError, so a dropped stream shows that same banner.
      state.apiError = e;
      state.loaded = true;
      render();
      startPolling();
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    },
  });
}

export function startPolling() {
  if (pollTimer) return; // a loop is already running
  pollTimer = setTimeout(poll, 0);
}

export function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
  pollRun++;
}

export async function poll() {
  const mine = pollRun;
  await refresh();
  // The stream may have just reconnected while waiting for refresh(), and dropped again right
  // after, starting a new loop. The loop id lets the old loop know it has been replaced and stop
  // for good; otherwise two loops would poll forever.
  if (pollRun !== mine) return;
  pollTimer = setTimeout(poll, state.apiError ? 5000 : live().length ? 2000 : 10000);
}

/** Polls once. Used for the fallback loop, and right after every action so the buttons change immediately. */
export async function refresh() {
  try {
    state.profiles = await api.listProfiles();
    state.apiError = null;
  } catch (e) {
    state.apiError = e;
  }
  state.loaded = true;
  render();
}

/** Wraps an API call: locks the button, shows the error, then reloads the data. */
export async function run(id, fn, { onError } = {}) {
  if (id) state.busy.add(id);
  render();
  try {
    await fn();
    if (id) state.errors.delete(id);
  } catch (e) {
    if (id) state.errors.set(id, e.message);
    (onError ?? ((msg) => showToast(msg, 'error', 5000)))(e.message, e);
  } finally {
    if (id) state.busy.delete(id);
  }
  await refresh();
}
