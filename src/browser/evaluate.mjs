// Running JS in the page: the limits on what comes back, and the compacting function that runs in the page.
import { clean } from './common.mjs';

// ---------------------------------------------------------------------------
// Running JS in the page: limits and how return values are compacted
// ---------------------------------------------------------------------------

// The value of `evaluate` goes STRAIGHT into the model's context, so it needs a cap. Three numbers, each
// preventing a different kind of blow-up:
//  - 2,000 characters per string: a `document.body.innerHTML` is hundreds of KB, while what the model needs
//    is usually at the start of the string.
//  - 200 elements per array/object: `[...document.querySelectorAll('a')]` on a news page
//    gives a few thousand entries.
//  - 20,000 characters of JSON for the whole value (~5k tokens): the final cap, after the two above have cut.
// Deeper than 5 levels is replaced with "[…]": a structure deeper than that is almost always a framework object
// and not the data the agent is looking for.
export const EVAL_MAX_CHARS = 20000;
export const EVAL_MAX_STRING = 2000;
export const EVAL_MAX_ITEMS = 200;
export const EVAL_MAX_DEPTH = 5;

// The value-compacting function RUNS IN THE PAGE, not here. Reason: CDP's `returnByValue` itself
// refuses (or returns empty) for things that cannot be serialized — DOM elements, functions, circular
// references, window — and then the agent only gets a confusing error instead of data. Compacting right
// in the page lets any value come back in readable form, and the truncation happens BEFORE
// it goes over the WebSocket.
export const EVAL_SAFE = `(v) => {
  const S = ${EVAL_MAX_STRING}, N = ${EVAL_MAX_ITEMS}, D = ${EVAL_MAX_DEPTH};
  const seen = new WeakSet();
  const go = (x, d) => {
    if (x === null) return null;
    const t = typeof x;
    if (t === 'string') return x.length > S ? x.slice(0, S) + '…[' + x.length + ' chars]' : x;
    if (t === 'boolean') return x;
    if (t === 'number') return Number.isFinite(x) ? x : String(x);
    if (t === 'undefined') return undefined;
    if (t === 'bigint' || t === 'symbol') return String(x);
    if (t === 'function') return '[function ' + (x.name || 'anonymous') + ']';
    if (x instanceof Error) return '[' + x.name + ': ' + x.message + ']';
    if (typeof Node !== 'undefined' && x instanceof Node) {
      return '<' + String(x.nodeName).toLowerCase() + (x.id ? '#' + x.id : '') + '>';
    }
    if (seen.has(x)) return '[circular]';
    if (d >= D) return '[…]';
    seen.add(x);
    if (x instanceof Date) return x.toISOString();
    let arr = Array.isArray(x) ? x : null;
    if (!arr && (x instanceof Set || x instanceof Map || (typeof NodeList !== 'undefined' && x instanceof NodeList)
      || (typeof HTMLCollection !== 'undefined' && x instanceof HTMLCollection))) arr = Array.from(x);
    if (arr) {
      const out = arr.slice(0, N).map((i) => go(i, d + 1));
      if (arr.length > N) out.push('…[' + arr.length + ' items]');
      return out;
    }
    const o = {};
    const keys = Object.keys(x);
    for (const k of keys.slice(0, N)) o[k] = go(x[k], d + 1);
    if (keys.length > N) o['…'] = '[' + keys.length + ' keys]';
    return o;
  };
  return go(v, 0);
}`;

// An HTML attribute is only the INITIAL value written in the page source; after the user types or
// selects it does not change. When the agent asks for "value" it is asking for the text currently shown in the box, so these names
// read the LIVE DOM property. Other names (href, src, class, data-*) still read the attribute correctly.
export const LIVE_PROPS = new Set(['value', 'checked', 'selected', 'indeterminate']);

// The page's JS error message: take the first line of description (the rest is a stack, meaningless to the model).
export const excText = (d) => clean(String(d?.exception?.description ?? d?.text ?? 'unknown error').split('\n')[0], 300);

export const cut = (s, max = EVAL_MAX_STRING) =>
  (typeof s === 'string' && s.length > max ? `${s.slice(0, max)}…[${s.length} chars]` : s);

const AsyncFunction = (async () => {}).constructor;

/**
 * Why a body would not parse as an async function body on its own (`el` is its one parameter), or null. Checked here
 * in Node before the body is pasted into evaluate()'s wrapper: a body that closes the wrapper's braces could put code
 * after the in-page guard, where it runs even when the guard throws (a throw in an async function only rejects its
 * promise). The function constructor parses the body by itself and refuses one that ends the function early; the
 * function is never called.
 */
export function bodySyntaxError(body) {
  try {
    new AsyncFunction('el', body);
    return null;
  } catch (e) {
    return `SyntaxError: ${e.message}`;
  }
}
