// Drives an already-open browser over CDP for an AI agent: reads pages through an accessibility snapshot and
// acts with the browser's real mouse/keyboard events (isTrusted = true).
// Deliberately does not enable Runtime.enable and does not inject scripts into the page, because websites can detect both.
// Humanize layer: the mouse follows a multi-step curve with timing from Fitts's law and remembers its
// position between calls; `drift()` wanders the mouse while reading without clicking anything; the keyboard emits
// keydown/keypress/keyup for each character with uneven typing rhythm and (when enabled) the occasional slip onto a
// neighbouring key followed by a Backspace to fix it; scrolling is a sequence of decaying wheel events like a
// trackpad, not a single jump.
//
// The Browser class is split by concern; this file holds the connection and its CDP events, and attaches the rest:
//   page.mjs (navigate, snapshot, read, screenshot) · tabs.mjs · pointer.mjs (mouse, scroll) · keyboard.mjs (keys,
//   typing, secrets) · dom.mjs (select, check, upload, evaluate) · network.mjs (captured responses).
// Pure helpers: humanize.mjs (mouse paths, typing rhythm, typos, wheel), snapshot.mjs (accessibility tree to text),
// evaluate.mjs (limits on page JS results), common.mjs (ToolError, sleep).
import { sleep, AUTO_ATTACH, clean } from './common.mjs';
import { randomBytes } from 'node:crypto';
import { connect } from '../profile/launcher.mjs';
import { apiMarkOf } from './apiguard.mjs';
import { pageMethods } from './page.mjs';
import { tabsMethods } from './tabs.mjs';
import { pointerMethods } from './pointer.mjs';
import { keyboardMethods } from './keyboard.mjs';
import { domMethods } from './dom.mjs';
import { networkMethods } from './network.mjs';

// What other modules and the tests import from here, wherever it now lives.
export { ToolError } from './common.mjs';
export { renderAxTree } from './snapshot.mjs';
export {
  KEY_NAMES, MODIFIER_NAMES, moveDuration, coordHint, openedTabsNote, mousePath, readingDrift, charToKey, typeable, typeDelay,
  qwertyNeighbor, TYPO_RATE_DEFAULT, typoPlan, wheelDeltas,
} from './humanize.mjs';

export class Browser {
  // The random source and clock live on the instance so tests can inject fakes: the humanize layer
  // is all randomness and pauses, and without injection the tests are both slow and flaky.
  rng = Math.random;
  clock = (ms) => sleep(ms);
  // The OS the browser runs on (same machine as this process): decides whether shortcuts need editing commands.
  platform = process.platform;
  // Whether the left button is held by mouseDown and not yet released by mouseUp.
  mouseHeld = false;
  // The Local API this process talks to; tabs on its origin are refused (apiguard.mjs). null: nothing is refused.
  apiUrl = null;
  // What evaluate()'s in-page guard throws on the API origin; random per Browser (see apiguard.mjs).
  apiMark = apiMarkOf(randomBytes(9));

  // Captured XHR/fetch responses, oldest first, at most NET_MAX. `netSeq` numbers them so a caller can ask
  // "anything newer than this mark" without being fooled by a response from before its own action.
  netLog = [];
  netByKey = new Map(); // `${sessionId}|${requestId}` -> entry
  netMethods = new Map(); // `${sessionId}|${requestId}` -> HTTP method, from requestWillBeSent
  netSeq = 0;

  // When each tab was first seen (Target.getTargets is NOT in creation order), and the marks taken at the start of
  // the last input action: "the popup this click opened" and "the response this click triggered" are the ones newer
  // than these marks.
  tabSeq = 0;
  tabOrder = new Map(); // targetId -> seq
  actionTabMark = 0;
  actionNetMark = 0;

  /** Pauses a random length of time in [min, max) ms. */
  pause(min, max) {
    return this.clock(min + this.rng() * (max - min));
  }

  static async open(wsUrl, { apiUrl = null } = {}) {
    const b = new Browser();
    b.wsUrl = wsUrl;
    b.apiUrl = apiUrl;
    b.cdp = await connect(wsUrl);
    b.sessions = new Map(); // targetId -> sessionId
    b.current = null;
    // The pointer position is remembered across calls: the next click starts from where the last one stopped,
    // so there is no "teleport" in the mousemove sequence that the page records.
    b.pointer = null;
    // A cross-site iframe runs in its own process (OOPIF), so it has its own target and is NOT in
    // the page's accessibility tree. Turn on auto-attach and listen for events to learn about them.
    // frame sessionId -> { targetId, url, parent }
    b.oopifs = new Map(); // frameId -> { sessionId, parent } of a cross-site frame
    // frameId -> sequence number used as the ref prefix ("f1-123"). Assigned once and kept for the whole
    // life of the frame, so a ref in a snapshot just read is still usable in the next command.
    b.frameNo = new Map();
    b.nextFrameNo = 1;
    b.frameByNo = new Map(); // number -> frame, refilled on every tree read
    b.cdp.on((m) => b.onCdpEvent(m));
    // The most recent JS dialog that was auto-closed, so the snapshot can tell the model. Cleared after being read once:
    // it is "just happened" news, not page state.
    b.lastDialog = null;
    return b;
  }

  /** Every CDP event of the connection goes through here (a method of its own so tests can feed events in). */
  onCdpEvent(m) {
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') {
      const { sessionId, targetInfo } = m.params;
      // For an OOPIF, frameId equals targetId. The event arrives on the PARENT page's session, so
      // m.sessionId says which one this frame sits under.
      this.oopifs.set(targetInfo.targetId, { sessionId, parent: m.sessionId, url: targetInfo.url });
      // Child frames of this frame must be attached too, otherwise an iframe nested in an iframe vanishes.
      this.cdp.send('Target.setAutoAttach', AUTO_ATTACH, sessionId).catch(() => {});
    } else if (m.method === 'Target.detachedFromTarget') {
      for (const [fid, f] of this.oopifs) if (f.sessionId === m.params.sessionId) this.oopifs.delete(fid);
    } else if (m.method === 'Page.javascriptDialogOpening') {
      this.handleDialog(m.params, m.sessionId);
    } else if (m.method?.startsWith('Network.')) {
      this.onNetwork(m);
    }
  }

  /**
   * Answers JS dialogs automatically, because not answering is fatal.
   *
   * `alert`/`confirm`/`prompt`/`beforeunload` block Chrome's rendering process: every later CDP
   * command never gets a reply, and `send` has no timeout. Measured on Chrome
   * 158: one `alert()` makes `Input.dispatchMouseEvent` and `Accessibility.getFullAXTree` hang
   * forever, taking the whole workflow and the profile with it.
   *
   * How to answer differs by type, and this is a decision, not a technical
   * default:
   * - `alert` only has an OK button, so press OK.
   * - `beforeunload` must be ACCEPTED, otherwise we cannot leave the page and the next navigate command
   *   hangs too — and we are the ones actively leaving the page.
   * - `confirm`/`prompt` are **DECLINED**. Accepting means answering "yes" to a question we have not
   *   read, and the most common one is exactly "Delete permanently?" on a logged-in account.
   *   Declining at worst means the task does not finish, and a model reading the snapshot will see that at once.
   */
  async handleDialog({ type, message }, sessionId) {
    const accept = type === 'alert' || type === 'beforeunload';
    this.lastDialog = { type, message: clean(message, 200), answered: accept ? 'OK' : 'Cancel' };
    await this.cdp.send('Page.handleJavaScriptDialog', { accept }, sessionId).catch(() => {});
  }

  /**
   * All iframes under a tab, flat, outside in.
   *
   * Two kinds, which must be handled differently:
   * - Same process (usually same origin): shares a session with the tab. `getFullAXTree` does NOT
   *   descend into them by itself, it must be called separately by `frameId`; in return the coordinates returned are already tab coordinates.
   * - Cross-site (OOPIF): its own process, its own session, coordinates measured from the frame's own corner
   *   so the position of the <iframe> tag at each parent level must be added.
   */
  async frameList(pageSessionId) {
    const out = [];
    const no = (frameId) => {
      if (!this.frameNo.has(frameId)) this.frameNo.set(frameId, this.nextFrameNo++);
      return this.frameNo.get(frameId);
    };
    // Each session must ask two sources: `Page.getFrameTree` only lists same-process frames,
    // OOPIFs are not in it at all — measured on Chrome 158. They only show up through the
    // Target.attachedToTarget event, so the two lists must be merged to be complete.
    const urlOf = (f) => f.url || f.unreachableUrl || '';
    const visit = async (sessionId, chain, tree) => {
      if (tree) {
        const walk = (node) => {
          for (const child of node.childFrames ?? []) {
            const id = child.frame.id;
            out.push({ no: no(id), key: id, url: urlOf(child.frame), sessionId, frameId: id, chain });
            walk(child);
          }
        };
        walk(tree);
      }
      for (const [frameId, f] of this.oopifs) {
        if (f.parent !== sessionId) continue;
        const link = [...chain, { frameId, parent: sessionId }];
        // The URL at attach time is often still empty (the frame has not finished navigating), so ask the frame itself again.
        const r = await this.cdp.send('Page.getFrameTree', {}, f.sessionId).catch(() => null);
        out.push({ no: no(frameId), key: frameId, url: urlOf(r?.frameTree?.frame ?? {}) || f.url, sessionId: f.sessionId, frameId: null, chain: link });
        await visit(f.sessionId, link, r?.frameTree);
      }
    };
    const { frameTree } = await this.cdp.send('Page.getFrameTree', {}, pageSessionId);
    await visit(pageSessionId, [], frameTree);
    return out;
  }

  isClosed() {
    return this.cdp.isClosed();
  }

  close() {
    this.cdp.close();
  }
}

Object.assign(Browser.prototype, pageMethods, tabsMethods, pointerMethods, keyboardMethods, domMethods, networkMethods);
