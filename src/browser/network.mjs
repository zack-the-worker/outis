// Browser methods that capture XHR/fetch responses and read them back (outis_network, waitResponse).
// Attached to Browser.prototype by browser.mjs; `this` is the Browser.
import { ToolError, NET_TYPES, NET_MAX, clean } from './common.mjs';
import { getPath } from '../workflow/data.mjs';
import { isApiUrl } from './apiguard.mjs';

// -------------------------------------------------------------------------
// Network responses
//
// Why: on most modern sites the data the agent wants (a product list, search results, a feed) arrives as
// JSON from an XHR/fetch call and is only then drawn into the DOM. Reading that JSON is exact and costs a
// fraction of a snapshot. Network.enable is invisible to page scripts (unlike Runtime.enable); it only
// makes Chrome send us events and keep bodies in a buffer we cap below.
// Only XHR and fetch are kept: documents are read with read_page, and scripts/images/fonts are noise.
// -------------------------------------------------------------------------

/** The public face of a captured response: what the model may see (no CDP ids). */
export function netView(e) {
  const v = { id: e.id, method: e.method, url: e.url, status: e.status, mimeType: e.mimeType, type: e.type, size: e.size, done: e.done };
  if (e.failed) v.failed = e.failed;
  return v;
}

export const networkMethods = {
  onNetwork({ method, params, sessionId }) {
    const key = `${sessionId}|${params.requestId}`;
    if (method === 'Network.requestWillBeSent') {
      if (!NET_TYPES.has(params.type)) return;
      this.netMethods.set(key, params.request?.method ?? 'GET');
      // A request that never gets a response must not pile up here either.
      if (this.netMethods.size > NET_MAX * 2) this.netMethods.delete(this.netMethods.keys().next().value);
    } else if (method === 'Network.responseReceived') {
      if (!NET_TYPES.has(params.type)) return;
      const r = params.response ?? {};
      // The UI page's own calls to the Local API: not for the agent (see apiguard.mjs).
      if (isApiUrl(r.url, this.apiUrl)) return;
      const entry = {
        id: ++this.netSeq,
        requestId: params.requestId,
        sessionId,
        method: this.netMethods.get(key) ?? 'GET',
        url: r.url ?? '',
        status: r.status,
        mimeType: r.mimeType ?? '',
        type: params.type,
        size: null,
        done: false,
      };
      this.netMethods.delete(key);
      this.netLog.push(entry);
      this.netByKey.set(key, entry);
      while (this.netLog.length > NET_MAX) {
        const old = this.netLog.shift();
        this.netByKey.delete(`${old.sessionId}|${old.requestId}`);
      }
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      const entry = this.netByKey.get(key);
      if (!entry) return;
      entry.done = true;
      if (method === 'Network.loadingFailed') entry.failed = params.errorText || 'failed';
      else entry.size = params.encodedDataLength ?? null;
    }
  },

  /** Captured XHR/fetch responses, newest first. `url` filters by case-insensitive substring. */
  responses({ url = null, limit = 50 } = {}) {
    const want = url ? String(url).toLowerCase() : null;
    const out = [];
    for (let i = this.netLog.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.netLog[i];
      if (!want || e.url.toLowerCase().includes(want)) out.push(netView(e));
    }
    return out;
  },

  /** A mark to pass as `after` to waitResponse: responses captured later have a larger id. */
  responseMark() {
    return this.netSeq;
  },

  /**
   * The body of a captured response: parsed JSON when it is JSON, otherwise text. `path` picks one field
   * (same syntax as the workflow http op, e.g. "data.items[0].id").
   */
  async responseBody(id, { path = null } = {}) {
    const e = this.netLog.find((x) => x.id === Number(id));
    if (!e) throw new ToolError(`No captured response with id ${id}. List the captured responses with outis_network first.`);
    if (!e.done) throw new ToolError(`Response ${id} is still loading. Wait a moment and ask again.`);
    if (e.failed) throw new ToolError(`Request ${id} failed (${e.failed}); it has no body.`);
    if (/^(image|audio|video|font)\//.test(e.mimeType)) throw new ToolError(`Response ${id} is binary (${e.mimeType}); only text and JSON bodies can be read.`);
    let r;
    try {
      r = await this.cdp.send('Network.getResponseBody', { requestId: e.requestId }, e.sessionId);
    } catch (err) {
      throw new ToolError(`The body of response ${id} is no longer available (${clean(err.message, 120)}). Repeat the action that loads it, then ask again.`);
    }
    if (r.base64Encoded) throw new ToolError(`Response ${id} is binary (${e.mimeType || 'unknown type'}); only text and JSON bodies can be read.`);
    let value = r.body ?? '';
    const t = value.trimStart();
    if (/json/i.test(e.mimeType) || t.startsWith('{') || t.startsWith('[')) {
      try {
        value = JSON.parse(value);
      } catch {
        // Not JSON after all: hand back the text.
      }
    }
    return path ? (getPath(value, path) ?? null) : value;
  },

  /**
   * Waits for a finished response whose URL contains `url` and whose id is greater than `after`
   * (from responseMark() taken BEFORE the action that triggers the request). Returns the oldest such response.
   */
  async waitResponse({ url, after = 0, timeoutMs = 10000, intervalMs = 300 } = {}) {
    const want = String(url ?? '').toLowerCase();
    const tries = Math.max(1, Math.ceil(timeoutMs / intervalMs));
    for (let i = 0; ; i++) {
      const e = this.netLog.find((x) => x.id > after && x.done && x.url.toLowerCase().includes(want));
      if (e) return netView(e);
      if (i >= tries) break;
      await this.clock(intervalMs);
    }
    throw new ToolError(`No response with a URL containing "${url}" after ${Math.round(timeoutMs / 1000)} s.`);
  },
};
