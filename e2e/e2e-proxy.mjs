// Proves the `http` op goes through the SAME proxy as the tab, on a real proxy.
//
// Why it has to run for real: this chain crosses three layers (workflow -> httpRequest -> the forwarder's SOCKS5
// socket -> upstream). A fake test only proves httpRequest CALLS the tunnel function, not that the packets really
// leave with the proxy's IP. And when this part is wrong it "works" and quietly leaks the machine's IP, the worst
// kind of failure.
//
// How it measures: ask for the IP three ways, then compare.
//   1. Chrome tab       - open an IP echo page, read it
//   2. http op          - the default, must come out with EXACTLY the tab's IP
//   3. http op, direct  - direct: true, must come out with the machine's REAL IP, different from the two above
//
// Run:  OUTIS_PROFILE=px npm run e2e:proxy
// The profile must have a proxy (in profiles.json, or proxyId pointing into the proxy store).

import { startProfile, stopProfile, proxyPortOf, socksConnect, confOf, resolveProxy } from '../src/profile/launcher.mjs';
import { Browser } from '../src/browser/browser.mjs';
import * as data from '../src/workflow/data.mjs';
import { runWorkflow } from '../src/workflow/workflow.mjs';

const name = process.env.OUTIS_PROFILE ?? 'px';
// A service that returns exactly one line with the IP and nothing else, so `extract` on the page reads the same as
// `http`. ipinfo.io/ip and api.ipify.org both behave that way; having two means one can die and there is still
// something to compare against.
const ECHO = 'https://api.ipify.org';

const mask = (s) => String(s).replace(/\/\/[^@\s]*@/g, '//***@');

let profile;
try {
  const conf = confOf(name);
  const url = resolveProxy(conf);
  if (!url) {
    console.log(`Profile "${name}" has no proxy configured: nothing to prove. Set OUTIS_PROFILE=<a profile with a proxy>.`);
    process.exit(1);
  }
  console.log(`profile ${name}, proxy ${mask(url)}`);

  profile = await startProfile(name);
  const port = proxyPortOf(name);
  console.log(`the profile's internal SOCKS5 port: ${port}`);
  if (port == null) throw new Error('the profile has no proxy port: has the forwarder not opened the route?');

  const tunnel = (host, p) => socksConnect(port, host, p);
  const b = await Browser.open(profile.wsUrl);

  const r = await runWorkflow(
    b,
    {
      steps: [
        // 1. Chrome tab: this is the IP websites see.
        { op: 'navigate', url: ECHO },
        // The page holds only the IP line, which Chrome wraps in a <pre>, so there is no decent role to point at.
        // Reading innerText directly is the shortest way and does not depend on the AX tree.
        { op: 'script', code: 'document.body.innerText', as: 'ip_tab' },
        // 2. Default http op: must match the tab's IP.
        { op: 'http', url: ECHO, as: 'ip_http' },
        // 3. http op with direct: goes straight out with the machine's IP.
        { op: 'http', url: ECHO, direct: true, as: 'ip_direct' },
      ],
    },
    { data, tunnel, defaultTimeoutMs: 15000 },
  );

  b.close();

  if (!r.ok) {
    console.log(`\nWORKFLOW FAILED at ${r.at}: ${mask(r.error)}`);
    console.log(`extracted until then: ${JSON.stringify(r.extracted)}`);
  } else {
    const { ip_tab, ip_http, ip_direct } = r.extracted;
    const tab = String(ip_tab).trim();
    console.log(`\n  Chrome tab IP          : ${tab}`);
    console.log(`  http op IP (via proxy) : ${String(ip_http).trim()}`);
    console.log(`  http op IP (direct)    : ${String(ip_direct).trim()}`);
    const same = tab && tab === String(ip_http).trim();
    const different = String(ip_direct).trim() !== tab;
    console.log(`\n${same ? 'PASS' : 'FAIL'} the http op uses the same IP as the tab`);
    console.log(`${different ? 'PASS' : 'FAIL'} direct:true uses a different IP (the machine's real IP)`);
    if (!same) console.log('  → the http op is leaking the machine IP; check the tunnel path.');
  }
} catch (e) {
  console.log(`\nERROR: ${mask(e.stack)}`);
} finally {
  if (profile) await stopProfile(profile).catch(() => {});
}
