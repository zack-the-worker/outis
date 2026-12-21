// Local API: manage and control profiles over HTTP, listening on 127.0.0.1 only.
// Run: node src/api/api.mjs    (default port 7777, override with PORT)
//
// This file serves /profiles, /temp-profiles and /events and owns the server; every other route lives with its feature
// and is mounted here: src/engine/routes.mjs (/engines), src/proxy/routes.mjs (/proxies), src/workflow/routes.mjs
// (/workflows, workflow runs, downloads), src/credential/routes.mjs (/vault, /credentials, /totp, type-secret) and
// src/mcp/routes.mjs (/mcp-clients). The table below is the one list of every route: keep it in step with them.
//
//   GET    /profiles               list profiles with their status
//   POST   /profiles               create a profile  { name, engine?, proxy?, proxyId?, timezone?, locale?, fpPlatform?, fpSeed?, fpPlatformVersion?,
//                                  fpCpuCores?, fpBrand?, fpKeepReal?, compress?, reopenLast?, headless?, template? }
//                                  fp* = the device the site sees: fpPlatform macos|windows|linux, fpSeed (picks memory, GPU,
//                                  CPU cores, OS version, audio noise), fpPlatformVersion "15.2.0", fpCpuCores 1-128,
//                                  fpBrand Chrome|Edge, fpKeepReal ["audio","gpu"] = leave those at the machine's real value.
//                                  An impossible device (real GPU under another OS, an OS version that OS never reports) is
//                                  400 invalid_config with error.details.reason; the view lists easy-to-spot settings in fpWarnings
//                                  engine = the browser it runs on, fixed for good: "fingerprint-chromium" (default, omitted
//                                  from the view's config but shown as view.engine) or the id of an external engine registered
//                                  under /engines. An external engine only takes the fp* fields its args have a placeholder for
//                                  and the platforms it lists (400 invalid_config otherwise); fpBrand/fpKeepReal are
//                                  fingerprint-chromium only. Unknown engine: 400 invalid_config
//                                  template = name of an existing profile; its contents are cloned copy-on-write into the new profile.
//                                  A clone runs on its template's engine (400 template_engine if `engine` names another)
//                                  reopenLast = reopen the last web page when the profile opens (default true; false clears the remembered URL)
//                                  headless = open with no window (default false); the screen is kept as with a window,
//                                  see headless.mjs
//                                  name = what people see: 1-64 characters on one line, spaces and accents allowed. The id
//                                  is the name itself when it is letters, digits, "_", "." and "-" (starting with a letter
//                                  or digit), else a folder-safe form of it ("Facebook Shop 1" -> "facebook-shop-1"); read it
//                                  from the reply. 400 invalid_name; 409 exists when another profile has that name or id
//                                  (case ignored)
//   GET    /profiles/:id           one profile { id, name, ... }
//   PATCH  /profiles/:id           edit the config   { name?, proxy?, proxyId?, timezone?, locale?, fp*?, compress?, reopenLast?, headless? }, null clears a field.
//                                  name renames the profile, also while it runs; its id, data and fingerprint stay (null =
//                                  back to the id). Same rules and errors as POST
//                                  The engine cannot change: an `engine` other than the current one is 400 engine_fixed
//   POST   /profiles/:id/reset-fingerprint   a brand-new device { clearData? }: new fpSeed (in another seed-mod-3 group), the
//                                  other fp* overrides dropped, fpPlatform/proxy/timezone/locale kept. clearData=true also
//                                  empties cookies, sessions and history (downloads stay). 409 running while it is open, 409 temporary for a temp profile,
//                                  400 when the profile's external engine has no {seed} placeholder
//   POST   /profiles/:id/start     open the profile, returns the CDP endpoint in session.wsUrl
//                                  optional body { headless? } overrides the setting for this launch only; session.headless
//                                  is the mode it really runs in. 409 running_other_mode if it is already open in the other mode,
//                                  unless the body has reopen: true: then it is closed and reopened in the asked mode on the
//                                  page it showed (saved profiles only, 409 temporary otherwise, 409 frozen while frozen;
//                                  cookies are kept, other tabs are not reopened)
//   POST   /profiles/:id/stop      close the profile
//   DELETE /profiles/:id           delete the profile entirely (directory + archive + download folder + config); it must be closed first
//   POST   /profiles/:id/netcheck  measure the network layer of a profile that is OPEN: exit IP, timezone, WebRTC
//   POST   /profiles/:id/freeze    SIGSTOP the whole process tree (an idle profile stops using CPU); macOS/Linux only,
//                                  501 not_supported on Windows (session.freezable says which)
//   POST   /profiles/:id/unfreeze  SIGCONT to resume
//   GET    /profiles/:id/downloads the profile's download folder { dir, files: [{ name, path, size, modifiedAt, complete }] },
//                                  newest first; complete=false while Chrome is still writing (*.crdownload).
//                                  Saved profiles download into <data>/downloads/<id>, temporary ones into their own folder.
//
//   POST   /temp-profiles          open a temporary profile RIGHT NOW { engine?, proxy?, proxyId?, timezone?, locale?, fp*?, windowSize?, headless? }
//                                  the name "tmp-xxxxxxxx" is generated by the server; fingerprint seed + window size are random if not given;
//                                  timezone/locale default to "auto". Not written to profiles.json; shown in GET /profiles
//                                  (temporary: true) only while running; stop (or DELETE) closes it and removes its directory entirely.
//                                  PATCH returns 409. Names starting with "tmp-" are rejected by POST /profiles.
//
//   GET    /version                { version } — the running app version (package.json)
//   GET    /events                 SSE stream pushing the state of every profile (see the "Event stream" section);
//                                  also an `engines` event (the GET /engines body) on every step of the fingerprint-chromium
//                                  download and after an external engine is added, edited or removed
//
//   GET    /engines                { engines: [{ id: "fingerprint-chromium", kind: "managed", state, version, received?, total?,
//                                  error?, source?, bin? }, ...external] }, state = installed | missing |
//                                  downloading | extracting | error | unsupported (no build for this OS/CPU).
//                                  An external entry: { id, kind: "external", label, bin, args, platforms, fields, state:
//                                  found | missing, usedBy: [profile ids] }; fields = the fp* settings its args can take
//   POST   /engines                register an external engine the user installed { id, label?, bin, args?, platforms? }: 201.
//                                  bin is an absolute path to an existing executable; args are flags with placeholders
//                                  {seed} {platform} {platformVersion} {cpuCores} {timezone} {locale}; flags Outis sets itself
//                                  (user-data-dir, proxy, remote debugging, headless...) and flags that start another
//                                  program (--renderer-cmd-prefix, --gpu-launcher...) are refused. 400 invalid_engine,
//                                  409 exists. Outis never downloads, updates or checks an external engine
//   PATCH  /engines/:id            edit { label?, bin?, args?, platforms? }; dropping a placeholder or platform that profiles
//                                  use is 400 invalid_engine. 404 not_found
//   DELETE /engines/:id            forget an external engine (the browser stays installed); 409 engine_in_use with
//                                  error.details.usedBy while profiles run on it
//   POST   /engines/fingerprint-chromium/install   start (or retry) the download in the background: 202 + status.
//                                  The build is pinned and sha256-checked (engines.mjs); the server also starts it by
//                                  itself on launch when the engine is missing, unless OUTIS_FP_AUTO_INSTALL=0.
//                                  Any other id: 404 not_installable
//
//   GET    /proxies                shared proxy store (never returns passwords)
//   POST   /proxies                add         { id, url, label?, note? }
//   GET    /proxies/:id            one proxy
//   PATCH  /proxies/:id            edit        { label?, url?, note? }
//   DELETE /proxies/:id            delete (409 if a profile still uses it)
//   POST   /proxies/:id/test       open a temporary path, ask for the exit IP, close it again (4 at a time, then 429 busy)
//   GET    /workflows              list workflows (name, description, parameters, step count)
//   GET    /workflows/:name        one workflow with its steps
//   PUT    /workflows/:name        overwrite   { description?, steps: [...] }
//   DELETE /workflows/:name        delete
//   POST   /profiles/:id/workflows/:name/run   run a workflow on an open profile  { params? }
//                                  writeData writes into <data>/exports; waitDownload and http saveTo use the download folder
//   POST   /profiles/:id/type-secret  type a credential into an element (called by MCP; the value is never returned)
//
//   GET    /vault                  credential vault status (uninitialized | locked | unlocked, mode)
//   POST   /vault/setup|unlock|lock|password|remove-password|mode|autolock|export|import
//   GET    /credentials            list credentials (never includes passwords/TOTP secrets) + assignment status
//   POST   /credentials            add         { id, service, label?, origins?, username?, password?, totp?, fields?, note? }
//                                   fields = [{ name, value, secret? }] — arbitrary fields, e.g. an API key
//   GET|PATCH|DELETE /credentials/:id
//   GET    /credentials/:id/totp   current TOTP code (a live code for one period; the secret never leaves)
//   POST   /credentials/:id/reveal { field, password } — field: password | username | <arbitrary field>;
//                                   needs the vault password, with a limit on wrong attempts
//   POST   /credentials/:id/clear-flag            wrong-password / disabled flag has been handled
//   POST   /credentials/:id/bindings/:profile/clear  the checkpoint on that profile has been handled
//   POST   /credentials/:id/bindings/:profile/report {status,note?}  the user or an agent reports a recognised login status
//   POST   /totp/preview           { secret } -> current code, nothing is stored
//
//   GET    /mcp-clients            AI apps that can install Outis's MCP and skill (Claude, Codex, Gemini, Cursor...):
//                                  config file path, status (absent|installed|outdated|unreadable|manual),
//                                  `skill` = { state: installed|outdated|absent|upload|unsupported|unavailable, path },
//                                  a config snippet to paste by hand (the "other" entry also has a `prompt` to paste into the AI's chat);
//                                  plus `spec` = the command that runs mcp.mjs, as it will be written, and `seen` = an MCP
//                                  server has called this API before (header x-outis-client: mcp), kept in <data>/.mcp-seen
//   POST   /mcp-clients/:id/install   copy the Outis skill into that client's skills folder (if it has one), then
//                                  add/update the "outis" entry in its config file
//   POST   /mcp-clients/:id/skill     copy only the skill (for a config file Outis will not overwrite)
//   GET    /mcp-clients/:id/skill-zip { name, base64 } — the skill as a zip, to upload into Claude Desktop
//   DELETE /mcp-clients/:id           remove the "outis" entry (all other entries are kept) and the skill copy
//                                  No token is written to any file: mcp.mjs reads .api-token from OUTIS_DATA_DIR.
//
// A workflow is a recorded sequence of actions that can be replayed WITHOUT an LLM — see workflow.mjs.
//
// Whoever can call this API controls every browser and can read their cookies, so:
// every request needs "Authorization: Bearer <token>", Host must be 127.0.0.1/localhost (blocks DNS rebinding),
// the body must be application/json (a foreign web page cannot send that type without a CORS preflight),
// and the server sends no CORS headers.
//
// With `ui: true` (or the --ui flag when run directly) the server also serves the page in ui/ at GET /.
// The page is on the SAME ORIGIN as the API so CORS need not be opened, and the token is injected straight into index.html.
// Injecting the token this way loosens nothing: anyone who can read this page can already run code under the same account,
// which means they can read the .api-token file (mode 600) too. A foreign web page in a browser cannot:
// a cross-origin fetch cannot read the body when the server sends no CORS headers, and the Host check blocks DNS rebinding.
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, readJson } from './http.mjs';
import { VERSION } from '../shared/version.mjs';
import { createEngineRoutes } from '../engine/routes.mjs';
import { createCredentialRoutes } from '../credential/routes.mjs';
import { createProxyRoutes } from '../proxy/routes.mjs';
import { createMcpRoutes } from '../mcp/routes.mjs';
import { createWorkflowRoutes } from '../workflow/routes.mjs';
import { probeNetwork, summarize } from '../proxy/netcheck.mjs';
import { Browser } from '../browser/browser.mjs';
import { createStore } from '../workflow/workflow.mjs';
import { createProxyStore } from '../proxy/proxies.mjs';
import { createVault, fileKeyAt, parseKek } from '../credential/vault.mjs';
import { createCredState } from '../credential/credstate.mjs';
import { canFreeze } from '../shared/platform.mjs';
import { portFile } from '../mcp/mcpinstall.mjs';
import { FP_ENGINE, createEngineInstaller } from '../engine/engines.mjs';
import { createEngineStore, fieldsOf } from '../engine/external.mjs';
import * as launcher from '../profile/launcher.mjs';
import * as data from '../workflow/data.mjs';
import { usageOf, signalTree } from './proctree.mjs';
import { serveUi } from './ui.mjs';

// Helpers kept apart: proctree.mjs (RAM/CPU of a profile's process tree, freezing it) and ui.mjs (serving the UI
// page). Each feature's routes live in src/<feature>/routes.mjs and are mounted in createApi below.
export { processTreeCache } from './proctree.mjs';

// Never return the proxy password.
const redact = (proxy) => proxy?.replace(/^(\w+:\/\/[^:@/]*):[^@]*@/, '$1:***@') ?? null;

const sameToken = (a, b) => {
  const [ha, hb] = [a, b].map((v) => createHash('sha256').update(String(v)).digest());
  return timingSafeEqual(ha, hb);
};


export function createApi({
  token,
  lib = launcher,
  ui = false,
  signal = signalTree,
  // The OS the server runs on; decides whether Freeze exists (no SIGSTOP on Windows). Injectable for tests.
  platform = process.platform,
  store = createStore(lib.DATA_ROOT ?? launcher.DATA_ROOT),
  // Built here and NOT taken from `lib.proxyStore`: the fake launcher in tests is made by
  // spreading the real module, so `lib.proxyStore` would point at the real DATA_ROOT and a test would overwrite the real
  // proxy store. A profile was lost in exactly this kind of leak (see docs/engineering-notes.md); do not repeat it.
  proxies = createProxyStore(lib.DATA_ROOT ?? launcher.DATA_ROOT, {
    usersOf: (pid) => lib.listProfileNames().filter((n) => lib.confOf(n)?.proxyId === pid).sort(),
  }),
  openBrowser = (wsUrl, opts) => Browser.open(wsUrl, opts),
  tickMs = 2000,
  beatMs = 15000,
  // Data layer for the loadData/http ops. Injectable so tests touch no disk and no network.
  dataLayer = data,
  // Lets the `http` op call 127.0.0.1. Off by default: if a workflow sent in by someone else can call
  // localhost, it can read every internal service on this machine. Enabled with OUTIS_HTTP_LOCAL=1,
  // i.e. a decision by whoever sets up the server, not by the workflow file.
  allowLocalHttp = process.env.OUTIS_HTTP_LOCAL === '1',
  // Credential vault. `osKek` is taken by the desktop shell from the OS keystore and sent over stdin; `envKek` comes from
  // OUTIS_VAULT_KEY. With neither, the vault opens with the vault password or — if the user chose
  // not to set a password — with the key in the `.vault-key` file next to the vault (see vault.mjs).
  osKek = null,
  envKek = null,
  vault = null,
  credState = null,
  // Limits wrong vault-password attempts on the Reveal button: anyone holding the token can call that endpoint.
  revealLimit = { max: 5, windowMs: 5 * 60_000 },
  // Proxy tests allowed to run at the same time (POST /proxies/:id/test); more get 429.
  maxProxyTests = 4,
  // Install MCP into AI apps: writes into config files in the user's home. Tests MUST inject
  // a copy pointing at a temp directory, or they would write into the real ~/.cursor, ~/.claude.json... of the machine running them.
  mcpInstaller = null,
  // Downloads fingerprint-chromium into <data>/engines/ (engines.mjs). Tests inject a fake so nothing hits the network.
  engines = null,
  // The external engines the user registered (engines.json). Built on this server's data folder, not taken from the
  // launcher, for the same reason as `proxies`: a test's fake launcher would otherwise point at the real one.
  externalEngines = null,
  // Start that download by itself when the server comes up and the engine is missing ("first launch"). Off by
  // default so tests and embedded servers never start a 140 MB download; api.mjs run directly turns it on.
  autoInstallEngine = false,
}) {
  if (!token) throw new Error('Token is missing');
  const root = lib.DATA_ROOT ?? launcher.DATA_ROOT;
  engines ??= createEngineInstaller({ root });
  externalEngines ??= createEngineStore(root, lib.engineUsage(() => Object.fromEntries(lib.listProfileNames().map((n) => [n, lib.confOf(n)]))));
  // Which profiles have this credential assigned (under any service).
  const usersOfCred = (cid) =>
    lib.listProfileNames().filter((n) => Object.values(lib.confOf(n)?.credentials ?? {}).includes(cid)).sort();
  vault ??= createVault(root, { usersOf: usersOfCred, onLock: () => broadcast('credential'), fileKey: fileKeyAt(join(root, '.vault-key')) });
  credState ??= createCredState(root);
  try {
    vault.autoUnlock({ osKek, envKek });
  } catch (e) {
    console.error(`Could not auto-open the credential vault: ${e.message}`);
  }
  // Profile archives at rest are encrypted with a sub-key of the vault (while the vault is open).
  lib.setArchiveKeySource?.(() => vault.archiveKey());
  // id -> { status: 'starting' | 'running' | 'stopping', profile, startedAt, pending }
  const sessions = new Map();
  // Live temp profiles (open or closing): id -> randomly drawn config. Kept
  // in RAM only — that is what "not saved" means: once closed, or when the server shuts down, they vanish.
  const temps = new Map();
  const allIds = () => [...lib.listProfileNames(), ...temps.keys()];

  const requireProfile = (id) => {
    if (temps.has(id)) return;
    if (!lib.isValidName(id) || !lib.listProfileNames().includes(id)) {
      throw new HttpError(404, 'not_found', `No profile "${id}"`);
    }
  };

  const view = async (id) => {
    const temp = temps.get(id) ?? null;
    const conf = temp ?? lib.confOf(id);
    const s = sessions.get(id);
    const p = s?.profile;
    // Only ask ps when the profile is running; a closed profile has nothing to measure.
    const usage = p?.proc?.pid ? await usageOf(p.proc.pid) : null;
    const px = p?.proxyPort ? await lib.proxyStats(id) : null;
    return {
      id,
      // What people call it; the id until someone names it.
      name: conf.name ?? id,
      proxy: redact(conf.proxy),
      // The proxy's name in the store, and its own masked form — so the UI can show
      // "via vn-1 (socks5://user:***@1.2.3.4:1080)" without an extra round trip.
      // If the store no longer has that proxy, `proxyRef` is null and this profile will not open:
      // it is shown so the user sees it, rather than hidden to surprise them when they press Start.
      proxyId: conf.proxyId ?? null,
      proxyRef: conf.proxyId ? proxies.refOf(conf.proxyId) : null,
      // fingerprint-chromium, or the id of an external engine the user registered (GET /engines).
      engine: lib.engineIdOf(conf),
      timezone: conf.timezone ?? null,
      locale: conf.locale ?? null,
      fpPlatform: conf.fpPlatform ?? null,
      fpSeed: conf.fpSeed ?? null,
      fpPlatformVersion: conf.fpPlatformVersion ?? null,
      fpCpuCores: conf.fpCpuCores ?? null,
      fpBrand: conf.fpBrand ?? null,
      fpKeepReal: conf.fpKeepReal ?? [],
      // Settings that work but are easy to spot ({ code, message }); the UI shows them on the profile.
      fpWarnings: lib.fpCheck(conf).warnings,
      compress: conf.compress ?? false,
      // Unset means on; a temp profile has no later open so it is always false.
      reopenLast: !temp && conf.reopenLast !== false,
      headless: conf.headless === true,
      // Credential assignment: { service: credentialId }. Names only, never values.
      credentials: conf.credentials ?? {},
      temporary: !!temp,
      // What the launcher really used (headless shrinks a window larger than the screen), else the drawn size.
      ...(temp ? { windowSize: p?.windowSize ?? temp.windowSize ?? null } : {}),
      status: s?.status ?? 'stopped',
      // A temp profile has no directory under profiles/: asking profileInfo would measure the wrong place.
      ...(temp ? { sizeBytes: 0, lastOpenedAt: null, archived: false } : lib.profileInfo(id)),
      session: p
        ? {
            wsUrl: p.wsUrl,
            pid: p.proc.pid,
            startedAt: s.startedAt,
            proxied: !!p.proxyPort,
            timezone: p.timezone ?? null,
            locale: p.locale ?? null,
            // The mode it really runs in: a start { headless } can differ from the saved setting.
            headless: p.headless === true,
            exitIp: p.geo?.ip ?? null,
            country: p.geo?.country ?? null,
            // null when ps no longer sees the pid (the process just died, 'exit' has not run yet).
            rssBytes: usage?.rssBytes ?? null,
            cpuPct: usage?.cpuPct ?? null,
            processes: usage?.processes ?? null,
            // How healthy the proxy path is. Both failures and successful opens must occur within the same
            // 60 seconds before anything can be said: a few percent failing is normal
            // (mostly ad domains), while failing with no successful open at all
            // means a dead proxy. `proxyHosts` is at most three failing destinations.
            proxyOpened: px?.opened ?? null,
            proxyFailed: px?.failed ?? null,
            proxyFailedRecent: px?.recent ?? null,
            proxyOkRecent: px?.recentOk ?? null,
            proxyHosts: px?.hosts ?? null,
            proxyLastError: px?.last ?? null,
            proxyLastErrorAt: px?.lastAt || null,
            frozen: s.frozen ?? false,
            freezable: canFreeze(platform),
          }
        : null,
    };
  };

  // Every other route lives with its feature, in src/<feature>/routes.mjs; this file keeps the profile sessions, the
  // event stream and the server. A feature returns { handle(req, path) -> [status, body] | undefined, eventFor?(reason) }.
  const engineRoutes = createEngineRoutes({ engines, autoInstallEngine, external: externalEngines, broadcast: (reason) => broadcast(reason) });
  // Every Browser this server opens knows the server's own address, so neither a workflow step nor a typed secret can
  // read or drive a tab that shows this server's UI page (it embeds the token; see src/browser/apiguard.mjs).
  const ownUrl = () => {
    const a = server.address();
    return a && typeof a === 'object' ? `http://127.0.0.1:${a.port}` : null;
  };
  const openTab = (wsUrl) => openBrowser(wsUrl, { apiUrl: ownUrl() });
  const credentials = createCredentialRoutes({
    root, lib, vault, credState, osKek, envKek, revealLimit, broadcast, temps, openBrowser: openTab, requireRunning,
  });
  const mcpRoutes = createMcpRoutes({ mcpInstaller, dataRoot: root, appRoot: launcher.ROOT });
  const features = [
    engineRoutes,
    credentials,
    createProxyRoutes({ proxies, lib, broadcast, maxProxyTests }),
    mcpRoutes,
    createWorkflowRoutes({ store, lib, dataRoot: root, openBrowser: openTab, dataLayer, allowLocalHttp, requireProfile, requireRunning, credentials }),
  ];

  // -------------------------------------------------------------------------
  // Event stream (GET /events, Server-Sent Events)
  //
  // The UI used to poll GET /profiles every 2 seconds to learn which profile is
  // running — wasteful and up to one beat late. Now the server pushes: every change
  // (start, stop, create, patch, delete, freeze/unfreeze, or the user closing
  // a Chrome window themselves) immediately pushes a FULL state event. A client that has just connected
  // also receives such an event right away, so it never has to call
  // GET /profiles at all.
  //
  // SSE rather than WebSocket: this stream is one-way only, and SSE is plain HTTP
  // so it travels the same path as the rest of the API (same Host check, same token).
  //
  // AUTHENTICATION: the browser's `EventSource` cannot send arbitrary headers, so
  // `Authorization: Bearer` is unusable. The only route left for EventSource is
  // putting the token in the query string — we DO NOT do that, because the URL ends up in access logs, browser
  // history and the Referer header, and this token opens every profile and can read
  // the cookies inside. So the client (ui/lib/api.mjs) calls `fetch()` with
  // the same headers as every other endpoint and splits the events out of the `ReadableStream` itself.
  // In exchange the client loses EventSource's built-in reconnect — app.mjs does that
  // itself, with backoff and a fallback to a polling loop.
  // -------------------------------------------------------------------------

  const streams = new Set(); // res of each listening client
  let tick = null; // metrics beat
  let beat = null; // heartbeat beat

  const snapshot = async () => ({ profiles: await Promise.all(allIds().map(view)) });

  // Download progress goes out in its own event, without rebuilding the profile snapshot (which calls `ps`):
  // the installer emits about once per percent. Not sent on connect (like the proxy store): the UI reads
  // GET /engines once when it loads, then follows the changes here.
  engines.on('change', () => {
    if (!streams.size) return;
    const d = engineRoutes.payload();
    for (const res of streams) send(res, 'engines', d);
  });
  // One SSE frame. A client may disconnect right in the middle of a write, so do not let a write error
  // break the whole push loop — 'close' will clean that spot up.
  function send(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  }

  // Push the full state to every listening client. Build the snapshot ONCE and
  // send it to all: view() calls `ps` and asks the forwarder, so it should not be multiplied
  // by the number of clients.
  let building = false;
  let queued = null;
  async function broadcast(reason) {
    if (!streams.size) return;
    // Many changes arriving at once (stopAll on server shutdown) are merged
    // into one more push at the end, instead of firing dozens of `ps` in parallel.
    if (building) {
      queued = reason;
      return;
    }
    building = true;
    try {
      const data = await snapshot();
      for (const res of streams) send(res, 'profiles', { reason, ...data });
      // A feature can push its own event for its own reason (the proxy store on 'proxy', credentials on 'credential').
      for (const f of features) {
        const e = f.eventFor?.(reason);
        if (e) for (const res of streams) send(res, e.event, e.data);
      }
    } catch {
      // If reading the state fails, skip this beat; the next beat still pushes the full state.
    } finally {
      building = false;
      const next = queued;
      queued = null;
      if (next !== null) broadcast(next);
    }
  }

  // The two beats run only while someone is listening, and stop entirely when the last one disconnects.
  //
  // `tickMs` = 2 seconds for RAM/CPU: these two numbers change constantly so there is no "change"
  // to catch; they must be pushed on a beat. It takes the beat of the old polling loop so the
  // figures on the cards jump just as before, and processTree() caches the `ps` result for 1.5
  // seconds so a 2-second beat costs exactly one `ps` call for the whole machine. With no
  // profile open there are no metrics to push, so this beat rests.
  //
  // `beatMs` = 15 seconds for the heartbeat: a comment line so a proxy or browser
  // does not assume the connection is dead and cut it (the usual idle threshold is 60 seconds).
  //
  // unref() so these two timers do not keep the event loop alive: Ctrl+C still exits
  // immediately as before, and `node --test` does not hang on a leftover beat.
  function retime() {
    if (streams.size && !tick) {
      tick = setInterval(() => sessions.size && broadcast('tick'), tickMs).unref();
      beat = setInterval(() => {
        for (const res of streams) {
          try {
            res.write(': keep-alive\n\n');
          } catch {}
        }
      }, beatMs).unref();
    } else if (!streams.size && tick) {
      clearInterval(tick);
      clearInterval(beat);
      tick = beat = null;
    }
  }

  function stream(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
      // A proxy that buffers should have buffering turned off, otherwise events sit waiting in its buffer.
      'x-accel-buffering': 'no',
    });
    streams.add(res);
    retime();
    res.write(': profile state stream\n\n');
    // Full state right on connect: the client does not have to call GET /profiles.
    //
    // Do NOT push the proxy store here. Tried and dropped: this is the profile state stream, every
    // client connects to it, while the Proxies page is rarely opened — one `GET /proxies`
    // when the page opens is cheaper than adding a frame to every connect of every client. Changes
    // in the store are still pushed, via the `proxies` event in `broadcast('proxy')`.
    snapshot().then(
      (data) => streams.has(res) && send(res, 'profiles', { reason: 'hello', ...data }),
      () => {},
    );
    // Closing the tab, reloading, pulling the network: remove it from the list and stop the beats if nobody
    // is left. Without cleanup every page reload leaves a dead res in the Set
    // and two timers running forever.
    const bye = () => {
      streams.delete(res);
      retime();
    };
    req.on('close', bye);
    res.on('error', bye);
  }

  /** Close every open stream so server.close() does not have to wait for them. */
  function closeStreams() {
    for (const res of streams) res.end();
    streams.clear();
    retime();
  }

  // `launch` is passed only by startTemp. Without it this opens a saved profile; `opts` is the start body ({ headless? }).
  async function start(id, launch = null, { reopen = false, ...opts } = {}) {
    requireProfile(id);
    let s = sessions.get(id);
    if (s?.status === 'stopping') throw new HttpError(409, 'stopping', `Profile "${id}" is closing, try again later`);
    if (s?.status === 'starting' && reopen) {
      await s.pending.catch(() => {});
      s = sessions.get(id);
    }
    // reopen: close it and open it again in the asked mode, on the page it showed (a headless run stuck on a checkpoint
    // or 2FA hands it to a person). Cookies and logins are on disk; anything typed but not submitted is lost.
    if (s?.status === 'running' && reopen && s.headless !== opts.headless) {
      // Closing a temporary profile deletes it, and with it the very session to hand over.
      if (temps.has(id)) throw new HttpError(409, 'temporary', `Profile "${id}" is temporary: closing it deletes it, so it cannot be reopened`);
      // A stopped process tree answers neither CDP nor a clean close.
      if (s.frozen) throw new HttpError(409, 'frozen', `Profile "${id}" is frozen; unfreeze it first, then reopen it`);
      const url = await lib.pageUrl(s.profile).catch(() => null);
      await stop(id);
      return start(id, null, { ...opts, ...(url ? { startUrl: url } : {}) });
    }
    // Returning the running window to a caller that asked for none (or the reverse) would hide that the request was ignored.
    if (s && opts.headless != null && s.headless !== opts.headless) {
      const mode = (h) => (h ? 'headless' : 'with a window');
      throw new HttpError(
        409, 'running_other_mode',
        `Profile "${id}" is already open ${mode(s.headless)}; stop it first to reopen it ${mode(opts.headless)}`,
      );
    }
    // A temp profile cannot be reopened: it has just closed (and is being deleted) while this request waited.
    // Falling through to startProfile would make the launcher open a blank REGULAR profile with that name.
    if (!s && temps.has(id) && !launch) throw new HttpError(404, 'not_found', `Temp profile "${id}" has closed`);
    launch ??= () => lib.startProfile(id, opts);
    if (!s) {
      const conf = temps.get(id) ?? lib.confOf(id);
      s = { status: 'starting', headless: opts.headless ?? conf.headless === true };
      sessions.set(id, s);
      broadcast('starting'); // other clients see the card switch to "opening" right away
      s.pending = launch().then(
        (profile) => {
          // The real mode, not the one guessed above: an adopted profile may run headless against its saved setting.
          Object.assign(s, { status: 'running', profile, headless: profile.headless === true, startedAt: new Date().toISOString() });
          // The user closed the window themselves, or the engine died: clean up and drop it from the running list.
          // For a temp profile cleanProfile removes the directory too, and it disappears from the list.
          const onExit = () => {
            lib.cleanProfile(profile);
            if (sessions.get(id) === s) {
              sessions.delete(id);
              temps.delete(id);
            }
            broadcast('exit');
          };
          profile.proc.once('exit', onExit);
          if (profile.proc.exitCode !== null || profile.proc.signalCode !== null) onExit();
        },
        (e) => {
          sessions.delete(id);
          temps.delete(id);
          broadcast('start_failed');
          throw new HttpError(500, 'start_failed', e.message);
        },
      );
    }
    // Two start requests at once for one profile share a single launch.
    await s.pending;
    broadcast('start');
    return view(id);
  }

  async function stop(id) {
    requireProfile(id);
    // Temp profile: capture it before closing, because once closed it vanishes (onExit removes it from `temps`).
    const before = temps.has(id) ? await view(id) : null;
    let s = sessions.get(id);
    if (s?.status === 'starting') {
      await s.pending.catch(() => {});
      s = sessions.get(id);
    }
    if (s?.status === 'running') {
      s.status = 'stopping';
      s.pending = lib.stopProfile(s.profile).finally(() => {
        if (sessions.get(id) === s) sessions.delete(id);
      });
    }
    // Calling stop on an already-closed profile is not an error.
    if (s) await s.pending;
    if (before) {
      // Temp profile: closing deletes it. launcher.stopProfile already removed the directory; this just drops it from the list.
      temps.delete(id);
      broadcast('stop');
      return { ...before, status: 'stopped', session: null, deleted: true };
    }
    broadcast('stop');
    return view(id);
  }

  /**
   * Open a temp profile: generate a name, draw a random config, open it right away. The config is validated BEFORE reserving
   * a slot in `temps`, so a bad body does not leave a ghost entry in the list.
   */
  async function startTemp(body) {
    let conf;
    try {
      conf = lib.tempConf(body, { engines: externalEngines });
    } catch (e) {
      throw new HttpError(400, 'invalid_config', e.message);
    }
    if (conf.proxyId != null && !proxies.has(conf.proxyId)) {
      throw new HttpError(400, 'invalid_config', `The proxy store has no "${conf.proxyId}"`);
    }
    let id = lib.newTempName();
    while (temps.has(id) || sessions.has(id)) id = lib.newTempName();
    temps.set(id, conf);
    return start(id, () => lib.startTempProfile(id, conf));
  }

  // Deleting loses everything, so refuse every uncertain state: open, half-open,
  // half-closed are all rejected rather than closing the profile for the caller and then deleting it.
  async function remove(id) {
    requireProfile(id);
    // A temp profile has nothing to keep: deleting is closing.
    if (temps.has(id)) return stop(id);
    if (sessions.has(id)) {
      throw new HttpError(409, 'running', `Profile "${id}" is open; call POST /profiles/${id}/stop and try again`);
    }
    try {
      const { removed } = lib.deleteProfile(id);
      credState.forget(id);
      broadcast('delete');
      return { id, deleted: true, removed };
    } catch (e) {
      throw new HttpError(500, 'delete_failed', e.message);
    }
  }

  /**
   * A brand-new device for a saved profile: a new seed and none of the fp* overrides (see freshFingerprint). With
   * clearData the cookies, sessions and history go too, so no site can tie the new device to the old account by its
   * login. The profile must be closed: the running browser keeps its old device, and clearing its folder under it
   * breaks it.
   */
  async function resetFingerprint(id, body) {
    requireProfile(id);
    const { clearData = false, ...rest } = body ?? {};
    if (Object.keys(rest).length) throw new HttpError(400, 'invalid_config', `Unsupported fields: ${Object.keys(rest).join(', ')}`);
    if (typeof clearData !== 'boolean') throw new HttpError(400, 'invalid_config', 'clearData must be true or false');
    if (temps.has(id)) {
      throw new HttpError(409, 'temporary', `"${id}" is a temp profile and is deleted when it stops; open a new temp profile for a new fingerprint`);
    }
    if (sessions.has(id)) {
      throw new HttpError(409, 'running', `Profile "${id}" is open; call POST /profiles/${id}/stop and try again`);
    }
    const engine = lib.engineIdOf(lib.confOf(id));
    if (engine !== FP_ENGINE) {
      const record = externalEngines.record(engine);
      if (!record || !fieldsOf(record).includes('fpSeed')) {
        throw new HttpError(400, 'invalid_config', `Engine "${engine}" has no {seed} placeholder: there is no fingerprint seed for Outis to renew`);
      }
    }
    lib.saveConf(id, lib.freshFingerprint(lib.confOf(id), id));
    if (clearData) {
      try {
        lib.clearProfileData(id);
      } catch (e) {
        throw new HttpError(500, 'clear_failed', e.message);
      }
      // The logins went with the cookies: what the credential state remembers about them is stale.
      credState.forget(id);
    }
    broadcast('patch');
    return { ...(await view(id)), dataCleared: clearData };
  }

  async function netcheck(id) {
    const s = requireRunning(id);
    let cdp;
    try {
      cdp = await lib.connect(s.profile.wsUrl);
    } catch (e) {
      throw new HttpError(502, 'cdp_unreachable', `Could not connect to the browser: ${e.message}`);
    }
    try {
      const raw = await probeNetwork(cdp);
      return {
        id,
        ...summarize(raw, {
          proxied: !!s.profile.proxyPort,
          timezone: s.profile.timezone ?? null,
          locale: s.profile.locale ?? null,
          geo: s.profile.geo ?? null,
        }),
      };
    } catch (e) {
      throw new HttpError(502, 'netcheck_failed', e.message);
    } finally {
      cdp.close();
    }
  }

  // Freeze: SIGSTOP the whole process tree. The browser stops completely, so CDP goes quiet
  // too — that is intended, not an error. To use it again, unfreeze first.
  async function freeze(id, on) {
    const s = requireRunning(id);
    if (!canFreeze(platform)) {
      throw new HttpError(501, 'not_supported', 'Freezing a profile needs SIGSTOP, which Windows does not have; stop the profile instead');
    }
    const sent = await signal(s.profile.proc.pid, on ? 'SIGSTOP' : 'SIGCONT');
    if (!sent) throw new HttpError(409, 'no_process', `No process found for "${id}"`);
    s.frozen = on;
    broadcast(on ? 'freeze' : 'unfreeze');
    return view(id);
  }

  function requireRunning(id) {
    requireProfile(id);
    const s = sessions.get(id);
    if (s?.status !== 'running' || !s.profile?.proc?.pid) {
      throw new HttpError(409, 'not_running', `Profile "${id}" is not open; call POST /profiles/${id}/start first`);
    }
    return s;
  }

  async function create(body) {
    const { name: given, template, ...rest } = body;
    const name = freeName(given);
    const id = lib.idFromName(name, knownNames().flat());
    // template is used once at creation, not a durable setting, so it does not live in profiles.json.
    if (template != null) {
      checkTemplate(template);
      // A clone runs on its template's engine: a folder written by one Chromium version must not be opened by another.
      const from = lib.engineIdOf(lib.confOf(template));
      if (rest.engine == null) {
        if (from !== FP_ENGINE) rest.engine = from;
      } else if (lib.engineIdOf(rest) !== from) {
        throw new HttpError(400, 'template_engine', `Template "${template}" runs on ${from}; a clone must use the same engine`);
      }
    }
    const conf = consistent(validConf(name === id ? rest : { ...rest, name }));
    creating.set(id, name);
    try {
      await lib.createProfile(id, conf, { template: template ?? undefined });
    } catch (e) {
      throw new HttpError(500, 'clone_failed', e.message);
    } finally {
      creating.delete(id);
    }
    broadcast('create');
    return view(id);
  }

  // id -> name of the profiles being created: a clone takes seconds, and profiles.json gets the name only at its end.
  const creating = new Map();
  /** [id, name] of every profile, the ones still being created included. */
  const knownNames = () => [...new Map([...lib.listProfileNames().map((n) => [n, lib.confOf(n).name ?? n]), ...creating])];

  /**
   * A cleaned display name nobody else uses, as a name or as an id. Two profiles answering to one name would send a
   * person, or an agent told "open Shop US", into the wrong accounts. `self` is the profile being renamed.
   */
  function freeName(given, self = null) {
    const name = lib.cleanName(given);
    if (!name) {
      throw new HttpError(400, 'invalid_name', 'name must be 1 to 64 characters on one line, with at least one letter, digit or symbol');
    }
    if (lib.isReservedName(name)) {
      throw new HttpError(400, 'invalid_name', 'Names starting with "tmp-" are reserved for temp profiles (POST /temp-profiles)');
    }
    for (const [other, shown] of knownNames()) {
      if (other === self) continue;
      if (lib.sameName(shown, name)) throw new HttpError(409, 'exists', `Profile "${shown}" already exists`);
      if (lib.sameName(other, name)) throw new HttpError(409, 'exists', `"${other}" is the id of the profile named "${shown}"; pick another name`);
    }
    return name;
  }

  // While Chrome is open the files in the directory are mid-write; copying then produces a broken profile.
  function checkTemplate(template) {
    if (!lib.isValidName(template) || !lib.listProfileNames().includes(template)) {
      throw new HttpError(404, 'template_not_found', `No profile "${template}" to use as a template`);
    }
    if (!lib.hasProfileData(template)) {
      throw new HttpError(404, 'template_not_found', `Profile "${template}" has no data to copy yet (open it once first)`);
    }
    if (sessions.has(template)) {
      throw new HttpError(409, 'template_running', `Template "${template}" is open; call POST /profiles/${template}/stop and try again`);
    }
    if (lib.profileInfo(template).archived) {
      throw new HttpError(409, 'template_archived', `Template "${template}" is archived; open and close it (or turn off compress) before using it as a template`);
    }
  }

  function update(id, body) {
    requireProfile(id);
    if (temps.has(id)) {
      throw new HttpError(409, 'temporary', `"${id}" is a temp profile; its config is fixed until it closes. Open a new temp profile with a different config`);
    }
    const next = { ...lib.confOf(id) };
    // The engine names the profile's folder and is part of the device every site has seen: it is set once, at creation.
    const engine = lib.engineIdOf(next);
    if (body.engine !== undefined && (body.engine === null || lib.engineIdOf(body) !== engine)) {
      throw new HttpError(400, 'engine_fixed', `Profile "${id}" runs on ${engine}; the engine cannot change, create a new profile instead`);
    }
    const { engine: _same, ...changes } = body;
    body = changes;
    // Renaming touches this label only: the id, and with it the folder, the fingerprint seed and the bindings, stays.
    if (body.name != null) {
      const name = freeName(body.name, id);
      body.name = name === id ? null : name;
    }
    const set = {};
    // An empty fpKeepReal means "keep nothing real", which is the unset state: clear it like null.
    for (const [k, v] of Object.entries(body)) v === null || (k === 'fpKeepReal' && Array.isArray(v) && !v.length) ? delete next[k] : (set[k] = v);
    // `proxy` (a direct URL) and `proxyId` (a name in the store) are mutually exclusive. Merging directly would let a
    // profile keep both, the launcher would have to pick one, and the one not picked becomes a
    // ghost setting: the screen shows one thing, Chrome goes another way. Setting one clears the other, HERE rather
    // than relying on the UI to behave — the API also has callers using curl.
    if (set.proxy != null) delete next.proxyId;
    if (set.proxyId != null) delete next.proxy;
    // `credentials` merges per service rather than replacing the whole map: PATCH { credentials: { google: null } }
    // unassigns google and leaves facebook alone. Unassigning also forgets that assignment's state.
    const before = lib.confOf(id).credentials ?? {};
    if (set.credentials !== undefined) {
      if (!set.credentials || typeof set.credentials !== 'object' || Array.isArray(set.credentials)) {
        throw new HttpError(400, 'invalid_config', 'credentials must be an object { "<service>": "<credentialId>" | null }');
      }
      const merged = { ...before };
      for (const [svc, cid] of Object.entries(set.credentials)) cid === null ? delete merged[svc] : (merged[svc] = cid);
      delete next.credentials;
      if (Object.keys(merged).length) set.credentials = merged;
      else delete set.credentials;
    }
    // Checked on the merged result: two PATCHes that are each fine can still describe a device that cannot exist.
    // Checked against the profile's own engine, so a PATCH cannot give it a setting that engine cannot receive.
    lib.saveConf(id, consistent({ ...next, ...validConf(engine === FP_ENGINE ? set : { ...set, engine }) }));
    const after = lib.confOf(id).credentials ?? {};
    for (const [svc, cid] of Object.entries(before)) if (after[svc] !== cid) credState.forget(id, cid);
    broadcast('patch');
    if (JSON.stringify(before) !== JSON.stringify(after)) broadcast('credential');
    return view(id);
  }

  // A device that cannot exist (a Mac GPU under a Windows UA, a Windows version on macOS...) gives the profile away.
  const consistent = (conf) => {
    const [first] = lib.fpCheck(conf).errors;
    if (first) throw Object.assign(new HttpError(400, 'invalid_config', first.message), { details: { reason: first.code } });
    return conf;
  };

  const validConf = (input) => {
    let conf;
    try {
      conf = lib.normalizeConf(input, { engines: externalEngines });
    } catch (e) {
      throw new HttpError(400, 'invalid_config', e.message);
    }
    // `normalizeConf` only checks the SHAPE of the proxy name; it does not ask the store whether it exists — it
    // lives in the launcher and knows nothing about the store. We ask here, at save time: if a profile
    // pointing at a nonexistent proxy could be saved, the user would only learn of the mistake when pressing Start, i.e.
    // after closing the form and moving on to other work.
    //
    // The throw at open time in the launcher stays: the proxy can be deleted AFTER the profile is saved,
    // and then opening on the real IP is the actual harm.
    if (conf.proxyId != null && !proxies.has(conf.proxyId)) {
      throw new HttpError(400, 'invalid_config', `The proxy store has no "${conf.proxyId}"`);
    }
    // Credential assignment: must really exist in the vault and be the right service. Reads metadata, no need for the vault to be open.
    for (const [svc, cid] of Object.entries(conf.credentials ?? {})) {
      const real = vault.serviceOf(cid);
      if (!real) throw new HttpError(400, 'invalid_config', `The credential vault has no "${cid}"`);
      if (real !== svc) throw new HttpError(400, 'invalid_config', `Credential "${cid}" is for service "${real}", it cannot be assigned to "${svc}"`);
    }
    return conf;
  };

  /** A JSON body that may be left out entirely (an empty request means {}). */
  async function optionalJson(req) {
    const h = req.headers;
    if (!h['content-type'] && !h['transfer-encoding'] && !Number(h['content-length'] ?? 0)) return {};
    return readJson(req);
  }

  /** The optional body of POST /profiles/:id/start. An empty body (the original call) means no override. */
  async function startOpts(req) {
    const { headless, reopen, ...rest } = await optionalJson(req);
    if (Object.keys(rest).length) throw new HttpError(400, 'invalid_config', `Unsupported fields at start: ${Object.keys(rest).join(', ')}`);
    if (headless != null && typeof headless !== 'boolean') throw new HttpError(400, 'invalid_config', 'headless must be true or false');
    if (reopen != null && typeof reopen !== 'boolean') throw new HttpError(400, 'invalid_config', 'reopen must be true or false');
    if (reopen && headless == null) throw new HttpError(400, 'invalid_config', 'reopen needs headless: the mode to reopen the profile in');
    return { ...(headless == null ? {} : { headless }), ...(reopen ? { reopen } : {}) };
  }

  // Returns [status, body, headers?], or null when it has taken over `res` itself (/events).
  async function route(req, res) {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) {
      throw new HttpError(403, 'forbidden_host', 'Invalid Host');
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      throw new HttpError(404, 'not_found', 'No such path');
    }

    // The UI page is served ahead of the token layer: a browser without a token can load the page,
    // and that same page carries the token to call /profiles. The Host check above still applies.
    if (ui && (req.method === 'GET' || req.method === 'HEAD')) {
      const served = serveUi(pathname, token);
      if (served) return req.method === 'HEAD' ? [served[0], Buffer.alloc(0), served[2]] : served;
    }

    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!given || !sameToken(given, token)) throw new HttpError(401, 'unauthorized', 'Missing or wrong token');

    // The MCP server marks its calls: the only sign that an AI app Outis cannot inspect was set up by hand.
    if (req.headers['x-outis-client'] === 'mcp') mcpRoutes.markSeen();

    const parts = pathname.split('/').filter(Boolean);
    const [root, id, action] = parts;
    const key = `${req.method} ${parts.length}`;
    // Event stream: behind the token layer like every other endpoint.
    if (root === 'events' && key === 'GET 1') return stream(req, res), null;
    if (root === 'profiles') {
      if (key === 'GET 1') return [200, { profiles: await Promise.all(allIds().map(view)) }];
      if (key === 'POST 1') return [201, await create(await readJson(req))];
      if (key === 'GET 2') return requireProfile(id), [200, await view(id)];
      if (key === 'PATCH 2') return [200, await update(id, await readJson(req))];
      if (key === 'DELETE 2') return [200, await remove(id)];
      if (key === 'POST 3' && action === 'start') return [200, await start(id, null, await startOpts(req))];
      if (key === 'POST 3' && action === 'stop') return [200, await stop(id)];
      if (key === 'POST 3' && action === 'reset-fingerprint') return [200, await resetFingerprint(id, await optionalJson(req))];
      if (key === 'POST 3' && action === 'netcheck') return [200, await netcheck(id)];
      if (key === 'POST 3' && action === 'freeze') return [200, await freeze(id, true)];
      if (key === 'POST 3' && action === 'unfreeze') return [200, await freeze(id, false)];
    }
    if (root === 'temp-profiles' && key === 'POST 1') return [201, await startTemp(await readJson(req))];
    if (root === 'version' && key === 'GET 1') return [200, { version: VERSION }];
    for (const f of features) {
      const r = await f.handle(req, { key, top: root, id, action, parts });
      if (r) return r;
    }
    throw new HttpError(404, 'not_found', 'No such path');
  }

  const server = createServer(async (req, res) => {
    let status, body, headers;
    try {
      const r = await route(req, res);
      if (!r) return; // /events has taken over res itself and will write into it gradually
      [status, body, headers] = r;
    } catch (e) {
      const known = e instanceof HttpError;
      status = known ? e.status : 500;
      body = { error: { code: known ? e.code : 'internal', message: e.message, ...(e.details ? { details: e.details } : {}) } };
    }
    // Buffer = a static UI file; everything else is JSON.
    if (Buffer.isBuffer(body)) {
      res.writeHead(status, headers);
      res.end(body);
      return;
    }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  });

  // Close every running profile; used when shutting the server down.
  const stopAll = () => Promise.allSettled([...sessions.keys()].map(stop));

  /**
   * Re-adopt Chrome instances that survived an abrupt kill of the previous server.
   *
   * `launcher.adoptOrphans()` puts them into its own `live` ledger, but the session list here is
   * a different ledger, in the RAM of this process — so without calling it the UI would still draw
   * "stopped" for a profile that is plainly open. Call `start()` for each: `startProfile` sees the
   * name already in `live` and returns the original session, without opening a second Chrome, while still running the full
   * bookkeeping and attaching `onExit` as a normal open would.
   *
   * Runs in the background, not blocking `listen`: probing the CDP port of a few profiles takes a whole second, and the server should
   * be able to answer immediately. The fake `lib` in tests has no `adoptOrphans`, so check first.
   */
  const adopt = async () => {
    if (typeof lib.adoptOrphans !== 'function') return { adopted: [], held: [] };
    const r = await lib.adoptOrphans();
    for (const name of r?.adopted ?? []) await start(name).catch(() => {});
    if (r?.adopted?.length) broadcast('adopted');
    for (const h of r?.held ?? []) console.error(`Profile "${h.name}" is being held (pid ${h.pid}): ${h.reason}`);
    return r;
  };

  return { server, sessions, temps, stopAll, streams, closeStreams, adopt, vault, credState, engines, ensureEngine: engineRoutes.ensureEngine };
}

/**
 * Read the KEK from the first line of stdin ("vault-kek <hex>") when the desktop shell sets OUTIS_VAULT_KEK_STDIN.
 * Via stdin rather than env/argv because other processes of the same user can read those two places.
 */
export function readKekFromStdin(stream = process.stdin, timeoutMs = 3000) {
  return new Promise((res) => {
    let buf = '';
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res(v);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    timer.unref?.();
    // The listener stays for the life of the process (ignoring every later line): removing it stops the stream flowing and the
    // 'end' event — the parent-died signal for OUTIS_EXIT_ON_STDIN_EOF — never arrives.
    stream.on('data', (c) => {
      if (settled) return;
      buf += c.toString('utf8');
      const i = buf.indexOf('\n');
      if (i < 0) return;
      const m = /^vault-kek ([0-9a-f]{64})$/i.exec(buf.slice(0, i).trim());
      buf = '';
      done(m ? parseKek(m[1]) : null);
    });
    stream.on('end', () => done(null));
    stream.resume();
  });
}

// The token lives in the .api-token file (mode 600), generated on first run.
/** OUTIS_FP_AUTO_INSTALL=0 turns off the first-launch download of fingerprint-chromium. */
export const autoInstallFromEnv = (env) => env.OUTIS_FP_AUTO_INSTALL !== '0';

/**
 * The Local API the MCP server starts by itself when none is running. It fetches the engine on first launch like the
 * app does: fingerprint-chromium is the default engine, so without the download an MCP-only user could open no profile.
 * `engines` and `lib` are injected by tests.
 */
export async function startEmbeddedApi({ token, port, env = process.env, ...rest }) {
  const api = createApi({ token, autoInstallEngine: autoInstallFromEnv(env), ...rest });
  await new Promise((res, rej) => api.server.once('error', rej).listen(Number(port), '127.0.0.1', res));
  await api.ensureEngine();
  return api;
}

/**
 * The API token in <data>/.api-token, created on first use. Two servers starting at once must agree on one token, so
 * the file is created only if it is missing, and appears with its content already written: written to a private temp
 * file, then hard-linked into place (EEXIST: another server won). `link` and `waitMs` are injected by tests.
 */
export function loadToken(root = launcher.DATA_ROOT, { link = linkSync, waitMs = 1000 } = {}) {
  const file = join(root, '.api-token');
  mkdirSync(root, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fresh = randomBytes(24).toString('base64url') + '\n';
  writeFileSync(tmp, fresh, { mode: 0o600 });
  try {
    try {
      link(tmp, file);
    } catch (e) {
      if (e.code === 'EEXIST') throw e;
      // No hard links on this volume (exFAT, FAT32, some shares): an exclusive create, during which another reader
      // may briefly see an empty file; the read below waits that out.
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(e.code)) throw e;
      writeFileSync(file, fresh, { mode: 0o600, flag: 'wx' });
    }
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
  // Never serve an empty token: the API would then accept an empty Bearer header.
  const step = 25;
  for (let waited = 0; ; waited += step) {
    const token = readFileSync(file, 'utf8').trim();
    if (token) return { file, token };
    if (waited >= waitMs) throw new Error(`${file} is empty. Stop Outis, delete that file and start again to get a new token.`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step);
  }
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 7777);
  const ui = process.argv.includes('--ui');
  const { file: tokenFile, token } = loadToken();
  // One server per data folder: a second one would adopt and signal the same Chromes (see acquireServerLock).
  let lock;
  try {
    lock = launcher.acquireServerLock();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  process.on('exit', () => lock.release());
  const osKek = process.env.OUTIS_VAULT_KEK_STDIN === '1' ? await readKekFromStdin() : null;
  if (process.env.OUTIS_VAULT_KEK_STDIN === '1' && !osKek) console.error('The desktop shell reported a vault key but it could not be read from stdin');
  const envKek = process.env.OUTIS_VAULT_KEY ? parseKek(process.env.OUTIS_VAULT_KEY) : null;
  if (process.env.OUTIS_VAULT_KEY && !envKek) console.error('OUTIS_VAULT_KEY must be 32 bytes as hex (64 characters) or base64; ignored');
  const api = createApi({ token, ui, osKek, envKek, autoInstallEngine: autoInstallFromEnv(process.env) });
  api.server.listen(port, '127.0.0.1', () => {
    console.log(`Local API: http://127.0.0.1:${port}`);
    // Tell mcp.mjs which port is being listened on (the desktop shell picks a random port); see mcpinstall.mjs.
    try {
      writeFileSync(portFile(launcher.DATA_ROOT), JSON.stringify({ port, pid: process.pid }) + '\n', { mode: 0o600 });
    } catch (e) {
      console.error(`Could not write ${portFile(launcher.DATA_ROOT)}: ${e.message}`);
    }
    console.log(`Token is in ${tokenFile} (send it via the header "Authorization: Bearer <token>")`);
    if (ui) console.log(`UI: http://127.0.0.1:${port}/  (remember to run "npm run ui:build" first)`);
    else console.log('Add --ui to also serve the UI in ui/');
    // First launch: fetch the engine in the background; profiles cannot open until it is in.
    api.ensureEngine().then(() => {
      const s = api.engines.status();
      if (s.state === 'downloading') console.log(`Downloading ${FP_ENGINE} ${s.version} into ${launcher.DATA_ROOT}/engines (OUTIS_FP_AUTO_INSTALL=0 turns this off)`);
    });
    // If the previous run was killed abruptly its Chrome is still alive: re-adopt it so the UI
    // does not draw "stopped" for a window that is plainly open.
    api
      .adopt()
      .then((r) => r?.adopted?.length && console.log(`Re-adopted ${r.adopted.length} profile(s) still open: ${r.adopted.join(', ')}`))
      .catch((e) => console.error(`Could not re-adopt orphaned profiles: ${e.message}`));
  });
  let closing = false;
  const shutdown = async (reason) => {
    if (closing) return;
    closing = true;
    console.log(`Closing profiles... (${reason})`);
    await api.stopAll();
    try {
      // Only delete our own file: another server may have come up later and overwritten it.
      if (JSON.parse(readFileSync(portFile(launcher.DATA_ROOT), 'utf8')).pid === process.pid) rmSync(portFile(launcher.DATA_ROOT));
    } catch {}
    api.closeStreams(); // an open SSE stream would hold server.close() open forever
    api.server.close();
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown(sig));

  // Running under a parent process (the desktop shell): the parent holds one end of the stdin pipe, and when the parent dies the pipe
  // closes and we see EOF. This is needed because the parent may be SIGKILLed — it then has no chance to say anything, and
  // ignoring that would orphan the Chrome of every profile. It must be enabled explicitly: in a terminal
  // stdin is a TTY (never EOF), but under cron or systemd stdin may be
  // /dev/null and EOF arrives immediately.
  if (process.env.OUTIS_EXIT_ON_STDIN_EOF === '1') {
    process.stdin.resume();
    process.stdin.on('end', () => shutdown('parent exited'));
    process.stdin.on('close', () => shutdown('parent exited'));
  }
}
