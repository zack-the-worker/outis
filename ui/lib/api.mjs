// =============================================================================
// Client of the Local API (src/api/api.mjs).
//
// This page must be served by src/api/api.mjs ITSELF (`npm run ui`): it shares the origin
// with the API so no CORS is needed, and the server injects the token into `%API_TOKEN%` in
// index.html. Opened with another static server the placeholder stays as is, every
// request returns 401, and `apiError` below says clearly what to do.
// =============================================================================

const cfg = globalThis.__API__ ?? {};
const TOKEN = cfg.token;
const BASE = cfg.base ?? '';

/** "v0.2.0" for the version the server injected; null while the marker is unreplaced (page not served by the API). */
export const versionLabel = (v) => (typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? `v${v}` : null);
export const appVersion = () => versionLabel(cfg.version);

/** The token was not substituted by the server -> the page was opened the wrong way. */
export const tokenMissing = () => !TOKEN || TOKEN === '%API_TOKEN%';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(method, path, body) {
  if (tokenMissing()) {
    throw new ApiError(0, 'no_token', t('No token on this page. Run `npm run ui`, then open http://127.0.0.1:7777/'));
  }
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', t('Cannot reach the Local API — is the server still running?'));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // A device-check refusal carries its reason, so it can be said in the UI language.
    const said = fpText(data.error?.details?.reason);
    throw new ApiError(res.status, data.error?.code ?? 'unknown', said ?? data.error?.message ?? res.statusText);
  }
  return data;
}

export const listProfiles = () => call('GET', '/profiles').then((d) => toViews(d.profiles));
export const getProfile = (id) => call('GET', `/profiles/${encodeURIComponent(id)}`).then(toView);
export const createProfile = (body) => call('POST', '/profiles', body).then(toView);
export const patchProfile = (id, body) => call('PATCH', `/profiles/${encodeURIComponent(id)}`, body).then(toView);
export const startProfile = (id) => call('POST', `/profiles/${encodeURIComponent(id)}/start`).then(toView);
// Temporary profile: the server generates the name, picks a random fingerprint and opens it right away; stopping deletes it for good.
export const startTempProfile = (body = {}) => call('POST', '/temp-profiles', body).then(toView);
// Close a running saved profile and open it again in the other mode on the same page (a person takes over a headless run).
export const reopenProfile = (id, headless) =>
  call('POST', `/profiles/${encodeURIComponent(id)}/start`, { headless, reopen: true }).then(toView);
export const stopProfile = (id) => call('POST', `/profiles/${encodeURIComponent(id)}/stop`).then(toView);
// A brand-new device: new seed, fp* overrides dropped; clearData also empties cookies, sessions and history.
export const resetFingerprint = (id, clearData) =>
  call('POST', `/profiles/${encodeURIComponent(id)}/reset-fingerprint`, { clearData: !!clearData }).then(toView);
export const deleteProfile = (id) => call('DELETE', `/profiles/${encodeURIComponent(id)}`);
// Returns the measurement result as is, not through toView: this is not a profile shape.
export const netcheck = (id) => call('POST', `/profiles/${encodeURIComponent(id)}/netcheck`);
export const freezeProfile = (id, on) =>
  call('POST', `/profiles/${encodeURIComponent(id)}/${on ? 'freeze' : 'unfreeze'}`).then(toView);

// --- State stream (SSE) -------------------------------------------------------
//
// GET /events pushes the profile list on every change, plus a 2-second beat
// for RAM/CPU. Connecting immediately yields one full event, so there is no need to call
// listProfiles() when the page opens.
//
// Do NOT use `EventSource`: it cannot send custom headers, so the token would only have
// the query string to travel in, and URLs end up in access logs, browser history and the
// Referer header, while this token can open any profile and read the cookies
// in it. So it is still `fetch()` with `Authorization: Bearer` like `call()` above,
// and the SSE frames are split out of the response body by hand. The part where EventSource reconnects by itself
// is done in app.mjs, with backoff and a fallback to the polling loop.
// -----------------------------------------------------------------------------

/**
 * Connects to GET /events. `onProfiles(profiles, reason)` receives the list after
 * `toView` each time the server pushes, along with the reason for the push;
 * `onError(ApiError)` is called once when the stream drops, and that is all;
 * reconnecting is the caller's job. Returns `{ close() }` to disconnect on purpose.
 */
export function openProfileStream({ onProfiles, onProxies, onCredentials, onEngines, onError } = {}) {
  const ctl = new AbortController();
  // Disconnecting ourselves is not an error, so do not report it back up.
  const fail = (e) => !ctl.signal.aborted && onError?.(e);

  (async () => {
    if (tokenMissing()) {
      fail(new ApiError(0, 'no_token', t('No token on this page. Run `npm run ui`, then open http://127.0.0.1:7777/')));
      return;
    }
    let res;
    try {
      res = await fetch(BASE + '/events', {
        headers: { authorization: `Bearer ${TOKEN}`, accept: 'text/event-stream' },
        signal: ctl.signal,
      });
    } catch {
      fail(new ApiError(0, 'offline', t('Cannot reach the Local API — is the server still running?')));
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      fail(new ApiError(res.status, data.error?.code ?? 'unknown', data.error?.message ?? res.statusText));
      return;
    }

    // SSE frame: blocks are separated by a blank line; inside a block are
    // "event: <name>" and "data: <json>". A block starting with ":" is a heartbeat,
    // only there to keep the connection alive, so it is skipped.
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (/^event: *profiles$/m.test(block)) {
            // A broken frame must not cut the whole stream: drop that frame and wait for the next
            // one; every event carries the full state, so nothing is lost.
            try {
              // `reason` says why the server pushed ('start', 'proxy', 'tick'...).
              const d = JSON.parse(/^data: *(.*)$/m.exec(block)[1]);
              onProfiles?.(toViews(d.profiles), d.reason ?? null);
            } catch {}
          } else if (/^event: *proxies$/m.test(block)) {
            // The proxy store travels in its OWN event, and only when the store changes. It almost never
            // changes, so stuffing it into the two-second `profiles` beat would be wasteful.
            try {
              const d = JSON.parse(/^data: *(.*)$/m.exec(block)[1]);
              onProxies?.(d.proxies.map(toProxyView));
            } catch {}
          } else if (/^event: *engines$/m.test(block)) {
            // Progress of the fingerprint-chromium download (about once per percent).
            try {
              onEngines?.(JSON.parse(/^data: *(.*)$/m.exec(block)[1]).engines);
            } catch {}
          } else if (/^event: *credentials$/m.test(block)) {
            // Credential store: only metadata and assignment state, never a password.
            try {
              onCredentials?.(JSON.parse(/^data: *(.*)$/m.exec(block)[1]));
            } catch {}
          }
        }
      }
      fail(new ApiError(0, 'offline', t('Status stream closed — is the server still running?')));
    } catch {
      fail(new ApiError(0, 'offline', t('Cannot reach the Local API — is the server still running?')));
    }
  })();

  return { close: () => ctl.abort() };
}

// --- Workflow ---------------------------------------------------------------
// A workflow is a recorded sequence of actions that can be replayed without an LLM.
// Returns the API shape as is: nothing to convert for the UI.
const wfPath = (name) => `/workflows/${encodeURIComponent(name)}`;
// --- Engines (fingerprint-chromium is downloaded on first launch) ---
export const listEngines = () => call('GET', '/engines').then((d) => d.engines);
export const installEngine = (id) => call('POST', `/engines/${encodeURIComponent(id)}/install`);
// External engines: browsers the user installed and registered by path. Outis launches them, never installs them.
export const createEngine = (body) => call('POST', '/engines', body);
export const patchEngine = (id, body) => call('PATCH', `/engines/${encodeURIComponent(id)}`, body);
export const deleteEngine = (id) => call('DELETE', `/engines/${encodeURIComponent(id)}`);

export const MANAGED_ENGINE = 'fingerprint-chromium';

/**
 * Where the Add engine form sends people to get a browser: each project's own GitHub page. Outis downloads none of
 * them; a link is all it offers.
 */
export const ENGINE_DOWNLOADS = [
  { name: 'CloakBrowser', url: 'https://github.com/CloakHQ/CloakBrowser' },
  { name: 'ShardBrowser', url: 'https://github.com/ProxyShard/ShardBrowser' },
];
const ALL_PLATFORMS = ['macos', 'windows', 'linux'];

/** A textarea of flags, one per line, as the list the API takes. */
export const parseEngineArgs = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * What the profile form may show for an engine: the managed one takes every device setting; an external one only those
 * its args have a placeholder for, and only its platforms. An engine missing from the list shows nothing to set.
 */
export function engineSpec(engines, id) {
  if (!id || id === MANAGED_ENGINE) {
    return {
      id: MANAGED_ENGINE, label: MANAGED_ENGINE, external: false,
      fields: ['fpPlatform', 'fpSeed', 'fpPlatformVersion', 'fpCpuCores', 'fpBrand', 'fpKeepReal'], platforms: [...ALL_PLATFORMS],
    };
  }
  const e = engines?.find?.((x) => x.id === id && x.kind === 'external');
  return e
    ? { id, label: e.label, external: true, fields: [...e.fields], platforms: [...e.platforms] }
    : { id, label: id, external: true, fields: [], platforms: [] };
}

/**
 * The engine field of the New profile form. It always shows, even with only fingerprint-chromium, so people learn
 * they can run a browser they installed themselves (`addEngine` offers the way to the Engines page). A copy (`fixed`)
 * shows its template's engine without letting it change.
 */
export function engineSelect(engines, { value = MANAGED_ENGINE, fixed = false } = {}) {
  // null = GET /engines has not answered yet: not the same as "no external engine".
  const known = Array.isArray(engines);
  const externals = (engines ?? []).filter((e) => e.kind === 'external');
  const options = [
    { value: MANAGED_ENGINE, label: t('fingerprint-chromium (default)') },
    ...externals.map((e) => ({ value: e.id, label: t('{0} (external, managed by you)', e.label) })),
  ];
  // A copy shows its template's engine even if it left the list; anything else falls back to the default rather than
  // offering a choice the server would refuse.
  if (!options.some((o) => o.value === value)) {
    if (fixed) options.push({ value, label: value });
    else value = MANAGED_ENGINE;
  }
  const noExternal = known && !externals.length;
  const hint = fixed
    ? t('A copy runs on the same engine as the profile it copies.')
    : noExternal
      ? t('To run a browser you installed yourself, such as CloakBrowser, add it under Engines first.')
      : value !== MANAGED_ENGINE
        ? t('Outis launches this browser but does not install, update or vouch for it. The engine cannot change after the profile is created.')
        : t('The engine cannot change after the profile is created.');
  return { value, options, disabled: fixed, hint, addEngine: !fixed && noExternal };
}

/** The engine form -> the POST body (no `current`) or the PATCH body (only what changed). Checks speak early; the server checks again. */
export function engineBody(form, current = null) {
  const want = {
    label: String(form.label ?? '').trim(),
    bin: String(form.bin ?? '').trim(),
    args: parseEngineArgs(form.args),
    platforms: [...(form.platforms ?? [])],
  };
  if (!want.bin) return { body: {}, error: t('Enter the path to the browser executable.') };
  if (!want.platforms.length) return { body: {}, error: t('Pick at least one platform.') };
  if (!current) {
    const id = String(form.id ?? '').trim();
    if (!id) return { body: {}, error: t('Enter an engine id.') };
    return { body: { id, ...(want.label ? { label: want.label } : {}), bin: want.bin, args: want.args, platforms: want.platforms }, error: null };
  }
  const body = {};
  for (const [k, v] of Object.entries(want)) {
    if (k === 'label' && !v) continue;
    if (JSON.stringify(current[k]) !== JSON.stringify(v)) body[k] = v;
  }
  return { body, error: null };
}

/**
 * What the banner above the profile list says about the engine, or null when there is nothing to say (installed, or
 * the status has not loaded yet). `action` is the button to show, if any.
 */
export function engineBanner(engines) {
  const fp = engines?.find?.((e) => e.id === 'fingerprint-chromium');
  if (!fp) return null;
  const v = fp.version ?? '';
  if (fp.state === 'downloading') {
    return {
      tone: 'info',
      title: t('Downloading fingerprint-chromium {0}', v),
      detail: t('{0} / {1} · Profiles open once it finishes.', formatBytes(fp.received), formatBytes(fp.total)),
      pct: fp.total ? Math.floor((fp.received * 100) / fp.total) : 0,
      action: null,
    };
  }
  if (fp.state === 'extracting') {
    return { tone: 'info', title: t('Installing fingerprint-chromium {0}', v), detail: t('Unpacking…'), pct: 100, action: null };
  }
  if (fp.state === 'error') {
    return {
      tone: 'error',
      title: fp.source === 'env' ? t('FP_CHROMIUM_BIN points at the wrong place') : t('Could not download fingerprint-chromium'),
      detail: fp.error ?? '',
      pct: null,
      action: fp.source === 'env' ? null : 'retry',
    };
  }
  if (fp.state === 'missing') {
    return {
      tone: 'info',
      title: t('fingerprint-chromium is not installed'),
      detail: t('This engine gives each profile its own device fingerprint. Profiles cannot open without it.'),
      pct: null,
      action: 'download',
    };
  }
  if (fp.state === 'unsupported') {
    return {
      tone: 'error',
      title: t('There is no fingerprint-chromium build for this machine'),
      detail: t('Profiles cannot open until FP_CHROMIUM_BIN points at your own build.'),
      pct: null,
      action: null,
    };
  }
  return null;
}

export const listWorkflows = () => call('GET', '/workflows').then((d) => d.workflows);
export const getWorkflow = (name) => call('GET', wfPath(name));
export const deleteWorkflow = (name) => call('DELETE', wfPath(name));
export const runWorkflow = (id, name, params) =>
  call('POST', `/profiles/${encodeURIComponent(id)}/workflows/${encodeURIComponent(name)}/run`, { params });

// --- Proxy ------------------------------------------------------------------
// Shared proxy list: a profile points at a proxy by `proxyId` instead of
// carrying the whole URL line.
//
// `url` only travels in the write direction. The server never returns the password (the record
// only has scheme/host/port/user/hasPassword), so to display it we put it back together,
// see toProxyView(). Pouring the readable record into a form and sending it back unchanged is the surest
// way to replace the real password with asterisks, the same trap met in the proxy
// field of the drawer.
const pxPath = (id) => `/proxies/${encodeURIComponent(id)}`;
export const listProxies = () => call('GET', '/proxies').then((d) => d.proxies.map(toProxyView));
export const createProxy = (body) => call('POST', '/proxies', body).then(toProxyView);
export const patchProxy = (id, body) => call('PATCH', pxPath(id), body).then(toProxyView);
export const deleteProxy = (id) => call('DELETE', pxPath(id));
// Returns the measurement result { ok, ip, country, timezone, ms, error } as is; it is not a
// proxy shape, so it does not go through toProxyView.
export const testProxy = (id) => call('POST', `${pxPath(id)}/test`);

// --- Credential store -----------------------------------------------------
// The UI never receives a password or a TOTP secret through the list. Only two paths return the real
// value: `revealCredential` (needs the vault password, the server limits the number of wrong attempts) and the TOTP code, valid for 30 seconds.
const credPath = (id) => `/credentials/${encodeURIComponent(id)}`;
/** { vault, credentials } — `credentials` is null while the vault is not open. */
export const listCredentials = () => call('GET', '/credentials');
export const createCredential = (body) => call('POST', '/credentials', body);
export const patchCredential = (id, body) => call('PATCH', credPath(id), body);
export const deleteCredential = (id) => call('DELETE', credPath(id));
export const credentialTotp = (id) => call('GET', `${credPath(id)}/totp`);
export const revealCredential = (id, field, password) => call('POST', `${credPath(id)}/reveal`, { field, password });
export const clearCredentialFlag = (id) => call('POST', `${credPath(id)}/clear-flag`);
export const clearBinding = (id, profile) => call('POST', `${credPath(id)}/bindings/${encodeURIComponent(profile)}/clear`);
export const markLoggedIn = (id, profile) =>
  call('POST', `${credPath(id)}/bindings/${encodeURIComponent(profile)}/report`, { status: 'logged_in' });
export const totpPreview = (secret) => call('POST', '/totp/preview', { secret });
export const vaultAction = (action, body = {}) => call('POST', `/vault/${action}`, body);

// Install Outis MCP into AI apps (Claude, Codex, Gemini, Cursor...). The server writes each client's
// config file; the page only chooses the client by id.
// Skill states where the skill lives in a folder Outis writes (not uploaded, not unsupported).
export const SKILL_ON_DISK = new Set(['installed', 'outdated', 'absent']);

/** One state for an app: MCP installed but the skill missing or old still needs an update. */
export function mcpRowState(c) {
  const sk = c.skill?.state;
  return c.state === 'installed' && SKILL_ON_DISK.has(sk) && sk !== 'installed' ? 'outdated' : c.state;
}

/**
 * Whether Outis is connected to an AI app, from GET /mcp-clients. Without the MCP server and the skill no AI can use
 * Outis, and nothing else in the UI says so, so the page keeps asking until ONE app has both. `level`:
 *   missing  no app has it (`apps` = the ones found on this computer)
 *   skill    MCP is in, but none of those apps (`apps`) has the skill
 *   update   set up, but `apps` hold an older copy or one that points at another Outis
 *   ok       nothing to say
 * null = not loaded yet.
 */
export function mcpSetup(d) {
  if (!d) return null;
  const names = (list) => list.map((c) => c.name);
  const has = d.clients.filter((c) => c.state === 'installed' || c.state === 'outdated');
  if (has.length && has.every((c) => c.skill?.state === 'absent')) return { level: 'skill', apps: names(has) };
  // `seen`: an AI app has already called Outis, so one was set up by hand where Outis cannot look.
  if (!has.length && !d.seen) return { level: 'missing', apps: names(d.clients.filter((c) => c.detected)) };
  const old = has.filter((c) => mcpRowState(c) === 'outdated');
  return old.length ? { level: 'update', apps: names(old) } : { level: 'ok', apps: [] };
}

export const listMcpClients = () => call('GET', '/mcp-clients');
export const installMcpClient = (id) => call('POST', `/mcp-clients/${encodeURIComponent(id)}/install`);
export const uninstallMcpClient = (id) => call('DELETE', `/mcp-clients/${encodeURIComponent(id)}`);
// Only the Outis skill (for a client whose MCP config file Outis will not overwrite), and the skill as a zip for
// apps that take uploaded skills (Claude Desktop).
export const installMcpSkill = (id) => call('POST', `/mcp-clients/${encodeURIComponent(id)}/skill`);
export const mcpSkillZip = (id) => call('GET', `/mcp-clients/${encodeURIComponent(id)}/skill-zip`);

/** Domains filled in automatically when the origins box is left empty. Keep in sync with KNOWN_SERVICES in vault.mjs. */
export const SERVICE_ORIGINS = {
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

/** State of a profile x credential assignment -> label and colour. */
export const LOGIN_STATUS = {
  logged_in: { label: 'Logged in', tone: 'running' },
  logged_out: { label: 'Logged out', tone: 'neutral' },
  checkpoint: { label: 'Checkpoint', tone: 'warn', human: true },
  captcha: { label: 'Captcha', tone: 'warn', human: true },
  needs_verification: { label: 'Needs verification', tone: 'warn', human: true },
  wrong_password: { label: 'Wrong password', tone: 'error' },
  disabled: { label: 'Disabled', tone: 'error' },
  failed: { label: 'Login failed', tone: 'error' },
};

// -----------------------------------------------------------------------------
// Converting the API shape to the shape the UI needs
//
// The API returns raw data (sizeBytes, lastOpenedAt, wsUrl, a proxy with the password masked);
// components want strings ready to display. The conversion lives right here, so when the API
// changes only this file needs editing.
// -----------------------------------------------------------------------------

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const initialsOf = (name) => {
  // By what a person sees as one character: an emoji or a flag is several code points. The joiners and marks that hold
  // them together must not split a word either.
  const letters = (s) => [...GRAPHEMES.segment(s)].map((g) => g.segment);
  const words = name.split(/[^\p{L}\p{N}\p{S}\p{M}\u200D\u{E0020}-\u{E007F}]+/u).filter(Boolean).map(letters);
  const take = words.length >= 2 ? words[0][0] + words[1][0] : letters(name).slice(0, 2).join('');
  return take.toUpperCase();
};

export function formatBytes(n) {
  if (n == null) return '—';
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) (v /= 1000), i++;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function relativeTime(iso) {
  if (!iso) return t('not started');
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60e3) return t('just now');
  const mins = Math.round(diff / 60e3);
  if (mins < 60) return t('{0} min ago', mins);
  const hours = Math.round(mins / 60);
  if (hours < 24) return t('{0} h ago', hours);
  const days = Math.round(hours / 24);
  return days === 1 ? t('yesterday') : t('{0} d ago', days);
}

export function uptimeOf(startedAt) {
  if (!startedAt) return '—';
  const s = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** The DevTools port is inside wsUrl: ws://127.0.0.1:PORT/devtools/browser/... */
const portOf = (wsUrl) => (wsUrl ? (/:(\d+)\//.exec(wsUrl)?.[1] ?? null) : null);

/** Region of a locale: "en-GB" -> "GB". Used when the API does not know the exit IP's country yet. */
const regionOf = (locale) => {
  if (!locale || locale === 'auto') return null;
  try {
    return new Intl.Locale(locale).maximize().region ?? null;
  } catch {
    return null;
  }
};

/** Proxy with the password masked -> "host:port" for display. */
function proxyHostPort(proxy) {
  if (!proxy) return null;
  try {
    const u = new URL(proxy);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return proxy;
  }
}

/** Splits the masked proxy into parts to pour into the form in the drawer. */
export function proxyParts(proxy) {
  if (!proxy) return { type: 'SOCKS5', host: '', port: '', user: '' };
  try {
    const u = new URL(proxy);
    return {
      type: u.protocol.startsWith('socks') ? 'SOCKS5' : 'HTTP',
      host: u.hostname,
      port: u.port,
      user: decodeURIComponent(u.username ?? ''),
    };
  } catch {
    return { type: 'SOCKS5', host: '', port: '', user: '' };
  }
}

// How healthy the proxy path is, based on the last 60 seconds.
//
// A few percent of failed CONNECTs is normal: measured, 40/889 failures all
// fell on ad domains (ads.yieldmo.com, visitor.omnitagjs.com...) that the upstream
// refuses to open, while every page the user visits still loads fully. Showing red for
// that would be lying in the opposite direction. So:
//   'noise'  — some failures but most still open: no nagging, only noted in the drawer
//   'flaky'  — half or more fail: yellow
//   'down'   — failures and nothing ever opens: red
//
// The raw message has the form `target:port -> reason`, so to get the error code you must cut after the
// arrow, otherwise you pick up port 443.
export function proxyIssue(s) {
  const fails = s?.proxyFailedRecent ?? 0;
  if (!fails) return null;
  const oks = s.proxyOkRecent ?? 0;
  const rate = fails / (fails + oks);
  const level = oks === 0 ? 'down' : rate >= 0.5 ? 'flaky' : 'noise';

  const raw = s.proxyLastError ?? '';
  const after = raw.split(' -> ').slice(1).join(' -> ');
  const code = after.match(/HTTP\/[\d.]+\s+(\d{3})/)?.[1];
  const reason = code ? t('proxy returned {0}', code) : t('proxy unreachable');
  const short = level === 'down' ? reason : t('proxy is flaky');

  return {
    level,
    fails,
    oks,
    hosts: s.proxyHosts ?? [],
    short,
    label: t('{0} · {1}/{2} attempts in a minute', short, fails, fails + oks),
    detail: raw,
  };
}

/** Every profile in the order people look for them: by name ("shop 2" before "shop 10"), temporary ones last. */
const toViews = (profiles) =>
  profiles
    .map(toView)
    .sort((a, b) => !!a.temporary - !!b.temporary || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

export function toView(p) {
  const s = p.session;
  const name = p.name ?? p.id;
  const country = s?.country ?? regionOf(s?.locale ?? p.locale);
  // Two ways out, one display cell: the profile's own proxy (`proxy`) or a proxy
  // taken from the store (`proxyRef`, with the password already masked by the server). Reading only `proxy`
  // would make a profile that uses the store show "No proxy" while it has a proxy.
  const route = p.proxy ?? p.proxyRef ?? null;
  // `proxyId` points at a proxy that has been deleted from the store. This profile will not
  // open, so say so instead of silently showing "no proxy".
  const mat = !!p.proxyId && !p.proxyRef;
  const hasProxy = !!(p.proxy || p.proxyId);
  const hostPort = proxyHostPort(route);
  const exit = s?.exitIp && s.exitIp !== hostPort?.split(':')[0] ? ` → ${s.exitIp}` : '';

  return {
    ...p,
    initials: initialsOf(name),
    name,
    proxyCountry: country ?? '??',
    proxyUrl: route,
    proxyMissing: mat,
    proxySummary: mat
      ? t('proxy "{0}" is no longer in the store', p.proxyId)
      : hostPort
        ? `${country ? country + ' · ' : ''}${hostPort}${exit}`
        : t('No proxy'),
    // `auto` now has two meanings depending on whether the profile has a proxy, so the label must say which
    // one; a bare "auto" leaves the reader guessing.
    timezoneLabel: s?.timezone ?? (p.timezone === 'auto' ? (hasProxy ? t('auto (from the proxy)') : t('auto (from this machine)')) : (p.timezone ?? t('from this machine'))),
    localeLabel: s?.locale ?? (p.locale === 'auto' ? (hasProxy ? t('auto (from the proxy)') : t('auto (from this machine)')) : (p.locale ?? t('from this machine'))),
    // A temporary profile has nothing on disk to count, and "never opened" would be wrong: it is running.
    diskSize: p.temporary ? t('not saved') : formatBytes(p.sizeBytes) + (p.archived ? ' ' + t('(archived)') : ''),
    lastOpened: p.temporary ? t('deleted when stopped') : relativeTime(p.lastOpenedAt),
    debugPort: portOf(s?.wsUrl),
    wsUrl: s?.wsUrl ?? null,
    ramMb: s?.rssBytes == null ? null : Math.round(s.rssBytes / 1e6),
    cpuPct: s?.cpuPct == null ? null : `${s.cpuPct.toFixed(1)}%`,
    uptime: uptimeOf(s?.startedAt),
    processes: s?.processes ?? null,
    proxyIssue: proxyIssue(s),
    proxyOpened: s?.proxyOpened ?? null,
    frozen: s?.frozen ?? false,
    // false on Windows (no SIGSTOP); an older server does not send it, and it could freeze.
    freezable: s?.freezable ?? true,
  };
}

// --- UI shape of a proxy ------------------------------------------------------

/** The schemes the forwarder can open. Keep in sync with launcher.mjs, and do not widen it here
 *  and let the server refuse later; the user only finds out after typing it all. */
const SCHEME_PROXY = ['socks5', 'socks5h', 'http'];

/**
 * What the user typed after the last colon of `host:port`, raw, or `null` when
 * no port was typed. Also works on strings `new URL()` has already rejected, which is when it is needed.
 *
 * IPv6 must be inside `[]`, so the port's colon is only looked for AFTER the `]`; otherwise
 * `socks5://[::1]` is read as port ":1".
 */
const typedPort = (raw) => {
  const hostPort = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0].split('@').pop();
  const from = hostPort.startsWith('[') ? hostPort.indexOf(']') + 1 : 0;
  const i = hostPort.indexOf(':', from);
  return i === -1 ? null : hostPort.slice(i + 1);
};

/**
 * Shape error of a proxy URL, or `null` if it is usable.
 *
 * The client-side check is only there to speak early and speak in the user's language; the server still checks again and
 * the server's word is final (the caller must show both).
 */
/**
 * The fingerprint fields of the profile form as a request body. With no `current` (creating) only the filled fields
 * are sent; with `current` (editing) only the changed ones, an emptied field as null so the server clears it.
 * Returns { body, error }; `error` is a message to show instead of sending.
 */
export function fpChanges(form, current = null) {
  const seed = String(form.fpSeed ?? '').trim();
  const version = String(form.fpPlatformVersion ?? '').trim();
  if (seed && !/^\d+$/.test(seed)) return { body: {}, error: t('The fingerprint seed must be a whole number.') };
  if (version && !/^\d{1,2}(\.\d{1,3}){0,2}$/.test(version)) return { body: {}, error: t('The OS version looks like 15.2.0.') };
  const cores = String(form.fpCpuCores ?? '');
  const want = {
    fpPlatform: form.fpPlatform || null,
    fpSeed: seed ? Number(seed) : null,
    fpPlatformVersion: version || null,
    fpCpuCores: cores ? Number(cores) : null,
    fpBrand: form.fpBrand || null,
    fpKeepReal: form.fpKeepReal?.length ? [...form.fpKeepReal] : null,
  };
  const body = {};
  for (const [k, v] of Object.entries(want)) {
    // A field the form did not show (an external engine cannot take it, or the engine list is still loading) is left
    // as it is: reading it as "cleared" would quietly give the profile a new device.
    if (form[k] === undefined) continue;
    if (!current) {
      if (v !== null) body[k] = v;
      continue;
    }
    const had = k === 'fpKeepReal' ? (current[k]?.length ? current[k] : null) : (current[k] ?? null);
    if (JSON.stringify(had) !== JSON.stringify(v)) body[k] = v;
  }
  return { body, error: null };
}

/** The UI sentence for a device-check code from the server (fpCheck), or null for a code it does not know. */
export function fpText(code) {
  const text = {
    real_gpu_other_os: () => t('This machine\'s real GPU does not fit the chosen OS: turn off "Real GPU" or choose this machine\'s OS.'),
    os_version_mismatch: () => t('The chosen OS has no such version (for example macOS 15.2.0, Windows 19.0.0, Linux 6.8.0).'),
    platform_not_host: () => t('Sites are told another OS, but the fonts, keyboard and GPU features stay this machine\'s: check pages spot it easily.'),
    timezone_not_auto: () => t('A fixed time zone behind a proxy: if the proxy changes country, it no longer matches the IP. Use auto.'),
    locale_not_auto: () => t('A fixed language behind a proxy: if the proxy changes country, it no longer matches the IP. Use auto.'),
  }[code];
  return text ? text() : null;
}

const FP_KEYS = ['fpPlatform', 'fpSeed', 'fpPlatformVersion', 'fpCpuCores', 'fpBrand', 'fpKeepReal'];
/**
 * Whether a PATCH would move a profile that already holds data (cookies, logins) to another device. Sites that know
 * the logged-in account then see it on a new device, so the UI asks first.
 */
export const deviceChangeRisk = (body, p) =>
  FP_KEYS.some((k) => k in body) && !!(p.sizeBytes > 0 || p.lastOpenedAt || p.archived);

// Core counts real machines have, plus the profile's own value when it is another one (set through the API).
const CPU_CORES = [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32];
export const cpuCoreChoices = (current) =>
  [...new Set([...CPU_CORES, ...(current ? [Number(current)] : [])])].sort((a, b) => a - b);

export function proxyUrlError(url) {
  const s = String(url ?? '').trim();
  if (!s) return t('Enter a proxy URL.');

  let u;
  try {
    u = new URL(s);
  } catch {
    // `new URL()` throws exactly ONE generic error for every kind of mistake. Printing "the right form is
    // socks5://[user:pass@]host:port" again is useless and sometimes harmful: someone who pastes the sample
    // string `http://user:pass@host:port` as is will see an error that looks identical to what they just
    // typed and not understand what is wrong. So we guess a few common mistakes and name them.
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return t('Missing {0}:// at the start.', SCHEME_PROXY[0]);
    const port = typedPort(s);
    if (port !== null && !/^\d+$/.test(port)) return t('The port must be a number, got "{0}".', port);
    if (port !== null) return t('The port must be between 1 and 65535.');
    return t('Cannot read the URL. Expected: socks5://[user:pass@]host:port');
  }

  const scheme = u.protocol.replace(/:$/, '');
  if (!SCHEME_PROXY.includes(scheme)) return t('Only {0} is accepted', SCHEME_PROXY.map((x) => x + '://').join(', '));
  if (!u.hostname) return t('Missing host.');
  if (!u.port) return t('Missing port. Expected: socks5://[user:pass@]host:port');
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return t('The port must be between 1 and 65535.');
  // `http://host:8080/` is a habitual way to type it, accept it; a real path is not accepted,
  // since the forwarder only connects to host:port and anything after that is silently dropped.
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return t('Drop the path after the port.');
  if (u.username === '' && u.password !== '') return t('A password needs a username.');
  if (s.includes('@') && u.username !== '' && u.password === '' && /:[^@/]*@/.test(s)) {
    return t('The password is empty. Drop the ":" if the proxy needs none.');
  }
  return null;
}

/**
 * API proxy record -> the shape the UI needs.
 *
 * The password is always `***`: the server does not send it back, and one should not guess either that
 * "no user means no password"; `hasPassword` is the source of truth.
 */
export function toProxyView(px) {
  const auth = px.user ? `${px.user}${px.hasPassword ? ':***' : ''}@` : '';
  const last = px.lastTest ?? null;

  return {
    ...px,
    name: px.label || px.id,
    endpoint: `${px.scheme}://${auth}${px.host}:${px.port}`,
    usedBy: px.usedBy ?? [],
    lastTest: last,
    testAgo: last ? relativeTime(last.at) : null,
    // One line that reads well: exit IP · country · time zone. Any missing part is dropped
    // rather than putting a "—" in the middle, which looks like an error.
    testSummary: !last
      ? t('never measured')
      : last.ok
        ? [last.ip, last.country, last.timezone].filter(Boolean).join(' · ')
        : (last.error ?? t('cannot connect')),
    testMs: last?.ms == null ? null : `${last.ms} ms`,
    testTone: !last ? 'neutral' : last.ok ? 'running' : 'error',
  };
}
import { t } from './i18n.mjs';
