// Browser methods for tabs: list, pick, open, close, follow the tab an action opened.
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { sleep, ToolError, AUTO_ATTACH } from './common.mjs';
import { isApiUrl, apiTabRefused } from './apiguard.mjs';

export function tabList(pages) {
  return pages.map((p, i) => `${i}: ${p.url}`).join(', ') || '(none)';
}

export const tabsMethods = {
  async pages() {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    return targetInfos.filter((t) => t.type === 'page');
  },

  // The working tab. If the old tab was closed, take the first tab; if there is no tab, open a new one.
  // A tab on the Local API origin is refused before it is even attached (see apiguard.mjs); `leaving` is for the
  // calls that take the tab somewhere else (navigate, back, forward), the way out of such a tab.
  async page({ leaving = false } = {}) {
    const pages = await this.pages();
    let info = pages.find((p) => p.targetId === this.current) ?? pages[0];
    if (!info) {
      const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
      info = { targetId, url: 'about:blank', title: '' };
    }
    if (!leaving) this.refuseApiTab(info.url);
    if (this.current !== info.targetId) {
      await this.releaseHeld();
      this.pointer = null; // switching tab makes the old coordinates meaningless
    }
    this.current = info.targetId;
    let sessionId = this.sessions.get(info.targetId);
    if (!sessionId) {
      ({ sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: info.targetId, flatten: true }));
      await this.cdp.send('Page.enable', {}, sessionId);
      // The tab acts as if its window had focus. On Windows and Linux a click in a window that is not in front did not
      // keep keyboard focus (measured on CI with two profiles open), so typing went nowhere. The page sees what a
      // person sees in the window they are typing in: document.hasFocus() true, focus and blur as usual.
      await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
      // Captures XHR/fetch responses (see onNetwork). The buffer caps keep Chrome's memory bounded on long sessions.
      await this.cdp.send('Network.enable', { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 }, sessionId).catch(() => {});
      await this.cdp.send('Target.setAutoAttach', AUTO_ATTACH, sessionId).catch(() => {});
      await this.blockPasskeyPrompt(sessionId);
      this.sessions.set(info.targetId, sessionId);
      // Auto-attach reports frames that already exist right after it is enabled, but the events arrive asynchronously.
      await sleep(120);
    }
    return { ...info, sessionId };
  },

  /**
   * Stops Chrome from showing the passkey / Apple Passwords / security-key dialog.
   *
   * Why it is needed: Facebook, Google... call `navigator.credentials.get()` right on the login page.
   * Chrome draws ITS OWN dialog (outside the page, not in the accessibility tree, CDP
   * cannot click it) and waits for a real person to touch Touch ID. Measured on Chrome 158: unhandled, the call hangs
   * forever and the workflow stalls on that screen.
   *
   * How it is handled: enable an EMPTY virtual authenticator through the WebAuthn domain. Chrome then stops asking the
   * real device and answers at once: `get()` throws NotAllowedError after ~10ms (the page falls back to the password
   * field), and `create()` is also rejected so a passkey is never registered into the virtual authenticator and then
   * lost (the account would be stuck with a passkey nobody can use). `hasResidentKey: false` is what does
   * that. `transport: 'internal'` + `hasUserVerification` keep
   * `isUserVerifyingPlatformAuthenticatorAvailable()` returning true like a real machine.
   *
   * The virtual authenticator lives with the CDP connection: closing the connection loses it. It only affects the tabs this connection
   * has attached to; a user who opens the profile by hand still sees the real dialog.
   */
  async blockPasskeyPrompt(sessionId) {
    try {
      await this.cdp.send('WebAuthn.enable', { enableUI: false }, sessionId);
      await this.cdp.send(
        'WebAuthn.addVirtualAuthenticator',
        {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: false,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
        sessionId,
      );
    } catch {
      // The engine does not have this domain: skip it, the passkey dialog must then be closed by hand.
    }
  },

  /** Throws when `url` is on the Local API origin: nothing read there may reach the agent. */
  refuseApiTab(url) {
    if (isApiUrl(url, this.apiUrl)) throw new ToolError(apiTabRefused(url));
  },

  /**
   * Checks the current tab again AFTER a read: a page can send its tab to the API between page() and the end of the
   * read, and what was read may then be the API page. Once there, the tab stays (the API page never leaves by itself).
   */
  async recheckTab() {
    if (!this.apiUrl) return;
    const info = (await this.pages()).find((p) => p.targetId === this.current);
    if (info) this.refuseApiTab(info.url);
  },

  async tabs() {
    const pages = await this.pages();
    if (!pages.some((p) => p.targetId === this.current)) this.current = pages[0]?.targetId ?? null;
    return pages.map((p, index) => ({ index, title: p.title, url: p.url, current: p.targetId === this.current }));
  },

  async currentTab() {
    const pages = await this.pages();
    const p = pages.find((x) => x.targetId === this.current) ?? pages[0];
    if (!p) throw new ToolError('There is no tab to close.');
    return p;
  },

  noteTabs(pages) {
    for (const p of pages) if (!this.tabOrder.has(p.targetId)) this.tabOrder.set(p.targetId, ++this.tabSeq);
    return pages;
  },

  /**
   * Called at the start of every action that can open a popup or fire a request (click, key, type, mouse up).
   * Never fails the action: it is bookkeeping.
   */
  async markAction() {
    try {
      this.noteTabs(await this.pages());
    } catch {
      // A failed listing only makes "newest" less precise.
    }
    this.actionTabMark = this.tabSeq;
    this.actionNetMark = this.netSeq;
  },

  /** If the left button is held, release it where it is, in the tab that has it (before switching away). */
  async releaseHeld() {
    if (!this.mouseHeld) return;
    this.mouseHeld = false;
    const sid = this.sessions.get(this.current);
    const p = this.pointer;
    if (!sid || !p) return;
    await this.cdp
      .send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' }, sid)
      .catch(() => {});
  },

  async tabAt(index) {
    const pages = await this.pages();
    const p = pages[index];
    if (!p) throw new ToolError(`No tab at index ${index}. There are ${pages.length} tab(s); list them with action "list".`);
    return p;
  },

  async newTab() {
    await this.releaseHeld();
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    this.current = targetId;
    this.pointer = null;
  },

  async selectTab(index) {
    const p = await this.tabAt(index);
    await this.releaseHeld();
    this.current = p.targetId;
    this.pointer = null;
    await this.cdp.send('Target.activateTarget', { targetId: p.targetId });
  },

  /**
   * The newest tab whose URL contains `fragment` (a popup is the most recently opened), or null. "Newest" is the tab
   * first seen last; within one listing, a later index wins. `freshOnly`: only tabs first seen after the last action.
   */
  async findTabByUrl(fragment, { freshOnly = false } = {}) {
    const want = String(fragment ?? '').toLowerCase();
    if (!want) throw new ToolError('Give part of the tab URL to look for, e.g. "accounts.google.com".');
    const pages = this.noteTabs(await this.pages());
    let best = -1;
    for (let i = 0; i < pages.length; i++) {
      const seq = this.tabOrder.get(pages[i].targetId);
      if (freshOnly && seq <= this.actionTabMark) continue;
      if (!(pages[i].url ?? '').toLowerCase().includes(want)) continue;
      if (best < 0 || seq >= this.tabOrder.get(pages[best].targetId)) best = i;
    }
    return best < 0 ? { index: -1, page: null, pages } : { index: best, page: pages[best], pages };
  },

  async activate(p) {
    if (p.targetId !== this.current) await this.releaseHeld();
    this.current = p.targetId;
    this.pointer = null;
    this.mouseHeld = false;
    await this.cdp.send('Target.activateTarget', { targetId: p.targetId });
  },

  /**
   * Switches to the tab whose URL contains `fragment`. Matching by URL rather than index matters because
   * tab order is not stable: a popup, a closed tab or a site opening its own tabs shifts every index.
   */
  async selectTabByUrl(fragment) {
    const { index, page, pages } = await this.findTabByUrl(fragment);
    if (!page) throw new ToolError(`No tab URL contains "${fragment}". Open tabs: ${tabList(pages)}.`);
    await this.activate(page);
    return { index, url: page.url, title: page.title };
  },

  /**
   * Waits until a tab whose URL contains `fragment` exists, then switches to it. This is how a popup is
   * handled ("Continue with Google" opens accounts.google.com in a new window): it may appear late, and it
   * often starts at about:blank before navigating, so matching the URL is polled rather than checked once.
   */
  async waitTab(fragment, { timeoutMs = 10000, intervalMs = 500 } = {}) {
    const tries = Math.max(1, Math.ceil(timeoutMs / intervalMs));
    let last = [];
    for (let i = 0; ; i++) {
      // A tab opened since the last action wins; an older matching tab (a stale popup) only once the wait is over,
      // so it cannot satisfy the wait before the real popup has even navigated away from about:blank.
      const { index, page, pages } = await this.findTabByUrl(fragment, { freshOnly: i < tries });
      if (page) {
        await this.activate(page);
        return { index, url: page.url, title: page.title };
      }
      last = pages;
      if (i >= tries) break;
      await this.clock(intervalMs);
    }
    throw new ToolError(`No tab URL contains "${fragment}" after ${Math.round(timeoutMs / 1000)} s. Open tabs: ${tabList(last)}.`);
  },

  /** Closes the tab at `index`, or the current tab when no index is given. */
  async closeTab(index) {
    const p = index === undefined || index === null ? await this.currentTab() : await this.tabAt(index);
    await this.cdp.send('Target.closeTarget', { targetId: p.targetId });
    this.sessions.delete(p.targetId);
    if (this.current === p.targetId) {
      this.current = null;
      this.pointer = null;
    }
  },
};
