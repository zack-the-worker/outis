// Tests for the shared proxy store. No network, no Chrome: only files and URL parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProxyError, createProxyStore, isValidProxyId, parseProxyUrl, redact } from './proxies.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

const tempRoot = () => mkdtempSync(join(tmpdir(), 'sb-proxies-'));

test('parseProxyUrl: accepts the right shapes, rejects incomplete ones', () => {
  assert.deepEqual(parseProxyUrl('socks5://u:p@1.2.3.4:1080'), {
    scheme: 'socks5', host: '1.2.3.4', port: 1080, user: 'u', password: 'p',
  });
  assert.deepEqual(parseProxyUrl('http://proxy.test:8080'), {
    scheme: 'http', host: 'proxy.test', port: 8080, user: '', password: '',
  });
  assert.equal(parseProxyUrl('socks5h://a:b@h:1')?.scheme, 'socks5h');
  // The port is REQUIRED: accepting a missing port only fails when the route is opened, by which time the user
  // has left the form and does not know what they left out.
  assert.equal(parseProxyUrl('socks5://1.2.3.4'), null, 'missing port');
  assert.equal(parseProxyUrl('ftp://1.2.3.4:21'), null, 'unsupported scheme');
  assert.equal(parseProxyUrl('socks5://1.2.3.4:99999'), null, 'port out of range');
  assert.equal(parseProxyUrl('socks5://has space:1080'), null);
  assert.equal(parseProxyUrl(''), null);
  assert.equal(parseProxyUrl(null), null);
});

test('parseProxyUrl decodes encoded characters in the password', () => {
  // Proxy passwords often contain `@`, `:`, `/`, which must be encoded in a URL. Without decoding here,
  // reassembling the URL for the forwarder would encode them twice and the password would be wrong.
  const p = parseProxyUrl('socks5://user%40co:p%3Ass%2Fword@h.test:1080');
  assert.equal(p.user, 'user@co');
  assert.equal(p.password, 'p:ss/word');
});

test('redact never lets the password through', () => {
  assert.equal(redact(parseProxyUrl('socks5://u:secret@1.2.3.4:1080')), 'socks5://u:***@1.2.3.4:1080');
  assert.equal(redact(parseProxyUrl('http://1.2.3.4:8080')), 'http://1.2.3.4:8080');
  assert.doesNotMatch(redact(parseProxyUrl('socks5://u:secret@h:1')), /secret/);
});

test('isValidProxyId follows the same naming rule as profiles', () => {
  for (const ok of ['vn-1', 'proxy.us', 'Nhật_2', 'a']) assert.ok(isValidProxyId(ok), ok); // lang-exempt: non-ASCII letters are valid in names
  for (const bad of ['', '-lead', 'a/b', '..', 'a..b', 'x'.repeat(65), null]) assert.ok(!isValidProxyId(bad), String(bad));
});

test('create/get/list/update/remove, and the password does NOT go out', () => {
  const root = tempRoot();
  try {
    const store = createProxyStore(root);
    const p = store.create({ id: 'vn1', url: 'socks5://u:secret@1.2.3.4:1080', label: 'VN residential', note: 'monthly plan' });
    // This is the most important barrier in the file: the outward shape has no field that holds
    // the password, not even indirectly.
    assert.doesNotMatch(JSON.stringify(p), /secret/);
    assert.equal(p.hasPassword, true);
    assert.deepEqual(
      { id: p.id, scheme: p.scheme, host: p.host, port: p.port, user: p.user, label: p.label, note: p.note, usedBy: p.usedBy },
      { id: 'vn1', scheme: 'socks5', host: '1.2.3.4', port: 1080, user: 'u', label: 'VN residential', note: 'monthly plan', usedBy: [] },
    );
    // But the launcher can still get the real URL to open the route.
    assert.equal(store.urlOf('vn1'), 'socks5://u:secret@1.2.3.4:1080');

    assert.doesNotMatch(JSON.stringify(store.list()), /secret/);
    assert.deepEqual(store.list().map((x) => x.id), ['vn1']);

    const updated = store.update('vn1', { label: 'VN new' });
    assert.equal(updated.label, 'VN new');
    assert.equal(updated.host, '1.2.3.4', 'the URL part is untouched');

    store.remove('vn1');
    assert.deepEqual(store.list(), []);
    assert.throws(() => store.get('vn1'), ProxyError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('changing the URL clears the old test result', () => {
  const root = tempRoot();
  try {
    const store = createProxyStore(root);
    store.create({ id: 'a', url: 'socks5://1.1.1.1:1080' });
    store.recordTest('a', { ok: true, ip: '1.1.1.1', country: 'JP', timezone: 'Asia/Tokyo', ms: 300, error: null });
    assert.equal(store.get('a').lastTest.country, 'JP');
    // Keeping the old result would be lying: the screen would still show "exit IP in Japan" while the proxy
    // now points at a different provider.
    assert.equal(store.update('a', { url: 'socks5://2.2.2.2:1080' }).lastTest, null);
    // Editing the label keeps it, because a label does not change the route.
    store.recordTest('a', { ok: true, ip: '2.2.2.2', country: 'US', timezone: 'America/New_York', ms: 400, error: null });
    assert.equal(store.update('a', { label: 'x' }).lastTest.country, 'US');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a proxy that is still used by profiles cannot be deleted', () => {
  const root = tempRoot();
  try {
    let inUse = ['p4', 'px'];
    const store = createProxyStore(root, { usersOf: (id) => (id === 'a' ? inUse : []) });
    store.create({ id: 'a', url: 'socks5://1.1.1.1:1080' });
    assert.deepEqual(store.get('a').usedBy, ['p4', 'px']);
    let e;
    try {
      store.remove('a');
    } catch (err) {
      e = err;
    }
    assert.ok(e instanceof ProxyError);
    assert.equal(e.code, 'proxy_in_use', 'the API needs this code to return 409 instead of 400');
    assert.match(e.message, /p4, px/, 'must name which profiles, not just say "in use"');
    inUse = [];
    assert.doesNotThrow(() => store.remove('a'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a duplicate name is rejected, and a bad URL is rejected before the file is written', () => {
  const root = tempRoot();
  try {
    const store = createProxyStore(root);
    store.create({ id: 'a', url: 'socks5://1.1.1.1:1080' });
    assert.throws(() => store.create({ id: 'a', url: 'socks5://2.2.2.2:1080' }), /already exists/);
    assert.throws(() => store.create({ id: 'b', url: 'not-a-url' }), /The proxy URL must look like/);
    assert.throws(() => store.create({ id: 'a/b', url: 'socks5://1.1.1.1:1080' }), /Invalid proxy name/);
    assert.deepEqual(store.list().map((x) => x.id), ['a'], 'nothing extra was written');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('proxies.json is readable only by its owner', () => {
  const root = tempRoot();
  try {
    const store = createProxyStore(root);
    store.create({ id: 'a', url: 'socks5://u:secret@1.1.1.1:1080' });
    // This file holds the password in plain text, just like profiles.json. 600, not 644.
    if (POSIX_MODES) assert.equal(statSync(store.file).mode & 0o777, 0o600);
    assert.match(readFileSync(store.file, 'utf8'), /secret/, 'the password is on disk');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
