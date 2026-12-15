// Thresholds for rating the proxy path. It has its own test because this is exactly where it went wrong once: at first
// any error showed red, while real measurements showed that 40/889 failures all fell on
// ad domains and every page still loaded fully.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLang } from './i18n.mjs';

// This test checks each English sentence, so pin the language. Under Node there is no
// `navigator` and the default would be unpredictable; without pinning the whole file compares the wrong language.
setLang('en');


// The token must be set BEFORE api.mjs runs: it reads `globalThis.__API__` once when the
// module loads and keeps it. A static `import` is hoisted to the top of the file so setting the token
// here would be too late, which is why `await import()` is used.
globalThis.__API__ = { token: 'token-test', base: '' };
const {
  ApiError,
  reopenProfile,
  listProxies,
  createProxy,
  patchProxy,
  deleteProxy,
  testProxy,
  proxyUrlError,
  toProxyView,
  toView,
  proxyIssue,
  engineBanner,
  versionLabel,
  mcpSetup,
  mcpRowState,
  listProfiles,
} = await import('./api.mjs');

const s = (recent, recentOk, last = 'ads.example:443 -> upstream refused: HTTP/1.1 503 Service Unavailable') => ({
  proxyFailedRecent: recent,
  proxyOkRecent: recentOk,
  proxyHosts: ['ads.example:443'],
  proxyLastError: last,
});

test('no errors means nothing to report', () => {
  assert.equal(proxyIssue(s(0, 120)), null);
  assert.equal(proxyIssue(null), null);
  assert.equal(proxyIssue({}), null);
});

test('a few percent failing is noise, not worth nagging about', () => {
  const i = proxyIssue(s(40, 849));
  assert.equal(i.level, 'noise');
  assert.deepEqual([i.fails, i.oks], [40, 849]);
});

test('half or more failing is flaky', () => {
  assert.equal(proxyIssue(s(50, 50)).level, 'flaky');
  assert.equal(proxyIssue(s(49, 51)).level, 'noise');
  assert.equal(proxyIssue(s(50, 50)).short, 'proxy is flaky');
});

test('nothing ever opening means down, with the upstream error code', () => {
  const i = proxyIssue(s(12, 0));
  assert.equal(i.level, 'down');
  assert.equal(i.short, 'proxy returned 503');
  assert.deepEqual(i.hosts, ['ads.example:443']);
});

test('a non-HTTP error does not invent a code', () => {
  const i = proxyIssue(s(5, 0, 'ads.example:443 -> Resource temporarily unavailable (os error 35)'));
  assert.equal(i.short, 'proxy unreachable');
});

test('the destination port is not mistaken for an error code', () => {
  // The raw message starts with `host:443`; looking for a code without cutting after the arrow
  // would immediately pick up 443.
  assert.equal(proxyIssue(s(3, 0, 'x.test:443 -> upstream refused: HTTP/1.1 407 Proxy Auth')).short, 'proxy returned 407');
});

// =============================================================================
// Proxy — the client calls the right endpoint, and checks the URL shape before sending
// =============================================================================

/** Replaces `fetch` with one that records calls. Returns the array of recorded calls. */
function batFetch(reply) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init });
    const r = typeof reply === 'function' ? reply(url, init) : reply;
    return {
      ok: r.status == null || (r.status >= 200 && r.status < 300),
      status: r.status ?? 200,
      statusText: r.statusText ?? 'OK',
      json: async () => {
        if (r.body === undefined) throw new SyntaxError('Unexpected end of JSON input');
        return r.body;
      },
    };
  };
  return calls;
}

const PX = {
  id: 'uk-1',
  label: 'Home A · London',
  scheme: 'socks5',
  host: '104.28.44.19',
  port: 1080,
  user: 'u1',
  hasPassword: true,
  note: 'monthly plan',
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-02T00:00:00.000Z',
  lastTest: null,
  usedBy: ['p4'],
};

test('listProxies calls GET /proxies with the token, then converts to the UI shape', async () => {
  const calls = batFetch({ body: { proxies: [PX] } });
  const list = await listProxies();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/proxies');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].headers.authorization, 'Bearer token-test');
  assert.equal(list[0].endpoint, 'socks5://u1:***@104.28.44.19:1080');
  assert.deepEqual(list[0].usedBy, ['p4']);
});

test('createProxy sends the body intact with POST', async () => {
  const calls = batFetch({ body: PX });
  const px = await createProxy({ id: 'uk-1', url: 'socks5://u1:bimat@104.28.44.19:1080' });

  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/proxies');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].body), { id: 'uk-1', url: 'socks5://u1:bimat@104.28.44.19:1080' });
  assert.equal(px.id, 'uk-1');
});

test('patchProxy and deleteProxy escape the id in the path', async () => {
  const calls = batFetch({ body: PX });
  await patchProxy('home a/1', { label: 'B' });
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].url, `/proxies/${encodeURIComponent('home a/1')}`);

  const del = batFetch({ status: 204 }); // 204 has no body, json() throws -> call() swallows it
  await deleteProxy('uk-1');
  assert.equal(del[0].method, 'DELETE');
  assert.equal(del[0].url, '/proxies/uk-1');
});

test('deleting a proxy still used by a profile keeps the server code', async () => {
  batFetch({ status: 409, body: { error: { code: 'proxy_in_use', message: 'p4 is in use' } } });
  const e = await deleteProxy('uk-1').then(
    () => null,
    (err) => err,
  );
  assert.ok(e instanceof ApiError);
  assert.equal(e.status, 409);
  assert.equal(e.code, 'proxy_in_use');
  assert.equal(e.message, 'p4 is in use');
});

test('testProxy returns the measurement as is, not wrapped into a proxy shape', async () => {
  const calls = batFetch({ body: { ok: true, ip: '104.28.44.19', country: 'GB', timezone: 'Europe/London', ms: 412 } });
  const r = await testProxy('uk-1');

  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, '/proxies/uk-1/test');
  assert.equal(r.endpoint, undefined);
  assert.equal(r.ip, '104.28.44.19');
});

test('the password never shows, even if the API returns it by mistake', () => {
  const v = toProxyView({ ...PX, password: 'bimat', url: 'socks5://u1:bimat@104.28.44.19:1080' });
  assert.ok(!v.endpoint.includes('bimat'));
  assert.equal(v.endpoint, 'socks5://u1:***@104.28.44.19:1080');
});

test('with no user there is no "@" part, with a user but no password there are no asterisks', () => {
  assert.equal(toProxyView({ ...PX, user: '', hasPassword: false }).endpoint, 'socks5://104.28.44.19:1080');
  assert.equal(toProxyView({ ...PX, hasPassword: false }).endpoint, 'socks5://u1@104.28.44.19:1080');
});

test('summary of the latest measurement: on success join IP · country · time zone, on failure use the error message', () => {
  const ok = toProxyView({
    ...PX,
    lastTest: { at: new Date().toISOString(), ok: true, ip: '1.2.3.4', country: 'GB', timezone: 'Europe/London', ms: 300 },
  });
  assert.equal(ok.testSummary, '1.2.3.4 · GB · Europe/London');
  assert.equal(ok.testMs, '300 ms');
  assert.equal(ok.testTone, 'running');

  const fail = toProxyView({ ...PX, lastTest: { at: new Date().toISOString(), ok: false, error: 'expired' } });
  assert.equal(fail.testSummary, 'expired');
  assert.equal(fail.testTone, 'error');

  const never = toProxyView(PX);
  assert.equal(never.testSummary, 'never measured');
  assert.equal(never.testAgo, null);
});

test('a well-formed proxy URL has no errors', () => {
  for (const u of [
    'socks5://104.28.44.19:1080',
    'socks5://user:pass@104.28.44.19:1080',
    'socks5h://proxy.example.com:1080',
    'http://user:pass@proxy.example.com:8080',
    'http://proxy.example.com:8080/',
    'socks5://user@10.0.0.1:1080',
  ]) {
    assert.equal(proxyUrlError(u), null, u);
  }
});

test('a missing port is the most common error, and it must state the form to type', () => {
  assert.match(proxyUrlError('socks5://104.28.44.19'), /port/i);
  assert.match(proxyUrlError('socks5://104.28.44.19'), /socks5:\/\//);
});

test('only schemes the forwarder can open are accepted', () => {
  // https and socks4 look reasonable but launcher.mjs refuses them; better to say so early here
  // than to let the user type it all and only then get a 400.
  assert.match(proxyUrlError('https://proxy.example.com:8080'), /socks5/);
  assert.match(proxyUrlError('socks4://proxy.example.com:1080'), /socks5/);
  assert.match(proxyUrlError('104.28.44.19:1080'), /Missing socks5/);
});

test('empty input, an extra path and an out-of-range port are all rejected', () => {
  assert.match(proxyUrlError(''), /Enter a proxy URL/);
  assert.match(proxyUrlError('   '), /Enter a proxy URL/);
  assert.equal(proxyUrlError(null), 'Enter a proxy URL.');
  assert.match(proxyUrlError('http://proxy.example.com:8080/path/segment'), /path/);
  assert.match(proxyUrlError('http://proxy.example.com:8080?a=1'), /path/);
  assert.match(proxyUrlError('socks5://proxy.example.com:700000'), /65535/);
  assert.match(proxyUrlError('socks5://proxy.example.com:0'), /65535/);
});

test('a stray colon in the credentials part is caught and does not slip through to the server', () => {
  assert.match(proxyUrlError('socks5://user:@10.0.0.1:1080'), /password is empty/);
  assert.match(proxyUrlError('socks5://:pass@10.0.0.1:1080'), /needs a username/);
});

// A profile pointing into the proxy store: `proxy` is empty and the way out is in `proxyRef`.
const HS = { id: 'p4', proxy: null, proxyId: null, proxyRef: null, session: null };

test('a profile using a proxy from the store still shows the right way out', () => {
  // Reading only `proxy` would make this cell say "No proxy" while the profile has a proxy.
  const v = toView({ ...HS, proxyId: 'uk-1', proxyRef: 'socks5://u1:***@104.28.44.19:1080' });
  assert.equal(v.proxyMissing, false);
  assert.equal(v.proxySummary, '104.28.44.19:1080');
  assert.equal(v.proxyUrl, 'socks5://u1:***@104.28.44.19:1080');
});

test('a proxy deleted from the store must be called out, not silently turned into "no proxy"', () => {
  const v = toView({ ...HS, proxyId: 'uk-1', proxyRef: null });
  assert.equal(v.proxyMissing, true);
  assert.match(v.proxySummary, /uk-1/);
});

test('freezable comes from the server and defaults to true for an older server that does not send it', () => {
  assert.equal(toView({ ...HS, status: 'running', session: { freezable: false } }).freezable, false);
  assert.equal(toView({ ...HS, status: 'running', session: { wsUrl: 'ws://127.0.0.1:1/x' } }).freezable, true);
});

test('the card shows the display name; a server that sends none falls back to the id', () => {
  const v = toView({ ...HS, id: 'facebook-shop-1', name: 'Facebook Shop 1' });
  assert.deepEqual([v.id, v.name, v.initials], ['facebook-shop-1', 'Facebook Shop 1', 'FS']);
  assert.equal(toView(HS).name, 'p4');
  assert.equal(toView({ ...HS, name: '\u{1F98A} fox' }).initials, '\u{1F98A}F', 'an emoji is not cut in half');
  const initials = (name) => toView({ ...HS, name }).initials;
  assert.equal(initials('\u{1F1FB}\u{1F1F3} shop'), '\u{1F1FB}\u{1F1F3}S', 'a flag is two code points, one picture');
  assert.equal(initials('\u{1F468}\u200D\u{1F4BB} dev'), '\u{1F468}\u200D\u{1F4BB}D', 'and a joined emoji three');
  assert.equal(initials('\u{1F1FB}\u{1F1F3}'), '\u{1F1FB}\u{1F1F3}');
});

test('profiles are listed by the name people see, temporary ones last', async () => {
  // The server sorts by id, which after a rename is an order nobody can follow.
  const rows = [{ id: 'a', name: 'Zed' }, { id: 'tmp-1', name: 'tmp-1', temporary: true }, { id: 'b', name: 'shop 10' }, { id: 'c', name: 'Shop 2' }];
  globalThis.fetch = async () => new Response(JSON.stringify({ profiles: rows.map((r) => ({ ...HS, ...r })) }));
  assert.deepEqual((await listProfiles()).map((p) => p.name), ['Shop 2', 'shop 10', 'Zed', 'tmp-1']);
});

const app = (name, state, skill = 'absent', detected = false) => ({ id: name, name, state, detected, skill: { state: skill } });

test('mcpSetup: asks for MCP & Skill only until one AI app has both', () => {
  const level = (clients, seen = false) => mcpSetup({ clients, seen })?.level ?? null;
  assert.equal(mcpSetup(null), null, 'not loaded yet: no flash of a reminder that then disappears');
  const fresh = [app('Claude Code', 'absent', 'absent', true), app('Cursor', 'absent'), app('other', 'manual', 'unsupported')];
  assert.deepEqual(mcpSetup({ clients: fresh, seen: false }), { level: 'missing', apps: ['Claude Code'] }, 'names the apps found on this computer');
  assert.equal(level(fresh, true), 'ok', 'an app set up by hand has already used Outis');
  assert.equal(level([app('Claude Code', 'installed', 'installed'), ...fresh]), 'ok', 'one app is enough');
  assert.equal(level([app('LM Studio', 'installed', 'unsupported')]), 'ok', 'an app with no skill support cannot be asked for one');
  assert.equal(level([app('Claude Desktop', 'installed', 'upload')]), 'ok', 'an uploaded skill cannot be seen from here');
  assert.deepEqual(mcpSetup({ clients: [app('Cursor', 'installed', 'absent')], seen: true }), { level: 'skill', apps: ['Cursor'] }, 'MCP alone is half the job');
  // Installed but old (an update of Outis, or another copy of it): worth a mark on the button, not a banner.
  assert.deepEqual(mcpSetup({ clients: [app('Cursor', 'installed', 'outdated')], seen: false }), { level: 'update', apps: ['Cursor'] });
  assert.equal(level([app('Cursor', 'outdated', 'installed')]), 'update');
});

test('mcpRowState: an installed MCP with a missing or old skill still needs an update', () => {
  assert.equal(mcpRowState(app('x', 'installed', 'absent')), 'outdated');
  assert.equal(mcpRowState(app('x', 'installed', 'upload')), 'installed');
  assert.equal(mcpRowState(app('x', 'absent', 'installed')), 'absent');
});

test('a profile with no proxy at all behaves as before', () => {
  const v = toView(HS);
  assert.equal(v.proxySummary, 'No proxy');
  assert.equal(v.proxyMissing, false);
  assert.equal(v.proxyUrl, null);
});

test('the error names what is broken instead of reprinting a template that looks like what was typed', () => {
  // Real case: the user pasted the sample string from the placeholder as is. The old error was
  // "Expected: socks5://[user:pass@]host:port", which looks identical to what they just typed, so
  // there was no way to tell what was wrong. It has to point straight at it: the word "port" is not a number.
  assert.match(proxyUrlError('http://user:pass@host:port'), /port must be a number/);
  assert.match(proxyUrlError('http://user:pass@host:port'), /"port"/);
  assert.match(proxyUrlError('socks5://h.test:abc'), /"abc"/);
  // If the start is missing altogether, say the start is missing; do not make people inspect the whole line themselves.
  assert.match(proxyUrlError('1.2.3.4:1080'), /Missing socks5/);
});

test('IPv6 inside [] does not get the address colons misread as a port', () => {
  assert.equal(proxyUrlError('socks5://[2606:4700::1111]:1080'), null);
  assert.match(proxyUrlError('socks5://[2606:4700::1111]:portx'), /"portx"/);
});

// =============================================================================
// call(): network errors, HTTP errors with no body, path escaping
// =============================================================================

const {
  openProfileStream,
  freezeProfile,
  runWorkflow,
  revealCredential,
  clearBinding,
  formatBytes,
  uptimeOf,
  proxyParts,
} = await import('./api.mjs');

test('when the server is not running it throws ApiError "offline" instead of a confusing TypeError', async () => {
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(listProfiles(), (e) => e instanceof ApiError && e.code === 'offline' && e.status === 0);
});

test('an HTTP error with no JSON body uses statusText, code "unknown"', async () => {
  batFetch({ status: 502, statusText: 'Bad Gateway' });
  await assert.rejects(listProfiles(), (e) => e.status === 502 && e.code === 'unknown' && e.message === 'Bad Gateway');
});

test('routes with an id escape each segment; the vault password only travels in the body, never in the URL', async () => {
  const calls = batFetch({ body: HS });
  await freezeProfile('a/b', true);
  await freezeProfile('a/b', false);
  await runWorkflow('p 1', 'fill form', { name: 'x' });
  await clearBinding('fb/1', 'p#2');
  await revealCredential('fb-1', 'password', 'vault-pw');
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      'POST /profiles/a%2Fb/freeze',
      'POST /profiles/a%2Fb/unfreeze',
      `POST /profiles/p%201/workflows/${encodeURIComponent('fill form')}/run`,
      'POST /credentials/fb%2F1/bindings/p%232/clear',
      'POST /credentials/fb-1/reveal',
    ],
  );
  assert.deepEqual(JSON.parse(calls[2].body), { params: { name: 'x' } });
  assert.ok(!calls[4].url.includes('vault-pw'));
  assert.deepEqual(JSON.parse(calls[4].body), { field: 'password', password: 'vault-pw' });
});

// =============================================================================
// openProfileStream(): splits SSE frames from fetch, token in the header not in the URL
// =============================================================================

/** fetch returns a stream made of the given text chunks (cut across frames to exercise the buffer). */
function sseFetch(chunks, { status = 200, keepOpen = false } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, ...init });
    const enc = new TextEncoder();
    const body = new ReadableStream({
      start(ctl) {
        for (const c of chunks) ctl.enqueue(enc.encode(c));
        if (!keepOpen) ctl.close();
        init.signal?.addEventListener('abort', () => ctl.error(new DOMException('aborted', 'AbortError')));
      },
    });
    return new Response(body, { status });
  };
  return calls;
}

const waitFor = async (cond, ms = 1000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('SSE stream: splits frames cut in half, skips heartbeats and broken frames, sorts by event', async () => {
  const prof = JSON.stringify({ profiles: [HS], reason: 'start' });
  const calls = sseFetch([
    ': heartbeat\n\n',
    `event: profiles\ndata: ${prof.slice(0, 10)}`,
    `${prof.slice(10)}\n\n`,
    'event: profiles\ndata: {broken\n\n',
    `event: proxies\ndata: ${JSON.stringify({ proxies: [PX] })}\n\nevent: credentials\ndata: {"vault":"open"}\n\n`,
    'event: la\ndata: {}\n\n',
  ]);
  const got = { profiles: [], proxies: [], creds: [], errors: [] };
  openProfileStream({
    onProfiles: (list, reason) => got.profiles.push([list, reason]),
    onProxies: (list) => got.proxies.push(list),
    onCredentials: (d) => got.creds.push(d),
    onError: (e) => got.errors.push(e),
  });
  await waitFor(() => got.errors.length > 0);

  assert.equal(calls[0].url, '/events');
  assert.equal(calls[0].headers.authorization, 'Bearer token-test', 'the token travels in the header and does not leak into the query string');
  assert.equal(got.profiles.length, 1, 'the broken frame is dropped and does not cut the stream');
  assert.equal(got.profiles[0][1], 'start');
  assert.equal(got.profiles[0][0][0].id, 'p4', 'the list went through toView');
  assert.equal(got.proxies[0][0].endpoint, 'socks5://u1:***@104.28.44.19:1080');
  assert.deepEqual(got.creds, [{ vault: 'open' }]);
  // When the server closes the stream, report exactly once so the caller can reconnect itself.
  assert.equal(got.errors.length, 1);
  assert.equal(got.errors[0].code, 'offline');
});

test('SSE stream: an HTTP error is reported along with the server code', async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Wrong token' } }), { status: 401 });
  const errors = [];
  openProfileStream({ onError: (e) => errors.push(e) });
  await waitFor(() => errors.length > 0);
  assert.equal(errors[0].status, 401);
  assert.equal(errors[0].code, 'unauthorized');
});

test('SSE stream: calling close() ourselves does not report an error back up', async () => {
  sseFetch([`event: profiles\ndata: ${JSON.stringify({ profiles: [] })}\n\n`], { keepOpen: true });
  const errors = [];
  let n = 0;
  const s = openProfileStream({ onProfiles: () => n++, onError: (e) => errors.push(e) });
  await waitFor(() => n > 0);
  s.close();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(errors, []);
});

// =============================================================================
// Display formatting
// =============================================================================

test('formatBytes uses base 1000 like Finder, one decimal below 10', () => {
  assert.equal(formatBytes(null), '—');
  assert.equal(formatBytes(999), '999 B');
  assert.equal(formatBytes(1500), '1.5 KB');
  assert.equal(formatBytes(12_345_678), '12 MB');
  assert.equal(formatBytes(5e15), '5000 TB', 'does not go beyond the largest unit');
});

test('uptimeOf gives hh:mm:ss, and a future time (clock skew) does not become negative', () => {
  assert.equal(uptimeOf(null), '—');
  const t = new Date(Date.now() - (3600 + 2 * 60 + 5) * 1000).toISOString();
  assert.equal(uptimeOf(t), '01:02:05');
  assert.equal(uptimeOf(new Date(Date.now() + 60_000).toISOString()), '00:00:00');
});

test('proxyParts splits the masked proxy to fill the form, a broken URL gives the defaults', () => {
  assert.deepEqual(proxyParts('socks5://u%20a:***@1.2.3.4:1080'), { type: 'SOCKS5', host: '1.2.3.4', port: '1080', user: 'u a' });
  assert.equal(proxyParts('http://h:8080').type, 'HTTP');
  assert.deepEqual(proxyParts(null), { type: 'SOCKS5', host: '', port: '', user: '' });
  assert.deepEqual(proxyParts('not a url'), { type: 'SOCKS5', host: '', port: '', user: '' });
});

// --- First-launch download banner for fingerprint-chromium ---

test('engineBanner: progress while downloading, retry on error, a warning when there is no build, nothing once installed', () => {
  const fp = (x) => [{ id: 'fingerprint-chromium', version: '148.0.7778.215', ...x }];
  const dl = engineBanner(fp({ state: 'downloading', received: 70_000_000, total: 140_000_000 }));
  assert.equal(dl.tone, 'info');
  assert.equal(dl.pct, 50);
  assert.match(dl.title, /Downloading fingerprint-chromium 148\.0\.7778\.215/);
  assert.match(dl.detail, /70 MB \/ 140 MB/);
  // fingerprint-chromium is the default engine: until it is in, no default profile opens, and the banner must not promise otherwise.
  assert.match(dl.detail, /Profiles open once it finishes/);
  assert.doesNotMatch(dl.detail, /stock Chrome/);
  assert.equal(dl.action, null);

  assert.equal(engineBanner(fp({ state: 'extracting', received: 1, total: 1 })).pct, 100);

  const err = engineBanner(fp({ state: 'error', source: 'download', error: 'getaddrinfo ENOTFOUND github.com' }));
  assert.equal(err.tone, 'error');
  assert.equal(err.action, 'retry');
  assert.match(err.detail, /ENOTFOUND/);
  // A wrong FP_CHROMIUM_BIN is fixed in the environment; a download button would not help.
  assert.equal(engineBanner(fp({ state: 'error', source: 'env', error: 'FP_CHROMIUM_BIN points at /x' })).action, null);
  // Auto-download turned off: offer the download instead of starting it.
  assert.equal(engineBanner(fp({ state: 'missing' })).action, 'download');
  assert.match(engineBanner(fp({ state: 'missing' })).detail, /Profiles cannot open without it/);

  assert.equal(engineBanner(fp({ state: 'installed' })), null);
  const none = engineBanner(fp({ state: 'unsupported' }));
  assert.equal(none.tone, 'error', 'no build for this OS/CPU means no profile can open: say so');
  assert.equal(none.action, null);
  assert.match(none.detail, /FP_CHROMIUM_BIN/);
  assert.equal(engineBanner(null), null, 'before GET /engines answers there is nothing to show');
});

test('fpChanges: the fingerprint fields of a form become a create body or a PATCH diff', async () => {
  const { fpChanges } = await import('./api.mjs');
  const empty = { fpPlatform: '', fpSeed: '', fpPlatformVersion: '', fpCpuCores: '', fpBrand: '', fpKeepReal: [] };
  // Creating: only what the user filled in, so the rest is left to the seed.
  assert.deepEqual(fpChanges(empty), { body: {}, error: null });
  assert.deepEqual(
    fpChanges({ ...empty, fpSeed: ' 42 ', fpPlatformVersion: '15.2.0', fpCpuCores: '8', fpBrand: 'Edge', fpKeepReal: ['gpu'] }).body,
    { fpSeed: 42, fpPlatformVersion: '15.2.0', fpCpuCores: 8, fpBrand: 'Edge', fpKeepReal: ['gpu'] },
  );
  // Editing: only what changed; an emptied field is cleared with null, an unticked list with [].
  const cur = { fpPlatform: 'macos', fpSeed: 42, fpPlatformVersion: '15.2.0', fpCpuCores: 8, fpBrand: 'Edge', fpKeepReal: ['gpu'] };
  const same = { fpPlatform: 'macos', fpSeed: '42', fpPlatformVersion: '15.2.0', fpCpuCores: '8', fpBrand: 'Edge', fpKeepReal: ['gpu'] };
  assert.deepEqual(fpChanges(same, cur).body, {}, 'nothing changed, nothing sent');
  assert.deepEqual(
    fpChanges({ ...same, fpCpuCores: '', fpBrand: '', fpKeepReal: [] }, cur).body,
    { fpCpuCores: null, fpBrand: null, fpKeepReal: null },
  );
  // Caught here rather than as a 400 after pressing Save.
  assert.equal(fpChanges({ ...empty, fpSeed: '4x' }).error, 'The fingerprint seed must be a whole number.');
  assert.equal(fpChanges({ ...empty, fpPlatformVersion: '15.x' }).error, 'The OS version looks like 15.2.0.');
});

test('cpuCoreChoices: common core counts plus the saved one, each once, in order', async () => {
  const { cpuCoreChoices } = await import('./api.mjs');
  assert.deepEqual(cpuCoreChoices(null), [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32]);
  // A form draft carries the value as text: it must not add a second "8".
  assert.deepEqual(cpuCoreChoices('8'), [2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32]);
  assert.deepEqual(cpuCoreChoices(7).slice(0, 5), [2, 4, 6, 7, 8], 'a value set through the API stays selectable');
});

test('fpText: every device-check code the server sends has a sentence in the UI language', async () => {
  const { fpText } = await import('./api.mjs');
  for (const code of ['real_gpu_other_os', 'os_version_mismatch', 'platform_not_host', 'timezone_not_auto', 'locale_not_auto']) {
    const s = fpText(code);
    assert.ok(typeof s === 'string' && s.length > 20 && s !== code, code);
  }
  assert.equal(fpText('unknown_code'), null, 'an unknown code falls back to the server message');
});

test('deviceChangeRisk: changing the device of a profile that already holds data needs a second look', async () => {
  const { deviceChangeRisk } = await import('./api.mjs');
  const used = { sizeBytes: 5_000_000, lastOpenedAt: '2026-12-01T00:00:00Z', archived: false };
  const fresh = { sizeBytes: 0, lastOpenedAt: null, archived: false };
  // Sites that know the logged-in account would see it move to another device.
  assert.equal(deviceChangeRisk({ fpCpuCores: 8 }, used), true);
  assert.equal(deviceChangeRisk({ fpSeed: null }, { ...fresh, archived: true }), true, 'an archive holds data too');
  assert.equal(deviceChangeRisk({ fpCpuCores: 8 }, fresh), false, 'nothing to link yet');
  assert.equal(deviceChangeRisk({ headless: true, timezone: 'auto' }, used), false, 'not a device setting');
});

test('reopenProfile asks the server to close and reopen a running profile in the other mode, on the same page', async () => {
  // The way a person takes over a headless run stuck on a checkpoint: same profile, now with a window.
  const calls = batFetch({ body: { id: 'p1', status: 'running', session: { headless: false } } });
  await reopenProfile('p 1', false);
  assert.equal(calls[0].url, '/profiles/p%201/start');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), { headless: false, reopen: true });
});

// --- External engines -----------------------------------------------------------------------------

test('parseEngineArgs: one flag per line, blank lines and surrounding spaces dropped', async () => {
  const { parseEngineArgs } = await import('./api.mjs');
  // A textarea is how people paste flags from an engine's README; stray spaces must not become part of a flag.
  assert.deepEqual(parseEngineArgs('  --fingerprint={seed}\n\n--fingerprint-platform={platform}  \r\n'), ['--fingerprint={seed}', '--fingerprint-platform={platform}']);
  assert.deepEqual(parseEngineArgs(''), []);
});

test('engineSpec: what the profile form may show for an engine', async () => {
  const { engineSpec } = await import('./api.mjs');
  const engines = [
    { id: 'fingerprint-chromium', kind: 'managed', state: 'installed' },
    { id: 'cloak', kind: 'external', label: 'Cloak', fields: ['fpSeed', 'fpPlatform'], platforms: ['macos', 'windows'], state: 'found' },
  ];
  // The managed engine takes every device setting Outis has.
  assert.deepEqual(engineSpec(engines, 'fingerprint-chromium'), {
    id: 'fingerprint-chromium', label: 'fingerprint-chromium', external: false,
    fields: ['fpPlatform', 'fpSeed', 'fpPlatformVersion', 'fpCpuCores', 'fpBrand', 'fpKeepReal'], platforms: ['macos', 'windows', 'linux'],
  });
  assert.equal(engineSpec(engines, null).id, 'fingerprint-chromium', 'no engine means the managed one');
  assert.deepEqual(engineSpec(engines, 'cloak'), { id: 'cloak', label: 'Cloak', external: true, fields: ['fpSeed', 'fpPlatform'], platforms: ['macos', 'windows'] });
  // A profile whose engine is gone from the list still shows, with nothing to set.
  assert.deepEqual(engineSpec(engines, 'gone'), { id: 'gone', label: 'gone', external: true, fields: [], platforms: [] });
});

test('engineBody: a new engine sends every field, an edit only what changed', async () => {
  const { engineBody } = await import('./api.mjs');
  const form = { id: ' cloak ', label: 'Cloak', bin: ' /opt/cloak/chrome ', args: '--a\n--b={seed}', platforms: ['macos'] };
  assert.deepEqual(engineBody(form), { body: { id: 'cloak', label: 'Cloak', bin: '/opt/cloak/chrome', args: ['--a', '--b={seed}'], platforms: ['macos'] }, error: null });
  assert.match(engineBody({ ...form, id: '' }).error, /engine id/);
  assert.match(engineBody({ ...form, bin: '' }).error, /path/);
  assert.match(engineBody({ ...form, platforms: [] }).error, /platform/);
  const current = { id: 'cloak', label: 'Cloak', bin: '/opt/cloak/chrome', args: ['--a', '--b={seed}'], platforms: ['macos'] };
  assert.deepEqual(engineBody({ ...form, label: 'New' }, current).body, { label: 'New' });
  assert.deepEqual(engineBody(form, current).body, {}, 'nothing changed: nothing to send');
});

test('fpChanges leaves alone a field the form did not show', async () => {
  const { fpChanges } = await import('./api.mjs');
  // An external engine's form hides the settings it cannot take (or all of them while the engine list is loading):
  // a hidden field must not turn into "clear it" and silently give the profile a new device.
  const current = { fpPlatform: 'macos', fpSeed: 42, fpPlatformVersion: null, fpCpuCores: null, fpBrand: null, fpKeepReal: [] };
  assert.deepEqual(fpChanges({}, current), { body: {}, error: null });
  assert.deepEqual(fpChanges({ fpSeed: '' }, current).body, { fpSeed: null }, 'a shown, emptied field still clears');
  assert.deepEqual(fpChanges({ fpSeed: '7' }).body, { fpSeed: 7 });
});

test('engineSelect: the engine field is always there, and says how to add a browser when there is none', async () => {
  const { engineSelect } = await import('./api.mjs');
  const managed = { id: 'fingerprint-chromium', kind: 'managed', state: 'installed' };
  const cloak = { id: 'cloak', kind: 'external', label: 'CloakBrowser', fields: [], platforms: ['macos'], state: 'found' };

  // With no external engine the field still shows, so people learn they can bring their own browser.
  const none = engineSelect([managed], { value: 'fingerprint-chromium' });
  assert.deepEqual(none.options, [{ value: 'fingerprint-chromium', label: 'fingerprint-chromium (default)' }]);
  assert.equal(none.disabled, false);
  assert.equal(none.addEngine, true, 'a link to the Engines page is offered');
  assert.match(none.hint, /add it under Engines/);
  assert.equal(engineSelect(null, {}).options.length, 1, 'still there while the engine list loads');

  const two = engineSelect([managed, cloak], { value: 'cloak' });
  assert.deepEqual(two.options.map((o) => o.value), ['fingerprint-chromium', 'cloak']);
  assert.equal(two.options[1].label, 'CloakBrowser (external, managed by you)');
  assert.equal(two.addEngine, false);
  assert.match(two.hint, /does not install, update or vouch/);
  assert.match(engineSelect([managed, cloak], { value: 'fingerprint-chromium' }).hint, /cannot change after/);

  // A copy runs on its template's engine: shown, but not changeable, even if that engine left the list.
  const copy = engineSelect([managed], { value: 'gone', fixed: true });
  assert.equal(copy.disabled, true);
  assert.deepEqual(copy.options.at(-1), { value: 'gone', label: 'gone' });
  assert.match(copy.hint, /same engine as the profile it copies/);
  assert.equal(copy.addEngine, false);
});

test('ENGINE_DOWNLOADS: the Add engine form points at each project\'s own GitHub page, nothing else', async () => {
  const { ENGINE_DOWNLOADS } = await import('./api.mjs');
  // Outis downloads no external engine; it only shows where the user can get one, from the project itself.
  assert.deepEqual(ENGINE_DOWNLOADS.map((d) => d.name), ['CloakBrowser', 'ShardBrowser']);
  for (const d of ENGINE_DOWNLOADS) assert.match(d.url, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, d.name);
});

test('engineSelect: a list still loading is not "no engines", and a vanished engine is not offered', async () => {
  const { engineSelect } = await import('./api.mjs');
  // Before GET /engines answers, nobody should be told to add an engine they may already have.
  const loading = engineSelect(null, {});
  assert.equal(loading.addEngine, false);
  assert.doesNotMatch(loading.hint, /add it under Engines/);
  // A draft naming an engine that was removed falls back to the default instead of offering a choice the server refuses.
  const gone = engineSelect([{ id: 'fingerprint-chromium', kind: 'managed' }], { value: 'cloak' });
  assert.equal(gone.value, 'fingerprint-chromium');
  assert.deepEqual(gone.options.map((o) => o.value), ['fingerprint-chromium']);
  assert.equal(engineSelect([], { value: 'cloak', fixed: true }).value, 'cloak', 'a copy still shows its template\'s engine');
});

test('versionLabel: the sidebar shows v + the version the server injected, and nothing for an unserved page', () => {
  assert.equal(versionLabel('0.2.0'), 'v0.2.0');
  // Opened from another static server the marker is still there: show no version rather than the marker.
  for (const v of ['%APP_VERSION%', '', undefined]) assert.equal(versionLabel(v), null, String(v));
});
