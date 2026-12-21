// Tests for reader.mjs. Hand-written trees stand in for a real DOM: every judgement (picking the main content,
// building Markdown, windowing) lives in Node for exactly this reason — opening a browser to test a
// scoring rule would be both slow and dependent on what the real page happens to look like today.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { MIN_MAIN_SHARE, PAGE_EXTRACT, mdFromPage, pickMain, stripChrome, textOf, windowOf } from './reader.mjs';

// Builds trees compactly: el('p', 'text'), el('div', { cls: 'x' }, el('p', 'text'))
const el = (t, ...rest) => {
  const a = rest.length && rest[0] && typeof rest[0] === 'object' && !rest[0].t ? rest.shift() : null;
  const node = { t };
  if (a) node.a = a;
  if (rest.length) node.c = rest;
  return node;
};
const para = (n, word = 'a long sentence, with commas, over twenty-five characters') => Array.from({ length: n }, () => el('p', `${word} ${word}`));
const md = (tree, opts) => mdFromPage({ url: 'https://example.test/a', title: '', tree }, opts);

test('mdFromPage: headings, paragraphs, emphasis and code', () => {
  const tree = el('body', el('article',
    el('h1', 'Heading'),
    el('p', 'Text ', el('strong', 'bold'), ' and ', el('em', 'italic'), ' and ', el('code', 'x = 1'), '.'),
    el('pre', { cls: 'language-js' }, el('code', 'const a = 1;\nconst b = 2;')),
    ...para(3),
  ));
  const out = md(tree);
  assert.match(out, /^# Heading$/m);
  assert.match(out, /\*\*bold\*\*/);
  assert.match(out, /\*italic\*/);
  assert.match(out, /`x = 1`/);
  assert.match(out, /```js\nconst a = 1;\nconst b = 2;\n```/);
});

test('mdFromPage: links drop the URL by default and keep it with links: true', () => {
  const tree = el('body', el('article',
    el('p', 'See ', el('a', { href: 'https://example.test/b' }, 'that page'), ' for now, a sentence long enough.'),
    ...para(3),
  ));
  assert.match(md(tree), /See that page for now/);
  assert.doesNotMatch(md(tree), /example\.test\/b/);
  assert.match(md(tree, { links: true }), /\[that page\]\(https:\/\/example\.test\/b\)/);
});

test('mdFromPage: drops anchor links within the page itself, since they lead nowhere', () => {
  const tree = el('body', el('article',
    el('p', 'Go to ', el('a', { href: 'https://example.test/a#sec2' }, 'section 2'), ' in the article, this sentence is long enough.'),
    ...para(3),
  ));
  assert.match(md(tree, { links: true }), /Go to section 2 in the article/);
});

test('mdFromPage: lists, quotes, tables', () => {
  const tree = el('body', el('article',
    el('ul', el('li', 'one'), el('li', 'two')),
    el('ol', { start: '3' }, el('li', 'three')),
    el('blockquote', el('p', 'quoted words')),
    el('table',
      el('tr', el('th', 'Name'), el('th', 'Count')),
      el('tr', el('td', 'a'), el('td', '1')),
    ),
    ...para(3),
  ));
  const out = md(tree);
  assert.match(out, /^- one$/m);
  assert.match(out, /^3\. three$/m);
  assert.match(out, /^> quoted words$/m);
  assert.match(out, /\| Name \| Count \|/);
  assert.match(out, /\| a \| 1 \|/);
});

test('mdFromPage: a one-row table with no header is a layout table, not rendered as a table', () => {
  // The warning box at the top of a Wikipedia article has this shape; rendering it as a table produces a meaningless "| --- |" row.
  const tree = el('body', el('article',
    el('table', el('tr', el('td', ''), el('td', el('p', 'This article needs more references.')))),
    ...para(3),
  ));
  const out = md(tree);
  assert.match(out, /This article needs more references/);
  assert.doesNotMatch(out, /\| --- \|/);
});

test('mdFromPage: an image without alt is dropped entirely, one with alt is kept', () => {
  const tree = el('body', el('article',
    el('p', el('img', { src: 'https://example.test/1.png' }), el('img', { src: 'https://example.test/2.png', alt: 'diagram' }), 'A sentence long enough to be scored.'),
    ...para(3),
  ));
  const out = md(tree, { links: true });
  assert.match(out, /!\[diagram\]\(https:\/\/example\.test\/2\.png\)/);
  assert.doesNotMatch(out, /1\.png/);
  // By default: keep alt, drop the URL — a CDN image URL is longer than the text around it.
  const mac = md(tree);
  assert.match(mac, /!\[diagram\]/);
  assert.doesNotMatch(mac, /2\.png/);
});

test('stripChrome: drops nav/header/footer/aside and blocks with classes like sidebar', () => {
  const tree = el('body',
    el('nav', el('p', 'site navigation')),
    el('header', el('p', 'page header')),
    el('div', { cls: 'sidebar widget' }, el('p', 'side column')),
    el('div', { id: 'comments' }, el('p', 'reader remarks')),
    el('article', el('p', 'real content')),
    el('footer', el('p', 'page footer')),
  );
  const out = textOf(stripChrome(tree));
  assert.match(out, /real content/);
  for (const bad of ['site navigation', 'page header', 'side column', 'reader remarks', 'page footer']) {
    assert.doesNotMatch(out, new RegExp(bad), `"${bad}" was left behind`);
  }
});

test('pickMain: picks the block enclosing the whole article even when it is split into many <section>s', () => {
  // Exactly the Parsoid shape of Wikipedia: many sibling sections under one div.
  const wrap = el('div', { cls: 'mw-parser-output' },
    el('section', ...para(6)),
    el('section', ...para(6)),
    el('section', ...para(6)),
  );
  const got = pickMain(el('body', wrap));
  assert.equal(got, wrap);
});

test('pickMain: a citation list dense with commas must not beat the article body', () => {
  // Regression for a bug measured on Wikipedia: <ol class="references"> with 95 citation <li>s outscored
  // the article (317 points vs 198), and the model got back the whole reference list.
  const cite = 'Smith, A; Jones, B; Brown, C (2020). "A paper", Journal, vol. 3, no. 4, pp. 1–20.';
  const refs = el('div', { cls: 'mw-references-wrap' },
    el('ol', ...Array.from({ length: 95 }, () => el('li', cite))),
  );
  const body = el('div', { cls: 'mw-parser-output' },
    el('section', ...para(5)),
    el('section', ...para(5)),
    el('section', ...para(5)),
    refs,
  );
  const got = pickMain(el('body', body));
  assert.notEqual(got, refs, 'picked the citation block');
  assert.equal(got, body, 'must pick the block enclosing the whole article');
});

test('pickMain: an all-links block loses to a prose block even when it is longer', () => {
  const menu = el('div', { id: 'listing' },
    ...Array.from({ length: 40 }, (_, i) => el('p', el('a', { href: `https://example.test/${i}` }, 'A fairly long article headline goes here'))),
  );
  const art = el('div', { cls: 'post-body' }, ...para(6));
  const got = pickMain(el('body', menu, art));
  assert.equal(got, art);
});

test('mdFromPage: a front page that is a list returns the whole page, not one news tile', () => {
  // Safety net. On the VnExpress front page, pickMain picked a single tile of 371 characters out of a total
  // of 30075 — throwing away 99% of what needs to be read.
  const small = el('div', { cls: 'feature' }, el('p', 'A featured story, with commas, longer than twenty-five characters.'));
  const tree = el('body', el('div', { id: 'home' },
    small,
    ...Array.from({ length: 40 }, (_, i) => el('div', el('h3', `Story number ${i}`), el('span', `Summary of story ${i} is here, a few more words to pad it out.`))),
  ));
  const picked = pickMain(stripChrome(tree));
  assert.ok(textOf(picked).trim().length < textOf(stripChrome(tree)).trim().length * MIN_MAIN_SHARE,
    'bad test setup: pickMain must pick a part that is too small, otherwise the safety net has nothing to do');
  const out = md(tree);
  assert.match(out, /Story number 39/, 'the safety net must return the whole page');
});

test('mdFromPage: uses <title> as the H1 when the article has none of its own', () => {
  const tree = el('body', el('article', ...para(3)));
  assert.match(mdFromPage({ url: 'https://example.test/a', title: 'Page Name', tree }), /^# Page Name$/m);
  const withH1 = el('body', el('article', el('h1', 'Page Name'), ...para(3)));
  const out = mdFromPage({ url: 'https://example.test/a', title: 'Page Name', tree: withH1 });
  assert.equal(out.match(/^# Page Name$/gm).length, 1, 'must not repeat the heading');
});

test('mdFromPage: no tree returns an empty string, does not throw', () => {
  assert.equal(mdFromPage({ tree: null }), '');
});

test('escape: a line starting with a Markdown character does not turn into structure', () => {
  const tree = el('body', el('article',
    el('p', '# not a heading, just an ordinary line of text here'),
    el('p', '- not a bullet, also ordinary text, longer than twenty-five characters'),
    ...para(3),
  ));
  const out = md(tree);
  assert.match(out, /^\\# not a heading/m);
  assert.match(out, /^\\- not a bullet/m);
});

test('escape: a backslash in the page text is kept literally, so it cannot cancel the escape after it', () => {
  // Without escaping the backslash, "\*" would come out as "\\*": an escaped backslash followed by a bare "*", which
  // Markdown then reads as emphasis and drops the text's own backslash.
  const tree = el('body', el('article', el('p', 'Match every file with \\*.txt here and in the subfolders too'), ...para(3)));
  assert.match(md(tree), /with \\\\\\\*\.txt here/);
});

test('a code block keeps its backslashes exactly as the page shows them', () => {
  // Inside a fence nothing is an escape, so the reader must undo its own escaping completely: a doubled backslash
  // would hand the model a wrong path or wrong code.
  const tree = el('body', el('article', el('pre', el('code', 'cd C:\\Users\\me && echo a\\*b')), ...para(3)));
  assert.match(md(tree), /\ncd C:\\Users\\me && echo a\\\*b\n/);
});

test('code that already contains backticks is still fenced correctly', () => {
  const tree = el('body', el('article', el('pre', el('code', 'in("```")')), ...para(3)));
  const out = md(tree);
  assert.match(out, /````\nin\("```"\)\n````/);
});

test('windowOf: windows the text and points to the exact offset to read on', () => {
  const text = Array.from({ length: 200 }, (_, i) => `line number ${i}`).join('\n');
  const a = windowOf(text, { offset: 0, maxChars: 500 });
  assert.ok(a.text.length <= 500);
  assert.match(a.header, /\d+ characters remain: call outis_read_page again with offset=(\d+)/);
  const next = Number(a.header.match(/offset=(\d+)/)[1]);
  assert.equal(next, a.text.length, 'offset must join up exactly, with no gap and no overlap');
  const b = windowOf(text, { offset: next, maxChars: 100000 });
  assert.equal(a.text + b.text, text, 'stitched together it must equal the original');
  assert.match(b.header, /End\./);
});

test('windowOf: cuts at a line boundary, not mid-sentence', () => {
  const text = `${'a'.repeat(100)}\n${'b'.repeat(100)}\n${'c'.repeat(100)}`;
  const w = windowOf(text, { offset: 0, maxChars: 150 });
  assert.ok(w.text.endsWith('a'.repeat(100)), `cut mid-way: ${JSON.stringify(w.text.slice(-10))}`);
});

test('windowOf: an offset past the content says so, does not silently return empty', () => {
  const w = windowOf('short', { offset: 999 });
  assert.equal(w.text, '');
  assert.match(w.header, /is outside the content/);
});

test('PAGE_EXTRACT is a valid JS expression and does not use checkVisibility', () => {
  // This string runs inside the page, so nothing catches a syntax error at build time. Check it here.
  assert.doesNotThrow(() => new Function(`return ${PAGE_EXTRACT}`));
  // Regression: checkVisibility returns false for display:contents, and MDN puts it on <main> — using
  // it makes the whole article vanish.
  // Strip comment lines before inspecting: the notes in there MENTION checkVisibility by name to explain
  // why it is not used, and that is not a call.
  const code = PAGE_EXTRACT.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /checkVisibility\(/,
    'must not call checkVisibility; see the note in reader.mjs');
});

test('stripChrome: a bad name cannot drop a tag that encloses the whole article', () => {
  // Regression for a bug measured on MDN: <div class="layout__2-sidebars-inline"> wraps BOTH the article and
  // two sidebars, the name matches "sidebar" so the whole article vanished (18836 characters down to 122).
  const article = el('div', { cls: 'layout__2-sidebars-inline' },
    el('div', { cls: 'sidebar' }, el('p', 'left-hand table of contents, a few words to be long enough')),
    el('article', ...para(20)),
  );
  const out = textOf(stripChrome(el('body', article)));
  assert.match(out, /a long sentence/, 'the article was dropped');
  assert.doesNotMatch(out, /left-hand table of contents/, 'the real sidebar must still be dropped');
});
