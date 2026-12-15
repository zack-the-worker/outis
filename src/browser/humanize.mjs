// The humanize layer, as pure functions the Browser methods call: key tables, the mouse path (a curve timed by
// Fitts's law), reading drift, the keyboard map with typing rhythm and typos, and trackpad-like wheel deltas.
// Pure and randomness-injectable, so every rule here is unit-tested without a browser.
import { ToolError } from './common.mjs';

export const KEYS = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 },
  Delete: { code: 'Delete', vk: 46 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', vk: 39 },
  PageUp: { code: 'PageUp', vk: 33 },
  PageDown: { code: 'PageDown', vk: 34 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
  // F1..F12: vk 112..123.
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: `F${i + 1}`, vk: 112 + i }])),
};
export const KEY_NAMES = Object.keys(KEYS);

// Modifier keys, in the order a hand usually presses them. `bit` is CDP's `modifiers` bitmask.
export const MODIFIER_KEYS = {
  Control: { bit: 2, code: 'ControlLeft', vk: 17 },
  Alt: { bit: 1, code: 'AltLeft', vk: 18 },
  Shift: { bit: 8, code: 'ShiftLeft', vk: 16 },
  Meta: { bit: 4, code: 'MetaLeft', vk: 91 },
};
export const MODIFIER_NAMES = Object.keys(MODIFIER_KEYS);

// macOS turns Cmd+A/C/V/X/Z into editing commands in the BROWSER process (the OS menu), and CDP key events
// are injected past that layer: without `commands`, Cmd+A reaches the page as a keydown and selects nothing.
// On Windows/Linux the renderer maps Ctrl+A itself, so adding the command there would run it twice.
// Control counts as well as Meta: the model does not know which OS runs the browser, and Ctrl+A meaning
// "start of line" (the Emacs binding) is never what an agent wants.
export const MAC_EDIT_COMMANDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo', y: 'redo' };

/** Modifier names (or the old numeric bitmask) -> list of names, in pressing order. */
export function modifierList(modifiers) {
  if (modifiers === undefined || modifiers === null || modifiers === 0) return [];
  if (typeof modifiers === 'number') return MODIFIER_NAMES.filter((n) => modifiers & MODIFIER_KEYS[n].bit);
  const list = Array.isArray(modifiers) ? modifiers : [modifiers];
  for (const m of list) {
    if (!MODIFIER_KEYS[m]) throw new ToolError(`Unknown modifier "${m}". Use: ${MODIFIER_NAMES.join(', ')}.`);
  }
  return [...new Set(list)];
}

/** A key name from KEYS, or one lowercase letter or digit (for shortcuts such as Control+a). null if neither. */
export function keySpec(name) {
  if (KEYS[name]) return { key: KEYS[name].key ?? name, ...KEYS[name] };
  if (typeof name === 'string' && /^[a-z0-9]$/.test(name)) {
    const k = charToKey(name);
    return { key: k.key, code: k.code, vk: k.vk, text: k.text };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Humanize: mouse trajectory
// ---------------------------------------------------------------------------

// Three things decide whether a mouse trajectory looks like a human hand, and why each was chosen:
//
// 1. SHAPE — cubic Bezier. A human hand pivots around the elbow and wrist, so the path curves to one
//    side and is never a straight segment between two points. Bezier was chosen over a circular arc or a
//    dynamics model (Fitts–Jagacinski, minimum-jerk): two control points give exactly one
//    bump, it is cheap, and more importantly the shape varies with random parameters so two
//    trips along the same route do not give the same path. A dynamics model is prettier but every time it
//    runs it gives nearly the same path — which again becomes a recognisable trace.
// 2. VELOCITY — ease-in-out easing. The distance between two consecutive points is the velocity, because the
//    points are spaced about equally in time. A human hand accelerates and then brakes before stopping;
//    a series of equally spaced points is the easiest thing to spot in a stream of mousemove events.
// 3. TIMING — Fitts's law. The time of a pointing movement depends on the distance and the target WIDTH:
//    MT = a + b·log2(2D/W). Used instead of "each point rests x ms" because the old way made time proportional
//    linearly to distance — going 600px took twice as long as 300px, while a real person only takes about 25%
//    longer. A behaviour classifier that plots time against distance would see that straight
//    line at once. Fitts also gives us a KNOB to control cost: see MOUSE_* below.
//
// Cost: each point is an Input.dispatchMouseEvent, i.e. one CDP round-trip. MEASURED on this
// machine (Chrome 158, WebSocket to 127.0.0.1, 300 consecutive commands): 8.3–9.3 ms per command — not cheap,
// and that is why the number of points must be capped instead of subdividing for smoothness. Two consequences:
//  - Point density equals the frame rate (16 ms): the browser already coalesces mousemove to one
//    event per frame, so sending denser costs round-trips and gives the
//    page no extra information. The cap of 26 points = the 420 ms time cap divided by one frame.
//  - The round-trip is PART of the gap between two mousemoves as the page sees it, so `sendMoves`
//    subtracts the send time from the next pause. Without that, a trajectory designed for 300 ms takes
//    550 ms in practice, which makes the whole Fitts model above meaningless on a slow machine.
export const MOUSE_FRAME_MS = 16; // ~60 Hz: the browser coalesces mousemove per frame
export const MOUSE_MIN_POINTS = 6;
export const MOUSE_MAX_POINTS = 26; // 26 × ~9 ms round-trip = 242 ms, still within the budget of one click
export const FITTS_A = 50; // ms, the part that does not depend on distance
export const FITTS_B = 100; // ms per bit of difficulty
export const MOUSE_MAX_MS = 420; // time cap for one leg; measured on Chrome: trajectories of 159–409 ms
export const MOUSE_MIN_MS = 70;

export const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);

export const cubic = (p0, c1, c2, p3, t) => {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p3.x, y: a * p0.y + b * c1.y + c * c2.y + d * p3.y };
};

/**
 * Time (ms) of a pointing movement of `dist` px to a target `width` px wide, by Fitts's law
 * in the Shannon form. The smaller the target, the more it must slow down to hit it — that is why wandering the mouse while reading
 * (a wide target, nothing to hit) is faster than clicking a small button at the same distance.
 */
export function moveDuration(dist, width = 60, { rng = Math.random } = {}) {
  const d = Math.max(1, dist);
  const w = Math.max(8, width);
  const bits = Math.log2((2 * d) / w + 1); // +1: non-negative when the target is wider than the distance
  const ms = (FITTS_A + FITTS_B * bits) * (0.8 + rng() * 0.4); // a real person does not repeat exactly one speed
  return Math.max(MOUSE_MIN_MS, Math.min(MOUSE_MAX_MS, ms));
}

// One cubic Bezier leg, `steps` points. The two control points are offset from the straight line so the trajectory
// curves to one side; the curve amplitude is proportional to the distance and capped so the mouse does not draw an absurd arc.
export function leg(from, to, steps, { rng, wobble = 0.6 }) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const bow = Math.min(90, len * 0.22) * (0.25 + rng() * 0.75) * (rng() < 0.5 ? -1 : 1);
  const c1 = { x: from.x + dx * 0.25 + nx * bow, y: from.y + dy * 0.25 + ny * bow };
  const c2 = { x: from.x + dx * 0.75 + nx * bow * 0.55, y: from.y + dy * 0.75 + ny * bow * 0.55 };
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const p = cubic(from, c1, c2, to, ease(i / steps));
    // Hand tremor: offset under 1px, enough that no point lies exactly on the ideal curve.
    out.push({ x: p.x + (rng() * 2 - 1) * wobble, y: p.y + (rng() * 2 - 1) * wobble });
  }
  return out;
}

/**
 * How to turn a point in a screenshot into x/y for a coordinate click. The image is downscaled to save tokens, so a model
 * that clicks at the pixel it sees lands in the wrong place unless it is told the factor.
 */
export function coordHint(shot) {
  if (!shot.viewport) {
    return 'This image is not the visible viewport, so its pixel positions are not click coordinates; take a plain screenshot (no ref, no full_page) for that.';
  }
  const f = 1 / shot.scale;
  const how = Math.abs(f - 1) < 0.005 ? 'x/y for outis_click and outis_mouse are the same as the image pixels' : `for outis_click and outis_mouse x/y, multiply by ${Number(f.toFixed(3))} the pixel position you see in the image`;
  return `Viewport ${shot.cssWidth}×${shot.cssHeight} CSS px; ${how}.`;
}

/** A line telling the model that an action opened new tabs (popups, target=_blank), or '' if it did not. */
export function openedTabsNote(beforeIds, pagesAfter) {
  const known = new Set(beforeIds);
  const fresh = pagesAfter.map((p, index) => ({ ...p, index })).filter((p) => !known.has(p.targetId));
  if (!fresh.length) return '';
  const list = fresh.map((p) => `${p.index}: ${p.url}`).join(', ');
  return `This opened ${fresh.length} new tab(s) (${list}); the other tools still act on the current tab, so switch with outis_tabs action "select" to work in it.`;
}

/**
 * List of points (with `delay` = ms to wait BEFORE sending that point) to go from `from` to `to`.
 * The last point always equals `to` so the click lands in the middle of the element.
 *
 * `width` is the target width: pass the element's width when clicking, pass a large number when just wandering.
 */
export function mousePath(from, to, { rng = Math.random, width = 60 } = {}) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  if (dist < 1) return [{ x: to.x, y: to.y, delay: 8 + rng() * 12 }];
  const ms = moveDuration(dist, width, { rng });
  const n = Math.max(MOUSE_MIN_POINTS, Math.min(MOUSE_MAX_POINTS, Math.round(ms / MOUSE_FRAME_MS)));
  // Real people often overshoot the target and pull back on long distances; for short ones they point straight.
  // The pull-back leg is short, has few points, and is slower per point — just like a small wrist correction.
  const overshoot = dist > 250 && rng() < 0.5;
  let pts;
  let fix = 0;
  if (overshoot) {
    const aim = { x: to.x + (rng() * 2 - 1) * 12, y: to.y + (rng() * 2 - 1) * 12 };
    fix = Math.max(3, Math.round(n * 0.25));
    pts = [...leg(from, aim, Math.max(4, n - fix), { rng }), ...leg(aim, to, fix, { rng, wobble: 0.2 })];
  } else {
    pts = leg(from, to, n, { rng });
  }
  // Split the Fitts time across the points. The rhythm varies by ±30%: the gap between two mousemoves of a
  // real mouse is also uneven because it depends on when the browser batches frames.
  const main = pts.length - fix;
  const per = ms / (main + fix * 1.8);
  const out = pts.map((p, i) => ({
    x: p.x,
    y: p.y,
    delay: Math.max(3, (i < main ? per : per * 1.8) * (0.7 + rng() * 0.6)),
  }));
  out[out.length - 1] = { x: to.x, y: to.y, delay: out[out.length - 1].delay };
  return out;
}

// ---------------------------------------------------------------------------
// Humanize: wandering the mouse while reading
// ---------------------------------------------------------------------------

// A mouse that NEVER moves between two clicks is a very clear signal: any page listening to
// mousemove sees it, while a real person's hand is always making small movements while the eyes read (nudging the mouse away
// from the text being read, tracing along the lines, a light sweep and then rest). So there is a separate path for wandering without
// clicking anything.
//
// The shape is quite different from a pointing movement with a target: mostly SHORT legs around where it stands, skewed
// vertically more than horizontally (the eyes go down along the text), and between two legs a
// PAUSE of hundreds of ms up to a few seconds — the hand does not move then. The pause is the
// part that resembles a person; wandering continuously without rest would be a different trace.
export const DRIFT_EDGE = 8; // keep clear of the viewport edge, the pointer does not stick to the border

export function driftTarget(from, w, h, rng) {
  // 2/3 of the time it just nudges around the old spot; the rest of the time it makes a real trip, like pushing the mouse to another spot
  // so it does not cover the text.
  const far = rng() < 0.35;
  const r = far ? 120 + rng() * 320 : 12 + rng() * 70;
  const dy = (rng() * 2 - 1) * r;
  const dx = (rng() * 2 - 1) * r * 0.55; // more vertical than horizontal offset
  const clamp = (v, max) => Math.max(DRIFT_EDGE, Math.min(max - DRIFT_EDGE, v));
  return { x: clamp(from.x + dx, w), y: clamp(from.y + dy, h) };
}

/**
 * Mouse wander trajectory while reading: `hops` short legs, each with a pause at the start.
 * Same format as `mousePath`, so it is sent by the same function. Generates no click events.
 */
export function readingDrift(from, { width = 1280, height = 800, rng = Math.random, hops = null } = {}) {
  const n = hops ?? 1 + Math.floor(rng() * 3);
  const out = [];
  let cur = { x: from.x, y: from.y };
  for (let i = 0; i < n; i++) {
    const to = driftTarget(cur, width, height, rng);
    // large width: wandering is not aiming at anything, so by Fitts it is fast and relaxed.
    const pts = mousePath(cur, to, { rng, width: 240 });
    // Pause before each leg — this is the "reading" part.
    pts[0] = { ...pts[0], delay: pts[0].delay + 350 + rng() * 1750 };
    for (const p of pts) {
      out.push({
        x: Math.max(1, Math.min(width - 1, p.x)),
        y: Math.max(1, Math.min(height - 1, p.y)),
        delay: p.delay,
      });
    }
    cur = to;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Humanize: keyboard
// ---------------------------------------------------------------------------

// US keyboard: the same physical key, no shift on top, with shift below.
// Written as an array of characters rather than a string: a backslash in a string is easily swallowed when
// the file passes through layers of escaping, and losing one character shifts the whole mapping after it.
export const US_UNSHIFTED = ['`', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/'];
export const US_SHIFTED = ['~', '!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', '{', '}', '|', ':', '"', '<', '>', '?'];
export const US_CODES = [
  'Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
  'Digit0', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote',
  'Comma', 'Period', 'Slash',
];
export const US_VKS = [192, 49, 50, 51, 52, 53, 54, 55, 56, 57, 48, 189, 187, 219, 221, 220, 186, 222, 188, 190, 191];

// Character -> physical key on a US keyboard. Returns null if it cannot be typed directly (accented letters, CJK…):
// the whole string is then inserted at once with Input.insertText, see `typeText`.
export function charToKey(ch) {
  if (ch === '\n' || ch === '\r') return { key: 'Enter', code: 'Enter', vk: 13, text: '\r', shift: false };
  if (ch === '\t') return { key: 'Tab', code: 'Tab', vk: 9, text: '\t', shift: false };
  if (ch === ' ') return { key: ' ', code: 'Space', vk: 32, text: ' ', shift: false };
  if (ch >= 'a' && ch <= 'z') {
    return { key: ch, code: `Key${ch.toUpperCase()}`, vk: ch.toUpperCase().charCodeAt(0), text: ch, shift: false };
  }
  if (ch >= 'A' && ch <= 'Z') return { key: ch, code: `Key${ch}`, vk: ch.charCodeAt(0), text: ch, shift: true };
  const u = US_UNSHIFTED.indexOf(ch);
  if (u >= 0) return { key: ch, code: US_CODES[u], vk: US_VKS[u], text: ch, shift: false };
  const s = US_SHIFTED.indexOf(ch);
  if (s >= 0) return { key: ch, code: US_CODES[s], vk: US_VKS[s], text: ch, shift: true };
  return null;
}

/** Can the whole string be typed with US keys? An empty string counts as typeable. */
export const typeable = (text) => [...text].every((ch) => charToKey(ch) !== null);

// Pause before typing the next character, based on the character JUST typed.
// Lognormal rather than uniform: real typing rhythm is right-skewed, mostly around 100ms but
// with a long tail up to a few hundred ms. A uniform histogram is flat, and you can tell a machine generated it.
export function typeDelay(prevCh, { rng = Math.random } = {}) {
  const u = Math.max(1e-9, rng());
  const g = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng()); // Box-Muller
  let ms = Math.exp(4.6 + 0.42 * g); // median ~100ms
  if (prevCh === ' ') ms += 30 + rng() * 110; // pause between two words
  if (prevCh && '.,!?;:'.includes(prevCh)) ms += 110 + rng() * 250; // pause after punctuation
  if (rng() < 0.03) ms += 250 + rng() * 650; // occasionally pauses to think mid-sentence
  return Math.min(2000, Math.round(ms));
}

// ---------------------------------------------------------------------------
// Humanize: typing a mistake and fixing it
// ---------------------------------------------------------------------------

// A real person mistypes by FINGER DISTANCE, not by character code: hitting "m" or "b" instead of "n"
// is normal, hitting "q" instead of "n" almost never happens. So the wrong key must be
// a key adjacent on the physical keyboard.
//
// The adjacency table is built from the keyboard geometry rather than hand-copying a Map: three rows of letters, each row shifted
// right a bit relative to the row above (the real QWERTY offset), and two keys are adjacent when they are less than
// one cell apart horizontally and no more than one row apart vertically. Writing 26 lists by hand means a mistake in one
// place would go unnoticed.
//
// Letters ONLY. Digits and punctuation are deliberately left out: a wrong digit, even one shown for only 300 ms, could
// land in an amount field, an OTP field, a date field — places where the page reads key by key, and a Backspace
// afterwards cannot take back what was already sent. Almost nothing is lost in exchange: real typing errors
// are also concentrated on letters.
export const QWERTY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
export const QWERTY_ROW_X0 = [0, 0.25, 0.75]; // rightward offset of each row

export const QWERTY_NEIGHBORS = (() => {
  const keys = [];
  QWERTY_ROWS.forEach((row, r) => [...row].forEach((ch, c) => keys.push({ ch, r, x: QWERTY_ROW_X0[r] + c })));
  const map = new Map();
  for (const a of keys) {
    map.set(a.ch, keys.filter((b) => b !== a && Math.abs(b.r - a.r) <= 1 && Math.abs(b.x - a.x) < 1.05).map((b) => b.ch));
  }
  return map;
})();

/** A key adjacent to `ch` on QWERTY, keeping the case. null if the character is not a letter. */
export function qwertyNeighbor(ch, rng = Math.random) {
  const low = ch.toLowerCase();
  const near = QWERTY_NEIGHBORS.get(low);
  if (!near) return null;
  const pick = near[Math.floor(rng() * near.length)];
  return ch === ch.toUpperCase() && ch !== low ? pick.toUpperCase() : pick;
}

// Default typo rate: 0, i.e. OFF. The reason — see the "off by default" section below. Turn it on with the
// environment variable OUTIS_TYPO_RATE (for example 0.02) or the `typoRate` parameter of an individual typing call.
//
// Why it is off by default even though every humanize layer wants everything on:
// `typeKeys` is the typing path of outis_type and of workflow replay, which means it types into search boxes, login
// fields, compose boxes. Many pages react PER KEY: instant suggestions, list filtering, checking
// for duplicate names, and quite a few forms submit themselves once enough characters are entered (OTP, coupon codes, PINs). One wrong
// character for 300 ms is enough for the page to fire a request carrying wrong content, pick a wrong suggestion,
// or even submit the whole form. Backspace deletes the text on screen, it does NOT undo what already happened.
// What is gained is a little behavioural signal; what is lost is wrong data in a real logged-in
// profile. That trade is not worth it, so it is off by default and the caller turns it on in the right place (long compose boxes,
// comment boxes — where no autocomplete runs).
//
// When on, it should be around 0.02: studies of typing rhythm measured the error rate of a skilled typist at about
// 1–3% of keys, and most are corrected immediately. Higher than that looks like a two-finger typist, which again is a different
// trace.
export const envTypoRate = Number.parseFloat(process.env.OUTIS_TYPO_RATE ?? '');
export const TYPO_RATE_DEFAULT = Number.isFinite(envTypoRate) && envTypoRate > 0 ? Math.min(0.2, envTypoRate) : 0;

/**
 * Key plan for `text`: an array of steps `{ ch }` (type a character), `{ ch, wrong: true }` (hit the wrong
 * neighbouring key), `{ back: true }` (Backspace), `{ ch, fix: true }` (retype it correctly).
 *
 * Joining the `ch` values in order, minus one for each `back`, always gives back exactly the original `text` — that is the
 * one condition this function must never get wrong.
 */
export function typoPlan(text, { rng = Math.random, rate = TYPO_RATE_DEFAULT } = {}) {
  const out = [];
  // rate = 0 never asks rng at all: the key sequence is deterministic and equals the character sequence, with no
  // path through which a stray key could be slipped in.
  if (!(rate > 0)) {
    for (const ch of text) out.push({ ch });
    return out;
  }
  for (const ch of text) {
    const wrong = rng() < rate ? qwertyNeighbor(ch, rng) : null;
    if (wrong === null) {
      out.push({ ch });
      continue;
    }
    out.push({ ch: wrong, wrong: true });
    out.push({ back: true });
    out.push({ ch, fix: true });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Humanize: scrolling
// ---------------------------------------------------------------------------

// A person's scroll is NOT one big wheel event but a series of many small ones.
// The numbers below follow how a macOS trackpad generates events, because people reading a feed mostly
// use a trackpad or an Apple mouse:
// - Chrome coalesces wheel events per frame, so two consecutive events are about one frame apart
//   (16 ms at 60 Hz). Sending them hundreds of ms apart is the rhythm of the PageDown key, not of a hand.
// - deltaY grows while the finger is still pushing, then decays throughout the inertia phase after the
//   hand is lifted. That rise-then-fade shape is the easiest thing to recognise in a real scroll; a series of equal
//   deltas can only be generated by a machine.
// - One flick can only push a limited distance. To go far, people flick several times,
//   with a pause between flicks for the eyes to catch the content again.
export const WHEEL_FRAME_MS = 16; // one frame at 60 Hz
export const WHEEL_FLICK_PX = 900; // maximum distance of one flick
export const WHEEL_PX_PER_EVENT = 18; // average amplitude per event, used to estimate the number of events

/**
 * A series of `{ deltaY, delay }` to scroll `total` px; a negative `total` scrolls up. `delay` is the ms
 * to wait BEFORE sending that event, like `mousePath`.
 *
 * The sum of deltaY equals `total` exactly: the humanizing lies in how that distance is split up, not in
 * scrolling a wrong distance from what the caller asked — the caller also has to measure whether the page reached the bottom.
 */
export function wheelDeltas(total, { rng = Math.random } = {}) {
  const dir = total < 0 ? -1 : 1;
  let left = Math.abs(total);
  if (!(left >= 1)) return []; // under 1px, and also NaN: nothing to send
  const out = [];
  while (left >= 1) {
    let span = Math.min(left, WHEEL_FLICK_PX * (0.6 + rng() * 0.4));
    // Leaving a scrap behind would make a ridiculous tiny flick; fold it into this one.
    if (left - span < WHEEL_FLICK_PX * 0.2) span = left;
    // Capped at 56 events: each event is a CDP command, and too many would scroll slower than a real person.
    const n = Math.max(12, Math.min(56, Math.round(span / WHEEL_PX_PER_EVENT) + 8));
    const w = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      // First 1/4: the finger accelerates. Last 3/4: the hand lets go, the operating system coasts to a slow stop.
      const base = t < 0.25 ? 0.2 + (t / 0.25) * 0.8 : Math.exp(-3 * ((t - 0.25) / 0.75));
      w.push(base * (0.75 + rng() * 0.5)); // no frame is like any other frame
    }
    const sum = w.reduce((a, b) => a + b, 0);
    let acc = 0;
    let done = 0;
    for (let i = 0; i < n; i++) {
      acc += w[i];
      // Take the difference of the running total rather than adding each delta: error does not accumulate, and the
      // last event makes up exactly what is missing so the whole series still sums to span.
      const upto = i === n - 1 ? span : (span * acc) / sum;
      out.push({
        deltaY: dir * (upto - done),
        delay: i > 0
          ? WHEEL_FRAME_MS * (0.7 + rng() * 0.6)
          : out.length // second flick onwards: pause a beat, like a person glancing at the screen and then flicking again
            ? 260 + rng() * 540
            : 20 + rng() * 60,
      });
      done = upto;
    }
    left -= span;
  }
  return out;
}

export const SHIFT = { key: 'Shift', code: 'ShiftLeft', vk: 16 };
export const MOD_SHIFT = 8;
