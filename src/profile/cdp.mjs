// A minimal CDP client over the WebSocket built into Node: connect(wsUrl) -> { send, on, close }.
import { once } from 'node:events';

// Minimal CDP client. Deliberately does not enable Runtime.enable because web pages can detect it.
export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('Could not connect to CDP'));
  });
  let id = 0;
  let closed = false;
  const pending = new Map();
  const waiters = new Set();
  const closers = new Set();
  // When the browser closes, report an error to every pending command instead of leaving them hanging forever.
  ws.onclose = () => {
    closed = true;
    for (const p of pending.values()) p.rej(new Error(`${p.method}: CDP connection closed`));
    pending.clear();
    for (const fn of closers) fn();
    closers.clear();
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
    } else {
      for (const w of waiters) w(m);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      if (closed) return rej(new Error(`${method}: CDP connection closed`));
      const i = ++id;
      pending.set(i, { res, rej, method });
      ws.send(JSON.stringify({ id: i, method, params, sessionId }));
    });
  const once = (method, sessionId, timeoutMs = 30000) =>
    new Promise((res) => {
      const w = (m) => {
        if (m.method === method && m.sessionId === sessionId) done(m.params);
      };
      const t = setTimeout(() => done(null), timeoutMs);
      const done = (v) => {
        clearTimeout(t);
        waiters.delete(w);
        res(v);
      };
      waiters.add(w);
    });
  // Register to listen to every CDP event. Unlike `once`, it does not cancel itself: use it for things that must be
  // followed for the whole session, for example cross-origin iframes being attached and then detached.
  const on = (fn) => {
    waiters.add(fn);
    return () => waiters.delete(fn);
  };
  // Called once when the connection drops (the browser shut down or this side called close()).
  const onClose = (fn) => {
    if (closed) fn();
    else closers.add(fn);
  };
  return { send, once, on, onClose, close: () => ws.close(), isClosed: () => closed };
}
