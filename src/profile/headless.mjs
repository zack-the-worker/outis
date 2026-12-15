// Headless mode: the Chrome flags that run a profile with no window without telling the site so.
//
// Measured on fingerprint-chromium 148 (macOS, 2026-12-09), `--headless=new` alone changes one thing a page can read: an
// 800x600 screen with devicePixelRatio 1 and colorDepth 24, smaller than the profile's own 1280x900 window. The UA, client
// hints, webdriver, plugins, WebGL, permissions and visibility stay as with a window. So the flags below give the engine
// the real screen of this machine, which is exactly what the same profile reports when it runs with a window.
// (No --user-agent: on Chrome 158 that flag empties the high-entropy client hints, a tell no real browser has.)
import { execFile } from 'node:child_process';

/** Used where the real screen cannot be read: off macOS (a headless Linux server has none) or when the lookup fails. */
export const DEFAULT_SCREEN = Object.freeze({
  width: 1920, height: 1080, dpr: 1, colorDepth: 24, workArea: Object.freeze({ top: 0, bottom: 0, left: 0, right: 0 }),
});

const EDGES = [['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']];

/** `--screen-info` takes PHYSICAL pixels and divides them by devicePixelRatio, so sizes in CSS pixels are scaled up here. */
export function screenInfoFlag({ width, height, dpr, colorDepth, workArea = {} }) {
  const px = (n) => Math.round(n * dpr);
  const insets = EDGES.filter(([k]) => workArea[k] > 0).map(([k, K]) => ` workArea${K}=${px(workArea[k])}`).join('');
  return `--screen-info={${px(width)}x${px(height)} devicePixelRatio=${dpr} colorDepth=${colorDepth}${insets}}`;
}

/** A window manager never lets a window outgrow the work area; a headless window larger than its screen gives it away. */
export function fitWindow(windowSize, { width, height, workArea = {} }) {
  const [w, h] = windowSize.split(',').map(Number);
  const maxW = width - (workArea.left ?? 0) - (workArea.right ?? 0);
  const maxH = height - (workArea.top ?? 0) - (workArea.bottom ?? 0);
  return `${Math.min(w, maxW)},${Math.min(h, maxH)}`;
}

/** The extra launch flags of a headless profile: no window, and the real screen in place of the default 800x600. */
export const headlessFlags = ({ screen }) => ['--headless=new', screenInfoFlag(screen)];

/**
 * Read the answer of SCREEN_JXA: NSScreen sizes in points (CSS pixels), with a bottom-left origin. visibleFrame is the
 * part left over by the menu bar and the Dock, which is what Chrome reports as availWidth/availHeight.
 */
export function parseMacScreen(text) {
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    return null;
  }
  if (!(s?.w > 0 && s?.h > 0 && s?.scale > 0)) return null;
  return {
    width: s.w,
    height: s.h,
    dpr: s.scale,
    // Retina/P3 built-in displays report 30 in Chrome 158 (measured); a scale-1 external screen is plain 24-bit.
    colorDepth: s.scale > 1 ? 30 : 24,
    workArea: { top: s.h - (s.vy + s.vh), bottom: s.vy, left: s.vx, right: s.w - (s.vx + s.vw) },
  };
}

// screens[0] is the one with the menu bar, where Chrome opens a new window.
const SCREEN_JXA =
  "ObjC.import('AppKit'); const s = $.NSScreen.screens.objectAtIndex(0); const f = s.frame, v = s.visibleFrame; " +
  'JSON.stringify({ w: f.size.width, h: f.size.height, scale: s.backingScaleFactor, vx: v.origin.x - f.origin.x, ' +
  'vy: v.origin.y - f.origin.y, vw: v.size.width, vh: v.size.height })';

const runFile = (cmd, args) =>
  new Promise((res, rej) =>
    execFile(cmd, args, { timeout: 5000 }, (e, out) => (e ? rej(e) : res(out))),
  );

/** The screen of this machine as a headed window would report it. Never throws. */
export async function hostScreen({ platform = process.platform, run = runFile } = {}) {
  if (platform !== 'darwin') return DEFAULT_SCREEN;
  try {
    return parseMacScreen(await run('osascript', ['-l', 'JavaScript', '-e', SCREEN_JXA])) ?? DEFAULT_SCREEN;
  } catch {
    return DEFAULT_SCREEN;
  }
}
