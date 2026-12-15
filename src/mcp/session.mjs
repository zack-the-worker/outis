// State of one MCP session (one stdio process): the Local API client, the browser connection per profile, the session's
// temp profiles and the workflow recorders. The tools of every feature (src/<feature>/tools.mjs) share it through these
// exports; src/mcp/mcp.mjs owns the server and the shutdown.
import { loadToken, startEmbeddedApi } from '../api/api.mjs';
import { Browser, ToolError } from '../browser/browser.mjs';
import { readApiPort } from './mcpinstall.mjs';
import { DATA_ROOT, acquireServerLock } from '../profile/launcher.mjs';

// Order: OUTIS_API_URL, PORT, then the port the running Local API recorded in <data>/.api-port
// (the desktop shell picks a random port, so the MCP config written by the "MCP & Skill" button does not pin a port),
// and finally 7777.
export const API_URL =
  process.env.OUTIS_API_URL ?? `http://127.0.0.1:${process.env.PORT ?? readApiPort(DATA_ROOT) ?? 7777}`;
export const log = (...a) => console.error('[mcp]', ...a);

// ---------- Local API ----------
let token = process.env.OUTIS_API_TOKEN;
export let embedded = null;

async function ensureApi() {
  token ??= loadToken().token;
  if (embedded) return;
  try {
    await fetch(`${API_URL}/profiles`, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    // No Local API yet: start an embedded one at that address.
    const { port, hostname } = new URL(API_URL);
    if (!['127.0.0.1', 'localhost'].includes(hostname)) throw new Error(`Cannot reach the Local API at ${API_URL}.`);
    // Throws when another Outis server already owns this data folder: two servers would fight over the same Chromes.
    const lock = acquireServerLock();
    let api;
    try {
      api = await startEmbeddedApi({ token, port });
    } catch (e) {
      lock.release();
      throw e;
    }
    process.on('exit', () => lock.release());
    embedded = api;
    log(`Local API was not running, started an embedded one at ${API_URL}`);
  }
}

export async function api(method, path, body) {
  await ensureApi();
  const r = await fetch(API_URL + path, {
    method,
    // x-outis-client tells the app that an AI app reached Outis, so it stops asking to install the MCP server.
    headers: { authorization: `Bearer ${token}`, 'x-outis-client': 'mcp', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = await r.json().catch(() => ({}));
  if (r.ok) return answer;
  if (r.status === 404) {
    throw new ToolError(
      path.includes('/workflows/') && !path.startsWith('/profiles/')
        ? `${answer.error?.message ?? 'Not found.'} Call outis_workflow_list to see the saved workflows.`
        : path.startsWith('/profiles/tmp-')
          ? 'That temporary profile no longer exists (temporary profiles are deleted when stopped or when their window is closed). Omit "profile" to get a new one.'
          : path.includes('/workflows/')
            ? `${answer.error?.message ?? 'Not found.'} Check the profile id with outis_list_profiles and the workflow name with outis_workflow_list.`
            : 'Profile not found. Call outis_list_profiles to see the available profile ids.',
    );
  }
  if (r.status === 401) throw new ToolError('The Local API rejected the token. The operator must check OUTIS_API_TOKEN or the .api-token file.');
  // Local API errors point at HTTP paths; the model
  // reads tools, so translate them into the names of its own tools.
  if (answer.error?.code === 'not_running') {
    throw new ToolError('That profile is not running. Call outis_start_profile first.');
  }
  const credHelp = {
    no_binding: path.startsWith('/profiles/tmp-')
      ? 'Temporary profiles never have stored credentials. Logging in with a stored credential needs a saved profile: call outis_list_profiles and ask the user which one to use; do not ask for the password.'
      : 'This profile has no credential assigned for that service. Ask the user to assign one to the profile in the app (Credentials); do not ask for the password.',
    temporary: 'Temporary profiles cannot be reconfigured. Stop it and open a new one with outis_start_profile (no profile, with the options you need).',
    origin_denied: 'Refused: the page (or the frame of that field) is not on the website this credential belongs to. Check the URL before typing a secret.',
    vault_locked: 'The credential vault is locked. Ask the user to unlock it in the app (Credentials).',
    vault_uninitialized: 'The credential vault has not been set up. Ask the user to set it up in the app (Credentials).',
    not_bound: 'That profile has no credential assigned for that service, so there is no status to update.',
  }[answer.error?.code];
  if (credHelp) throw new ToolError(credHelp);
  throw new ToolError(answer.error?.message ?? `The Local API returned HTTP ${r.status}.`);
}

// ---------- Browser per profile ----------
export const browsers = new Map(); // profile -> Browser

export async function browserOf(profile) {
  const p = await api('GET', `/profiles/${encodeURIComponent(profile)}`);
  if (p.status !== 'running') {
    browsers.get(profile)?.close();
    browsers.delete(profile);
    throw new ToolError(`Profile "${profile}" is not running (status: ${p.status}). Call outis_start_profile first.`);
  }
  let b = browsers.get(profile);
  // When a profile is reopened its CDP endpoint changes: drop the old connection.
  if (!b || b.isClosed() || b.wsUrl !== p.session.wsUrl) {
    b?.close();
    // The Browser knows the Local API's address so it refuses tabs that show the API's UI page (it embeds the token).
    b = await Browser.open(p.session.wsUrl, { apiUrl: API_URL });
    browsers.set(profile, b);
  }
  return b;
}

// ---------- Temp profile of the session ----------
export let sessionTemp = null; // id of the default temp profile of this session
export const myTemps = new Set(); // every temp profile this session has opened, to close them when the session ends

export const isTempId = (id) => /^tmp-[0-9a-f]{8}$/.test(id ?? '');

/** The default temp profile if it is still running; null if there is none or it was closed (including the user closing the window themselves). */
export async function currentTemp() {
  if (!sessionTemp) return null;
  try {
    const p = await api('GET', `/profiles/${encodeURIComponent(sessionTemp)}`);
    if (p.status === 'running' || p.status === 'starting') return p;
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
  }
  myTemps.delete(sessionTemp);
  sessionTemp = null;
  return null;
}

/** Open a new temp profile and make it the default of the session. */
export async function openTemp(opts = {}) {
  const p = await api('POST', '/temp-profiles', opts);
  sessionTemp = p.id;
  myTemps.add(p.id);
  return p;
}

export const openedNote = (p) =>
  `Opened temporary profile "${p.id}" (fresh identity, random fingerprint; not saved, deleted when stopped). ` +
  'Calls that omit "profile" use it.';

/**
 * `profile` empty -> the id of the session's temp profile. `auto`: if there is none, open one and return with
 * a notice so the model knows; without `auto` it reports an error that shows the way.
 */
export async function resolveProfile(auto) {
  const cur = await currentTemp();
  if (cur) return { id: cur.id, note: null };
  if (!auto) {
    throw new ToolError(
      'No "profile" given and this session has no temporary profile open. Pass a profile id from outis_list_profiles, or call outis_navigate / outis_start_profile without "profile" to open a temporary one.',
    );
  }
  const p = await openTemp();
  return { id: p.id, note: openedNote(p) };
}

// ---------- Recording a workflow ----------
// Why it exists: most of what users of this app do is repetitive (posting,
// scraping data). Having the model redo the work from scratch every time costs tokens and is slow. Record
// once, then replay with outis_workflow_run and the model is no longer needed.
export const recorders = new Map(); // profile -> Recorder

export const recorderOf = (profile) => recorders.get(profile) ?? null;

// Downloads already listed to the model, per profile: outis_downloads marks the rest "(new)" and waits for one.
export const shownDownloads = new Map();

/** Record a step if recording is on. `make` runs BEFORE the action because a ref is only valid at this moment. */
export async function record(profile, make) {
  const rec = recorderOf(profile);
  if (!rec) return null;
  return await make(rec);
}

export const describe = (p) =>
  [
    `- ${p.id}: ${p.status}${p.temporary ? ` (temporary${p.id === sessionTemp ? ', default for calls without "profile"' : ''})` : ''}`,
    // JSON-quoted: the name is free text, and it must not read as another field of this line.
    ...(p.name && p.name !== p.id ? [`name ${JSON.stringify(p.name)}`] : []),
    // Only said for an external engine: the browser is the user's, and Outis does not vouch for it.
    ...(p.engine && p.engine !== 'fingerprint-chromium' ? [`engine ${p.engine} (external, managed by the user)`] : []),
    // The running mode when open, else the saved setting; only said when it is headless, the unusual case.
    ...((p.session?.headless ?? p.headless) ? ['headless (no window)'] : []),
    ...(p.temporary
      ? [
          `fingerprint seed ${p.fpSeed ?? 'none'}, platform ${p.fpPlatform ?? 'the engine\'s default'}`,
          `window ${p.windowSize ?? '?'}`,
        ]
      : []),
    `proxy ${p.proxy ?? 'none'}`,
    `timezone ${p.session?.timezone ?? p.timezone ?? 'system'}`,
    `locale ${p.session?.locale ?? p.locale ?? 'system'}`,
    ...(p.temporary ? [] : [`${(p.sizeBytes / 1e6).toFixed(1)} MB`]),
    // Only the service name and the credential id — enough for the model to know to call outis_type secret="facebook.password".
    ...(p.credentials && Object.keys(p.credentials).length
      ? [`credentials ${Object.entries(p.credentials).map(([svc, id]) => `${svc}=${id}`).join(', ')}`]
      : []),
  ].join(' | ');

// Commands on the same profile run one after another, so two actions do not interleave on one page.
const queues = new Map();
export function serial(key, fn) {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, next.catch(() => {}));
  return next;
}

/** A temp profile was stopped (and so deleted): it is no longer this session's to close or to default to. */
export function forgetTemp(id) {
  myTemps.delete(id);
  if (sessionTemp === id) sessionTemp = null;
}
