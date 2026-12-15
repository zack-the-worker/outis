// Workflow: record a sequence of actions, then replay it WITHOUT an LLM.
//
// Why this exists: the app lets an AI assistant operate web apps, grow social accounts, scrape
// - repetitive work. If every run had to take a snapshot, send it to the model and wait for the
// model to pick an element, publishing one post would cost tens of thousands of tokens and tens
// of seconds. Do it once, record it, then replay it.
//
// The only hard part is LOCATING ELEMENTS. A snapshot tags `[ref=N]` where N is the
// backendDOMNodeId - that number changes on every page load, so recording it is useless. So
// when recording, we turn the ref into something human-readable that stays valid after a reload:
// role + name from the accessibility tree, plus an index when several elements collide. That is
// also what the model sees in a snapshot, so a workflow read back still makes sense.
//
// When a replay breaks we do NOT guess: we stop at exactly that step and return the reason with a
// snapshot, so the model can take over and fix the workflow. Guessing on a real social account is
// the fastest way to click the wrong Delete button.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkflowError, sleep } from './common.mjs';
import { findTarget, findAllTargets } from './match.mjs';
import { credRef, hasCred, substituteKeepingCred, fillCred, substituteDeep } from './params.mjs';
import { isBareFileName, saveNew, validate } from './validate.mjs';

// The pieces of a workflow live in the sibling modules below: element matching (match.mjs), {{placeholders}} and
// parameters (params.mjs), the op table and validate() (validate.mjs), the workflow files (store.mjs) and the recorder
// (recorder.mjs). This file replays a workflow; everything is imported from here.
export { WorkflowError } from './common.mjs';
export { candidates, describeTarget, findTarget, findAllTargets } from './match.mjs';
export { isOutVar, isCredVar, CRED_FIELDS, credRef, LOGIN_DETECT, substitute, substituteDeep, paramsOf } from './params.mjs';
export { OPS, COMPARISONS, validate, isValidWorkflowName } from './validate.mjs';
export { createStore } from './store.mjs';
export { Recorder } from './recorder.mjs';

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------



/** Jumps out of a loop. Uses an exception because a `break` step can sit deep inside nested `if`s. */
class LoopSignal extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind; // 'break' | 'continue'
  }
}

/**
 * Runs a workflow on a Browser. Does not throw when a step fails: returns a result with
 * `ok: false` plus the step index and a snapshot, so the model can take over at the right spot.
 *
 * `data` is the layer that reads files and calls external APIs (data.mjs). It can be injected so tests touch
 * neither disk nor network.
 */
export async function runWorkflow(
  browser,
  wf,
  {
    params = {}, onStep = null, defaultTimeoutMs = 10000, stepCapMs = 60000, data = null, screenshotDir = null,
    allowLocalHttp = false, tunnel = null, maxSteps = 10000,
    // ensureLogin: reads the login workflow by name, plus two hooks provided by the Local API -
    // `begin(service)` asks for permission (assigned state, account flag, attempt cap, per-credential lock)
    // and returns a function that releases the lock; `report(service, status, { error })` records the outcome.
    loadWorkflow = null, logins = null,
    // writeData writes into this folder; `downloads` = { dir, list(), pollMs? } is the profile's download folder.
    exportDir = null, downloads = null,
  } = {},
) {
  validate(wf);
  const extracted = {};
  // Files already in the download folder when the run starts: waitDownload only returns files that are NEW.
  const seenDownloads = new Set((downloads?.list?.() ?? []).map((f) => `${f.name}|${f.modifiedAt}`));
  // waitResponse only takes responses newer than this mark, and moves it forward each time it takes one.
  let responseMark = browser.responseMark?.() ?? 0;
  const log = [];
  let stepsRun = 0;

  /**
   * Hard cap for ONE step: that step's timeout plus `stepCapMs`. A last line of defence,
   * not a normal way to wait.
   *
   * Why: `timeoutMs` only guards the element-polling loop, while a single CDP command has no
   * guard at all. Measured on Chrome 158: a page that opens `alert()` freezes the renderer,
   * `Input.dispatchMouseEvent` and `Accessibility.getFullAXTree` never answer, and the whole
   * workflow hangs forever - no error, no log, nothing. For a tool that runs unattended that is
   * the worst failure: it also holds the profile and its Chrome. Better to stop and report.
   *
   * Only wraps LEAF steps. Wrapping a whole loop would cut off a perfectly healthy 500-row `forEach`.
   */
  const withStepCap = async (task, ms, op) => {
    let timer;
    try {
      return await Promise.race([
        task,
        new Promise((_, rej) => {
          timer = setTimeout(
            () =>
              rej(
                new WorkflowError(
                  `Step "${op}" did not respond after ${ms}ms - the page may have a JS dialog (alert/confirm) open that blocks rendering entirely`,
                ),
              ),
            ms,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const waitTarget = async (target, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = findTarget(await browser.axNodes(), target);
      if (hit) return hit;
      if (Date.now() >= deadline) return null;
      await sleep(400);
    }
  };

  const need = async (target, timeoutMs, task) => {
    const hit = await waitTarget(target, timeoutMs);
    if (!hit) throw new WorkflowError(`Could not find ${target.role} "${target.name ?? target.text ?? ''}" after ${timeoutMs}ms to ${task}`);
    return hit;
  };

  const scopeOf = () => ({ params, out: extracted });
  const needData = (op) => {
    if (!data) throw new WorkflowError(`Step "${op}" needs the data layer (data.mjs), which this run does not have`);
    return data;
  };

  // --- conditions for if/while/switch -----------------------------------------
  //
  // Deliberately NO eval or string expressions: a workflow can be shared between users, and a
  // workflow that can run arbitrary code inside the Node process is a backdoor, not a feature.
  // Every comparison here is data, not code.
  const compare = {
    equals: (a, b) => a === b,
    notEquals: (a, b) => a !== b,
    contains: (a, b) => a.toLowerCase().includes(b.toLowerCase()),
    notContains: (a, b) => !a.toLowerCase().includes(b.toLowerCase()),
    startsWith: (a, b) => a.toLowerCase().startsWith(b.toLowerCase()),
    endsWith: (a, b) => a.toLowerCase().endsWith(b.toLowerCase()),
    matches: (a, b) => new RegExp(b).test(a),
    gt: (a, b) => Number(a) > Number(b),
    gte: (a, b) => Number(a) >= Number(b),
    lt: (a, b) => Number(a) < Number(b),
    lte: (a, b) => Number(a) <= Number(b),
    empty: (a) => a === '',
    notEmpty: (a) => a !== '',
  };

  async function holds(cond, timeoutMs) {
    if (cond.not) return !(await holds(cond.not, timeoutMs));
    if (cond.all) {
      for (const c of cond.all) if (!(await holds(c, timeoutMs))) return false;
      return true;
    }
    if (cond.any) {
      for (const c of cond.any) if (await holds(c, timeoutMs)) return true;
      return false;
    }
    // `exists`/`missing` poll ONCE by default, without waiting: a condition inside a loop that waits
    // 10 seconds per iteration would make a 100-iteration loop take almost 17 minutes just to ask "is it there yet?".
    if (cond.cookie) {
      if (typeof browser.hasCookie !== 'function') throw new WorkflowError('The "cookie" condition needs a real Browser');
      return browser.hasCookie(cond.cookie);
    }
    if (cond.exists) return !!(await waitTarget(cond.exists, Number(cond.timeoutMs) || 0));
    if (cond.missing) return !(await waitTarget(cond.missing, Number(cond.timeoutMs) || 0));
    const f = compare[cond.is];
    return f(String(cond.left ?? ''), String(cond.right ?? ''));
  }

  // --- leaf steps ------------------------------------------------------------
  async function runLeaf(step, timeoutMs) {
    switch (step.op) {
      case 'navigate':
        await browser.navigate(step.url);
        break;
      case 'back':
        await browser.back();
        break;
      case 'forward':
        await browser.forward();
        break;
      case 'reload':
        await browser.reload();
        break;
      case 'newTab':
        await browser.newTab();
        if (step.url) await browser.navigate(step.url);
        break;
      case 'switchTab':
        if (step.url !== undefined && step.url !== '') await browser.selectTabByUrl(String(step.url));
        else await browser.selectTab(Number(step.index));
        break;
      case 'waitTab':
        await browser.waitTab(String(step.url), { timeoutMs });
        break;
      case 'waitUrl': {
        const cond = step.contains !== undefined && step.contains !== '' ? { urlContains: String(step.contains) } : { urlNotContains: String(step.notContains) };
        const r = await browser.waitUntil(cond, { timeoutMs });
        if (!r.met) {
          throw new WorkflowError(
            cond.urlContains !== undefined
              ? `URL still does not contain "${cond.urlContains}" after ${timeoutMs}ms (now ${r.url})`
              : `URL still contains "${cond.urlNotContains}" after ${timeoutMs}ms (now ${r.url})`,
          );
        }
        break;
      }
      case 'mouse': {
        const hasXY = step.x !== undefined && step.y !== undefined;
        if (step.action === 'down') await browser.mouseDown(hasXY ? { x: Number(step.x), y: Number(step.y) } : {});
        else if (step.action === 'move') await browser.mouseMove(Number(step.x), Number(step.y));
        else await browser.mouseUp();
        break;
      }
      case 'closeTab':
        await browser.closeTab(step.index === undefined ? undefined : Number(step.index));
        break;
      case 'sleep': {
        // Replay is when detection is easiest: there is no model thinking in between, so the event
        // sequence is perfectly regular. `sleep` is the only place with spare time, so move the mouse
        // here - in parallel, without lengthening the step. `drift` exists only on a real Browser, so skip it if absent.
        // `maxMs` turns it into a random pause within a range: pausing exactly 3000ms every time is
        // also a fingerprint.
        const lo = Number(step.ms);
        const hi = step.maxMs === undefined ? lo : Number(step.maxMs);
        const ms = lo + Math.floor(Math.random() * Math.max(0, hi - lo + 1));
        await Promise.all([sleep(ms), ms >= 2000 ? browser.drift?.().catch(() => {}) : null]);
        break;
      }
      case 'key':
        await browser.key(step.name, { modifiers: step.modifiers ?? 0 });
        break;
      case 'scroll': {
        if (step.target) await browser.scrollIntoView((await need(step.target, timeoutMs, 'scroll to')).ref);
        else await browser.scroll({ dy: step.pixels ?? null, up: step.direction === 'up' });
        break;
      }
      case 'waitForText': {
        if (step.gone) {
          const r = await browser.waitUntil({ textGone: String(step.text) }, { timeoutMs });
          if (!r.met) throw new WorkflowError(`Waited ${timeoutMs}ms but the text "${step.text}" is still there`);
          break;
        }
        const deadline = Date.now() + timeoutMs;
        let seen = false;
        while (!seen && Date.now() < deadline) {
          const snap = await browser.snapshot();
          seen = snap.toLowerCase().includes(String(step.text).toLowerCase());
          if (!seen) await sleep(400);
        }
        if (!seen) throw new WorkflowError(`Waited ${timeoutMs}ms but did not see the text "${step.text}"`);
        break;
      }
      case 'waitFor': {
        if (!(await waitTarget(step.target, timeoutMs))) {
          throw new WorkflowError(`Waited ${timeoutMs}ms but did not see ${step.target.role} "${step.target.name ?? ''}"`);
        }
        break;
      }
      case 'waitGone': {
        // Waits for it to DISAPPEAR, not to appear: after clicking Save, the spinner going away
        // is what means done, whereas waiting for a new element often has nothing new to wait for.
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          if (!findTarget(await browser.axNodes(), step.target)) break;
          if (Date.now() >= deadline) {
            throw new WorkflowError(`Waited ${timeoutMs}ms but ${step.target.role} "${step.target.name ?? ''}" is still there`);
          }
          await sleep(400);
        }
        break;
      }
      case 'click':
        if (step.target) await browser.click((await need(step.target, timeoutMs, 'click')).ref);
        else await browser.clickAt(Number(step.x), Number(step.y), { button: step.button ?? 'left', clickCount: step.double ? 2 : 1 });
        break;
      case 'type': {
        const ref = (await need(step.target, timeoutMs, 'type')).ref;
        const opts = { clear: step.clear ?? false, submit: step.submit ?? false };
        const cred = credRef(step.text);
        if (cred) {
          if (typeof browser.typeSecret !== 'function') {
            throw new WorkflowError('A step that types {{cred.…}} only runs through the Local API (which has the credential vault)');
          }
          await browser.typeSecret(ref, cred, opts);
        } else {
          await browser.type(ref, step.text, opts);
        }
        break;
      }
      case 'hover':
        await browser.hover((await need(step.target, timeoutMs, 'hover')).ref);
        break;
      case 'focus':
        await browser.focus((await need(step.target, timeoutMs, 'focus')).ref);
        break;
      case 'select':
        await browser.selectOption((await need(step.target, timeoutMs, 'select')).ref, {
          value: step.value,
          label: step.label,
        });
        break;
      case 'check':
        await browser.setChecked((await need(step.target, timeoutMs, 'tick')).ref, step.checked ?? true);
        break;
      case 'upload':
        await browser.upload(
          (await need(step.target, timeoutMs, 'upload files to')).ref,
          Array.isArray(step.paths) ? step.paths : [step.paths],
        );
        break;
      case 'dragAndDrop':
        await browser.dragAndDrop(
          (await need(step.from, timeoutMs, 'drag')).ref,
          (await need(step.to, timeoutMs, 'drop onto')).ref,
        );
        break;
      case 'screenshot': {
        // Write to a FILE and keep the path, not the image itself. A base64 image is tens of thousands
        // of characters; leaving it in `extracted` sends it straight into the model's context through
        // outis_workflow_run - exactly what workflows exist to avoid.
        if (!screenshotDir) throw new WorkflowError('Step "screenshot" needs a place to save images, which this run does not have');
        // Accepts a bare FILE NAME only. A workflow can be shared between users, so letting it
        // choose the path would open the door to overwriting any file on the machine.
        const fileName = String(step.path);
        if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
          throw new WorkflowError(`screenshot: "path" only accepts a file name, not a path ("${fileName}")`);
        }
        const shot = await browser.screenshot({
          ref: step.target ? (await need(step.target, timeoutMs, 'screenshot')).ref : null,
          fullPage: step.fullPage ?? false,
        });
        mkdirSync(screenshotDir, { recursive: true });
        const filePath = join(screenshotDir, fileName);
        writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
        if (step.as) extracted[step.as] = filePath;
        break;
      }
      case 'script': {
        // Runs JS written by the workflow author, in the page. NOT code fetched from the page - that
        // is the dangerous part. This single op replaces a dozen fiddly ones (reading computed
        // style, calling the page's internal functions, changing a value without the keyboard).
        const ref = step.target ? (await need(step.target, timeoutMs, 'run the script on')).ref : null;
        const v = await browser.evaluate(step.code, { ref });
        if (step.as) extracted[step.as] = v;
        break;
      }
      case 'extract': {
        const what = step.what ?? 'text';
        if (what === 'url' || what === 'title') {
          extracted[step.as] = (await browser.pageInfo())[what] ?? null;
        } else if (what === 'attribute') {
          extracted[step.as] = await browser.attrOf((await need(step.target, timeoutMs, 'read the attribute of')).ref, step.name);
        } else {
          const hit = await need(step.target, timeoutMs, 'extract from');
          // name first, inner text second: buttons/links keep their label as before, and only
          // paragraphs (empty name) fall through to the text. Keeps the behaviour of already-recorded workflows.
          extracted[step.as] = what === 'value' ? hit.value : hit.name || hit.text || '';
        }
        break;
      }
      case 'extractAll': {
        // Scrape a list: every matching element, not just the first. Without this op, getting
        // 50 result rows would take 50 extract steps with nth 0..49.
        const list = findAllTargets(await browser.axNodes(), step.target);
        const what = step.what ?? 'text';
        extracted[step.as] = list.map((c) => (what === 'value' ? c.value : c.name || c.text || ''));
        break;
      }
      case 'set':
        // Assigns directly. `value` has already had {{...}} substituted, so this is also the way to
        // concatenate strings and copy values between names.
        extracted[step.as] = step.value ?? null;
        break;
      case 'loadData':
        extracted[step.as] = await needData('loadData').readTable(step.path, { sheet: step.sheet });
        break;
      case 'writeData': {
        if (!exportDir) throw new WorkflowError('Step "writeData" needs an export folder, which this run does not have');
        const file = String(step.file);
        if (!isBareFileName(file)) throw new WorkflowError(`writeData: "file" only accepts a bare file name, not a path ("${file}")`);
        const path = join(exportDir, file);
        await needData('writeData').writeTable(path, step.rows, { append: step.overwrite !== true });
        if (step.as) extracted[step.as] = path;
        break;
      }
      case 'waitDownload': {
        if (!downloads) throw new WorkflowError('Step "waitDownload" needs the profile\'s download folder, which this run does not have');
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const files = downloads.list();
          const fresh = files.find((f) => f.complete && !seenDownloads.has(`${f.name}|${f.modifiedAt}`));
          if (fresh) {
            seenDownloads.add(`${fresh.name}|${fresh.modifiedAt}`);
            if (step.as) extracted[step.as] = fresh.path;
            break;
          }
          if (Date.now() >= deadline) {
            const pending = files.filter((f) => !f.complete).map((f) => f.name);
            throw new WorkflowError(`No new download finished within ${timeoutMs}ms${pending.length ? ` (still downloading: ${pending.join(', ')})` : ''}`);
          }
          await sleep(downloads.pollMs ?? 500);
        }
        break;
      }
      case 'waitResponse': {
        const r = await browser.waitResponse({ url: String(step.url), after: responseMark, timeoutMs });
        responseMark = r.id;
        if (step.as) extracted[step.as] = await browser.responseBody(r.id, { path: step.path ?? null });
        break;
      }
      case 'http': {
        const usesCred = hasCred(step.headers) || hasCred(step.body);
        let headers = step.headers ?? {};
        let body = step.body;
        if (usesCred) {
          if (typeof browser.resolveSecret !== 'function') {
            throw new WorkflowError('An http step that uses {{cred.…}} only runs through the Local API (which has the credential vault)');
          }
          // Ask the vault using the request URL as the "page": if it does not match the credential's `origins`, it is
          // refused BEFORE anything is sent.
          const ask = ({ service, field }) => browser.resolveSecret({ service, field, topUrl: step.url, frameUrl: step.url });
          headers = await fillCred(headers, ask);
          body = await fillCred(body, ask);
        }
        const toFile = step.saveTo !== undefined && step.saveTo !== '';
        if (toFile && !downloads?.dir) throw new WorkflowError('http "saveTo" needs the profile\'s download folder, which this run does not have');
        if (toFile && !isBareFileName(String(step.saveTo))) throw new WorkflowError(`http: "saveTo" only accepts a bare file name, not a path ("${step.saveTo}")`);
        const r = await needData('http').httpRequest({
          // A file download: keep the bytes as they are, and allow a file-sized body rather than a JSON-sized one.
          ...(toFile ? { raw: true, maxBytes: 50 * 1024 * 1024 } : {}),
          url: step.url,
          method: step.method ?? 'GET',
          headers,
          body,
          // The secret is already in the header/body: do not carry it along on a redirect to another origin.
          sameOriginRedirectsOnly: usesCred,
          timeoutMs,
          // By default goes through the SAME proxy as the tab. If, in one session, the API is called
          // from the machine's IP while the browser goes through the proxy, the two IP sources can be
          // linked to each other - exactly what this tool exists to avoid. `direct: true` is the
          // conscious escape hatch, for internal APIs the proxy cannot reach.
          tunnel: step.direct === true ? null : tunnel,
          // Deliberately NOT read from the step. If a workflow passed around between people could
          // enable calling 127.0.0.1 itself, it could read every internal service on the machine that runs it.
          // This permission belongs to whoever starts the run, lives in the server configuration, not in the workflow file.
          allowLocal: allowLocalHttp,
        });
        if (toFile) {
          mkdirSync(downloads.dir, { recursive: true });
          const path = saveNew(downloads.dir, String(step.saveTo), Buffer.isBuffer(r.body) ? r.body : Buffer.from(String(r.body ?? '')));
          extracted[step.as] = path;
        } else {
          extracted[step.as] = step.path ? needData('http').getPath(r.body, step.path) : r.body;
        }
        if (step.statusAs) extracted[step.statusAs] = r.status;
        break;
      }
      case 'break':
        throw new LoopSignal('break');
      case 'continue':
        throw new LoopSignal('continue');
    }
  }

  // --- running a block -------------------------------------------------------
  //
  // `path` is the step path like "3.2.1" so error messages point at the right place in a nested workflow;
  // `failedAt` is still the index within its own block, so flat workflows are unchanged.
  async function runBlock(steps, path) {
    for (const [i, raw] of steps.entries()) {
      const at = path ? `${path}.${i + 1}` : String(i + 1);
      const t0 = Date.now();
      let step = { ...raw };
      if (++stepsRun > maxSteps) {
        throw Object.assign(new WorkflowError(`Ran more than ${maxSteps} steps - the loop most likely never stops`), { at, raw, op: raw.op });
      }
      try {
        // Deep substitution, so `target.name` and `target.text` also accept {{...}} - you can
        // parameterise "which one to click", not only "what to type".
        //
        // Except the LAZY keys. Loop bodies and conditions must be substituted AGAIN on every
        // iteration, because the loop variable only has a value once that iteration starts.
        // Substituting once up front would make `{{out.row}}` in a `forEach` body blow up with
        // "no value yet" right before the first iteration gets to run.
        const lazy = {};
        for (const k of ['steps', 'else', 'cases', 'cond', 'check', 'detect']) {
          if (step[k] !== undefined) {
            lazy[k] = step[k];
            delete step[k];
          }
        }
        // `{{cred.…}}` goes through untouched to the type step, bypassing the substituter.
        if (step.op === 'type' && credRef(step.text)) lazy.text = step.text;
        if (lazy.text !== undefined) delete step.text;
        // http: substitute regular {{...}} in headers/body, keep {{cred.…}} for send time.
        if (step.op === 'http') {
          for (const k of ['headers', 'body']) {
            if (hasCred(step[k])) {
              lazy[k] = substituteKeepingCred(step[k], scopeOf());
              delete step[k];
            }
          }
        }
        step = { ...substituteDeep(step, scopeOf()), ...lazy };
        const timeoutMs = Number(step.timeoutMs) || defaultTimeoutMs;
        const subst = (v) => substituteDeep(v, scopeOf());

        if (step.op === 'if') {
          const branch = (await holds(subst(step.cond), timeoutMs)) ? step.steps : (step.else ?? []);
          await runBlock(branch, at);
        } else if (step.op === 'switch') {
          const subject = String(step.on ?? '');
          const match = step.cases.find((c) => compare[c.is ?? 'equals'](subject, String(subst(c.value) ?? '')));
          await runBlock(match ? match.steps : (step.else ?? []), at);
        } else if (step.op === 'loop' || step.op === 'forEach' || step.op === 'while') {
          await runLoop(step, at, timeoutMs, subst);
        } else if (step.op === 'ensureLogin') {
          await runEnsureLogin(step, at, subst);
        } else {
          // The cap = the step's OWN timeout plus `stepCapMs`. Added rather than taking the max, so a
          // step that deliberately waits long is not cut off by the fence, while the cap is still a
          // predictable number instead of jumping to 30 seconds no matter what anyone set.
          await withStepCap(runLeaf(step, timeoutMs), timeoutMs + stepCapMs, step.op);
        }
        log.push({ step: i + 1, at, op: step.op, ms: Date.now() - t0 });
        onStep?.({ index: i, at, step, ok: true });
      } catch (e) {
        if (e instanceof LoopSignal) throw e; // break/continue pass straight through, they are not errors
        if (e.at) throw e; // error from a child block: keep the deepest path
        log.push({ step: i + 1, at, op: step.op, ms: Date.now() - t0, error: e.message });
        onStep?.({ index: i, at, step, ok: false, error: e.message });
        throw Object.assign(e, { at, raw, stepIndex: i + 1 });
      }
    }
  }

  /**
   * ensureLogin. If the session is alive, carry on immediately. If not, ask for permission (the `begin` hook: it may wait while
   * another profile logs into the same account, or refuse because of a flag/cap), run the login workflow's steps
   * IN PLACE, then re-probe until the session is up or one of the `detect` states matches.
   */
  async function runEnsureLogin(step, at, subst) {
    const svc = step.service;
    const sessionUp = () => holds(subst(step.check), 0);
    if (await sessionUp()) {
      await logins?.report(svc, 'logged_in');
      return;
    }
    if (!logins || !loadWorkflow) throw new WorkflowError('ensureLogin only runs through the Local API (which has the credential vault)');
    let sub;
    try {
      sub = validate(loadWorkflow(step.workflow));
    } catch (e) {
      throw new WorkflowError(`ensureLogin: could not read the login workflow "${step.workflow}": ${e.message}`);
    }
    const nestsLogin = (steps) => steps.some((x) => x?.op === 'ensureLogin' || ['steps', 'else'].some((k) => Array.isArray(x?.[k]) && nestsLogin(x[k])) || (x?.cases ?? []).some((c) => nestsLogin(c.steps ?? [])));
    if (nestsLogin(sub.steps)) throw new WorkflowError(`ensureLogin: the login workflow "${step.workflow}" must not contain ensureLogin`);
    let release;
    try {
      release = await logins.begin(svc);
    } catch (e) {
      throw new WorkflowError(e.message);
    }
    try {
      let loginError = null;
      try {
        await runBlock(sub.steps, `${at}>${step.workflow}`);
      } catch (e) {
        if (!(e instanceof LoopSignal)) loginError = e;
      }
      const deadline = Date.now() + (Number(step.verifyMs) || 15000);
      for (;;) {
        if (await sessionUp()) {
          await logins.report(svc, 'logged_in');
          return;
        }
        for (const [st, c] of Object.entries(step.detect ?? {})) {
          if (await holds(subst(c), 0).catch(() => false)) {
            await logins.report(svc, st, { error: loginError?.message });
            throw new WorkflowError(`Login to ${svc} failed: ${st}`);
          }
        }
        if (Date.now() >= deadline) break;
        await sleep(1000);
      }
      await logins.report(svc, 'failed', { error: loginError?.message ?? 'session did not come up after running the login workflow' });
      throw new WorkflowError(`Login to ${svc} failed${loginError ? `: ${loginError.message}` : ' (session did not come up)'}`);
    } finally {
      release();
    }
  }

  async function runLoop(step, at, timeoutMs, subst) {
    // Every loop has an iteration cap. A `while` loop depends on page state, and the page may
    // never change - without a cap it spins forever, holding the profile and Chrome.
    const maxLoops = Number(step.maxLoops) || 1000;
    const items =
      step.op === 'forEach'
        ? Array.isArray(step.list)
          ? step.list
          : (() => {
              throw new WorkflowError(`forEach: "list" must be an array, got ${typeof step.list}`);
            })()
        : null;
    const rounds = step.op === 'loop' ? Number(step.times) : step.op === 'forEach' ? items.length : maxLoops;

    for (let n = 0; n < Math.min(rounds, maxLoops); n++) {
      // Re-substituted every iteration: a `while` condition almost always looks at something that just changed in the loop body.
      if (step.op === 'while' && !(await holds(subst(step.cond), timeoutMs))) break;
      // The loop variable goes into `out` like any other value, so inside the loop body use
      // {{out.<as>}} exactly like an extract result - one rule instead of two.
      if (step.as) extracted[step.as] = step.op === 'forEach' ? items[n] : n;
      if (step.indexAs) extracted[step.indexAs] = n;
      try {
        await runBlock(step.steps, `${at}#${n + 1}`);
      } catch (e) {
        if (e instanceof LoopSignal && e.kind === 'break') return;
        if (e instanceof LoopSignal && e.kind === 'continue') continue;
        throw e;
      }
    }
  }

  try {
    await runBlock(wf.steps, '');
  } catch (e) {
    if (e instanceof LoopSignal) {
      return { ok: true, extracted, log }; // break outside a loop: treated as an early stop, not an error
    }
    return {
      ok: false,
      failedAt: e.stepIndex ?? null,
      at: e.at ?? null,
      failedStep: e.raw ?? null,
      error: e.message,
      extracted,
      log,
      // So the model knows where the page is and can fix things, instead of having to take a fresh snapshot.
      //
      // This needs a cap too: the very thing that broke the step often breaks the snapshot as well.
      // Measured: the page opened alert(), the click step was cut off on time by the cap, then this
      // very line hung forever - the error had been caught yet nobody received it. 5 seconds is enough for a page that is still alive.
      snapshot: await withStepCap(browser.snapshot(), Math.min(5000, stepCapMs), 'snapshot').catch(() => null),
    };
  }
  return { ok: true, extracted, log };
}
