// Pieces every part of the workflow engine shares: the error type for bad input, text trimming and a sleep.

export class WorkflowError extends Error {}

export const clean = (s, max = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};


export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
