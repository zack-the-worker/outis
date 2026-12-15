// Small pieces every part of the CDP driver shares: the error type the model sees, a sleep, text trimming,
// and the CDP auto-attach and network-capture settings.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Errors the agent can fix on its own; written in English because the reader is the model.
export class ToolError extends Error {}

// waitForDebuggerOnStart = false: do not hold new frames waiting for a command, the page runs as normal.
export const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
// Network capture: which resource types are kept, and how many responses at most (a ring buffer).
export const NET_TYPES = new Set(['XHR', 'Fetch']);
export const NET_MAX = 300;

export const clean = (s, max = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
