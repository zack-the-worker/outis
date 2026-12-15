// Test for "reopen the last web page": the URL-tracking state machine and file read/write. Does not open a browser.
// Run: node --test src/profile/lasturl.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  LAST_URL_FILE, clearLastUrl, createUrlTracker, isReopenable, pageUrl, readLastUrl, trackLastUrl, writeLastUrl,
} from './lasturl.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

const ROOT = mkdtempSync(join(tmpdir(), 'outis-lasturl-test-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const freshDir = () => mkdtempSync(join(ROOT, 'p-'));

// Fake timers: advanced by hand with flush(), no real waiting.
function fakeTimers() {
  const timers = new Map();
  let id = 0;
  return {
    setTimer: (fn, ms) => (timers.set(++id, { fn, ms }), id),
    clearTimer: (i) => timers.delete(i),
    flush() {
      for (const [i, t] of [...timers]) {
        timers.delete(i);
        t.fn();
      }
    },
    size: () => timers.size,
  };
}
const page = (targetId, url, type = 'page') => ({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId, url, type } } });
const created = (targetId, url) => ({ method: 'Target.targetCreated', params: { targetInfo: { targetId, url, type: 'page' } } });
const gone = (targetId) => ({ method: 'Target.targetDestroyed', params: { targetId } });

function setup() {
  const saved = [];
  const t = fakeTimers();
  const tr = createUrlTracker({ save: (u) => saved.push(u), setTimer: t.setTimer, clearTimer: t.clearTimer });
  return { saved, t, tr };
}

test('isReopenable only accepts http(s), and never anything that looks like a command-line flag', () => {
  for (const ok of ['https://a.com/', 'http://127.0.0.1:8080/x?y=1#z', 'HTTPS://A.COM']) assert.equal(isReopenable(ok), true, ok);
  for (const bad of [
    'about:blank', 'chrome://settings', 'devtools://x', 'file:///etc/passwd', 'javascript:alert(1)',
    '--remote-debugging-port=1', ' https://a.com', 'https://a .com', '', null, 42, `https://a.com/${'x'.repeat(9000)}`,
  ]) {
    assert.equal(isReopenable(bad), false, String(bad).slice(0, 40));
  }
});

test('write then read back; a corrupt file or an odd URL counts as nothing saved', () => {
  const dir = freshDir();
  assert.equal(readLastUrl(dir), null);
  assert.equal(writeLastUrl(dir, 'https://shop.example/cart'), true);
  assert.equal(readLastUrl(dir), 'https://shop.example/cart');
  if (POSIX_MODES) assert.equal(statSync(join(dir, LAST_URL_FILE)).mode & 0o777, 0o600);
  writeFileSync(join(dir, LAST_URL_FILE), '{broken');
  assert.equal(readLastUrl(dir), null);
  writeFileSync(join(dir, LAST_URL_FILE), JSON.stringify({ url: '--headless' }));
  assert.equal(readLastUrl(dir), null);
  clearLastUrl(dir);
  assert.equal(existsSync(join(dir, LAST_URL_FILE)), false);
  clearLastUrl(dir); // deleting a file that is not there is not an error
});

test('writing into a deleted directory (a compressed profile after closing) fails silently and does not recreate the directory', () => {
  const dir = join(ROOT, 'compressed');
  assert.equal(writeLastUrl(dir, 'https://a.com/'), false);
  assert.equal(existsSync(dir), false);
});

test('navigation: consecutive redirects are coalesced and only the newest URL is written, once', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(created('A', 'about:blank'));
  tr.onEvent(page('A', 'http://a.com/'));
  tr.onEvent(page('A', 'https://a.com/'));
  tr.onEvent(page('A', 'https://a.com/home'));
  t.flush();
  assert.deepEqual(saved, ['https://a.com/home']);
  tr.onEvent(page('A', 'https://a.com/home')); // title change, URL unchanged
  t.flush();
  assert.deepEqual(saved, ['https://a.com/home']);
});

test('ignores iframes, service workers, chrome:// and about:blank', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(page('F', 'https://ads.example/', 'iframe'));
  tr.onEvent(page('W', 'https://a.com/sw.js', 'service_worker'));
  tr.onEvent(page('A', 'chrome://newtab/'));
  tr.onEvent(page('B', 'about:blank'));
  t.flush();
  assert.deepEqual(saved, []);
  assert.equal(tr.last(), null);
});

test('the newest tab wins; closing it falls back to the most recently navigated tab that is still open', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(page('A', 'https://a.com/'));
  tr.onEvent(page('B', 'https://b.com/'));
  tr.onEvent(page('C', 'https://c.com/'));
  t.flush();
  assert.deepEqual(saved, ['https://c.com/']);
  tr.onEvent(gone('A')); // not the newest tab: no change
  t.flush();
  assert.deepEqual(saved, ['https://c.com/']);
  tr.onEvent(gone('C'));
  t.flush();
  assert.deepEqual(saved, ['https://c.com/', 'https://b.com/']);
});

test('browser shutdown: the chain of tab destroys does not overwrite the last URL', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(page('A', 'https://a.com/'));
  tr.onEvent(page('B', 'https://b.com/'));
  t.flush();
  // Chrome destroys the tabs one by one and then the connection drops, before the delay expires.
  tr.onEvent(gone('B'));
  tr.onEvent(gone('A'));
  tr.close();
  t.flush();
  assert.deepEqual(saved, ['https://b.com/']);
});

test('closing the window (no tabs left) while the browser keeps running: keep the old URL and drop the pending fall-back', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(page('A', 'https://a.com/'));
  tr.onEvent(page('B', 'https://b.com/'));
  tr.onEvent(page('C', 'https://c.com/'));
  t.flush();
  tr.onEvent(gone('C'));
  tr.onEvent(gone('A'));
  tr.onEvent(gone('B'));
  assert.equal(t.size(), 0);
  t.flush();
  assert.deepEqual(saved, ['https://c.com/']);
  assert.equal(tr.last(), 'https://c.com/');
});

test('close() flushes a pending navigation, then accepts nothing more', () => {
  const { saved, t, tr } = setup();
  tr.onEvent(page('A', 'https://a.com/just-opened'));
  tr.close();
  assert.deepEqual(saved, ['https://a.com/just-opened']);
  tr.onEvent(page('A', 'https://a.com/after-close'));
  t.flush();
  assert.deepEqual(saved, ['https://a.com/just-opened']);
});

// Fake CDP: just enough of send/on/onClose/close for trackLastUrl to run.
function fakeCdp() {
  const fns = new Set();
  const closers = new Set();
  const sent = [];
  return {
    sent,
    emit: (m) => fns.forEach((f) => f(m)),
    drop: () => closers.forEach((f) => f()),
    closedByUs: false,
    async send(method, params) {
      sent.push([method, params]);
      return {};
    },
    on: (f) => fns.add(f),
    onClose: (f) => closers.add(f),
    close() {
      this.closedByUs = true;
    },
  };
}

test('trackLastUrl: enables discovery, writes the file, stop() disconnects', async () => {
  const dir = freshDir();
  const cdp = fakeCdp();
  const h = trackLastUrl({ wsUrl: 'ws://fake', dataDir: dir, connect: async () => cdp, navDelayMs: 1 });
  await h.ready;
  assert.deepEqual(cdp.sent, [['Target.setDiscoverTargets', { discover: true }]]);
  cdp.emit(page('A', 'https://a.com/x'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(readLastUrl(dir), 'https://a.com/x');
  cdp.emit(page('A', 'https://a.com/y'));
  h.stop(); // flush, then disconnect
  assert.equal(readLastUrl(dir), 'https://a.com/y');
  assert.equal(cdp.closedByUs, true);
});

test('trackLastUrl: when the connection drops (browser shut down) the pending navigation is flushed', async () => {
  const dir = freshDir();
  const cdp = fakeCdp();
  const h = trackLastUrl({ wsUrl: 'ws://fake', dataDir: dir, connect: async () => cdp, navDelayMs: 60_000 });
  await h.ready;
  cdp.emit(page('A', 'https://a.com/z'));
  cdp.drop();
  assert.equal(readLastUrl(dir), 'https://a.com/z');
});

test('trackLastUrl: when CDP cannot be reached it does not throw and writes nothing', async () => {
  const dir = freshDir();
  const h = trackLastUrl({ wsUrl: 'ws://fake', dataDir: dir, connect: async () => { throw new Error('ECONNREFUSED'); } });
  await h.ready;
  h.stop();
  assert.equal(readLastUrl(dir), null);
});

test('trackLastUrl: stop() before the connection is up closes the connection that was just opened', async () => {
  const cdp = fakeCdp();
  let resolveConnect;
  const h = trackLastUrl({ wsUrl: 'ws://fake', dataDir: freshDir(), connect: () => new Promise((r) => (resolveConnect = r)) });
  h.stop();
  resolveConnect(cdp);
  await h.ready;
  assert.equal(cdp.closedByUs, true);
  assert.deepEqual(cdp.sent, []);
});

test('the last-URL file lives in the profile directory and reads back with the right JSON content', () => {
  const dir = freshDir();
  writeLastUrl(dir, 'https://a.com/');
  const j = JSON.parse(readFileSync(join(dir, LAST_URL_FILE), 'utf8'));
  assert.equal(j.url, 'https://a.com/');
  assert.ok(!Number.isNaN(Date.parse(j.at)));
});

test('pageUrl: the web page a running profile shows, read over CDP, for reopening it in the other mode', async () => {
  const calls = [];
  const fakeConnect = (targetInfos) => async (wsUrl) => ({
    send: async (method) => (calls.push([wsUrl, method]), { targetInfos }),
    close: () => calls.push(['close']),
  });
  const infos = [
    { type: 'service_worker', url: 'https://shop.example/sw.js' },
    { type: 'page', url: 'chrome://newtab/' },
    { type: 'page', url: 'https://shop.example/checkpoint' },
    { type: 'page', url: 'https://other.example/' },
  ];
  assert.equal(await pageUrl({ wsUrl: 'ws://x' }, { connect: fakeConnect(infos) }), 'https://shop.example/checkpoint');
  assert.deepEqual(calls, [['ws://x', 'Target.getTargets'], ['close']], 'one call, and the connection is closed');
  // Only web pages: a URL that is not http(s) would reach Chrome's argv on the next launch.
  assert.equal(await pageUrl({ wsUrl: 'ws://x' }, { connect: fakeConnect([{ type: 'page', url: 'about:blank' }]) }), null);
  // An unreachable browser gives null, not an error: reopening still works, just on a blank tab.
  assert.equal(await pageUrl({ wsUrl: 'ws://x' }, { connect: async () => { throw new Error('refused'); } }), null);
});

test('pageUrl: prefers the tab that navigated last (the URL tracker), and gives up on a browser that does not answer', async () => {
  // With several tabs, the first one CDP lists may not be where the checkpoint is; the tracker knows the newest page.
  const neverCalled = async () => { throw new Error('CDP must not be asked when the tracker knows'); };
  const tracked = { wsUrl: 'ws://x', urlTracker: { last: () => 'https://shop.example/2fa' } };
  assert.equal(await pageUrl(tracked, { connect: neverCalled }), 'https://shop.example/2fa');
  // A frozen (SIGSTOPped) browser never answers: reopening must not hang on it.
  const hang = () => new Promise(() => {});
  const t0 = Date.now();
  assert.equal(await pageUrl({ wsUrl: 'ws://x' }, { connect: hang, timeoutMs: 30 }), null);
  assert.ok(Date.now() - t0 < 1000, 'returns after the timeout');
});

test('trackLastUrl: last() gives the newest page while the profile runs', async () => {
  const cdp = fakeCdp();
  const h = trackLastUrl({ wsUrl: 'ws://fake', dataDir: freshDir(), connect: async () => cdp, navDelayMs: 60_000 });
  await h.ready;
  assert.equal(h.last(), null);
  cdp.emit(page('A', 'https://a.com/1'));
  cdp.emit(page('B', 'https://b.com/2'));
  assert.equal(h.last(), 'https://b.com/2', 'known before the delayed write to disk');
  h.stop();
});
