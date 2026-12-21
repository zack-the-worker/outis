// Test the Local API with a fake launcher (no browser is opened). Run: node --test src/api/api.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { request } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as launcher from '../profile/launcher.mjs';
import { createStore } from '../workflow/workflow.mjs';
import { createProxyStore } from '../proxy/proxies.mjs';
import { createApi, loadToken, processTreeCache, startEmbeddedApi } from './api.mjs';
import { createVault } from '../credential/vault.mjs';
import { createMcpInstaller, launchSpec, skillSource } from '../mcp/mcpinstall.mjs';
import { unzip } from '../workflow/data.mjs';
import { readFileSync, existsSync } from 'node:fs';

const TOKEN = 'token-for-tests-only';
let api, base, store, started, failNext, gate, cloned, proxyStat, signals, cdpStub, browserStub;
// Dedicated scratch directory: tests must never write into the real workflows/.
const wfRoot = mkdtempSync(join(tmpdir(), 'api-wf-'));
const wfStore = createStore(wfRoot);
// Dedicated proxy store for tests. If not injected it defaults to being built on the REAL DATA_ROOT — and
// the fake launcher below is made by spreading the real module, so `lib.DATA_ROOT` is the repo. A
// profile was lost in exactly this kind of leak (see docs/engineering-notes.md), so this is deliberate.
const pxRoot = mkdtempSync(join(tmpdir(), 'api-px-'));
const pxStore = createProxyStore(pxRoot, {
  usersOf: (id) => Object.keys(store).filter((n) => store[n]?.proxyId === id).sort(),
});
let testProxyResult;
let openedWith = null; // the options the workflow runner gave openBrowser
// The vault, the assignment state and the log are all built on the `lib` DATA_ROOT. Point it at a scratch
// directory: leaving the default writes into the real repo (it happened once with credential-state.json).
const dataRoot = mkdtempSync(join(tmpdir(), 'api-data-'));
// Fake "Home" for the MCP install button: the default writes into the real ~/.cursor, ~/.claude.json...
const mcpHome = mkdtempSync(join(tmpdir(), 'api-home-'));
const mcpSpec = launchSpec({ node: '/usr/bin/node', root: '/app', dataDir: dataRoot });

// Fake launcher: keeps config in memory, the "browser" is an EventEmitter.
const fake = {
  ...launcher,
  DATA_ROOT: dataRoot,
  setArchiveKeySource: () => {},
  listProfileNames: () => Object.keys(store).sort(),
  confOf: (name) => store[name] ?? {},
  saveConf: (name, conf) => void (store[name] = conf),
  createProfile: async (name, conf, opts = {}) => {
    cloned.push([name, opts.template]);
    if (opts.template && gate) await gate;
    if (opts.template === 'broken') throw new Error('cp: no space left on device');
    store[name] = conf;
  },
  profileInfo: (name) => ({ sizeBytes: 1234, lastOpenedAt: null, archived: name === 'ppacked' }),
  hasProfileData: (name) => name !== 'old-chrome',
  cleanProfile: (p) => void (p.cleaned = (p.cleaned ?? 0) + 1),
  async startProfile(name, opts = {}) {
    started.push(name);
    startOpts.push([name, opts]);
    if (gate) await gate;
    if (failNext) {
      failNext = false;
      throw new Error('proxy could not connect');
    }
    const proc = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null });
    const headless = adoptedHeadless || (opts.headless ?? store[name].headless === true);
    return { name, proc, headless, wsUrl: `ws://127.0.0.1:9/devtools/browser/${name}`, proxyPort: store[name].proxy ? 5555 : undefined, timezone: 'Asia/Tokyo' };
  },
  // Must override: the real one empties the profile directory on disk.
  clearProfileData: (name) => (cleared.push(name), { removed: { dir: `/fake/${name}`, archives: [] } }),
  // Must override: the real one deletes the profile directory on disk.
  deleteProfile: (name) => { delete store[name]; return { removed: { dir: `/fake/${name}`, archives: [] } }; },
  proxyStats: async () => proxyStat,
  testProxy: async () => testProxyResult,
  connect: async () => cdpStub ?? (() => { throw new Error('could not connect'); })(),
  // The page a running profile shows; the real one asks the browser over CDP.
  pageUrl: async (p) => pageUrlOf[p.name] ?? null,
  async stopProfile(p) {
    p.proc.exitCode = 0;
    p.proc.emit('exit', 0);
  },
  // Temp profile: tempConf, newTempName, isTempName are pure functions of the real launcher (spread above).
  async startTempProfile(name, conf) {
    started.push(name);
    tempStarts.push([name, conf]);
    if (failNext) {
      failNext = false;
      throw new Error('engine exited early');
    }
    const proc = Object.assign(new EventEmitter(), { pid: 4343, exitCode: null, signalCode: null });
    return { name, proc, temp: true, headless: conf.headless === true, wsUrl: `ws://127.0.0.1:9/devtools/browser/${name}`, timezone: 'Asia/Ho_Chi_Minh', locale: 'vi-VN', ...(tempWindowOverride ? { windowSize: tempWindowOverride } : {}) };
  },
};
let tempStarts = [];
let cleared = [];
let startOpts = [];
let adoptedHeadless = false;
let pageUrlOf = {};
let tempWindowOverride = null;

const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json(), headers: r.headers };
};

before(async () => {
  api = createApi({
    token: TOKEN,
    lib: fake,
    signal: async (pid, sig) => (signals.push([pid, sig]), signals.sent),
    // Pinned so the freeze tests mean the same on a Windows runner; the Windows branch has its own test.
    platform: 'linux',
    store: wfStore,
    proxies: pxStore,
    openBrowser: async (wsUrl, opts) => ((openedWith = opts), browserStub ?? (() => { throw new Error('could not connect'); })()),
    // Real scrypt takes ~300 ms each time; tests lower it, the formula is unchanged.
    vault: createVault(dataRoot, {
      scrypt: { N: 1024, r: 8, p: 1 },
      usersOf: (cid) => Object.keys(store).filter((n) => Object.values(store[n]?.credentials ?? {}).includes(cid)).sort(),
    }),
    revealLimit: { max: 3, windowMs: 60_000 },
    // The real repo skill is only read, never written; the copies go into the fake home.
    mcpInstaller: createMcpInstaller({ home: mcpHome, spec: mcpSpec, skillSrc: skillSource(join(import.meta.dirname, '..', '..')), platform: 'linux', env: {} }),
  });
  await new Promise((r) => api.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${api.server.address().port}`;
});
after(() => {
  api.closeStreams(); // an open SSE stream would make server.close() wait forever
  api.server.close();
  rmSync(wfRoot, { recursive: true, force: true });
  rmSync(pxRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(mcpHome, { recursive: true, force: true });
});
beforeEach(() => {
  pageUrlOf = {};
  store = { p1: {}, p2: { proxy: 'socks5://alice:s3cret@proxy.example:1080', timezone: 'auto' }, ppacked: { compress: true } };
  started = [];
  cleared = [];
  cloned = [];
  failNext = false;
  gate = null;
  proxyStat = null;
  signals = Object.assign([], { sent: 3 });
  cdpStub = null;
  browserStub = null;
  for (const n of wfStore.list()) wfStore.remove(n);
  for (const px of pxStore.list()) pxStore.remove(px.id);
  testProxyResult = { ok: true, ip: '203.0.113.9', country: 'JP', timezone: 'Asia/Tokyo', ms: 412, error: null };
  api.sessions.clear();
  api.temps.clear();
  tempStarts = [];
  startOpts = [];
});

test('missing token, wrong token and wrong Host are all rejected', async () => {
  assert.equal((await call('GET', '/profiles', null, { authorization: '' })).status, 401);
  assert.equal((await call('GET', '/profiles', null, { authorization: 'Bearer wrong' })).status, 401);
  // fetch does not let us set the Host header, so use node:http for the DNS rebinding case.
  const rebind = await new Promise((res, rej) =>
    request(base + '/profiles', { headers: { host: 'evil.example', authorization: `Bearer ${TOKEN}` } }, (r) => res(r.statusCode))
      .on('error', rej)
      .end(),
  );
  assert.equal(rebind, 403);
  const ok = await call('GET', '/profiles');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), null);
});

test('the list does not leak proxy passwords', async () => {
  const { body } = await call('GET', '/profiles');
  assert.deepEqual(body.profiles.map((p) => [p.id, p.status]), [['p1', 'stopped'], ['p2', 'stopped'], ['ppacked', 'stopped']]);
  assert.equal(body.profiles[1].proxy, 'socks5://alice:***@proxy.example:1080');
  assert.doesNotMatch(JSON.stringify(body), /s3cret/);
});

test('create profile: valid, duplicate name, bad name, bad config', async () => {
  const made = await call('POST', '/profiles', { name: 'shop-us-01', timezone: 'America/New_York', locale: 'en-US' });
  assert.equal(made.status, 201);
  assert.deepEqual(store['shop-us-01'], { timezone: 'America/New_York', locale: 'en-US' });
  assert.equal((await call('POST', '/profiles', { name: 'p1' })).status, 409);
  for (const name of ['', '   ', 'a\nb', 'x'.repeat(65), 7]) {
    assert.equal((await call('POST', '/profiles', { name })).body.error?.code, 'invalid_name', String(name));
  }
  for (const bad of [{ proxy: 'ftp://h:1' }, { timezone: 'Nope/Zone' }, { locale: '(x)' }, { engine: 'nope' }, { engine: 'chrome' }, { compress: 'yes' }, { unknown: 1 }]) {
    assert.equal((await call('POST', '/profiles', { name: 'fresh', ...bad })).body.error?.code, 'invalid_config');
  }
  assert.equal(store.fresh, undefined);
});

test('create profile: a name with spaces gets its own safe id and is returned as the name', async () => {
  const made = await call('POST', '/profiles', { name: ' Facebook  Shop 1 ', locale: 'en-US' });
  assert.equal(made.status, 201);
  assert.deepEqual([made.body.id, made.body.name], ['facebook-shop-1', 'Facebook Shop 1']);
  assert.deepEqual(store['facebook-shop-1'], { name: 'Facebook Shop 1', locale: 'en-US' });
  assert.equal((await call('GET', '/profiles/p1')).body.name, 'p1', 'a profile that was never named shows its id');
  // Two names that differ only in case are one folder on macOS, and one profile to a person.
  assert.deepEqual([(await call('POST', '/profiles', { name: 'facebook shop 1' })).body.error.code, (await call('POST', '/profiles', { name: 'P1' })).body.error.code], ['exists', 'exists']);
  assert.equal((await call('POST', '/profiles', { name: 'Tmp-x y' })).body.error.code, 'invalid_name');
});

test('create profile: a name is taken while its profile is still being cloned', async () => {
  // A clone takes seconds, and the name reaches profiles.json only at its end: a second press must not make a twin.
  let open;
  gate = new Promise((r) => (open = r));
  const first = call('POST', '/profiles', { name: 'Shop US 01', template: 'p1' });
  while (!cloned.length) await new Promise((r) => setTimeout(r, 5));
  const second = await call('POST', '/profiles', { name: 'shop us 01' });
  const renamed = await call('PATCH', '/profiles/p1', { name: 'Shop US 01' });
  const other = await call('POST', '/profiles', { name: 'Shop US-01' });
  open();
  assert.equal((await first).body.id, 'shop-us-01');
  assert.deepEqual([second.status, renamed.status], [409, 409]);
  assert.equal(other.body.id, 'shop-us-01-2', 'another name never lands in the folder being written');
  gate = null;
  store.broken = {};
  assert.equal((await call('POST', '/profiles', { name: 'Shop X 1', template: 'broken' })).status, 500);
  assert.equal((await call('POST', '/profiles', { name: 'Shop X 1' })).status, 201, 'a failed clone frees the name');
});

test('rename: only the name changes; the id, settings and running session stay', async () => {
  await call('POST', '/profiles/p2/start');
  const r = await call('PATCH', '/profiles/p2', { name: 'Shop US' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.id, r.body.name, r.body.status], ['p2', 'Shop US', 'running'], 'a running profile can be renamed');
  assert.deepEqual(store.p2, { proxy: 'socks5://alice:s3cret@proxy.example:1080', timezone: 'auto', name: 'Shop US' });
  assert.equal((await call('PATCH', '/profiles/p2', { name: 'shop us' })).body.name, 'shop us', 'changing only the case of its own name is fine');

  // A name or an id that belongs to another profile would send the user, or an agent, into the wrong accounts.
  assert.deepEqual([(await call('PATCH', '/profiles/p1', { name: 'SHOP US' })).status, (await call('PATCH', '/profiles/p1', { name: 'P2' })).status], [409, 409]);
  const taken = await call('POST', '/profiles', { name: 'p2' });
  assert.equal(taken.status, 409);
  assert.match(taken.body.error.message, /"p2" is the id of the profile named "shop us"/, 'says why a name nobody sees is taken');
  assert.deepEqual(store.p1, {}, 'a refused rename changes nothing');

  for (const name of ['', 'a\nb', 7, 'tmp-x']) assert.equal((await call('PATCH', '/profiles/p1', { name })).body.error?.code, 'invalid_name', String(name));
  for (const back of [null, 'p2']) {
    await call('PATCH', '/profiles/p2', { name: 'Shop US' });
    assert.equal((await call('PATCH', '/profiles/p2', { name: back })).body.name, 'p2', 'null or the id goes back to the id');
    assert.equal('name' in store.p2, false);
  }
  const { id } = (await call('POST', '/temp-profiles', {})).body;
  assert.equal((await call('PATCH', `/profiles/${id}`, { name: 'x' })).status, 409);
});

test('body must be a JSON object', async () => {
  const text = await fetch(base + '/profiles', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'text/plain' }, body: '{"name":"x1"}' });
  assert.equal(text.status, 415);
  const broken = await fetch(base + '/profiles', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '[1]' });
  assert.equal(broken.status, 400);
  assert.equal(store.x1, undefined);
});

test('reopenLast: on by default, PATCH can turn it off/on again, null returns to the default', async () => {
  assert.equal((await call('GET', '/profiles/p1')).body.reopenLast, true);
  assert.equal((await call('GET', '/profiles/p1')).body.engine, 'fingerprint-chromium', 'a profile with no engine runs the managed one');
  const r = await call('PATCH', '/profiles/p1', { reopenLast: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.reopenLast, false);
  assert.equal(store.p1.reopenLast, false);
  assert.equal((await call('PATCH', '/profiles/p1', { reopenLast: 'no' })).status, 400);
  assert.equal((await call('PATCH', '/profiles/p1', { reopenLast: null })).body.reopenLast, true);
  assert.equal('reopenLast' in store.p1, false);
  const c = await call('POST', '/profiles', { name: 'no-reopen', reopenLast: false });
  assert.equal(c.status, 201);
  assert.equal(c.body.reopenLast, false);
});

test('PATCH edits and clears fields', async () => {
  const r = await call('PATCH', '/profiles/p2', { timezone: null, locale: 'ja-JP' });
  assert.equal(r.status, 200);
  assert.deepEqual(store.p2, { proxy: 'socks5://alice:s3cret@proxy.example:1080', locale: 'ja-JP' });
  assert.equal((await call('PATCH', '/profiles/p2', { proxy: 'not-a-url' })).status, 400);
  assert.equal((await call('PATCH', '/profiles/missing', { locale: 'ja-JP' })).status, 404);
});

test('fingerprint options: PATCH stores created, the view returns created, null clears created', async () => {
  // fpPlatform is pinned: an unset one means the host's OS, and 15.2.0 is no Linux or Windows version (fpCheck refuses it).
  const fp = { fpPlatform: 'macos', fpPlatformVersion: '15.2.0', fpCpuCores: 8, fpBrand: 'Edge', fpKeepReal: ['audio'] };
  const r = await call('PATCH', '/profiles/p1', fp);
  assert.equal(r.status, 200);
  assert.deepEqual(store.p1, fp);
  assert.deepEqual([r.body.fpPlatformVersion, r.body.fpCpuCores, r.body.fpBrand, r.body.fpKeepReal], ['15.2.0', 8, 'Edge', ['audio']]);
  assert.equal((await call('PATCH', '/profiles/p1', { fpBrand: 'Opera' })).status, 400);
  // An empty list is "nothing kept real", so it must clear the old list rather than be ignored.
  assert.equal((await call('PATCH', '/profiles/p1', { fpKeepReal: [] })).body.fpKeepReal.length, 0);
  assert.equal(store.p1.fpKeepReal, undefined);
  const c = await call('PATCH', '/profiles/p1', { fpPlatform: null, fpPlatformVersion: null, fpCpuCores: null, fpBrand: null, fpKeepReal: null });
  assert.deepEqual([c.body.fpPlatformVersion, c.body.fpCpuCores, c.body.fpBrand, c.body.fpKeepReal], [null, null, null, []]);
});

test('a device that cannot exist is refused on create, PATCH (the merged result) and temp profiles', async () => {
  const other = launcher.hostPlatform(process.platform) === 'windows' ? 'macos' : 'windows';
  const c = await call('POST', '/profiles', { name: 'conflicting', fpPlatform: other, fpKeepReal: ['gpu'] });
  assert.deepEqual([c.status, c.body.error.code], [400, 'invalid_config']);
  assert.match(c.body.error.message, /real GPU/);
  assert.equal(c.body.error.details.reason, 'real_gpu_other_os', 'the UI says it in its own language from this code');
  assert.equal(store['conflicting'], undefined, 'nothing saved');
  // Each PATCH alone is fine; together they describe the contradiction, so the merged config is what gets checked.
  assert.equal((await call('PATCH', '/profiles/p1', { fpKeepReal: ['gpu'] })).status, 200);
  const p = await call('PATCH', '/profiles/p1', { fpPlatform: other });
  assert.equal(p.status, 400);
  assert.equal(store.p1.fpPlatform, undefined, 'the stored profile is untouched');
  assert.equal((await call('POST', '/temp-profiles', { fpPlatform: other, fpKeepReal: ['gpu'] })).status, 400);
});

test('the profile view lists the settings that are easy to spot', async () => {
  const other = launcher.hostPlatform(process.platform) === 'windows' ? 'macos' : 'windows';
  assert.deepEqual((await call('GET', '/profiles/p1')).body.fpWarnings, []);
  const r = await call('PATCH', '/profiles/p2', { fpPlatform: other, locale: 'ja-JP' });
  assert.deepEqual(r.body.fpWarnings.map((w) => w.code), ['platform_not_host', 'locale_not_auto']);
});

test('reset-fingerprint: a new device for a closed profile, with its browser data kept or cleared', async () => {
  store.p2 = { ...store.p2, fpSeed: 9, fpCpuCores: 8, fpBrand: 'Edge' };
  const r = await call('POST', '/profiles/p2/reset-fingerprint', {});
  assert.equal(r.status, 200);
  assert.notEqual(r.body.fpSeed, 9);
  assert.notEqual(r.body.fpSeed % 3, 0, 'another memory group, or Fingerprint.com sees the same visitor');
  assert.deepEqual([r.body.fpCpuCores, r.body.fpBrand], [null, null], 'the overrides belonged to the old device');
  assert.equal(store.p2.proxy, 'socks5://alice:s3cret@proxy.example:1080', 'the network settings stay');
  assert.equal(r.body.dataCleared, false);
  assert.deepEqual(cleared, [], 'cookies and sessions are kept unless asked');

  const w = await call('POST', '/profiles/p1/reset-fingerprint', { clearData: true });
  assert.deepEqual([w.status, w.body.dataCleared, cleared], [200, true, ['p1']]);

  // An empty body is allowed: a curl user just wants a new device.
  assert.equal((await call('POST', '/profiles/p1/reset-fingerprint')).status, 200);
  assert.equal((await call('POST', '/profiles/p1/reset-fingerprint', { clearData: 'yes' })).status, 400);
  assert.equal((await call('POST', '/profiles/p1/reset-fingerprint', { seed: 1 })).status, 400);
  assert.equal((await call('POST', '/profiles/missing/reset-fingerprint', {})).status, 404);

  // Open: the running browser keeps its device until it closes, and clearing its folder under it breaks it.
  await call('POST', '/profiles/p1/start');
  const busy = await call('POST', '/profiles/p1/reset-fingerprint', { clearData: true });
  assert.deepEqual([busy.status, busy.body.error.code], [409, 'running']);
  assert.deepEqual(cleared, ['p1']);
  // A temporary profile is deleted when it stops, so "stop and retry" would lead to a 404.
  const tmp = (await call('POST', '/temp-profiles', {})).body.id;
  const t = await call('POST', `/profiles/${tmp}/reset-fingerprint`, {});
  assert.deepEqual([t.status, t.body.error.code], [409, 'temporary']);
});

test('start returns the CDP endpoint; a second start reuses the running session', async () => {
  const a = await call('POST', '/profiles/p2/start');
  assert.equal(a.status, 200);
  assert.equal(a.body.status, 'running');
  assert.deepEqual(
    [a.body.session.wsUrl, a.body.session.pid, a.body.session.proxied, a.body.session.timezone],
    ['ws://127.0.0.1:9/devtools/browser/p2', 4242, true, 'Asia/Tokyo'],
  );
  const b = await call('POST', '/profiles/p2/start');
  assert.equal(b.body.session.startedAt, a.body.session.startedAt);
  assert.deepEqual(started, ['p2']);
});

test('headless: a profile setting (off by default) that PATCH and POST /profiles accept', async () => {
  assert.equal((await call('GET', '/profiles/p1')).body.headless, false);
  const r = await call('PATCH', '/profiles/p1', { headless: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.headless, true);
  assert.equal(store.p1.headless, true);
  assert.equal((await call('PATCH', '/profiles/p1', { headless: 'yes' })).status, 400);
  assert.equal((await call('PATCH', '/profiles/p1', { headless: null })).body.headless, false);
  assert.equal((await call('POST', '/profiles', { name: 'an', headless: true })).body.headless, true);
});

test('start { headless } overrides the setting for this launch only, and the session says which mode it runs in', async () => {
  const a = await call('POST', '/profiles/p1/start', { headless: true });
  assert.equal(a.status, 200);
  assert.deepEqual(startOpts, [['p1', { headless: true }]]);
  assert.equal(a.body.session.headless, true);
  assert.equal(a.body.headless, false, 'the saved setting is untouched');
  assert.equal(store.p1.headless, undefined);
  // Without a body (the old call) it still works and passes no override.
  const b = await call('POST', '/profiles/p2/start');
  assert.equal(b.status, 200);
  assert.deepEqual(startOpts[1], ['p2', {}]);
  assert.equal(b.body.session.headless, false);
});

test('start { headless } on a profile already open in the other mode: 409, rather than silently returning a window', async () => {
  await call('POST', '/profiles/p1/start');
  const r = await call('POST', '/profiles/p1/start', { headless: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'running_other_mode');
  assert.match(r.body.error.message, /stop/);
  // Asking for the mode it already runs in, or for no mode, is the usual "already running" answer.
  assert.equal((await call('POST', '/profiles/p1/start', { headless: false })).status, 200);
  assert.equal((await call('POST', '/profiles/p1/start')).status, 200);
  assert.equal((await call('POST', '/profiles/p2/start', { headless: 'yes' })).status, 400);
  assert.equal((await call('POST', '/profiles/p2/start', { unknown: 1 })).status, 400, 'only headless may be passed at start');
  assert.deepEqual(started, ['p1']);
});

test('start { headless, reopen: true } closes a profile open in the other mode and reopens it on the same page', async () => {
  // A headless run stuck on a checkpoint or 2FA: the user needs a window on that page, with the cookies kept.
  await call('POST', '/profiles/p1/start', { headless: true });
  pageUrlOf.p1 = 'https://shop.example/checkpoint?step=2';
  const r = await call('POST', '/profiles/p1/start', { headless: false, reopen: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.session.headless, false, 'it now runs with a window');
  assert.deepEqual(startOpts.at(-1), ['p1', { headless: false, startUrl: 'https://shop.example/checkpoint?step=2' }], 'reopened on the page it showed');
  assert.deepEqual(started, ['p1', 'p1']);
  // Already in the asked mode: reopen changes nothing (no second close and launch).
  assert.equal((await call('POST', '/profiles/p1/start', { headless: false, reopen: true })).status, 200);
  assert.deepEqual(started, ['p1', 'p1']);
  // A page that cannot be read (a blank tab) still reopens, just without a start page.
  await call('POST', '/profiles/p2/start', { headless: false });
  const b = await call('POST', '/profiles/p2/start', { headless: true, reopen: true });
  assert.equal(b.body.session.headless, true);
  assert.deepEqual(startOpts.at(-1), ['p2', { headless: true }]);
});

test('start reopen: refused while the profile is frozen, instead of hanging on a browser that cannot answer', async () => {
  await call('POST', '/profiles/p1/start', { headless: true });
  await call('POST', '/profiles/p1/freeze');
  const r = await call('POST', '/profiles/p1/start', { headless: false, reopen: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'frozen');
  assert.match(r.body.error.message, /unfreeze/);
  assert.deepEqual(started, ['p1'], 'nothing was closed or reopened');
});

test('start reopen: refused for a temporary profile, without headless, or when not a boolean', async () => {
  const t = await call('POST', '/temp-profiles', { headless: true });
  // Closing a temporary profile deletes it, so "reopen" would lose the very session the user wants to take over.
  const r = await call('POST', `/profiles/${t.body.id}/start`, { headless: false, reopen: true });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'temporary');
  assert.equal((await call('GET', `/profiles/${t.body.id}`)).body.session.headless, true, 'the temporary profile keeps running');
  assert.equal((await call('POST', '/profiles/p1/start', { reopen: true })).status, 400, 'reopen needs the mode to switch to');
  assert.equal((await call('POST', '/profiles/p1/start', { headless: true, reopen: 'yes' })).status, 400);
  await call('POST', `/profiles/${t.body.id}/stop`);
});

test('an adopted profile reports the mode it really runs in, not the saved setting', async () => {
  // p1 is saved with a window but was opened headless before the API restarted; adoption goes through start() with no body.
  adoptedHeadless = true;
  fake.adoptOrphans = async () => ({ adopted: ['p1'], held: [] });
  try {
    await api.adopt();
  } finally {
    delete fake.adoptOrphans;
    adoptedHeadless = false;
  }
  assert.equal((await call('GET', '/profiles/p1')).body.session.headless, true);
  // The mode check must compare against the real mode: asking for a window is refused, asking for headless is the usual reply.
  assert.equal((await call('POST', '/profiles/p1/start', { headless: false })).status, 409);
  assert.equal((await call('POST', '/profiles/p1/start', { headless: true })).status, 200);
});

test('start with a chunked body and no Content-Type is refused, not silently read as "no override"', async () => {
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"headless":true}')); c.close(); } });
  const r = await fetch(`${base}/profiles/p1/start`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body, duplex: 'half' });
  assert.equal(r.status, 415);
  assert.deepEqual(started, [], 'nothing is opened');
});

test('temp profile: the reported window size is the one the launcher really used', async () => {
  // Headless clamps the window to the screen, so the drawn size is not always the size Chrome got.
  tempWindowOverride = '1512,900';
  try {
    const r = await call('POST', '/temp-profiles', { headless: true, windowSize: '1600,900' });
    assert.equal(r.body.windowSize, '1512,900');
  } finally {
    tempWindowOverride = null;
  }
});

test('temp profile: headless is accepted when opening one', async () => {
  const r = await call('POST', '/temp-profiles', { headless: true });
  assert.equal(r.status, 201);
  assert.equal(tempStarts[0][1].headless, true);
  assert.equal(r.body.headless, true);
});

test('two simultaneous start requests open only once', async () => {
  let open;
  gate = new Promise((r) => (open = r));
  const both = [call('POST', '/profiles/p1/start'), call('POST', '/profiles/p1/start')];
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await call('GET', '/profiles/p1')).body.status, 'starting');
  open();
  const [a, b] = await Promise.all(both);
  assert.deepEqual([a.status, b.status, started], [200, 200, ['p1']]);
});

test('stop closes and cleans up; a second stop is not an error', async () => {
  await call('POST', '/profiles/p1/start');
  const profile = api.sessions.get('p1').profile;
  const r = await call('POST', '/profiles/p1/stop');
  assert.deepEqual([r.status, r.body.status, r.body.session], [200, 'stopped', null]);
  assert.ok(profile.cleaned >= 1);
  assert.equal((await call('POST', '/profiles/p1/stop')).status, 200);
  assert.equal((await call('POST', '/profiles/missing/stop')).status, 404);
});

test('when the browser exits on its own the status goes back to stopped', async () => {
  await call('POST', '/profiles/p1/start');
  const { profile } = api.sessions.get('p1');
  profile.proc.exitCode = 0;
  profile.proc.emit('exit', 0);
  assert.equal((await call('GET', '/profiles/p1')).body.status, 'stopped');
  assert.equal(profile.cleaned, 1);
});

test('start failure: returns 500 and leaves no dangling session', async () => {
  failNext = true;
  const r = await call('POST', '/profiles/p1/start');
  assert.deepEqual([r.status, r.body.error.code], [500, 'start_failed']);
  assert.equal((await call('GET', '/profiles/p1')).body.status, 'stopped');
  assert.equal((await call('POST', '/profiles/p1/start')).status, 200);
});

test('unknown paths and unknown profiles return 404', async () => {
  for (const [m, p] of [['GET', '/'], ['GET', '/profiles/missing'], ['POST', '/profiles/p1/bogus'], ['GET', '/profiles/%E0%A4%A']]) {
    assert.equal((await call(m, p)).status, 404, `${m} ${p}`);
  }
});

test('create a profile from a template: clone, and the template must be usable', async () => {
  const ok = await call('POST', '/profiles', { name: 'copy-1', template: 'p1', compress: true });
  assert.equal(ok.status, 201);
  assert.deepEqual(cloned, [['copy-1', 'p1']]);
  assert.deepEqual(store['copy-1'], { compress: true });
  assert.equal(ok.body.compress, true);

  // The template is missing, or the template name is a disguised path.
  for (const template of ['missing', '../p1', 'a b', '..']) {
    const r = await call('POST', '/profiles', { name: `x-${Math.random().toString(36).slice(2, 8)}`, template });
    assert.deepEqual([r.status, r.body.error.code], [404, 'template_not_found'], template);
  }

  // The template is open: Chrome is mid-write on its files.
  await call('POST', '/profiles/p1/start');
  const running = await call('POST', '/profiles', { name: 'copy-2', template: 'p1' });
  assert.deepEqual([running.status, running.body.error.code], [409, 'template_running']);
  assert.match(running.body.error.message, /POST \/profiles\/p1\/stop/);

  // A former stock Chrome profile: listed (it has settings) but with nothing in the engine's folder to copy. A 404 that
  // says so, not a 500 carrying an internal path.
  store['old-chrome'] = { engine: 'chrome' };
  const legacy = await call('POST', '/profiles', { name: 'copy-old', template: 'old-chrome' });
  assert.deepEqual([legacy.status, legacy.body.error.code], [404, 'template_not_found']);
  assert.match(legacy.body.error.message, /no data to copy/);
  assert.equal(store['copy-old'], undefined);
  delete store['old-chrome'];

  // The template is archived: there is no directory to copy yet.
  const archived = await call('POST', '/profiles', { name: 'copy-3', template: 'ppacked' });
  assert.deepEqual([archived.status, archived.body.error.code], [409, 'template_archived']);

  // The new profile name must still be valid, checked even before the template.
  assert.equal((await call('POST', '/profiles', { name: '..', template: 'p1' })).body.error.code, 'invalid_name');

  // Clone fails: no entry is left in the config.
  store.broken = {};
  const failed = await call('POST', '/profiles', { name: 'copy-4', template: 'broken' });
  assert.deepEqual([failed.status, failed.body.error.code], [500, 'clone_failed']);
  assert.equal(store['copy-4'], undefined);
});

// --------------------------------------------------------------------------
// Serving the UI page (the `ui` flag)
// --------------------------------------------------------------------------

/** A dedicated server so the tests above are unaffected (they run with ui off). */
const withUi = async (fn) => {
  const a = createApi({ token: TOKEN, lib: fake, ui: true });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${a.server.address().port}`);
  } finally {
    a.server.close();
  }
};

test('ui off (default): GET / still demands a token and serves no file', async () => {
  const r = await fetch(base + '/', { headers: { authorization: '' } });
  assert.equal(r.status, 401);
  const withToken = await fetch(base + '/', { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual([withToken.status, (await withToken.json()).error.code], [404, 'not_found']);
});

test('ui on: the page loads without a token and the token is injected into it', async () => {
  await withUi(async (root) => {
    const r = await fetch(root + '/'); // deliberately send no Authorization
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/html/);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const html = await r.text();
    assert.ok(html.includes(TOKEN), 'the token must be injected into the page');
    assert.ok(!html.includes('%API_TOKEN%'), 'the marker must be fully replaced');

    // Other static files are served too, and still carry no CORS header.
    const css = await fetch(root + '/dist/app.css');
    assert.deepEqual([css.status, css.headers.get('access-control-allow-origin')], [200, null]);
  });
});

test('GET /version: the running app version, behind the token like every route', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const r = await fetch(base + '/version', { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual([r.status, await r.json()], [200, { version: pkg.version }], 'a bug report needs to say which build it came from');
  assert.equal((await fetch(base + '/version')).status, 401);
});

test('ui on: the page carries the app version, for the sidebar', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  await withUi(async (root) => {
    const html = await (await fetch(root + '/')).text();
    assert.ok(html.includes(`version: '${pkg.version}'`), 'the version must be injected into the page');
    assert.ok(!html.includes('%APP_VERSION%'), 'the marker must be fully replaced');
  });
});

test('ui on: does not escape ui/, does not serve odd extensions, the API still demands a token', async () => {
  await withUi(async (root) => {
    // Going outside the ui/ directory falls through to the token layer -> 401, no file is exposed.
    for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/%2e%2e/etc/hosts']) {
      const r = await fetch(root + path);
      assert.equal(r.status, 401, path);
    }
    // An extension not on the allow list is not served.
    assert.equal((await fetch(root + '/README.md')).status, 401);
    // And the API keeps its old rules.
    assert.equal((await fetch(root + '/profiles')).status, 401);
    assert.equal((await fetch(root + '/profiles', { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200);
    // POST never enters the static-file branch.
    assert.equal((await fetch(root + '/', { method: 'POST' })).status, 401);
  });
});

test('session carries process metrics (null when they cannot be measured)', async () => {
  const { body } = await call('POST', '/profiles/p2/start');
  for (const k of ['rssBytes', 'cpuPct', 'processes']) {
    assert.ok(k in body.session, `missing session.${k}`);
  }
  // pid 4242 of the fake launcher does not exist, so ps does not see it -> null.
  assert.deepEqual([body.session.rssBytes, body.session.cpuPct], [null, null]);
});

test('session reports a failing proxy path', async () => {
  // p1 has no proxy -> the forwarder is not asked, all proxy figures are null.
  const noProxy = (await call('POST', '/profiles/p1/start')).body;
  assert.deepEqual(
    [noProxy.session.proxyFailedRecent, noProxy.session.proxyLastError],
    [null, null],
  );

  // p2 has a proxy and the upstream is refusing.
  proxyStat = {
    opened: 3,
    failed: 12,
    recent: 12,
    recentOk: 0,
    hosts: ['www.google.com:443'],
    last: 'www.google.com:443 -> upstream refused: HTTP/1.1 503 Service Unavailable',
    lastAt: Date.now(),
  };
  const { body } = await call('POST', '/profiles/p2/start');
  assert.equal(body.status, 'running', 'the process is still alive, the API must not lie about it');
  assert.deepEqual(
    [body.session.proxyOpened, body.session.proxyFailed, body.session.proxyFailedRecent, body.session.proxyOkRecent],
    [3, 12, 12, 0],
  );
  assert.deepEqual(body.session.proxyHosts, ['www.google.com:443']);
  assert.match(body.session.proxyLastError, /503 Service Unavailable/);
  assert.ok(body.session.proxyLastErrorAt > 0);
});

// --- DELETE /profiles/:id ---------------------------------------------------

test('delete profile: must be closed first, and once deleted it disappears from the list', async () => {
  await call('POST', '/profiles/p1/start');
  const busy = await call('DELETE', '/profiles/p1');
  assert.deepEqual([busy.status, busy.body.error.code], [409, 'running']);
  assert.ok(store.p1, 'a refusal must not delete anything');

  await call('POST', '/profiles/p1/stop');
  const gone = await call('DELETE', '/profiles/p1');
  assert.deepEqual([gone.status, gone.body.deleted], [200, true]);
  assert.equal(store.p1, undefined);
  assert.equal((await call('GET', '/profiles/p1')).status, 404);
  // A second delete is 404, not 500.
  assert.equal((await call('DELETE', '/profiles/p1')).status, 404);
});

// --- POST /profiles/:id/netcheck --------------------------------------------

test('netcheck: a profile that is not open gives 409, an open one returns the measurement', async () => {
  const off = await call('POST', '/profiles/p2/netcheck');
  assert.deepEqual([off.status, off.body.error.code], [409, 'not_running']);

  await call('POST', '/profiles/p2/start');
  // Fake CDP: returns exactly the shape probeNetwork expects.
  const sent = [];
  cdpStub = {
    send: async (method, params) => {
      sent.push(method);
      if (method === 'Target.createTarget') return { targetId: 't1' };
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            value: {
              page: JSON.stringify({ ip: '203.0.113.9', country: 'VN', timezone: 'Asia/Ho_Chi_Minh' }),
              timezone: 'Asia/Ho_Chi_Minh',
              intlLocale: 'vi-VN',
              language: 'vi-VN',
              languages: ['vi-VN'],
              webdriver: false,
              candidates: ['candidate:1 1 udp 1 203.0.113.9 1 typ srflx raddr 0.0.0.0'],
            },
          },
        };
      }
      return {};
    },
    once: async () => ({}),
    close: () => sent.push('close'),
  };
  const { status, body } = await call('POST', '/profiles/p2/netcheck');
  assert.equal(status, 200);
  assert.deepEqual([body.exitIp, body.exitCountry, body.timezoneMatches], ['203.0.113.9', 'VN', true]);
  assert.deepEqual(body.webrtcLeaksOtherIp, [], 'an IP in a candidate equal to the exit IP is not a leak');
  assert.ok(sent.includes('Target.closeTarget'), 'the tab just opened must be closed');
  assert.ok(sent.includes('close'), 'the CDP connection must be closed');
  // Must not close the user's browser.
  assert.ok(!sent.includes('Browser.close'));
  assert.equal((await call('GET', '/profiles/p2')).body.status, 'running');
});

test('netcheck: a failed CDP connection gives 502, not 500', async () => {
  await call('POST', '/profiles/p2/start');
  const { status, body } = await call('POST', '/profiles/p2/netcheck');
  assert.deepEqual([status, body.error.code], [502, 'cdp_unreachable']);
});

// --- freeze / unfreeze ------------------------------------------------------

test('freeze: SIGSTOP the whole tree, unfreeze sends SIGCONT, the status shows in the session', async () => {
  assert.equal((await call('POST', '/profiles/p1/freeze')).body.error.code, 'not_running');

  await call('POST', '/profiles/p1/start');
  assert.equal((await call('GET', '/profiles/p1')).body.session.frozen, false);
  assert.equal((await call('GET', '/profiles/p1')).body.session.freezable, true, 'the UI only offers Freeze where it works');

  const f = await call('POST', '/profiles/p1/freeze');
  assert.deepEqual([f.status, f.body.session.frozen], [200, true]);
  assert.deepEqual(signals.at(-1), [4242, 'SIGSTOP']);

  const u = await call('POST', '/profiles/p1/unfreeze');
  assert.deepEqual([u.status, u.body.session.frozen], [200, false]);
  assert.deepEqual(signals.at(-1), [4242, 'SIGCONT']);
});

test('freeze: no process found gives 409, it does not silently report success', async () => {
  await call('POST', '/profiles/p1/start');
  signals.sent = 0;
  const { status, body } = await call('POST', '/profiles/p1/freeze');
  assert.deepEqual([status, body.error.code], [409, 'no_process']);
  assert.equal((await call('GET', '/profiles/p1')).body.session.frozen, false);
});

// --- Workflow ---------------------------------------------------------------

const WF = {
  description: 'Search the page',
  steps: [
    { op: 'navigate', url: 'https://x.test/{{account}}' },
    { op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{keyword}}', submit: true },
    { op: 'extract', as: 'title', what: 'title' },
  ],
};

test('workflow: write, read, list with parameters, delete', async () => {
  assert.deepEqual((await call('GET', '/workflows')).body, { workflows: [] });

  const put = await call('PUT', '/workflows/search', WF);
  assert.equal(put.status, 200);
  assert.deepEqual(put.body.params.sort(), ['account', 'keyword']);

  const list = (await call('GET', '/workflows')).body.workflows;
  assert.deepEqual(
    [list.length, list[0].name, list[0].steps, list[0].description],
    [1, 'search', 3, 'Search the page'],
  );

  assert.equal((await call('GET', '/workflows/search')).body.steps.length, 3);
  assert.equal((await call('DELETE', '/workflows/search')).body.deleted, true);
  assert.deepEqual((await call('GET', '/workflows')).body.workflows, []);
  assert.equal((await call('GET', '/workflows/search')).status, 404);
});

test('workflow: a bad step gives 400 with the reason, no file is written', async () => {
  const bad = await call('PUT', '/workflows/broken', { steps: [{ op: 'click' }] });
  assert.deepEqual([bad.status, bad.body.error.code], [400, 'invalid_workflow']);
  assert.match(bad.body.error.message, /"target"/);
  assert.deepEqual((await call('GET', '/workflows')).body.workflows, []);

  const scheme = await call('PUT', '/workflows/broken', { steps: [{ op: 'navigate', url: 'file:///etc/passwd' }] });
  assert.deepEqual([scheme.status, scheme.body.error.code], [400, 'invalid_workflow']);
});

test('workflow: names disguised as paths are blocked', async () => {
  // '..%2f…' decodes to '../…' so it becomes 3 path segments -> 404;
  // '.hidden' is 2 segments, reaches the store and is stopped by the invalid name -> 400.
  // Either is fine, as long as no file gets written.
  for (const bad of ['..%2fbi-mat', '.hidden', '%2e%2e%2fx']) {
    const r = await call('PUT', `/workflows/${bad}`, WF);
    assert.ok([400, 404].includes(r.status), `${bad} -> ${r.status}`);
  }
  assert.deepEqual((await call('GET', '/workflows')).body.workflows, []);
});

test('workflow: run on an open profile, returns the extracted data', async () => {
  await call('PUT', '/workflows/search', WF);

  const off = await call('POST', '/profiles/p1/workflows/search/run', { params: {} });
  assert.deepEqual([off.status, off.body.error.code], [409, 'not_running']);

  await call('POST', '/profiles/p1/start');
  const acts = [];
  let closed = false;
  browserStub = {
    axNodes: async () => [
      { backendDOMNodeId: 7, role: { value: 'textbox' }, name: { value: 'Search' } },
    ],
    pageInfo: async () => ({ url: 'https://x.test/an', title: 'Results' }),
    snapshot: async () => '- textbox "Search" [ref=7]',
    navigate: async (url) => acts.push(['navigate', url]),
    type: async (ref, t, o) => acts.push(['type', ref, t, o]),
    click: async (ref) => acts.push(['click', ref]),
    key: async (k) => acts.push(['key', k]),
    close: () => (closed = true),
  };

  const { status, body } = await call('POST', '/profiles/p1/workflows/search/run', {
    params: { account: 'an', keyword: 'coffee' },
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.extracted, { title: 'Results' });
  assert.deepEqual(acts, [
    ['navigate', 'https://x.test/an'],
    ['type', 7, 'coffee', { clear: false, submit: true }],
  ]);
  assert.ok(closed, 'the CDP connection must be closed after the run finishes');
  // The run's Browser must know this server's address, so a workflow step can never read or drive the UI page.
  assert.equal(openedWith?.apiUrl, base);
});

test('workflow: writeData goes into <data>/exports, waitDownload watches <data>/downloads/<profile>', async () => {
  await call('PUT', '/workflows/write-file', {
    steps: [
      { op: 'writeData', file: 'results.csv', rows: { name: 'Lan', status: 'done' }, as: 'file' },
      { op: 'waitDownload', as: 'download', timeoutMs: 3000 },
    ],
  });
  await call('POST', '/profiles/p1/start');
  const dl = join(dataRoot, 'downloads', 'p1');
  mkdirSync(dl, { recursive: true });
  // The download finishes after the run started, so it counts as new.
  setTimeout(() => writeFileSync(join(dl, 'report.pdf'), 'x'), 300);
  browserStub = { axNodes: async () => [], snapshot: async () => '', close: () => {} };
  const { status, body } = await call('POST', '/profiles/p1/workflows/write-file/run', {});
  assert.equal(status, 200);
  assert.equal(body.ok, true, body.error);
  assert.equal(body.extracted.file, join(dataRoot, 'exports', 'results.csv'));
  assert.match(readFileSync(body.extracted.file, 'utf8'), /name,status\r\nLan,done/);
  assert.equal(body.extracted.download, join(dl, 'report.pdf'));
});

test('GET /profiles/:id/downloads lists the download folder newest first; an unknown profile is 404', async () => {
  const dl = join(dataRoot, 'downloads', 'p2');
  mkdirSync(dl, { recursive: true });
  writeFileSync(join(dl, 'a.csv'), 'abc');
  const { status, body } = await call('GET', '/profiles/p2/downloads');
  assert.equal(status, 200);
  assert.equal(body.dir, dl);
  assert.deepEqual(body.files.map((f) => [f.name, f.size, f.complete]), [['a.csv', 3, true]]);
  const none = await call('GET', '/profiles/missing/downloads');
  assert.equal(none.status, 404);
});

test('workflow: a missing parameter gives ok:false and stops at the right step, not a 500', async () => {
  await call('PUT', '/workflows/search', WF);
  await call('POST', '/profiles/p1/start');
  browserStub = {
    axNodes: async () => [],
    pageInfo: async () => ({ url: '', title: '' }),
    snapshot: async () => '',
    navigate: async () => {},
    close: () => {},
  };
  const { status, body } = await call('POST', '/profiles/p1/workflows/search/run', { params: {} });
  assert.equal(status, 200, 'a failing workflow is a result, not an HTTP error');
  assert.deepEqual([body.ok, body.failedAt], [false, 1]);
  assert.match(body.error, /"account"/);
});

test('workflow: running a workflow that does not exist gives 404', async () => {
  await call('POST', '/profiles/p1/start');
  const r = await call('POST', '/profiles/p1/workflows/missing/run', {});
  assert.deepEqual([r.status, r.body.error.code], [404, 'invalid_workflow']);
});

// --- GET /events (SSE stream) -------------------------------------------------

/** A dedicated server for the stream tests: two shortened beats, and shut down completely when done. */
const withApi = async (opts, fn) => {
  const a = createApi({ token: TOKEN, lib: fake, ...opts });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  try {
    await fn(a, `http://127.0.0.1:${a.server.address().port}`);
  } finally {
    a.closeStreams();
    a.server.close();
    a.server.closeIdleConnections(); // Node's fetch keeps keep-alive sockets around
  }
};

/**
 * Connect to /events the way a real client does: fetch() with an
 * Authorization header, then split the SSE frames itself. Remember close(), or the connection hangs around.
 */
async function openStream(root = base, headers = {}) {
  const ctl = new AbortController();
  const res = await fetch(root + '/events', {
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
    signal: ctl.signal,
  });
  const reader = res.ok ? res.body.getReader() : null;
  const dec = new TextDecoder();
  let buf = '';
  return {
    res,
    close: () => ctl.abort(),
    /** Next frame: { comment } for a heartbeat, { event, data } for an event. */
    async next() {
      for (;;) {
        const i = buf.indexOf('\n\n');
        if (i === -1) {
          const { value, done } = await reader.read();
          if (done) throw new Error('stream closed early');
          buf += dec.decode(value, { stream: true });
          continue;
        }
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (block.startsWith(':')) return { comment: block.slice(1).trim() };
        return {
          event: /^event: *(.*)$/m.exec(block)?.[1] ?? null,
          data: JSON.parse(/^data: *(.*)$/m.exec(block)?.[1] ?? 'null'),
        };
      }
    },
    /** Read up to the first frame that satisfies `ok`, skipping heartbeats and metrics beats. */
    async until(ok) {
      for (let i = 0; i < 40; i++) {
        const f = await this.next();
        if (f.data && ok(f.data)) return f;
      }
      throw new Error('the expected event never appeared');
    },
  };
}

const waitFor = async (ok, what) => {
  for (let i = 0; i < 100; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(what);
};

test('/events: a missing or wrong token gives 401, no stream is opened', async () => {
  for (const authorization of ['', 'Bearer wrong']) {
    const r = await fetch(base + '/events', { headers: { authorization } });
    assert.equal(r.status, 401, authorization || '(no header)');
    assert.doesNotMatch(r.headers.get('content-type') ?? '', /event-stream/);
    await r.body.cancel();
  }
  assert.equal(api.streams.size, 0, 'a rejected request must not leave any stream behind');
});

test('/events: on connect it immediately gets the full state, without calling GET /profiles', async () => {
  const s = await openStream();
  try {
    assert.match(s.res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(s.res.headers.get('cache-control'), 'no-store');
    // The first frame is a keep-alive comment, then the state.
    assert.ok((await s.next()).comment, 'the first frame must be a comment');
    const { event, data } = await s.next();
    assert.equal(event, 'profiles');
    assert.equal(data.reason, 'hello');
    assert.deepEqual(data.profiles.map((p) => [p.id, p.status]), [['p1', 'stopped'], ['p2', 'stopped'], ['ppacked', 'stopped']]);
    // And it still leaks no proxy password, just like GET /profiles.
    assert.doesNotMatch(JSON.stringify(data), /s3cret/);
  } finally {
    s.close();
  }
});

test('/events: every state change is pushed', async () => {
  const s = await openStream();
  try {
    await s.until((d) => d.reason === 'hello');

    await call('POST', '/profiles/p1/start');
    const run = await s.until((d) => d.profiles.find((p) => p.id === 'p1').status === 'running');
    assert.equal(run.data.profiles.find((p) => p.id === 'p1').session.pid, 4242);

    await call('POST', '/profiles/p1/freeze');
    await s.until((d) => d.profiles.find((p) => p.id === 'p1').session?.frozen === true);

    await call('POST', '/profiles/p1/stop');
    await s.until((d) => d.profiles.find((p) => p.id === 'p1').status === 'stopped');

    await call('POST', '/profiles', { name: 'brand-new', locale: 'ja-JP' });
    await s.until((d) => d.profiles.some((p) => p.id === 'brand-new'));

    await call('PATCH', '/profiles/brand-new', { locale: 'vi-VN' });
    await s.until((d) => d.profiles.find((p) => p.id === 'brand-new')?.locale === 'vi-VN');

    await call('DELETE', '/profiles/brand-new');
    await s.until((d) => !d.profiles.some((p) => p.id === 'brand-new'));

    // The user closing the Chrome window themselves must also push, not just API commands.
    await call('POST', '/profiles/p2/start');
    await s.until((d) => d.profiles.find((p) => p.id === 'p2').status === 'running');
    const { profile } = api.sessions.get('p2');
    profile.proc.exitCode = 0;
    profile.proc.emit('exit', 0);
    const gone = await s.until((d) => d.profiles.find((p) => p.id === 'p2').status === 'stopped');
    assert.equal(gone.data.reason, 'exit');
  } finally {
    s.close();
  }
});

test('/events: process metrics are pushed on a beat, and a heartbeat keeps the connection alive', async () => {
  // The real beats are 2 seconds / 15 seconds; shortened so the test does not have to wait.
  await withApi({ tickMs: 30, beatMs: 30 }, async (a, root) => {
    const s = await openStream(root);
    try {
      await s.until((d) => d.reason === 'hello');
      // With no profile open there are no metrics to push — only the heartbeat remains.
      let beats = 0;
      for (let i = 0; i < 5; i++) {
        const f = await s.next();
        assert.ok(f.comment !== undefined, 'with no profile running, do not push a metrics beat');
        beats++;
      }
      assert.equal(beats, 5);

      // Open a profile: the metrics beat turns on, no further request needed.
      await fetch(root + '/profiles/p1/start', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
      const t = await s.until((d) => d.reason === 'tick');
      assert.equal(t.data.profiles.find((p) => p.id === 'p1').status, 'running');
      await fetch(root + '/profiles/p1/stop', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
    } finally {
      s.close();
    }
  });
});

test('/events: when a client disconnects the server cleans up and can shut down', async () => {
  await withApi({ tickMs: 30, beatMs: 30 }, async (a, root) => {
    const [s1, s2] = [await openStream(root), await openStream(root)];
    await s1.until((d) => d.reason === 'hello');
    await s2.until((d) => d.reason === 'hello');
    assert.equal(a.streams.size, 2);

    s1.close();
    await waitFor(() => a.streams.size === 1, 'disconnecting one client must remove exactly one stream');
    // The remaining client still receives events normally.
    await fetch(root + '/profiles/p1/start', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
    await s2.until((d) => d.profiles.find((p) => p.id === 'p1').status === 'running');
    await fetch(root + '/profiles/p1/stop', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });

    s2.close();
    await waitFor(() => a.streams.size === 0, 'when all disconnect no stream may remain');

    // No connection is left hanging: the server can close completely, like Ctrl+C.
    const closed = new Promise((r) => a.server.close(r));
    a.server.closeIdleConnections(); // fetch keep-alive sockets, not streams
    await closed;
  });
});

// Re-adopting orphaned Chrome: the launcher puts them into its `live` ledger, but the api session list
// is a different ledger in RAM — without calling it the UI would still draw "stopped" for a
// profile that is plainly open.
const fakeProc = () => Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null });

test('adopt: a re-adopted profile shows as "running", no second Chrome is opened', async () => {
  const reopened = [];
  const a = createApi({
    token: TOKEN,
    lib: {
      ...fake,
      adoptOrphans: async () => ({ adopted: ['p1'], held: [], dropped: [] }),
      startProfile: async (name) => {
        reopened.push(name);
        return { name, proc: fakeProc(), wsUrl: 'ws://x', proxyPort: undefined };
      },
    },
  });
  const r = await a.adopt();
  assert.deepEqual(r.adopted, ['p1']);
  assert.deepEqual(reopened, ['p1'], 'called exactly once; startProfile returns the original session itself');
  assert.equal(a.sessions.get('p1')?.status, 'running');
});

test('adopt: a lib without adoptOrphans is silently skipped, it does not crash the server', async () => {
  const a = createApi({ token: TOKEN, lib: fake });
  assert.deepEqual((await a.adopt()).adopted, []);
});

// --- shared proxy store ---------------------------------------------------

test('proxy: add, view, edit, delete through the API', async () => {
  const created = await call('POST', '/proxies', { id: 'vn1', url: 'socks5://u:hunter2pw@1.2.3.4:1080', label: 'VN' });
  assert.equal(created.status, 201);
  assert.equal(created.body.id, 'vn1');
  assert.equal(created.body.hasPassword, true);

  const list = await call('GET', '/proxies');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.proxies.map((p) => p.id), ['vn1']);

  const patched = await call('PATCH', '/proxies/vn1', { label: 'VN residential' });
  assert.equal(patched.body.label, 'VN residential');

  assert.equal((await call('DELETE', '/proxies/vn1')).status, 200);
  assert.deepEqual((await call('GET', '/proxies')).body.proxies, []);
});

test('proxy: the API never returns the password, at any endpoint', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://u:hunter2pw@1.2.3.4:1080' });
  store.p9 = { proxyId: 'vn1' };
  // This is the main promise of the feature. Scan the whole response body, not just one field:
  // adding a new field and forgetting to mask it would leak, and a leak like that goes unnoticed.
  for (const [m, path] of [['GET', '/proxies'], ['GET', '/proxies/vn1'], ['GET', '/profiles/p9'], ['GET', '/profiles']]) {
    const r = await call(m, path);
    assert.doesNotMatch(JSON.stringify(r.body), /hunter2pw/, `${m} ${path}`);
  }
  assert.equal((await call('GET', '/profiles/p9')).body.proxyRef, 'socks5://u:***@1.2.3.4:1080');
});

test('proxy: cannot delete while a profile uses it, the error names the profile', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  store.p7 = { proxyId: 'vn1' };
  store.p8 = { proxyId: 'vn1' };
  const r = await call('DELETE', '/proxies/vn1');
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'proxy_in_use');
  assert.match(r.body.error.message, /p7, p8/);
  assert.deepEqual((await call('GET', '/proxies')).body.proxies[0].usedBy, ['p7', 'p8']);
});

test('proxy: bad URL, duplicate name, missing name — each gets its own error code', async () => {
  assert.equal((await call('POST', '/proxies', { id: 'a', url: 'ftp://x:21' })).body.error.code, 'invalid_proxy');
  await call('POST', '/proxies', { id: 'a', url: 'socks5://1.1.1.1:1080' });
  assert.equal((await call('POST', '/proxies', { id: 'a', url: 'socks5://2.2.2.2:1080' })).status, 409);
  assert.equal((await call('GET', '/proxies/missing')).status, 404);
  assert.equal((await call('PATCH', '/proxies/missing', { label: 'x' })).status, 404);
  assert.equal((await call('DELETE', '/proxies/missing')).status, 404);
});

test('proxy: test records the result, and a dead proxy is an answer, not a 500', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  const ok = await call('POST', '/proxies/vn1/test');
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.ok, ok.body.ip, ok.body.country], [true, '203.0.113.9', 'JP']);
  assert.equal((await call('GET', '/proxies/vn1')).body.lastTest.ip, '203.0.113.9');

  testProxyResult = { ok: false, ip: null, country: null, timezone: null, ms: 20000, error: 'proxy did not answer' };
  const deadProxy = await call('POST', '/proxies/vn1/test');
  assert.equal(deadProxy.status, 200, 'a dead proxy is still 200: the user presses Test in order to KNOW');
  assert.equal(deadProxy.body.ok, false);
  assert.equal((await call('GET', '/proxies/vn1')).body.lastTest.ok, false);
  assert.equal((await call('POST', '/proxies/missing/test')).status, 404);
});

test('proxy: tests running at the same time are capped, so clicking Test fast cannot pile up routes', async () => {
  // Each test opens a route on the forwarder (a listening port) for up to 20 seconds; without a cap a burst of
  // requests opens as many ports at once.
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  let finish;
  testProxyResult = new Promise((r) => (finish = () => r({ ok: true, ip: '203.0.113.9', country: 'JP', timezone: null, ms: 1, error: null })));
  const running = [1, 2, 3, 4].map(() => call('POST', '/proxies/vn1/test'));
  await new Promise((r) => setTimeout(r, 50));
  const extra = await call('POST', '/proxies/vn1/test');
  assert.deepEqual([extra.status, extra.body.error.code], [429, 'busy']);
  finish();
  assert.deepEqual((await Promise.all(running)).map((r) => r.status), [200, 200, 200, 200]);
  assert.equal((await call('POST', '/proxies/vn1/test')).status, 200, 'the slots free up once the tests finish');
});

test('profile: proxyId and proxy cannot be set at the same time', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  assert.equal((await call('PATCH', '/profiles/p1', { proxyId: 'vn1' })).body.proxyId, 'vn1');
  const ca = await call('PATCH', '/profiles/p1', { proxy: 'socks5://9.9.9.9:1080', proxyId: 'vn1' });
  assert.equal(ca.status, 400);
  assert.match(ca.body.error.message, /"proxy".*"proxyId"/);
  // Pointing at a proxy that DOES NOT EXIST is refused right at save time: that is a typo, not a future
  // state. Accepting it and reporting at Start is reporting at the wrong time and in the wrong place.
  assert.equal((await call('PATCH', '/profiles/p1', { proxyId: 'unknown' })).status, 400);
  // With both directions blocked there is no way through the API to create a dangling reference: saving a
  // profile pointing at a missing proxy gives 400 (above), and deleting a proxy that a profile uses gives 409.
  assert.equal((await call('DELETE', '/proxies/vn1')).status, 409);
});

test('proxy: setting proxyId clears the old proxy, and vice versa — no ghost config left behind', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  // p2 already has a direct-URL proxy from beforeEach.
  const a = await call('PATCH', '/profiles/p2', { proxyId: 'vn1' });
  assert.equal(a.body.proxyId, 'vn1');
  assert.equal(a.body.proxy, null, 'the direct URL must disappear, not linger as a ghost config');
  assert.equal(store.p2.proxy, undefined);

  const b = await call('PATCH', '/profiles/p2', { proxy: 'socks5://9.9.9.9:1080' });
  assert.equal(b.body.proxyId, null);
  assert.equal(store.p2.proxyId, undefined);
});

test('proxy: 409 carries a usedBy list in details, so clients do not have to parse a string', async () => {
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://1.2.3.4:1080' });
  store.p7 = { proxyId: 'vn1' };
  const r = await call('DELETE', '/proxies/vn1');
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.error.details.usedBy, ['p7']);
});

test('the SSE stream pushes the proxy store in its OWN event when the store changes', async () => {
  const res = await fetch(`${base}/events`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const doc = res.body.getReader();
  const decoder = new TextDecoder();
  // Create the proxy only after connecting, to be sure the captured frame was pushed by `broadcast('proxy')` and
  // not the initial state.
  await new Promise((r) => setTimeout(r, 100));
  await call('POST', '/proxies', { id: 'vn1', url: 'socks5://u:hunter2pw@1.2.3.4:1080' });
  let received = '';
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !received.includes('event: proxies')) {
    const { value, done } = await doc.read();
    if (done) break;
    received += decoder.decode(value, { stream: true });
  }
  await doc.cancel();
  assert.match(received, /event: proxies/);
  assert.match(received, /"id":"vn1"/);
  assert.doesNotMatch(received, /hunter2pw/, 'the SSE stream must not leak the password either');
  // The proxy store almost never changes, so it must not ride along with the 2-second RAM/CPU beat.
  const profileFrames = received.split('event: profiles').slice(1).map((x) => x.split('event:')[0]);
  for (const k of profileFrames) assert.doesNotMatch(k, /"hasPassword"/);
});

test('a profile pointing at a proxy not in the store cannot be saved', async () => {
  // Principle: a config that certainly cannot run must be blocked at SAVE time. Letting it be saved
  // and reporting at Start is reporting at the wrong time — the user has closed the form and moved on to other work,
  // and the error shows on the profile card, not next to the field they just filled in wrong.
  const rejected = await call('POST', '/profiles', { name: 'p-none', proxyId: 'never-created' });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error.message, /never-created/);

  // Editing too, not just creating.
  await call('POST', '/profiles', { name: 'p-with' });
  const patched = await call('PATCH', '/profiles/p-with', { proxyId: 'never-created' });
  assert.equal(patched.status, 400);
  assert.equal((await call('GET', '/profiles/p-with')).body.proxyId, null, 'and nothing is written to conf');

  // A proxy that does exist still saves normally.
  await call('POST', '/proxies', { id: 'real', url: 'socks5://1.2.3.4:1080' });
  assert.equal((await call('PATCH', '/profiles/p-with', { proxyId: 'real' })).status, 200);
});


// --- credential vault --------------------------------------------------------------------------------

const FB_PASSWORD = 'fb-password-top-secret-4417';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DP';

test('credential: set up the vault, add, assign to a profile; no endpoint leaks a password or TOTP secret', async () => {
  let r = await call('GET', '/vault');
  assert.equal(r.body.state, 'uninitialized');
  assert.equal(r.body.osKeyAvailable, false);
  r = await call('POST', '/credentials', { id: 'fb-1', service: 'facebook', username: 'an@x.com', password: FB_PASSWORD });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'vault_uninitialized');
  r = await call('POST', '/vault/setup', { password: 'master-pw-12345' });
  assert.equal(r.body.state, 'unlocked');
  assert.equal(r.body.mode, 'secure');
  r = await call('POST', '/credentials', { id: 'fb-1', service: 'facebook', username: 'an@x.com', password: FB_PASSWORD, totp: TOTP_SECRET });
  assert.equal(r.status, 201);
  r = await call('POST', '/credentials', { id: 'g-1', service: 'google', username: 'an@gmail.com', password: 'google-pw-123' });
  assert.equal(r.status, 201);

  // Assignment: must really exist, right service; merged per service.
  assert.equal((await call('PATCH', '/profiles/p1', { credentials: { facebook: 'missing' } })).status, 400);
  assert.match((await call('PATCH', '/profiles/p1', { credentials: { google: 'fb-1' } })).body.error.message, /is for service "facebook"/);
  r = await call('PATCH', '/profiles/p1', { credentials: { facebook: 'fb-1' } });
  assert.deepEqual(r.body.credentials, { facebook: 'fb-1' });
  r = await call('PATCH', '/profiles/p1', { credentials: { google: 'g-1' } });
  assert.deepEqual(r.body.credentials, { facebook: 'fb-1', google: 'g-1' });
  await call('PATCH', '/profiles/p2', { credentials: { google: 'g-1' } });
  r = await call('PATCH', '/profiles/p1', { credentials: { google: null } });
  assert.deepEqual(r.body.credentials, { facebook: 'fb-1' });

  const list = await call('GET', '/credentials');
  const g = list.body.credentials.find((c) => c.id === 'g-1');
  assert.deepEqual(g.usedBy, ['p2'], 'one credential can be assigned to many profiles');
  const fb = list.body.credentials.find((c) => c.id === 'fb-1');
  assert.equal(fb.hasTotp, true);
  assert.equal(fb.state.bindings[0].status, 'logged_out');
  for (const path of ['/credentials', '/credentials/fb-1', '/profiles', '/profiles/p1', '/vault']) {
    const txt = JSON.stringify((await call('GET', path)).body);
    assert.ok(!txt.includes(FB_PASSWORD) && !txt.includes(TOTP_SECRET), `secret leaked at ${path}`);
  }
  assert.ok(!readFileSync(join(dataRoot, 'credentials.json'), 'utf8').includes(FB_PASSWORD));

  // Deleting while still assigned gives 409 with the profile names.
  r = await call('DELETE', '/credentials/fb-1');
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.error.details.usedBy, ['p1']);
  r = await call('GET', '/credentials/fb-1/totp');
  assert.match(r.body.code, /^\d{6}$/);
  r = await call('POST', '/totp/preview', { secret: TOTP_SECRET });
  assert.match(r.body.code, /^\d{6}$/);
  assert.equal((await call('POST', '/totp/preview', { secret: 'short' })).status, 400);

  // Manual login: the user confirms, only for a profile that has this credential assigned.
  r = await call('POST', '/credentials/fb-1/bindings/p1/report', { status: 'logged_in' });
  assert.deepEqual([r.status, r.body.status], [200, 'logged_in']);
  const bd = (await call('GET', '/credentials/fb-1')).body.state.bindings.find((x) => x.profile === 'p1');
  assert.equal(bd.status, 'logged_in');
  assert.ok(bd.lastLoginAt);
  assert.equal((await call('POST', '/credentials/fb-1/bindings/p2/report', { status: 'logged_in' })).body.error.code, 'not_bound');
  assert.equal((await call('POST', '/credentials/fb-1/bindings/p1/report', { status: 'la-lung' })).status, 400);
  r = await call('POST', '/credentials/fb-1/bindings/p1/report', { status: 'checkpoint', note: 'Facebook asks to verify identity' });
  assert.equal((await call('GET', '/credentials/fb-1')).body.state.bindings.find((x) => x.profile === 'p1').status, 'checkpoint');
  await call('POST', '/credentials/fb-1/bindings/p1/clear'); // restore it as before for later tests
});

test('credential: Reveal needs the vault password and limits wrong attempts; a locked vault reads nothing', async () => {
  let r = await call('POST', '/credentials/fb-1/reveal', { field: 'password', password: 'master-pw-12345' });
  assert.deepEqual([r.status, r.body.value], [200, FB_PASSWORD]);
  for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/credentials/fb-1/reveal', { password: 'wrong' })).status, 403);
  r = await call('POST', '/credentials/fb-1/reveal', { password: 'master-pw-12345' });
  assert.equal(r.status, 429, 'past the wrong-attempt limit even the correct password is blocked at once');
  const audit = readFileSync(join(dataRoot, 'credential-audit.log'), 'utf8');
  assert.match(audit, /"action":"reveal"/);
  assert.ok(!audit.includes(FB_PASSWORD));

  await call('POST', '/vault/lock', {});
  r = await call('GET', '/credentials');
  assert.equal(r.body.credentials, null);
  assert.equal(r.body.vault.state, 'locked');
  assert.equal((await call('GET', '/credentials/fb-1/totp')).status, 423);
  assert.equal((await call('POST', '/vault/unlock', { password: 'wrong-again' })).status, 403);
  assert.equal((await call('POST', '/vault/unlock', { password: 'master-pw-12345' })).body.state, 'unlocked');
});

// Fake Browser for the secret-typing path: calls exactly the resolveSecret that the Local API attaches, with a URL set by the test.
function secretBrowser(url, acts) {
  return {
    async adoptRef(r) {
      acts.push(['adoptRef', r]);
      return '5';
    },
    async typeSecret(ref, sec, opts) {
      const v = await this.resolveSecret({ ...sec, topUrl: url, frameUrl: url });
      acts.push(['typeSecret', ref, sec, opts, v]);
    },
    close() {},
  };
}

test('type-secret: only types on a profile with an assignment and the right origin; the value is never returned', async () => {
  store.p1 = { credentials: { facebook: 'fb-1' } };
  await call('POST', '/profiles/p1/start');
  const acts = [];
  const ref = { targetId: 'T1', backendNodeId: 5, frameKey: null };

  browserStub = secretBrowser('https://evil.example/login', acts);
  let r = await call('POST', '/profiles/p1/type-secret', { secret: 'facebook.password', ref });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'origin_denied');
  assert.ok(!acts.some((a) => a[0] === 'typeSecret'));

  browserStub = secretBrowser('https://facebook.com.evil.example/', acts);
  assert.equal((await call('POST', '/profiles/p1/type-secret', { secret: 'facebook.password', ref })).status, 403);

  browserStub = secretBrowser('https://www.facebook.com/login', acts);
  r = await call('POST', '/profiles/p1/type-secret', { secret: 'facebook.password', ref, submit: true, pointer: { x: 10, y: 20 } });
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes(FB_PASSWORD));
  assert.deepEqual(acts.at(-1), ['typeSecret', '5', { service: 'facebook', field: 'password' }, { clear: false, submit: true }, FB_PASSWORD]);

  r = await call('POST', '/profiles/p1/type-secret', { secret: 'google.password', ref });
  assert.equal(r.body.error.code, 'no_binding');
  assert.equal((await call('POST', '/profiles/p1/type-secret', { secret: 'facebook.cookie', ref })).status, 400);
  const audit = readFileSync(join(dataRoot, 'credential-audit.log'), 'utf8');
  assert.match(audit, /is not one of facebook\.com/);
  assert.match(audit, /"via":"mcp","origin":"https:\/\/www.facebook.com","credential":"fb-1","ok":true/);
  assert.ok(!audit.includes(FB_PASSWORD));
});

test('workflow: a typed secret is masked out of the result, even when a script step reads the password field back', async () => {
  store.p1 = { credentials: { facebook: 'fb-1' } };
  await call('POST', '/profiles/p1/start');
  await call('PUT', '/workflows/login-fb', {
    steps: [
      { op: 'type', target: { role: 'textbox', name: 'Password' }, text: '{{cred.facebook.password}}' },
      { op: 'script', code: 'document.querySelector("input").value', as: 'lo' },
    ],
  });
  let typed = null;
  browserStub = {
    axNodes: async () => [{ backendDOMNodeId: 7, role: { value: 'textbox' }, name: { value: 'Password' } }],
    pageInfo: async () => ({ url: 'https://www.facebook.com/', title: '' }),
    snapshot: async () => '',
    async typeSecret(ref, sec) {
      typed = await this.resolveSecret({ ...sec, topUrl: 'https://www.facebook.com/', frameUrl: 'https://www.facebook.com/' });
    },
    evaluate: async () => `field value: ${typed}`,
    close() {},
  };
  const r = await call('POST', '/profiles/p1/workflows/login-fb/run', {});
  assert.equal(r.body.ok, true, r.body.error);
  assert.equal(typed, FB_PASSWORD, 'the page receives the real password');
  assert.equal(r.body.extracted.lo, 'field value: «masked»');
  assert.ok(!JSON.stringify(r.body).includes(FB_PASSWORD));
});

test('vault without a password (no keystore): created with a file key; arbitrary fields work in http and are masked out of the result', async (t) => {
  // A separate API on a separate data directory, default vault (with a file key), no vault injected.
  const root2 = mkdtempSync(join(tmpdir(), 'api-data2-'));
  const api2 = createApi({
    token: TOKEN,
    lib: { ...fake, DATA_ROOT: root2 },
    store: wfStore,
    proxies: pxStore,
    openBrowser: async () => browserStub,
    allowLocalHttp: true,
  });
  await new Promise((r) => api2.server.listen(0, '127.0.0.1', r));
  // A fake "API" server: echoes back the headers it receives, like an API that accidentally reflects the key.
  const echo = (await import('node:http')).createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ auth: req.headers.authorization ?? null, org: req.headers['x-org'] ?? null }));
  });
  await new Promise((r) => echo.listen(0, '127.0.0.1', r));
  const apiBase = `http://127.0.0.1:${echo.address().port}`;
  t.after(() => {
    api2.closeStreams();
    api2.server.close();
    echo.close();
    rmSync(root2, { recursive: true, force: true });
  });
  const base2 = `http://127.0.0.1:${api2.server.address().port}`;
  const c2 = async (method, path, body) => {
    const r = await fetch(base2 + path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };

  let r = await c2('GET', '/vault');
  assert.deepEqual([r.body.state, r.body.autoKey], ['uninitialized', 'file']);
  r = await c2('POST', '/vault/setup', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.state, r.body.mode, r.body.hasPassword, r.body.wraps], ['unlocked', 'convenient', false, ['file']]);
  assert.ok(existsSync(join(root2, '.vault-key')));

  const KEY = 'sk-test-abcdef0123456789';
  r = await c2('POST', '/credentials', {
    id: 'oa-1',
    service: 'openai',
    origins: [apiBase],
    fields: [{ name: 'api_key', value: KEY }, { name: 'org_id', value: 'org-77', secret: false }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  r = await c2('GET', '/credentials');
  assert.deepEqual(r.body.credentials[0].fields, [
    { name: 'api_key', secret: true, hasValue: true },
    { name: 'org_id', secret: false, value: 'org-77' },
  ]);
  assert.ok(!JSON.stringify(r.body).includes(KEY));

  // Reveal still needs the vault password: if none is set it cannot be viewed, so anyone holding the token cannot read the key.
  r = await c2('POST', '/credentials/oa-1/reveal', { field: 'api_key', password: '' });
  assert.equal(r.body.error.code, 'password_required');
  await c2('POST', '/vault/password', { password: 'master-pw-new-1' });
  r = await c2('POST', '/credentials/oa-1/reveal', { field: 'api_key', password: 'master-pw-new-1' });
  assert.equal(r.body.value, KEY);
  // Turn off the vault password in settings.
  assert.equal((await c2('POST', '/vault/remove-password', { current: 'wrong-again-123' })).status, 403);
  r = await c2('POST', '/vault/remove-password', { current: 'master-pw-new-1' });
  assert.deepEqual([r.body.hasPassword, r.body.mode], [false, 'convenient']);

  // A workflow calls the API with the key: the header is filled in, and a response that reflects the key is masked.
  store.p9 = { credentials: { openai: 'oa-1' } };
  t.after(() => delete store.p9);
  await c2('POST', '/profiles/p9/start');
  browserStub = { axNodes: async () => [], pageInfo: async () => ({ url: 'about:blank', title: '' }), snapshot: async () => '', close() {} };
  await c2('PUT', '/workflows/call-api', {
    steps: [{ op: 'http', url: `${apiBase}/v1`, headers: { Authorization: 'Bearer {{cred.openai.api_key}}', 'X-Org': '{{cred.openai.org_id}}' }, as: 'r' }],
  });
  r = await c2('POST', '/profiles/p9/workflows/call-api/run', {});
  assert.equal(r.body.ok, true, r.body.error);
  assert.deepEqual(r.body.extracted.r, { auth: 'Bearer «masked»', org: 'org-77' }, 'a non-secret field is not masked');
  assert.ok(!JSON.stringify(r.body).includes(KEY));
  // A URL not in the credential's origins is not sent.
  await c2('PUT', '/workflows/call-wrong', {
    steps: [{ op: 'http', url: 'https://evil.example/', headers: { 'x-api-key': '{{cred.openai.api_key}}' }, as: 'r' }],
  });
  r = await c2('POST', '/profiles/p9/workflows/call-wrong/run', {});
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /Refusing to use openai.api_key/);
  await c2('POST', '/profiles/p9/stop');
});

// --- Temp profile --------------------------------------------------------------------------------

test('temp profile: opens right away, random config, shown in the list while running, not written to profiles.json', async () => {
  const r = await call('POST', '/temp-profiles', {});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const p = r.body;
  assert.match(p.id, /^tmp-[0-9a-f]{8}$/);
  assert.equal(p.temporary, true);
  assert.equal(p.reopenLast, false, 'a temp profile has no later open');
  assert.equal(p.status, 'running');
  assert.equal(p.timezone, 'auto');
  assert.equal(p.locale, 'auto');
  assert.ok(Number.isInteger(p.fpSeed) && p.fpSeed >= 0 && p.fpSeed <= 2147483646);
  assert.ok(launcher.TEMP_WINDOW_SIZES.includes(p.windowSize));
  assert.equal(p.session.wsUrl, `ws://127.0.0.1:9/devtools/browser/${p.id}`);
  // The config handed to the launcher is exactly the config shown.
  assert.equal(tempStarts[0][0], p.id);
  assert.equal(tempStarts[0][1].fpSeed, p.fpSeed);
  assert.ok(!Object.hasOwn(store, p.id), 'not saved to the durable config');
  const list = (await call('GET', '/profiles')).body.profiles;
  assert.deepEqual(list.filter((x) => x.temporary).map((x) => x.id), [p.id]);
  assert.equal(list.find((x) => x.id === 'p1').temporary, false);
  // Two temp profiles in a row are two different identities.
  const q = (await call('POST', '/temp-profiles', {})).body;
  assert.notEqual(q.id, p.id);
  assert.notEqual(q.fpSeed, p.fpSeed);
});

test('temp profile: accepts options, rejects meaningless fields and a proxy not in the store', async () => {
  const ok = await call('POST', '/temp-profiles', { fpPlatform: 'windows', fpSeed: 42, timezone: 'Asia/Tokyo', locale: 'ja-JP', windowSize: '1366,768' });
  assert.equal(ok.status, 201);
  assert.deepEqual([ok.body.fpPlatform, ok.body.fpSeed, ok.body.timezone, ok.body.locale, ok.body.windowSize], ['windows', 42, 'Asia/Tokyo', 'ja-JP', '1366,768']);
  for (const body of [{ compress: true }, { credentials: { google: 'g1' } }, { unknown: 1 }, { proxyId: 'missing' }, { windowSize: '9x9' }]) {
    const r = await call('POST', '/temp-profiles', body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(api.temps.size, 1, 'a bad body leaves no ghost entry');
});

test('temp profile: stop closes and it disappears; start again and PATCH are both rejected', async () => {
  const { id } = (await call('POST', '/temp-profiles', {})).body;
  const patch = await call('PATCH', `/profiles/${id}`, { timezone: 'UTC' });
  assert.equal(patch.status, 409);
  assert.equal(patch.body.error.code, 'temporary');
  const st = await call('POST', `/profiles/${id}/stop`);
  assert.equal(st.status, 200);
  assert.equal(st.body.deleted, true);
  assert.equal(st.body.status, 'stopped');
  assert.equal((await call('GET', `/profiles/${id}`)).status, 404);
  assert.equal((await call('POST', `/profiles/${id}/start`)).status, 404);
  assert.ok(!(await call('GET', '/profiles')).body.profiles.some((x) => x.id === id));
});

test('temp profile: when the user closes the window it leaves the list; DELETE is closing', async () => {
  const a = (await call('POST', '/temp-profiles', {})).body.id;
  const s = api.sessions.get(a);
  s.profile.proc.exitCode = 0;
  s.profile.proc.emit('exit', 0);
  assert.equal(s.profile.cleaned, 1);
  assert.equal((await call('GET', `/profiles/${a}`)).status, 404);
  const b = (await call('POST', '/temp-profiles', {})).body.id;
  const d = await call('DELETE', `/profiles/${b}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.deleted, true);
  assert.equal(api.temps.size, 0);
});

test('temp profile: a failed open leaves nothing behind', async () => {
  failNext = true;
  const r = await call('POST', '/temp-profiles', {});
  assert.equal(r.status, 500);
  assert.equal(api.temps.size, 0);
  assert.equal(api.sessions.size, 0);
});

test('temp profile: no credentials, and the "tmp-" name is forbidden for a regular profile', async () => {
  const { id } = (await call('POST', '/temp-profiles', {})).body;
  const ts = await call('POST', `/profiles/${id}/type-secret`, { secret: 'google.password', ref: { targetId: 't', backendNodeId: 1 } });
  assert.equal(ts.status, 409);
  assert.equal(ts.body.error.code, 'no_binding');
  const c = await call('POST', '/profiles', { name: 'tmp-abc' });
  assert.equal(c.status, 400);
  assert.match(c.body.error.message, /temp profile/);
});

test('install MCP into AI apps: list, install, remove, errors', async () => {
  const list = await call('GET', '/mcp-clients');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.spec, mcpSpec);
  assert.ok(list.body.clients.some((c) => c.id === 'codex' && c.state === 'absent'));
  // No token in any config snippet
  assert.ok(!JSON.stringify(list.body).includes(TOKEN));

  const r = await call('POST', '/mcp-clients/cursor/install');
  assert.equal(r.status, 200);
  assert.equal(r.body.state, 'installed');
  assert.deepEqual(JSON.parse(readFileSync(join(mcpHome, '.cursor/mcp.json'), 'utf8')).mcpServers.outis, mcpSpec);

  const g = await call('DELETE', '/mcp-clients/cursor');
  assert.equal(g.body.state, 'absent');

  assert.equal((await call('POST', '/mcp-clients/missing/install')).status, 404);
  assert.equal((await call('POST', '/mcp-clients/other/install')).status, 409);
  assert.equal((await call('GET', '/mcp-clients', null, { authorization: '' })).status, 401);
});

test('an MCP client that used Outis is remembered, so the app stops asking to install it', async () => {
  // An app set up by hand (Cline, Zed...) has no config file Outis can read: its calls are the only sign.
  assert.equal((await call('GET', '/mcp-clients')).body.seen, false);
  await call('GET', '/profiles', null, { 'x-outis-client': 'mcp', authorization: 'Bearer wrong' });
  assert.equal((await call('GET', '/mcp-clients')).body.seen, false, 'a caller without the token leaves no trace');
  await call('GET', '/profiles', null, { 'x-outis-client': 'mcp' });
  assert.equal((await call('GET', '/mcp-clients')).body.seen, true);
  assert.ok(existsSync(join(dataRoot, '.mcp-seen')), 'kept on disk: the desktop app restarts on another port every time');
});

test('the MCP & Skill button also installs the Outis skill; Claude Desktop gets a zip to upload', async () => {
  const r = await call('POST', '/mcp-clients/claude-code/install');
  assert.equal(r.status, 200);
  assert.equal(r.body.skill.state, 'installed');
  assert.ok(existsSync(join(mcpHome, '.claude/skills/outis/SKILL.md')), 'the skill lands in the fake home');

  // Skill only, for a client whose MCP config Outis will not overwrite
  const s = await call('POST', '/mcp-clients/gemini-cli/skill');
  assert.equal(s.status, 200);
  assert.equal(s.body.skill.state, 'installed');
  assert.equal(s.body.state, 'absent', 'the MCP entry is not written by the skill route');
  assert.equal((await call('POST', '/mcp-clients/lm-studio/skill')).status, 409);

  const z = await call('GET', '/mcp-clients/claude-desktop/skill-zip');
  assert.equal(z.status, 200);
  assert.equal(z.body.name, 'outis.zip');
  assert.ok(unzip(Buffer.from(z.body.base64, 'base64')).has('outis/SKILL.md'));
  assert.equal((await call('GET', '/mcp-clients/missing/skill-zip')).status, 404);

  const g = await call('DELETE', '/mcp-clients/claude-code');
  assert.equal(g.body.skill.state, 'absent');
});

test('freeze on Windows: 501 unsupported, nothing is signalled, and the session says it cannot be frozen', async () => {
  // Windows has no SIGSTOP/SIGCONT; process.kill(pid, 'SIGSTOP') throws there, which used to surface as a misleading 409.
  const sent = [];
  await withApi({ platform: 'win32', signal: async (...a) => (sent.push(a), 3) }, async (_a, root) => {
    const c = (method, path) =>
      fetch(root + path, { method, headers: { authorization: `Bearer ${TOKEN}` } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    await c('POST', '/profiles/p1/start');
    assert.equal((await c('GET', '/profiles/p1')).body.session.freezable, false);
    const f = await c('POST', '/profiles/p1/freeze');
    assert.deepEqual([f.status, f.body.error.code], [501, 'not_supported']);
    assert.deepEqual(sent, []);
  });
});

test('processTreeCache: concurrent readers share one process listing; it refreshes after the TTL or a signal', async () => {
  // On Windows each listing is a PowerShell start; GET /profiles asks once per running profile at the same moment.
  let calls = 0;
  let t = 0;
  let release;
  const cache = processTreeCache({ list: () => (calls++, new Promise((r) => (release = () => r('10 1 2048 0.5\n')))), ttlMs: 1500, now: () => t });
  const readers = [cache.get(), cache.get(), cache.get(), cache.get()];
  release();
  const trees = await Promise.all(readers);
  assert.equal(calls, 1, 'one listing for four concurrent readers');
  assert.deepEqual(trees[3].self.get(10), { rssKb: 2048, cpu: 0.5 });
  await cache.get();
  assert.equal(calls, 1, 'within the TTL the cached tree is reused');
  t = 2000;
  const next = cache.get();
  release();
  await next;
  assert.equal(calls, 2, 'after the TTL it lists again');
  cache.invalidate();
  const after = cache.get();
  release();
  await after;
  assert.equal(calls, 3, 'a signal changes process states, so the next read lists again');
});

// --- Engines: downloading fingerprint-chromium on first launch ------------------

/** A stand-in for engines.mjs: no network, the test decides the state and when the "download" ends. */
function fakeEngines(state = 'missing') {
  let finish;
  const e = Object.assign(new EventEmitter(), {
    s: { id: 'fingerprint-chromium', state, version: '148.0.7778.215' },
    installs: 0,
    status() {
      return { ...e.s };
    },
    install() {
      e.installs++;
      e.s = { ...e.s, state: 'downloading', received: 0, total: 100 };
      e.emit('change', e.status());
      return new Promise((r) => (finish = r)).then(() => {
        e.s = { id: 'fingerprint-chromium', state: 'installed', version: '148.0.7778.215', bin: '/x/chrome' };
        e.emit('change', e.status());
        return e.status();
      });
    },
    finish: () => finish(),
  });
  return e;
}

test('GET /engines and POST /engines/:id/install: status, background start, refusals', async () => {
  const engines = fakeEngines('missing');
  await withApi({ engines }, async (a, root) => {
    const h = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const list = await (await fetch(`${root}/engines`, { headers: h })).json();
    assert.deepEqual(list.engines.map((x) => x.id), ['fingerprint-chromium'], 'stock Chrome is not an engine any more');
    assert.equal(list.engines[0].state, 'missing');
    // The download takes minutes: the request answers at once (202) and the progress travels over /events.
    const r = await fetch(`${root}/engines/fingerprint-chromium/install`, { method: 'POST', headers: h });
    assert.equal(r.status, 202);
    assert.equal((await r.json()).state, 'downloading');
    assert.equal(engines.installs, 1);
    const chrome = await fetch(`${root}/engines/chrome/install`, { method: 'POST', headers: h });
    assert.equal(chrome.status, 404, 'there is no stock Chrome engine to install');
    await chrome.body.cancel();
    engines.finish();
  });
  await withApi({ engines: fakeEngines('unsupported') }, async (a, root) => {
    const r = await fetch(`${root}/engines/fingerprint-chromium/install`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).error.code, 'unsupported');
  });
});

test('ensureEngine: downloads on first launch only when the engine is missing and auto-install is on', async () => {
  for (const [state, auto, want] of [['missing', true, 1], ['installed', true, 0], ['unsupported', true, 0], ['missing', false, 0]]) {
    const engines = fakeEngines(state);
    await withApi({ engines, autoInstallEngine: auto }, async (a) => {
      await a.ensureEngine();
      assert.equal(engines.installs, want, `${state}, auto=${auto}`);
    });
  }
});

test('create profile: no engine is recorded by default and stock Chrome cannot be picked, installed or not', async () => {
  for (const state of ['installed', 'downloading']) {
    await withApi({ engines: fakeEngines(state) }, async (a, root) => {
      const post = (body) =>
        fetch(`${root}/profiles`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await post({ name: `fresh-${state}` })).status, 201);
      assert.equal(Object.hasOwn(store[`fresh-${state}`], 'engine'), false, state);
      const chrome = await post({ name: `chrome-${state}`, engine: 'chrome' });
      assert.equal(chrome.status, 400, 'stock Chrome cannot be chosen');
      await chrome.body.cancel();
      store.base = { engine: 'chrome' }; // a legacy entry: the clone does not inherit it
      assert.equal((await post({ name: `copy-${state}`, template: 'base' })).status, 201);
      assert.equal(Object.hasOwn(store[`copy-${state}`], 'engine'), false);
      delete store.base;
    });
  }
});

// --- External engines: browsers the user installed and registered by path ------------------

/** Registers an external engine in the shared test data folder; its `bin` must exist when saved. */
const extBin = () => {
  const p = join(dataRoot, 'ext-browser');
  writeFileSync(p, '');
  return p;
};
const jsonCall = (root) => async (method, path, body) => {
  const r = await fetch(root + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};

test('/engines: register, list, edit and remove an external engine', async () => {
  await withApi({ engines: fakeEngines('installed') }, async (a, root) => {
    const c = jsonCall(root);
    const bin = extBin();
    const made = await c('POST', '/engines', { id: 'ext-a', label: 'Ext A', bin, args: ['--fp={seed}'], platforms: ['windows'] });
    assert.equal(made.status, 201);
    assert.deepEqual({ ...made.body, usedBy: undefined }, {
      id: 'ext-a', label: 'Ext A', bin, args: ['--fp={seed}'], platforms: ['windows'], fields: ['fpSeed'],
      kind: 'external', state: 'found', usedBy: undefined,
    });
    const list = (await c('GET', '/engines')).body.engines;
    assert.deepEqual(list.map((e) => [e.id, e.kind]), [['fingerprint-chromium', 'managed'], ['ext-a', 'external']],
      'the managed engine first, then the ones the user brought');
    // An engine record must never route a profile around its proxy or take over its folder.
    const bad = await c('POST', '/engines', { id: 'ext-b', bin, args: ['--proxy-server=socks5://1.2.3.4:1'] });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'invalid_engine');
    assert.equal((await c('POST', '/engines', { id: 'ext-a', bin })).status, 409);
    assert.equal((await c('PATCH', '/engines/ext-a', { label: 'Renamed' })).body.label, 'Renamed');
    assert.equal((await c('PATCH', '/engines/nope', { label: 'x' })).status, 404);
    assert.equal((await c('POST', '/engines/ext-a/install')).status, 404, 'Outis never installs an external engine');
    store.on_ext = { engine: 'ext-a' };
    const inUse = await c('DELETE', '/engines/ext-a');
    assert.equal(inUse.status, 409);
    assert.deepEqual(inUse.body.error.details.usedBy, ['on_ext'], 'the UI names the profiles in the way');
    delete store.on_ext;
    assert.deepEqual((await c('DELETE', '/engines/ext-a')).body, { id: 'ext-a', deleted: true });
    assert.equal((await c('DELETE', '/engines/ext-a')).status, 404);
  });
});

test('profiles on an external engine: create, fixed engine, settings it cannot take, clone, reset, temp', async () => {
  await withApi({ engines: fakeEngines('installed') }, async (a, root) => {
    const c = jsonCall(root);
    await c('POST', '/engines', { id: 'ext-p', bin: extBin(), args: ['--fp={seed}'] });
    await c('POST', '/engines', { id: 'ext-q', bin: extBin() });
    const made = await c('POST', '/profiles', { name: 'xp1', engine: 'ext-p', fpSeed: 9 });
    assert.equal(made.status, 201);
    assert.equal(made.body.engine, 'ext-p');
    assert.equal(store.xp1.engine, 'ext-p');
    assert.equal((await c('GET', '/profiles/xp1')).body.engine, 'ext-p');
    assert.equal((await c('POST', '/profiles', { name: 'xp2', engine: 'nope' })).status, 400, 'an unregistered engine');
    const brand = await c('POST', '/profiles', { name: 'xp3', engine: 'ext-p', fpBrand: 'Edge' });
    assert.equal(brand.status, 400);
    assert.match(brand.body.error.message, /fpBrand is not used by engine "ext-p"/);
    // The engine is part of the profile's identity on disk: a PATCH cannot change it.
    const moved = await c('PATCH', '/profiles/xp1', { engine: 'fingerprint-chromium' });
    assert.equal(moved.status, 400);
    assert.equal(moved.body.error.code, 'engine_fixed');
    assert.equal((await c('PATCH', '/profiles/xp1', { engine: 'ext-p', locale: 'vi-VN' })).status, 200, 'the same engine is no change');
    const patchBrand = await c('PATCH', '/profiles/xp1', { fpBrand: 'Edge' });
    assert.equal(patchBrand.status, 400, 'a PATCH is checked against the profile\'s own engine');
    assert.equal(store.xp1.engine, 'ext-p', 'the engine survives a PATCH');
    // A clone keeps the template's engine; asking for another one is refused.
    const copy = await c('POST', '/profiles', { name: 'xp-copy', template: 'xp1' });
    assert.equal(copy.status, 201);
    assert.equal(store['xp-copy'].engine, 'ext-p');
    const cross = await c('POST', '/profiles', { name: 'xp-cross', template: 'xp1', engine: 'ext-q' });
    assert.equal(cross.status, 400);
    assert.equal(cross.body.error.code, 'template_engine');
    // "New fingerprint" draws a new seed: an engine with no {seed} has nothing to draw.
    store.xq1 = { engine: 'ext-q' };
    const reset = await c('POST', '/profiles/xq1/reset-fingerprint');
    assert.equal(reset.status, 400);
    assert.match(reset.body.error.message, /no \{seed\}/);
    assert.equal((await c('POST', '/profiles/xp1/reset-fingerprint')).status, 200);
    // A temporary profile can run on an external engine too.
    const t = await c('POST', '/temp-profiles', { engine: 'ext-q' });
    assert.equal(t.status, 201);
    assert.equal(t.body.engine, 'ext-q');
    assert.equal(t.body.fpSeed, null, 'no {seed}: none drawn');
    await c('POST', `/profiles/${t.body.id}/stop`);
    for (const n of ['xp1', 'xp-copy', 'xq1']) delete store[n];
    await c('DELETE', '/engines/ext-p');
    await c('DELETE', '/engines/ext-q');
  });
});

test('/events: every download step is pushed as an engines event', async () => {
  const engines = fakeEngines('missing');
  await withApi({ engines }, async (a, root) => {
    const s = await openStream(root);
    try {
      await s.until((d) => d.reason === 'hello');
      engines.install();
      assert.equal((await s.until((d) => d.engines?.[0]?.state === 'downloading')).event, 'engines');
      engines.finish();
      await s.until((d) => d.engines?.[0]?.state === 'installed');
    } finally {
      s.close();
    }
  });
});

test('startEmbeddedApi: the API the MCP server starts by itself also fetches the engine on first launch', async () => {
  // Stock Chrome is gone, so an MCP-only user whose embedded API never downloads fingerprint-chromium can open no profile.
  for (const [env, want] of [[{}, 1], [{ OUTIS_FP_AUTO_INSTALL: '0' }, 0]]) {
    const engines = fakeEngines('missing');
    const a = await startEmbeddedApi({ token: TOKEN, port: 0, env, engines, lib: fake });
    try {
      assert.equal(a.server.listening, true);
      assert.equal(engines.installs, want, JSON.stringify(env));
    } finally {
      a.closeStreams();
      a.server.close();
    }
  }
});

test('a failed engine install is logged once, however many callers waited on it', async () => {
  const engines = fakeEngines('missing');
  let fail;
  engines.install = () => {
    engines.installs++;
    return (engines.p ??= new Promise((r, j) => (fail = j)));
  };
  const logged = [];
  const orig = console.error;
  console.error = (m) => logged.push(m);
  try {
    await withApi({ engines, autoInstallEngine: true }, async (a, root) => {
      await a.ensureEngine();
      const h = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
      for (let i = 0; i < 2; i++) await (await fetch(`${root}/engines/fingerprint-chromium/install`, { method: 'POST', headers: h })).json();
      fail(new Error('getaddrinfo ENOTFOUND github.com'));
      await new Promise((r) => setTimeout(r, 20));
    });
  } finally {
    console.error = orig;
  }
  assert.equal(logged.filter((m) => /ENOTFOUND/.test(m)).length, 1, logged.join('\n'));
});

test('loadToken: creates a private token once and then keeps returning the same one', () => {
  const root = mkdtempSync(join(tmpdir(), 'outis-token-'));
  try {
    const first = loadToken(root);
    assert.match(first.token, /^[\w-]{32}$/);
    if (process.platform !== 'win32') {
      assert.equal(statSync(first.file).mode & 0o777, 0o600, 'the token unlocks the whole API: only its owner may read it');
    }
    assert.equal(loadToken(root).token, first.token, 'a second start must not replace the token clients already hold');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('loadToken: an existing token file is never overwritten', () => {
  const root = mkdtempSync(join(tmpdir(), 'outis-token-'));
  try {
    writeFileSync(join(root, '.api-token'), 'kept-token\n');
    assert.equal(loadToken(root).token, 'kept-token');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('loadToken: an empty token file is refused instead of becoming an empty token', () => {
  // An empty token would let the API accept an empty Bearer header. The file is empty while another server is still
  // writing it, or after a crash mid-write: wait briefly for the content, then fail loudly naming the file.
  const root = mkdtempSync(join(tmpdir(), 'outis-token-'));
  try {
    writeFileSync(join(root, '.api-token'), '');
    assert.throws(() => loadToken(root, { waitMs: 20 }), /\.api-token is empty/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('loadToken: without hard links on the volume it still creates the token', () => {
  const root = mkdtempSync(join(tmpdir(), 'outis-token-'));
  try {
    const noLinks = () => { throw Object.assign(new Error('no links'), { code: 'EPERM' }); };
    const { token } = loadToken(root, { link: noLinks });
    assert.match(token, /^[\w-]{32}$/);
    assert.equal(loadToken(root).token, token);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
