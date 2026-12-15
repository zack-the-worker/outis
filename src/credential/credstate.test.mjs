// Run: node --test src/credential/credstate.test.mjs
// Login state per assignment (profile × credential). The main flow is already in vault.test.mjs;
// this file covers the remaining branches — each one matches a way a real account can get locked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ACCOUNT_FLAGS, CredStateError, NEEDS_HUMAN, STATUSES, createCredState } from './credstate.mjs';
// Unix file modes; Windows has none (mode reads 0o666) and relies on the ACL of the user's profile folder instead.
const POSIX_MODES = process.platform !== 'win32';

const dir = () => mkdtempSync(join(tmpdir(), 'sb-credstate-'));
const T0 = Date.parse('2026-12-05T10:00:00Z');

test('with no file every assignment is logged_out, there is no flag, and nothing is written to disk', () => {
  const root = dir();
  const s = createCredState(root);
  assert.deepEqual(s.binding('p1', 'fb-1'), { status: 'logged_out' });
  assert.equal(s.flagOf('fb-1'), null);
  assert.deepEqual(s.ofCredential('fb-1'), []);
  assert.equal(existsSync(s.file), false, 'reading must not create the file');
});

test('the status groups are subsets of STATUSES', () => {
  for (const x of [...NEEDS_HUMAN, ...ACCOUNT_FLAGS]) assert.ok(STATUSES.includes(x), x);
});

test('report: an unknown status is rejected with code "invalid"', () => {
  const s = createCredState(dir());
  assert.throws(
    () => s.report('p1', 'fb-1', 'ok'),
    (e) => e instanceof CredStateError && e.code === 'invalid',
  );
});

test('report: records the time, lastLoginAt only when logged_in, errors cut to 300 characters', () => {
  let t = T0;
  const s = createCredState(dir(), { now: () => t });
  const a = s.report('p1', 'fb-1', 'logged_in');
  assert.equal(a.at, '2026-12-05T10:00:00.000Z');
  assert.equal(a.lastLoginAt, a.at);
  assert.equal(a.error, null);
  t += 60_000;
  const b = s.report('p1', 'fb-1', 'failed', { error: 'x'.repeat(1000) });
  assert.equal(b.error.length, 300, 'a long error (which may contain page HTML) does not bloat the file');
  assert.equal(b.lastLoginAt, a.at, 'the most recent successful login is kept');
});

test('the state file is written with mode 600 and is valid JSON', () => {
  const s = createCredState(dir());
  s.report('p1', 'fb-1', 'logged_in');
  if (POSIX_MODES) assert.equal(statSync(s.file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(s.file, 'utf8')).bindings['p1|fb-1'].status, 'logged_in');
  assert.equal(existsSync(`${s.file}.tmp`), false);
});

test('ofCredential does not mix up credentials whose names are suffixes of each other, and keeps a profile containing "|"', () => {
  const s = createCredState(dir());
  s.report('p1', 'fb-1', 'logged_in');
  s.report('p2', 'x-fb-1', 'logged_in');
  s.report('a|b', 'fb-1', 'checkpoint');
  const rows = s.ofCredential('fb-1').map((r) => [r.profile, r.status]).sort();
  // "p2|x-fb-1" ends with "-fb-1", not "|fb-1", so it must not get mixed in.
  assert.deepEqual(rows, [['a|b', 'checkpoint'], ['p1', 'logged_in']]);
});

test('summary counts by status, a profile with no assignment counts as logged_out', () => {
  const s = createCredState(dir());
  s.report('p1', 'fb-1', 'logged_in');
  s.report('p2', 'fb-1', 'disabled');
  const sum = s.summary('fb-1', ['p1', 'p2', 'p3']);
  assert.deepEqual(sum.counts, { logged_in: 1, disabled: 1, logged_out: 1 });
  assert.equal(sum.flag.flag, 'disabled');
  assert.equal(sum.flag.profile, 'p2');
  assert.deepEqual(sum.bindings.map((b) => b.profile), ['p1', 'p2', 'p3']);
});

test('the "disabled" flag also blocks every profile, and the error states the right reason', async () => {
  const s = createCredState(dir());
  s.report('p2', 'fb-1', 'disabled');
  await assert.rejects(s.begin('p1', 'fb-1'), (e) => e.code === 'paused' && /account is disabled/.test(e.message));
});

test('clearFlag returns to logged_out only the assignments carrying an account flag, others stay as they are', () => {
  const s = createCredState(dir());
  s.report('p1', 'fb-1', 'checkpoint');
  s.report('p2', 'fb-1', 'wrong_password');
  s.report('p3', 'g-1', 'wrong_password');
  s.clearFlag('fb-1');
  assert.equal(s.binding('p1', 'fb-1').status, 'checkpoint', 'a checkpoint belongs to the profile, not the account');
  assert.equal(s.binding('p2', 'fb-1').status, 'logged_out');
  assert.equal(s.flagOf('fb-1'), null);
  assert.equal(s.flagOf('g-1').flag, 'wrong_password', 'another credential does not lose its flag');
});

test('clearBinding resets the daily count; a nonexistent assignment is not created', async () => {
  const s = createCredState(dir(), { now: () => T0, maxPerDay: 1 });
  (await s.begin('p1', 'fb-1'))();
  await assert.rejects(s.begin('p1', 'fb-1'), (e) => e.code === 'cap');
  s.clearBinding('p1', 'fb-1');
  (await s.begin('p1', 'fb-1'))();
  s.clearBinding('p9', 'fb-1');
  assert.equal(s.ofCredential('fb-1').some((r) => r.profile === 'p9'), false);
});

test('forget: one assignment, or every assignment of a profile — does not touch a profile whose name is a prefix', () => {
  const s = createCredState(dir());
  s.report('p1', 'fb-1', 'logged_in');
  s.report('p1', 'g-1', 'logged_in');
  s.report('p10', 'fb-1', 'logged_in');
  s.forget('p1', 'g-1');
  assert.equal(s.binding('p1', 'g-1').status, 'logged_out');
  assert.equal(s.binding('p1', 'fb-1').status, 'logged_in');
  s.forget('p1');
  assert.equal(s.binding('p1', 'fb-1').status, 'logged_out');
  assert.equal(s.binding('p10', 'fb-1').status, 'logged_in', 'deleting p1 must not delete p10');
});

test('the default maxPerDay is read from OUTIS_LOGIN_MAX_PER_DAY', () => {
  const prev = process.env.OUTIS_LOGIN_MAX_PER_DAY;
  try {
    process.env.OUTIS_LOGIN_MAX_PER_DAY = '5';
    assert.equal(createCredState(dir()).maxPerDay, 5);
    delete process.env.OUTIS_LOGIN_MAX_PER_DAY;
    assert.equal(createCredState(dir()).maxPerDay, 2);
  } finally {
    if (prev === undefined) delete process.env.OUTIS_LOGIN_MAX_PER_DAY;
    else process.env.OUTIS_LOGIN_MAX_PER_DAY = prev;
  }
});

test('begin asks again once it is our turn: if the profile ahead detects a wrong password, the waiting profile is stopped', async () => {
  // This is why there is a per-credential lock: without the second check, the second profile would go on typing the stale
  // password right after the first was just reported wrong — one more wrong attempt counted against the account.
  const s = createCredState(dir(), { now: () => T0 });
  const r1 = await s.begin('p1', 'fb-1');
  const waiting = s.begin('p2', 'fb-1');
  s.report('p1', 'fb-1', 'wrong_password');
  r1();
  await assert.rejects(waiting, (e) => e.code === 'paused');
  // The lock was released cleanly: once the flag is cleared, logging in works again at once, no hang.
  s.clearFlag('fb-1');
  (await s.begin('p2', 'fb-1'))();
});

test('begin on two different credentials do not wait for each other', async () => {
  const s = createCredState(dir());
  const r1 = await s.begin('p1', 'fb-1');
  const r2 = await Promise.race([
    s.begin('p1', 'g-1'),
    new Promise((_, rej) => setTimeout(() => rej(new Error('blocked by the lock of another credential')), 200)),
  ]);
  r1();
  r2();
});
