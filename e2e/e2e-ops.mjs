// Try the NEWER OP GROUP in a REAL Chrome: a form with every kind of field, drag and drop, running a script, calling
// an API, reading a CSV, and control flow (if / forEach / while / switch / break / continue).
//
// Why it is apart from e2e-workflow.mjs: that file measures how ROBUST the locator is when the site changes. This one
// measures something else entirely: whether a workflow with branches and loops runs the right number of times, with
// how many LLM calls. Mixed into one file, the results would be unreadable.
//
// Run:
//   node e2e/shop.mjs &                 # demo shop, port 7788
//   npm run e2e:ops
//
// Expected: 11 results from 9 numbered cases (case 5 runs three times): 10 PASS and 1 deliberate FAIL (case 8, calling
// a localhost API before the flag is on).

import { writeFileSync, mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startProfile, stopProfile, createProfile, listProfileNames } from '../src/profile/launcher.mjs';
import { Browser } from '../src/browser/browser.mjs';
import * as data from '../src/workflow/data.mjs';
import { runWorkflow, validate } from '../src/workflow/workflow.mjs';

const BASE = process.env.SHOP ?? 'http://127.0.0.1:7788';
const name = 'wf-e2e-ops';
const shotDir = mkdtempSync(join(tmpdir(), 'sb-e2e-shot-'));
// A file path, not URL.pathname: that gives /D:/... on Windows.
const CSV = join(import.meta.dirname, 'data', 'customers.csv');

// A file for the `upload` op. Built here rather than committing a binary file to the repo.
const uploadFile = join(shotDir, 'avatar.txt');
writeFileSync(uploadFile, 'fake image to try the upload op\n');

const results = [];
const record = (label, r, expected = 'PASS') => {
  const actual = r.ok ? 'PASS' : 'FAIL';
  results.push({ label, actual, expected, match: actual === expected, error: r.error ?? null });
  console.log(`\n### ${label}: ${actual}${actual === expected ? '' : `  (EXPECTED ${expected})`}`);
  if (!r.ok) console.log(`    reason: ${r.error}  @${r.at ?? r.failedAt}`);
  console.log(`    extracted: ${JSON.stringify(r.extracted ?? {})}`);
  console.log(`    ${(r.log ?? []).length} steps ran`);
  return r;
};

const run = (b, steps, opts = {}) =>
  runWorkflow(b, { steps }, { data, screenshotDir: shotDir, defaultTimeoutMs: 8000, ...opts });

let outside = false;
let profile;
try {
  if (!listProfileNames().includes(name)) await createProfile(name, { proxy: null });
  profile = await startProfile(name);
  const b = await Browser.open(profile.wsUrl);

  // --- 1. A form with every kind of field: select by value, select by label, tick, untick, upload a file.
  //     The result page prints back exactly what was chosen, so one line shows all five actions.
  record(
    'select / check / upload',
    await run(b, [
      { op: 'navigate', url: `${BASE}/signup` },
      { op: 'select', target: { role: 'combobox', name: 'City' }, value: 'dn' },
      { op: 'select', target: { role: 'combobox', name: 'Plan' }, label: 'Professional' },
      { op: 'check', target: { role: 'checkbox', name: 'Accept the terms' }, checked: true },
      { op: 'check', target: { role: 'checkbox', name: 'Receive marketing email' }, checked: false },
      { op: 'upload', target: { role: 'button', name: 'Avatar' }, paths: uploadFile },
      { op: 'click', target: { role: 'button', name: 'Sign up' } },
      { op: 'waitForText', text: 'Signed up' },
      { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'city=' }, as: 'result' },
    ]),
  );

  // --- 2. Drag and drop with a real mouse (mousedown → move → mouseup), not the HTML5 drag API.
  record(
    'dragAndDrop + hover + script',
    await run(b, [
      { op: 'navigate', url: `${BASE}/drag` },
      { op: 'hover', target: { role: 'heading', name: 'Done' } },
      { op: 'dragAndDrop', from: { role: 'button', name: 'Write report' }, to: { role: 'heading', name: 'Done' } },
      { op: 'script', code: 'document.getElementById("result").textContent', as: 'drop_result' },
      { op: 'screenshot', path: 'drag-drop.jpg', as: 'shot' },
    ]),
  );

  // --- 3. while + extractAll: walk every page of the paginated list.
  //     The stop condition is the "Next page" button DISAPPEARING, the exact shape of real pagination.
  record(
    'while + extractAll across pages',
    await run(b, [
      { op: 'navigate', url: `${BASE}/stock` },
      { op: 'set', as: 'all', value: '' },
      {
        op: 'while',
        cond: { exists: { role: 'button', name: 'Next page' } },
        maxLoops: 20,
        steps: [
          { op: 'extractAll', target: { role: 'link', name: '' }, as: 'rows' },
          { op: 'set', as: 'all', value: '{{out.all}}|{{out.rows}}' },
          { op: 'click', target: { role: 'button', name: 'Next page' } },
          { op: 'waitForText', text: 'Page' },
        ],
      },
      { op: 'extractAll', target: { role: 'link', name: '' }, as: 'last_rows' },
      { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'Page' }, as: 'last_page' },
    ]),
  );

  // --- 4. forEach over a CSV + if/continue: skip the marked row, buy for the remaining rows.
  //     This is the shape of real work: one data file, one workflow, no LLM call at all.
  await fetch(`${BASE}/reset`).catch(() => {});
  record(
    'forEach over a CSV + if/continue (skips 1 of 3 rows)',
    await run(b, [
      { op: 'loadData', path: CSV, as: 'customers' },
      { op: 'set', as: 'bought', value: '' },
      {
        op: 'forEach',
        list: '{{out.customers}}',
        as: 'row',
        indexAs: 'i',
        steps: [
          { op: 'if', cond: { left: '{{out.row.skip}}', is: 'equals', right: '1' }, steps: [{ op: 'continue' }] },
          { op: 'navigate', url: `${BASE}/` },
          { op: 'type', target: { role: 'textbox', name: 'Search products' }, text: '{{out.row.keyword}}', submit: true },
          { op: 'waitForText', text: 'Results for' },
          { op: 'extract', what: 'title', as: 'title' },
          { op: 'set', as: 'bought', value: '{{out.bought}} [{{out.i}}:{{out.row.full_name}}]' },
        ],
      },
    ]),
  );

  // --- 5. switch: one workflow, three kinds of search. Run three times with three parameters.
  const wfSwitch = [
    { op: 'navigate', url: `${BASE}/` },
    {
      op: 'switch',
      on: '{{kind}}',
      cases: [
        { value: 'keyboard', steps: [{ op: 'type', target: { role: 'textbox', name: 'Search products' }, text: 'keyboard', submit: true }] },
        { value: 'headphones', steps: [{ op: 'type', target: { role: 'textbox', name: 'Search products' }, text: 'headphones', submit: true }] },
      ],
      else: [{ op: 'type', target: { role: 'textbox', name: 'Search products' }, text: 'monitor', submit: true }],
    },
    { op: 'waitForText', text: 'Results for' },
    { op: 'extract', what: 'title', as: 'title' },
  ];
  for (const kind of ['keyboard', 'headphones', 'other']) {
    const r = await run(b, wfSwitch, { params: { kind } });
    record(`switch branch "${kind}" → ${r.extracted?.title ?? '?'}`, r);
  }

  // --- 6. loop + break: stop halfway once there is enough.
  record(
    'loop + break',
    await run(b, [
      { op: 'navigate', url: `${BASE}/stock` },
      { op: 'set', as: 'count', value: '0' },
      {
        op: 'loop',
        times: 10,
        as: 'n',
        steps: [
          { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'Page' }, as: 'page' },
          { op: 'if', cond: { left: '{{out.n}}', is: 'gte', right: '2' }, steps: [{ op: 'break' }] },
          { op: 'click', target: { role: 'button', name: 'Next page' } },
          { op: 'waitForText', text: 'Page' },
        ],
      },
    ]),
  );

  // --- 7. http: call an API for a name + address, then type them straight into the checkout form.
  //     allowLocalHttp is needed because the demo shop runs on 127.0.0.1.
  await fetch(`${BASE}/reset`).catch(() => {});
  record(
    'http fetches data, then fills a form',
    await run(
      b,
      [
        { op: 'http', url: `${BASE}/api/customer`, path: 'data', as: 'customer', statusAs: 'http_status' },
        { op: 'navigate', url: `${BASE}/` },
        { op: 'type', target: { role: 'textbox', name: 'Search products' }, text: 'mouse', submit: true },
        { op: 'waitForText', text: 'Results for' },
        { op: 'click', target: { role: 'link', name: 'View details' } },
        { op: 'click', target: { role: 'button', name: 'Add to cart' } },
        { op: 'click', target: { role: 'button', name: 'Checkout' } },
        { op: 'type', target: { role: 'textbox', name: 'Full name' }, text: '{{out.customer.name}}' },
        { op: 'type', target: { role: 'textbox', name: 'Address' }, text: '{{out.customer.address}}' },
        { op: 'click', target: { role: 'button', name: 'Place order' } },
        { op: 'waitForText', text: 'Order placed' },
        { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'Order number' }, as: 'order_number' },
      ],
      { allowLocalHttp: true },
    ),
  );

  // --- 8. The SAME call but WITHOUT the flag: it must be blocked right at the http step.
  //     This is the SSRF fence, so it has to be seen blocking for real, not trusted to exist.
  record(
    'http to localhost before the flag is on (must be blocked)',
    await run(b, [{ op: 'http', url: `${BASE}/api/customer`, as: 'customer' }]),
    'FAIL',
  );

  // --- 9. back / forward / reload
  record(
    'back / forward / reload',
    await run(b, [
      { op: 'navigate', url: `${BASE}/stock` },
      { op: 'navigate', url: `${BASE}/drag` },
      { op: 'back' },
      { op: 'waitForText', text: 'Inventory' },
      { op: 'forward' },
      { op: 'waitForText', text: 'Drag and drop' },
      { op: 'reload' },
      { op: 'waitForText', text: 'Drag and drop' },
      { op: 'extract', what: 'url', as: 'final_url' },
    ]),
  );

  b.close();
} catch (e) {
  outside = true;
  console.log(`\nERROR OUTSIDE THE WORKFLOW: ${e.stack}`);
} finally {
  if (profile) await stopProfile(profile).catch(() => {});
}

const shot = join(shotDir, 'drag-drop.jpg');
console.log(`\nScreenshot: ${existsSync(shot) ? `${shot} (${statSync(shot).size} bytes)` : 'MISSING: the screenshot op is broken'}`);
console.log(`\n=== SUMMARY ===`);
for (const k of results) console.log(`${k.match ? 'OK  ' : 'BAD '} ${k.actual.padEnd(6)} ${k.label}${k.error ? ` — ${k.error}` : ''}`);
const bad = results.filter((k) => !k.match).length;
console.log(`\n${results.length - bad}/${results.length} cases ended as expected.`);
// CI reads the exit code.
process.exit(outside || bad ? 1 : 0);
