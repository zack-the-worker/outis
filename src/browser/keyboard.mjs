// Browser methods for the keyboard: key presses with modifiers, typing with rhythm and typos, and typing a stored
// secret (the value comes from resolveSecret and never comes back).
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { sleep, ToolError } from './common.mjs';
import { KEY_NAMES, MODIFIER_KEYS, MAC_EDIT_COMMANDS, modifierList, keySpec, US_UNSHIFTED, US_SHIFTED, charToKey, typeable, typeDelay, TYPO_RATE_DEFAULT, typoPlan, SHIFT, MOD_SHIFT } from './humanize.mjs';

export const keyboardMethods = {
  /**
   * Presses one key, optionally with modifiers held: `key('a', { modifiers: ['Control'] })`.
   *
   * The modifiers are pressed as REAL keys around the main key (down in order, released in reverse), not
   * only as a flag on one event: a page listening to keydown sees Control go down first, exactly like a hand.
   * While Control/Alt/Meta is held the key carries no `text`, so a shortcut never types its letter into the field.
   * `modifiers` also accepts the old numeric bitmask, which recorded workflows may still contain.
   */
  async key(name, { modifiers = 0, commands } = {}) {
    const k = keySpec(name);
    if (!k) throw new ToolError(`Unsupported key "${name}". Supported keys: ${KEY_NAMES.join(', ')}, or one lowercase letter or digit (a-z, 0-9) for shortcuts.`);
    const mods = modifierList(modifiers);
    await this.markAction();
    const { sessionId } = await this.page();
    const send = (p) => this.cdp.send('Input.dispatchKeyEvent', p, sessionId);
    let bits = 0;
    for (const m of mods) {
      const mk = MODIFIER_KEYS[m];
      bits |= mk.bit;
      await send({ type: 'rawKeyDown', key: m, code: mk.code, windowsVirtualKeyCode: mk.vk, nativeVirtualKeyCode: mk.vk, modifiers: bits });
      await this.pause(20, 60);
    }
    const shortcut = mods.some((m) => m !== 'Shift');
    // Shift + a letter or digit types what a US keyboard would: "A", or "!" for 1.
    const shifted = !shortcut && mods.includes('Shift') && /^[a-z0-9]$/.test(k.key)
      ? (/[a-z]/.test(k.key) ? k.key.toUpperCase() : US_SHIFTED[US_UNSHIFTED.indexOf(k.key)])
      : null;
    const key = shifted ?? k.key;
    const text = shortcut ? undefined : shifted ?? k.text;
    let cmd = commands;
    if (!cmd && this.platform === 'darwin' && (mods.includes('Meta') || mods.includes('Control')) && MAC_EDIT_COMMANDS[k.key]) {
      cmd = [k.key === 'z' && mods.includes('Shift') ? 'redo' : MAC_EDIT_COMMANDS[k.key]];
    }
    const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: bits };
    await send({ type: text ? 'keyDown' : 'rawKeyDown', text, commands: cmd, ...base });
    await this.pause(30, 90);
    await send({ type: 'keyUp', ...base });
    for (const m of [...mods].reverse()) {
      const mk = MODIFIER_KEYS[m];
      bits &= ~mk.bit;
      await this.pause(15, 50);
      await send({ type: 'keyUp', key: m, code: mk.code, windowsVirtualKeyCode: mk.vk, nativeVirtualKeyCode: mk.vk, modifiers: bits });
    }
  },

  // Types character by character with real keys: keydown (with text so Blink goes on to generate keypress and input) then keyup.
  // Unlike Input.insertText, the page receives the full sequence of keyboard events, so typing rhythm can be measured.
  //
  // Text outside the US keyboard (accented Vietnamese, CJK…) is not typed key by key but inserted as a whole string
  // with Input.insertText. Reason: a US keyboard has no key that produces an accented e, so faking it typed can only
  // mean sending keydown with an empty `code` and keyCode 0 — something a physical keyboard never
  // produces, i.e. leaving a trace ourselves. A real Vietnamese user types through the Telex IME: the page sees a series of
  // ASCII keys plus composition events. Doing exactly that is a big job and not needed for the POC;
  // insertText goes through Blink's real editing path so React, contenteditable and `input`
  // events all run normally, it is only that the page cannot measure the typing rhythm of that stretch.
  // The insertText path NEVER inserts typos: the whole string goes into the page in exactly one command, so
  // "mistype then Backspace" here would only mean inserting a wrong string and then inserting the right one — not
  // at all like a person typing, yet still carrying the full risk of sending wrong data. So only `typeKeys` may
  // have typos, and that is enforced by the branch right below.
  async typeText(text, sessionId, opts = {}) {
    if (!typeable(text)) {
      // Still pause a beat, like a person who has finished reading and then types; do not let the text appear instantly.
      await this.pause(120, 300);
      await this.cdp.send('Input.insertText', { text }, sessionId);
      return;
    }
    return this.typeKeys(text, sessionId, opts);
  },

  async typeKeys(text, sessionId, { typoRate = TYPO_RATE_DEFAULT } = {}) {
    let shiftDown = false;
    const pressShift = async (want) => {
      if (want === shiftDown) return;
      shiftDown = want;
      await this.cdp.send('Input.dispatchKeyEvent', {
        type: want ? 'rawKeyDown' : 'keyUp',
        ...SHIFT,
        windowsVirtualKeyCode: SHIFT.vk,
        nativeVirtualKeyCode: SHIFT.vk,
        modifiers: want ? MOD_SHIFT : 0,
      }, sessionId);
      await this.clock(15 + this.rng() * 40);
    };
    // One key: keyDown (with text, Blink goes on to generate keypress and input) then keyUp. keyUp only
    // carries `base`, not text — a real keyboard does not send text on key release either.
    const tap = async (base, down = {}) => {
      await this.cdp.send('Input.dispatchKeyEvent', { type: down.text ? 'keyDown' : 'rawKeyDown', ...down, ...base }, sessionId);
      await this.clock(20 + this.rng() * 60); // key hold time
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId);
    };
    let prev = null;
    for (const step of typoPlan(text, { rng: this.rng, rate: typoRate })) {
      if (step.back) {
        // The rhythm of someone who JUST NOTICED they mistyped: the eyes re-read, the hand hesitates a beat much longer than
        // the normal typing rhythm (median ~100 ms), and only then reaches for Backspace.
        await this.clock(260 + this.rng() * 520);
        await pressShift(false);
        await tap({ key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8, modifiers: 0 });
        prev = null; // the chain is broken, the next character uses the "retype" rhythm below
        continue;
      }
      // Retyping it correctly is fast, because the hand already knows which key to press.
      await this.clock(step.fix ? 90 + this.rng() * 140 : prev === null ? 40 + this.rng() * 80 : typeDelay(prev, { rng: this.rng }));
      const k = charToKey(step.ch);
      await pressShift(k.shift);
      const mods = k.shift ? MOD_SHIFT : 0;
      await tap(
        { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: mods },
        { text: k.text, unmodifiedText: k.shift ? undefined : k.text },
      );
      prev = step.ch;
    }
    await pressShift(false);
  },

  async type(ref, text, { clear = false, submit = false, typoRate = TYPO_RATE_DEFAULT } = {}) {
    const { sessionId } = await this.page();
    // Really click into the box to get focus, like a user.
    await this.click(ref);
    if (clear) await this.clearFocused(sessionId);
    await this.typeText(text, sessionId, { typoRate });
    if (submit) await this.submitFocused(sessionId);
  },

  // Select all then delete, using the browser's editing commands.
  async clearFocused(sessionId) {
    const all = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 };
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', commands: ['selectAll'], ...all }, sessionId);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...all }, sessionId);
    await this.key('Backspace');
  },

  async submitFocused(sessionId) {
    await this.pause(120, 320); // a real person re-reads before pressing Enter
    await this.key('Enter');
    await this.settle(sessionId);
  },

  // -------------------------------------------------------------------------
  // Typing a secret (credential)
  //
  // The real value only exists in the process that has the credential store (Local API). There `resolveSecret`
  // is attached to the instance; it checks whether the profile has a credential assigned and whether the URL matches `origins`,
  // and only then returns the value. The MCP process does not have this function: it describes the ref with `describeRef` and asks the
  // Local API to type for it (`adoptRef` + `typeSecret` on the other side), so the model never sees
  // the value.
  // -------------------------------------------------------------------------

  /**
   * The current URL of the tab (`frame` null) or of an iframe, asked of Chrome directly over CDP. It does not ask
   * `location.href` in the page: a hostile page can override its own getter.
   */
  async frameUrl(frame, pageSessionId) {
    const urlOf = (f) => (f ? (f.url || f.unreachableUrl || '') + (f.urlFragment ?? '') : '');
    if (!frame) {
      const { frameTree } = await this.cdp.send('Page.getFrameTree', {}, pageSessionId);
      return urlOf(frameTree.frame);
    }
    const r = await this.cdp.send('Page.getFrameTree', {}, frame.sessionId).catch(() => null);
    if (!r) throw new ToolError(`Frame f${frame.no} is gone. Call outis_snapshot and use a ref from the new snapshot.`);
    if (!frame.frameId) return urlOf(r.frameTree.frame); // OOPIF: the root of its own session's tree
    const find = (n) => (n.frame.id === frame.frameId ? n.frame : (n.childFrames ?? []).map(find).find(Boolean));
    const f = find(r.frameTree);
    if (!f) throw new ToolError(`Frame f${frame.no} is gone. Call outis_snapshot and use a ref from the new snapshot.`);
    return urlOf(f);
  },

  /** A durable description of a ref so another process can point back at exactly the same element on the same Chrome. */
  async describeRef(ref) {
    const { targetId } = await this.page();
    const { backendNodeId, frame } = this.resolveRef(ref);
    return { targetId, backendNodeId, frameKey: frame ? frame.key : null };
  },

  /** The inverse of describeRef: picks the right tab, rebuilds the frame, returns a ref usable in this instance. */
  async adoptRef({ targetId, backendNodeId, frameKey = null } = {}) {
    if (!Number.isInteger(backendNodeId) || backendNodeId <= 0) throw new ToolError('invalid backendNodeId');
    if (!(await this.pages()).some((p) => p.targetId === targetId)) {
      throw new ToolError('The tab is gone. Call outis_snapshot and try again.');
    }
    this.current = targetId;
    const { sessionId } = await this.page();
    if (!frameKey) return String(backendNodeId);
    // An OOPIF only shows up through the auto-attach event, which arrives asynchronously after the first attach.
    for (let i = 0; i < 10; i++) {
      const f = (await this.frameList(sessionId)).find((x) => x.key === frameKey);
      if (f) {
        this.frameByNo.set(f.no, f);
        return `f${f.no}-${backendNodeId}`;
      }
      await sleep(100);
    }
    throw new ToolError('The frame is gone. Call outis_snapshot and use a ref from the new snapshot.');
  },

  /**
   * Types a secret into an element. `secret` = { service, field } (field: username | password | totp).
   * Never returns the value.
   *
   * The order is deliberate: ask permission BEFORE touching the page (if refused, no click happens);
   * after the click, re-check the tab's focus and origin, because the click may open a popup, shift focus, or
   * navigate to another page.
   */
  async typeSecret(ref, secret, { clear = false, submit = false } = {}) {
    if (typeof this.resolveSecret !== 'function') {
      throw new ToolError('This session cannot type credentials (no credential vault in this process).');
    }
    const { sessionId } = await this.page();
    const { frame } = this.resolveRef(ref);
    const topUrl = await this.frameUrl(null, sessionId);
    const frameUrl = frame ? await this.frameUrl(frame, sessionId) : topUrl;
    const value = await this.resolveSecret({ service: secret.service, field: secret.field, topUrl, frameUrl });
    await this.click(ref);
    if (clear) await this.clearFocused(sessionId);
    const focused = await this.callOn(
      ref,
      'function(){const a=this.ownerDocument.activeElement;return a===this||(!!a&&this.contains(a))}',
    );
    if (!focused) throw new ToolError(`Element ref=${ref} did not keep keyboard focus after the click; the credential was not typed.`);
    const origin = (u) => {
      try {
        return new URL(u).origin;
      } catch {
        return u;
      }
    };
    if (origin(await this.frameUrl(null, sessionId)) !== origin(topUrl)) {
      throw new ToolError('The page navigated away during the click; the credential was not typed.');
    }
    // Never insert typos into a secret: OTP fields often submit themselves once enough characters are entered.
    await this.typeText(String(value), sessionId, { typoRate: 0 });
    if (submit) await this.submitFocused(sessionId);
  },
};
