// Run: node --test src/credential/totp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, hotp, parseTotp, totp } from './totp.mjs';

test('HOTP matches the RFC 4226 test vectors (appendix D)', () => {
  const key = Buffer.from('12345678901234567890');
  const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  want.forEach((code, i) => assert.equal(hotp(key, i), code));
});

test('TOTP matches the RFC 6238 test vectors (appendix B), all three algorithms', () => {
  const keys = {
    SHA1: Buffer.from('12345678901234567890'),
    SHA256: Buffer.from('12345678901234567890123456789012'),
    SHA512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const rows = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  for (const [t, s1, s256, s512] of rows) {
    for (const [algorithm, want] of [['SHA1', s1], ['SHA256', s256], ['SHA512', s512]]) {
      const secret = base32Encode(keys[algorithm]);
      assert.equal(totp({ secret, digits: 8, period: 30, algorithm }, t * 1000).code, want, `${algorithm} t=${t}`);
    }
  }
});

test('base32: accepts lowercase, spaces, dashes and padding; rejects odd characters', () => {
  assert.deepEqual(base32Decode('jbsw y3dp-ehpk 3pxp===='), base32Decode('JBSWY3DPEHPK3PXP'));
  assert.throws(() => base32Decode('JBSW1'), /not base32/);
});

test('parseTotp: bare secret and otpauth URI', () => {
  assert.deepEqual(parseTotp('jbsw y3dp ehpk 3pxp'), { secret: 'JBSWY3DPEHPK3PXP', digits: 6, period: 30, algorithm: 'SHA1' });
  const u = parseTotp('otpauth://totp/Facebook:an%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=Facebook&digits=8&period=60&algorithm=SHA256');
  assert.deepEqual(u, { secret: 'JBSWY3DPEHPK3PXP', digits: 8, period: 60, algorithm: 'SHA256' });
  assert.throws(() => parseTotp('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1'), /Only otpauth:\/\/totp/);
  assert.throws(() => parseTotp('JBSWY3DP'), /too short/);
});

test('totp: counter and remaining', () => {
  const r = totp('JBSWY3DPEHPK3PXP', 61_000);
  assert.equal(r.counter, 2);
  assert.equal(r.remaining, 29);
  assert.match(r.code, /^\d{6}$/);
});
