// Run a LONG, MULTI-SCREEN, MULTI-CASE workflow in a REAL Chrome.
//
// Why it is kept apart from `npm test`: it has to open a real Chrome, so it takes a few minutes and cannot run on a
// machine without Chrome. `npm test` has to be fast and run anywhere.
//
// Run:
//   node e2e/shop.mjs &                 # demo shop, port 7788
//   npm run e2e:workflow                # uses its own OUTIS_DATA_DIR
//
// 10 cases, one 16-step workflow across 6 screens. Expected (measured on 2026-12-04):
//   PASS   happy path
//   PASS   other parameters        - proves the recording can be reused
//   FAIL   no results              - stops at the click step, does not click at random
//   PASS   rename=1                - the new name contains the old one, only one button -> loose match accepts it
//   FAIL   gone=1                  - the button disappears
//   PASS   slow=4000, wait 10 s    - waits for an element that appears late
//   FAIL   slow=4000, wait 1.5 s   - timeout
//   PASS   shuffle=1               - nth points at another item: a real limit of the locator
//   FAIL   missing parameter       - stops before sending {{...}} to the page
//   FAIL   twin=1                  - two buttons both contain the old name -> STOPS, does not click Cancel

import { startProfile, stopProfile, createProfile, listProfileNames } from '../src/profile/launcher.mjs';
import { Browser } from '../src/browser/browser.mjs';
import { runWorkflow, validate } from '../src/workflow/workflow.mjs';

const BASE = process.env.SHOP ?? 'http://127.0.0.1:7788';
const name = 'wf-e2e';

// A 16-step workflow across 6 screens, with 2 parameters.
const WF = {
  name: 'buy-item',
  description: 'Search for a product, open its details, add it to the cart, check out, read the order number',
  steps: [
    { op: 'navigate', url: `${BASE}/` },                                                     // 1 home
    { op: 'type', target: { role: 'textbox', name: 'Search products' }, text: '{{keyword}}', submit: true },
    { op: 'waitForText', text: 'Results for' },                                               // 2 results
    { op: 'extract', what: 'title', as: 'results_title' },
    { op: 'click', target: { role: 'link', name: 'View details', nth: 1 } },                  // DUPLICATE names -> nth
    { op: 'waitForText', text: 'Brand' },                                                     // 3 details
    { op: 'extract', what: 'title', as: 'product_title' },
    { op: 'scroll', target: { role: 'button', name: 'Add to cart' } },                        // long page -> must scroll
    { op: 'click', target: { role: 'button', name: 'Add to cart' } },
    { op: 'waitForText', text: 'Total' },                                                     // 4 cart
    { op: 'click', target: { role: 'button', name: 'Checkout' } },
    { op: 'type', target: { role: 'textbox', name: 'Full name' }, text: '{{full_name}}' },     // 5 checkout
    { op: 'type', target: { role: 'textbox', name: 'Address' }, text: '1 Lang Street, Hanoi' },
    { op: 'click', target: { role: 'button', name: 'Place order' } },
    { op: 'waitForText', text: 'Order placed' },                                              // 6 done
    { op: 'extract', what: 'url', as: 'final_url' },
  ],
};

const results = [];
// expected: whether the case should pass. Several cases are meant to stop (a missing button, two fuzzy matches…).
const record = (label, r, expected = true) => {
  results.push({ label, expected, ok: r.ok, failedAt: r.failedAt ?? null, error: r.error ?? null, extracted: r.extracted ?? {} });
  const tag = r.ok ? 'PASS' : `FAIL at step ${r.failedAt}`;
  console.log(`\n### ${label}: ${tag}`);
  if (!r.ok) console.log(`    reason: ${r.error}`);
  console.log(`    extracted: ${JSON.stringify(r.extracted ?? {})}`);
  console.log(`    log: ${(r.log ?? []).map((l) => `${l.step}:${l.op}${l.error ? '✗' : ''}(${l.ms}ms)`).join(' ')}`);
};

const reset = () => fetch(`${BASE}/reset`).catch(() => {});
// The same workflow, with failure flags on the first page's URL (the shop carries them to every later page).
const withFlags = (query) => ({ ...WF, steps: WF.steps.map((s, i) => (i === 0 ? { ...s, url: `${BASE}/?${query}` } : s)) });

let profile;
let outside = false;
try {
  validate(WF);
  console.log(`workflow is valid: ${WF.steps.length} steps`);
  if (!listProfileNames().includes(name)) await createProfile(name, { proxy: null });
  profile = await startProfile(name);
  const b = await Browser.open(profile.wsUrl);

  // --- Case 1: happy path, first parameter set. The accented name is typed through the insertText path.
  await reset();
  const accentedName = 'Nguyễn Văn A'; // lang-exempt: accented input, typed with Input.insertText instead of key by key
  record(`happy path (keyboard / ${accentedName})`, await runWorkflow(b, WF, { params: { keyword: 'keyboard', full_name: accentedName } }));


  // --- Case 2: the SAME workflow, entirely different parameters -> proves it can be reused
  await reset();
  record('other parameters (headphones / Jane Doe)', await runWorkflow(b, WF, { params: { keyword: 'headphones', full_name: 'Jane Doe' } }));

  // --- Case 3: the search finds 0 results -> must fail at the click step, not click at random
  await reset();
  record('no results', await runWorkflow(b, WF, { params: { keyword: 'xyznothingmatches', full_name: 'C' } }), false);

  // --- Case 4: the site renames the button (the new name CONTAINS the old one, only one button) -> still runs
  await reset();
  record('site renames the button (rename=1)', await runWorkflow(b, withFlags('rename=1'), { params: { keyword: 'keyboard', full_name: 'D' }, defaultTimeoutMs: 3000 }));

  // --- Case 5: the button disappears entirely
  await reset();
  record('button disappears (gone=1)', await runWorkflow(b, withFlags('gone=1'), { params: { keyword: 'keyboard', full_name: 'E' }, defaultTimeoutMs: 3000 }), false);

  // --- Case 6: the button appears 4 s late, default timeout 10 s -> must WAIT for it
  await reset();
  const late = withFlags('slow=4000');
  record('button appears after 4 s, wait 10 s', await runWorkflow(b, late, { params: { keyword: 'keyboard', full_name: 'F' } }));

  // --- Case 7: the same, but a 1.5 s timeout -> must fail on the timeout
  await reset();
  record('button appears after 4 s, wait 1.5 s', await runWorkflow(b, late, { params: { keyword: 'keyboard', full_name: 'G' }, defaultTimeoutMs: 1500 }), false);

  // --- Case 8: the list order is reversed -> nth=1 now points at another item. It must RUN TO THE END but buy a
  //     different item: this is a real limit of the locator, and it has to be visible, not hidden.
  await reset();
  record('result order reversed (shuffle=1)', await runWorkflow(b, withFlags('shuffle=1'), { params: { keyword: 'keyboard', full_name: 'H' } }));

  // --- Case 9: a missing parameter -> must stop AT ONCE, without sending {{...}} to the page
  await reset();
  record('missing parameter full_name', await runWorkflow(b, WF, { params: { keyword: 'keyboard' } }), false);

  // --- Case 10: two buttons both CONTAIN the old name -> must STOP, not click the Cancel button by mistake
  await reset();
  record('two fuzzy-matching buttons (twin=1)', await runWorkflow(b, withFlags('twin=1'), { params: { keyword: 'keyboard', full_name: 'I' }, defaultTimeoutMs: 3000 }), false);

  b.close();
} catch (e) {
  outside = true;
  console.log(`\nERROR OUTSIDE THE WORKFLOW: ${e.stack}`);
} finally {
  if (profile) await stopProfile(profile).catch(() => {});
}

console.log(`\n\n=== SUMMARY ===`);
for (const k of results) console.log(`${k.ok ? 'PASS  ' : `FAIL@${k.failedAt}`}  ${k.label}${k.error ? ` — ${k.error}` : ''}`);
// CI reads the exit code: every case must end the way it is meant to (pass, or stop where expected).
const mismatched = results.filter((k) => k.ok !== k.expected).length;
console.log(`\n${results.length - mismatched}/${results.length} cases ended as expected.`);
process.exit(outside || mismatched || results.length < 10 ? 1 : 0);
