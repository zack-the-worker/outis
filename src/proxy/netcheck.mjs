// Check a profile's network layer: exit IP, timezone, language, WebRTC candidates.
//
// Two ways to use it:
//   - Command line: `node src/proxy/netcheck.mjs <profile-name>` opens the profile and closes it afterwards.
//   - Local API (`POST /profiles/:id/netcheck`) runs against a profile that is ALREADY open and leaves it open.
//     That is why the measuring is split into `probeNetwork` / `summarize`, with no open/close logic in them.
//
// Proxy, timezone and locale come from profiles.json, or can be set ad hoc through the PROXY, TIMEZONE and LOCALE environment variables.

const PROBE = `(async () => {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  const candidates = [];
  pc.onicecandidate = (e) => e.candidate && candidates.push(e.candidate.candidate);
  pc.createDataChannel('x');
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((r) => {
    pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r();
    setTimeout(r, 8000);
  });
  pc.close();
  return {
    page: document.body.innerText.slice(0, 2000),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    offsetMinutes: new Date().getTimezoneOffset(),
    intlLocale: Intl.DateTimeFormat().resolvedOptions().locale,
    language: navigator.language,
    languages: navigator.languages,
    webdriver: navigator.webdriver,
    candidates,
  };
})()`;

// Open a side tab, measure, then close exactly that tab. It leaves the other tabs alone and
// does not close the browser, since the caller may still be using it.
export async function probeNetwork(cdp, { timeoutMs = 30000 } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    const loaded = cdp.once('Page.loadEventFired', sessionId, timeoutMs).catch(() => null);
    await cdp.send('Page.navigate', { url: 'https://ipinfo.io/json' }, sessionId);
    await loaded;
    const r = await cdp.send(
      'Runtime.evaluate',
      { expression: PROBE, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    return r.result.value;
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

// `launcher` is what the profile declares about itself (the proxy in use, the timezone/locale it set);
// the rest is what the PAGE sees. The problem is when the two disagree.
export function summarize(result, launcher = {}) {
  let exit = {};
  try {
    exit = JSON.parse(result.page);
  } catch {}
  const stunIps = result.candidates
    .filter((c) => / typ (srflx|prflx|relay) /.test(c))
    .map((c) => c.split(' ')[4]);

  return {
    launcher,
    exitIp: exit.ip ?? null,
    exitCountry: exit.country ?? null,
    exitTimezone: exit.timezone ?? null,
    // If it cannot be parsed, say what the page actually returned instead of silently returning null.
    exitError: exit.ip ? null : result.page.slice(0, 160),
    browserTimezone: result.timezone,
    timezoneMatches: exit.timezone ? exit.timezone === result.timezone : null,
    language: result.language,
    languages: result.languages,
    intlLocale: result.intlLocale,
    webdriver: result.webdriver,
    webrtcCandidates: result.candidates,
    webrtcLeaksOtherIp: stunIps.filter((ip) => ip !== exit.ip),
  };
}

if (import.meta.main) {
  const { startProfile, connect, cleanProfile } = await import('../profile/launcher.mjs');
  const [name = 'p1'] = process.argv.slice(2);
  const { PROXY: proxy, TIMEZONE: timezone, LOCALE: locale } = process.env;
  const profile = await startProfile(name, { proxy, timezone, locale });
  const cdp = await connect(profile.wsUrl);
  let result;
  try {
    result = await probeNetwork(cdp);
  } finally {
    await cdp.send('Browser.close').catch(() => {});
    cdp.close();
    await new Promise((r) => profile.proc.once('exit', r));
    cleanProfile(profile);
  }
  const meta = {
    proxied: !!profile.proxyPort,
    timezone: profile.timezone,
    locale: profile.locale,
    geo: profile.geo,
  };
  console.log(JSON.stringify(summarize(result, meta), null, 2));
}
