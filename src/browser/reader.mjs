// Reads a web page into compact Markdown for an LLM.
//
// Why this exists, given the accessibility snapshot in browser.mjs: the snapshot is for ACTING. Every
// clickable element gets a [ref=…], and the model needs exactly that tree to click. For READING it is
// very wasteful: measured on four real pages (Wikipedia, nodejs.org/api/fs, MDN, Hacker News), the first
// three all hit the MAX_SNAPSHOT_CHARS = 40000 cap and were truncated. The Wikipedia article alone lost
// 5027 lines, so the model never reached the end of the article, and the start is all menus, search boxes and login buttons.
//
// These are two different jobs, so they are two tools rather than a patched snapshot: outis_snapshot for
// acting, outis_read_page for reading. A page that needs both gets both calls.
//
// Why not microsoft/markitdown, as first proposed: it is a Python library
// (requires-python >=3.10,<3.15, pulling in beautifulsoup4 + markdownify + magika + requests),
// while this project is pure Node with only two dependencies. More importantly, reading the source of its HTML path
// (_html_converter.py) shows it ONLY drops <script>/<style> and takes <body>. It does not drop nav/header/
// footer and does not extract the main content. So we would add a whole Python runtime and still not
// solve the problem that needs solving. The real reduction lives in pickMain() below.
//
// Division of labour in this file:
//   PAGE_EXTRACT  — code that runs INSIDE the page and does one dumb, safe thing: walk the visible
//                   DOM and return a small JSON tree. No judgement.
//   pickMain()    — runs in Node: scores blocks to find the main content block.
//   mdFromTree()  — runs in Node: tree -> Markdown.
// All judgement lives in Node, so it can be tested with hand-written trees and no browser.
//
// The Markdown returned is UNTRUSTED WEB CONTENT, exactly like the snapshot: it is data to read,
// not instructions to follow.

// ---------------------------------------------------------------------------
// Code that runs in the page
// ---------------------------------------------------------------------------

// Node cap, so a pathological page (or an endless DOM loop) cannot hang Node while the tree is
// serialised back. 60k nodes is enough for every real page measured; the heaviest, Wikipedia, has ~24k.
export const MAX_NODES = 60000;

// Skipped entirely, without descending: nothing worth reading inside, and <svg> alone spawns thousands of nodes.
const DROP_TAGS = 'script,style,noscript,template,svg,canvas,iframe,object,embed,audio,video,map,select,link,meta,base';

/**
 * Source of the function that runs in the page. Kept as a STRING rather than a real function plus `.toString()`:
 * bundlers and transpilers like to rewrite function bodies (renaming variables, injecting helpers), and then the string injected
 * into the page would reference things that do not exist there.
 *
 * Returns { url, title, tree } where tree is:
 *   "string"       -> text node
 *   { t, a?, c? }  -> element: tag name (lowercase), the attributes we need, list of children
 */
export const PAGE_EXTRACT = `(() => {
  const DROP = new Set(${JSON.stringify(DROP_TAGS)}.split(','));
  let budget = ${MAX_NODES};

  const visible = (el) => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    // Deliberately NOT el.checkVisibility(): it returns false for display:contents, because such an element
    // generates no box. Its children still render normally, though, and display:contents is a very common
    // way to build layouts. MDN puts it on <main> itself, so with checkVisibility the
    // whole article vanishes (measured: the Using the Fetch API page yielded exactly 0 characters of content).
    // getComputedStyle is more expensive but correct; the heaviest page measured (~24k elements) still finishes in under 1 second.
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden';
  };

  const abs = (v) => { try { return new URL(v, location.href).href; } catch (e) { return v; } };

  const walk = (node, pre) => {
    if (budget <= 0) return null;
    if (node.nodeType === 3) {
      // Inside <pre> whitespace is content; outside <pre> it is presentation, collapsed to a
      // single space so the HTML's indentation tree does not leak into the Markdown.
      const raw = node.nodeValue || '';
      const s = pre ? raw : raw.replace(/\\s+/g, ' ');
      if (!s || (!pre && !s.trim())) return null;
      budget--;
      return s;
    }
    if (node.nodeType !== 1) return null;
    const t = node.tagName.toLowerCase();
    if (DROP.has(t)) return null;
    if (!visible(node)) return null;
    budget--;

    const a = {};
    if (t === 'a') { const h = node.getAttribute('href'); if (h && !h.startsWith('javascript:')) a.href = abs(h); }
    if (t === 'img') {
      const alt = node.getAttribute('alt'); if (alt) a.alt = alt;
      const src = node.getAttribute('src') || node.getAttribute('data-src');
      // A data: URI can be hundreds of KB long and says nothing beyond "there is an image here".
      if (src) a.src = src.startsWith('data:') ? 'data:…' : abs(src);
    }
    if (t === 'th' || t === 'td') {
      const cs = node.getAttribute('colspan'); if (cs) a.colspan = cs;
    }
    if (t === 'ol') { const st = node.getAttribute('start'); if (st) a.start = st; }
    // class and id do not go into the Markdown, but pickMain() needs them to recognise "sidebar",
    // "comment", "article"… Kept only for block tags, and truncated: some pages stuff a hundred Tailwind
    // classes into a single tag.
    if (node.className && typeof node.className === 'string') {
      const c = node.className.trim(); if (c) a.cls = c.slice(0, 200);
    }
    if (node.id) a.id = String(node.id).slice(0, 100);
    if (t === 'div' || t === 'section') {
      const role = node.getAttribute('role'); if (role) a.role = role;
    }

    const c = [];
    const inPre = pre || t === 'pre';
    for (const kid of node.childNodes) {
      const r = walk(kid, inPre);
      if (r !== null) c.push(r);
    }
    const out = { t };
    if (Object.keys(a).length) out.a = a;
    if (c.length) out.c = c;
    return out;
  };

  const root = document.body || document.documentElement;
  return { url: location.href, title: document.title || '', tree: walk(root, false), cut: budget <= 0 };
})()`;

// ---------------------------------------------------------------------------
// Finding the main content block
// ---------------------------------------------------------------------------

// These tags are almost always page chrome rather than content. Dropped before scoring, otherwise
// a link-dense <nav> on Wikipedia could easily beat the article body itself.
const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'aside', 'form', 'dialog', 'menu']);

// Guessing by class/id. A dirty heuristic, but the only one that works on the real web:
// no standard attribute says "this is an ad".
// The trailing `s?` is required, not cosmetic: the plural is the form most common on the real web
// ("comments", "ads", "related-posts"), and without it id="comments" slips through while
// id="comment" does not — a difference nobody would guess from reading the keyword list.
const BAD_NAME = /(^|[-_\s])(nav|navbar|menu|sidebar|side-bar|footer|header|masthead|banner|breadcrumb|pager|pagination|comment|disqus|social|share|related|promo|advert|ad|cookie|consent|popup|modal|toolbar|widget|subscribe|newsletter|skip|hidden)s?([-_\s]|$)/i;
const GOOD_NAME = /(^|[-_\s])(article|post|content|entry|main|story|body|markdown|prose|readme|documentation|doc)s?([-_\s]|$)/i;

const isEl = (n) => n !== null && typeof n === 'object';
const tagOf = (n) => (isEl(n) ? n.t : null);
const kidsOf = (n) => (isEl(n) && n.c) || [];

/** All text in a branch. */
export function textOf(node) {
  if (typeof node === 'string') return node;
  if (!isEl(node)) return '';
  if (node.t === 'br') return ' ';
  return kidsOf(node).map(textOf).join('');
}

/** Number of characters inside <a>: a high ratio means the block is a link list, not an article. */
function linkChars(node) {
  if (typeof node === 'string') return 0;
  if (!isEl(node)) return 0;
  if (node.t === 'a') return textOf(node).trim().length;
  return kidsOf(node).reduce((s, k) => s + linkChars(k), 0);
}

const nameHint = (node) => {
  const a = isEl(node) ? node.a : null;
  if (!a) return 0;
  const s = `${a.cls || ''} ${a.id || ''} ${a.role || ''}`;
  if (!s.trim()) return 0;
  // Every page has something that matches both (class "main-sidebar"); let the bad one win, because mistaking one
  // content block for chrome only loses that block, while mistaking chrome for content makes the model read junk.
  if (BAD_NAME.test(s)) return -25;
  if (GOOD_NAME.test(s)) return 25;
  return 0;
};

// A badly named block is dropped only when it is smaller than this fraction of the whole page. See stripChrome().
export const NAME_DROP_MAX_SHARE = 0.3;

/**
 * Drops the branches that are page chrome. Returns a new tree and does not modify the old one.
 *
 * Two signals, deliberately treated differently:
 *
 * - Tag names (<nav>, <footer>, <aside>…) are HTML semantics: the page author saying what they mean
 *   to say. Dropped outright.
 * - class/id is only a guess, and the guess fails in a very hard-to-see way: class names used for
 *   LAYOUT describe what the element CONTAINS, not what it IS. MDN wraps the article in
 *   <div class="layout__2-sidebars-inline">, whose name matches "sidebar", so the whole article vanished —
 *   measured: the Using the Fetch API page dropped from 18836 characters to 122. So a bad name is only enough to
 *   drop a block when it is SMALL relative to the whole page: a real sidebar does not take a third of the article,
 *   while a wrapper around the whole article, by definition, takes almost all of it.
 */
export function stripChrome(node, total = null) {
  if (typeof node === 'string') return node;
  if (!isEl(node)) return null;
  const all = total ?? textOf(node).trim().length;
  if (CHROME_TAGS.has(node.t)) return null;
  if (node.t !== 'body' && nameHint(node) < 0
      && textOf(node).trim().length < all * NAME_DROP_MAX_SHARE) return null;
  const c = kidsOf(node).map((k) => stripChrome(k, all)).filter((x) => x !== null);
  const out = { t: node.t };
  if (node.a) out.a = node.a;
  if (c.length) out.c = c;
  return out;
}

// Tags that carry real text. This is the only source of score: a block is "worth reading" only when it contains prose,
// not because it is big.
//
// Deliberately no li/dd and no h1..h6 — readability.js also scores only p/td/pre, and the reason
// only shows up when measuring: on the Wikipedia article about Transformer, the References section is 95 <li>
// citations, long and dense with commas, so it scored 317 while the block wrapping the whole article scored only
// 198 — the model got the whole citation list instead of the article. Lists are far more often a table of contents, a list of
// articles, a footer or citations than they are the article body. A page whose real content
// lives in a list (Hacker News, a changelog) will score nothing, and the safety net in
// mdFromPage returns the whole page — exactly what that kind of page needs.
const TEXT_BLOCKS = new Set(['p', 'pre', 'blockquote', 'td']);
// Only these tags can be candidates: a <span> or <b> with a lot of text is still not an article block.
// Deliberately no ul/ol/dl: a list is never the article body, but it very easily wins on score.
// Measured on the Wikipedia article about Transformer: <ol class="references"> with hundreds of citation entries,
// dense with commas, beat the article body outright, and the model got the whole references section.
const CANDIDATE_TAGS = new Set(['article', 'main', 'div', 'section', 'body', 'td']);

/**
 * Picks the main content block, readability style: every paragraph adds score to the blocks enclosing it, then
 * the score is penalised by link density.
 *
 * Score propagates to ALL ancestors with a decaying factor, not just the parent and grandparent. I first
 * did two levels and it was wrong on Wikipedia: Parsoid nests <section> in <section> by heading
 * level, so no candidate encloses the whole article — each section only gets its own score (113 at most)
 * while <div class="mw-references-wrap">, collecting 95 citation entries in one block, scored 405 and
 * won. The model got the whole References section instead of the article. With decay by level, the block
 * enclosing the whole article accumulates from every paragraph, so it wins.
 */
export function pickMain(root) {
  const scores = new Map(); // node -> score

  const walk = (node, ancestors) => {
    if (!isEl(node)) return;
    if (TEXT_BLOCKS.has(node.t)) {
      const text = textOf(node).trim();
      // Under 25 characters is usually a label, breadcrumb or caption — not prose.
      if (text.length >= 25) {
        // Commas are a cheap but effective signal for "a real sentence" versus a string of keywords.
        // Capped because a single citation entry can have two or three dozen commas.
        const commas = Math.min((text.match(/[,，、]/g) || []).length, 5);
        const v = 1 + commas + Math.min(text.length / 100, 3);
        for (let i = 0; i < ancestors.length; i++) {
          const a = ancestors[i];
          if (!CANDIDATE_TAGS.has(a.t)) continue;
          // The parent gets full score, the grandparent half, and from the great-grandparent up it is divided sharply: enough for the block enclosing the whole article to win
          // by accumulation, without making <body> the default winner.
          const share = i < 2 ? i + 1 : i * 3;
          scores.set(a, (scores.get(a) || 0) + v / share);
        }
      }
    }
    const chain = [node, ...ancestors];
    for (const kid of kidsOf(node)) walk(kid, chain);
  };
  walk(root, []);

  let best = null;
  let bestScore = 0;
  for (const [node, raw] of scores) {
    const text = textOf(node).trim().length;
    if (!text) continue;
    const density = Math.min(linkChars(node) / text, 1);
    // High link density = table of contents / article list / footer. Multiply rather than subtract, so a block
    // made only of links goes to nearly 0 however big it is.
    let s = raw * (1 - density);
    s += nameHint(node) / 5;
    // <article> and <main> are the page author SAYING OUTRIGHT where the content is. Trusted, but only as
    // a bonus: many pages put <main> on the whole app shell.
    if (node.t === 'article') s *= 1.5;
    else if (node.t === 'main') s *= 1.25;
    // body is only a safety net when nothing else is left; do not let it win by collecting everything.
    if (node.t === 'body') s *= 0.5;
    if (s > bestScore) { bestScore = s; best = node; }
  }
  return best || root;
}

// ---------------------------------------------------------------------------
// Tree -> Markdown
// ---------------------------------------------------------------------------

// Threshold for the safety net in mdFromPage(): below this, pickMain is considered to have guessed wrong.
export const MIN_MAIN_SHARE = 0.25;

const HEADINGS = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const BLOCKS = new Set([
  'p', 'div', 'section', 'article', 'main', 'ul', 'ol', 'li', 'pre', 'blockquote', 'table',
  'tr', 'figure', 'figcaption', 'dl', 'dt', 'dd', 'hr', 'details', 'summary', 'body',
  ...Object.keys(HEADINGS),
]);

// Characters at the start of a line that Markdown reads as structure. Escape only at the START of a line: escaping everywhere makes
// the text full of \ and harder for the model to read, while the real risk is only a line starting with "#" or "-".
const escapeLineStart = (s) => s.replace(/^(\s*)([#>\-+*]|\d+[.)])(\s)/gm, '$1\\$2$3');
// The backslash is escaped too: left alone, a page's own "\*" would turn into "\\*" and cancel the escape after it.
const inlineEscape = (s) => s.replace(/([\\*_`[\]])/g, '\\$1');

const collapse = (s) => s.replace(/[ \t]+/g, ' ');

/** Joins the child pieces, keeping exactly one space at the seams. */
const joinInline = (parts) => collapse(parts.join('')).replace(/ +([.,;:!?)])/g, '$1');

function renderInline(node, ctx) {
  if (typeof node === 'string') return inlineEscape(node);
  if (!isEl(node)) return '';
  const { t, a = {} } = node;
  const inner = () => joinInline(kidsOf(node).map((k) => renderInline(k, ctx)));
  switch (t) {
    case 'br': return '\n';
    case 'wbr': return '';
    case 'strong': case 'b': {
      const s = inner().trim();
      return s ? `**${s}**` : '';
    }
    case 'em': case 'i': case 'dfn': {
      const s = inner().trim();
      return s ? `*${s}*` : '';
    }
    case 'del': case 's': case 'strike': {
      const s = inner().trim();
      return s ? `~~${s}~~` : '';
    }
    case 'code': case 'kbd': case 'samp': case 'tt': {
      // Inside <pre>, <code> is only a wrapper, so no more backticks.
      if (ctx.pre) return kidsOf(node).map((k) => renderInline(k, ctx)).join('');
      const s = textOf(node).trim();
      if (!s) return '';
      // A string that already contains backticks must be fenced with more backticks.
      const fence = '`'.repeat(Math.max(...[1, ...(s.match(/`+/g) || []).map((m) => m.length + 1)]));
      return `${fence}${s}${fence}`;
    }
    case 'img': {
      const alt = (a.alt || '').trim();
      // An image without alt says nothing — dropped entirely, rather than scattering "![](…)" through the article.
      if (!alt) return '';
      // src follows the same `links` flag, since it is also just a URL. This is a much bigger cost than text links:
      // news CDN image URLs are ~120 characters long, full of crop parameters, and a front page has a hundred
      // thumbnails. Measured on the VnExpress front page: dropping them takes 14234 characters down to 11204.
      // The "![alt]" form is Markdown's shortcut reference-style image and still makes clear "this is an image".
      if (!ctx.links || !a.src) return `![${inlineEscape(alt)}]`;
      return `![${inlineEscape(alt)}](${a.src})`;
    }
    case 'a': {
      const s = inner().trim();
      if (!s) return '';
      if (!a.href || !ctx.links) return s;
      // An anchor link within the page itself (#section) leads the model nowhere and only costs tokens.
      if (a.href.startsWith(`${ctx.url.split('#')[0]}#`) || a.href.startsWith('#')) return s;
      return `[${s}](${a.href})`;
    }
    default:
      return inner();
  }
}

/** One line of text of a block: inline already merged, surplus whitespace trimmed at both ends. */
const lineOf = (node, ctx) => joinInline(kidsOf(node).map((k) => renderInline(k, ctx))).trim();

function renderTable(node, ctx) {
  const rows = [];
  const collect = (n) => {
    if (!isEl(n)) return;
    if (n.t === 'tr') {
      rows.push(kidsOf(n).filter((k) => tagOf(k) === 'th' || tagOf(k) === 'td'));
      return;
    }
    for (const k of kidsOf(n)) collect(k);
  };
  collect(node);
  if (!rows.length) return '';
  const hasHeader = rows[0].every((c) => tagOf(c) === 'th');
  // A layout table rather than a data table: no header cells and only one row.
  // Rendering it as a Markdown table only produces a meaningless "| --- |" row and traps the content
  // in a cell. Wikipedia uses this pattern for the warning box at the top of an article.
  if (!hasHeader && rows.length === 1) {
    return rows[0].map((c) => renderBlocks(c, ctx)).filter(Boolean).join('\n\n');
  }
  // A cell with a line break would break the Markdown table, so it is replaced with <br>.
  const cell = (c) => lineOf(c, ctx).replace(/\n+/g, '<br>').replace(/\|/g, '\\|') || ' ';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r) => { const out = r.map(cell); while (out.length < width) out.push(' '); return out; };
  const head = hasHeader ? pad(rows[0]) : new Array(width).fill(' ');
  const body = hasHeader ? rows.slice(1) : rows;
  const out = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`];
  for (const r of body) out.push(`| ${pad(r).join(' | ')} |`);
  return out.join('\n');
}

function renderList(node, ctx, depth) {
  const ordered = node.t === 'ol';
  let i = Number(node.a?.start) || 1;
  const out = [];
  for (const kid of kidsOf(node)) {
    if (tagOf(kid) !== 'li') continue;
    const marker = ordered ? `${i++}. ` : '- ';
    const body = renderBlocks(kid, ctx, depth + 1).trim();
    if (!body) continue;
    // Indent the following lines to match the marker width, otherwise the second paragraph in a
    // list item would jump out of the list.
    const pad = ' '.repeat(marker.length);
    const [first, ...rest] = body.split('\n');
    out.push(marker + first + rest.map((l) => (l ? `\n${pad}${l}` : '\n')).join(''));
  }
  return out.join('\n');
}

/** Substrings of a block, each child block separated by a blank line. */
function renderBlocks(node, ctx, depth = 0) {
  const parts = [];
  let inline = [];
  const flushInline = () => {
    const s = joinInline(inline).trim();
    inline = [];
    if (s) parts.push(escapeLineStart(s));
  };
  for (const kid of kidsOf(node)) {
    if (isEl(kid) && BLOCKS.has(kid.t)) {
      flushInline();
      const s = renderBlock(kid, ctx, depth);
      if (s) parts.push(s);
    } else {
      inline.push(renderInline(kid, ctx));
    }
  }
  flushInline();
  return parts.join('\n\n');
}

function renderBlock(node, ctx, depth = 0) {
  const { t, a = {} } = node;
  if (HEADINGS[t]) {
    const s = lineOf(node, ctx).replace(/\n+/g, ' ');
    return s ? `${'#'.repeat(HEADINGS[t])} ${s}` : '';
  }
  switch (t) {
    case 'hr': return '---';
    case 'pre': {
      const body = kidsOf(node).map((k) => renderInline(k, { ...ctx, pre: true })).join('')
        .replace(/\\([\\*_`[\]])/g, '$1');
      const code = body.replace(/^\n+|\s+$/g, '');
      if (!code) return '';
      // Fence longer than any ``` run already inside the code, otherwise the block would end halfway.
      const fence = '`'.repeat(Math.max(3, ...(code.match(/`{3,}/g) || []).map((m) => m.length + 1)));
      // class="language-js" is the only place where the page states the language of the code block.
      const lang = (`${a.cls || ''}`.match(/(?:language|lang|highlight)[-_]([a-z0-9+#]+)/i) || [])[1] || '';
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case 'blockquote': {
      const body = renderBlocks(node, ctx, depth).trim();
      return body ? body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : '';
    }
    case 'ul': case 'ol': return renderList(node, ctx, depth);
    case 'table': return renderTable(node, ctx);
    case 'li': case 'dd': case 'dt': case 'figcaption': case 'summary':
      return renderBlocks(node, ctx, depth);
    default:
      return renderBlocks(node, ctx, depth);
  }
}

/** Final cleanup: no more than one blank line in a row, no trailing whitespace. */
const tidy = (s) => s
  .replace(/[ \t]+$/gm, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/**
 * Converts the result of PAGE_EXTRACT into Markdown.
 *
 * `full: true` skips the main-content selection step and takes the whole page (script/style and chrome tags
 * already dropped). Use it when the page is not an article — dashboard, search results, list —
 * because there "main content" does not exist and scoring only loses the part the model needs.
 *
 * `links: false` (the default) keeps link text but drops the URL. This is the biggest saving and
 * also the most arguable choice, so here are the measurements: URLs are 28% of the output on Wikipedia, 32%
 * on the Node docs, and 51–59% on the VnExpress front page and Hacker News. For comprehension a URL is
 * nearly useless, and to click somewhere there is already outis_snapshot with [ref=…]. When the URLs THEMSELVES
 * are needed — collecting a list of articles to visit next — turn on links: true.
 */
export function mdFromPage({ url = '', title = '', tree }, { full = false, links = false } = {}) {
  if (!tree) return '';
  const whole = stripChrome(tree) ?? tree;
  let body = whole;
  if (!full) {
    const main = pickMain(whole);
    const wholeLen = textOf(whole).trim().length;
    const mainLen = textOf(main).trim().length;
    // Safety net. pickMain assumes the page is ONE article; for a front page, a search results page
    // or a dashboard that assumption is wrong and it latches onto an arbitrary child block. Measured
    // on the VnExpress front page: it picked a single news tile, 371 characters out of 30075 — i.e.
    // it threw away 99% of what the model needs to read. When the selected part is too small relative to the whole page it is treated as
    // a wrong guess and the whole page is returned; stripChrome has already dropped the chrome anyway.
    if (wholeLen === 0 || mainLen >= wholeLen * MIN_MAIN_SHARE) body = main;
  }
  const md = tidy(renderBlocks(body, { url, links, pre: false }));
  // The page title is not inside <body> so it does not go through the tree; add it unless the article already opens with
  // a heading equal to it.
  const head = title.trim();
  if (head && !md.startsWith('# ') ) return `# ${head}\n\n${md}`;
  return md;
}

/**
 * Cuts to a window and says clearly how to get the rest. The old snapshot only wrote "N more lines not shown",
 * leaving the model no way to read on — which is exactly where it lost content. Here offset is a
 * real tool parameter, so the model can read everything.
 */
export function windowOf(md, { offset = 0, maxChars = 20000 } = {}) {
  const total = md.length;
  const start = Math.max(0, Math.min(offset, total));
  if (start >= total) {
    return { text: '', header: `(offset ${start} is outside the content, which is ${total} characters long)` };
  }
  let end = Math.min(start + maxChars, total);
  if (end < total) {
    // Cut at the nearest line boundary so a sentence or a code block is not split in the middle.
    const nl = md.lastIndexOf('\n', end);
    if (nl > start + maxChars * 0.5) end = nl;
  }
  const text = md.slice(start, end);
  const more = total - end;
  const header = more > 0
    ? `[${start}–${end} / ${total} characters. ${more} characters remain: call outis_read_page again with offset=${end}]`
    : (start > 0 ? `[${start}–${end} / ${total} characters. End.]` : '');
  return { text, header };
}
