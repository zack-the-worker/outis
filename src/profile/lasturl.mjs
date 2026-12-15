// "Reopen the last web page": remember the URL of the last web page the profile opened, and on the next launch hand
// that URL to Chrome instead of about:blank. This is the profile's `reopenLast` setting (on by default).
//
// Why we track it ourselves instead of turning on Chrome's "Continue where you left off": the key
// `session.restore_on_startup` is signed by Chrome (Secure Preferences), so writing it into Preferences by hand
// gets reset when Chrome starts. Reading Chrome's Sessions/ files would mean decoding the binary SNSS format.
// So the launcher keeps a browser-level CDP connection (Target.setDiscoverTargets, which only listens to the list of
// tabs and attaches to no page, so pages see nothing) and writes the URL to a small file in the profile
// directory. Since the file lives in the profile directory it travels with the profile: compressed in the same archive, deleted with the profile.
//
// "Last page" = the tab that most recently navigated to an http(s) URL. If that tab is closed, fall back to the tab
// that is still open and navigated most recently. If the whole browser is closed, keep what we have: on shutdown, Chrome
// destroys the tabs one by one in no guaranteed order, so a change caused by closing a tab is only written after a delay, and is dropped if the CDP
// connection drops first (meaning the browser is shutting down).
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LAST_URL_FILE = '.outis-last-url';
const MAX_URL = 8192;

// Real web pages only. The URL goes straight into Chrome's argv: it must start with http(s):// so it
// can never be read as a command-line flag; chrome://, about:, devtools:// and file: are all dropped.
export const isReopenable = (url) =>
  typeof url === 'string' && url.length <= MAX_URL && /^https?:\/\/[^\s]+$/i.test(url) && URL.canParse(url);

export function readLastUrl(dataDir) {
  try {
    const { url } = JSON.parse(readFileSync(join(dataDir, LAST_URL_FILE), 'utf8'));
    return isReopenable(url) ? url : null;
  } catch {
    return null;
  }
}

// Do not create the directory: a compressed profile has its directory removed after closing, so a late write should just fail silently
// rather than recreate a directory holding only this file (the next launch would then no longer unpack the archive).
export function writeLastUrl(dataDir, url) {
  try {
    writeFileSync(join(dataDir, LAST_URL_FILE), JSON.stringify({ url, at: new Date().toISOString() }), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export const clearLastUrl = (dataDir) => rmSync(join(dataDir, LAST_URL_FILE), { force: true });

/**
 * A pure state machine that touches neither the network nor the disk: it takes CDP Target.* events and calls `save(url)` when the
 * last URL changes. A change caused by navigation is written after `navDelayMs` (this coalesces consecutive redirects);
 * a change caused by closing a tab is written after `closeDelayMs` and is cancelled by `close()`. `close()` flushes any
 * pending navigation change. Timers can be injected for tests.
 */
export function createUrlTracker({
  save, navDelayMs = 300, closeDelayMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const pages = new Map(); // targetId -> url, in navigation order (newest last)
  let last = null;
  let saved = null;
  let pending = null; // { timer, url, kind: 'nav' | 'close' }
  let closed = false;

  const cancel = () => {
    if (pending) clearTimer(pending.timer);
    pending = null;
  };
  const commit = (url) => {
    if (url && url !== saved) {
      saved = url;
      save(url);
    }
  };
  const schedule = (url, kind) => {
    cancel();
    if (url === saved) return;
    const timer = setTimer(() => {
      pending = null;
      commit(url);
    }, kind === 'nav' ? navDelayMs : closeDelayMs);
    pending = { timer, url, kind };
  };

  function onEvent(m) {
    if (closed || !m?.method) return;
    if (m.method === 'Target.targetCreated' || m.method === 'Target.targetInfoChanged') {
      const t = m.params?.targetInfo;
      if (t?.type !== 'page') return;
      if (!isReopenable(t.url)) {
        // A tab that leaves the web (to about:blank, chrome://...) is no longer a candidate.
        pages.delete(t.targetId);
        return;
      }
      if (pages.get(t.targetId) === t.url) return; // title change, same URL
      pages.delete(t.targetId);
      pages.set(t.targetId, t.url);
      last = t.url;
      schedule(last, 'nav');
    } else if (m.method === 'Target.targetDestroyed') {
      const id = m.params?.targetId;
      if (!pages.has(id)) return;
      const wasNewest = [...pages.keys()].at(-1) === id;
      pages.delete(id);
      if (!pages.size) {
        // No tabs left (window closed, or the chain of destroys at shutdown): drop the "fall back to another tab" updates
        // just queued in this chain, and keep the URL that was saved before.
        if (pending?.kind === 'close') {
          cancel();
          last = saved;
        }
        return;
      }
      if (!wasNewest) return;
      last = [...pages.values()].at(-1);
      schedule(last, 'close');
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    const p = pending;
    cancel();
    if (p?.kind === 'nav') commit(p.url);
  }

  return { onEvent, close, last: () => last };
}

/**
 * Connect browser-level CDP and track the last URL of a running profile. Never throws: if it breaks,
 * only this convenience is lost. Returns `{ stop }`; stop flushes any pending navigation and then disconnects.
 * Call it before Browser.close so the tab destroys at shutdown do not overwrite the last URL.
 */
export function trackLastUrl({ wsUrl, dataDir, connect, ...timing }) {
  const tracker = createUrlTracker({ save: (url) => writeLastUrl(dataDir, url), ...timing });
  let cdp = null;
  let stopped = false;
  const ready = (async () => {
    try {
      cdp = await connect(wsUrl);
      if (stopped) return cdp.close();
      cdp.on(tracker.onEvent);
      cdp.onClose?.(() => tracker.close());
      await cdp.send('Target.setDiscoverTargets', { discover: true });
    } catch {
      tracker.close();
    }
  })();
  return {
    ready,
    // The newest web page while it runs (null before the first one), ahead of the delayed write to disk.
    last: () => tracker.last(),
    stop() {
      stopped = true;
      tracker.close();
      try {
        cdp?.close();
      } catch {}
    },
  };
}

/**
 * The web page a running profile shows (the tab that navigated last when the URL tracker runs, else the first open tab
 * with a reopenable URL), or null when there is none or the browser does not answer within `timeoutMs`. Used to reopen a profile in the other mode on the same page. Target.getTargets only lists
 * the tabs: it attaches to no page, so pages see nothing.
 */
export async function pageUrl({ wsUrl, urlTracker }, { connect, timeoutMs = 3000 }) {
  // The tracker (reopenLast on) knows the tab that navigated last; CDP's list has no order to trust.
  const tracked = urlTracker?.last?.();
  if (isReopenable(tracked)) return tracked;
  let timer;
  let gaveUp = false;
  const ask = (async () => {
    const cdp = await connect(wsUrl);
    try {
      if (gaveUp) return null;
      const { targetInfos = [] } = await cdp.send('Target.getTargets');
      return targetInfos.find((t) => t.type === 'page' && isReopenable(t.url))?.url ?? null;
    } finally {
      cdp.close();
    }
  })();
  // A browser that does not answer (frozen, hung) must not hold the caller forever.
  const late = new Promise((res) => (timer = setTimeout(() => res((gaveUp = true) && null), timeoutMs)));
  try {
    return await Promise.race([ask, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    ask.catch(() => {});
  }
}
