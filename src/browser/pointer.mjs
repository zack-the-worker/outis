// Browser methods for the mouse: locate a ref on screen, move along a human path, click, hover, drag, and scroll
// with wheel events.
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { ToolError } from './common.mjs';
import { mousePath, readingDrift, wheelDeltas } from './humanize.mjs';

export const pointerMethods = {
  /** Bounding box of an element in the TAB's coordinate system (accumulated through each iframe level). */
  async boxOf(ref, backendNodeId, frame, pageSessionId) {
    let offset = { x: 0, y: 0 };
    for (const link of frame?.chain ?? []) {
      const { backendNodeId: owner } = await this.cdp.send('DOM.getFrameOwner', { frameId: link.frameId }, link.parent);
      const b = await this.quad(owner, link.parent);
      offset = { x: offset.x + b.x, y: offset.y + b.y };
    }
    const { quads } = await this.cdp.send('DOM.getContentQuads', { backendNodeId }, frame?.sessionId ?? pageSessionId);
    const q = quads?.[0];
    if (!q) throw new ToolError(`Element ref=${ref} is not visible, so it cannot be captured.`);
    const xs = [q[0], q[2], q[4], q[6]];
    const ys = [q[1], q[3], q[5], q[7]];
    return {
      x: offset.x + Math.min(...xs),
      y: offset.y + Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
  },

  // Centre coordinates of the element by ref, in the TAB's coordinate system, after scrolling it into view.
  //
  // A ref of a cross-origin frame has the form "f1-123": the number 123 only has meaning in that frame's
  // process, and the measured coordinates are also from the top-left corner of the frame itself. Mouse
  // events must be sent to the TAB's session with the tab's coordinates, so the position
  // of the <iframe> tag in the parent page must be added — when nested several levels, accumulate through each level.
  async locate(ref, sessionId) {
    const { backendNodeId, frame } = this.resolveRef(ref);
    const target = frame?.sessionId ?? sessionId;
    try {
      // Scroll from the outside in: the <iframe> tag into the parent page's viewport first, then the
      // element inside into the frame's viewport.
      let offset = { x: 0, y: 0 };
      for (const link of frame?.chain ?? []) {
        const { backendNodeId: owner } = await this.cdp.send('DOM.getFrameOwner', { frameId: link.frameId }, link.parent);
        await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: owner }, link.parent);
        const box = await this.quad(owner, link.parent);
        offset = { x: offset.x + box.x, y: offset.y + box.y };
      }
      await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, target);
      const q = await this.quad(backendNodeId, target);
      // `width` comes along because Fitts's law needs the target width: a wide button is pointed at fast, a small box slowly.
      return { backendNodeId, x: offset.x + q.cx, y: offset.y + q.cy, width: q.width };
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError(`Element ref=${ref} is gone or not visible (the page may have changed). Call outis_snapshot and use a ref from the new snapshot.`);
    }
  },

  /** Top-left corner and centre of a node, in that session's coordinate system. */
  async quad(backendNodeId, sessionId) {
    const { quads } = await this.cdp.send('DOM.getContentQuads', { backendNodeId }, sessionId);
    const q = quads?.[0];
    if (!q) throw new Error('no quads');
    const xs = [q[0], q[2], q[4], q[6]];
    return {
      x: q[0],
      y: q[1],
      cx: (q[0] + q[2] + q[4] + q[6]) / 4,
      cy: (q[1] + q[3] + q[5] + q[7]) / 4,
      width: Math.max(...xs) - Math.min(...xs),
    };
  },

  /** Splits "f1-123" into a frame and a backendNodeId; a bare number is an element of the tab itself. */
  resolveRef(ref) {
    const m = /^f(\d+)-(\d+)$/.exec(String(ref));
    if (m) {
      const frame = this.frameByNo.get(Number(m[1]));
      if (!frame) {
        throw new ToolError(`Frame f${m[1]} is gone (the page may have reloaded). Call outis_snapshot and use a ref from the new snapshot.`);
      }
      return { backendNodeId: Number(m[2]), frame };
    }
    const backendNodeId = Number(ref);
    if (!Number.isInteger(backendNodeId) || backendNodeId <= 0) {
      throw new ToolError(`"${ref}" is not a valid ref. Use the value from a [ref=…] marker in the latest snapshot.`);
    }
    return { backendNodeId, frame: null };
  },

  // The first time we act in a tab we do not know where the mouse is. Place a random starting point
  // in the viewport instead of (0,0): every click starting from the top-left corner is a machine tell.
  //
  // `to` is the upcoming target, used to avoid placing the start right next to it. Scrolling has no target
  // at all: then place the pointer around the middle of the screen, because the wheel scrolls the element under
  // the pointer and the screen edge is often a sidebar or scrollbar.
  async pointerStart(sessionId, to = null) {
    const { width: w, height: h } = await this.viewport(sessionId);
    if (!to) return { x: w * (0.3 + this.rng() * 0.4), y: h * (0.3 + this.rng() * 0.4) };
    // Do not place it too close to the target so the trajectory has real length; and not outside the viewport either.
    for (let i = 0; i < 8; i++) {
      const p = { x: 20 + this.rng() * (w - 40), y: 20 + this.rng() * (h - 40) };
      if (Math.hypot(p.x - to.x, p.y - to.y) > Math.min(200, Math.min(w, h) / 3)) return p;
    }
    return { x: w / 2, y: h / 2 };
  },

  /** Viewport size in CSS px; returns the default size if it cannot be queried. */
  async viewport(sessionId) {
    const m = await this.cdp.send('Page.getLayoutMetrics', {}, sessionId).catch(() => null);
    const vp = m?.cssVisualViewport ?? m?.visualViewport;
    return { width: vp?.clientWidth || 1280, height: vp?.clientHeight || 800 };
  },

  // Sends a series of points from `mousePath`/`readingDrift` as real mousemoves, and remembers where it stopped.
  //
  // Subtracts the time of the round-trip just made from the next pause: what the page sees is the
  // GAP BETWEEN TWO EVENTS, and that gap is pause + round-trip. Measured, the round-trip is
  // about 9 ms, close to the pause between two points itself, so without subtracting, the trajectory runs almost
  // twice as slow as designed — both wasting time and breaking the Fitts model above.
  //
  // `buttons` non-zero means DRAGGING (left button still held): the mousemove must then carry buttons=1 and
  // button='left', otherwise the page sees the mouse passing over rather than anyone dragging anything.
  async sendMoves(points, sessionId, { buttons = 0 } = {}) {
    let spent = 0;
    const held = buttons ? { buttons, button: 'left' } : { buttons: 0 };
    for (const p of points) {
      await this.clock(Math.max(0, p.delay - spent));
      const t = Date.now();
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, ...held, pointerType: 'mouse' }, sessionId);
      spent = Date.now() - t;
      this.pointer = { x: p.x, y: p.y };
    }
    return points.length;
  },

  // Moves the mouse to (x, y) along a multi-step trajectory. Each step is a real browser mousemove.
  // `width` is the target width, so Fitts's law computes the time correctly: a small button is pointed at more slowly.
  async moveMouse(to, sessionId, { width = 60 } = {}) {
    if (!this.pointer) this.pointer = await this.pointerStart(sessionId, to);
    return this.sendMoves(mousePath(this.pointer, to, { rng: this.rng, width }), sessionId);
  },

  /**
   * Wanders the mouse like a person reading the page: a few short legs with pauses in between, clicks NOTHING.
   *
   * Kept completely separate from `click` because the purposes differ: click is a pointing movement with a target, while this is about how a
   * person's hand is never perfectly still between two actions. Call it in between page-reading
   * steps (after a snapshot, while waiting for content to load) so the mousemove stream of the whole session does not consist only
   * of flight paths from one button to another.
   */
  async drift({ hops = null } = {}) {
    const { sessionId } = await this.page();
    const vp = await this.viewport(sessionId);
    if (!this.pointer) this.pointer = await this.pointerStart(sessionId);
    const pts = readingDrift(this.pointer, { ...vp, rng: this.rng, hops });
    const moves = await this.sendMoves(pts, sessionId);
    return { moves, x: Math.round(this.pointer.x), y: Math.round(this.pointer.y) };
  },

  async click(ref) {
    await this.markAction();
    const { sessionId } = await this.page();
    const box = await this.locate(ref, sessionId);
    const { x, y } = box;
    await this.moveMouse({ x, y }, sessionId, { width: box.width || 60 });
    // A real person pauses a beat after the mouse arrives and only then clicks.
    await this.pause(60, 180);
    const mouse = (type, extra) => this.cdp.send('Input.dispatchMouseEvent', { type, x, y, pointerType: 'mouse', ...extra }, sessionId);
    await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 });
    await this.pause(45, 110); // button hold time
    await mouse('mouseReleased', { button: 'left', buttons: 0, clickCount: 1 });
    await this.settle(sessionId);
  },

  // -------------------------------------------------------------------------
  // Mouse at coordinates
  //
  // For what has no element to point at: a canvas, a map, a game, a chart, a custom slider. Coordinates
  // are CSS pixels of the visible area (the viewport), top-left is (0, 0) — the space outis_screenshot shows
  // once its scale is applied. The same humanized trajectory as click() is used, so the page sees no teleport.
  // -------------------------------------------------------------------------

  /** Checks a viewport point and returns the page session. */
  async pointAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ToolError('x and y must be numbers (CSS pixels of the visible area).');
    const { sessionId } = await this.page();
    const vp = await this.viewport(sessionId);
    if (x < 0 || y < 0 || x >= vp.width || y >= vp.height) {
      throw new ToolError(`Point (${x}, ${y}) is outside the visible area (${vp.width}×${vp.height} CSS px). Scroll first, or take a new screenshot to get coordinates.`);
    }
    return sessionId;
  },

  async clickAt(x, y, { button = 'left', clickCount = 1 } = {}) {
    if (!['left', 'right', 'middle'].includes(button)) throw new ToolError(`button must be left, right or middle (got "${button}").`);
    const sessionId = await this.pointAt(x, y);
    await this.markAction();
    await this.moveMouse({ x, y }, sessionId, { width: 40 });
    await this.pause(60, 180);
    const mouse = (type, extra) => this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button, pointerType: 'mouse', ...extra }, sessionId);
    const held = { left: 1, right: 2, middle: 4 }[button];
    // A double click is two real clicks, the second one with clickCount 2 — that is what fires `dblclick`.
    for (let n = 1; n <= Math.max(1, Math.min(3, clickCount)); n++) {
      if (n > 1) await this.pause(70, 140);
      await mouse('mousePressed', { buttons: held, clickCount: n });
      await this.pause(45, 110);
      await mouse('mouseReleased', { buttons: 0, clickCount: n });
    }
    await this.settle(sessionId);
    return { x, y };
  },

  /** Presses the left button (at x, y if given, else where the mouse is) and keeps it held. */
  async mouseDown({ x = null, y = null } = {}) {
    if (this.mouseHeld) throw new ToolError('The mouse button is already held. Release it with mouse "up" first.');
    const { sessionId } = await this.page();
    if (x !== null || y !== null) {
      await this.pointAt(x, y);
      await this.moveMouse({ x, y }, sessionId, { width: 40 });
      await this.pause(80, 200);
    } else if (!this.pointer) {
      this.pointer = await this.pointerStart(sessionId);
    }
    const p = this.pointer;
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' }, sessionId);
    this.mouseHeld = true;
    // Press, then a beat before moving: many drag libraries ignore a press that flies off at once.
    await this.pause(90, 220);
    return { x: Math.round(p.x), y: Math.round(p.y) };
  },

  /** Moves the mouse to (x, y); while the button is held every move carries buttons=1, so the page sees a drag. */
  async mouseMove(x, y) {
    const sessionId = await this.pointAt(x, y);
    if (this.mouseHeld) {
      await this.sendMoves(mousePath(this.pointer, { x, y }, { rng: this.rng, width: 40 }), sessionId, { buttons: 1 });
    } else {
      await this.moveMouse({ x, y }, sessionId, { width: 40 });
    }
    return { x, y, held: this.mouseHeld };
  },

  /** Releases the held button where the mouse is now. */
  async mouseUp() {
    if (!this.mouseHeld) throw new ToolError('The mouse button is not held, so there is nothing to release. Press it with mouse "down" first.');
    await this.markAction();
    const { sessionId } = await this.page();
    const p = this.pointer;
    await this.pause(120, 300); // a few frames for dragover/insertion effects before letting go
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' }, sessionId);
    this.mouseHeld = false;
    await this.settle(sessionId);
    return { x: Math.round(p.x), y: Math.round(p.y) };
  },

  /**
   * Moves the mouse to an element and STOPS there, without clicking.
   *
   * Used for dropdown menus on hover, tooltips, "..." buttons that only appear when the mouse passes — things where
   * clicking the hidden ref underneath misses. It goes through the same `moveMouse` as `click`, so the page
   * sees the whole Bezier trajectory rather than a pointer appearing exactly on the element.
   *
   * It pauses a beat after arriving because many menus set a delay of a few hundred ms before opening (so a
   * mouse passing across does not trigger the menu), and because a person's hand does not stand perfectly still on arrival either.
   */
  async hover(ref) {
    const { sessionId } = await this.page();
    const box = await this.locate(ref, sessionId);
    await this.moveMouse({ x: box.x, y: box.y }, sessionId, { width: box.width || 60 });
    await this.pause(180, 420);
    return { x: Math.round(box.x), y: Math.round(box.y) };
  },

  /**
   * Drag and drop with the real mouse: press at the source, follow a trajectory to the target, then release.
   *
   * MEASURED on headful Chrome 158 (macOS, a home-built test page with both kinds of drag and drop side by
   * side, each with its own event counter) — and the result is the OPPOSITE of what I expected before measuring:
   * - Drag and drop based on MOUSE EVENTS (mousedown/mousemove/mouseup — dnd-kit, SortableJS,
   *   react-beautiful-dnd): WORKS. The page counted 1 mousedown, 12 mousemove carrying `buttons=1`,
   *   1 mouseup, and the element moved to the right target cell.
   * - Drag and drop using the HTML5 DRAG-AND-DROP API (`draggable="true"`, dragstart/dragover/drop):
   *   ALSO WORKS. The page counted 1 dragstart, 10 dragover, 1 drop, 1 dragend. That is, the
   *   browser process of headful Chrome receiving CDP's mousePressed → mousemove(buttons=1) → mouseReleased
   *   sequence is enough for it to open a real drag session and build the DataTransfer itself. There is no need for
   *   `Input.setInterceptDrags` + `Input.dispatchDragEvent` (the route Puppeteer/Playwright
   *   use) — and it should not be used, because it intercepts every drag in the whole tab and then rebuilds the events
   *   by hand, i.e. one more layer of fakery.
   *   WARNING: the condition for Chrome to open a drag session is enough mousemoves HOLDING the button, spaced
   *   at least a few frames apart. The minimum trajectory of `mousePath` is 6 points in ~70 ms, so dragging two
   *   elements that sit very close together is the thinnest case; the exact threshold has not been measured. Headless
   *   has not been measured either (this POC always runs headful).
   */
  async dragAndDrop(fromRef, toRef) {
    const { sessionId } = await this.page();
    const from = await this.locate(fromRef, sessionId);
    await this.moveMouse({ x: from.x, y: from.y }, sessionId, { width: from.width || 60 });
    await this.pause(80, 200);
    const mouse = (type, p, extra) => this.cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, pointerType: 'mouse', ...extra }, sessionId);
    await mouse('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
    // A real person presses down and only then moves: many libraries even require moving a few px past the press before it counts as
    // a drag (an anti-misclick threshold), so press-then-fly-immediately is both unlike a person and easy to miss.
    await this.pause(90, 220);
    // The target is found AFTER pressing: `locate` scrolls the element into view, and after scrolling the coordinates
    // of everything change — if taken beforehand, the release would land on the old spot.
    const to = await this.locate(toRef, sessionId);
    await this.sendMoves(mousePath(this.pointer, { x: to.x, y: to.y }, { rng: this.rng, width: to.width || 60 }), sessionId, { buttons: 1 });
    // Pause on the target before releasing: the page needs a few frames to run dragover/insertion-point effects,
    // and releasing immediately often breaks the drag on libraries with animation.
    await this.pause(120, 300);
    await mouse('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
    await this.settle(sessionId);
    return { from: { x: Math.round(from.x), y: Math.round(from.y) }, to: { x: Math.round(to.x), y: Math.round(to.y) } };
  },

  /** Scroll position, viewport size and remaining scroll distance of the page. */
  async scrollMetrics(sessionId) {
    const m = await this.cdp.send('Page.getLayoutMetrics', {}, sessionId);
    const vp = m.cssVisualViewport ?? m.visualViewport;
    const content = m.cssContentSize ?? m.contentSize;
    return { y: vp.pageY, height: vp.clientHeight, maxY: Math.max(0, content.height - vp.clientHeight) };
  },

  // Sends a series of wheel events from exactly where the pointer stands: a wheel event carries coordinates and the
  // browser scrolls the element UNDER the pointer, so wrong coordinates scroll the wrong box (sidebar, comment
  // box) rather than the page.
  async wheel(dy, sessionId) {
    if (!this.pointer) this.pointer = await this.pointerStart(sessionId);
    const { x, y } = this.pointer;
    for (const e of wheelDeltas(dy, { rng: this.rng })) {
      await this.clock(e.delay);
      await this.cdp.send(
        'Input.dispatchMouseEvent',
        { type: 'mouseWheel', x, y, deltaX: 0, deltaY: e.deltaY, buttons: 0, pointerType: 'mouse' },
        sessionId,
      );
    }
    // Smooth scrolling has not fully stopped when the last event was just sent, and the feed still has to load more content.
    await this.clock(250);
  },

  /**
   * Scrolls a distance: `dy` px, or one screen if unspecified. `up` reverses direction.
   * Returns the distance ACTUALLY scrolled — if the page is already at the bottom `moved` is 0, and the agent needs to know that
   * to stop scrolling.
   */
  async scroll({ dy = null, up = false } = {}) {
    const { sessionId } = await this.page();
    const before = await this.scrollMetrics(sessionId);
    // One screen leaves 15% over: a reader keeps a few old lines to keep the thread, and scrolling exactly
    // the viewport height is the rhythm of PageDown.
    const amount = dy ?? Math.round(before.height * 0.85);
    await this.wheel(up ? -Math.abs(amount) : amount, sessionId);
    const after = await this.scrollMetrics(sessionId);
    return { moved: Math.round(after.y - before.y), y: Math.round(after.y), maxY: Math.round(after.maxY) };
  },

  /**
   * Scrolls until the element comes into view.
   *
   * Deliberately does not use `DOM.scrollIntoViewIfNeeded` like `locate`: that command jumps straight there and the
   * page sees no wheel event at all. Here the main purpose is for the page to see someone scrolling.
   * Loops a few rounds because a feed loads more content while scrolling so the element drifts away midway.
   */
  async scrollIntoView(ref) {
    const { sessionId } = await this.page();
    const { backendNodeId, frame } = this.resolveRef(ref);
    const before = await this.scrollMetrics(sessionId);
    let inView = false;
    for (let i = 0; i <= 5 && !inView; i++) {
      const box = await this.boxOf(ref, backendNodeId, frame, sessionId);
      const vp = await this.scrollMetrics(sessionId);
      // "Comes into view" = the top edge is inside the viewport and not cut off at the bottom edge; an element
      // taller than the screen only needs its top edge to arrive.
      inView = box.y >= 0 && (box.y + box.height <= vp.height || box.height >= vp.height);
      // Stop when the element is about 1/3 down the screen, where human eyes tend to rest.
      if (!inView) await this.wheel(box.y - vp.height * 0.33, sessionId);
    }
    if (!inView) {
      throw new ToolError(
        `Could not bring ref=${ref} into view by scrolling. It may sit inside its own scrollable box, or the page keeps moving. Take a new snapshot and scroll by a pixel amount instead.`,
      );
    }
    const after = await this.scrollMetrics(sessionId);
    return { moved: Math.round(after.y - before.y), y: Math.round(after.y), maxY: Math.round(after.maxY) };
  },
};
