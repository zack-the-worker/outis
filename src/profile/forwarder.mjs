// The proxy path of a profile: the Rust SOCKS5 forwarder process and its routes, proxy stats, testing a proxy,
// and the exit IP's country turned into a timezone and locale.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { createInterface } from 'node:readline';
import { exeName } from '../shared/platform.mjs';
import { ROOT } from './config.mjs';
import { readRecords } from './adopt.mjs';

// The forwarder (Rust) runs as one single process for every profile of this Node process; see forwarder/src/main.rs.
export let fwd;
export function forwarder() {
  if (fwd) return fwd;
  const bin = process.env.FORWARDER_BIN ?? join(ROOT, 'forwarder', 'target', 'release', exeName('forwarder', process.platform));
  if (!existsSync(bin)) {
    throw new Error('The forwarder is not built: run `cargo build --release` in the forwarder directory');
  }
  // windowsHide: the forwarder is a console program; without it Windows opens a console window for it.
  const proc = spawn(bin, [], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const waiting = [];
  createInterface({ input: proc.stdout }).on('line', (line) => waiting.shift()?.(line));
  proc.once('exit', () => {
    for (const w of waiting.splice(0)) w('err - forwarder has exited');
    if (fwd?.proc === proc) fwd = undefined;
  });
  const ask = (cmd) =>
    new Promise((res, rej) => {
      waiting.push((line) => {
        const [status, , ...rest] = line.split(' ');
        status === 'ok' ? res(rest.join(' ')) : rej(new Error(`forwarder: ${rest.join(' ')}`));
      });
      proc.stdin.write(cmd + '\n');
    });
  return (fwd = { proc, ask, routes: new Set() });
}

// When no profile uses a proxy any more, close stdin; the forwarder exits on its own and does not hold up Node's event loop.
export function stopForwarderIfIdle() {
  if (fwd && fwd.routes.size === 0) {
    fwd.proc.stdin.end();
    fwd = undefined;
  }
}

export async function openRoute(name, proxy) {
  if (/\s/.test(proxy)) throw new Error('The proxy URL must not contain whitespace');
  const f = forwarder();
  let port;
  try {
    port = Number(await f.ask(`add ${name} ${proxy}`));
  } catch (e) {
    // The forwarder was just started for this route alone and the route failed (bad URL, unknown scheme): if we
    // do not stop it, it runs forever serving nobody and keeps the Node process from exiting.
    stopForwarderIfIdle();
    throw e;
  }
  f.routes.add(name);
  return port;
}

export function closeRoute(name) {
  if (!fwd?.routes.delete(name)) return;
  fwd.ask(`del ${name}`).catch(() => {});
  stopForwarderIfIdle();
}

// Proxy route numbers for a running profile: how many opened, how many failed, and what the
// upstream said on the most recent failure. null when the profile does not go through a proxy
// or the forwarder has exited. Never throws: this is only information for display, and
// if it breaks it must not drag the whole GET /profiles call down with it.
export async function proxyStats(name) {
  if (!fwd?.routes.has(name)) return null;
  try {
    // The UI asks every two seconds; if the forwarder hangs, GET /profiles must still
    // answer, so give up after 2 seconds. Giving up does not skew the reply queue:
    // the waiter is still there and still receives its own line when that line arrives.
    const answer = await Promise.race([
      fwd.ask(`stat ${name}`),
      new Promise((r) => setTimeout(() => r(null), 2000).unref?.()),
    ]);
    return answer == null ? null : JSON.parse(answer);
  } catch {
    return null;
  }
}

/**
 * Open a TCP connection to `host:dstPort` THROUGH the forwarder's internal SOCKS5 port `port`.
 *
 * Exported because the workflow `http` op must take this path too: calling an API with the machine's real IP while
 * the browser goes through another proxy is a clear linking trace: the same
 * working session with two IP sources.
 *
 * No auth, because this port is opened by the forwarder on 127.0.0.1 for this Node process alone;
 * the real user/pass sit on the forwarder -> upstream leg.
 */
export const socksConnect = (port, host, dstPort) =>
  new Promise((res, rej) => {
    const s = netConnect(port, '127.0.0.1');
    s.once('error', rej);
    s.setTimeout(20000, () => s.destroy(new Error('proxy did not answer')));
    const h = Buffer.from(host);
    s.write(
      Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0, 3, h.length]), h, Buffer.from([dstPort >> 8, dstPort & 255])]),
    );
    let buf = Buffer.alloc(0);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 12) return;
      s.off('data', onData);
      buf[3] === 0 ? res(s) : rej(new Error(`proxy could not reach ${host}, SOCKS code ${buf[3]}`));
    };
    s.on('data', onData);
  });

// Ask the proxy's exit IP so the timezone/locale can be matched. The request goes through that same proxy so the service only sees the proxy IP.
export const GEO_HOST = 'ipinfo.io';
export async function geoVia(port) {
  const sock = await socksConnect(port, GEO_HOST, 443);
  const tls = tlsConnect({ socket: sock, servername: GEO_HOST });
  const chunks = [];
  await new Promise((res, rej) => {
    tls.on('data', (d) => chunks.push(d));
    tls.once('close', res);
    tls.once('error', rej);
    tls.write(`GET /json HTTP/1.0\r\nHost: ${GEO_HOST}\r\nAccept: application/json\r\n\r\n`);
  });
  const raw = Buffer.concat(chunks).toString();
  const { ip, country, timezone } = JSON.parse(raw.slice(raw.indexOf('\r\n\r\n') + 4));
  if (!timezone) throw new Error(`${GEO_HOST} returned no timezone`);
  return { ip, country, timezone };
}

/**
 * Try a proxy URL WITHOUT opening any profile: build a temporary route, ask for the exit IP, close it again.
 *
 * Never throws: the user clicks "Test" to find out whether the proxy is alive or dead, so "dead" has to
 * be an answer, not a 500 error.
 *
 * The temporary route name must not clash with any profile name: the forwarder numbers routes by id, and a duplicate id
 * overwrites the route of a running profile. The `#` character is not in the set of valid profile name characters.
 */
export let testCount = 0;
export async function testProxy(url, { timeoutMs = 20000 } = {}) {
  const id = `#test-${process.pid}-${++testCount}`;
  const t0 = Date.now();
  let port = null;
  try {
    port = await openRoute(id, url);
    const geo = await Promise.race([
      geoVia(port),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`proxy did not answer within ${timeoutMs}ms`)), timeoutMs).unref?.()),
    ]);
    return { ok: true, ip: geo.ip, country: geo.country ?? null, timezone: geo.timezone, ms: Date.now() - t0, error: null };
  } catch (e) {
    // The forwarder's error text can repeat the URL, and the URL has the password. Cut every `//…@` before
    // letting it go on to the API, the UI and the logs.
    const redacted = String(e.message).replace(/\/\/[^@\s]*@/g, '//***@');
    return { ok: false, ip: null, country: null, timezone: null, ms: Date.now() - t0, error: redacted };
  } finally {
    if (port !== null) closeRoute(id);
  }
}

/**
 * The internal SOCKS5 port of a running profile, or null. So the `http` op goes the same way as the tabs.
 *
 * Read from the session record on disk and not from `live`: `live` holds the PROMISE of the launch, not the
 * profile, and the record on disk is also right for a profile opened by another Node process and then
 * adopted by this one.
 */
export function proxyPortOf(name) {
  try {
    return readRecords().find((r) => r.name === name)?.proxyPort ?? null;
  } catch {
    return null;
  }
}

// The most common language among Chrome users of each country; for a country not listed here it is
// derived from the CLDR data built into Node. For example IN: CLDR returns hi-IN, but Chrome in India
// is mostly en-IN, so this table overrides it.
export const LOCALE_BY_COUNTRY = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', SG: 'en-SG', IN: 'en-IN',
  VN: 'vi-VN', JP: 'ja-JP', KR: 'ko-KR', TW: 'zh-TW', HK: 'zh-HK', TH: 'th-TH', ID: 'id-ID',
  DE: 'de-DE', FR: 'fr-FR', ES: 'es-ES', IT: 'it-IT', NL: 'nl-NL', PL: 'pl-PL', RU: 'ru-RU',
  TR: 'tr-TR', BR: 'pt-BR', MX: 'es-MX',
};
export const localeOf = (country) => {
  if (LOCALE_BY_COUNTRY[country]) return LOCALE_BY_COUNTRY[country];
  try {
    const max = new Intl.Locale(`und-${country}`).maximize();
    return `${max.language}-${max.region}`;
  } catch {
    return 'en-US';
  }
};

// ipinfo names the timezone after a big city nearby, which can disagree with the check sites' database:
// a Vietnamese IP comes out as "Asia/Bangkok" (Thailand). For a country with exactly one timezone we take that country's canonical name,
// because that is exactly the name a real user's Chrome in that country reports. For a country with several timezones we keep ipinfo's,
// since it knows which region the IP is in.
export const timezoneOf = (country, fromIpinfo) => {
  let zones = [];
  try {
    zones = new Intl.Locale(`und-${country}`).getTimeZones() ?? [];
  } catch {}
  if (zones.length === 1) return zones[0];
  if (fromIpinfo && (zones.length === 0 || zones.includes(fromIpinfo))) return fromIpinfo;
  return zones[0] ?? fromIpinfo;
};

/**
 * The timezone and language of THIS MACHINE ITSELF, per the operating system settings.
 *
 * Used for `'auto'` when the profile has no proxy. `'auto'` means "match the IP the website
 * sees"; with no proxy that IP is the machine's own, so the right answer is the machine's settings.
 * This used to throw here, while the UI's "New profile" template pre-fills `auto` for both
 * fields, so the most default path (create a profile without a proxy and press Start) was a dead end.
 */
export const machineLocale = () => {
  const { timeZone, locale } = new Intl.DateTimeFormat().resolvedOptions();
  return { timezone: timeZone, locale: normalizeLocale(locale) };
};

// ICU can return a bare "en" with no region, or "en-US-u-ca-gregory" with an extension suffix. Chrome needs
// the compact language-REGION form: infer a missing region, cut an extra suffix.
export const normalizeLocale = (raw) => {
  try {
    const l = new Intl.Locale(raw);
    if (l.region) return `${l.language}-${l.region}`;
    const max = l.maximize();
    return `${max.language}-${max.region}`;
  } catch {
    return 'en-US';
  }
};

// "vi-VN" -> "vi-VN,vi,en-US,en"
export const acceptLang = (locale) =>
  [...new Set([locale, locale.split('-')[0], 'en-US', 'en'])].join(',');
