// {{placeholders}}: parameters, out.* variables and cred.* secrets, how they are substituted into a step, and
// which parameters a workflow declares.
import { WorkflowError } from './common.mjs';

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export const PLACEHOLDER_RE = /\{\{\s*([\w.[\]-]+)\s*\}\}/g;
// A string consisting of EXACTLY ONE placeholder and no other text.
export const ONLY_PLACEHOLDER_RE = /^\s*\{\{\s*([\w.[\]-]+)\s*\}\}\s*$/;

/** A name starting with `out.` is a value the workflow ITSELF extracted, not one the caller passed. */
export const isOutVar = (key) => key.startsWith('out.');

/**
 * `{{cred.<service>.<field>}}`: a value taken from the credential vault for the running profile.
 * `field` is username, password, totp or any custom credential field (e.g. `api_key`). It is NEVER
 * substituted into a string like a regular parameter. Only two places may use it:
 *   - standing alone as the `text` of a `type` step: Browser.typeSecret types it straight into the
 *     field after checking the profile is assigned and the tab/frame URL matches `origins`;
 *   - in `headers`/`body` of an `http` step (string concatenation allowed, e.g.
 *     "Bearer {{cred.x.api_key}}"): substituted right before sending, after checking the request
 *     URL matches `origins`.
 * That way the value never passes through `extracted`, logs, error messages or anything else
 * returned to the caller.
 */
export const isCredVar = (key) => key.startsWith('cred.');
export const CRED_FIELDS = ['username', 'password', 'totp'];
export const CRED_KEY = /^cred\.([a-z0-9][a-z0-9_-]{0,31})\.([A-Za-z][A-Za-z0-9_-]{0,63})$/;
export const ONLY_CRED_RE = /^\s*\{\{\s*cred\.([a-z0-9][a-z0-9_-]{0,31})\.([A-Za-z][A-Za-z0-9_-]{0,63})\s*\}\}\s*$/;
export const CRED_PLACEHOLDER_RE = /\{\{\s*(cred\.[a-z0-9][a-z0-9_-]{0,31}\.[A-Za-z][A-Za-z0-9_-]{0,63})\s*\}\}/g;
export const CRED_WHERE_ALLOWED = '{{cred.<service>.<username|password|totp|custom field>}} can only be used as the entire "text" of a type step, or in headers/body of an http step';
/** `{{cred.facebook.password}}` -> { service: 'facebook', field: 'password' }; null if it does not match. */
export const credRef = (text) => {
  const m = typeof text === 'string' ? ONLY_CRED_RE.exec(text) : null;
  return m ? { service: m[1], field: m[2] } : null;
};
export const hasCred = (v) =>
  typeof v === 'string' ? /\{\{\s*cred\./.test(v) : Array.isArray(v) ? v.some(hasCred) : v && typeof v === 'object' ? Object.values(v).some(hasCred) : false;

/**
 * Substitutes regular {{...}} in headers/body of an http step but KEEPS {{cred.…}} intact: the
 * secret value is only substituted at send time (`fillCred`), after the URL check.
 */
export function substituteKeepingCred(value, scope) {
  if (typeof value === 'string') {
    if (!hasCred(value)) return substituteDeep(value, scope);
    const parts = value.split(CRED_PLACEHOLDER_RE); // odd entries are the cred.* keys captured by the group
    return parts.map((p, i) => (i % 2 ? `{{${p}}}` : substitute(p, scope))).join('');
  }
  if (Array.isArray(value)) return value.map((v) => substituteKeepingCred(v, scope));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteKeepingCred(v, scope)]));
  }
  return value;
}

/** Replaces {{cred.…}} with the real value, asked for via `resolve({ service, field })`. */
export async function fillCred(value, resolve) {
  if (typeof value === 'string') {
    if (!hasCred(value)) return value;
    const parts = value.split(CRED_PLACEHOLDER_RE);
    let out = '';
    for (const [i, p] of parts.entries()) {
      if (i % 2 === 0) out += p;
      else {
        const m = CRED_KEY.exec(p);
        out += String(await resolve({ service: m[1], field: m[2] }));
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const v of value) out.push(await fillCred(v, resolve));
    return out;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = await fillCred(v, resolve);
    return out;
  }
  return value;
}
/** States that `ensureLogin.detect` may assign (see credstate.mjs). */
export const LOGIN_DETECT = ['checkpoint', 'captcha', 'needs_verification', 'wrong_password', 'disabled'];

/**
 * Follows a path `a.b.0.c` or `a.b[0].c` through a nested value.
 *
 * Needed because `loadData` returns an array of rows and `http` returns JSON: without a path,
 * inside a `forEach` body there is no way to write "the name column of the current row".
 */
export function followPath(root, path) {
  let v = root;
  for (const part of path.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (part === '') continue;
    if (v === null || v === undefined) return { found: false };
    if (!Object.hasOwn(Object(v), part)) return { found: false };
    v = v[part];
  }
  return { found: true, v };
}

/**
 * Finds the value for a name in the scope.
 *
 * Accepts both scope shapes: the new `{ params, out }` that runWorkflow uses, and the flat
 * `{ name: 'An' }` for direct callers. Tells them apart by those two keys, no guessing.
 */
export function lookupInScope(scope, key) {
  const newShape = Object.hasOwn(scope, 'params') || Object.hasOwn(scope, 'out');
  if (!newShape) return Object.hasOwn(scope, key) ? { found: true, v: scope[key] } : { found: false };
  if (isOutVar(key)) return followPath(scope.out ?? {}, key.slice(4));
  return followPath(scope.params ?? {}, key);
}

/** Replaces {{name}} with its value. Throws if missing, rather than leaving {{name}} on the page. */
export function substitute(text, scope = {}) {
  if (typeof text !== 'string') return text;
  return text.replace(PLACEHOLDER_RE, (_, key) => {
    if (isCredVar(key)) {
      throw new WorkflowError(`{{${key}}}: ${CRED_WHERE_ALLOWED}`);
    }
    const r = lookupInScope(scope, key);
    if (!r.found) {
      throw new WorkflowError(
        isOutVar(key)
          ? `No value for "${key}" yet: a data-extraction step with as: "${key.slice(4).split('.')[0]}" must run BEFORE this step`
          : `Missing parameter "${key}"`,
      );
    }
    return typeof r.v === 'object' && r.v !== null ? JSON.stringify(r.v) : String(r.v);
  });
}

/**
 * Replaces {{...}} EVERYWHERE in a step, including inside `target`.
 *
 * Why go deep: the old version only replaced `url`, `text`, `name`, `as` of the step, so
 * `target: { role: 'link', name: '{{post_title}}' }` was never replaced. But `paramsOf` scans
 * deeply, so it still reported `post_title` as a required parameter - the caller passed it, then
 * the workflow looked for the literal string `"{{post_title}}"` on the page and missed. That is,
 * only *what to type* could be parameterised, not *what to click*, yet real jobs almost always
 * need the latter.
 *
 * Returns a copy: `wf.steps` must stay intact so it can run again with other parameters.
 */
export function substituteDeep(value, scope) {
  if (typeof value === 'string') {
    // A string with exactly one placeholder returns the REAL VALUE, not coerced to a string:
    // `forEach` needs `list: "{{out.rows}}"` to yield a real array. Coerced to a string it
    // becomes "[object Object]" and the loop cannot run - and the error shows up somewhere else entirely.
    const m = value.match(ONLY_PLACEHOLDER_RE);
    if (m) {
      const r = lookupInScope(scope, m[1]);
      if (r.found && typeof r.v !== 'string') return r.v;
    }
    return substitute(value, scope);
  }
  if (Array.isArray(value)) return value.map((v) => substituteDeep(v, scope));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteDeep(v, scope)]));
  }
  return value;
}

/**
 * Names of the parameters the CALLER must pass, derived from the steps themselves.
 *
 * Skips `out.*`: those are values the workflow extracts itself in an earlier step; demanding
 * the caller pass them is wrong - the old version did, so a workflow that extracted and then
 * reused a value always complained about a missing parameter.
 */
export function paramsOf(wf) {
  const found = new Set();
  const scan = (v) => {
    if (typeof v === 'string') {
      // The braces are required: without them the `else` below attaches to the inner `if (!isOutVar…)`
      // inside the loop, and the object branch never runs - paramsOf would return empty for every workflow.
      for (const m of v.matchAll(PLACEHOLDER_RE)) if (!isOutVar(m[1]) && !isCredVar(m[1])) found.add(m[1]);
    } else if (v && typeof v === 'object') {
      for (const x of Object.values(v)) scan(x);
    }
  };
  scan(wf.steps ?? []);
  return [...found];
}
