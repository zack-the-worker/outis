// Run: node --test src/credential/vault.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createVault, fileKeyAt, isValidFieldName, normalizeOrigin, originAllowed, parseKek } from './vault.mjs';
import { createCredState } from './credstate.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

// Real scrypt (N=2^17) takes ~300 ms each time; tests lower it for speed, the formula is unchanged.
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const dir = () => mkdtempSync(join(tmpdir(), 'sb-vault-'));
const mk = (root = dir(), o = {}) => createVault(root, { scrypt: FAST, ...o });
const SECRET_PW = 'fb-password-very-secret-9871';
const TOTP = 'JBSWY3DPEHPK3PXPJBSWY3DP';

test('origin: a bare domain allows only https + subdomains with a boundary; a full origin matches exactly', () => {
  assert.equal(normalizeOrigin('Facebook.com'), 'facebook.com');
  assert.equal(normalizeOrigin('*.facebook.com'), 'facebook.com');
  assert.equal(normalizeOrigin('http://127.0.0.1:4321'), 'http://127.0.0.1:4321');
  assert.equal(normalizeOrigin('http://127.0.0.1:4321/login'), null);
  assert.equal(normalizeOrigin('localhost'), null);
  const o = ['facebook.com', 'http://127.0.0.1:4321'];
  assert.ok(originAllowed(o, 'https://www.facebook.com/login'));
  assert.ok(originAllowed(o, 'https://m.facebook.com/'));
  assert.ok(!originAllowed(o, 'http://www.facebook.com/'), 'http is not allowed for a bare domain');
  assert.ok(!originAllowed(o, 'https://facebook.com.evil.com/'));
  assert.ok(!originAllowed(o, 'https://notfacebook.com/'));
  assert.ok(originAllowed(o, 'http://127.0.0.1:4321/login'));
  assert.ok(!originAllowed(o, 'http://127.0.0.1:4322/'));
  assert.ok(!originAllowed(o, 'about:blank'));
});

test('no vault yet: init with os, secret values are not in the clear on disk, file mode 600', () => {
  const root = dir();
  const v = mk(root);
  assert.equal(v.status().state, 'uninitialized');
  assert.throws(() => v.init({}), (e) => e.code === 'no_key_source');
  const osKek = randomBytes(32);
  v.init({ osKek });
  v.create({ id: 'facebook-1', service: 'facebook', username: 'an@example.com', password: SECRET_PW, totp: TOTP });
  const raw = readFileSync(v.file, 'utf8');
  for (const s of [SECRET_PW, 'an@example.com', TOTP]) assert.ok(!raw.includes(s), `${s} leaked on disk`);
  if (POSIX_MODES) assert.equal(statSync(v.file).mode & 0o777, 0o600);
  assert.equal(v.status().mode, 'convenient');
  // The list never has a password or TOTP secret.
  const list = JSON.stringify(v.list());
  assert.ok(!list.includes(SECRET_PW) && !list.includes(TOTP));
  assert.equal(v.list()[0].origins[0], 'facebook.com', 'a well-known service gets its domain filled in automatically');
});

test('reopen with the right os key; a different key does not work', () => {
  const root = dir();
  const osKek = randomBytes(32);
  mk(root).init({ osKek });
  const v2 = mk(root);
  assert.equal(v2.status().state, 'locked');
  assert.throws(() => v2.unlock({ osKek: randomBytes(32) }), (e) => e.code === 'unlock_failed');
  v2.unlock({ osKek });
  assert.equal(v2.status().state, 'unlocked');
});

test('editing origins on disk makes the record undecryptable, it does not silently allow typing into a foreign domain', () => {
  const root = dir();
  const osKek = randomBytes(32);
  const v = mk(root);
  v.init({ osKek });
  v.create({ id: 'fb', service: 'facebook', username: 'u', password: SECRET_PW });
  const doc = JSON.parse(readFileSync(v.file, 'utf8'));
  doc.records.fb.origins = ['evil.com'];
  writeFileSync(v.file, JSON.stringify(doc));
  const v2 = mk(root);
  v2.unlock({ osKek });
  assert.equal(v2.get('fb').broken, true);
  assert.throws(() => v2.secret('fb', 'password'), (e) => e.code === 'broken');
});

test('vault password: unlocks, changing needs the old password, high-security mode removes the os layer', () => {
  const root = dir();
  const osKek = randomBytes(32);
  const v = mk(root);
  v.init({ osKek });
  v.setPassword({ password: 'first-1234567' });
  assert.throws(() => v.setPassword({ password: 'new-1234567', current: 'wrong-wrong' }), (e) => e.code === 'unlock_failed');
  v.setPassword({ password: 'new-1234567', current: 'first-1234567' });
  v.setMode('secure', { password: 'new-1234567' });
  assert.deepEqual(v.status().wraps, ['password']);
  const v2 = mk(root);
  assert.throws(() => v2.unlock({ osKek }), (e) => e.code === 'unlock_failed', 'with the os layer removed the os key is useless');
  assert.throws(() => v2.unlock({ password: 'wrong-wrong-wrong' }), /Wrong vault password/);
  v2.unlock({ password: 'new-1234567' });
  assert.equal(v2.status().unlockedBy, 'password');
  assert.throws(() => v2.removePassword({ current: 'new-1234567' }), (e) => e.code === 'would_lock_out');
  v2.setMode('convenient', { osKek });
  assert.deepEqual(v2.status().wraps, ['os', 'password']);
});

test('autoUnlock: no vault but an os key creates one right away; with no key it leaves things as they are', () => {
  const root = dir();
  assert.equal(mk(root).autoUnlock({}).state, 'uninitialized');
  const osKek = randomBytes(32);
  assert.equal(mk(root).autoUnlock({ osKek }).state, 'unlocked');
  assert.equal(mk(root).autoUnlock({ osKek }).state, 'unlocked');
  assert.equal(parseKek(osKek.toString('hex')).equals(osKek), true);
  assert.equal(parseKek('short'), null);
});

test('update: empty keeps as is, null deletes; deleting an assigned credential is blocked with the profile names', () => {
  let users = [];
  const v = mk(dir(), { usersOf: () => users });
  v.init({ osKek: randomBytes(32) });
  v.create({ id: 'g1', service: 'google', username: 'u@gmail.com', password: 'p1-abcdef', totp: TOTP });
  v.update('g1', { password: '', label: 'Main' });
  assert.equal(v.secret('g1', 'password'), 'p1-abcdef');
  v.update('g1', { totp: null });
  assert.equal(v.get('g1').hasTotp, false);
  users = ['p1', 'p2'];
  assert.throws(() => v.remove('g1'), (e) => e.code === 'in_use' && e.details.usedBy.length === 2);
  assert.throws(() => v.update('g1', { service: 'gmail' }), (e) => e.code === 'in_use');
});

test('totpNow returns the code of the stored secret', () => {
  let t = 61_000;
  const v = mk(dir(), { now: () => t });
  v.init({ osKek: randomBytes(32) });
  v.create({ id: 'x1', service: 'x', username: 'u', password: 'p-abcdefgh', totp: `otpauth://totp/X:u?secret=${TOTP}` });
  const a = v.totpNow('x1');
  assert.match(a.code, /^\d{6}$/);
  assert.equal(a.remaining, 29);
});

test('export/import: move to another vault by passphrase, a duplicate name is skipped unless replace', () => {
  const a = mk();
  a.init({ osKek: randomBytes(32) });
  a.create({ id: 'fb-1', service: 'facebook', username: 'a@x.com', password: SECRET_PW, totp: TOTP, note: 'a note' });
  const bundle = a.exportBundle('passphrase-long');
  assert.ok(!JSON.stringify(bundle).includes(SECRET_PW));
  const b = mk();
  b.init({ password: 'vault-b-1234567' });
  assert.throws(() => b.importBundle(bundle, 'wrong-passphrase'), (e) => e.code === 'unlock_failed');
  assert.deepEqual(b.importBundle(bundle, 'passphrase-long'), { added: ['fb-1'], replaced: [], skipped: [] });
  assert.equal(b.secret('fb-1', 'password'), SECRET_PW);
  assert.equal(b.get('fb-1').note, 'a note');
  assert.deepEqual(b.importBundle(bundle, 'passphrase-long').skipped, ['fb-1']);
  assert.deepEqual(b.importBundle(bundle, 'passphrase-long', { replace: true }).replaced, ['fb-1']);
});

test('high-security mode locks itself after N minutes without use', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const v = mk();
  v.init({ password: 'first-1234567' });
  v.setAutoLock(1);
  assert.equal(v.status().state, 'unlocked');
  t.mock.timers.tick(59_000);
  v.list(); // using the vault restarts the count
  t.mock.timers.tick(59_000);
  assert.equal(v.status().state, 'unlocked');
  t.mock.timers.tick(2_000);
  assert.equal(v.status().state, 'locked');
});

test('no vault password, no os/env: the vault uses a file key and reopens itself when the server starts', () => {
  const root = dir();
  const fk = fileKeyAt(join(root, '.vault-key'));
  const v = mk(root, { fileKey: fk });
  v.init({});
  assert.deepEqual(v.status().wraps, ['file']);
  assert.equal(v.status().mode, 'convenient');
  assert.equal(v.status().hasPassword, false);
  if (POSIX_MODES) assert.equal(statSync(fk.path).mode & 0o777, 0o600);
  v.create({ id: 'fb', service: 'facebook', username: 'u', password: SECRET_PW });
  const v2 = mk(root, { fileKey: fk });
  assert.equal(v2.status().state, 'locked');
  assert.equal(v2.autoUnlock({}).state, 'unlocked');
  assert.equal(v2.status().unlockedBy, 'file');
  assert.equal(v2.secret('fb', 'password'), SECRET_PW);
  // With no vault yet it does not create one with a file key: the user chooses whether to set a password.
  const r3 = dir();
  assert.equal(mk(r3, { fileKey: fileKeyAt(join(r3, '.vault-key')) }).autoUnlock({}).state, 'uninitialized');
  // With a password and no os/env there is only the password layer, no file key is added automatically.
  const r4 = dir();
  const v4 = mk(r4, { fileKey: fileKeyAt(join(r4, '.vault-key')) });
  v4.init({ password: 'first-1234567' });
  assert.deepEqual(v4.status().wraps, ['password']);
  assert.equal(existsSync(join(r4, '.vault-key')), false);
});

test('turning off the vault password in high-security mode: switches to an automatic key instead of refusing', () => {
  const root = dir();
  const fk = fileKeyAt(join(root, '.vault-key'));
  const v = mk(root, { fileKey: fk });
  v.init({ password: 'first-1234567' });
  assert.equal(v.status().mode, 'secure');
  assert.throws(() => v.removePassword({ current: 'wrong-wrong' }), (e) => e.code === 'unlock_failed');
  v.removePassword({ current: 'first-1234567' });
  assert.deepEqual(v.status().wraps, ['file']);
  assert.equal(v.status().mode, 'convenient');
  // With an os key use os, do not touch the file.
  const r2 = dir();
  const osKek = randomBytes(32);
  const v2 = mk(r2, { fileKey: fileKeyAt(join(r2, '.vault-key')) });
  v2.init({ password: 'first-1234567' });
  v2.removePassword({ current: 'first-1234567', osKek });
  assert.deepEqual(v2.status().wraps, ['os']);
  assert.equal(existsSync(join(r2, '.vault-key')), false);
  // Turning high security back on removes the file layer and deletes the key file too.
  v.setMode('secure', { password: 'new-1234567' });
  assert.deepEqual(v.status().wraps, ['password']);
  assert.equal(existsSync(fk.path), false);
  // Vault locked, no password: opens with the automatic key; with a password it must be typed.
  v.setMode('convenient');
  v.lock();
  assert.throws(() => v.unlock({}), /Enter the vault password/, 'with a password set, unlock without one is refused');
  v.unlock({ password: 'new-1234567' });
  v.removePassword({ current: 'new-1234567' });
  v.lock();
  assert.equal(v.unlock({}).state, 'unlocked');
});

test('arbitrary fields: API key/value, secret fields do not leak into the list or onto disk, editing keeps the old value', () => {
  const root = dir();
  const v = mk(root);
  v.init({ osKek: randomBytes(32) });
  const KEY = 'sk-live-0123456789abcdef';
  v.create({
    id: 'openai-1',
    service: 'openai',
    origins: ['api.openai.com'],
    fields: [
      { name: 'api_key', value: KEY },
      { name: 'org_id', value: 'org-abc', secret: false },
    ],
  });
  const c = v.get('openai-1');
  assert.equal(c.username, '');
  assert.deepEqual(c.fields, [
    { name: 'api_key', secret: true, hasValue: true },
    { name: 'org_id', secret: false, value: 'org-abc' },
  ]);
  assert.ok(!JSON.stringify(v.list()).includes(KEY));
  assert.ok(!readFileSync(v.file, 'utf8').includes(KEY));
  assert.deepEqual(v.fieldOf('openai-1', 'api_key'), { value: KEY, secret: true });
  assert.deepEqual(v.fieldOf('openai-1', 'org_id'), { value: 'org-abc', secret: false });
  assert.throws(() => v.secret('openai-1', 'missing'), (e) => e.code === 'no_field' && /api_key, org_id/.test(e.message));
  // Sending a secret field back with an empty value = keep as is; dropping it from the array = delete.
  v.update('openai-1', { fields: [{ name: 'api_key', value: '' }, { name: 'project', value: 'p1', secret: false }] });
  assert.equal(v.secret('openai-1', 'api_key'), KEY);
  assert.deepEqual(v.get('openai-1').fields.map((f) => f.name), ['api_key', 'project']);
  v.update('openai-1', { note: 'edit note only' });
  assert.equal(v.get('openai-1').fields.length, 2, 'not sending fields keeps them as they are');
  // Naming rules.
  for (const bad of ['password', 'Username', '1abc', 'a.b', 'có dấu', '']) assert.equal(isValidFieldName(bad), false, bad); // lang-exempt: diacritics in a field name must be rejected
  assert.ok(isValidFieldName('API_KEY') && isValidFieldName('client-secret'));
  assert.throws(() => v.update('openai-1', { fields: [{ name: 'a', value: '1' }, { name: 'A', value: '2' }] }), /Duplicate field name/);
  assert.throws(() => v.create({ id: 'empty', service: 'x', fields: [{ name: 'k', value: '' }] }), /At least one value is required/);
  // Only a TOTP is also a valid credential.
  v.create({ id: 'only-2fa', service: 'x', totp: TOTP });
  // Export/import carry the arbitrary fields along.
  const b = mk();
  b.init({ osKek: randomBytes(32) });
  b.importBundle(v.exportBundle('passphrase-long'), 'passphrase-long');
  assert.equal(b.secret('openai-1', 'api_key'), KEY);
  assert.equal(b.fieldOf('openai-1', 'project').secret, false);
});

test('credstate: state per assignment, an account flag blocks every profile, daily cap, lock per credential', async () => {
  let t = Date.parse('2026-12-05T10:00:00Z');
  const s = createCredState(dir(), { now: () => t, maxPerDay: 2 });
  s.report('p1', 'fb-1', 'checkpoint');
  // A checkpoint on p1 does not block p2.
  const rel = await s.begin('p2', 'fb-1');
  rel();
  await assert.rejects(s.begin('p1', 'fb-1'), (e) => e.code === 'needs_human');
  s.clearBinding('p1', 'fb-1');
  (await s.begin('p1', 'fb-1'))();
  // A wrong password on p2 blocks p1 too.
  s.report('p2', 'fb-1', 'wrong_password');
  await assert.rejects(s.begin('p1', 'fb-1'), (e) => e.code === 'paused');
  s.clearFlag('fb-1');
  assert.equal(s.binding('p2', 'fb-1').status, 'logged_out');
  // Cap of 2 per day for each assignment: p2 has already used 1.
  (await s.begin('p2', 'fb-1'))();
  await assert.rejects(s.begin('p2', 'fb-1'), (e) => e.code === 'cap');
  t += 86_400_000;
  (await s.begin('p2', 'fb-1'))();
  // Lock: p1 must wait for p2 to release.
  const order = [];
  const r2 = await s.begin('p2', 'g-1');
  const p1 = s.begin('p1', 'g-1').then((r) => (order.push('p1'), r));
  await new Promise((r) => setTimeout(r, 20));
  order.push('p2-done');
  r2();
  (await p1)();
  assert.deepEqual(order, ['p2-done', 'p1']);
  assert.deepEqual(s.summary('fb-1', ['p1', 'p2']).counts, { logged_out: 2 });
});
