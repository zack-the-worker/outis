// Check whether Google returns the "unusual traffic" page (/sorry/).
// Each search opens a new tab, like a real user would.
//
// Usage: node scripts/gcheck.mjs <profile-name> [tab-count]
//        node scripts/gcheck.mjs px 10
//        PROXY=socks5://user:pass@host:port node scripts/gcheck.mjs tam 5
//
// Read this before trusting the result: Google's /sorry/ page is mostly about the IP's REPUTATION,
// not the fingerprint. A shared datacenter IP can be clean now and
// dirty ten minutes later, because other people on the same IP are also calling Google. So this
// script only tells you something when you run it WHILE you are being blocked; running it at a
// normal time and seeing "all passed" does not prove the problem is gone.
import { startProfile, connect, cleanProfile } from '../src/profile/launcher.mjs';

const [name, tabsArg] = process.argv.slice(2);
if (!name) {
  console.error('Missing profile name. Example: node scripts/gcheck.mjs px 10');
  process.exit(2);
}
const tabs = Number(tabsArg ?? 5);
const { PROXY: proxy, TIMEZONE: timezone, LOCALE: locale } = process.env;

const QUERIES = [
  'thoi tiet ha noi',
  'tỉ giá usd hôm nay', // lang-exempt: Vietnamese search query
  'giá vàng sjc', // lang-exempt: Vietnamese search query
  'lịch âm hôm nay', // lang-exempt: Vietnamese search query
  'tin tức 24h', // lang-exempt: Vietnamese search query
  'bóng đá việt nam', // lang-exempt: Vietnamese search query
  'chứng khoán vn index', // lang-exempt: Vietnamese search query
  'cách nấu phở', // lang-exempt: Vietnamese search query
];

// Capture both the final URL and a snippet of text: Google blocks by redirecting to /sorry/,
// but sometimes returns 200 with a reCAPTCHA right on the results page.
const PROBE = `({
  url: location.href,
  title: document.title,
  text: document.body ? document.body.innerText.slice(0, 400) : '',
  hasRecaptcha: !!document.querySelector('iframe[src*="recaptcha"], #recaptcha, .g-recaptcha'),
})`;

const profile = await startProfile(name, { proxy, timezone, locale });
const cdp = await connect(profile.wsUrl);

console.log(
  `profile ${name} | proxy: ${profile.proxyPort ? 'yes' : 'no'} | exit IP: ${profile.geo?.ip ?? '?'} | ` +
      `tz: ${profile.timezone ?? 'system'} | locale: ${profile.locale ?? 'system'}\n`,
);

let blocked = 0;
try {
  for (let i = 0; i < tabs; i++) {
    const q = QUERIES[i % QUERIES.length];
    // Keep the Chrome omnibox parameters (oq, sourceid) so it looks like a real search.
    const url =
      `https://www.google.com/search?q=${encodeURIComponent(q)}` +
      `&oq=${encodeURIComponent(q)}&sourceid=chrome&ie=UTF-8`;

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    const loaded = cdp.once('Page.loadEventFired', sessionId, 30000).catch(() => null);
    await cdp.send('Page.navigate', { url }, sessionId);
    await loaded;
    await new Promise((r) => setTimeout(r, 1200));

    const { result } = await cdp.send('Runtime.evaluate', { expression: PROBE, returnByValue: true }, sessionId);
    const v = result.value;
    const hit =
      /\/sorry\//.test(v.url) ||
      v.hasRecaptcha ||
      /unusual traffic|bất thường|không phải là người máy/i.test(v.text); // lang-exempt: matches Google's Vietnamese block page
    if (hit) blocked++;
    console.log(`tab ${String(i + 1).padStart(2)}  "${q}"  ->  ${hit ? '*** BLOCKED ***' : 'ok'}`);
    if (hit) console.log(`        ${v.url.slice(0, 100)}`);
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
  }
} finally {
  await cdp.send('Browser.close').catch(() => {});
  cdp.close();
  await new Promise((r) => profile.proc.once('exit', r));
  cleanProfile(profile);
}

console.log(`\n${blocked}/${tabs} tabs blocked.`);
process.exit(blocked ? 1 : 0);
