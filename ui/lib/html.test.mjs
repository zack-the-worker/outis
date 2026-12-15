// Tests for the HTML rendering layer. This is the UI's only XSS barrier: profile names, proxy labels,
// upstream errors... are all set by the user or by web pages, and go straight into innerHTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attrs, cx, escapeHtml, html, mount, raw, Raw, refreshIcons } from './html.mjs';

test('escapeHtml escapes all five dangerous characters, including the single quote in attributes', () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  // null/undefined become an empty string instead of printing the word "undefined" in the UI.
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(0), '0', '0 must still be shown, not treated as empty');
});

test('html escapes every interpolated value by default', () => {
  const name = '<img src=x onerror=alert(1)>';
  const out = html`<h1>${name}</h1>`;
  assert.ok(out instanceof Raw);
  assert.equal(String(out), '<h1>&lt;img src=x onerror=alert(1)&gt;</h1>');
});

test('nested html and raw() are not escaped twice', () => {
  const inner = html`<b>${'a&b'}</b>`;
  assert.equal(String(html`<p>${inner}</p>`), '<p><b>a&amp;b</b></p>', 'escaped exactly once');
  assert.equal(String(html`<p>${raw('<svg/>')}</p>`), '<p><svg/></p>');
});

test('arrays are joined, and each element is still escaped if it is a plain string', () => {
  const rows = ['<x>', html`<i>ok</i>`, ['<y>']];
  assert.equal(String(html`<ul>${rows}</ul>`), '<ul>&lt;x&gt;<i>ok</i>&lt;y&gt;</ul>');
});

test('null, undefined, true, false render nothing, so `cond && html`...`` can be written', () => {
  assert.equal(String(html`[${null}${undefined}${false}${true}]`), '[]');
  assert.equal(String(html`[${0}]`), '[0]', '0 is not an empty value');
});

test('cx drops empty parts', () => {
  assert.equal(cx('btn', false, null, undefined, '', 'is-on'), 'btn is-on');
  assert.equal(cx(), '');
});

test('attrs: boolean flags, empty values dropped, values escaped so they cannot break out of the quotes', () => {
  assert.equal(String(attrs({ disabled: true, hidden: false, title: null, 'data-id': 'p1' })), ' disabled data-id="p1"');
  assert.equal(String(attrs({ title: '" onmouseover="x' })), ' title="&quot; onmouseover=&quot;x"');
  assert.equal(String(attrs()), '', 'with no attributes not even a space is added');
  assert.equal(String(attrs({ 'data-n': 0 })), ' data-n="0"', '0 is still a value');
});

test('mount and refreshIcons do not blow up outside a browser or when the element is not found', () => {
  assert.doesNotThrow(() => refreshIcons());
  const prev = globalThis.document;
  globalThis.document = { querySelector: () => null };
  try {
    assert.equal(mount('#no-such', 'x'), null);
  } finally {
    globalThis.document = prev;
  }
  const el = { innerHTML: '' };
  assert.equal(mount(el, html`<b>${'<i>'}</b>`), el);
  assert.equal(el.innerHTML, '<b>&lt;i&gt;</b>');
});
