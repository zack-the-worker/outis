// Browser methods that work on one element through the DOM: focus, select, check, upload, read an attribute, and
// evaluate JS in the page.
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { ToolError, clean } from './common.mjs';
import { EVAL_MAX_CHARS, EVAL_SAFE, LIVE_PROPS, excText, cut, bodySyntaxError } from './evaluate.mjs';
import { inPageGuard, apiTabRefused } from './apiguard.mjs';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const domMethods = {
  /** Whether there is a cookie `name` (not yet expired) for the domain `domain` (including subdomains). */
  async hasCookie({ name, domain = null }) {
    const { cookies } = await this.cdp.send('Storage.getCookies');
    const now = Date.now() / 1000;
    const d = domain ? String(domain).toLowerCase().replace(/^\./, '') : null;
    return cookies.some((c) => {
      if (c.name !== name) return false;
      if (!c.session && c.expires > 0 && c.expires < now) return false;
      if (!d) return true;
      const cd = c.domain.toLowerCase().replace(/^\./, '');
      return cd === d || cd.endsWith(`.${d}`);
    });
  },

  // -------------------------------------------------------------------------
  // Reading and setting element values
  // -------------------------------------------------------------------------

  // Node and session must travel together: backendNodeId only has meaning in the process that produced it,
  // so the ref of an OOPIF ("f1-42") must be sent to that frame's own session. Every method below
  // gets this pair through here, so no place forgets the iframe branch.
  async nodeAt(ref) {
    const { sessionId } = await this.page();
    const { backendNodeId, frame } = this.resolveRef(ref);
    return { backendNodeId, frame, sessionId: frame?.sessionId ?? sessionId };
  },

  /** The RemoteObject of the element, in the element's own frame. */
  async objectOf(ref) {
    const { backendNodeId, sessionId } = await this.nodeAt(ref);
    const r = await this.cdp.send('DOM.resolveNode', { backendNodeId }, sessionId).catch(() => null);
    const objectId = r?.object?.objectId;
    if (!objectId) {
      throw new ToolError(`Element ref=${ref} is gone (the page may have changed). Call outis_snapshot and use a ref from the new snapshot.`);
    }
    return { objectId, sessionId, backendNodeId };
  },

  /**
   * Runs a JS function ON the element itself (`this` is the element) and gets the value back.
   *
   * One single place handles three easy-to-forget things: sending to the right iframe session, turning a JS error in
   * the page into a readable `ToolError`, and releasing the objectId (if not released, every call keeps
   * a reference, and the page cannot free a detached DOM).
   */
  async callOn(ref, functionDeclaration, args = []) {
    const { objectId, sessionId } = await this.objectOf(ref);
    try {
      const r = await this.cdp.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
      }, sessionId);
      if (r.exceptionDetails) throw new ToolError(`JavaScript error on ref=${ref}: ${excText(r.exceptionDetails)}`);
      return r.result?.value;
    } finally {
      await this.cdp.send('Runtime.releaseObject', { objectId }, sessionId).catch(() => {});
    }
  },

  /**
   * Puts the keyboard cursor into an element without clicking the mouse.
   *
   * Used when clicking has side effects: an input under an overlay, a button that submits the form when clicked, or a box
   * where a click puts the cursor in the middle of the text rather than at the end. In exchange there is NO behavioural trace
   * (no mousemove, no mousedown), so any page measuring behaviour sees a box that just got focus naturally
   * — which is why `type` still really clicks, and this is only a detour when needed.
   */
  async focus(ref) {
    const { backendNodeId, sessionId } = await this.nodeAt(ref);
    try {
      await this.cdp.send('DOM.focus', { backendNodeId }, sessionId);
    } catch (e) {
      throw new ToolError(`Element ref=${ref} cannot be focused (${clean(e.message, 120)}). It may be hidden, disabled, or no longer on the page.`);
    }
  },

  /**
   * Selects an option in a native `<select>`, by `value` or by the visible text (`label`).
   *
   * It does NOT click the mouse on the `<select>` tag, and that needs explaining.
   * MEASURED on Chrome 158 (macOS, a home-built test page): sending `mousePressed` to a `<select>`
   * opens the option popup at the OPERATING SYSTEM level, and from there it is a very easy dead end:
   * - The AX tree after the click *looks* usable: the combobox becomes `[expanded]` and below it is a
   *   `MenuListPopup` with every `option` having a proper ref. But clicking an option's ref gives
   *   an empty `DOM.getContentQuads` (an option has no bounding box in the page's layout),
   *   so `locate` throws "not visible" after exactly 1 ms. There is no way to click the option.
   * - The popup is an operating-system window, while `Input.dispatchMouseEvent` is injected straight into the
   *   rendering process: measured, while the popup was open, a click on ANOTHER checkbox of the
   *   page still arrived and still ticked it. That means the event passes through the popup down to the page
   *   underneath — clicking the coordinates of an option in the popup mis-clicks whatever sits under it.
   * - After that whole sequence: `select.value` is still empty, `input`/`change` were counted 0 times, and the popup is
   *   still hanging on screen.
   *
   * So the route that works is to set `selectedIndex` and then FIRE `input` and `change` ourselves with `bubbles: true`.
   * Those two events are required, not for completeness: React listens to `change` (internally named
   * onChange but attached to the real `input`/`change` events), and Vue `v-model` on a select listens to
   * `change`. Setting `.value` alone changes the value on screen while the framework's state stays
   * unchanged — on submit the old value is sent, the hardest kind of failure to see.
   *
   * It still moves the mouse there and focuses first: the click cannot be sent, but the mouse trajectory to the box
   * and the box having focus are the part of the behavioural trace that can still be kept.
   *
   * Selects only ONE option: `selectedIndex` on a `<select multiple>` clears all the other selected options.
   * Selecting several is a job for Ctrl+click, not done because no page needing it has been met yet.
   */
  async selectOption(ref, { value = null, label = null } = {}) {
    if (value === null && label === null) throw new ToolError('selectOption needs either a value or a label to pick.');
    await this.hover(ref).catch(() => {}); // the box may be out of the viewport in a way that cannot be scrolled to: that is no reason to give up the whole job
    await this.focus(ref).catch(() => {});
    await this.pause(120, 320); // a real person reads the list for a beat and only then chooses
    const r = await this.callOn(ref, `function (value, label) {
      if (this.tagName !== 'SELECT') return { kind: 'tag', tag: this.tagName.toLowerCase() };
      if (this.disabled) return { kind: 'disabled' };
      const opts = [...this.options];
      const text = (o) => (o.label || o.textContent || '').replace(/\\s+/g, ' ').trim();
      let i = -1;
      if (value !== null && value !== undefined) i = opts.findIndex((o) => o.value === String(value));
      if (i < 0 && label !== null && label !== undefined) {
        const want = String(label).replace(/\\s+/g, ' ').trim();
        i = opts.findIndex((o) => text(o) === want);
        if (i < 0) i = opts.findIndex((o) => text(o).toLowerCase() === want.toLowerCase());
      }
      if (i < 0) return { kind: 'missing', options: opts.slice(0, 50).map((o) => ({ value: o.value, label: text(o) })), total: opts.length };
      if (opts[i].disabled) return { kind: 'optionDisabled', label: text(opts[i]) };
      this.selectedIndex = i;
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return { kind: 'ok', value: opts[i].value, label: text(opts[i]), index: i };
    }`, [value, label]);
    const asked = value !== null ? `value "${value}"` : `label "${label}"`;
    if (r.kind === 'tag') {
      throw new ToolError(`ref=${ref} is a <${r.tag}>, not a <select>. For a custom dropdown built from div/li, click it open and then click the option you want.`);
    }
    if (r.kind === 'disabled') throw new ToolError(`The <select> at ref=${ref} is disabled.`);
    if (r.kind === 'optionDisabled') throw new ToolError(`Option "${r.label}" is disabled in the <select> at ref=${ref}.`);
    if (r.kind === 'missing') {
      const list = r.options.map((o) => `"${o.label}" (value "${o.value}")`).join(', ');
      throw new ToolError(`No option matching ${asked} in the <select> at ref=${ref}. It has ${r.total} option(s): ${cut(list, 600)}`);
    }
    const { sessionId } = await this.page();
    await this.settle(sessionId);
    return { value: r.value, label: r.label };
  },

  /**
   * Ticks or unticks a checkbox / radio, including the kind built from a div with `aria-checked`.
   *
   * Only clicks when the current state DIFFERS from the desired state. The reason is not saving one
   * click: calling `setChecked(ref, true)` twice and clicking both times would untick on the second call —
   * while the caller (workflow replay, a model retrying after a network error) is asking for a STATE,
   * not a click. It really clicks rather than setting `.checked` because a checkbox with a full
   * mousemove/mousedown/mouseup is something the page sees very differently.
   */
  async setChecked(ref, checked) {
    const want = !!checked;
    const read = () => this.callOn(ref, `function () {
      const tag = this.tagName.toLowerCase();
      const type = (this.getAttribute('type') || '').toLowerCase();
      const role = (this.getAttribute('role') || '').toLowerCase();
      if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
        return { kind: type, checked: !!this.checked, disabled: !!this.disabled };
      }
      if (['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) {
        const aria = this.getAttribute('aria-checked');
        return { kind: role, checked: aria === 'true', mixed: aria === 'mixed',
          disabled: this.getAttribute('aria-disabled') === 'true' || this.hasAttribute('disabled') };
      }
      return { kind: null, tag, type, role };
    }`);
    const before = await read();
    if (!before.kind) {
      throw new ToolError(`ref=${ref} is a <${before.tag}>${before.role ? ` with role "${before.role}"` : ''}, not a checkbox, radio or switch. Use click for a plain button.`);
    }
    if (before.disabled) throw new ToolError(`The ${before.kind} at ref=${ref} is disabled, so it cannot be ${want ? 'checked' : 'unchecked'}.`);
    if (before.checked === want && !before.mixed) return { changed: false, checked: want };
    // Radio has no way to deselect: clicking it only selects it. Say the right way to do it instead of clicking
    // a meaningless click and reporting success.
    if (!want && before.kind.startsWith('radio')) {
      throw new ToolError(`A radio button cannot be unchecked by clicking it (ref=${ref}). Check a different radio in the same group instead.`);
    }
    await this.click(ref);
    // Some toggles change state in a framework tick rather than immediately in the handler.
    await this.pause(80, 200);
    const after = await read();
    if (after.checked !== want) {
      throw new ToolError(`Clicking ref=${ref} did not ${want ? 'check' : 'uncheck'} it (it is still ${after.checked ? 'checked' : 'unchecked'}). Something may be covering it, or the page rejected the change.`);
    }
    return { changed: true, checked: want };
  },

  /**
   * Puts a file into an `<input type="file">`.
   *
   * `ref` MUST be the `<input type="file">` tag itself, not the pretty "Choose file" button overlaid
   * on it (many pages hide the input and draw a replacement label/div — in the snapshot,
   * the one with a ref is usually that button). Clicking that button opens the operating system's file chooser dialog,
   * which CDP cannot control and which blocks all later commands, so nothing is clicked here:
   * `DOM.setFileInputFiles` attaches the file straight to the input and Chrome fires `change` itself like someone just
   * chose it.
   *
   * The path must be absolute, and is checked to really exist BEFORE sending: CDP accepts a nonexistent file
   * without complaint, the page sees an empty input, and the error only shows up at the "please choose a file" screen.
   */
  async upload(ref, paths) {
    const list = Array.isArray(paths) ? paths : [paths];
    if (!list.length) throw new ToolError('upload needs at least one file path.');
    const bad = list.filter((p) => typeof p !== 'string' || !p || !isAbsolute(p));
    if (bad.length) throw new ToolError(`File paths must be absolute, got: ${bad.map((p) => JSON.stringify(p)).join(', ')}.`);
    const missing = list.filter((p) => !existsSync(p) || !statSync(p).isFile());
    if (missing.length) {
      throw new ToolError(`No such file: ${missing.join(', ')}. Pass absolute paths to files that exist on the machine running the browser.`);
    }
    const el = await this.callOn(ref, `function () {
      return { tag: this.tagName.toLowerCase(), type: (this.getAttribute('type') || '').toLowerCase(), multiple: !!this.multiple, disabled: !!this.disabled };
    }`);
    if (el.tag !== 'input' || el.type !== 'file') {
      throw new ToolError(`ref=${ref} is a <${el.tag}${el.type ? ` type="${el.type}"` : ''}>, not a file input. upload only works on <input type="file">; if the page shows a styled button, take a snapshot and use the ref of the input itself.`);
    }
    if (el.disabled) throw new ToolError(`The file input at ref=${ref} is disabled.`);
    if (list.length > 1 && !el.multiple) {
      throw new ToolError(`The file input at ref=${ref} accepts a single file, but ${list.length} paths were given.`);
    }
    const { backendNodeId, sessionId } = await this.nodeAt(ref);
    try {
      await this.cdp.send('DOM.setFileInputFiles', { files: list, backendNodeId }, sessionId);
    } catch (e) {
      throw new ToolError(`Could not attach the file(s) to ref=${ref}: ${clean(e.message, 150)}`);
    }
    await this.pause(120, 300); // the page usually runs some handling (reading the name, previewing the image) after change
    return { files: list.length };
  },

  /**
   * One property of an element: href, src, class, data-*… `null` if absent.
   *
   * `value`, `checked`, `selected` read the LIVE DOM property and not the attribute, because
   * the attribute is only the initial value in the HTML — after a person types into a box `getAttribute('value')`
   * still returns the old text, and that is almost always the wrong answer to the question the model is asking.
   *
   * href/src are returned VERBATIM from the page, so they may be relative paths ("/login").
   * For the full URL use `evaluate('el.href', { ref })` — the live DOM property has already joined it.
   */
  async attrOf(ref, name) {
    if (typeof name !== 'string' || !name) throw new ToolError('attrOf needs an attribute name, for example "href".');
    if (LIVE_PROPS.has(name)) {
      const v = await this.callOn(ref, 'function (n) { return n in this ? this[n] : this.getAttribute(n); }', [name]);
      return v === undefined || v === null ? null : cut(v);
    }
    const { backendNodeId, sessionId } = await this.nodeAt(ref);
    const r = await this.cdp.send('DOM.describeNode', { backendNodeId }, sessionId).catch(() => null);
    const attrs = r?.node?.attributes;
    if (!attrs) {
      // A text node or a node that was removed: there is no attribute table at all.
      throw new ToolError(`Element ref=${ref} is gone or has no attributes. Call outis_snapshot and use a ref from the new snapshot.`);
    }
    for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i] === name) return cut(attrs[i + 1]);
    return null;
  },

  /**
   * Runs JavaScript in the page and returns the value.
   *
   * Accepts both an expression (`document.title`) and a function body (`const a = 1; return a`): tries the first
   * kind first, and on a SyntaxError reruns it as a function body. Models write both kinds, and making them remember
   * which kind they are in only costs a call to fix the syntax.
   *
   * With `ref` that element enters the expression under the name `el`, and the expression runs in EXACTLY the frame
   * that contains it (a ref "f1-42" lives in another process; running it in the main frame sees nothing).
   *
   * Two deliberate things:
   * - `await` works: both branches are wrapped in an async function with `awaitPromise: true`, so
   *   `await fetch(...)` waits before returning.
   * - The value is compacted RIGHT IN THE PAGE (see EVAL_SAFE) before it comes back: it goes straight into the model's
   *   context, and the `innerHTML` of a news page is hundreds of KB.
   */
  async evaluate(expression, { ref = null } = {}) {
    if (typeof expression !== 'string' || !expression.trim()) throw new ToolError('evaluate needs a JavaScript expression, for example "document.title".');
    const { sessionId: pageSession } = await this.page();
    // Two ways to read the same string, tried in this order.
    const bodies = [`return (${expression}\n);`, expression];
    // Checked again inside the page, in the same task as the caller's code: a redirect to the Local API after page()
    // would otherwise run the script there, and its side effects (a call with the page's token) need no result.
    const guard = inPageGuard(this.apiUrl, this.apiMark);
    let lastSyntax = null;
    for (const body of bodies) {
      // A body that does not parse by itself could close the wrapper below and escape the guard: never send it.
      const syntax = bodySyntaxError(body);
      if (syntax) {
        if (body !== bodies.at(-1)) { lastSyntax = syntax; continue; }
        throw new ToolError(`JavaScript error in the page: ${syntax}`);
      }
      const run = `${guard}const __v = await (async () => { ${body} })(); return (${EVAL_SAFE})(__v);`;
      let r;
      try {
        if (ref) {
          const { objectId, sessionId } = await this.objectOf(ref);
          try {
            r = await this.cdp.send('Runtime.callFunctionOn', {
              objectId,
              functionDeclaration: `async function (el) { ${run} }`,
              arguments: [{ objectId }],
              returnByValue: true,
              awaitPromise: true,
            }, sessionId);
          } finally {
            await this.cdp.send('Runtime.releaseObject', { objectId }, sessionId).catch(() => {});
          }
        } else {
          r = await this.cdp.send('Runtime.evaluate', {
            expression: `(async () => { ${run} })()`,
            returnByValue: true,
            awaitPromise: true,
          }, pageSession);
        }
      } catch (e) {
        // A syntax error in `functionDeclaration` makes CDP reject the whole command rather than returning
        // exceptionDetails, so send errors must be inspected too.
        if (/SyntaxError/.test(e.message) && body !== bodies.at(-1)) { lastSyntax = e.message; continue; }
        throw new ToolError(`Could not run the expression: ${clean(e.message, 200)}`);
      }
      const ex = r.exceptionDetails;
      if (ex) {
        const text = excText(ex);
        if (text.includes(this.apiMark)) throw new ToolError(apiTabRefused(''));
        if (/SyntaxError/.test(text) && body !== bodies.at(-1)) { lastSyntax = text; continue; }
        throw new ToolError(`JavaScript error in the page: ${text}`);
      }
      const value = r.result?.value;
      if (value === undefined) return null; // undefined does not survive JSON; null is something the model can read
      const json = JSON.stringify(value);
      if (json && json.length > EVAL_MAX_CHARS) {
        return `${json.slice(0, EVAL_MAX_CHARS)}… (value truncated here: ${json.length} chars of JSON in total)`;
      }
      return value;
    }
    throw new ToolError(`JavaScript error in the page: ${lastSyntax ?? 'syntax error'}`);
  },
};
