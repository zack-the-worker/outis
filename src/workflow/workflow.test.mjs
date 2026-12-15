// Tests for workflow.mjs: element location, parameters, storage, replay.
// No browser needed - Browser is replaced by a fake that records the calls.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WorkflowError,
  candidates,
  createStore,
  describeTarget,
  findTarget,
  paramsOf,
  runWorkflow,
  substitute,
  validate,
} from './workflow.mjs';

// Fake AX tree, in exactly the shape CDP returns.
const node = (ref, role, name, extra = {}) => ({
  nodeId: String(ref),
  backendDOMNodeId: ref,
  role: { value: role },
  name: { value: name },
  ...extra,
});
// The order in the ARRAY is deliberately different from the order in the TREE: candidates must follow the tree,
// because that is the order the snapshot shows and also the order people count nth in.
const TREE = [
  { ...node(0, 'RootWebArea', 'Page'), childIds: ['11', '12', '13', '14', '15', '16', '17'] },
  node(14, 'link', 'Article 1'),
  node(11, 'textbox', 'Search'),
  node(12, 'button', 'Post'),
  node(13, 'link', 'Article 1'),
  node(15, 'link', 'Article 2'),
  node(16, 'StaticText', 'plain text'),
  node(17, 'button', 'Hidden', { ignored: true }),
];

// --- locating ---------------------------------------------------------------

test('candidates follow the tree and skip meaningless nodes', () => {
  const refs = candidates(TREE).map((c) => c.ref);
  assert.deepEqual(refs, [11, 12, 13, 14, 15], 'by childIds, not by array order');
});

test('candidates do not drop orphan nodes outside the tree', () => {
  const orphan = [...TREE, node(99, 'button', 'Orphan')];
  assert.ok(candidates(orphan).some((c) => c.ref === 99));
});

test('candidates do not loop forever when childIds cycle back', () => {
  const loop = [
    { ...node(1, 'RootWebArea', 'x'), childIds: ['2'] },
    { ...node(2, 'button', 'A'), childIds: ['1'] },
  ];
  assert.deepEqual(candidates(loop).map((c) => c.ref), [2]);
});

test('describeTarget turns a ref into role + name; duplicate names get an nth', () => {
  assert.deepEqual(describeTarget(TREE, 12), { role: 'button', name: 'Post' });
  assert.deepEqual(describeTarget(TREE, 13), { role: 'link', name: 'Article 1' }, 'the first one needs no nth');
  assert.deepEqual(describeTarget(TREE, 14), { role: 'link', name: 'Article 1', nth: 1 });
  assert.equal(describeTarget(TREE, 999), null);
});

test('findTarget finds the element again even when every ref has changed', () => {
  // Page reloaded: same content, completely different refs.
  const reloaded = TREE.map((n) => (n.backendDOMNodeId ? { ...n, backendDOMNodeId: n.backendDOMNodeId + 500 } : n));
  assert.equal(findTarget(reloaded, { role: 'button', name: 'Post' }).ref, 512);
  assert.equal(findTarget(reloaded, { role: 'link', name: 'Article 1', nth: 1 }).ref, 514);
});

test('findTarget relaxes step by step: case-insensitive, then containment', () => {
  assert.equal(findTarget(TREE, { role: 'button', name: 'post' }).ref, 12);
  assert.equal(findTarget(TREE, { role: 'textbox', name: 'Sea' }).ref, 11);
});

test('findTarget does not match by role alone', () => {
  assert.equal(findTarget(TREE, { role: 'button', name: 'Delete account' }), null);
  assert.equal(findTarget(TREE, { role: 'checkbox', name: 'Post' }), null);
});

test('findTarget: names shorter than 3 characters are not used for fuzzy matching', () => {
  // "Po" is inside "Post" but too short to trust.
  assert.equal(findTarget(TREE, { role: 'button', name: 'Po' }), null);
});

// --- parameters -------------------------------------------------------------

test('substitute replaces parameters; a missing one throws instead of leaving {{...}}', () => {
  assert.equal(substitute('Hello {{name}}!', { name: 'An' }), 'Hello An!');
  assert.equal(substitute('{{ a }}-{{a}}', { a: 1 }), '1-1');
  assert.throws(() => substitute('Hello {{name}}', {}), WorkflowError);
});

test('paramsOf extracts parameter names from everywhere in a step', () => {
  const wf = { steps: [{ op: 'navigate', url: 'https://x/{{user}}' }, { op: 'type', target: {}, text: '{{post_body}}' }] };
  assert.deepEqual(paramsOf(wf).sort(), ['post_body', 'user']);
});

// --- shape ------------------------------------------------------------------

test('validate catches shape errors', () => {
  assert.throws(() => validate({ steps: [] }), /at least one step/);
  assert.throws(() => validate({ steps: [{ op: 'dance' }] }), /unknown op/);
  // click also accepts x/y now, so a bare click says which two ways it can be given.
  assert.throws(() => validate({ steps: [{ op: 'click' }] }), /needs "target", or "x" and "y"/);
  assert.throws(() => validate({ steps: [{ op: 'type', text: 'a' }] }), /missing "target"/);
  assert.throws(() => validate({ steps: [{ op: 'click', target: 'Post button' }] }), /must be \{ role/);
  assert.throws(() => validate({ steps: [{ op: 'navigate', url: 'file:///etc/passwd' }] }), /http\/https/);
  assert.throws(() => validate({ steps: [{ op: 'sleep', ms: 999999 }] }), /1\.\.60000/);
  // A URL with a parameter cannot have its scheme checked yet; substitute will handle it.
  validate({ steps: [{ op: 'navigate', url: '{{page}}' }] });
});

// --- storage ----------------------------------------------------------------

let root, store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wf-'));
  store = createStore(root);
});

test('store writes, reads, lists, removes', () => {
  assert.deepEqual(store.list(), []);
  const saved = store.write('post-article', {
    description: 'Publish a post',
    steps: [{ op: 'navigate', url: 'https://x.test/{{account}}' }],
  });
  assert.deepEqual(saved.params, ['account']);
  assert.deepEqual(store.list(), ['post-article']);
  assert.equal(store.read('post-article').description, 'Publish a post');
  store.remove('post-article');
  assert.deepEqual(store.list(), []);
  assert.throws(() => store.read('post-article'), /No workflow/);
  rmSync(root, { recursive: true, force: true });
});

test('store rejects names disguised as paths', () => {
  for (const bad of ['../secret', 'a/b', '.hidden', '', 'x'.repeat(100)]) {
    assert.throws(() => store.read(bad), WorkflowError, `must reject "${bad}"`);
  }
  rmSync(root, { recursive: true, force: true });
});

test('store reports a corrupt file instead of throwing a raw JSON error', () => {
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(join(store.dir, 'broken.json'), '{ not json');
  assert.throws(() => store.read('broken'), /corrupt/);
  rmSync(root, { recursive: true, force: true });
});

// --- replay -----------------------------------------------------------------

function fakeBrowser(tree = TREE, { failOn = null } = {}) {
  const calls = [];
  // `tree` also accepts a function: a few tests need the tree to CHANGE between reads (waiting for an element to disappear,
  // a while loop stopping when the page changes) - a static tree cannot test those two cases.
  const currentTree = () => (typeof tree === 'function' ? tree() : tree);
  const record = (name) => async (...a) => {
    calls.push([name, ...a]);
    if (failOn === name) throw new Error(`${name} failed`);
  };
  return {
    calls,
    async axNodes() {
      return currentTree();
    },
    back: record('back'),
    forward: record('forward'),
    reload: record('reload'),
    newTab: record('newTab'),
    selectTab: record('selectTab'),
    closeTab: record('closeTab'),
    hover: record('hover'),
    focus: record('focus'),
    selectOption: record('selectOption'),
    setChecked: record('setChecked'),
    upload: record('upload'),
    dragAndDrop: record('dragAndDrop'),
    scroll: record('scroll'),
    scrollIntoView: record('scrollIntoView'),
    async screenshot(opts) {
      calls.push(['screenshot', opts]);
      return { data: Buffer.from('fake-image').toString('base64'), mimeType: 'image/jpeg', width: 10, height: 10 };
    },
    async evaluate(code, opts) {
      calls.push(['evaluate', code, opts]);
      return `ran:${code}`;
    },
    async attrOf(ref, name) {
      calls.push(['attrOf', ref, name]);
      return `${name}-of-${ref}`;
    },
    async pageInfo() {
      return { url: 'https://x.test/home', title: 'Home' };
    },
    async snapshot() {
      return 'Page title: Home\n- button "Post" [ref=12]';
    },
    async navigate(url) {
      calls.push(['navigate', url]);
      if (failOn === 'navigate') throw new Error('network failure');
    },
    async click(ref) {
      calls.push(['click', ref]);
    },
    async type(ref, text, opts) {
      calls.push(['type', ref, text, opts]);
    },
    async key(name) {
      calls.push(['key', name]);
    },
  };
}

test('replay: substitutes parameters, finds elements by description, calls in the right order', async () => {
  const b = fakeBrowser();
  const wf = {
    steps: [
      { op: 'navigate', url: 'https://x.test/{{account}}' },
      { op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{post_body}}', clear: true },
      { op: 'click', target: { role: 'button', name: 'Post' } },
      { op: 'extract', as: 'link', what: 'url' },
      { op: 'extract', as: 'title', target: { role: 'link', name: 'Article 2' } },
    ],
  };
  const r = await runWorkflow(b, wf, { params: { account: 'an', post_body: 'hello' } });
  assert.equal(r.ok, true);
  assert.deepEqual(b.calls, [
    ['navigate', 'https://x.test/an'],
    ['type', 11, 'hello', { clear: true, submit: false }],
    ['click', 12],
  ]);
  assert.deepEqual(r.extracted, { link: 'https://x.test/home', title: 'Article 2' });
  assert.equal(r.log.length, 5);
});

test('replay: stops at the exact step when an element is not found, with a snapshot for the model to fix it', async () => {
  const b = fakeBrowser();
  const wf = {
    steps: [
      { op: 'click', target: { role: 'button', name: 'Post' } },
      { op: 'click', target: { role: 'button', name: 'Missing button' }, timeoutMs: 1 },
      { op: 'click', target: { role: 'link', name: 'Article 2' } },
    ],
  };
  const r = await runWorkflow(b, wf);
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 2);
  assert.match(r.error, /Could not find button "Missing button"/);
  assert.ok(r.snapshot.includes('Post'), 'must include a snapshot');
  assert.deepEqual(b.calls, [['click', 12]], 'the step after the failed one must not run');
});

test('replay: a missing parameter stops immediately, without sending {{...}} to the page', async () => {
  const b = fakeBrowser();
  const wf = { steps: [{ op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{not_yet}}' }] };
  const r = await runWorkflow(b, wf, { params: {} });
  assert.equal(r.ok, false);
  assert.match(r.error, /Missing parameter "not_yet"/);
  assert.deepEqual(b.calls, []);
});

test('replay: keeps data extracted before the failure', async () => {
  const b = fakeBrowser();
  const wf = {
    steps: [
      { op: 'extract', as: 'title', what: 'title' },
      { op: 'click', target: { role: 'button', name: 'Nonexistent' }, timeoutMs: 1 },
    ],
  };
  const r = await runWorkflow(b, wf);
  assert.deepEqual([r.ok, r.extracted], [false, { title: 'Home' }]);
});

test('replay: waitForText searches the snapshot', async () => {
  const b = fakeBrowser();
  assert.equal((await runWorkflow(b, { steps: [{ op: 'waitForText', text: 'post' }] })).ok, true);
  const miss = await runWorkflow(b, { steps: [{ op: 'waitForText', text: 'no such text', timeoutMs: 1 }] });
  assert.deepEqual([miss.ok, miss.failedAt], [false, 1]);
});

// --- reading text of non-interactive elements --------------------------------
//
// A snapshot only tags [ref=N] on things that are clickable or focusable, so prices, order
// totals and post bodies - exactly what scraping needs - have no ref to point at, and their
// accessible name is empty. Seen for real while running a 15-step workflow on Chrome: the
// line "Total: 1,290,000 VND" was visible in the snapshot but could not be read.

// Paragraph: empty name, the text lives in StaticText children (exactly the shape CDP returns).
const FRAGMENTS = [
  { ...node(0, 'RootWebArea', 'Cart'), childIds: ['1', '2', '3', '4'] },
  { ...node(1, 'paragraph', ''), childIds: ['11'] },
  node(11, 'StaticText', 'Price: 1,290,000 VND'),
  { ...node(2, 'paragraph', ''), childIds: ['21'] },
  node(21, 'StaticText', 'Total: 1,290,000 VND'),
  { ...node(3, 'paragraph', ''), childIds: ['31', '32'] }, // text split into several StaticText nodes
  node(31, 'StaticText', 'Order code:'),
  node(32, 'StaticText', 'ORD-1396'),
  node(4, 'button', 'Checkout'),
];

test('candidates carry their inner text, joined from several StaticText nodes', () => {
  const c = candidates(FRAGMENTS);
  assert.equal(c.find((x) => x.ref === 2).text, 'Total: 1,290,000 VND');
  assert.equal(c.find((x) => x.ref === 3).text, 'Order code: ORD-1396', 'loose pieces are joined');
  assert.equal(c.find((x) => x.ref === 2).name, '', 'name stays empty, nothing is invented');
});

test('candidates: text does not leak from one node to another', () => {
  const c = candidates(FRAGMENTS);
  assert.equal(c.find((x) => x.ref === 1).text, 'Price: 1,290,000 VND');
  assert.equal(c.find((x) => x.ref === 4).text, '', 'a button with no StaticText child has empty text');
});

test('findTarget matches by text when the element has no name', () => {
  const hit = findTarget(FRAGMENTS, { role: 'paragraph', text: 'Total' });
  assert.equal(hit.ref, 2, 'loose match: containment');
  assert.equal(findTarget(FRAGMENTS, { role: 'paragraph', text: 'Price: 1,290,000 VND' }).ref, 1, 'exact match on the whole string');
});

test('findTarget: text and name are two separate paths, not mixed', () => {
  // "Checkout" is the NAME of the button, not the text of any paragraph.
  assert.equal(findTarget(FRAGMENTS, { role: 'paragraph', text: 'Checkout' }), null);
  assert.equal(findTarget(FRAGMENTS, { role: 'button', name: 'Checkout' }).ref, 4);
});

test('extract reads the text of a paragraph; buttons are still read by name as before', async () => {
  const b = fakeBrowser(FRAGMENTS);
  const r = await runWorkflow(b, {
    steps: [
      { op: 'extract', target: { role: 'paragraph', text: 'Total' }, what: 'text', as: 'total' },
      { op: 'extract', target: { role: 'paragraph', text: 'Order code' }, what: 'text', as: 'code' },
      { op: 'extract', target: { role: 'button', name: 'Checkout' }, what: 'text', as: 'button_label' },
    ],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.extracted, {
    total: 'Total: 1,290,000 VND',
    code: 'Order code: ORD-1396',
    button_label: 'Checkout', // when a name exists, use the name - the old behaviour is unchanged
  });
});

test('validate: target.text must be a string', () => {
  const wf = (target) => ({ steps: [{ op: 'click', target }] });
  assert.throws(() => validate(wf({ role: 'paragraph', text: 42 })), WorkflowError);
  assert.doesNotThrow(() => validate(wf({ role: 'paragraph', text: 'ok' })));
});

// --- ambiguous fuzzy match: stop instead of guessing ------------------------
//
// Seen for real on Chrome: the workflow recorded an "Add to cart" button, the site changed to
// "Cancel add to cart" + "Confirm add to cart". The containment step silently clicked the first
// one in DOM order - the Cancel button - and reported success.

const TWINS = [
  { ...node(0, 'RootWebArea', 'Details'), childIds: ['1', '2'] },
  node(1, 'button', 'Cancel add to cart'),
  node(2, 'button', 'Confirm add to cart'),
];

test('findTarget: a fuzzy match with several different names throws instead of clicking blindly', () => {
  assert.throws(
    () => findTarget(TWINS, { role: 'button', name: 'Add to cart' }),
    (e) => e instanceof WorkflowError && /fuzzy-matches 2 button/.test(e.message) && /Cancel add to cart/.test(e.message),
  );
});

test('findTarget: a fuzzy match with exactly one hit is still accepted', () => {
  const single = TWINS.filter((n) => n.backendDOMNodeId !== 1);
  single[0] = { ...single[0], childIds: ['2'] };
  assert.equal(findTarget(single, { role: 'button', name: 'Add to cart' }).ref, 2);
});

test('findTarget: duplicate names with a shorter list still pick the first', () => {
  // The two exact-match steps are not tightened: every hit has ONE name, so whichever we take is the same.
  assert.equal(findTarget(TREE, { role: 'link', name: 'Article 1', nth: 7 }).ref, 13);
});

test('replay: an ambiguous fuzzy match stops at the exact step, with a snapshot for the model to fix it', async () => {
  const b = fakeBrowser(TWINS);
  const r = await runWorkflow(b, {
    steps: [
      { op: 'navigate', url: 'https://x.test/item' },
      { op: 'click', target: { role: 'button', name: 'Add to cart' } },
    ],
  });
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 2);
  assert.match(r.error, /fuzzy-matches/);
  assert.ok(r.snapshot, 'must include a snapshot');
  assert.deepEqual(b.calls, [['navigate', 'https://x.test/item']], 'nothing must be clicked');
});

// --- hard cap for a single step ---------------------------------------------
//
// Measured on Chrome 158: a page that opens alert() freezes the renderer, CDP commands never
// answer, and the whole workflow hangs forever - no error, no log. For a tool that runs
// unattended it also holds the profile and its Chrome.

test('a step that hangs forever is cut off, reporting the right reason instead of waiting forever', async () => {
  const b = fakeBrowser();
  b.click = () => new Promise(() => {}); // never answers, like when alert() blocks
  const t0 = Date.now();
  const r = await runWorkflow(
    b,
    { steps: [{ op: 'click', target: { role: 'button', name: 'Post' } }] },
    { stepCapMs: 300, defaultTimeoutMs: 100 },
  );
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 1);
  assert.match(r.error, /did not respond after/);
  assert.match(r.error, /alert\/confirm/, 'must hint at the most common cause');
  assert.ok(Date.now() - t0 < 60000, 'must stop instead of waiting forever');
});

test('the cap adds to the step timeout and does not cut off a long wait', async () => {
  // Cap = timeoutMs + stepCapMs. A step declaring a 5 second wait gets a 5.01 second cap,
  // not 10ms - otherwise every long waitFor step would die for nothing.
  const b = fakeBrowser();
  const r = await runWorkflow(
    b,
    { steps: [{ op: 'waitFor', target: { role: 'button', name: 'Post' }, timeoutMs: 5000 }] },
    { stepCapMs: 10 },
  );
  assert.equal(r.ok, true, 'the element is already there so it finishes at once, not cut off by the 10ms cap');
});

test('the error path has a cap too: a hanging snapshot still returns a result', async () => {
  // Measured: alert() made the click step get cut off by the cap on time, then the snapshot line
  // in the catch block hung forever - the error had been caught yet nobody received it.
  const b = fakeBrowser();
  b.click = () => new Promise(() => {});
  b.snapshot = () => new Promise(() => {});
  const t0 = Date.now();
  const r = await runWorkflow(
    b,
    { steps: [{ op: 'click', target: { role: 'button', name: 'Post' } }] },
    { stepCapMs: 200, defaultTimeoutMs: 100 },
  );
  assert.equal(r.ok, false);
  assert.equal(r.snapshot, null, 'if the snapshot cannot be taken, use null, do not hang');
  assert.ok(Date.now() - t0 < 20000, `must return early, actually took ${Date.now() - t0}ms`);
});

test('sleep: mouse drift runs in parallel, does not lengthen the step and does not require Browser to have drift', async () => {
  const b = fakeBrowser();
  let drifts = 0;
  b.drift = async () => { drifts += 1; };
  const t0 = Date.now();
  const r = await runWorkflow(b, { steps: [{ op: 'sleep', ms: 2000 }] });
  assert.equal(r.ok, true);
  assert.equal(drifts, 1);
  assert.ok(Date.now() - t0 < 3500, 'in parallel, not sequential');

  // A short wait does not drift: a drift would take longer than the wait itself.
  const b2 = fakeBrowser();
  let it = 0;
  b2.drift = async () => { it += 1; };
  await runWorkflow(b2, { steps: [{ op: 'sleep', ms: 100 }] });
  assert.equal(it, 0);

  // An old fake Browser (without drift) still works.
  const b3 = fakeBrowser();
  assert.equal((await runWorkflow(b3, { steps: [{ op: 'sleep', ms: 2000 }] })).ok, true);
});

// --- parameters inside target, and reusing extracted values -----------------
//
// Two bugs seen for real: (1) `substitute` only ran on url/text/name/as of a step, so
// `target.name: '{{post_title}}'` was never replaced, yet `paramsOf` scans deeply and still
// demanded that parameter - passed in full, the workflow still looked for the literal string "{{post_title}}" and missed;
// (2) a value extracted in an earlier step had no way to be used in a later step.

const PAGE_TREE = [
  { ...node(0, 'RootWebArea', 'Page'), childIds: ['1', '2'] },
  node(1, 'link', 'Real article'),
  node(2, 'textbox', 'Box'),
];

test('you can parameterise "which one to click", not only "what to type"', async () => {
  const b = fakeBrowser(PAGE_TREE);
  const wf = { steps: [{ op: 'click', target: { role: 'link', name: '{{post_title}}' } }] };
  assert.deepEqual(paramsOf(wf), ['post_title']);
  const r = await runWorkflow(b, wf, { params: { post_title: 'Real article' } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['click', 1]]);
});

test('substituting parameters must not modify the original recording: re-running with other parameters still works', async () => {
  const wf = { steps: [{ op: 'click', target: { role: 'link', name: '{{name}}' } }] };
  await runWorkflow(fakeBrowser(PAGE_TREE), wf, { params: { name: 'Real article' } });
  assert.equal(wf.steps[0].target.name, '{{name}}', 'the recording must keep {{name}} intact');
  const r2 = await runWorkflow(fakeBrowser(PAGE_TREE), wf, { params: { name: 'Real article' } });
  assert.equal(r2.ok, true, r2.error);
});

test('an extracted value is reused in a later step via {{out.x}}', async () => {
  const b = fakeBrowser(PAGE_TREE);
  const wf = {
    steps: [
      { op: 'extract', what: 'title', as: 'title' },
      { op: 'type', target: { role: 'textbox', name: 'Box' }, text: 'read: {{out.title}}' },
      { op: 'navigate', url: 'https://x.test/{{out.title}}' },
    ],
  };
  // The caller does NOT have to pass title: the workflow extracts it itself.
  assert.deepEqual(paramsOf(wf), []);
  const r = await runWorkflow(b, wf, {});
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [
    ['type', 2, 'read: Home', { clear: false, submit: false }],
    ['navigate', 'https://x.test/Home'],
  ]);
});

test('out.* and caller parameters are two separate branches and do not overwrite each other', async () => {
  const b = fakeBrowser(PAGE_TREE);
  const wf = {
    steps: [
      { op: 'extract', what: 'title', as: 'name' },
      { op: 'type', target: { role: 'textbox', name: 'Box' }, text: '{{name}} | {{out.name}}' },
    ],
  };
  assert.deepEqual(paramsOf(wf), ['name'], 'only demands what the caller passes');
  const r = await runWorkflow(b, wf, { params: { name: 'from caller' } });
  assert.equal(r.ok, true, r.error);
  assert.equal(b.calls[0][2], 'from caller | Home');
});

test('using {{out.x}} before x exists: caught at validate time, not halfway through a run', () => {
  assert.throws(
    () =>
      validate({
        steps: [
          { op: 'click', target: { role: 'link', name: '{{out.not_yet}}' } },
          { op: 'extract', what: 'title', as: 'not_yet' },
        ],
      }),
    (e) => e instanceof WorkflowError && /no earlier step produces/.test(e.message),
  );
  // In the right order it passes.
  assert.doesNotThrow(() =>
    validate({
      steps: [
        { op: 'extract', what: 'title', as: 'already_set' },
        { op: 'click', target: { role: 'link', name: '{{out.already_set}}' } },
      ],
    }),
  );
});

test('a missing {{out.x}} reports the real cause, not "missing parameter"', () => {
  // The error must point at the missing extract step; saying "missing parameter out.not_yet" would
  // send the reader looking for a parameter that never exists.
  assert.throws(
    () => substitute('https://x.test/{{out.not_yet}}', { name: 'A' }),
    (e) => e instanceof WorkflowError && /a data-extraction step with as: "not_yet"/.test(e.message),
  );
  assert.throws(() => substitute('{{absent}}', {}), /Missing parameter "absent"/);
});

test('nth coming from {{param}} is a string and must be coerced to a number rather than relying on implicit coercion', async () => {
  const b = fakeBrowser();
  const wf = { steps: [{ op: 'click', target: { role: 'link', name: 'Article 1', nth: '{{item_index}}' } }] };
  assert.equal((await runWorkflow(b, wf, { params: { item_index: 1 } })).ok, true);
  assert.deepEqual(b.calls, [['click', 14]], 'nth=1 is the second link "Article 1" in tree order');
});

// --- control flow -----------------------------------------------------------
//
// Why it must exist: a flat workflow can only replay exactly one script. Real jobs always
// branch ("already logged in?") and loop ("post 20 items from a CSV file"). Without this group of ops,
// every branch would have to call the LLM - losing exactly the benefit workflows exist to provide.

test('if: runs the right branch, skips the wrong one', async () => {
  const b = fakeBrowser();
  const wf = {
    steps: [
      {
        op: 'if',
        cond: { left: '{{mode}}', is: 'equals', right: 'fast' },
        steps: [{ op: 'key', name: 'Enter' }],
        else: [{ op: 'key', name: 'Escape' }],
      },
    ],
  };
  const r1 = await runWorkflow(b, wf, { params: { mode: 'fast' } });
  assert.equal(r1.ok, true, r1.error);
  assert.deepEqual(b.calls, [['key', 'Enter']]);

  const b2 = fakeBrowser();
  await runWorkflow(b2, wf, { params: { mode: 'cham' } });
  assert.deepEqual(b2.calls, [['key', 'Escape']]);
});

test('if without else: a false condition skips the whole block without failing', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'if', cond: { left: 'a', is: 'equals', right: 'b' }, steps: [{ op: 'key', name: 'Enter' }] },
      { op: 'key', name: 'Tab' },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'Tab']]);
});

test('if with exists: asks the page, not a variable', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      {
        op: 'if',
        cond: { exists: { role: 'button', name: 'Post' } },
        steps: [{ op: 'click', target: { role: 'button', name: 'Post' } }],
        else: [{ op: 'key', name: 'Escape' }],
      },
      {
        op: 'if',
        cond: { missing: { role: 'button', name: 'No such button' } },
        steps: [{ op: 'key', name: 'Tab' }],
      },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['click', 12], ['key', 'Tab']]);
});

test('compound conditions: not / all / any', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      {
        op: 'if',
        cond: {
          all: [
            { left: 'hello', is: 'contains', right: 'HELLO' },
            { not: { left: '', is: 'notEmpty' } },
            { any: [{ left: '3', is: 'gt', right: '10' }, { left: '3', is: 'lt', right: '10' }] },
          ],
        },
        steps: [{ op: 'key', name: 'Enter' }],
        else: [{ op: 'key', name: 'Escape' }],
      },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'Enter']]);
});

test('loop: runs the right number of iterations, the loop variable is usable in the body', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'loop', times: 3, as: 'i', steps: [{ op: 'key', name: 'k{{out.i}}' }] },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'k0'], ['key', 'k1'], ['key', 'k2']]);
});

test('forEach walks every data row and can read a column by path', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'set', as: 'rows', value: [{ name: 'An', age: 7 }, { name: 'Bob', age: 8 }] },
      {
        op: 'forEach',
        list: '{{out.rows}}',
        as: 'd',
        indexAs: 'i',
        steps: [{ op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{out.i}}:{{out.d.name}}' }],
      },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls.map((c) => c[2]), ['0:An', '1:Bob']);
});

test('forEach with an empty array: runs no iteration and is not an error', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'set', as: 'empty', value: [] },
      { op: 'forEach', list: '{{out.empty}}', as: 'd', steps: [{ op: 'key', name: 'Enter' }] },
      { op: 'key', name: 'Tab' },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'Tab']]);
});

test('break exits a loop from inside nested ifs', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      {
        op: 'loop',
        times: 10,
        as: 'i',
        steps: [
          { op: 'key', name: 'k{{out.i}}' },
          { op: 'if', cond: { left: '{{out.i}}', is: 'gte', right: '2' }, steps: [{ op: 'break' }] },
        ],
      },
      { op: 'key', name: 'done' },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'k0'], ['key', 'k1'], ['key', 'k2'], ['key', 'done']]);
});

test('continue skips the rest of the current iteration without leaving the loop', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      {
        op: 'loop',
        times: 3,
        as: 'i',
        steps: [
          { op: 'if', cond: { left: '{{out.i}}', is: 'equals', right: '1' }, steps: [{ op: 'continue' }] },
          { op: 'key', name: 'k{{out.i}}' },
        ],
      },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [['key', 'k0'], ['key', 'k2']]);
});

test('while stops when the page changes, and has an iteration cap so it does not spin forever', async () => {
  // The tree drops the "Post" button after 3 reads: just like a processing button disappearing when done.
  let doc = 0;
  const b = fakeBrowser(() => {
    doc++;
    return doc > 6 ? TREE.filter((n) => n.backendDOMNodeId !== 12) : TREE;
  });
  const r = await runWorkflow(b, {
    steps: [
      {
        op: 'while',
        cond: { exists: { role: 'button', name: 'Post' } },
        maxLoops: 50,
        steps: [{ op: 'key', name: 'wait' }],
      },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.ok(b.calls.length >= 1 && b.calls.length < 50, `ran ${b.calls.length} iterations then stopped`);
});

test('a while whose condition never turns false must still stop at maxLoops', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [{ op: 'while', cond: { left: 'a', is: 'equals', right: 'a' }, maxLoops: 4, steps: [{ op: 'key', name: 'x' }] }],
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(b.calls.length, 4);
});

test('maxSteps stops nested loops from blowing up into too many steps', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(
    b,
    { steps: [{ op: 'loop', times: 100, steps: [{ op: 'loop', times: 100, steps: [{ op: 'key', name: 'x' }] }] }] },
    { maxSteps: 50 },
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /more than 50 steps/);
});

test('switch picks the matching case, else when none match', async () => {
  const wf = {
    steps: [
      {
        op: 'switch',
        on: '{{kind}}',
        cases: [
          { value: 'image', steps: [{ op: 'key', name: 'A' }] },
          { value: 'video', steps: [{ op: 'key', name: 'V' }] },
        ],
        else: [{ op: 'key', name: 'X' }],
      },
    ],
  };
  for (const [kind, key] of [['image', 'A'], ['video', 'V'], ['other', 'X']]) {
    const b = fakeBrowser();
    const r = await runWorkflow(b, wf, { params: { kind } });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(b.calls, [['key', key]], kind);
  }
});

test('an error inside a nested block points at the exact place via the step path', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'key', name: 'Enter' },
      {
        op: 'loop',
        times: 3,
        steps: [
          { op: 'key', name: 'Tab' },
          { op: 'click', target: { role: 'button', name: 'Does not exist' }, timeoutMs: 1 },
        ],
      },
    ],
  });
  assert.equal(r.ok, false);
  assert.equal(r.at, '2#1.2', 'iteration 1, step 2 in the loop body');
  assert.match(r.error, /Could not find button/);
});

// --- new ops ----------------------------------------------------------------

test('the navigation ops call the right browser functions', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'back' },
      { op: 'forward' },
      { op: 'reload' },
      { op: 'newTab', url: 'https://x.test/a' },
      { op: 'switchTab', index: 1 },
      { op: 'closeTab' },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls.map((c) => c[0]), ['back', 'forward', 'reload', 'newTab', 'navigate', 'selectTab', 'closeTab']);
  assert.equal(b.calls.find((c) => c[0] === 'selectTab')[1], 1, 'index coerced to a number');
});

test('hover/focus/select/check/upload/dragAndDrop resolve the target to a ref before calling', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'hover', target: { role: 'button', name: 'Post' } },
      { op: 'focus', target: { role: 'textbox', name: 'Search' } },
      { op: 'select', target: { role: 'button', name: 'Post' }, value: 'vn' },
      { op: 'check', target: { role: 'button', name: 'Post' }, checked: false },
      { op: 'upload', target: { role: 'textbox', name: 'Search' }, paths: '/tmp/a.png' },
      { op: 'dragAndDrop', from: { role: 'link', name: 'Article 1' }, to: { role: 'link', name: 'Article 2' } },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [
    ['hover', 12],
    ['focus', 11],
    ['selectOption', 12, { value: 'vn', label: undefined }],
    ['setChecked', 12, false],
    ['upload', 11, ['/tmp/a.png']],
    ['dragAndDrop', 13, 15],
  ]);
});

test('script and screenshot store results in variables that can be reused', async () => {
  const b = fakeBrowser();
  const shotDir = mkdtempSync(join(tmpdir(), 'sb-shot-'));
  const r = await runWorkflow(b, {
    steps: [
      { op: 'script', code: 'return 1+1', as: 'total' },
      { op: 'screenshot', path: 'a.jpg', as: 'image' },
      { op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{out.total}}' },
    ],
  }, { screenshotDir: shotDir });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.extracted.total, 'ran:return 1+1');
  assert.equal(r.extracted.image, join(shotDir, 'a.jpg'), 'stores the PATH, does not put the base64 image into the context');
  assert.equal(b.calls.find((c) => c[0] === 'type')[2], 'ran:return 1+1');
});

test('extract what:"attribute" reads an attribute, extractAll reads a whole list', async () => {
  const b = fakeBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'extract', what: 'attribute', name: 'href', target: { role: 'link', name: 'Article 1' }, as: 'link1' },
      { op: 'extractAll', target: { role: 'link', name: '' }, as: 'tat_ca' },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.extracted.link1, 'href-of-13');
  assert.deepEqual(r.extracted.tat_ca, ['Article 1', 'Article 1', 'Article 2']);
});

test('waitGone waits for an element to disappear, and reports an error if it stays', async () => {
  let doc = 0;
  const bOk = fakeBrowser(() => (++doc > 2 ? TREE.filter((n) => n.backendDOMNodeId !== 12) : TREE));
  const r1 = await runWorkflow(bOk, { steps: [{ op: 'waitGone', target: { role: 'button', name: 'Post' } }] });
  assert.equal(r1.ok, true, r1.error);

  const r2 = await runWorkflow(fakeBrowser(), {
    steps: [{ op: 'waitGone', target: { role: 'button', name: 'Post' }, timeoutMs: 1 }],
  });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /is still there/);
});

test('loadData and http need the data layer; report clearly when it is absent', async () => {
  const data = {
    async readTable(path) {
      return [{ name: 'An' }, { name: 'Bob' }];
    },
    async httpRequest({ url }) {
      return { status: 200, body: { data: { name: 'from API' } } };
    },
    getPath(root, path) {
      return path.split('.').reduce((v, k) => v?.[k], root);
    },
  };
  const b = fakeBrowser();
  const r = await runWorkflow(
    b,
    {
      steps: [
        { op: 'loadData', path: 'x.csv', as: 'table' },
        { op: 'http', url: 'https://x.test/api', path: 'data.name', as: 'name', statusAs: 'code' },
        { op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{out.table.0.name}}/{{out.name}}/{{out.code}}' },
      ],
    },
    { data },
  );
  assert.equal(r.ok, true, r.error);
  assert.equal(b.calls.find((c) => c[0] === 'type')[2], 'An/from API/200');

  const r2 = await runWorkflow(fakeBrowser(), { steps: [{ op: 'loadData', path: 'x.csv', as: 'b' }] });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /needs the data layer/);
});

// --- validate for the new ops -----------------------------------------------

test('validate catches break/continue outside a loop', () => {
  assert.throws(
    () => validate({ steps: [{ op: 'break' }] }),
    (e) => /only usable inside loop/.test(e.message),
  );
  assert.doesNotThrow(() => validate({ steps: [{ op: 'loop', times: 2, steps: [{ op: 'break' }] }] }));
  // Nested through an if still counts as inside a loop.
  assert.doesNotThrow(() =>
    validate({
      steps: [
        { op: 'loop', times: 2, steps: [{ op: 'if', cond: { left: 'a', is: 'equals', right: 'a' }, steps: [{ op: 'continue' }] }] },
      ],
    }),
  );
});

test('validate catches a badly written condition', () => {
  const bad = (cond) => () => validate({ steps: [{ op: 'if', cond, steps: [{ op: 'key', name: 'A' }] }] });
  assert.throws(bad({ left: 'a', is: 'same', right: 'b' }), /has no operator|needs "is"/);
  assert.throws(bad({ is: 'equals', right: 'b' }), /missing "left"/);
  assert.throws(bad({ exists: { name: 'missing role' } }), /must be \{ role/);
  assert.throws(bad({ all: [] }), /non-empty array/);
});

test('validate requires nested blocks to have steps, and counts nested steps toward the limit', () => {
  assert.throws(() => validate({ steps: [{ op: 'loop', times: 2, steps: [] }] }), /missing "steps"|at least one step/);
  const to = {
    steps: [{ op: 'loop', times: 2, steps: Array.from({ length: 600 }, () => ({ op: 'key', name: 'A' })) }],
  };
  assert.throws(() => validate(to), /too long/);
});

test('validate knows the names produced by loop/forEach/http and does not raise false errors', () => {
  assert.doesNotThrow(() =>
    validate({
      steps: [
        { op: 'set', as: 'items', value: [1, 2] },
        { op: 'forEach', list: '{{out.items}}', as: 'd', steps: [{ op: 'key', name: '{{out.d}}' }] },
      ],
    }),
  );
  assert.throws(
    () =>
      validate({
        steps: [{ op: 'forEach', list: [1], as: 'd', steps: [{ op: 'key', name: '{{out.unset}}' }] }],
      }),
    /no earlier step produces/,
  );
});

test('validate catches new ops missing a required key', () => {
  assert.throws(() => validate({ steps: [{ op: 'select', target: { role: 'combobox' } }] }), /needs "value" or "label"/);
  assert.throws(() => validate({ steps: [{ op: 'extract', what: 'attribute', target: { role: 'link' }, as: 'x' }] }), /needs "name"/);
  assert.throws(() => validate({ steps: [{ op: 'http', url: 'ftp://x', as: 'x' }] }), /http\/https/);
  assert.throws(() => validate({ steps: [{ op: 'upload', target: { role: 'textbox' }, paths: [] }] }), /path or an array of paths/);
});

test('screenshot rejects paths and only accepts a file name', async () => {
  const shotDir = mkdtempSync(join(tmpdir(), 'sb-shot-'));
  for (const bad of ['../escape.jpg', '/tmp/absolute.jpg', 'a/b.jpg']) {
    const r = await runWorkflow(
      fakeBrowser(),
      { steps: [{ op: 'screenshot', path: bad }] },
      { screenshotDir: shotDir },
    );
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /only accepts a file name/);
  }
  rmSync(shotDir, { recursive: true, force: true });
});

test('steps recorded by MCP must pass validate', () => {
  // These shapes are EXACTLY what mcp.mjs pushes into the Recorder. One field off and a
  // recorded workflow cannot be saved - by which point the user has already done the real work.
  const t = { role: 'button', name: 'Post' };
  const steps = [
    { op: 'navigate', url: 'https://x.test/' },
    { op: 'click', target: t },
    { op: 'type', target: t, text: '{{post_body}}', clear: false, submit: true },
    { op: 'key', name: 'Enter' },
    { op: 'scroll', target: t },
    { op: 'scroll', pixels: 600, direction: 'down' },
    { op: 'sleep', ms: 3000 },
    { op: 'back' },
    { op: 'newTab' },
    { op: 'switchTab', index: 1 },
    { op: 'closeTab', index: 1 },
    { op: 'select', target: t, value: 'vn' },
    { op: 'select', target: t, label: 'Vietnam' },
    { op: 'check', target: t, checked: true },
    { op: 'upload', target: t, paths: ['/tmp/a.png'] },
    { op: 'dragAndDrop', from: t, to: { role: 'link', name: 'Done' } },
    { op: 'hover', target: t },
    { op: 'script', code: 'document.title' },
    { op: 'script', code: 'el.dataset.id', target: t },
  ];
  for (const s of steps) assert.doesNotThrow(() => validate({ steps: [s] }), JSON.stringify(s));
  assert.doesNotThrow(() => validate({ steps }), 'the whole sequence back to back');
});

// --- credentials and ensureLogin ------------------------------------------------------------------

test('{{cred.*}}: only usable as the entire text of a type step, and is not a parameter the caller passes', () => {
  const ok = { steps: [{ op: 'type', target: { role: 'textbox', name: 'Password' }, text: '{{cred.facebook.password}}' }] };
  assert.doesNotThrow(() => validate(ok));
  assert.deepEqual(paramsOf(ok), []);
  for (const bad of [
    { op: 'type', target: { role: 'textbox' }, text: 'pw: {{cred.facebook.password}}' },
    { op: 'navigate', url: 'https://x.test/{{cred.facebook.username}}' },
    { op: 'set', as: 'lo', value: '{{cred.facebook.password}}' },
    { op: 'type', target: { role: 'textbox' }, text: '{{cred.facebook}}' },
    // http: headers/body only. The URL goes into logs and results, so it must not contain secrets.
    { op: 'http', url: 'https://api.x.test/?k={{cred.x.api_key}}', as: 'r' },
    { op: 'http', url: 'https://api.x.test/', as: '{{cred.x.api_key}}' },
  ]) {
    assert.throws(() => validate({ steps: [bad] }), /can only be used as the entire "text" of a type step, or in headers\/body of an http step/, JSON.stringify(bad));
  }
  // A custom field (api_key) is usable like username/password.
  const http = {
    steps: [
      {
        op: 'http',
        url: 'https://api.x.test/v1',
        headers: { Authorization: 'Bearer {{cred.openai.api_key}}', 'X-Org': '{{cred.openai.org_id}}' },
        body: { key: '{{cred.openai.api_key}}', q: '{{keyword}}' },
        as: 'r',
      },
      { op: 'type', target: { role: 'textbox' }, text: '{{cred.openai.API_KEY}}' },
    ],
  };
  assert.doesNotThrow(() => validate(http));
  assert.deepEqual(paramsOf(http), ['keyword'], 'cred is not a parameter the caller passes');
  assert.throws(() => substitute('{{cred.facebook.password}}', { params: {}, out: {} }), /can only be used/);
});

test('a step typing {{cred.*}} goes through typeSecret, the value never passes through the substituter', async () => {
  const b = fakeBrowser();
  b.typeSecret = async (ref, cred, opts) => b.calls.push(['typeSecret', ref, cred, opts]);
  const r = await runWorkflow(b, {
    steps: [{ op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{cred.google.totp}}', submit: true }],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(b.calls.find((c) => c[0] === 'typeSecret'), ['typeSecret', 11, { service: 'google', field: 'totp' }, { clear: false, submit: true }]);
  assert.ok(!b.calls.some((c) => c[0] === 'type'));
  // A Browser without typeSecret (running outside the Local API) stops, and does not type the text "{{cred...}}" onto the page.
  const b2 = fakeBrowser();
  const r2 = await runWorkflow(b2, { steps: [{ op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{cred.google.totp}}' }] });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /only runs through the Local API/);
  assert.ok(!b2.calls.some((c) => c[0] === 'type'));
});

test('an http step using {{cred.*}}: asks the vault by the request URL right before sending, and can be concatenated into strings', async () => {
  const sent = [];
  const data = {
    async httpRequest(req) {
      sent.push(req);
      return { status: 200, body: { ok: true } };
    },
    getPath: (g) => g,
  };
  const b = fakeBrowser();
  const asked = [];
  b.resolveSecret = async (q) => {
    asked.push(q);
    return q.field === 'api_key' ? 'sk-123456' : 'org-9';
  };
  const wf = {
    steps: [
      {
        op: 'http',
        method: 'POST',
        url: 'https://api.x.test/v1/{{path}}',
        headers: { Authorization: 'Bearer {{cred.openai.api_key}}', 'X-Org': '{{cred.openai.org_id}}' },
        body: { key: '{{cred.openai.api_key}}', q: '{{path}}' },
        as: 'r',
      },
    ],
  };
  const r = await runWorkflow(b, wf, { data, params: { path: 'chat' } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(sent[0].headers, { Authorization: 'Bearer sk-123456', 'X-Org': 'org-9' });
  assert.deepEqual(sent[0].body, { key: 'sk-123456', q: 'chat' });
  assert.equal(sent[0].sameOriginRedirectsOnly, true);
  assert.deepEqual(asked[0], { service: 'openai', field: 'api_key', topUrl: 'https://api.x.test/v1/chat', frameUrl: 'https://api.x.test/v1/chat' });
  // With no vault (running outside the Local API) it stops before sending.
  sent.length = 0;
  const r2 = await runWorkflow(fakeBrowser(), wf, { data, params: { path: 'chat' } });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /only runs through the Local API/);
  assert.equal(sent.length, 0);
  // If the vault refuses (wrong origin), nothing is sent either.
  const b3 = fakeBrowser();
  b3.resolveSecret = async () => {
    throw new Error('origin_denied');
  };
  const r3 = await runWorkflow(b3, wf, { data, params: { path: 'chat' } });
  assert.equal(r3.ok, false);
  assert.equal(sent.length, 0);
});

function loginHarness({ logged = false, afterLogin = 'ok' } = {}) {
  const state = { logged, checkpoint: false };
  const b = fakeBrowser(() => [
    { ...node(0, 'RootWebArea', 'Page'), childIds: ['11', '12', ...(state.checkpoint ? ['20'] : [])] },
    node(11, 'textbox', 'Search'),
    node(12, 'button', 'Post'),
    ...(state.checkpoint ? [node(20, 'heading', 'Identity verification')] : []),
  ]);
  b.hasCookie = async ({ name }) => name === 'c_user' && state.logged;
  b.typeSecret = async (ref, cred) => b.calls.push(['typeSecret', ref, cred]);
  b.click = async (ref) => {
    b.calls.push(['click', ref]);
    if (afterLogin === 'ok') state.logged = true;
    if (afterLogin === 'checkpoint') state.checkpoint = true;
  };
  const events = [];
  const logins = {
    begin: async (svc) => (events.push(['begin', svc]), () => events.push(['release', svc])),
    report: async (svc, status, extra) => events.push(['report', svc, status, ...(extra?.error ? [extra.error] : [])]),
  };
  const loginWf = {
    steps: [
      { op: 'type', target: { role: 'textbox', name: 'Search' }, text: '{{cred.facebook.password}}' },
      { op: 'click', target: { role: 'button', name: 'Post' } },
    ],
  };
  const wf = {
    steps: [
      {
        op: 'ensureLogin', service: 'facebook', workflow: 'fb-login', verifyMs: 1000,
        check: { cookie: { name: 'c_user', domain: 'facebook.com' } },
        detect: { checkpoint: { exists: { role: 'heading', name: 'Identity verification' } } },
      },
      { op: 'extract', as: 'done', what: 'url' },
    ],
  };
  return { b, events, logins, wf, loadWorkflow: (n) => (n === 'fb-login' ? loginWf : null) };
}

test('ensureLogin: a live session does not log in again', async () => {
  const h = loginHarness({ logged: true });
  const r = await runWorkflow(h.b, h.wf, { logins: h.logins, loadWorkflow: h.loadWorkflow });
  assert.equal(r.ok, true);
  assert.deepEqual(h.events, [['report', 'facebook', 'logged_in']]);
  assert.ok(!h.b.calls.some((c) => c[0] === 'typeSecret'));
});

test('ensureLogin: an expired session asks permission, runs the login workflow, records logged_in and carries on', async () => {
  const h = loginHarness();
  const r = await runWorkflow(h.b, h.wf, { logins: h.logins, loadWorkflow: h.loadWorkflow });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(h.events, [['begin', 'facebook'], ['report', 'facebook', 'logged_in'], ['release', 'facebook']]);
  assert.ok(h.b.calls.some((c) => c[0] === 'typeSecret'));
  assert.equal(r.extracted.done, 'https://x.test/home');
});

test('ensureLogin: hitting a checkpoint records the right state, stops, and still releases the lock', async () => {
  const h = loginHarness({ afterLogin: 'checkpoint' });
  const r = await runWorkflow(h.b, h.wf, { logins: h.logins, loadWorkflow: h.loadWorkflow });
  assert.equal(r.ok, false);
  assert.match(r.error, /failed: checkpoint/);
  assert.deepEqual(h.events.map((e) => e.slice(0, 3)), [['begin', 'facebook'], ['report', 'facebook', 'checkpoint'], ['release', 'facebook']]);
  assert.equal(r.extracted.done, undefined, 'later steps do not run');
});

test('ensureLogin: when begin refuses (flag/cap), it stops before typing anything', async () => {
  const h = loginHarness();
  h.logins.begin = async () => {
    throw new Error('Auto login "fb-1" is paused');
  };
  const r = await runWorkflow(h.b, h.wf, { logins: h.logins, loadWorkflow: h.loadWorkflow });
  assert.equal(r.ok, false);
  assert.match(r.error, /paused/);
  assert.ok(!h.b.calls.some((c) => c[0] === 'typeSecret'));
});

test('ensureLogin: validates service/workflow/detect, and reports clearly when there are no hooks', async () => {
  const base = { op: 'ensureLogin', service: 'facebook', workflow: 'fb-login', check: { cookie: { name: 'c_user' } } };
  assert.doesNotThrow(() => validate({ steps: [base] }));
  assert.throws(() => validate({ steps: [{ ...base, service: 'Face Book' }] }), /service/);
  assert.throws(() => validate({ steps: [{ ...base, detect: { banned: { exists: { role: 'heading' } } } }] }), /detect" only accepts/);
  assert.throws(() => validate({ steps: [{ ...base, check: { cookie: {} } }] }), /cookie" must be/);
  const h = loginHarness();
  const r = await runWorkflow(h.b, h.wf);
  assert.match(r.error, /only runs through the Local API/);
});

// --- mouse at coordinates, key combos -----------------------------------------

/** fakeBrowser plus the methods of the new ops, each recorded in `calls`. */
function richBrowser(extra = {}) {
  const b = fakeBrowser();
  for (const m of ['clickAt', 'mouseDown', 'mouseMove', 'mouseUp', 'selectTabByUrl', 'waitTab']) {
    b[m] = async (...a) => { b.calls.push([m, ...a]); };
  }
  b.key = async (...a) => { b.calls.push(['key', ...a]); };
  b.waitUntil = async (...a) => { b.calls.push(['waitUntil', ...a]); return { met: true }; };
  return Object.assign(b, extra);
}

test('click at x/y and the mouse op drive the coordinate methods; numbers may come from parameters', async () => {
  const b = richBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'click', x: '{{x}}', y: 200, button: 'right' },
      { op: 'click', x: 10, y: 20, double: true },
      { op: 'mouse', action: 'down', x: 100, y: 400 },
      { op: 'mouse', action: 'move', x: 300, y: 400 },
      { op: 'mouse', action: 'up' },
    ],
  }, { params: { x: '640' } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [
    ['clickAt', 640, 200, { button: 'right', clickCount: 1 }],
    ['clickAt', 10, 20, { button: 'left', clickCount: 2 }],
    ['mouseDown', { x: 100, y: 400 }],
    ['mouseMove', 300, 400],
    ['mouseUp'],
  ]);
});

test('validate: click needs a target OR both x and y; mouse needs a known action and x/y for move', () => {
  assert.throws(() => validate({ steps: [{ op: 'click' }] }), /needs "target", or "x" and "y"/);
  assert.throws(() => validate({ steps: [{ op: 'click', x: 5 }] }), /needs "target", or "x" and "y"/);
  assert.throws(() => validate({ steps: [{ op: 'click', x: -1, y: 5 }] }), /"x" and "y" must be numbers/);
  assert.throws(() => validate({ steps: [{ op: 'click', x: 1, y: 2, button: 'side' }] }), /button/);
  assert.throws(() => validate({ steps: [{ op: 'mouse', action: 'drag' }] }), /"action" must be down, move or up/);
  assert.throws(() => validate({ steps: [{ op: 'mouse', action: 'move' }] }), /move needs "x" and "y"/);
  assert.doesNotThrow(() => validate({ steps: [{ op: 'mouse', action: 'down' }, { op: 'mouse', action: 'up' }] }));
});

test('key with modifiers passes the names through; an unknown modifier is refused at save time', async () => {
  const b = richBrowser();
  await runWorkflow(b, { steps: [{ op: 'key', name: 'a', modifiers: ['Control'] }] });
  assert.deepEqual(b.calls, [['key', 'a', { modifiers: ['Control'] }]]);
  assert.throws(() => validate({ steps: [{ op: 'key', name: 'a', modifiers: ['Hyper'] }] }), /modifiers.*Control/);
});

// --- waiting for URL / text / tabs ----------------------------------------------

test('waitUrl and waitForText gone wait through waitUntil; not met within the timeout fails the step', async () => {
  const b = richBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'waitUrl', contains: '/home', timeoutMs: 3000 },
      { op: 'waitUrl', notContains: '/login' },
      { op: 'waitForText', text: 'Saving…', gone: true },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [
    ['waitUntil', { urlContains: '/home' }, { timeoutMs: 3000 }],
    ['waitUntil', { urlNotContains: '/login' }, { timeoutMs: 10000 }],
    ['waitUntil', { textGone: 'Saving…' }, { timeoutMs: 10000 }],
  ]);
  const slow = richBrowser({ waitUntil: async () => ({ met: false, url: 'https://x.test/login' }) });
  const r2 = await runWorkflow(slow, { steps: [{ op: 'waitUrl', notContains: '/login', timeoutMs: 1000 }] });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /URL still contains "\/login" after 1000ms \(now https:\/\/x\.test\/login\)/);
  assert.throws(() => validate({ steps: [{ op: 'waitUrl' }] }), /waitUrl.*"contains" or "notContains"/);
});

test('switchTab by url and waitTab switch to the matching tab', async () => {
  const b = richBrowser();
  const r = await runWorkflow(b, {
    steps: [
      { op: 'waitTab', url: 'accounts.google.com', timeoutMs: 8000 },
      { op: 'switchTab', url: 'shop.test' },
      { op: 'switchTab', index: 0 },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(b.calls, [
    ['waitTab', 'accounts.google.com', { timeoutMs: 8000 }],
    ['selectTabByUrl', 'shop.test'],
    ['selectTab', 0],
  ]);
  assert.throws(() => validate({ steps: [{ op: 'switchTab' }] }), /switchTab.*"index" or "url"/);
});

// --- writing data, downloads, network responses ---------------------------------

test('writeData: writes into the export folder by bare file name, appends by default, stores the path', async (t) => {
  const exportDir = mkdtempSync(join(tmpdir(), 'sb-export-'));
  t.after(() => rmSync(exportDir, { recursive: true, force: true }));
  const writes = [];
  const data = { writeTable: (path, rows, opts) => (writes.push([path, rows, opts]), { path, written: 1 }) };
  const r = await runWorkflow(fakeBrowser(), {
    steps: [
      { op: 'set', as: 'name', value: 'Lan' },
      { op: 'writeData', file: 'done.csv', rows: { name: '{{out.name}}', status: 'ok' }, as: 'saved' },
      { op: 'writeData', file: 'all.jsonl', rows: [{ a: 1 }], overwrite: true },
    ],
  }, { data, exportDir });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(writes, [
    [join(exportDir, 'done.csv'), { name: 'Lan', status: 'ok' }, { append: true }],
    [join(exportDir, 'all.jsonl'), [{ a: 1 }], { append: false }],
  ]);
  assert.equal(r.extracted.saved, join(exportDir, 'done.csv'));
  // A workflow is shared between users: letting it pick a path would let it overwrite any file on the machine.
  assert.throws(() => validate({ steps: [{ op: 'writeData', file: '../x.csv', rows: [] }] }), /bare file name/);
  assert.throws(() => validate({ steps: [{ op: 'writeData', file: '/etc/x.csv', rows: [] }] }), /bare file name/);
});

test('waitDownload: returns the first NEW finished file, ignores files that were there before the run', async () => {
  let files = [{ name: 'old.pdf', path: '/d/old.pdf', size: 1, modifiedAt: 't0', complete: true }];
  let polls = 0;
  const downloads = {
    list: () => {
      polls++;
      if (polls === 3) files = [{ name: 'a.crdownload', path: '/d/a.crdownload', size: 1, modifiedAt: 't1', complete: false }, ...files];
      if (polls === 5) files = [{ name: 'report.csv', path: '/d/report.csv', size: 9, modifiedAt: 't2', complete: true }, ...files.slice(1)];
      return files;
    },
    pollMs: 1,
  };
  const r = await runWorkflow(fakeBrowser(), { steps: [{ op: 'waitDownload', as: 'file', timeoutMs: 5000 }] }, { downloads });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.extracted.file, '/d/report.csv');

  const none = await runWorkflow(fakeBrowser(), { steps: [{ op: 'waitDownload', timeoutMs: 50 }] }, { downloads: { list: () => [], pollMs: 5 } });
  assert.equal(none.ok, false);
  assert.match(none.error, /No new download finished within 50ms/);
});

test('http saveTo: saves the raw bytes into the downloads folder and stores the path in "as"', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-dl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  const data = { httpRequest: async (req) => (seen.push(req), { status: 200, body: Buffer.from('PDFDATA') }) };
  const r = await runWorkflow(fakeBrowser(), {
    steps: [{ op: 'http', url: 'https://files.test/r.pdf', saveTo: 'r.pdf', as: 'file', statusAs: 'st' }],
  }, { data, downloads: { dir, list: () => [] } });
  assert.equal(r.ok, true, r.error);
  assert.equal(seen[0].raw, true);
  assert.ok(seen[0].maxBytes >= 50 * 1024 * 1024, 'a file download needs a bigger cap than a JSON API answer');
  assert.equal(r.extracted.file, join(dir, 'r.pdf'));
  assert.equal(readFileSync(join(dir, 'r.pdf'), 'utf8'), 'PDFDATA');
  assert.equal(r.extracted.st, 200);
  assert.throws(() => validate({ steps: [{ op: 'http', url: 'https://x.test', saveTo: 'a/b.pdf', as: 'f' }] }), /bare file name/);
});

test('waitResponse: waits for a response made after the run started, stores its body (or one field of it)', async () => {
  const b = fakeBrowser();
  const asked = [];
  b.responseMark = () => 41;
  b.waitResponse = async (q) => (asked.push(q), { id: 42, url: 'https://api.test/items', status: 200 });
  b.responseBody = async (id, opts) => (opts.path ? 7 : { items: [7] });
  const r = await runWorkflow(b, {
    steps: [
      { op: 'waitResponse', url: '/items', as: 'body' },
      { op: 'waitResponse', url: '/items', path: 'items[0]', as: 'first', timeoutMs: 2000 },
    ],
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.extracted, { body: { items: [7] }, first: 7 });
  assert.deepEqual(asked[0], { url: '/items', after: 41, timeoutMs: 10000 });
  assert.equal(asked[1].after, 42, 'the second wait must not return the response the first one already took');
});

test('http saveTo: an existing file is never overwritten; the new one gets "name (1).ext" like a browser download', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-dl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'r.pdf'), 'DOWNLOADED-BY-BROWSER');
  const data = { httpRequest: async () => ({ status: 200, body: Buffer.from('FROM-HTTP') }) };
  const r = await runWorkflow(fakeBrowser(), {
    steps: [
      { op: 'http', url: 'https://files.test/r.pdf', saveTo: 'r.pdf', as: 'a' },
      { op: 'http', url: 'https://files.test/r.pdf', saveTo: 'r.pdf', as: 'b' },
    ],
  }, { data, downloads: { dir, list: () => [] } });
  assert.equal(r.ok, true, r.error);
  // Overwriting would silently swap a file a later upload step attaches.
  assert.equal(readFileSync(join(dir, 'r.pdf'), 'utf8'), 'DOWNLOADED-BY-BROWSER');
  assert.equal(r.extracted.a, join(dir, 'r (1).pdf'));
  assert.equal(r.extracted.b, join(dir, 'r (2).pdf'));
  assert.equal(readFileSync(r.extracted.b, 'utf8'), 'FROM-HTTP');
});
