// TOTP (RFC 6238) on top of HOTP (RFC 4226), using only node:crypto.
//
// No library added: the math is only HMAC + 31-bit truncation, and whether it is right can be checked against the RFC's own
// test vectors (totp.test.mjs). Base32 is hand-written because Node has none built in.

import { createHmac } from 'node:crypto';

export class TotpError extends Error {}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Base32 (RFC 4648) -> Buffer. Accepts lowercase, spaces, dashes and `=` padding: a secret pasted
 * from a 2FA setup page is often grouped in blocks of 4 characters ("JBSW Y3DP EHPK 3PXP").
 */
export function base32Decode(input) {
  const s = String(input).toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!s) throw new TotpError('Secret is empty');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new TotpError(`Secret has a character that is not base32: "${ch}"`);
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

const ALGOS = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };

/** HOTP: the `counter`-th code of key `key` (Buffer). */
export function hotp(key, counter, { digits = 6, algorithm = 'SHA1' } = {}) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(ALGOS[algorithm] ?? 'sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * Normalise the TOTP config from whatever the user pasted: a bare base32 secret, or an `otpauth://` URI
 * (what is inside a QR code). Returns `{ secret, digits, period, algorithm }`, the secret upper-cased with spaces removed.
 */
export function parseTotp(input) {
  if (input && typeof input === 'object') {
    return checkTotp({ secret: input.secret, digits: input.digits, period: input.period, algorithm: input.algorithm });
  }
  const raw = String(input ?? '').trim();
  if (/^otpauth:/i.test(raw)) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      throw new TotpError('Invalid otpauth URI');
    }
    if (u.host.toLowerCase() !== 'totp') throw new TotpError('Only otpauth://totp/… is supported (HOTP counts by use, not suitable for automatic login)');
    const q = u.searchParams;
    return checkTotp({
      secret: q.get('secret'),
      digits: q.get('digits') ?? undefined,
      period: q.get('period') ?? undefined,
      algorithm: q.get('algorithm') ?? undefined,
    });
  }
  return checkTotp({ secret: raw });
}

function checkTotp({ secret, digits = 6, period = 30, algorithm = 'SHA1' }) {
  const s = String(secret ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  const key = base32Decode(s); // throws if wrong
  // Shorter than 80 bits is a truncated secret (pasted incompletely), not a real one: RFC 4226 requires at least 128.
  if (key.length < 10) throw new TotpError('Secret is too short (under 16 base32 characters) — it may have been pasted incompletely');
  const d = Number(digits);
  const p = Number(period);
  const a = String(algorithm).toUpperCase();
  if (![6, 7, 8].includes(d)) throw new TotpError('digits must be 6, 7 or 8');
  if (!(Number.isInteger(p) && p >= 15 && p <= 120)) throw new TotpError('period must be between 15 and 120 seconds');
  if (!ALGOS[a]) throw new TotpError('algorithm must be SHA1, SHA256 or SHA512');
  return { secret: s, digits: d, period: p, algorithm: a };
}

/**
 * The TOTP code at time `now` (ms). Also returns `counter` (to tell whether two reads fall in the same window)
 * and `remaining` (seconds left in this window).
 */
export function totp(conf, now = Date.now()) {
  const c = parseTotp(conf);
  const t = Math.floor(now / 1000);
  const counter = Math.floor(t / c.period);
  return {
    code: hotp(base32Decode(c.secret), counter, c),
    counter,
    remaining: c.period - (t % c.period),
    period: c.period,
    digits: c.digits,
  };
}
