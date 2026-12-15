// Browser methods that navigate and read a page: settle, navigate/back/forward/reload, the accessibility
// snapshot, the Markdown reader, screenshots and waiting for a condition.
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { sleep, ToolError, clean } from './common.mjs';
import { renderAxTree } from './snapshot.mjs';
import { excText, cut } from './evaluate.mjs';
import { MAX_NODES, PAGE_EXTRACT, mdFromPage, windowOf } from './reader.mjs';
import { isApiUrl, apiUrlRefused } from './apiguard.mjs';

export const pageMethods = {
  // Wait for the page to finish loading by asking document.readyState; Runtime.enable is not needed.
  async settle(sessionId, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    await sleep(350);
    while (Date.now() < deadline) {
      const r = await this.cdp
        .send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId)
        .catch(() => null);
      if (r?.result?.value === 'complete') return true;
      await sleep(200);
    }
    return false;
  },

  async navigate(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new ToolError(`"${url}" is not a valid URL. Use an absolute URL such as https://example.com/path.`);
    }
    // Block file://, chrome:// and other schemes: the agent must not read local files or the browser's internal pages.
    if (!['http:', 'https:'].includes(parsed.protocol) && url !== 'about:blank') {
      throw new ToolError(`Only http and https URLs can be opened (got "${parsed.protocol}").`);
    }
    if (isApiUrl(url, this.apiUrl)) throw new ToolError(apiUrlRefused(parsed.href));
    const { sessionId } = await this.page({ leaving: true });
    const loaded = this.cdp.once('Page.loadEventFired', sessionId, 30000);
    // The URL as it was checked above, so no difference between two URL parsers can slip past the check.
    const r = await this.cdp.send('Page.navigate', { url: parsed.href }, sessionId);
    if (r.errorText) throw new ToolError(`Navigation to ${url} failed: ${r.errorText}. Check the URL, or the profile's proxy if every site fails.`);
    const done = await loaded;
    await sleep(300);
    return done !== null;
  },

  async back() {
    const { sessionId } = await this.page({ leaving: true });
    const h = await this.cdp.send('Page.getNavigationHistory', {}, sessionId);
    if (h.currentIndex <= 0) throw new ToolError('There is no previous page in this tab\'s history.');
    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id }, sessionId);
    await this.settle(sessionId);
  },

  /**
   * Go FORWARD in the tab history, symmetric with `back()`.
   *
   * At the end of history, say so plainly rather than silently doing nothing: a command that "has no effect" is something the
   * model cannot tell apart from "clicked and the page did not change", and it will retry forever.
   */
  async forward() {
    const { sessionId } = await this.page({ leaving: true });
    const h = await this.cdp.send('Page.getNavigationHistory', {}, sessionId);
    const next = h.entries?.[h.currentIndex + 1];
    if (!next) throw new ToolError('There is no next page in this tab\'s history (nothing to go forward to).');
    // Register the listener BEFORE sending the command: a light page can finish loading before we start listening, and then the whole
    // timeout is wasted waiting. `navigate` does the same in the same order.
    const loaded = this.cdp.once('Page.loadEventFired', sessionId, 30000);
    await this.cdp.send('Page.navigateToHistoryEntry', { entryId: next.id }, sessionId);
    await loaded;
    await this.settle(sessionId);
  },

  /**
   * Reloads the current page.
   *
   * `ignoreCache` is kept for when the page is stuck on an old version; it is off by default because a reload that bypasses the cache
   * re-downloads every resource — both slow and a traffic fingerprint unlike an ordinary user.
   */
  async reload({ ignoreCache = false } = {}) {
    const { sessionId } = await this.page();
    const loaded = this.cdp.once('Page.loadEventFired', sessionId, 30000);
    await this.cdp.send('Page.reload', { ignoreCache }, sessionId);
    await loaded;
    // The pointer is not touched: the page reloads but the person's hand stays where it was, so keep `pointer`
    // so the next action has no coordinate jump.
    await this.settle(sessionId);
  },

  // The raw accessibility tree, merged across iframes. Workflows use it to find an element again by role
  // and name, in place of the ref, which changes on every page load.
  //
  // Nodes in an iframe get refs of the form "f1-123" instead of a bare number: backendDOMNodeId only
  // has meaning in the process that produced it, and two different frames sharing the same number is common.
  async axNodes() {
    const { sessionId } = await this.page();
    const trees = await this.axTrees(sessionId);
    return trees.flatMap((t) => t.nodes);
  },

  /** The tree of the tab and of each iframe under it. */
  async axTrees(pageSessionId) {
    const main = await this.cdp.send('Accessibility.getFullAXTree', {}, pageSessionId);
    const out = [{ frame: null, nodes: main.nodes }];
    for (const f of await this.frameList(pageSessionId)) {
      const params = f.frameId ? { frameId: f.frameId } : {};
      // A frame that was just removed midway: skip it, do not break the whole snapshot.
      const r = await this.cdp.send('Accessibility.getFullAXTree', params, f.sessionId).catch(() => null);
      if (!r?.nodes?.length) continue;
      const tag = `f${f.no}`;
      this.frameByNo.set(f.no, f);
      out.push({
        frame: f,
        nodes: r.nodes.map((n) =>
          n.backendDOMNodeId ? { ...n, backendDOMNodeId: `${tag}-${n.backendDOMNodeId}` } : n,
        ),
      });
    }
    await this.recheckTab();
    return out;
  },

  /** The text of the tab and its iframes, as the snapshot renders it (without the dialog note, which snapshot consumes). */
  async pageText() {
    const { sessionId } = await this.page();
    const trees = await this.axTrees(sessionId);
    return trees.map((t) => renderAxTree(t.nodes)).join('\n');
  },

  /**
   * Polls until ONE condition holds: `text` appears, `textGone` disappears, the URL contains `urlContains`,
   * or the URL no longer contains `urlNotContains` ("left the login page"). Matching what the URL no longer contains,
   * rather than "changed since this call", matters: the click that navigates has usually finished before the wait
   * starts, so a change-since-now would never fire. Returns { met, url? } and never throws on timeout: the caller
   * decides whether "not yet" is an error (a workflow step) or just news (a model reading the page).
   *
   * Cheaper than a fixed sleep: it returns as soon as the page is ready, and a fixed sleep is either too short
   * (flaky) or too long (slow and a timing fingerprint).
   */
  async waitUntil(cond = {}, { timeoutMs = 10000, intervalMs = 400 } = {}) {
    const kinds = ['text', 'textGone', 'urlContains', 'urlNotContains'].filter((k) => cond[k] !== undefined && cond[k] !== null && cond[k] !== '');
    if (kinds.length !== 1) throw new ToolError('waitUntil needs exactly one condition: text, textGone, urlContains or urlNotContains.');
    const kind = kinds[0];
    const want = String(cond[kind]);
    const check = async () => {
      if (kind === 'text' || kind === 'textGone') {
        const has = (await this.pageText()).toLowerCase().includes(want.toLowerCase());
        return { met: kind === 'text' ? has : !has };
      }
      const { url } = await this.pageInfo();
      const has = url.toLowerCase().includes(want.toLowerCase());
      return { met: kind === 'urlContains' ? has : !has, url };
    };
    const tries = Math.max(1, Math.ceil(timeoutMs / intervalMs));
    for (let i = 0; ; i++) {
      const r = await check();
      if (r.met || i >= tries) return r;
      await this.clock(intervalMs);
    }
  },

  async pageInfo() {
    const { targetId } = await this.page();
    const info = (await this.pages()).find((p) => p.targetId === targetId);
    return { url: info?.url ?? '', title: clean(info?.title) };
  },

  async snapshot() {
    const { sessionId, targetId } = await this.page();
    const trees = await this.axTrees(sessionId);
    const info = (await this.pages()).find((p) => p.targetId === targetId);
    const parts = [`Page title: ${clean(info?.title) || '(none)'}`, `Page URL: ${info?.url ?? ''}`];
    // The dialog was closed before the model could see the page, so it must be mentioned — otherwise
    // a declined `confirm` looks exactly like a click that had no effect.
    if (this.lastDialog) {
      const d = this.lastDialog;
      this.lastDialog = null;
      parts.push(`Note: the page opened a JavaScript ${d.type} ("${d.message}"); it was auto-answered with ${d.answered}.`);
    }
    parts.push('');
    for (const t of trees) {
      // One separate block per frame, with a heading stating the URL: the model sees at once which part belongs to
      // the main page and which is an embedded widget (Turnstile, sign-in button, comment frame…).
      if (t.frame) parts.push(`\n--- iframe f${t.frame.no} · ${t.frame.url} ---`);
      parts.push(renderAxTree(t.nodes));
    }
    return parts.join('\n');
  },

  /**
   * Reads the page into compact Markdown. This is the READ tool, alongside snapshot(), the ACT tool.
   *
   * Why both are needed: snapshot attaches [ref=…] to every clickable element, so it cannot drop
   * the page chrome, and it is cut at MAX_SNAPSHOT_CHARS. Measured on four real pages,
   * Wikipedia, nodejs.org/api/fs and MDN all hit the cap and lost the end — meaning the model could not
   * read the whole article and had no way to read on. Here `offset` is a real parameter so
   * a page of any length can be read in full.
   *
   * The data is fetched with Runtime.evaluate like evaluate() below: it does NOT enable Runtime.enable and
   * leaves no script in the page. One limitation must be stated plainly: PAGE_EXTRACT calls the page's own
   * getComputedStyle, so a page that deliberately overrides that function can count the number of
   * calls. There is no cheap way around it, and it is the price of knowing which elements are really visible —
   * reading the DOM directly without asking CSS also picks up hidden menus and the content of unopened tabs.
   *
   * Reads only the main frame. The article lives in the main frame; iframes are ads, comment frames,
   * widgets — and snapshot() still shows them when needed.
   */
  async readPage({ full = false, links = false, offset = 0, maxChars = 20000 } = {}) {
    const { sessionId } = await this.page();
    const r = await this.cdp.send('Runtime.evaluate', {
      expression: PAGE_EXTRACT,
      returnByValue: true,
    }, sessionId);
    if (r.exceptionDetails) throw new ToolError(`Could not read the page: ${excText(r.exceptionDetails)}`);
    const page = r.result?.value;
    // page.url is read inside the page by the same script, so it names the document that was really read.
    if (page?.url) this.refuseApiTab(page.url);
    if (!page?.tree) throw new ToolError('The page has no readable body yet. Wait for it to load, or use outis_snapshot.');

    const md = mdFromPage(page, { full, links });
    if (!md.trim()) {
      throw new ToolError('Found no readable text on this page. It may be a canvas or image app — use outis_screenshot, or outis_snapshot to see the controls.');
    }
    const win = windowOf(md, { offset, maxChars });
    const head = [`Page URL: ${page.url}`];
    // Hitting the node cap means the tree was cut RIGHT IN THE PAGE, before the Markdown was built — very
    // different from windowed truncation, and offset cannot recover the lost part. It must be said.
    if (page.cut) head.push(`Note: the page is unusually large and was cut at ${MAX_NODES} elements; the end of it is missing.`);
    if (win.header) head.push(win.header);
    return `${head.join('\n')}\n\n${win.text}`;
  },

  /**
   * A screenshot of the tab, or of a single element. Use it when the text snapshot is not enough: charts, canvas,
   * broken layout, or image-based captchas.
   *
   * JPEG rather than PNG, and scaled down to `maxWidth`: the image goes straight into the model's context, and a
   * 1280px PNG costs more than ten thousand tokens when the agent only needs to see the layout.
   */
  async screenshot({ ref = null, fullPage = false, maxWidth = 900, quality = 70 } = {}) {
    const { sessionId } = await this.page();
    const metrics = await this.cdp.send('Page.getLayoutMetrics', {}, sessionId);
    const vp = metrics.cssVisualViewport ?? metrics.visualViewport;
    let clip = null;
    if (ref) {
      // locate returns viewport coordinates; clip is measured in page coordinates, so add the scrolled amount.
      const { backendNodeId, frame } = this.resolveRef(ref);
      await this.locate(ref, sessionId); // scroll the element into view, even when it is inside an iframe
      const box = await this.boxOf(ref, backendNodeId, frame, sessionId);
      const pad = 8; // leave a little border so you can see what the element sits in
      clip = {
        x: Math.max(0, box.x + vp.pageX - pad),
        y: Math.max(0, box.y + vp.pageY - pad),
        width: box.width + pad * 2,
        height: box.height + pad * 2,
      };
    } else if (fullPage) {
      const c = metrics.cssContentSize ?? metrics.contentSize;
      clip = { x: 0, y: 0, width: c.width, height: c.height };
    } else {
      clip = { x: vp.pageX, y: vp.pageY, width: vp.clientWidth, height: vp.clientHeight };
    }
    const scale = Math.min(1, maxWidth / Math.max(1, clip.width));
    const { data } = await this.cdp.send(
      'Page.captureScreenshot',
      { format: 'jpeg', quality, clip: { ...clip, scale }, captureBeyondViewport: fullPage },
      sessionId,
    );
    await this.recheckTab();
    return {
      data,
      mimeType: 'image/jpeg',
      width: Math.round(clip.width * scale),
      height: Math.round(clip.height * scale),
      scale,
      cssWidth: Math.round(clip.width),
      cssHeight: Math.round(clip.height),
      viewport: !ref && !fullPage, // only a plain shot shows the area that click/mouse coordinates refer to
    };
  },
};
