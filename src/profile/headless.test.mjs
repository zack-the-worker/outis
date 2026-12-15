// Tests of the headless flags: pure functions plus the two host lookups with an injected `run`. No browser is opened.
// Run: node --test src/profile/headless.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as H from './headless.mjs';

const MAC_SCREEN = { width: 1512, height: 982, dpr: 2, colorDepth: 30, workArea: { top: 33, bottom: 0, left: 0, right: 0 } };

test('screenInfoFlag: sizes go in PHYSICAL pixels, because Chrome divides them by devicePixelRatio', () => {
  // Measured on Chrome 158: --screen-info={1512x982 devicePixelRatio=2} gave screen.width 756, half of what we meant.
  assert.equal(
    H.screenInfoFlag(MAC_SCREEN),
    '--screen-info={3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=66}',
  );
  // Edges with no inset are left out rather than written as 0.
  assert.equal(
    H.screenInfoFlag({ width: 1920, height: 1080, dpr: 1, colorDepth: 24, workArea: { top: 0, bottom: 40, left: 0, right: 0 } }),
    '--screen-info={1920x1080 devicePixelRatio=1 colorDepth=24 workAreaBottom=40}',
  );
});

test('fitWindow: a window larger than the work area shrinks to it, as a real window manager would do', () => {
  // A 1600x900 window on a 1512x982 screen with a 33 px menu bar: outerWidth > screen.width is a headless tell.
  assert.equal(H.fitWindow('1600,900', MAC_SCREEN), '1512,900');
  assert.equal(H.fitWindow('1280,960', MAC_SCREEN), '1280,949');
  assert.equal(H.fitWindow('1280,900', MAC_SCREEN), '1280,900', 'a window that fits is left alone');
});

test('headlessFlags: headless mode plus the real screen, and no User-Agent override', () => {
  assert.deepEqual(H.headlessFlags({ screen: MAC_SCREEN }), [
    '--headless=new',
    '--screen-info={3024x1964 devicePixelRatio=2 colorDepth=30 workAreaTop=66}',
  ]);
  // fingerprint-chromium already sends a plain Chrome UA headless; --user-agent would empty the high-entropy client
  // hints (measured on Chrome 158), a tell no real browser has.
  assert.equal(H.chromeUserAgent, undefined);
  assert.equal(H.chromeMajor, undefined);
});

test('parseMacScreen: turns NSScreen frame/visibleFrame (bottom-left origin) into insets from each edge', () => {
  const out = JSON.stringify({ w: 1512, h: 982, scale: 2, vx: 0, vy: 0, vw: 1512, vh: 949 });
  assert.deepEqual(H.parseMacScreen(out), MAC_SCREEN);
  // Dock at the bottom (70 px) and menu bar on top (25 px).
  const docked = H.parseMacScreen(JSON.stringify({ w: 1440, h: 900, scale: 2, vx: 0, vy: 70, vw: 1440, vh: 805 }));
  assert.deepEqual(docked.workArea, { top: 25, bottom: 70, left: 0, right: 0 });
  // Non-retina or external screens report 24-bit; P3/retina Macs report 30 (Chrome 158, measured on a built-in display).
  assert.equal(docked.colorDepth, 30);
  assert.equal(H.parseMacScreen(JSON.stringify({ w: 1920, h: 1080, scale: 1, vx: 0, vy: 0, vw: 1920, vh: 1055 })).colorDepth, 24);
  assert.equal(H.parseMacScreen('garbage'), null, 'a broken answer is not a screen');
  assert.equal(H.parseMacScreen(JSON.stringify({ w: 0, h: 982, scale: 2, vx: 0, vy: 0, vw: 0, vh: 0 })), null);
});

test('hostScreen: asks macOS once, falls back to a common screen elsewhere or when the lookup fails', async () => {
  let calls = 0;
  const run = async () => {
    calls++;
    return JSON.stringify({ w: 1512, h: 982, scale: 2, vx: 0, vy: 0, vw: 1512, vh: 949 });
  };
  assert.deepEqual(await H.hostScreen({ platform: 'darwin', run }), MAC_SCREEN);
  assert.equal(calls, 1);
  assert.deepEqual(await H.hostScreen({ platform: 'linux', run }), H.DEFAULT_SCREEN, 'no lookup off macOS');
  assert.equal(calls, 1);
  const failing = async () => {
    throw new Error('osascript: not allowed');
  };
  assert.deepEqual(await H.hostScreen({ platform: 'darwin', run: failing }), H.DEFAULT_SCREEN);
});

