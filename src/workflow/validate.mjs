// The shape of a workflow: the op table (OPS) and validate(), which every workflow passes before it is saved or run.
// Keep OP_REFERENCE in src/workflow/tools.mjs in step with OPS.
import { writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { WorkflowError } from './common.mjs';
import { PLACEHOLDER_RE, isOutVar, isCredVar, CRED_KEY, CRED_WHERE_ALLOWED, credRef, LOGIN_DETECT } from './params.mjs';

// ---------------------------------------------------------------------------
// Workflow shape
// ---------------------------------------------------------------------------

// Op table. `need` lists the required keys; `block` marks ops with a nested body (not wrapped in
// the time cap, and their `steps` get {{...}} substituted late).
//
// This list follows what other automation tools have already standardised (AdsPower RPA,
// GPM/GenLogin): page actions, flow control, data. Not because they are right, but because
// users are used to this set and hand-written workflows will follow that habit.
export const OPS = {
  // --- navigation ---
  navigate: { need: ['url'] },
  back: { need: [] },
  forward: { need: [] },
  reload: { need: [] },
  newTab: { need: [] },
  // switchTab: by `index`, or by `url` (part of the tab URL; tab order is not stable, so a URL is the safer pick).
  switchTab: { need: [] },
  // Waits for a tab whose URL contains `url` (a popup such as "Continue with Google"), then switches to it.
  waitTab: { need: ['url'] },
  closeTab: { need: [] },

  // --- acting on the page ---
  // click: a `target`, or `x`/`y` in CSS pixels of the visible area (canvas, map, custom widget).
  click: { need: [] },
  // mouse: action down (optional x/y) | move (x/y) | up — press-hold-move-release for sliders and drawing.
  mouse: { need: ['action'] },
  type: { need: ['target', 'text'] },
  key: { need: ['name'] },
  hover: { need: ['target'] },
  focus: { need: ['target'] },
  select: { need: ['target'] },
  check: { need: ['target'] },
  upload: { need: ['target', 'paths'] },
  dragAndDrop: { need: ['from', 'to'] },
  // Scroll: nothing is required. With a `target` it scrolls until the element is in view,
  // without one it moves a fixed distance (`pixels`, one screen if omitted).
  scroll: { need: [] },

  // --- waiting ---
  waitFor: { need: ['target'] },
  waitGone: { need: ['target'] },
  waitForText: { need: ['text'] },
  // waitUrl: until the URL contains `contains`, or no longer contains `notContains` (left the login page).
  waitUrl: { need: [] },
  sleep: { need: ['ms'] },

  // --- extracting data ---
  extract: { need: ['as'] },
  extractAll: { need: ['target', 'as'] },
  screenshot: { need: ['path'] },
  script: { need: ['code'] },

  // --- data from outside the page ---
  set: { need: ['as'] },
  loadData: { need: ['path', 'as'] },
  http: { need: ['url', 'as'] },
  // Appends records to a file in the export folder (csv, tsv, txt, json, jsonl, xlsx); `overwrite: true` replaces it.
  writeData: { need: ['file', 'rows'] },
  // Waits until a NEW download in the profile's download folder has finished; `as` gets its path.
  waitDownload: { need: [] },
  // Waits for an XHR/fetch response whose URL contains `url`, made after the run started; `as` gets its body.
  waitResponse: { need: ['url'] },

  // --- flow ---
  if: { need: ['cond', 'steps'], block: true },
  switch: { need: ['on', 'cases'], block: true },
  loop: { need: ['times', 'steps'], block: true },
  forEach: { need: ['list', 'steps'], block: true },
  while: { need: ['cond', 'steps'], block: true },
  break: { need: [] },
  continue: { need: [] },

  // --- login ---
  // Checks the session with `check`; when the session is gone, runs the login workflow `workflow` with
  // the credential the running profile is assigned for `service`. See docs/credentials.md, section ensureLogin.
  ensureLogin: { need: ['service', 'check', 'workflow'] },
};

/** Comparisons for `if`/`while`/`switch`. The names are shared between validate and runtime. */
export const COMPARISONS = [
  'equals', 'notEquals', 'contains', 'notContains', 'startsWith', 'endsWith',
  'matches', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty',
];

export const MODIFIERS = ['Alt', 'Control', 'Meta', 'Shift'];

// A workflow is shared between users, so ops that write a file only take a bare FILE NAME and write into a folder
// the server chooses. Letting a workflow pick the path would let it overwrite any file on the machine.
export const isBareFileName = (n) => typeof n === 'string' && n !== '' && !/[/\\]/.test(n) && !n.includes('..') && !n.startsWith('.');
export const bareFileOrPlaceholder = (n) => isBareFileName(n) || (typeof n === 'string' && n.includes('{{') && !/[/\\]/.test(n.replace(/\{\{[^}]*\}\}/g, '')));
export const numOrPlaceholder = (v) => (typeof v === 'string' && v.includes('{{')) || (Number.isFinite(Number(v)) && Number(v) >= 0 && v !== '' && v !== null && typeof v !== 'boolean');

/**
 * Writes `data` as `name` in `dir` without ever replacing a file: if the name is taken it becomes "name (1).ext",
 * "name (2).ext"… like a browser download. 'wx' makes the check and the create one step. Returns the path written.
 */
export function saveNew(dir, name, data) {
  const ext = extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 0; n < 1000; n++) {
    const path = join(dir, n ? `${base} (${n})${ext}` : name);
    try {
      writeFileSync(path, data, { flag: 'wx' });
      return path;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new WorkflowError(`http "saveTo": too many files named like "${name}" in the download folder`);
}

export const isTarget = (t) =>
  t &&
  typeof t === 'object' &&
  typeof t.role === 'string' &&
  t.role !== '' &&
  (t.text === undefined || typeof t.text === 'string');

export function validate(wf) {
  if (!wf || typeof wf !== 'object') throw new WorkflowError('Workflow must be an object');
  if (!Array.isArray(wf.steps) || wf.steps.length === 0) throw new WorkflowError('Workflow must have at least one step');
  // Names extracted up to this step. Catches "used before extracted" at save time; at run time
  // the workflow would already have acted halfway on a real account before stopping.
  //
  // Deliberately OPTIMISTIC about nested blocks: a name set inside an `if` branch still counts
  // as available to later steps. A strict check would have to simulate every branch, while a
  // loose check misses a few rare cases - missing those beats blocking a valid workflow.
  const produced = new Set();
  let total = 0;

  const checkSteps = (steps, path, inLoop) => {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new WorkflowError(`Step ${path || '?'}: "steps" must be an array with at least one step`);
    }
    steps.forEach((s, i) => {
      const at = path ? `${path}.${i + 1}` : String(i + 1);
      if (++total > 500) throw new WorkflowError('Workflow too long (500 steps max, nested steps included)');
      const spec = OPS[s?.op];
      if (!spec) throw new WorkflowError(`Step ${at}: unknown op "${s?.op}". Use: ${Object.keys(OPS).join(', ')}`);
      for (const k of spec.need) {
        if (s[k] === undefined || s[k] === null || s[k] === '') throw new WorkflowError(`Step ${at} (${s.op}): missing "${k}"`);
      }
      for (const k of ['target', 'from', 'to']) {
        if (spec.need.includes(k) && !isTarget(s[k])) {
          throw new WorkflowError(`Step ${at} (${s.op}): "${k}" must be { role, name?, text?, nth? }`);
        }
      }
      // In http, {{cred.…}} is only valid in headers/body: in the URL or `as` it would leak into logs/results.
      const credOutsideBody = s.op === 'http' ? new Set(placeholdersIn({ ...s, headers: null, body: null })) : null;
      for (const key of placeholdersIn(s)) {
        if (
          isCredVar(key) &&
          !(s.op === 'type' && credRef(s.text)) &&
          !(s.op === 'http' && CRED_KEY.test(key) && !credOutsideBody.has(key))
        ) {
          throw new WorkflowError(`Step ${at} (${s.op}): {{${key}}} - ${CRED_WHERE_ALLOWED}`);
        }
        if (isOutVar(key) && !produced.has(key.slice(4).split('.')[0])) {
          throw new WorkflowError(
            `Step ${at} (${s.op}): uses {{${key}}} but no earlier step produces "${key.slice(4).split('.')[0]}"`,
          );
        }
      }
      checkStep(s, at, inLoop);
      // Names produced by this step, visible to later steps. If `as` contains {{...}}, skip it:
      // we cannot know yet what name it will turn into.
      for (const k of ['as', 'indexAs', 'statusAs']) {
        if (typeof s[k] === 'string' && s[k] !== '' && !s[k].includes('{{')) produced.add(s[k]);
      }
      if (spec.block) {
        const bodyInLoop = inLoop || ['loop', 'forEach', 'while'].includes(s.op);
        if (s.op === 'switch') {
          if (!Array.isArray(s.cases) || !s.cases.length) throw new WorkflowError(`Step ${at} (switch): "cases" must be a non-empty array`);
          s.cases.forEach((c, j) => {
            if (c?.is !== undefined && !COMPARISONS.includes(c.is)) {
              throw new WorkflowError(`Step ${at} (switch), case ${j + 1}: "is" has no operator "${c.is}"`);
            }
            checkSteps(c?.steps, `${at}.case${j + 1}`, bodyInLoop);
          });
        } else {
          checkSteps(s.steps, at, bodyInLoop);
        }
        if (s.else !== undefined) checkSteps(s.else, `${at}.else`, bodyInLoop);
      }
    });
  };

  const checkStep = (s, at, inLoop) => {
    if (s.op === 'navigate' && !/^https?:\/\//.test(String(s.url)) && !String(s.url).includes('{{')) {
      throw new WorkflowError(`Step ${at} (navigate): only http/https URLs are accepted`);
    }
    if (s.op === 'sleep') {
      if (!(Number(s.ms) > 0 && Number(s.ms) <= 60000)) throw new WorkflowError(`Step ${at} (sleep): "ms" must be in the range 1..60000`);
      if (s.maxMs !== undefined && !(Number(s.maxMs) >= Number(s.ms) && Number(s.maxMs) <= 60000)) {
        throw new WorkflowError(`Step ${at} (sleep): "maxMs" must be from "ms" up to 60000`);
      }
    }
    if (s.op === 'scroll') {
      if (s.target !== undefined && !isTarget(s.target)) {
        throw new WorkflowError(`Step ${at} (scroll): "target" must be { role, name?, text?, nth? }`);
      }
      // Human-paced scrolling takes about 1.5 seconds per thousand pixels, so reject absurd distances.
      if (s.pixels !== undefined && !(Number(s.pixels) >= 20 && Number(s.pixels) <= 10000)) {
        throw new WorkflowError(`Step ${at} (scroll): "pixels" must be in the range 20..10000`);
      }
      if (s.direction !== undefined && !['up', 'down'].includes(s.direction)) {
        throw new WorkflowError(`Step ${at} (scroll): "direction" only accepts "up" or "down"`);
      }
    }
    if (s.op === 'extract') {
      const what = s.what ?? 'text';
      if (!['text', 'value', 'url', 'title', 'attribute'].includes(what)) {
        throw new WorkflowError(`Step ${at} (extract): "what" only accepts text, value, url, title, attribute`);
      }
      if (what === 'attribute' && !s.name) throw new WorkflowError(`Step ${at} (extract): what "attribute" needs "name"`);
      if (!['url', 'title'].includes(what) && !isTarget(s.target)) {
        throw new WorkflowError(`Step ${at} (extract): needs "target" when extracting ${what}`);
      }
    }
    if (s.op === 'click') {
      if (s.target !== undefined) {
        if (!isTarget(s.target)) throw new WorkflowError(`Step ${at} (click): "target" must be { role, name?, text?, nth? }`);
      } else {
        if (s.x === undefined || s.y === undefined) throw new WorkflowError(`Step ${at} (click): needs "target", or "x" and "y"`);
        if (!numOrPlaceholder(s.x) || !numOrPlaceholder(s.y)) throw new WorkflowError(`Step ${at} (click): "x" and "y" must be numbers >= 0 (CSS pixels of the visible area)`);
      }
      if (s.button !== undefined && !['left', 'right', 'middle'].includes(s.button)) {
        throw new WorkflowError(`Step ${at} (click): "button" must be left, right or middle`);
      }
    }
    if (s.op === 'mouse') {
      if (!['down', 'move', 'up'].includes(s.action)) throw new WorkflowError(`Step ${at} (mouse): "action" must be down, move or up`);
      const hasXY = s.x !== undefined || s.y !== undefined;
      if (s.action === 'move' && !hasXY) throw new WorkflowError(`Step ${at} (mouse): move needs "x" and "y"`);
      if (hasXY && (!numOrPlaceholder(s.x) || !numOrPlaceholder(s.y))) {
        throw new WorkflowError(`Step ${at} (mouse): "x" and "y" must both be numbers >= 0`);
      }
    }
    if (s.op === 'key' && s.modifiers !== undefined && typeof s.modifiers !== 'number') {
      if (!Array.isArray(s.modifiers) || s.modifiers.some((m) => !MODIFIERS.includes(m))) {
        throw new WorkflowError(`Step ${at} (key): "modifiers" must be a list of ${MODIFIERS.join(', ')}`);
      }
    }
    if (s.op === 'waitUrl' && [s.contains, s.notContains].filter((v) => v !== undefined && v !== '').length !== 1) {
      throw new WorkflowError(`Step ${at} (waitUrl): give exactly one of "contains" or "notContains"`);
    }
    if (s.op === 'switchTab' && (s.index === undefined) === (s.url === undefined || s.url === '')) {
      throw new WorkflowError(`Step ${at} (switchTab): give exactly one of "index" or "url"`);
    }
    if (s.op === 'writeData' && !bareFileOrPlaceholder(s.file)) {
      throw new WorkflowError(`Step ${at} (writeData): "file" only accepts a bare file name such as "results.csv", not a path`);
    }
    if (s.op === 'http' && s.saveTo !== undefined && !bareFileOrPlaceholder(s.saveTo)) {
      throw new WorkflowError(`Step ${at} (http): "saveTo" only accepts a bare file name such as "report.pdf", not a path`);
    }
    if (s.op === 'select' && s.value === undefined && s.label === undefined) {
      throw new WorkflowError(`Step ${at} (select): needs "value" or "label"`);
    }
    if (s.op === 'upload') {
      const paths = Array.isArray(s.paths) ? s.paths : [s.paths];
      if (!paths.length || paths.some((x) => typeof x !== 'string' || x === '')) {
        throw new WorkflowError(`Step ${at} (upload): "paths" must be a path or an array of paths`);
      }
    }
    if (s.op === 'http') {
      if (!/^https?:\/\//.test(String(s.url)) && !String(s.url).includes('{{')) {
        throw new WorkflowError(`Step ${at} (http): only http/https URLs are accepted`);
      }
      if (s.method !== undefined && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(String(s.method).toUpperCase())) {
        throw new WorkflowError(`Step ${at} (http): invalid "method"`);
      }
    }
    if (s.op === 'loop' && !(Number(s.times) >= 1 && Number(s.times) <= 10000) && !String(s.times).includes('{{')) {
      throw new WorkflowError(`Step ${at} (loop): "times" must be in the range 1..10000`);
    }
    if (s.op === 'forEach' && !Array.isArray(s.list) && !String(s.list).includes('{{')) {
      throw new WorkflowError(`Step ${at} (forEach): "list" must be an array or a {{name}} pointing at an array`);
    }
    if (s.op === 'while' && s.maxLoops !== undefined && !(Number(s.maxLoops) >= 1 && Number(s.maxLoops) <= 10000)) {
      throw new WorkflowError(`Step ${at} (while): "maxLoops" must be in the range 1..10000`);
    }
    if (['if', 'while'].includes(s.op)) checkCond(s.cond, at, s.op);
    if (s.op === 'ensureLogin') {
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(String(s.service))) {
        throw new WorkflowError(`Step ${at} (ensureLogin): "service" must be lowercase letters/digits/_/-, e.g. "facebook"`);
      }
      if (!isValidWorkflowName(s.workflow)) throw new WorkflowError(`Step ${at} (ensureLogin): "workflow" is not a valid workflow name`);
      checkCond(s.check, at, 'ensureLogin');
      if (s.detect !== undefined) {
        if (!s.detect || typeof s.detect !== 'object' || Array.isArray(s.detect)) {
          throw new WorkflowError(`Step ${at} (ensureLogin): "detect" must be an object { state: condition }`);
        }
        for (const [k, c] of Object.entries(s.detect)) {
          if (!LOGIN_DETECT.includes(k)) throw new WorkflowError(`Step ${at} (ensureLogin): "detect" only accepts ${LOGIN_DETECT.join(', ')}`);
          checkCond(c, at, 'ensureLogin');
        }
      }
      if (s.verifyMs !== undefined && !(Number(s.verifyMs) >= 1000 && Number(s.verifyMs) <= 120000)) {
        throw new WorkflowError(`Step ${at} (ensureLogin): "verifyMs" must be in the range 1000..120000`);
      }
    }
    // `break`/`continue` outside a loop is a typo, not intent. At run time a top-level
    // `break` would just stop early - far quieter and more confusing than failing right away.
    if (['break', 'continue'].includes(s.op) && !inLoop) {
      throw new WorkflowError(`Step ${at} (${s.op}): only usable inside loop/forEach/while`);
    }
  };

  const checkCond = (c, at, op, depth = 0) => {
    if (depth > 10) throw new WorkflowError(`Step ${at} (${op}): condition nested too deeply`);
    if (!c || typeof c !== 'object') throw new WorkflowError(`Step ${at} (${op}): "cond" must be an object`);
    if (c.not) return checkCond(c.not, at, op, depth + 1);
    for (const k of ['all', 'any']) {
      if (c[k] !== undefined) {
        if (!Array.isArray(c[k]) || !c[k].length) throw new WorkflowError(`Step ${at} (${op}): "${k}" must be a non-empty array`);
        for (const x of c[k]) checkCond(x, at, op, depth + 1);
        return;
      }
    }
    for (const k of ['exists', 'missing']) {
      if (c[k] !== undefined) {
        if (!isTarget(c[k])) throw new WorkflowError(`Step ${at} (${op}): "${k}" must be { role, name?, text?, nth? }`);
        return;
      }
    }
    // Whether a login cookie exists, e.g. { "cookie": { "name": "c_user", "domain": "facebook.com" } }.
    // Only yes/no is returned; the cookie value is never exposed to the workflow.
    if (c.cookie !== undefined) {
      if (!c.cookie || typeof c.cookie.name !== 'string' || !c.cookie.name) {
        throw new WorkflowError(`Step ${at} (${op}): "cookie" must be { name, domain? }`);
      }
      return;
    }
    if (!COMPARISONS.includes(c.is)) {
      throw new WorkflowError(`Step ${at} (${op}): "cond" needs "is" to be one of ${COMPARISONS.join(', ')} - or exists/missing/cookie/not/all/any`);
    }
    if (c.left === undefined) throw new WorkflowError(`Step ${at} (${op}): "cond" is missing "left"`);
  };

  checkSteps(wf.steps, '', false);
  return wf;
}

/** Every {{...}} name appearing in a step - does NOT descend into nested block bodies. */
export function placeholdersIn(step) {
  const out = [];
  const scan = (v) => {
    if (typeof v === 'string') for (const m of v.matchAll(PLACEHOLDER_RE)) out.push(m[1]);
    else if (Array.isArray(v)) for (const x of v) scan(x);
    else if (v && typeof v === 'object') {
      // Block bodies are walked separately by `checkSteps`, in the right order, once loop variables have been registered.
      for (const [k, x] of Object.entries(v)) if (!['steps', 'else', 'cases'].includes(k)) scan(x);
    }
  };
  scan(step);
  return out;
}


export const isValidWorkflowName = (s) => typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(s) && !s.includes('..');
