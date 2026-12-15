// Open a profile, visit the bot/fingerprint check sites, and save each page's text and screenshot.
// Usage: node scripts/check.mjs <profile-name> [single-site]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startProfile, connect, cleanProfile } from '../src/profile/launcher.mjs';

const SITES = [
  ['deviceandbrowserinfo', 'https://deviceandbrowserinfo.com/are_you_a_bot'],
  ['fingerprint-demo', 'https://fingerprint.com/demo/'],
  ['browserscan', 'https://www.browserscan.net/'],
  ['browserscan-bot', 'https://www.browserscan.net/bot-detection'],
];
// How long to wait for the pages to finish their measurements; override with the SETTLE_MS environment variable.
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 15000);

const [name = 'p1', only] = process.argv.slice(2);
if (only) SITES.splice(0, SITES.length, ...SITES.filter(([key]) => key === only));
const outDir = join(resolve(import.meta.dirname, '..'), 'out', name);
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await startProfile(name);
const cdp = await connect(profile.wsUrl);

for (const [key, url] of SITES) {
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    const loaded = cdp.once('Page.loadEventFired', sessionId, 45000);
    await cdp.send('Page.navigate', { url }, sessionId);
    await loaded;
    await sleep(SETTLE_MS);

    const text = await cdp.send(
      'Runtime.evaluate',
      { expression: 'document.body.innerText', returnByValue: true },
      sessionId,
    );
    writeFileSync(join(outDir, `${key}.txt`), text.result.value ?? '');

    const { cssContentSize: size } = await cdp.send('Page.getLayoutMetrics', {}, sessionId);
    const shot = await cdp.send(
      'Page.captureScreenshot',
      {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: size.width, height: Math.min(size.height, 5000), scale: 0.6 },
      },
      sessionId,
    );
    writeFileSync(join(outDir, `${key}.png`), Buffer.from(shot.data, 'base64'));
    await cdp.send('Target.closeTarget', { targetId });
    console.log(`done ${key}`);
  } catch (e) {
    console.log(`error ${key}: ${e.message}`);
  }
}

await cdp.send('Browser.close').catch(() => {});
cdp.close();
await new Promise((r) => profile.proc.once('exit', r));
cleanProfile(profile);
console.log(`results in ${outDir}`);
