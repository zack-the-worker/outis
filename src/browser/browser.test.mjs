// Pure tests for the humanize layer: no Chrome is opened, only the trajectory generators, key map and typing rhythm are checked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Browser, ToolError, mousePath, moveDuration, readingDrift, charToKey, typeDelay, typeable,
  wheelDeltas, qwertyNeighbor, typoPlan, TYPO_RATE_DEFAULT, coordHint, openedTabsNote,
} from './browser.mjs';

// Deterministic RNG so the tests do not depend on luck.
function lcg(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// Distance from a point to the from-to straight line: used to measure how curved a trajectory is.
const deviation = (p, from, to) => {
  const dx = to.x - from.x, dy = to.y - from.y;
  return Math.abs(dy * (p.x - from.x) - dx * (p.y - from.y)) / Math.hypot(dx, dy);
};

test('mousePath: many points, ends exactly at the target, no NaN', () => {
  const from = { x: 30, y: 500 }, to = { x: 640, y: 180 };
  const pts = mousePath(from, to, { rng: lcg(7) });
  assert.ok(pts.length > 10, `needs many steps, got ${pts.length}`);
  for (const p of pts) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && p.delay > 0);
  assert.deepEqual({ x: pts.at(-1).x, y: pts.at(-1).y }, to);
});

test('mousePath: is a curve, not a straight line', () => {
  const from = { x: 0, y: 0 }, to = { x: 500, y: 400 };
  const pts = mousePath(from, to, { rng: lcg(3) });
  const maxDev = Math.max(...pts.map((p) => deviation(p, from, to)));
  assert.ok(maxDev > 5, `largest deviation is only ${maxDev.toFixed(2)}px, still looks like a straight line`);
});

test('mousePath: uneven speed (long and short steps differ)', () => {
  const from = { x: 10, y: 10 }, to = { x: 700, y: 420 };
  const pts = mousePath(from, to, { rng: lcg(11) });
  const steps = pts.slice(1).map((p, i) => Math.hypot(p.x - pts[i].x, p.y - pts[i].y));
  const avg = steps.reduce((a, b) => a + b) / steps.length;
  assert.ok(Math.max(...steps) > avg * 1.4, 'the longest step must clearly exceed the average');
  assert.ok(Math.min(...steps) < avg * 0.6, 'the shortest step must clearly be below the average');
});

test('mousePath: same seed gives the same result, different seed gives a different one', () => {
  const a = mousePath({ x: 0, y: 0 }, { x: 300, y: 300 }, { rng: lcg(5) });
  const b = mousePath({ x: 0, y: 0 }, { x: 300, y: 300 }, { rng: lcg(5) });
  const c = mousePath({ x: 0, y: 0 }, { x: 300, y: 300 }, { rng: lcg(6) });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('mousePath: a target at the current position still returns a valid point', () => {
  const pts = mousePath({ x: 100, y: 100 }, { x: 100, y: 100 }, { rng: lcg(2) });
  assert.equal(pts.length, 1);
  assert.deepEqual({ x: pts[0].x, y: pts[0].y }, { x: 100, y: 100 });
});

test('charToKey: lowercase, uppercase, digits, punctuation', () => {
  assert.deepEqual(charToKey('a'), { key: 'a', code: 'KeyA', vk: 65, text: 'a', shift: false });
  assert.deepEqual(charToKey('T'), { key: 'T', code: 'KeyT', vk: 84, text: 'T', shift: true });
  assert.deepEqual(charToKey('5'), { key: '5', code: 'Digit5', vk: 53, text: '5', shift: false });
  assert.deepEqual(charToKey(' '), { key: ' ', code: 'Space', vk: 32, text: ' ', shift: false });
  assert.deepEqual(charToKey('.'), { key: '.', code: 'Period', vk: 190, text: '.', shift: false });
});

test('charToKey: characters that need Shift sit on their own physical key', () => {
  assert.deepEqual(charToKey('!'), { key: '!', code: 'Digit1', vk: 49, text: '!', shift: true });
  assert.deepEqual(charToKey('?'), { key: '?', code: 'Slash', vk: 191, text: '?', shift: true });
  assert.deepEqual(charToKey('@'), { key: '@', code: 'Digit2', vk: 50, text: '@', shift: true });
  assert.deepEqual(charToKey(':'), { key: ':', code: 'Semicolon', vk: 186, text: ':', shift: true });
});

test('charToKey: every US character has its own code and vk, no cross-collisions', () => {
  const all = [...'abcdefghijklmnopqrstuvwxyz0123456789`-=[]', '\\', ...';\',./~!@#$%^&*()_+{}|:"<>?'];
  const seen = new Map();
  for (const ch of all) {
    const k = charToKey(ch);
    assert.ok(k, `missing map for "${ch}"`);
    assert.equal(k.text, ch);
    const id = `${k.code}/${k.shift}`;
    assert.ok(!seen.has(id), `"${ch}" collides on a key with "${seen.get(id)}"`);
    seen.set(id, ch);
  }
});

test('charToKey: characters outside the US keyboard return null so the caller uses the fallback path', () => {
  for (const ch of [...'Thảo mèo con đường']) { // lang-exempt: Vietnamese letters are the input being tested
    if (/[a-zA-Z ]/.test(ch)) continue;
    assert.equal(charToKey(ch), null, `"${ch}" must not map straight to a US key`);
  }
  assert.equal(charToKey('語'), null);
  assert.equal(charToKey('é'), null); // lang-exempt: accented letter is the input being tested
});

test('typeable: a string with a character outside the US keyboard must be inserted whole, not typed key by key', () => {
  assert.equal(typeable('hello world 123!'), true);
  assert.equal(typeable(''), true, 'an empty string has nothing to insert');
  assert.equal(typeable('meo con'), true, 'Vietnamese without diacritics can still be typed with real keys');
  assert.equal(typeable('mèo con'), false); // lang-exempt: accented Vietnamese is the input being tested
  assert.equal(typeable('Xin chào'), false, 'one accented letter sends the whole string to insertText'); // lang-exempt: accented Vietnamese is the input being tested
  assert.equal(typeable('日本語'), false);
});

test('typeDelay: typing rhythm is uneven and within the range of a real person', () => {
  const rng = lcg(42);
  const delays = Array.from({ length: 400 }, () => typeDelay('a', { rng }));
  const uniq = new Set(delays);
  assert.ok(uniq.size > 100, `only ${uniq.size} distinct values, too regular`);
  const mean = delays.reduce((a, b) => a + b) / delays.length;
  const sd = Math.sqrt(delays.reduce((a, b) => a + (b - mean) ** 2, 0) / delays.length);
  // The spread must be large enough: a rhythm around one fixed number is the clearest machine tell.
  assert.ok(sd / mean > 0.25, `coefficient of variation is only ${(sd / mean).toFixed(2)}, rhythm too regular`);
  assert.ok(Math.min(...delays) > 10 && Math.max(...delays) < 2001);
  const sorted = [...delays].sort((a, b) => a - b);
  const median = sorted[200];
  assert.ok(median > 60 && median < 180, `median ${median}ms does not look like a person typing`);
  // Lognormal is right-skewed: the upper tail must be farther from the median than the lower tail.
  assert.ok(sorted.at(-20) - median > median - sorted[20], 'distribution must be right-skewed, not symmetric');
});

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

test('wheelDeltas: sums to exactly the distance to scroll, no NaN', () => {
  for (const [total, seed] of [[120, 1], [700, 2], [1850, 3], [-640, 4]]) {
    const es = wheelDeltas(total, { rng: lcg(seed) });
    for (const e of es) assert.ok(Number.isFinite(e.deltaY) && e.delay > 0, `${total}: ${JSON.stringify(e)}`);
    assert.ok(Math.abs(sum(es.map((e) => e.deltaY)) - total) < 1e-6, `${total} scroll came up short`);
  }
});

test('wheelDeltas: many small events, not one jump', () => {
  const es = wheelDeltas(700, { rng: lcg(13) });
  assert.ok(es.length > 20, `only ${es.length} events, a real trackpad generates dozens`);
  assert.ok(Math.max(...es.map((e) => e.deltaY)) < 80, 'one event must not take the whole distance');
  // About one frame apart: a hundred ms per event is the rhythm of PageDown.
  const gaps = es.slice(1).map((e) => e.delay);
  assert.ok(Math.max(...gaps) < 40 && Math.min(...gaps) > 5);
});

test('wheelDeltas: amplitude rises then decays like inertia', () => {
  const delays = wheelDeltas(700, { rng: lcg(21) }).map((e) => e.deltaY);
  const peak = Math.max(...delays);
  assert.ok(delays.indexOf(peak) < delays.length / 2, 'the peak must be in the first half, while the finger is still pushing');
  const tail = delays.slice(-3);
  assert.ok(sum(tail) / 3 < peak * 0.25, 'the tail must be much smaller than the peak');
  assert.ok(sum(delays.slice(0, 3)) / 3 < peak * 0.6, 'the start of the series must be smaller than the peak, no instant jump');
});

test('wheelDeltas: the deltas are not all equal', () => {
  const delays = wheelDeltas(700, { rng: lcg(8) }).map((e) => e.deltaY);
  assert.equal(new Set(delays.map((d) => d.toFixed(3))).size, delays.length, 'no delta may equal another delta');
  const mean = sum(delays) / delays.length;
  const sd = Math.sqrt(sum(delays.map((d) => (d - mean) ** 2)) / delays.length);
  assert.ok(sd / mean > 0.3, `coefficient of variation is only ${(sd / mean).toFixed(2)}, series too regular`);
});

test('wheelDeltas: scrolling up makes every delta negative', () => {
  const es = wheelDeltas(-500, { rng: lcg(5) });
  assert.ok(es.every((e) => e.deltaY < 0), 'a positive delta while scrolling up makes the page jerk backwards');
  assert.ok(Math.abs(sum(es.map((e) => e.deltaY)) + 500) < 1e-6);
});

test('wheelDeltas: a long distance is split into several flicks with pauses between', () => {
  const es = wheelDeltas(5000, { rng: lcg(17) });
  const pauses = es.filter((e) => e.delay > 200);
  assert.ok(pauses.length >= 3, `only ${pauses.length} pauses, one flick cannot cover 5000px`);
  assert.ok(Math.abs(sum(es.map((e) => e.deltaY)) - 5000) < 1e-6);
});

test('wheelDeltas: a negligible distance sends nothing', () => {
  for (const bad of [0, 0.4, -0.4, NaN]) assert.deepEqual(wheelDeltas(bad, { rng: lcg(1) }), []);
});

test('typeDelay: longer pause after a space and after punctuation', () => {
  const mean = (prev, seed) => {
    const rng = lcg(seed);
    const delays = Array.from({ length: 500 }, () => typeDelay(prev, { rng }));
    return delays.reduce((a, b) => a + b) / delays.length;
  };
  const letter = mean('a', 9);
  assert.ok(mean(' ', 9) > letter + 40, 'after a space it must pause longer');
  assert.ok(mean('.', 9) > letter + 150, 'after a full stop it must pause longer still');
});

// ---------------------------------------------------------------------------
// Mouse: time budget, wandering while reading, remembering position
// ---------------------------------------------------------------------------

test('moveDuration: per Fitts — farther takes longer, a smaller target takes longer, but not linearly', () => {
  const fixed = () => 0.5; // drop the random part for a clean comparison
  const near = moveDuration(150, 60, { rng: fixed });
  const far = moveDuration(600, 60, { rng: fixed });
  assert.ok(far > near, 'going farther must take longer');
  assert.ok(far < near * 2, `4x the distance but ${(far / near).toFixed(2)}x as long: still linear`);
  assert.ok(moveDuration(400, 20, { rng: fixed }) > moveDuration(400, 200, { rng: fixed }), 'a smaller target must be pointed at more slowly');
});

test('mousePath: number of points and total time stay within the budget of one click', () => {
  // Each point is a CDP round-trip; no distance may exceed the cap, even an absurdly long one.
  for (const [dist, seed] of [[40, 1], [200, 2], [600, 3], [2000, 4], [6000, 5]]) {
    const pts = mousePath({ x: 0, y: 0 }, { x: dist, y: 0 }, { rng: lcg(seed) });
    assert.ok(pts.length <= 30, `${dist}px: ${pts.length} points, too many CDP commands for one click`);
    const ms = pts.reduce((a, p) => a + p.delay, 0);
    assert.ok(ms < 460, `${dist}px: trajectory took ${Math.round(ms)}ms, slower than the 200–400ms budget`);
  }
});

test('mousePath: a wide target is reached faster than a narrow one over the same distance', () => {
  const ms = (width, seed) => mousePath({ x: 0, y: 0 }, { x: 500, y: 0 }, { rng: lcg(seed), width })
    .reduce((a, p) => a + p.delay, 0);
  let wide = 0, narrow = 0;
  for (let seed = 1; seed <= 20; seed++) {
    wide += ms(300, seed);
    narrow += ms(16, seed);
  }
  assert.ok(narrow > wide, `a 16px target (${Math.round(narrow)}ms) must be slower than a 300px target (${Math.round(wide)}ms)`);
});

test('readingDrift: many points, inside the viewport, with pauses between legs', () => {
  const vp = { width: 1200, height: 760 };
  const pts = readingDrift({ x: 600, y: 400 }, { ...vp, rng: lcg(4), hops: 3 });
  assert.ok(pts.length > 15, `only ${pts.length} points for 3 legs`);
  for (const p of pts) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && p.delay > 0);
    assert.ok(p.x >= 0 && p.x <= vp.width && p.y >= 0 && p.y <= vp.height, `point ${p.x},${p.y} is outside the viewport`);
  }
  // Each leg starts with a long pause: that is when it is reading and the hand does not move.
  const dwell = pts.filter((p) => p.delay > 300);
  assert.equal(dwell.length, 3, `needs exactly 3 pauses, got ${dwell.length}`);
});

test('readingDrift: does not stray far from where it stands and is not a straight line', () => {
  const start = { x: 500, y: 350 };
  const pts = readingDrift(start, { width: 1200, height: 760, rng: lcg(9), hops: 2 });
  const end = pts.at(-1);
  assert.ok(Math.hypot(end.x - start.x, end.y - start.y) < 900, 'wandering while reading must not fly across the screen');
  const maxDev = Math.max(...pts.map((p) => deviation(p, start, end)));
  assert.ok(maxDev > 2, `largest deviation ${maxDev.toFixed(2)}px, still a straight line`);
});

test('readingDrift: hops default to random but there is always at least one leg', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const pts = readingDrift({ x: 300, y: 300 }, { width: 1000, height: 700, rng: lcg(seed) });
    assert.ok(pts.length > 4, `seed ${seed}: only ${pts.length} points`);
  }
});

// Fake CDP: records every command sent and every pause, opens no Chrome and does not really wait.
//
// `replies` is a method -> return value table (or a function taking params/sessionId). `settle` is replaced
// by a recorder: the real one asks readyState in a loop with a real `sleep`, and the test has
// nothing to wait for yet would lose 15 seconds each time.
function fakeBrowser(seed = 1, replies = {}) {
  const b = new Browser();
  b.sent = [];
  b.waited = [];
  b.settled = [];
  b.rng = lcg(seed);
  b.clock = async (ms) => { b.waited.push(ms); };
  b.settle = async (sessionId) => { b.settled.push(sessionId); return true; };
  b.cdp = {
    send: async (method, params = {}, sessionId) => {
      b.sent.push({ method, params, sessionId });
      if (method in replies) {
        const r = replies[method];
        const v = typeof r === 'function' ? r(params, sessionId) : r;
        if (v instanceof Error) throw v;
        return v;
      }
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1200, clientHeight: 800 } };
      if (method === 'DOM.resolveNode') return { object: { objectId: `OBJ-${params.backendNodeId}` } };
      if (method === 'DOM.getContentQuads') return quad(300, 400);
      return {};
    },
    once: async () => null,
  };
  b.page = async () => ({ sessionId: 'S1', targetId: 'T1', url: 'https://x.test/', title: 'x' });
  // `Browser.open` is what builds these tables; the test does not open Chrome so it must build them itself.
  b.frameByNo = new Map();
  b.frameNo = new Map();
  b.oopifs = new Map();
  return b;
}

// A rectangle for DOM.getContentQuads: 4 vertices clockwise.
const quad = (x, y, w = 80, h = 24) => ({ quads: [[x, y, x + w, y, x + w, y + h, x, y + h]] });
const fnCalls = (b) => b.sent.filter((s) => s.method === 'Runtime.callFunctionOn');
const presses = (b) => b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent' && s.params.type === 'mousePressed');

// A ref in a cross-site iframe: frame number 1, under an <iframe> tag at coordinates (50, 60) of the parent page.
function withFrame(b) {
  b.frameByNo.set(1, { no: 1, url: 'https://ads.test/', sessionId: 'FS1', frameId: null, chain: [{ frameId: 'F1', parent: 'S1' }] });
  return b;
}

const moves = (b) => b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent' && s.params.type === 'mouseMoved');

test('moveMouse: sends real mousemoves and remembers position between two calls', async () => {
  const b = fakeBrowser(3);
  await b.moveMouse({ x: 400, y: 300 }, 'S1');
  const first = moves(b);
  assert.ok(first.length > 5, `only ${first.length} mousemoves`);
  assert.deepEqual({ x: first.at(-1).params.x, y: first.at(-1).params.y }, { x: 400, y: 300 });
  assert.deepEqual(b.pointer, { x: 400, y: 300 });

  b.sent = [];
  await b.moveMouse({ x: 900, y: 600 }, 'S1');
  const second = moves(b);
  // The next call starts exactly where the last one stopped: no jump in the event stream.
  const start = second[0].params;
  assert.ok(Math.hypot(start.x - 400, start.y - 300) < 30, `jumped ${Math.round(Math.hypot(start.x - 400, start.y - 300))}px from the old spot`);
  assert.deepEqual({ x: second.at(-1).params.x, y: second.at(-1).params.y }, { x: 900, y: 600 });
});

test('moveMouse: when the mouse position is unknown it does not start from (0,0)', async () => {
  const b = fakeBrowser(5);
  await b.moveMouse({ x: 640, y: 400 }, 'S1');
  const first = moves(b)[0].params;
  assert.ok(Math.hypot(first.x, first.y) > 50, 'every click starting from the top-left corner is a machine tell');
});

test('drift: only wanders, no mousePressed/mouseReleased at all', async () => {
  const b = fakeBrowser(7);
  b.page = async () => ({ sessionId: 'S1' });
  const r = await b.drift({ hops: 2 });
  assert.ok(r.moves > 8, `only ${r.moves} steps`);
  assert.equal(moves(b).length, r.moves);
  for (const s of b.sent) {
    assert.notEqual(s.params.type, 'mousePressed', 'clicking while wandering to read is a mis-click on the page');
    assert.notEqual(s.params.type, 'mouseReleased');
  }
  assert.deepEqual({ x: Math.round(b.pointer.x), y: Math.round(b.pointer.y) }, { x: r.x, y: r.y });
});

// ---------------------------------------------------------------------------
// Keyboard: typing a mistake then fixing it
// ---------------------------------------------------------------------------

// Stitches the key plan back into the string the input box actually receives.
const applyPlan = (plan) => plan.reduce((acc, s) => (s.back ? acc.slice(0, -1) : acc + s.ch), '');

test('qwertyNeighbor: the wrong key is always a neighbouring key, not a random character', () => {
  const near = { g: 'fhtyvb', a: 'qwsz', s: 'qweadzxc', m: 'jkn', q: 'wa' };
  for (const [ch, allowed] of Object.entries(near)) {
    const rng = lcg(ch.charCodeAt(0));
    for (let i = 0; i < 40; i++) {
      const got = qwertyNeighbor(ch, rng);
      assert.ok(allowed.includes(got), `"${ch}" was mistyped as "${got}", not a neighbouring key`);
    }
  }
});

test('qwertyNeighbor: keeps case, and digits/punctuation are never mistyped', () => {
  const rng = lcg(3);
  for (let i = 0; i < 20; i++) {
    const up = qwertyNeighbor('T', rng);
    assert.equal(up, up.toUpperCase(), 'mistyping an uppercase letter must give an uppercase letter');
    assert.ok('rfgyh'.includes(up.toLowerCase()));
  }
  for (const ch of ['5', ' ', '.', '@', '-']) assert.equal(qwertyNeighbor(ch, rng), null, `"${ch}" must not be mistyped`);
});

test('typoPlan: rate 0 is never wrong, however many times it runs', () => {
  const text = 'the quick brown fox jumps over the lazy dog';
  for (let seed = 1; seed <= 50; seed++) {
    const plan = typoPlan(text, { rng: lcg(seed), rate: 0 });
    assert.equal(plan.length, text.length);
    assert.ok(plan.every((s) => !s.back && !s.wrong), `seed ${seed} has a typo despite rate 0`);
    assert.equal(applyPlan(plan), text);
  }
  // The module default must also be off: see the reason in browser.mjs.
  assert.equal(TYPO_RATE_DEFAULT, 0);
  assert.ok(typoPlan(text, { rng: lcg(1) }).every((s) => !s.back));
});

test('typoPlan: each typo is a triple of neighbouring key + Backspace + correct character', () => {
  const text = 'password';
  const plan = typoPlan(text, { rng: lcg(12), rate: 1 });
  assert.equal(plan.length, text.length * 3, 'at rate 1 every character is mistyped once');
  for (let i = 0; i < text.length; i++) {
    const [wrong, back, fix] = plan.slice(i * 3, i * 3 + 3);
    assert.equal(wrong.wrong, true);
    assert.notEqual(wrong.ch, text[i], 'a "mistake" equal to the character to type is not a typo');
    assert.ok(qwertyNeighbor(text[i], () => 0) !== null);
    assert.equal(back.back, true);
    assert.deepEqual(fix, { ch: text[i], fix: true });
  }
});

test('typoPlan: the final result is always the original string, for every rate and seed', () => {
  const texts = ['hello world', 'Thao 123 ok!', 'a', 'sb-stealth test, run 7 times.'];
  for (const text of texts) {
    for (const rate of [0.05, 0.3, 1]) {
      for (let seed = 1; seed <= 15; seed++) {
        const plan = typoPlan(text, { rng: lcg(seed), rate });
        assert.equal(applyPlan(plan), text, `"${text}" rate=${rate} seed=${seed} produced the wrong string`);
      }
    }
  }
});

test('typoPlan: a low rate gives rare typos, a high rate gives many', () => {
  const text = 'the quick brown fox jumps over the lazy dog'.repeat(4);
  const count = (rate) => {
    let n = 0;
    for (let seed = 1; seed <= 20; seed++) n += typoPlan(text, { rng: lcg(seed), rate }).filter((s) => s.back).length;
    return n / (20 * text.length);
  };
  const low = count(0.02);
  assert.ok(low > 0.005 && low < 0.045, `measured rate ${low.toFixed(3)}, far from 0.02`);
  assert.ok(count(0.2) > low * 4, 'a high rate must clearly produce more typos');
});

const keyEvents = (b) => b.sent.filter((s) => s.method === 'Input.dispatchKeyEvent');
// The string the input box receives, rebuilt from the very key events that were sent.
const typedText = (b) => keyEvents(b)
  .filter((s) => s.params.type === 'keyDown' || (s.params.type === 'rawKeyDown' && s.params.code === 'Backspace'))
  .reduce((acc, s) => (s.params.code === 'Backspace' ? acc.slice(0, -1) : acc + (s.params.text ?? '')), '');

test('typeKeys: with typos off there is no Backspace', async () => {
  const b = fakeBrowser(2);
  await b.typeKeys('hello world', 'S1');
  assert.equal(keyEvents(b).filter((s) => s.params.code === 'Backspace').length, 0);
  assert.equal(typedText(b), 'hello world');
});

test('typeKeys: with typos on there are Backspaces yet the final string is still right', async () => {
  const b = fakeBrowser(6);
  await b.typeKeys('stealth browser', 'S1', { typoRate: 0.5 });
  const backs = keyEvents(b).filter((s) => s.params.code === 'Backspace');
  assert.ok(backs.length > 0, 'at rate 0.5 and not one mistake');
  // Every Backspace must have a keyUp with it: a key pressed and never released is something a real keyboard does not do.
  assert.equal(backs.filter((s) => s.params.type === 'keyUp').length, backs.length / 2);
  assert.equal(typedText(b), 'stealth browser');
});

test('typeKeys: hesitates a beat before deleting, then retypes quickly', async () => {
  const b = fakeBrowser(6);
  b.waits = [];
  // Record the pause RIGHT BEFORE each key event to know which pause goes with which key.
  const sends = [];
  const origin = b.cdp.send;
  b.cdp.send = async (method, params) => {
    if (method === 'Input.dispatchKeyEvent') sends.push({ params, waitedBefore: b.waited.at(-1) });
    return origin(method, params);
  };
  await b.typeKeys('neighbour', 'S1', { typoRate: 1 });
  const before = sends.filter((s) => s.params.type === 'rawKeyDown' && s.params.code === 'Backspace').map((s) => s.waitedBefore);
  assert.ok(before.length >= 5, `only ${before.length} deletions`);
  assert.ok(Math.min(...before) > 200, `smallest pause before Backspace ${Math.round(Math.min(...before))}ms, no different from normal typing`);
  // Normal typing rhythm is around 100ms, so the hesitation must be clearly visible.
  const normal = Array.from({ length: 200 }, () => typeDelay('a', { rng: lcg(1) }));
  assert.ok(Math.min(...before) > normal.reduce((a, c) => a + c, 0) / normal.length, 'must be slower than the average typing rhythm');
});

test('typeText: the insertText path never inserts typos, even when turned all the way up', async () => {
  const b = fakeBrowser(4);
  await b.typeText('Thảo mèo con. Xin chào, World!', 'S1', { typoRate: 1 }); // lang-exempt: accented Vietnamese text is the input being tested
  const inserts = b.sent.filter((s) => s.method === 'Input.insertText');
  assert.equal(inserts.length, 1, 'a string with accents must go in exactly one command');
  assert.equal(inserts[0].params.text, 'Thảo mèo con. Xin chào, World!'); // lang-exempt: accented Vietnamese text is the input being tested
  assert.equal(keyEvents(b).length, 0, 'there must be no keys, so no wrong keys either');
});

test('typeText: an ASCII string still goes through the key-by-key path', async () => {
  const b = fakeBrowser(8);
  await b.typeText('plain ascii', 'S1');
  assert.equal(b.sent.filter((s) => s.method === 'Input.insertText').length, 0);
  assert.equal(typedText(b), 'plain ascii');
});

test('typoPlan: digits and punctuation are never mistyped, even at rate 1', () => {
  // A wrong digit, even shown for only 300ms, could land in an OTP box, an amount box, a date box.
  const text = '0123456789 .,!?-@ 4242424242424242';
  for (let seed = 1; seed <= 25; seed++) {
    const plan = typoPlan(text, { rng: lcg(seed), rate: 1 });
    assert.equal(plan.length, text.length, `seed ${seed}: typo on a digit/punctuation`);
    assert.equal(applyPlan(plan), text);
  }
});

// --- JS dialogs -------------------------------------------------------------
//
// alert/confirm/prompt completely block Chrome's rendering process: every CDP command after that
// never gets a reply, while `send` has no timeout. Measured on Chrome 158:
// one alert() makes click and getFullAXTree hang forever, taking the whole profile with it.

test('dialog: alert and beforeunload are accepted, confirm and prompt are declined', async () => {
  for (const [type, accept] of [
    ['alert', true],
    ['beforeunload', true],
    ['confirm', false],
    ['prompt', false],
  ]) {
    const b = fakeBrowser();
    await b.handleDialog({ type, message: 'Delete permanently?' }, 'S1');
    const g = b.sent.find((s) => s.method === 'Page.handleJavaScriptDialog');
    assert.ok(g, `${type}: must answer, not answering means a hang`);
    assert.equal(g.params.accept, accept, type);
  }
});

test('dialog: the snapshot says it once then forgets, because it is just-happened news', async () => {
  const b = fakeBrowser();
  await b.handleDialog({ type: 'confirm', message: 'Delete permanently?' }, 'S1');
  assert.deepEqual(b.lastDialog, { type: 'confirm', message: 'Delete permanently?', answered: 'Cancel' });

  // Replace the two page-dependent snapshot functions, keeping only the string-building part.
  b.page = async () => ({ sessionId: 'S1', targetId: 'T1' });
  b.axTrees = async () => [{ frame: null, nodes: [] }];
  b.pages = async () => [{ targetId: 'T1', title: 'Page', url: 'https://x.test/' }];

  const s1 = await b.snapshot();
  assert.match(s1, /JavaScript confirm \("Delete permanently\?"\).*Cancel/);
  const s2 = await b.snapshot();
  assert.doesNotMatch(s2, /JavaScript confirm/, 'the next read does not repeat it');
});

test('dialog: a failed answer is not thrown back at the caller', async () => {
  const b = fakeBrowser();
  b.cdp.send = async () => { throw new Error('CDP connection closed'); };
  await assert.doesNotReject(() => b.handleDialog({ type: 'alert', message: 'x' }, 'S1'));
});

// ---------------------------------------------------------------------------
// Basic web actions: hover, focus, select, checkbox, upload, drag and drop,
// reload/forward, reading attributes, running JS
//
// Every method that takes a ref must work with BOTH an iframe ref ("f1-42"): backendDOMNodeId only
// has meaning in the process that produced it, so sending to the wrong session acts on the wrong node.
// Tried for real on Chrome 158 with an OOPIF (127.0.0.1 embedded in localhost).
// ---------------------------------------------------------------------------

test('hover: follows a mouse trajectory and stops exactly on the element, clicks nothing', async () => {
  const b = fakeBrowser(3, { 'DOM.getContentQuads': quad(600, 300, 120, 40) });
  const r = await b.hover(5);
  const ms = moves(b);
  assert.ok(ms.length > 5, `only ${ms.length} mousemoves: wandering where the pointer appears straight on the button is a machine tell`);
  assert.deepEqual({ x: ms.at(-1).params.x, y: ms.at(-1).params.y }, { x: 660, y: 320 });
  assert.deepEqual(r, { x: 660, y: 320 });
  for (const s of b.sent) assert.notEqual(s.params.type, 'mousePressed', 'clicking on hover is a mis-click');
});

test('hover: a ref in an iframe adds the <iframe> tag position, the event still goes to the tab session', async () => {
  const b = withFrame(fakeBrowser(4, {
    'DOM.getFrameOwner': { backendNodeId: 7 },
    'DOM.getContentQuads': (p, sid) => (sid === 'FS1' ? quad(10, 20) : quad(50, 60)),
  }));
  await b.hover('f1-42');
  const last = moves(b).at(-1);
  assert.deepEqual({ x: last.params.x, y: last.params.y }, { x: 100, y: 92 });
  assert.equal(last.sessionId, 'S1', 'the mouse event must go to the TAB session, not the frame\'s');
  // DOM commands are the opposite: they must go to the frame's own session.
  const scrolls = b.sent.filter((s) => s.method === 'DOM.scrollIntoViewIfNeeded');
  assert.equal(scrolls.at(-1).sessionId, 'FS1');
  assert.equal(scrolls.at(-1).params.backendNodeId, 42);
});

test('focus: sends DOM.focus to the right node, and the frame\'s own session', async () => {
  const b = fakeBrowser(1);
  await b.focus(9);
  assert.deepEqual(b.sent.at(-1), { method: 'DOM.focus', params: { backendNodeId: 9 }, sessionId: 'S1' });

  const f = withFrame(fakeBrowser(1));
  await f.focus('f1-42');
  assert.deepEqual(f.sent.at(-1), { method: 'DOM.focus', params: { backendNodeId: 42 }, sessionId: 'FS1' });
});

test('focus: a node that cannot take focus gives a readable error, not a raw CDP error', async () => {
  const b = fakeBrowser(1, { 'DOM.focus': new Error('DOM.focus: Element is not focusable') });
  await assert.rejects(() => b.focus(9), (e) => e instanceof ToolError && /cannot be focused/.test(e.message));
});

const SELECT_OK = { result: { value: { kind: 'ok', value: 'g', label: 'Green', index: 2 } } };

test('selectOption: does not click the <select>, and fires both input and change', async () => {
  const b = fakeBrowser(5, { 'Runtime.callFunctionOn': SELECT_OK });
  const r = await b.selectOption(7, { value: 'g' });
  assert.deepEqual(r, { value: 'g', label: 'Green' });
  // Clicking a <select> opens an OS-level popup: measured on Chrome 158, the popup does show up
  // in the AX tree but the <option> has no bounding box so it cannot be clicked.
  assert.equal(presses(b).length, 0, 'clicking a <select> opens the operating system popup and gets stuck there');
  const fn = fnCalls(b)[0].params.functionDeclaration;
  assert.match(fn, /new Event\('input', \{ bubbles: true \}\)/, 'without input React does not notice');
  assert.match(fn, /new Event\('change', \{ bubbles: true \}\)/, 'without change v-model does not notice');
  assert.match(fn, /selectedIndex/);
  // Still move the mouse to the box: keep the part of the behavioural trace that can be kept.
  assert.ok(moves(b).length > 5, 'selected an option without the pointer ever coming near the select box');
});

test('selectOption: a ref in an iframe runs in the frame\'s session', async () => {
  const b = withFrame(fakeBrowser(5, {
    'Runtime.callFunctionOn': SELECT_OK,
    'DOM.getFrameOwner': { backendNodeId: 7 },
    'DOM.getContentQuads': (p, sid) => (sid === 'FS1' ? quad(10, 20) : quad(50, 60)),
  }));
  await b.selectOption('f1-42', { label: 'Green' });
  const call = fnCalls(b)[0];
  assert.equal(call.sessionId, 'FS1');
  assert.equal(call.params.objectId, 'OBJ-42');
  assert.deepEqual(call.params.arguments, [{ value: null }, { value: 'Green' }]);
});

test('selectOption: when no option matches, lists the options that really exist', async () => {
  const b = fakeBrowser(5, {
    'Runtime.callFunctionOn': { result: { value: { kind: 'missing', total: 2, options: [{ value: 'r', label: 'Red' }, { value: 'g', label: 'Lime' }] } } },
  });
  await assert.rejects(() => b.selectOption(7, { label: 'Purple' }), (e) => {
    assert.ok(e instanceof ToolError);
    assert.match(e.message, /No option matching label "Purple"/);
    assert.match(e.message, /"Red" \(value "r"\), "Lime" \(value "g"\)/, 'must say what can be chosen, otherwise the model guesses blindly');
    return true;
  });
});

test('selectOption: the other refusals are all readable ToolErrors', async () => {
  const cases = [
    [{ kind: 'tag', tag: 'div' }, /not a <select>/],
    [{ kind: 'disabled' }, /is disabled/],
    [{ kind: 'optionDisabled', label: 'Lam' }, /Option "Lam" is disabled/],
  ];
  for (const [value, re] of cases) {
    const b = fakeBrowser(5, { 'Runtime.callFunctionOn': { result: { value } } });
    await assert.rejects(() => b.selectOption(7, { value: 'x' }), (e) => e instanceof ToolError && re.test(e.message));
  }
  const b = fakeBrowser(5);
  await assert.rejects(() => b.selectOption(7, {}), (e) => e instanceof ToolError && /needs either a value or a label/.test(e.message));
});

// The checkbox state is read twice (before and after the click): a prepared series of answers.
const checkReplies = (...states) => {
  let i = 0;
  return { 'Runtime.callFunctionOn': () => ({ result: { value: states[Math.min(i++, states.length - 1)] } }) };
};

test('setChecked: when the state is already right it does NOT click (clicking twice goes back to where it was)', async () => {
  const b = fakeBrowser(2, checkReplies({ kind: 'checkbox', checked: true, disabled: false }));
  assert.deepEqual(await b.setChecked(3, true), { changed: false, checked: true });
  assert.equal(presses(b).length, 0);
  assert.equal(moves(b).length, 0, 'if nothing changes there is no need to move the mouse there either');
});

test('setChecked: when the state differs it clicks exactly once, with the real mouse', async () => {
  const b = fakeBrowser(2, checkReplies(
    { kind: 'checkbox', checked: false, disabled: false },
    { kind: 'checkbox', checked: true, disabled: false },
  ));
  assert.deepEqual(await b.setChecked(3, true), { changed: true, checked: true });
  assert.equal(presses(b).length, 1);
  assert.ok(moves(b).length > 5, 'there must be a mouse trajectory like a real click');
  assert.equal(b.sent.filter((s) => s.params.type === 'mouseReleased').length, 1);
});

test('setChecked: if the state does not change after the click it says so, no false success', async () => {
  const b = fakeBrowser(2, checkReplies({ kind: 'checkbox', checked: false, disabled: false }));
  await assert.rejects(() => b.setChecked(3, true), (e) => e instanceof ToolError && /did not check it/.test(e.message));
});

test('setChecked: a radio cannot be unticked, and no meaningless click is sent', async () => {
  const b = fakeBrowser(2, checkReplies({ kind: 'radio', checked: true, disabled: false }));
  await assert.rejects(() => b.setChecked(3, false), (e) => e instanceof ToolError && /cannot be unchecked/.test(e.message));
  assert.equal(presses(b).length, 0);
});

test('setChecked: a disabled element or one that is not a checkbox is refused', async () => {
  const off = fakeBrowser(2, checkReplies({ kind: 'checkbox', checked: false, disabled: true }));
  await assert.rejects(() => off.setChecked(3, true), (e) => e instanceof ToolError && /is disabled/.test(e.message));
  const div = fakeBrowser(2, checkReplies({ kind: null, tag: 'div', type: '', role: '' }));
  await assert.rejects(() => div.setChecked(3, true), (e) => e instanceof ToolError && /not a checkbox, radio or switch/.test(e.message));
});

test('setChecked: a custom button using aria-checked can also be ticked', async () => {
  const b = fakeBrowser(2, checkReplies(
    { kind: 'switch', checked: false, disabled: false },
    { kind: 'switch', checked: true, disabled: false },
  ));
  assert.deepEqual(await b.setChecked(3, true), { changed: true, checked: true });
});

// upload: the ref must be the <input type=file> itself, not the pretty button overlaid on it.
const FILE_INPUT = { 'Runtime.callFunctionOn': { result: { value: { tag: 'input', type: 'file', multiple: true, disabled: false } } } };
const thisFile = import.meta.filename; // URL.pathname gives "/D:/..." on Windows, which is no file

test('upload: attaches the file to the input with DOM.setFileInputFiles, in the frame\'s own session', async () => {
  const b = withFrame(fakeBrowser(1, FILE_INPUT));
  assert.deepEqual(await b.upload('f1-42', [thisFile]), { files: 1 });
  const set = b.sent.find((s) => s.method === 'DOM.setFileInputFiles');
  assert.deepEqual(set, { method: 'DOM.setFileInputFiles', params: { files: [thisFile], backendNodeId: 42 }, sessionId: 'FS1' });
  // Clicks nothing: clicking a file input opens the operating system file chooser dialog.
  assert.equal(presses(b).length, 0);
});

test('upload: a file that does not exist stops BEFORE sending, because CDP accepts it without complaint', async () => {
  const b = fakeBrowser(1, FILE_INPUT);
  await assert.rejects(() => b.upload(5, ['/no/such/file.png']), (e) => e instanceof ToolError && /No such file: \/no\/such\/file\.png/.test(e.message));
  assert.equal(b.sent.filter((s) => s.method === 'DOM.setFileInputFiles').length, 0);
});

test('upload: the path must be absolute', async () => {
  const b = fakeBrowser(1, FILE_INPUT);
  await assert.rejects(() => b.upload(5, ['photo.png']), (e) => e instanceof ToolError && /must be absolute/.test(e.message));
  await assert.rejects(() => b.upload(5, []), (e) => e instanceof ToolError && /at least one file path/.test(e.message));
});

test('upload: a ref that is not <input type=file> points out what is wrong', async () => {
  const b = fakeBrowser(1, { 'Runtime.callFunctionOn': { result: { value: { tag: 'label', type: '', multiple: false, disabled: false } } } });
  await assert.rejects(() => b.upload(5, [thisFile]), (e) => e instanceof ToolError && /not a file input/.test(e.message));
});

test('upload: an input that takes one file but is given several says so immediately', async () => {
  const b = fakeBrowser(1, { 'Runtime.callFunctionOn': { result: { value: { tag: 'input', type: 'file', multiple: false, disabled: false } } } });
  await assert.rejects(() => b.upload(5, [thisFile, thisFile]), (e) => e instanceof ToolError && /accepts a single file/.test(e.message));
});

test('dragAndDrop: press at the source, many mousemoves HOLDING THE BUTTON, then release at the target', async () => {
  const b = fakeBrowser(9, {
    'DOM.getContentQuads': (p) => (p.backendNodeId === 11 ? quad(100, 100, 60, 60) : quad(700, 400, 120, 80)),
  });
  const r = await b.dragAndDrop(11, 22);
  const seq = b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent');
  const down = seq.findIndex((s) => s.params.type === 'mousePressed');
  const up = seq.findIndex((s) => s.params.type === 'mouseReleased');
  assert.ok(down >= 0 && up > down, 'there must be a press first and only then a release');
  const during = seq.slice(down + 1, up);
  assert.ok(during.length >= 5, `only ${during.length} steps between press and release: with one jump the page does not see anyone dragging`);
  for (const s of during) {
    assert.equal(s.params.type, 'mouseMoved');
    assert.equal(s.params.buttons, 1, 'a mousemove without buttons=1 is just the mouse passing across');
    assert.equal(s.params.button, 'left');
  }
  assert.deepEqual({ x: seq[down].params.x, y: seq[down].params.y }, { x: 130, y: 130 });
  assert.deepEqual({ x: seq[up].params.x, y: seq[up].params.y }, { x: 760, y: 440 });
  assert.deepEqual(r, { from: { x: 130, y: 130 }, to: { x: 760, y: 440 } });
});

test('dragAndDrop: pauses after pressing and before releasing', async () => {
  // Many libraries require moving past a px threshold before counting it as a drag, and need a few frames to run
  // dragover; press-fly-release in one go is a broken drag.
  const b = fakeBrowser(9, { 'DOM.getContentQuads': (p) => (p.backendNodeId === 11 ? quad(100, 100) : quad(700, 400)) });
  await b.dragAndDrop(11, 22);
  assert.ok(b.waited.some((ms) => ms >= 90), 'no pause long enough around the press/release');
});

test('reload: sends Page.reload then waits for the page to settle', async () => {
  const b = fakeBrowser(1);
  b.pointer = { x: 310, y: 240 };
  await b.reload();
  assert.deepEqual(b.sent.find((s) => s.method === 'Page.reload').params, { ignoreCache: false });
  assert.deepEqual(b.settled, ['S1']);
  // The page reloads but the person's hand stays where it was: forgetting the position means the next click has a jump.
  assert.deepEqual(b.pointer, { x: 310, y: 240 });
});

test('forward: goes to the next entry, and says so clearly at the end of history', async () => {
  const hist = (currentIndex) => ({
    'Page.getNavigationHistory': { currentIndex, entries: [{ id: 10 }, { id: 11 }, { id: 12 }] },
  });
  const b = fakeBrowser(1, hist(1));
  await b.forward();
  assert.deepEqual(b.sent.find((s) => s.method === 'Page.navigateToHistoryEntry').params, { entryId: 12 });
  assert.deepEqual(b.settled, ['S1']);

  const end = fakeBrowser(1, hist(2));
  await assert.rejects(() => end.forward(), (e) => e instanceof ToolError && /no next page/.test(e.message));
  assert.equal(end.sent.filter((s) => s.method === 'Page.navigateToHistoryEntry').length, 0);
});

test('attrOf: reads a real attribute, returns null when absent', async () => {
  const b = fakeBrowser(1, {
    'DOM.describeNode': { node: { attributes: ['href', '/login', 'class', 'btn big', 'data-id', '7'] } },
  });
  assert.equal(await b.attrOf(5, 'href'), '/login');
  assert.equal(await b.attrOf(5, 'data-id'), '7');
  assert.equal(await b.attrOf(5, 'rel'), null);
  assert.equal(b.sent.at(-1).sessionId, 'S1');
});

test('attrOf: value and checked read the LIVE property, not the initial value in the HTML', async () => {
  // With <input value="old"> where the person just typed "new", getAttribute still returns "old" — almost always the
  // wrong answer to the question the model is asking.
  const b = fakeBrowser(1, { 'Runtime.callFunctionOn': { result: { value: 'new' } } });
  assert.equal(await b.attrOf(5, 'value'), 'new');
  assert.equal(b.sent.filter((s) => s.method === 'DOM.describeNode').length, 0);
  assert.deepEqual(fnCalls(b)[0].params.arguments, [{ value: 'value' }]);
});

test('attrOf: a string that is too long is cut, because it goes straight into the model\'s context', async () => {
  const long = 'data:image/png;base64,'.concat('A'.repeat(50000));
  const b = fakeBrowser(1, { 'DOM.describeNode': { node: { attributes: ['src', long] } } });
  const got = await b.attrOf(5, 'src');
  assert.ok(got.length < 2100, `returned ${got.length} characters`);
  assert.match(got, /…\[50022 chars\]$/);
});

test('attrOf: a node that has vanished gives an error telling you to take a fresh snapshot', async () => {
  const b = fakeBrowser(1, { 'DOM.describeNode': new Error('DOM.describeNode: Could not find node') });
  await assert.rejects(() => b.attrOf(5, 'href'), (e) => e instanceof ToolError && /Call outis_snapshot/.test(e.message));
  await assert.rejects(() => b.attrOf(5, ''), (e) => e instanceof ToolError && /needs an attribute name/.test(e.message));
});

test('evaluate: returns the value, runs awaitPromise and returnByValue', async () => {
  const b = fakeBrowser(1, { 'Runtime.evaluate': { result: { value: 'sbtest' } } });
  assert.equal(await b.evaluate('document.title'), 'sbtest');
  const p = b.sent.find((s) => s.method === 'Runtime.evaluate').params;
  assert.equal(p.returnByValue, true);
  assert.equal(p.awaitPromise, true, 'without waiting for the promise every await in the page returns [object Promise]');
  assert.match(p.expression, /document\.title/);
});

test('evaluate: with a ref the element enters the expression as el, in its own frame', async () => {
  const b = withFrame(fakeBrowser(1, { 'Runtime.callFunctionOn': { result: { value: 'button' } } }));
  assert.equal(await b.evaluate('el.textContent', { ref: 'f1-42' }), 'button');
  const call = fnCalls(b)[0];
  assert.equal(call.sessionId, 'FS1', 'running in the main frame does not see the iframe\'s element');
  assert.equal(call.params.objectId, 'OBJ-42');
  assert.deepEqual(call.params.arguments, [{ objectId: 'OBJ-42' }]);
  assert.match(call.params.functionDeclaration, /^async function \(el\)/);
  assert.match(call.params.functionDeclaration, /el\.textContent/);
  // Release the objectId, otherwise every call keeps a reference to a detached DOM.
  assert.ok(b.sent.some((s) => s.method === 'Runtime.releaseObject' && s.params.objectId === 'OBJ-42'));
});

test('evaluate: written as a function body (with return) it runs as a body rather than making the model fix the syntax', async () => {
  let n = 0;
  const b = fakeBrowser(1, { 'Runtime.evaluate': () => (n++, { result: { value: 42 } }) });
  assert.equal(await b.evaluate('const a = 40; return a + 2'), 42);
  // The expression form does not parse, which is found in Node, so the page sees one call: the body form.
  assert.equal(n, 1, 'the page must be asked exactly once');
});

test('evaluate: a syntax error the page reports still falls back to the body form', async () => {
  // Node and Chrome may disagree on new syntax; the page's own SyntaxError keeps the fallback working.
  let n = 0;
  const b = fakeBrowser(1, {
    'Runtime.evaluate': () => (n++ === 0
      ? { exceptionDetails: { exception: { className: 'SyntaxError', description: 'SyntaxError: Unexpected token' } } }
      : { result: { value: 7 } }),
  });
  assert.equal(await b.evaluate('7'), 7);
  assert.equal(n, 2, 'must retry exactly once');
});

test('evaluate: a JS error in the page becomes a one-line ToolError, not a whole stack', async () => {
  const b = fakeBrowser(1, {
    'Runtime.evaluate': {
      exceptionDetails: { exception: { className: 'TypeError', description: 'TypeError: x is not a function\n    at <anonymous>:1:1\n    at eval' } },
    },
  });
  await assert.rejects(() => b.evaluate('x()'), (e) => {
    assert.ok(e instanceof ToolError);
    assert.equal(e.message, 'JavaScript error in the page: TypeError: x is not a function');
    return true;
  });
  const empty = fakeBrowser(1);
  await assert.rejects(() => empty.evaluate('   '), (e) => e instanceof ToolError && /needs a JavaScript expression/.test(e.message));
});

test('evaluate: undefined comes back as null, because undefined does not survive JSON', async () => {
  const b = fakeBrowser(1, { 'Runtime.evaluate': { result: {} } });
  assert.equal(await b.evaluate('void 0'), null);
});

test('evaluate: a value that is too large is cut before entering the model\'s context', async () => {
  const big = Array.from({ length: 4000 }, (_, i) => `item-${i}`);
  const b = fakeBrowser(1, { 'Runtime.evaluate': { result: { value: big } } });
  const got = await b.evaluate('itemList');
  assert.equal(typeof got, 'string', 'over the cap it returns a cut string rather than throwing the whole array at the model');
  assert.ok(got.length < 20120, `returned ${got.length} characters`);
  assert.match(got, /value truncated here: \d+ chars of JSON in total/);
  // Under the cap the data type is kept.
  const small = fakeBrowser(1, { 'Runtime.evaluate': { result: { value: { a: 1, b: [2, 3] } } } });
  assert.deepEqual(await small.evaluate('x'), { a: 1, b: [2, 3] });
});

test('evaluate: the value-compacting function runs IN THE PAGE, so DOM and circular references still come back', async () => {
  const b = fakeBrowser(1, { 'Runtime.evaluate': { result: { value: null } } });
  await b.evaluate('document.body');
  const expr = b.sent.find((s) => s.method === 'Runtime.evaluate').params.expression;
  assert.match(expr, /instanceof Node/, 'without compacting, returnByValue returns empty for a DOM element');
  assert.match(expr, /\[circular\]/);
  assert.match(expr, /2000/, 'there must be a string length cap');
});

test('blockPasskeyPrompt: enables WebAuthn without UI + an empty virtual authenticator, saves no passkey', async () => {
  const b = new Browser();
  const calls = [];
  b.cdp = { send: async (method, params, sessionId) => { calls.push({ method, params, sessionId }); return {}; } };
  await b.blockPasskeyPrompt('S1');
  assert.deepEqual(calls.map((c) => c.method), ['WebAuthn.enable', 'WebAuthn.addVirtualAuthenticator']);
  assert.ok(calls.every((c) => c.sessionId === 'S1'));
  assert.equal(calls[0].params.enableUI, false);
  const o = calls[1].params.options;
  // hasResidentKey=false: create() is rejected, no passkey is registered into the virtual authenticator and then lost.
  assert.equal(o.hasResidentKey, false);
  assert.equal(o.transport, 'internal');
  assert.equal(o.isUserVerified, true);
});

test('blockPasskeyPrompt: an engine without the WebAuthn domain swallows the error', async () => {
  const b = new Browser();
  b.cdp = { send: async () => { throw new Error("'WebAuthn.enable' wasn't found"); } };
  await b.blockPasskeyPrompt('S1'); // must not throw
});

// --- navigation, tabs, refs -----------------------------------------------------

test('navigate: blocks file://, chrome:// and broken URLs BEFORE sending anything to Chrome', async () => {
  // An agent that can read local files or the browser's internal pages leaks data from outside the profile.
  for (const [url, re] of [
    ['file:///etc/passwd', /Only http and https/],
    ['chrome://settings', /Only http and https/],
    ['javascript:alert(1)', /Only http and https/],
    ['example.com', /not a valid URL/],
  ]) {
    const b = fakeBrowser();
    await assert.rejects(() => b.navigate(url), (e) => e instanceof ToolError && re.test(e.message), url);
    assert.deepEqual(b.sent, [], `a CDP command was sent for ${url}`);
  }
});

test('navigate: when Chrome reports errorText it becomes a ToolError with a hint to check the proxy', async () => {
  const b = fakeBrowser(1, { 'Page.navigate': { errorText: 'net::ERR_PROXY_CONNECTION_FAILED' } });
  await assert.rejects(() => b.navigate('https://x.test/'), (e) => e instanceof ToolError && /ERR_PROXY.*proxy/.test(e.message));
});

test('back: goes to the previous entry; at the start of history it says so clearly, sends no command', async () => {
  const hist = (currentIndex) => ({ 'Page.getNavigationHistory': { currentIndex, entries: [{ id: 1 }, { id: 2 }] } });
  const b = fakeBrowser(1, hist(1));
  await b.back();
  assert.deepEqual(b.sent.find((s) => s.method === 'Page.navigateToHistoryEntry').params, { entryId: 1 });
  assert.deepEqual(b.settled, ['S1']);
  const start = fakeBrowser(1, hist(0));
  await assert.rejects(() => start.back(), (e) => e instanceof ToolError && /no previous page/.test(e.message));
  assert.ok(!start.sent.some((s) => s.method === 'Page.navigateToHistoryEntry'));
});

test('resolveRef: a bare number, a frame ref, and a readable error for a bad ref', () => {
  const b = withFrame(fakeBrowser());
  assert.deepEqual(b.resolveRef(42), { backendNodeId: 42, frame: null });
  assert.deepEqual(b.resolveRef('42'), { backendNodeId: 42, frame: null });
  assert.equal(b.resolveRef('f1-7').frame.sessionId, 'FS1');
  assert.throws(() => b.resolveRef('f9-7'), (e) => e instanceof ToolError && /Frame f9 is gone/.test(e.message));
  for (const bad of ['abc', '0', '-3', '1.5', '']) {
    assert.throws(() => b.resolveRef(bad), (e) => e instanceof ToolError && /not a valid ref/.test(e.message), bad);
  }
});

function withTabs(b, ids = ['T1', 'T2', 'T3']) {
  b.sessions = new Map(ids.map((id) => [id, `S-${id}`]));
  b.pages = async () => ids.filter((id) => !b.closed?.has(id)).map((id) => ({ targetId: id, title: id, url: `https://${id}.test/` }));
  b.closed = new Set();
  b.cdp.send = ((orig) => async (method, params, sid) => {
    if (method === 'Target.closeTarget') b.closed.add(params.targetId);
    if (method === 'Target.createTarget') return { targetId: 'T-NEW' };
    return orig(method, params, sid);
  })(b.cdp.send);
  return b;
}

test('tabs: when the selected tab has vanished it points itself back at the first tab', async () => {
  const b = withTabs(fakeBrowser());
  b.current = 'T-CLOSED';
  const list = await b.tabs();
  assert.deepEqual(list.map((t) => t.current), [true, false, false]);
  assert.equal(b.current, 'T1');
});

test('selectTab/closeTab: switching tab forgets the mouse position; a bad index says how many tabs there are', async () => {
  const b = withTabs(fakeBrowser());
  b.current = 'T1';
  b.pointer = { x: 1, y: 1 };
  await b.selectTab(2);
  assert.equal(b.current, 'T3');
  assert.equal(b.pointer, null, 'the mouse in another tab does not have the same coordinates');
  assert.deepEqual(b.sent.at(-1), { method: 'Target.activateTarget', params: { targetId: 'T3' }, sessionId: undefined });

  await assert.rejects(() => b.selectTab(7), (e) => e instanceof ToolError && /No tab at index 7\. There are 3/.test(e.message));

  b.pointer = { x: 2, y: 2 };
  await b.closeTab(2);
  assert.equal(b.current, null, 'closing the selected tab leaves no current tab');
  assert.equal(b.pointer, null);
  assert.equal(b.sessions.has('T3'), false, 'drop the session of the closed tab');

  b.current = 'T1';
  await b.closeTab(1);
  assert.equal(b.current, 'T1', 'closing another tab keeps the selected tab');

  await b.newTab();
  assert.equal(b.current, 'T-NEW');
});

// --- scrolling and keys ---------------------------------------------------------------

test('scroll: by default scrolls 85% of the screen, returns the distance actually scrolled', async () => {
  let y = 100;
  const b = fakeBrowser(3, {
    'Page.getLayoutMetrics': () => ({ cssVisualViewport: { pageY: y, clientHeight: 800, clientWidth: 1200 }, cssContentSize: { height: 5000 } }),
    'Input.dispatchMouseEvent': (p) => {
      if (p.type === 'mouseWheel') y += p.deltaY;
      return {};
    },
  });
  const r = await b.scroll();
  const wheels = b.sent.filter((s) => s.params.type === 'mouseWheel');
  assert.ok(wheels.length > 1, 'many small wheel events, not one jump');
  assert.equal(r.moved, 680);
  assert.equal(r.maxY, 4200);
  // The wheel is emitted where the pointer stands: fixed coordinates throughout the scroll.
  assert.equal(new Set(wheels.map((w) => `${w.params.x},${w.params.y}`)).size, 1);
});

test('scroll: up reverses direction even when dy is passed as positive; already at the bottom then moved = 0', async () => {
  const b = fakeBrowser(3, {
    'Page.getLayoutMetrics': { cssVisualViewport: { pageY: 4200, clientHeight: 800, clientWidth: 1200 }, cssContentSize: { height: 5000 } },
  });
  const r = await b.scroll({ dy: 300, up: true });
  assert.ok(b.sent.filter((s) => s.params.type === 'mouseWheel').every((s) => s.params.deltaY < 0));
  assert.equal(r.moved, 0, 'if the page does not budge it must say so for the agent to stop scrolling');
});

test('key: an unknown key lists the supported keys; a key with text uses keyDown, a control key uses rawKeyDown', async () => {
  const b = fakeBrowser();
  await assert.rejects(() => b.key('F13'), (e) => e instanceof ToolError && /Unsupported key "F13".*Enter/.test(e.message));
  assert.deepEqual(b.sent, []);
  await b.key('Enter');
  await b.key('ArrowDown');
  const keys = b.sent.filter((s) => s.method === 'Input.dispatchKeyEvent');
  const downs = keys.filter((s) => s.params.type !== 'keyUp');
  assert.equal(downs[0].params.type, 'keyDown');
  assert.equal(downs[0].params.text, '\r');
  assert.equal(downs[1].params.type, 'rawKeyDown');
  assert.equal(keys.filter((s) => s.params.type === 'keyUp').length, 2, 'every key is released');
});

// --- typing a secret ------------------------------------------------------------------

const SECRET = 'Very-Secret-Password-42';
const typed = (b) => b.sent.filter((s) => s.method === 'Input.dispatchKeyEvent' && s.params.text).map((s) => s.params.text).join('');

/** Fake browser for typeSecret. `afterClickUrl` changes the tab URL after the click (simulates the page navigating away). */
function secretBrowser({ focused = true, afterClickUrl = null, resolve } = {}) {
  let url = 'https://www.facebook.com/login';
  const b = fakeBrowser(5, {
    'Page.getFrameTree': () => ({ frameTree: { frame: { url } } }),
    'Runtime.callFunctionOn': { result: { value: focused } },
    'Input.dispatchMouseEvent': (p) => {
      if (p.type === 'mousePressed' && afterClickUrl) url = afterClickUrl;
      return {};
    },
  });
  b.asked = [];
  b.resolveSecret = resolve ?? (async (q) => (b.asked.push(q), SECRET));
  return b;
}

test('typeSecret: a process without a credential store refuses, without touching the page', async () => {
  const b = fakeBrowser();
  await assert.rejects(() => b.typeSecret(5, { service: 'facebook', field: 'password' }), (e) => e instanceof ToolError && /cannot type credentials/.test(e.message));
  assert.deepEqual(b.sent, []);
});

test('typeSecret: asks permission BEFORE clicking — if refused there is no click at all', async () => {
  const b = secretBrowser({ resolve: async () => { throw new ToolError('origin not allowed'); } });
  await assert.rejects(() => b.typeSecret(5, { service: 'facebook', field: 'password' }), /origin not allowed/);
  assert.equal(presses(b).length, 0);
  assert.equal(typed(b), '');
});

test('typeSecret: sends the tab URL taken from CDP to the decider, then types exactly the value, no typos', async () => {
  const b = secretBrowser();
  await b.typeSecret(5, { service: 'facebook', field: 'password' });
  assert.deepEqual(b.asked, [{ service: 'facebook', field: 'password', topUrl: 'https://www.facebook.com/login', frameUrl: 'https://www.facebook.com/login' }]);
  assert.equal(presses(b).length, 1);
  assert.equal(typed(b), SECRET);
  assert.ok(!b.sent.some((s) => s.params?.key === 'Backspace'), 'never insert typos into a secret');
});

test('typeSecret: if focus is lost after the click it does NOT type, and the error does not contain the secret', async () => {
  const b = secretBrowser({ focused: false });
  await assert.rejects(
    () => b.typeSecret(5, { service: 'facebook', field: 'password' }),
    (e) => e instanceof ToolError && /did not keep keyboard focus/.test(e.message) && !e.message.includes(SECRET),
  );
  assert.equal(typed(b), '');
});

test('typeSecret: a click that moves the page to another origin does NOT type', async () => {
  // A fake "Log in" button may navigate to a password-harvesting page the moment it is clicked.
  const b = secretBrowser({ afterClickUrl: 'https://evil.test/login' });
  await assert.rejects(() => b.typeSecret(5, { service: 'facebook', field: 'password' }), (e) => e instanceof ToolError && /navigated away/.test(e.message));
  assert.equal(typed(b), '');
});

test('typeSecret: navigating within the same origin still types', async () => {
  const b = secretBrowser({ afterClickUrl: 'https://www.facebook.com/login/?next=1' });
  await b.typeSecret(5, { service: 'facebook', field: 'password' });
  assert.equal(typed(b), SECRET);
});

test('hasCookie: drops expired cookies, matches a subdomain on a boundary, does not match a bare suffix', async () => {
  const now = Date.now() / 1000;
  const b = fakeBrowser(1, {
    'Storage.getCookies': {
      cookies: [
        { name: 'c_user', domain: '.facebook.com', expires: now + 3600, session: false },
        { name: 'old', domain: '.facebook.com', expires: now - 10, session: false },
        { name: 'sess', domain: 'm.facebook.com', expires: -1, session: true },
        { name: 'x', domain: 'notfacebook.com', expires: now + 3600, session: false },
      ],
    },
  });
  assert.equal(await b.hasCookie({ name: 'c_user', domain: 'facebook.com' }), true);
  assert.equal(await b.hasCookie({ name: 'c_user', domain: '.FACEBOOK.com' }), true, 'case-insensitive, ignores the leading dot');
  assert.equal(await b.hasCookie({ name: 'old' }), false, 'an expired cookie counts as absent');
  assert.equal(await b.hasCookie({ name: 'sess', domain: 'facebook.com' }), true, 'a session cookie with no expiry still counts');
  assert.equal(await b.hasCookie({ name: 'x', domain: 'facebook.com' }), false, 'notfacebook.com is not a subdomain of facebook.com');
  assert.equal(await b.hasCookie({ name: 'missing' }), false);
});

// ---------------------------------------------------------------------------
// Key combinations
// ---------------------------------------------------------------------------

const keyParams = (b) => b.sent.filter((s) => s.method === 'Input.dispatchKeyEvent').map((s) => s.params);

test('key: a combo presses the modifiers first, the key with the modifier bits, then releases in reverse', async () => {
  const b = fakeBrowser();
  await b.key('a', { modifiers: ['Control', 'Shift'] });
  const ev = keyParams(b);
  assert.deepEqual(ev.map((e) => `${e.type}:${e.key}`), [
    'rawKeyDown:Control', 'rawKeyDown:Shift', 'rawKeyDown:a', 'keyUp:a', 'keyUp:Shift', 'keyUp:Control',
  ], 'a real keyboard holds the modifier down around the key, it does not send one event with a flag');
  // Control = 2, Shift = 8: the key itself carries both bits, so page listeners see e.ctrlKey && e.shiftKey.
  assert.equal(ev[2].modifiers, 10);
  assert.equal(ev[2].code, 'KeyA');
  assert.equal(ev[2].text, undefined, 'a shortcut must not type the letter into the field');
});

test('key: modifiers also accept the old numeric bitmask, so recorded workflows keep working', async () => {
  const b = fakeBrowser();
  await b.key('Enter', { modifiers: 2 });
  const main = keyParams(b).find((e) => e.key === 'Enter' && e.type !== 'keyUp');
  assert.equal(main.modifiers, 2);
  assert.equal(main.text, undefined, 'Control+Enter is a shortcut, not a line break');
});

test('key: an unknown modifier is refused before any key is sent', async () => {
  const b = fakeBrowser();
  await assert.rejects(() => b.key('a', { modifiers: ['Hyper'] }), (e) => e instanceof ToolError && /Unknown modifier "Hyper".*Control/.test(e.message));
  assert.deepEqual(b.sent, []);
});

test('key: single letters, digits and F1-F12 are valid key names', async () => {
  const b = fakeBrowser();
  await b.key('7');
  await b.key('F5');
  const downs = keyParams(b).filter((e) => e.type !== 'keyUp');
  assert.deepEqual(downs.map((e) => [e.key, e.code, e.windowsVirtualKeyCode]), [['7', 'Digit7', 55], ['F5', 'F5', 116]]);
  assert.equal(downs[0].text, '7', 'a bare digit with no modifier types the digit');
});

test('key: on macOS select-all/copy/paste/undo shortcuts carry the editing command, because CDP keys skip the OS menu', async () => {
  const b = fakeBrowser();
  b.platform = 'darwin';
  await b.key('a', { modifiers: ['Meta'] });
  await b.key('v', { modifiers: ['Control'] });
  await b.key('z', { modifiers: ['Meta', 'Shift'] });
  const cmds = keyParams(b).filter((e) => e.type === 'rawKeyDown' && e.commands).map((e) => e.commands);
  assert.deepEqual(cmds, [['selectAll'], ['paste'], ['redo']]);

  const win = fakeBrowser();
  win.platform = 'win32';
  await win.key('a', { modifiers: ['Control'] });
  assert.ok(keyParams(win).every((e) => !e.commands), 'on Windows/Linux the renderer maps Ctrl+A itself; a command would run it twice');
});

// ---------------------------------------------------------------------------
// Mouse at coordinates
// ---------------------------------------------------------------------------

test('clickAt: flies the mouse there along a trajectory, then presses and releases at exactly that point', async () => {
  const b = fakeBrowser(4);
  const r = await b.clickAt(640, 300);
  const seq = b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent');
  assert.ok(moves(b).length > 5, 'a click with no mousemove before it is a teleport');
  const down = seq.find((s) => s.params.type === 'mousePressed');
  const up = seq.find((s) => s.params.type === 'mouseReleased');
  assert.deepEqual([down.params.x, down.params.y, up.params.x, up.params.y], [640, 300, 640, 300]);
  assert.equal(down.params.button, 'left');
  assert.deepEqual(b.settled, ['S1']);
  assert.deepEqual(r, { x: 640, y: 300 });
});

test('clickAt: a point outside the viewport is refused with the viewport size, nothing is sent', async () => {
  const b = fakeBrowser();
  await assert.rejects(() => b.clickAt(1500, 20), (e) => e instanceof ToolError && /outside the visible area.*1200×800/.test(e.message));
  await assert.rejects(() => b.clickAt(Number.NaN, 20), (e) => e instanceof ToolError && /numbers/.test(e.message));
  assert.equal(b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent').length, 0);
});

test('clickAt: button right and a double click send the matching button and clickCount', async () => {
  const b = fakeBrowser(2);
  await b.clickAt(100, 100, { button: 'right' });
  const right = b.sent.filter((s) => s.params.type === 'mousePressed');
  assert.equal(right.at(-1).params.button, 'right');
  b.sent = [];
  await b.clickAt(100, 100, { clickCount: 2 });
  const counts = b.sent.filter((s) => s.params.type === 'mousePressed').map((s) => s.params.clickCount);
  assert.deepEqual(counts, [1, 2], 'a real double click is two presses, the second with clickCount 2');
});

test('mouseDown/mouseMove/mouseUp: the moves in between carry buttons=1, so the page sees a drag (slider, drawing)', async () => {
  const b = fakeBrowser(6);
  await b.mouseDown({ x: 200, y: 400 });
  await b.mouseMove(500, 400);
  await b.mouseUp();
  const seq = b.sent.filter((s) => s.method === 'Input.dispatchMouseEvent');
  const down = seq.findIndex((s) => s.params.type === 'mousePressed');
  const up = seq.findIndex((s) => s.params.type === 'mouseReleased');
  assert.ok(down >= 0 && up > down);
  assert.deepEqual([seq[down].params.x, seq[down].params.y], [200, 400]);
  const during = seq.slice(down + 1, up);
  assert.ok(during.length >= 5);
  for (const s of during) assert.equal(s.params.buttons, 1);
  assert.deepEqual([seq[up].params.x, seq[up].params.y], [500, 400], 'release where the hand stopped');
  assert.equal(b.mouseHeld, false);
});

test('mouseUp without mouseDown, or mouseDown twice, says so instead of sending a stray event', async () => {
  const b = fakeBrowser();
  await assert.rejects(() => b.mouseUp(), (e) => e instanceof ToolError && /not held/.test(e.message));
  await b.mouseDown({ x: 10, y: 10 });
  await assert.rejects(() => b.mouseDown({ x: 20, y: 20 }), (e) => e instanceof ToolError && /already held/.test(e.message));
});

// ---------------------------------------------------------------------------
// Waiting for a condition
// ---------------------------------------------------------------------------

/** A browser whose URL and AX text follow a script of states, one per poll. */
function scripted(states) {
  const b = fakeBrowser();
  let i = 0;
  const cur = () => states[Math.min(i, states.length - 1)];
  b.pageInfo = async () => ({ url: cur().url ?? 'https://x.test/', title: 'x' });
  b.pageText = async () => cur().text ?? '';
  b.clock = async (ms) => { b.waited.push(ms); i++; };
  return b;
}

test('waitUntil text: returns as soon as the text shows up, case-insensitive', async () => {
  const b = scripted([{ text: 'Loading…' }, { text: 'Loading…' }, { text: '- text: Order SAVED' }]);
  const r = await b.waitUntil({ text: 'order saved' }, { timeoutMs: 10000, intervalMs: 400 });
  assert.equal(r.met, true);
  assert.equal(b.waited.length, 2, 'polled until the third look, no further');
});

test('waitUntil textGone / urlContains / urlNotContains', async () => {
  const gone = scripted([{ text: 'Saving…' }, { text: 'Done' }]);
  assert.equal((await gone.waitUntil({ textGone: 'saving' }, { timeoutMs: 5000 })).met, true);

  const url = scripted([{ url: 'https://x.test/login' }, { url: 'https://x.test/home?x=1' }]);
  assert.equal((await url.waitUntil({ urlContains: '/home' }, { timeoutMs: 5000 })).met, true);

  // "Left the login page" is matched by what the URL no longer contains, not by comparing with the URL at call time:
  // the click that navigates has often finished before the wait starts, so "changed since now" would never fire.
  const left = scripted([{ url: 'https://x.test/login' }, { url: 'https://x.test/login?step=2' }, { url: 'https://x.test/feed' }]);
  const r = await left.waitUntil({ urlNotContains: '/login' }, { timeoutMs: 5000 });
  assert.deepEqual([r.met, r.url], [true, 'https://x.test/feed']);
});

test('waitUntil: gives up after the timeout and says met=false, it does not hang', async () => {
  const b = scripted([{ text: 'never' }]);
  const r = await b.waitUntil({ text: 'ready' }, { timeoutMs: 2000, intervalMs: 500 });
  assert.equal(r.met, false);
  assert.ok(b.waited.length <= 5, `polled ${b.waited.length} times for a 2 s wait at 500 ms`);
});

test('waitUntil: exactly one condition is required', async () => {
  const b = scripted([{}]);
  await assert.rejects(() => b.waitUntil({}, { timeoutMs: 100 }), (e) => e instanceof ToolError && /one condition/.test(e.message));
  await assert.rejects(() => b.waitUntil({ text: 'a', urlContains: 'b' }, { timeoutMs: 100 }), (e) => e instanceof ToolError && /one condition/.test(e.message));
});

test('pageText: the text of the tab and its iframes, the same text a snapshot shows', async () => {
  const b = fakeBrowser();
  b.axTrees = async () => [
    { frame: null, nodes: [{ nodeId: '1', role: { value: 'paragraph' }, name: { value: 'Hello main' } }] },
    { frame: { no: 1 }, nodes: [{ nodeId: '2', role: { value: 'button' }, name: { value: 'Inside frame' } }] },
  ];
  const t = await b.pageText();
  assert.match(t, /Hello main/);
  assert.match(t, /Inside frame/);
});

// ---------------------------------------------------------------------------
// Tabs by URL and popups
// ---------------------------------------------------------------------------

test('selectTabByUrl: picks the tab whose URL contains the text, preferring the newest; a miss lists the tabs', async () => {
  const b = withTabs(fakeBrowser(), ['T1', 'T2', 'T3']);
  b.pages = async () => [
    { targetId: 'T1', title: 'Shop', url: 'https://shop.test/' },
    { targetId: 'T2', title: 'Google', url: 'https://accounts.google.com/a' },
    { targetId: 'T3', title: 'Google 2', url: 'https://accounts.google.com/b' },
  ];
  b.current = 'T1';
  const t = await b.selectTabByUrl('ACCOUNTS.google.com');
  assert.equal(b.current, 'T3', 'a popup is the most recently opened tab');
  assert.deepEqual(t, { index: 2, url: 'https://accounts.google.com/b', title: 'Google 2' });
  await assert.rejects(() => b.selectTabByUrl('facebook'), (e) => e instanceof ToolError && /No tab URL contains "facebook".*shop\.test/s.test(e.message));
});

test('waitTab: polls until a tab with that URL appears (a popup that opens late), then switches to it', async () => {
  const b = withTabs(fakeBrowser(), ['T1']);
  let polls = 0;
  b.pages = async () => (polls < 2
    ? [{ targetId: 'T1', title: 'Shop', url: 'https://shop.test/' }]
    : [{ targetId: 'T1', title: 'Shop', url: 'https://shop.test/' }, { targetId: 'T9', title: 'Sign in', url: 'https://accounts.google.com/o' }]);
  b.clock = async (ms) => { b.waited.push(ms); polls++; };
  const t = await b.waitTab('accounts.google.com', { timeoutMs: 5000 });
  assert.equal(b.current, 'T9');
  assert.equal(t.index, 1);
  await assert.rejects(
    () => b.waitTab('never.test', { timeoutMs: 1000 }),
    (e) => e instanceof ToolError && /No tab URL contains "never\.test" after 1 s/.test(e.message),
  );
});

// ---------------------------------------------------------------------------
// Network responses
// ---------------------------------------------------------------------------

const cdpEvent = (method, params, sessionId = 'S1') => ({ method, params, sessionId });

/** Feeds the browser one XHR: request, response, finished. */
function xhr(b, requestId, url, { method = 'GET', status = 200, type = 'XHR', mimeType = 'application/json', finish = true } = {}) {
  b.onCdpEvent(cdpEvent('Network.requestWillBeSent', { requestId, type, request: { url, method } }));
  b.onCdpEvent(cdpEvent('Network.responseReceived', { requestId, type, response: { url, status, mimeType } }));
  if (finish) b.onCdpEvent(cdpEvent('Network.loadingFinished', { requestId, encodedDataLength: 321 }));
}

test('network: only XHR/fetch responses are kept, newest first, with method, status and size', () => {
  const b = fakeBrowser();
  xhr(b, 'r1', 'https://api.test/items?page=1', { method: 'POST' });
  xhr(b, 'r2', 'https://x.test/app.js', { type: 'Script', mimeType: 'text/javascript' });
  xhr(b, 'r3', 'https://api.test/me', { type: 'Fetch' });
  const list = b.responses();
  assert.deepEqual(list.map((r) => r.url), ['https://api.test/me', 'https://api.test/items?page=1'], 'scripts and images are noise for scraping');
  assert.deepEqual({ ...list[1], id: undefined }, { id: undefined, method: 'POST', url: 'https://api.test/items?page=1', status: 200, mimeType: 'application/json', type: 'XHR', size: 321, done: true });
  assert.deepEqual(b.responses({ url: 'ITEMS' }).map((r) => r.id), [list[1].id], 'url filter is a case-insensitive substring');
});

test('network: the buffer is capped, so a long session cannot grow memory without bound', () => {
  const b = fakeBrowser();
  for (let i = 0; i < 350; i++) xhr(b, `r${i}`, `https://api.test/${i}`);
  const list = b.responses({ limit: 1000 });
  assert.equal(list.length, 300);
  assert.equal(list[0].url, 'https://api.test/349');
});

test('responseBody: parses JSON, picks a field with path, and refuses a binary or unfinished body', async () => {
  const b = fakeBrowser(1, {
    'Network.getResponseBody': (p) => (p.requestId === 'img'
      ? { body: 'AAEC', base64Encoded: true }
      : { body: '{"data":{"items":[{"id":7}]}}', base64Encoded: false }),
  });
  xhr(b, 'r1', 'https://api.test/items');
  const id = b.responses()[0].id;
  assert.deepEqual(await b.responseBody(id), { data: { items: [{ id: 7 }] } });
  assert.equal(await b.responseBody(id, { path: 'data.items[0].id' }), 7);
  assert.equal(b.sent.find((s) => s.method === 'Network.getResponseBody').sessionId, 'S1', 'the body lives in the tab that made the request');

  xhr(b, 'img', 'https://api.test/pic', { mimeType: 'image/png' });
  await assert.rejects(() => b.responseBody(b.responses()[0].id), (e) => e instanceof ToolError && /binary/.test(e.message));
  xhr(b, 'slow', 'https://api.test/slow', { finish: false });
  await assert.rejects(() => b.responseBody(b.responses()[0].id), (e) => e instanceof ToolError && /still loading/.test(e.message));
  await assert.rejects(() => b.responseBody(99999), (e) => e instanceof ToolError && /No captured response/.test(e.message));
});

test('waitResponse: takes the first matching response newer than `after`, waiting for it to finish', async () => {
  const b = fakeBrowser();
  xhr(b, 'old', 'https://api.test/search?q=old');
  const mark = b.responseMark();
  let polls = 0;
  b.clock = async () => {
    polls++;
    if (polls === 2) xhr(b, 'new', 'https://api.test/search?q=new');
  };
  const r = await b.waitResponse({ url: '/search', after: mark, timeoutMs: 5000 });
  assert.equal(r.url, 'https://api.test/search?q=new', 'a response from before the action is stale data');
  await assert.rejects(
    () => b.waitResponse({ url: '/nothing', after: b.responseMark(), timeoutMs: 1000 }),
    (e) => e instanceof ToolError && /No response with a URL containing "\/nothing" after 1 s/.test(e.message),
  );
});

test('page(): enabling the Network domain is part of attaching a tab, so responses are captured from the start', async () => {
  const b = new Browser();
  b.sent = [];
  b.cdp = {
    send: async (method, params, sessionId) => {
      b.sent.push({ method, params, sessionId });
      if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'about:blank', title: '' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
      return {};
    },
  };
  b.sessions = new Map();
  await b.page();
  const net = b.sent.find((s) => s.method === 'Network.enable');
  assert.ok(net, 'Network.enable must be sent when a tab is attached');
  assert.equal(net.sessionId, 'S1');
  assert.ok(!b.sent.some((s) => s.method === 'Runtime.enable'), 'Runtime.enable stays off: pages can detect it');
});

test('page(): an attached tab acts focused, so a click in a window behind another one keeps keyboard focus', async () => {
  // Measured on the Windows and Linux CI runners: with two profiles open, a click in the window behind left the
  // field unfocused and the credential was not typed. macOS did not show it.
  const b = new Browser();
  b.sent = [];
  b.cdp = {
    send: async (method, params, sessionId) => {
      b.sent.push({ method, params, sessionId });
      if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'about:blank', title: '' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
      return {};
    },
  };
  b.sessions = new Map();
  await b.page();
  const f = b.sent.find((s) => s.method === 'Emulation.setFocusEmulationEnabled');
  assert.deepEqual([f?.params, f?.sessionId], [{ enabled: true }, 'S1']);
});

test('screenshot: returns the scale and the CSS size, so image pixels can be turned into click coordinates', async () => {
  const b = new Browser();
  b.cdp = {
    send: async (method) => {
      if (method === 'Target.getTargets') return { targetInfos: [{ targetId: 'T1', type: 'page', url: 'about:blank', title: '' }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'S1' };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1800, clientHeight: 1000 } };
      if (method === 'Page.captureScreenshot') return { data: 'AAAA' };
      return {};
    },
  };
  b.sessions = new Map();
  const shot = await b.screenshot();
  assert.equal(shot.scale, 0.5);
  assert.deepEqual([shot.cssWidth, shot.cssHeight, shot.width, shot.height], [1800, 1000, 900, 500]);
  assert.equal(shot.viewport, true);
  // A model that clicks at the pixel it sees in a downscaled image clicks half-way to the right spot.
  const hint = coordHint(shot);
  assert.match(hint, /multiply by 2/);
  assert.match(hint, /1800×1000/);
  assert.match(coordHint({ ...shot, scale: 1, width: 1800, height: 1000 }), /same as the image pixels/);
  // A full-page or element shot is not the viewport: its pixels are not click coordinates.
  assert.match(coordHint({ ...shot, viewport: false }), /not the visible viewport/);
});

test('openedTabsNote: a click that opened a popup says so, with the new tab index and url', () => {
  const before = ['A'];
  const after = [
    { targetId: 'A', url: 'https://shop.test/', title: 'Shop' },
    { targetId: 'B', url: 'https://pay.test/checkout', title: 'Pay' },
  ];
  const note = openedTabsNote(before, after);
  // Without this the model keeps snapshotting the old tab and never sees the payment popup.
  assert.match(note, /opened 1 new tab/);
  assert.match(note, /1: https:\/\/pay\.test\/checkout/);
  assert.match(note, /outis_tabs/);
  assert.equal(openedTabsNote(['A', 'B'], after), '', 'nothing new, nothing to say');
});

test('closeTab without an index closes the CURRENT tab, as the workflow op documents (closeTab {[index]})', async () => {
  const b = withTabs(fakeBrowser());
  b.current = 'T2';
  await b.closeTab();
  const closed = b.sent.filter((s) => s.method === 'Target.closeTarget').map((s) => s.params.targetId);
  // A popup step usually ends with a bare closeTab: it must close the popup, not fail with "No tab at index undefined".
  assert.deepEqual(closed, ['T2']);
  assert.equal(b.current, null);
});

test('selectTabByUrl: "newest" means first SEEN latest, not last in the list (Target.getTargets is not in creation order)', async () => {
  const b = withTabs(fakeBrowser(), ['T1', 'T2']);
  let list = [
    { targetId: 'T1', title: 'Shop', url: 'https://shop.test/' },
    { targetId: 'T2', title: 'Pay old', url: 'https://pay.test/old' },
  ];
  b.pages = async () => list;
  await b.markAction(); // T1 and T2 exist before the click
  // Measured on Chrome: the new popup came back at index 1, BEFORE an older popup.
  list = [list[0], { targetId: 'T9', title: 'Pay new', url: 'https://pay.test/new' }, list[1]];
  const t = await b.selectTabByUrl('pay.test');
  assert.equal(b.current, 'T9', 'the popup the action just opened, not the stale one');
  assert.equal(t.index, 1);
});

test('waitTab: prefers a tab opened since the last action, so a stale popup does not satisfy it at once', async () => {
  const b = withTabs(fakeBrowser(), ['T1', 'T2']);
  const old = { targetId: 'T2', title: 'Sign in (old)', url: 'https://accounts.google.com/old' };
  let list = [{ targetId: 'T1', title: 'Shop', url: 'https://shop.test/' }, old];
  b.pages = async () => list;
  await b.markAction();
  let polls = 0;
  b.clock = async () => {
    polls++;
    // The new popup starts at about:blank, then navigates: the wait must hold out for it.
    if (polls === 1) list = [list[0], { targetId: 'T9', title: '', url: 'about:blank' }, old];
    if (polls === 3) list = [list[0], { targetId: 'T9', title: 'Sign in', url: 'https://accounts.google.com/new' }, old];
  };
  await b.waitTab('accounts.google.com', { timeoutMs: 5000 });
  assert.equal(b.current, 'T9');
  // No new tab at all: the old match is still taken, but only once the wait is over.
  const c = withTabs(fakeBrowser(), ['T1', 'T2']);
  c.pages = async () => [{ targetId: 'T1', title: 'Shop', url: 'https://shop.test/' }, old];
  await c.markAction();
  c.clock = async () => {};
  await c.waitTab('accounts.google.com', { timeoutMs: 1000 });
  assert.equal(c.current, 'T2');
});

test('switching tab while the mouse button is held releases it in the old tab first', async () => {
  const b = withTabs(fakeBrowser());
  b.current = 'T1';
  b.mouseHeld = true;
  b.pointer = { x: 30, y: 40 };
  await b.selectTab(2);
  const rel = b.sent.find((s) => s.method === 'Input.dispatchMouseEvent' && s.params.type === 'mouseReleased');
  // Otherwise the slider or drag library of the old page stays stuck in its dragging state.
  assert.ok(rel, 'a mouseReleased must be sent');
  assert.equal(rel.sessionId, 'S-T1');
  assert.deepEqual([rel.params.x, rel.params.y], [30, 40]);
  assert.equal(b.mouseHeld, false);
});

test('key: Shift with a digit types the shifted symbol (US layout), not the digit', async () => {
  const b = fakeBrowser();
  await b.key('1', { modifiers: ['Shift'] });
  const down = keyParams(b).find((e) => e.type === 'keyDown');
  assert.equal(down.text, '!');
  assert.equal(down.key, '!');
});
