// What is open on screen. A closed dialog is only hidden and its markup stays, so looking for the markup is not enough.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modalOpen, closeModal } from './app/modal.mjs';

test('a closed dialog does not count as open, whatever is left in the page', () => {
  const classes = new Set(['flex']);
  const root = {
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    querySelector: (s) => (s === '[data-modal="mcp-install"]' ? {} : null),
  };
  globalThis.document = { getElementById: (id) => (id === 'modalRoot' ? root : null) };
  try {
    assert.deepEqual([modalOpen(), modalOpen('mcp-install'), modalOpen('rename-profile')], [true, true, false]);
    closeModal();
    // Otherwise a reply that arrives late opens the dialog again, and Escape never reaches the drawer.
    assert.deepEqual([modalOpen(), modalOpen('mcp-install')], [false, false]);
  } finally {
    delete globalThis.document;
  }
});
