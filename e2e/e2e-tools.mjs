// End-to-end check of the coordinate mouse, shortcuts, popups, conditional waits, downloads, network capture and
// writeData, through the REAL MCP server (which starts its own Local API) driving a REAL Chrome temporary profile.
//
// Why it is not in `npm test`: it opens Chrome. The unit tests use a fake CDP; this proves the same calls do what a
// page actually sees (event coordinates, modifier flags, a real popup, a real download, a real fetch body).
//
// Run:
//   node e2e/shop.mjs 7790 &            # the demo shop
//   SHOP=http://127.0.0.1:7790 FP_CHROMIUM_BIN=<path to the engine binary> npm run e2e:tools
//
// Expected: every case OK. The run uses its own OUTIS_DATA_DIR and a temporary profile, deleted at the end.

import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const BASE = process.env.SHOP ?? 'http://127.0.0.1:7788';
const dataDir = process.env.OUTIS_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'sb-e2e-tools-'));
const SELECT_ALL = process.platform === 'darwin' ? 'Meta' : 'Control';

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok: !!ok, detail });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail ? ` — ${String(detail).slice(0, 300).replace(/\n/g, ' | ')}` : ''}`);
};

const port = await new Promise((res) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => res(p));
  });
});
const client = new Client({ name: 'e2e-tools', version: '1.0.0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, '..', 'src', 'mcp', 'mcp.mjs')],
    // OUTIS_HTTP_LOCAL: the workflow http op may call the demo shop on 127.0.0.1.
    // The engine comes from FP_CHROMIUM_BIN; without it the embedded API would download 140 MB into this throwaway folder.
    env: {
      ...getDefaultEnvironment(), OUTIS_DATA_DIR: dataDir, PORT: String(port), OUTIS_HTTP_LOCAL: '1',
      // getDefaultEnvironment() keeps only a few variables: pass on what Chrome needs on Linux (the X display) and
      // the engine flags CI sets, or the engine exits at once.
      ...Object.fromEntries(
        ['FP_CHROMIUM_BIN', 'OUTIS_EXTRA_FLAGS', 'DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']
          .filter((k) => process.env[k]).map((k) => [k, process.env[k]]),
      ),
    },
    stderr: 'inherit',
  }),
);

// A whole workflow run takes longer than the SDK's 60 s default; slow calls are printed to spot a hang.
const call = async (name, args = {}) => {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args }, { timeout: 180_000 });
  const ms = Date.now() - t0;
  if (ms > 15_000) console.log(`     (slow: ${name} ${JSON.stringify(args).slice(0, 80)} took ${Math.round(ms / 1000)} s)`);
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return { error: !!r.isError, text };
};
const refOf = (snapshot, role, name) => snapshot.match(new RegExp(`${role} "${name}"[^\\n]*\\[ref=([\\w-]+)\\]`))?.[1];
const asRef = (r) => (/^\d+$/.test(r) ? Number(r) : r);

try {
  // ---------- 1. Coordinate mouse on a canvas ----------
  let r = await call('outis_navigate', { url: `${BASE}/canvas` });
  check('navigate opens a temporary profile', !r.error && /Drawing area/.test(r.text), r.error ? r.text : '');

  const shot = await call('outis_screenshot', {});
  const vp = shot.text.match(/Viewport (\d+)×(\d+) CSS px; ([^.]+(?:\.\d+)?[^.]*)\./);
  const factor = Number(shot.text.match(/multiply by ([\d.]+)/)?.[1] ?? 1);
  check(
    'screenshot caption gives the viewport and the pixel factor',
    vp && Math.abs(factor - Math.max(1, Number(vp[1]) / 900)) < 0.01,
    shot.text.split('\n')[0],
  );

  // Canvas is fixed at (40, 200): a click at (140, 250) must land at (100, 50) inside it.
  r = await call('outis_click', { x: 140, y: 250 });
  check('click x/y lands on the exact canvas point', /click 0 at 100,50/.test(r.text), r.text.match(/click \d[^\n"]*/)?.[0] ?? r.text);
  r = await call('outis_click', { x: 200, y: 300, button: 'right' });
  check('right click sends button 2 (context menu)', /right click at 160,100/.test(r.text), r.text.match(/right click[^\n"]*/)?.[0] ?? r.text);
  r = await call('outis_click', { x: 150, y: 260, double: true });
  check('double click fires dblclick', /double click/.test(r.text));
  r = await call('outis_click', { x: 5000, y: 10 });
  check('a point outside the viewport is refused', r.error && /outside the visible area/.test(r.text), r.text);

  await call('outis_mouse', { action: 'down', x: 90, y: 300 });
  await call('outis_mouse', { action: 'move', x: 340, y: 300 });
  const up = await call('outis_mouse', { action: 'up' });
  r = await call('outis_snapshot', {});
  const drag = r.text.match(/drag from (\d+) to (\d+) in (\d+) moves/);
  check('mouse down/move/up is a real drag (buttons=1 on every move)', drag && drag[1] === '50' && drag[2] === '300' && Number(drag[3]) > 3, drag?.[0] ?? up.text);
  r = await call('outis_mouse', { action: 'up' });
  check('releasing twice is refused', r.error && /not held/.test(r.text), r.text);

  // ---------- 2. Shortcuts ----------
  r = await call('outis_navigate', { url: `${BASE}/keys` });
  const box = refOf(r.text, 'textbox', 'Notes');
  await call('outis_click', { ref: asRef(box) });
  r = await call('outis_press_key', { key: 'a', modifiers: [SELECT_ALL] });
  check(`${SELECT_ALL}+a reaches the page with the modifier flag`, new RegExp(`keydown ${SELECT_ALL} a`).test(r.text), r.text.match(/keydown[^\n"]*/)?.[0]);
  r = await call('outis_run_script', { code: 'document.activeElement.selectionStart + "-" + document.activeElement.selectionEnd' });
  check(`${SELECT_ALL}+a really selects all the text`, /0-7/.test(r.text), r.text);
  r = await call('outis_press_key', { key: 'Tab', modifiers: ['Shift'] });
  check('Shift+Tab carries the Shift flag', /keydown Shift Tab/.test(r.text), r.text.match(/keydown[^\n"]*/)?.[0]);

  // ---------- 3. Popups ----------
  r = await call('outis_navigate', { url: `${BASE}/popup` });
  r = await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Open payment')) });
  check('a click that opens a popup says so', /opened 1 new tab/.test(r.text) && /popup-page/.test(r.text), r.text.split('\n')[0]);
  r = await call('outis_tabs', { action: 'select', url: 'popup-page' });
  check('tabs select by url switches to the popup', /\(current\): Payment/.test(r.text), r.text);
  r = await call('outis_snapshot', {});
  check('the snapshot now reads the popup', /Payment window/.test(r.text));
  // Back to the page that opened it. Its index comes from the list: tab order differs between engines
  // (fingerprint-chromium lists the popup first), so a hard-coded index 0 would stay on the popup.
  const opener = /(\d+)(?: \(current\))?: Popup /.exec((await call('outis_tabs', { action: 'list' })).text)?.[1];
  r = await call('outis_tabs', { action: 'select', index: Number(opener) });
  r = await call('outis_snapshot', {});
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Open later')) });
  // "popup-page" also matches the popup still open from above: the wait must pick the NEW one.
  r = await call('outis_tabs', { action: 'wait', url: 'popup-page', seconds: 10 });
  check('tabs wait catches a popup that opens 1.5 s later, not the older matching one', !r.error && /\(current\): [^\n]*late=1/.test(r.text), r.text);
  r = await call('outis_tabs', { action: 'wait', url: 'never-opens', seconds: 1 });
  check('tabs wait for a tab that never opens fails with the tab list', r.error && /No tab URL contains "never-opens"/.test(r.text), r.text);
  for (let i = 0; i < 2; i++) await call('outis_tabs', { action: 'close', index: 1 });

  // ---------- 4. Conditional waits ----------
  await call('outis_tabs', { action: 'select', index: 0 });
  r = await call('outis_navigate', { url: `${BASE}/redirect` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Save')) });
  r = await call('outis_wait', { seconds: 10, url_contains: 'redirect-done' });
  check('wait url_contains returns once the redirect lands', /Done waiting/.test(r.text) && /Saved/.test(r.text), r.text.split('\n')[0]);
  r = await call('outis_wait', { seconds: 1, text: 'text that never shows up' });
  check('wait for a text that never appears says Not met', /^Not met/.test(r.text), r.text.split('\n')[0]);
  r = await call('outis_navigate', { url: `${BASE}/redirect` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Save')) });
  r = await call('outis_wait', { seconds: 10, text_gone: 'Saving' });
  check('wait text_gone returns once the label disappears', /Done waiting/.test(r.text), r.text.split('\n')[0]);

  // ---------- 5. Network responses ----------
  r = await call('outis_navigate', { url: `${BASE}/xhr` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Search')) });
  r = await call('outis_network', { url_contains: '/api/search', wait_seconds: 5 });
  const nid = r.text.match(/^(\d+): GET 200 Fetch [^\n]*\/api\/search\?q=keyboard/m)?.[1];
  check('network lists the fetch with method, status and type', nid, r.text);
  r = await call('outis_network', { id: Number(nid), path: 'data.items.1.name' });
  check('network reads one field of the JSON body', /Office keyboard/.test(r.text), r.text);
  r = await call('outis_network', { id: Number(nid) });
  check('network reads the whole JSON body, marked untrusted', /untrusted page data/.test(r.text) && /"price":1200000/.test(r.text), r.text);
  // A second search: the wait must not be satisfied by the first search's response.
  r = await call('outis_snapshot', {});
  await call('outis_type', { ref: asRef(refOf(r.text, 'textbox', 'Keyword')), text: 'headphones', clear: true });
  r = await call('outis_snapshot', {});
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Search')) });
  r = await call('outis_network', { url_contains: '/api/search', wait_seconds: 5 });
  check('network wait returns the response of the LAST action first', /^\d+: GET 200 Fetch [^\n]*q=headphones/m.test(r.text.split('\n')[1] ?? ''), r.text);

  // ---------- 6. Downloads ----------
  r = await call('outis_navigate', { url: `${BASE}/download` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'link', 'Download report')) });
  r = await call('outis_downloads', { wait_seconds: 20 });
  // An absolute path: /... on macOS and Linux, D:\... on Windows.
  const dl = r.text.match(/\n\s+((?:[A-Za-z]:)?[\\/]\S+report\.csv)/)?.[1];
  check('download lands in the temporary profile folder without a dialog', dl && /[\\/]temp[\\/]tmp-[0-9a-f]{8}[\\/]Downloads[\\/]/.test(dl) && existsSync(dl), r.text);
  check('the downloaded file is complete', dl && /Mechanical keyboard,1200000/.test(readFileSync(dl, 'utf8')));

  // ---------- 7. The same through a hand-written workflow ----------
  const steps = [
    { op: 'navigate', url: `${BASE}/xhr` },
    { op: 'click', target: { role: 'button', name: 'Search' } },
    { op: 'waitResponse', url: '/api/search', path: 'data.items', as: 'items' },
    { op: 'writeData', file: 'e2e-results.csv', rows: '{{out.items}}', overwrite: true, as: 'csv' },
    { op: 'writeData', file: 'e2e-results.xlsx', rows: '{{out.items}}', overwrite: true, as: 'xlsx' },
    { op: 'navigate', url: `${BASE}/download` },
    { op: 'click', target: { role: 'link', name: 'Download report' } },
    { op: 'waitDownload', as: 'downloaded', timeoutMs: 20000 },
    { op: 'http', url: `${BASE}/file/report.csv`, saveTo: 'via-http.csv', as: 'via_http', direct: true },
    { op: 'navigate', url: `${BASE}/popup` },
    { op: 'click', target: { role: 'button', name: 'Open payment' } },
    { op: 'waitTab', url: 'popup-page' },
    { op: 'waitForText', text: 'Payment window' },
    { op: 'closeTab' },
    { op: 'switchTab', url: '/popup' },
    { op: 'navigate', url: `${BASE}/redirect` },
    { op: 'click', target: { role: 'button', name: 'Save' } },
    { op: 'waitForText', text: 'Saving', gone: true },
    { op: 'waitUrl', contains: 'redirect-done' },
    { op: 'navigate', url: `${BASE}/canvas` },
    { op: 'click', x: 140, y: 250 },
    // Read the click BEFORE dragging: releasing a drag on the canvas fires a click event of its own.
    { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'click 0 at' }, as: 'canvas' },
    { op: 'mouse', action: 'down', x: 90, y: 300 },
    { op: 'mouse', action: 'move', x: 340, y: 300 },
    { op: 'mouse', action: 'up' },
    { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'drag from' }, as: 'drag' },
    { op: 'navigate', url: `${BASE}/keys` },
    { op: 'click', target: { role: 'textbox', name: 'Notes' } },
    { op: 'key', name: 'a', modifiers: [SELECT_ALL] },
    { op: 'extract', what: 'text', target: { role: 'paragraph', text: 'keydown ' }, as: 'pressed' },
  ];
  r = await call('outis_workflow_save', { name: 'e2e-tools', steps });
  check('the workflow with every new op passes validation', !r.error, r.text);
  r = await call('outis_workflow_run', { name: 'e2e-tools' });
  const out = JSON.parse(r.text.match(/Extracted: (.*)$/m)?.[1] ?? '{}');
  check('the workflow runs to the end', /finished all \d+ step/.test(r.text), r.text.slice(0, 600));
  check('waitResponse + writeData csv', out.csv && /Office keyboard,350000/.test(readFileSync(out.csv, 'utf8')) && /[\\/]exports[\\/]/.test(out.csv), out.csv);
  check('writeData xlsx is a zip file', out.xlsx && readFileSync(out.xlsx).subarray(0, 2).toString() === 'PK', out.xlsx);
  check('waitDownload hands over the new file path', out.downloaded && existsSync(out.downloaded) && out.downloaded !== dl, out.downloaded);
  check('http saveTo writes the raw body into the download folder', out.via_http && /Mechanical keyboard/.test(readFileSync(out.via_http, 'utf8')), out.via_http);
  check('workflow click x/y and mouse drag', out.canvas === 'click 0 at 100,50' && /^drag from 50 to 300/.test(out.drag ?? ''), `${out.canvas} / ${out.drag}`);
  check('workflow key with modifiers', out.pressed === `keydown ${SELECT_ALL} a`, out.pressed);

  // ---------- 8. Record the new actions, then replay the recording ----------
  await call('outis_record_start', {});
  await call('outis_navigate', { url: `${BASE}/canvas` });
  await call('outis_click', { x: 140, y: 250 });
  await call('outis_mouse', { action: 'down', x: 90, y: 300 });
  await call('outis_mouse', { action: 'move', x: 340, y: 300 });
  await call('outis_mouse', { action: 'up' });
  r = await call('outis_navigate', { url: `${BASE}/redirect` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Save')) });
  await call('outis_wait', { seconds: 10, url_contains: 'redirect-done' });
  r = await call('outis_navigate', { url: `${BASE}/popup` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'button', 'Open payment')) });
  await call('outis_tabs', { action: 'select', url: 'popup-page' });
  await call('outis_tabs', { action: 'close', index: 1 });
  r = await call('outis_navigate', { url: `${BASE}/keys` });
  await call('outis_click', { ref: asRef(refOf(r.text, 'textbox', 'Notes')) });
  await call('outis_press_key', { key: 'a', modifiers: [SELECT_ALL] });
  r = await call('outis_record_save', { name: 'e2e-tools-recorded', description: 'recorded by e2e-tools' });
  check('the recording saves', !r.error, r.text);
  r = await call('outis_workflow_show', { name: 'e2e-tools-recorded' });
  const recorded = r.text;
  check('recorded steps carry the new ops',
    /"op":\s*"click",\s*"x":\s*140/.test(recorded) && /"op":\s*"mouse"/.test(recorded) && /"op":\s*"waitUrl"/.test(recorded) &&
      /"op":\s*"switchTab",\s*"url":\s*"popup-page"/.test(recorded) && /"modifiers":\s*\[\s*"/.test(recorded),
    recorded.slice(0, 800));
  r = await call('outis_workflow_run', { name: 'e2e-tools-recorded' });
  check('the recording replays to the end', /finished all \d+ step/.test(r.text), r.text.slice(0, 600));
} catch (e) {
  check('no error outside the cases', false, e.stack);
} finally {
  await call('outis_stop_profile', {}).catch(() => {});
  await client.close();
}

const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} OK${bad.length ? ` — failing: ${bad.map((x) => x.label).join('; ')}` : ''}`);
process.exit(bad.length ? 1 : 0);
