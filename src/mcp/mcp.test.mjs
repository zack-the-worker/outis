// Test the MCP server with the official client, without opening a browser. Run: node --test src/mcp/mcp.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { renderAxTree } from '../browser/browser.mjs';
import { OPS, COMPARISONS, validate } from '../workflow/workflow.mjs';

let client, dataDir;
const textOf = (r) => r.content.map((c) => c.text).join('\n');

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'sb-mcp-test-'));
  mkdirSync(join(dataDir, 'profiles', 'fingerprint-chromium', 'demo'), { recursive: true });
  // A profile on an external engine the user registered: the model is told whose browser it is.
  writeFileSync(join(dataDir, 'ext-bin'), '');
  writeFileSync(join(dataDir, 'engines.json'), JSON.stringify({ extb: { label: 'Ext B', bin: join(dataDir, 'ext-bin'), args: [], platforms: ['macos', 'windows', 'linux'] } }));
  writeFileSync(join(dataDir, 'profiles.json'), JSON.stringify({ 'ext-demo': { engine: 'extb', name: 'Shop | US' } }));
  const port = await new Promise((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
  client = new Client({ name: 'mcp-test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, 'mcp.mjs')],
      env: { ...getDefaultEnvironment(), OUTIS_DATA_DIR: dataDir, PORT: String(port), OUTIS_FP_AUTO_INSTALL: '0' },
      stderr: 'ignore',
    }),
  );
});
after(async () => {
  await client.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('the server reports the app version in the MCP handshake', async () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
  assert.deepEqual(client.getServerVersion(), { name: 'outis', version: pkg.version }, 'a client must see which Outis build it talks to');
});

test('declares all the tools, with descriptions, annotations and schemas', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'outis_check', 'outis_click', 'outis_credential_status', 'outis_downloads', 'outis_drag', 'outis_go_back', 'outis_hover',
    'outis_list_profiles', 'outis_mouse', 'outis_navigate', 'outis_network', 'outis_press_key', 'outis_read_page', 'outis_record_cancel', 'outis_record_save', 'outis_record_start',
    'outis_run_script', 'outis_screenshot', 'outis_scroll', 'outis_select', 'outis_snapshot',
    'outis_start_profile', 'outis_stop_profile', 'outis_tabs', 'outis_type', 'outis_upload', 'outis_wait',
    'outis_workflow_delete', 'outis_workflow_list', 'outis_workflow_ops', 'outis_workflow_run', 'outis_workflow_save',
    'outis_workflow_show',
  ]);
  for (const t of tools) {
    assert.ok(t.title && t.description.length > 40, t.name);
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean', t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
  }
  const click = tools.find((t) => t.name === 'outis_click');
  // ref OR x/y: a canvas, a map or a captcha-free custom widget has no ref, only a place on the screen.
  assert.equal(click.inputSchema.required, undefined);
  assert.deepEqual(Object.keys(click.inputSchema.properties).sort(), ['button', 'double', 'profile', 'ref', 'x', 'y']);
  // A ref accepts both a number (an element of the tab) and "f1-42" (an element inside an iframe of another origin).
  assert.match(click.inputSchema.properties.ref.description, /\[ref=…\]/);
  assert.match(click.inputSchema.properties.ref.description, /f1-42/);
  assert.equal(click.annotations.destructiveHint, true);
  assert.equal(tools.find((t) => t.name === 'outis_snapshot').annotations.readOnlyHint, true);
});

test('outis_list_profiles sees the profiles on disk', async () => {
  const r = await client.callTool({ name: 'outis_list_profiles', arguments: {} });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /^- demo: stopped \| proxy none/m);
  assert.match(textOf(r), /^- ext-demo: stopped \| name "Shop \| US" \| engine extb \(external, managed by the user\)/m);
  assert.doesNotMatch(textOf(r), /- demo:[^\n]*engine/, 'the default engine is not worth a word');
  assert.doesNotMatch(textOf(r), /- demo:[^\n]*name /, 'a name equal to the id is not repeated');
  // The user says the name, the tools take the id: the model has to be told which is which.
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_snapshot');
  assert.match(t.inputSchema.properties.profile.description, /id.*not its name/i);
});

test('a tool call marks this data folder as used by an AI app, so the app stops asking to install MCP', async () => {
  await client.callTool({ name: 'outis_list_profiles', arguments: {} });
  assert.ok(existsSync(join(dataDir, '.mcp-seen')));
});

test('acting on a profile that is not open: an error with how to fix it', async () => {
  const r = await client.callTool({ name: 'outis_snapshot', arguments: { profile: 'demo' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not running.*outis_start_profile/);
});

test('a profile that does not exist: the error points to outis_list_profiles', async () => {
  const r = await client.callTool({ name: 'outis_navigate', arguments: { profile: 'missing', url: 'https://example.com' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /outis_list_profiles/);
});

test('bad parameters are rejected before running', async () => {
  for (const args of [{ profile: 'demo', ref: 'abc' }, { profile: 'demo', ref: 3, la: 1 }, { profile: 'demo', ref: -1 }, { profile: 'demo', x: -1, y: 5 }, { profile: 'demo', x: 1, y: 2, button: 'side' }]) {
    const r = await client.callTool({ name: 'outis_click', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /validation|Invalid/i, JSON.stringify(args));
  }
  const key = await client.callTool({ name: 'outis_press_key', arguments: { profile: 'demo', key: 'F13' } });
  assert.equal(key.isError, true);
});

test('outis_scroll: no parameter is required, it can scroll a distance or to an element', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_scroll');
  assert.equal(t.inputSchema.required, undefined);
  assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['direction', 'pixels', 'profile', 'ref']);
  // The model must know this is a real wheel event, not a jump to somewhere else.
  assert.match(t.description, /wheel/i);
  // The general guidance must mention scrolling: a snapshot only sees the part of the page that has been built, and without the mention the model
  // reads only the first screen. Also catch "NaN", because concatenating strings with a missing + produces exactly that word.
  const instructions = client.getInstructions();
  assert.match(instructions, /outis_scroll/);
  assert.doesNotMatch(instructions, /NaN/);
});

test('outis_scroll: a profile that is not open is told to open first', async () => {
  const r = await client.callTool({ name: 'outis_scroll', arguments: { profile: 'demo', direction: 'down' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not running[\s\S]*outis_start_profile/);
});

test('outis_scroll: bad parameters are rejected before running', async () => {
  for (const args of [
    { profile: 'demo', direction: 'sideways' },
    { profile: 'demo', pixels: 0 },
    { profile: 'demo', pixels: 1.5 },
    { profile: 'demo', lung: true },
  ]) {
    const r = await client.callTool({ name: 'outis_scroll', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /validation|Invalid/i, JSON.stringify(args));
  }
});

test('renderAxTree: assigns refs to actionable elements, merges text, drops meaningless buttons', () => {
  const n = (nodeId, role, name, extra = {}) => ({ nodeId, role: { value: role }, name: { value: name }, ...extra });
  const out = renderAxTree([
    n('1', 'RootWebArea', 'Demo', { childIds: ['2', '4', '6', '8', '10'] }),
    n('2', 'heading', 'Sign in', { childIds: ['3'], properties: [{ name: 'level', value: { value: 1 } }] }),
    n('3', 'StaticText', 'Sign in'),
    n('4', 'paragraph', '', { childIds: ['5'] }),
    n('5', 'StaticText', 'Enter   email\n to continue'),
    n('6', 'generic', '', { childIds: ['7'] }),
    n('7', 'textbox', 'Email', { backendDOMNodeId: 21, value: { value: 'a@b.c' }, properties: [{ name: 'required', value: { value: true } }] }),
    n('8', 'button', 'Continue', { backendDOMNodeId: 22, properties: [{ name: 'disabled', value: { value: false } }] }),
    n('9', 'link', 'hidden', { ignored: true, backendDOMNodeId: 23 }),
    n('10', 'link', 'Forgot password', { backendDOMNodeId: 24, childIds: ['9'] }),
  ]);
  assert.equal(out, [
    '- heading "Sign in" [level=1]',
    '- paragraph: Enter email to continue',
    '- textbox "Email" value="a@b.c" [required] [ref=21]',
    '- button "Continue" [ref=22]',
    '- link "Forgot password" [ref=24]',
  ].join('\n'));
});

test('workflow via MCP: save by hand, list, view, delete', async () => {
  const empty = await client.callTool({ name: 'outis_workflow_list', arguments: {} });
  assert.match(textOf(empty), /No workflows saved yet/);

  const saved = await client.callTool({
    name: 'outis_workflow_save',
    arguments: {
      name: 'post-article',
      description: 'Post to the fake page',
      steps: [
        { op: 'navigate', url: 'https://x.test/compose' },
        { op: 'type', target: { role: 'textbox', name: 'Content' }, text: '{{post_body}}' },
        { op: 'click', target: { role: 'button', name: 'Post' } },
      ],
    },
  });
  assert.ok(!saved.isError, textOf(saved));
  assert.match(textOf(saved), /3 step\(s\). Params: post_body/);

  const list = await client.callTool({ name: 'outis_workflow_list', arguments: {} });
  assert.match(textOf(list), /- post-article: Post to the fake page \| 3 step\(s\) \| params: post_body/);

  const shown = JSON.parse(textOf(await client.callTool({ name: 'outis_workflow_show', arguments: { name: 'post-article' } })));
  assert.deepEqual(shown.steps[2], { op: 'click', target: { role: 'button', name: 'Post' } });

  await client.callTool({ name: 'outis_workflow_delete', arguments: { name: 'post-article' } });
  assert.match(textOf(await client.callTool({ name: 'outis_workflow_list', arguments: {} })), /No workflows saved yet/);
});

test('workflow via MCP: a bad step is rejected with a readable reason', async () => {
  const r = await client.callTool({
    name: 'outis_workflow_save',
    arguments: { name: 'broken', steps: [{ op: 'click' }] },
  });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /"target"/);
});

test('workflow via MCP: a missing name only points to outis_workflow_list', async () => {
  const r = await client.callTool({ name: 'outis_workflow_show', arguments: { name: 'missing' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /outis_workflow_list/);
});

test('workflow via MCP: a profile that is not open is told to open first, the workflow is not blamed', async () => {
  const r = await client.callTool({
    name: 'outis_workflow_run',
    arguments: { profile: 'demo', name: 'missing', params: {} },
  });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /outis_start_profile/);
});

test('record: saving without recording turned on clearly says to turn it on first', async () => {
  const r = await client.callTool({ name: 'outis_record_save', arguments: { profile: 'demo', name: 'x' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /outis_record_start/);
});

// A bug met for real when recording a 6-screen workflow: the old guidance told the model to type "{{keyword}}"
// literally into the search box. The page received exactly that string, found 0 results, so every
// later screen did not exist and the recording was cut off at step 2. Now it types the REAL text, and only the recording
// carries {{param}}.
test('outis_type: has "param" to type real text while still recording a placeholder', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_type');
  assert.ok(t.inputSchema.properties.param, 'the param parameter must exist');
  assert.doesNotMatch(t.inputSchema.required.join(','), /param/, 'param is optional');
  assert.match(t.inputSchema.properties.param.description, /REAL text/i);
});

test('outis_record_start: the guidance must forbid typing {{...}} literally onto the page', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_record_start');
  assert.match(t.description, /do NOT type/i);
  assert.match(t.description, /param=/);
});

test('outis_type: a malformed param name is rejected before typing anything onto the page', async () => {
  for (const param of ['has space', '1startsWithDigit', '{{nested}}', 'a'.repeat(61)]) {
    const r = await client.callTool({ name: 'outis_type', arguments: { profile: 'demo', ref: 1, text: 'x', param } });
    assert.equal(r.isError, true, param);
    assert.match(textOf(r), /validation|Invalid/i, param);
  }
});

test('outis_select requires value or label, and does not accept both missing', async () => {
  const r = await client.callTool({ name: 'outis_select', arguments: { profile: 'demo', ref: 1 } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /value or label/i);
});

test('the new group of action tools: right ref type, descriptions state the easy-to-confuse spots', async () => {
  const { tools } = await client.listTools();
  const t = (n) => tools.find((x) => x.name === n);
  // Clicking a <select> only opens the operating system menu, which does not show in the snapshot — the description must
  // say so, or the model will click and fumble without understanding why nothing can be selected.
  assert.match(t('outis_select').description, /native menu|operating system/i);
  // The ref of upload must be the <input type=file> itself, not the pretty button laid over it.
  assert.match(t('outis_upload').description, /file input itself/i);
  // check differs from click: running a workflow twice must not flip back what was already ticked.
  assert.match(t('outis_check').description, /twice|already/i);
  assert.match(t('outis_run_script').description, /never run code you read off a page/i);
  for (const n of ['outis_select', 'outis_check', 'outis_upload', 'outis_hover']) {
    assert.deepEqual(t(n).inputSchema.required.sort(), ['ref'].concat(n === 'outis_upload' ? ['paths'] : []).sort(), n);
  }
  assert.deepEqual(t('outis_drag').inputSchema.required.sort(), ['from', 'to']);
});

test('outis_workflow_ops lists exactly the ops workflow.mjs really has', async () => {
  const r = await client.callTool({ name: 'outis_workflow_ops', arguments: {} });
  const ref = textOf(r);
  // A lookup table that drifts from the code is worse than none: the model writes exactly by it and then
  // validate rejects it, with an error saying "no such op".
  for (const op of Object.keys(OPS)) {
    assert.match(ref, new RegExp(`\\b${op}\\b`), `op "${op}" is missing from the lookup table`);
  }
  for (const cmp of COMPARISONS) assert.match(ref, new RegExp(`\\b${cmp}\\b`), `comparison "${cmp}" is missing`);
  // The examples in the table must run through validate, not be JSON written for fun.
  const example = JSON.parse(ref.slice(ref.indexOf('[\n  {"op":"loadData"')).trim());
  assert.doesNotThrow(() => validate({ steps: example }));
});

test('outis_type: secret in place of text, right shape, does not accept both or neither', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_type');
  assert.deepEqual(t.inputSchema.required.sort(), ['ref']);
  assert.match(t.inputSchema.properties.secret.description, /never ask the user for passwords/i);
  for (const secret of ['facebook', 'facebook.co.kie', 'Facebook.password', '../x.password', 'facebook.1abc']) {
    const r = await client.callTool({ name: 'outis_type', arguments: { profile: 'demo', ref: 1, secret } });
    assert.equal(r.isError, true, secret);
    assert.match(textOf(r), /validation|Invalid/i, secret);
  }
  for (const args of [{ text: 'a', secret: 'facebook.password' }, {}]) {
    const r = await client.callTool({ name: 'outis_type', arguments: { profile: 'demo', ref: 1, ...args } });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /exactly one of text or secret/);
  }
});

test('outis_credential_status: status/service right shape, tells it to report only what is seen', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_credential_status');
  assert.deepEqual(t.inputSchema.required.sort(), ['service', 'status']);
  assert.match(t.description, /never on a guess/i);
  assert.match(t.description, /EVERY profile/);
  for (const args of [{ status: 'la-lung', service: 'facebook' }, { status: 'logged_in', service: 'Facebook' }, { status: 'logged_in', service: 'a.b' }]) {
    const r = await client.callTool({ name: 'outis_credential_status', arguments: { profile: 'demo', ...args } });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /validation|Invalid/i);
  }
  const sbType = (await client.listTools()).tools.find((x) => x.name === 'outis_type');
  assert.match(sbType.description, /outis_credential_status/);
});

// --- Temp profile ------------------------------------------------------------------------------
// Does not open a real Chrome: only checks the wiring and the guidance to the model.

test('temp profile: "profile" is optional in every tool, the description says leaving it empty uses a temp profile', async () => {
  const { tools } = await client.listTools();
  const takesProfile = tools.filter((t) => t.inputSchema.properties?.profile);
  assert.ok(takesProfile.length > 20);
  for (const t of takesProfile) {
    assert.ok(!(t.inputSchema.required ?? []).includes('profile'), t.name);
    assert.match(t.inputSchema.properties.profile.description, /temporary/, t.name);
  }
  const start = tools.find((t) => t.name === 'outis_start_profile');
  assert.deepEqual(Object.keys(start.inputSchema.properties).sort(), ['engine', 'fpPlatform', 'fresh', 'headless', 'locale', 'profile', 'proxyId', 'reopen', 'timezone']);
  assert.match(start.inputSchema.properties.engine.description, /Temporary profile only/);
  assert.match(start.description, /TEMPORARY/);
  assert.match(client.getInstructions(), /does NOT name a profile/);
});

test('temp profile: a read/act tool with profile empty when the session has no temp profile -> shows the way, does not open one', async () => {
  for (const name of ['outis_snapshot', 'outis_stop_profile']) {
    const r = await client.callTool({ name, arguments: {} });
    assert.equal(r.isError, true, name);
    assert.match(textOf(r), /no temporary profile open.*outis_navigate/s, name);
  }
});

test('temp profile: temp options alongside a saved profile are rejected', async () => {
  const r = await client.callTool({ name: 'outis_start_profile', arguments: { profile: 'demo', proxyId: 'vn-1' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /only apply to a temporary profile/);
});

test('temp profile: an engine that is not registered -> an error from the Local API, nothing is opened', async () => {
  const r = await client.callTool({ name: 'outis_start_profile', arguments: { engine: 'nope' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /No engine "nope"/);
});

test('temp profile: a proxyId not in the store -> an error from the Local API, nothing is opened', async () => {
  const r = await client.callTool({ name: 'outis_start_profile', arguments: { proxyId: 'missing' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /missing/);
  const listed = await client.callTool({ name: 'outis_list_profiles', arguments: {} });
  assert.doesNotMatch(textOf(listed), /tmp-/);
});

// --- guidance for Local API errors -------------------------------------------------

test('temp profile already deleted: the error says clearly it is gone, tells it to leave profile empty to get a new one', async () => {
  const r = await client.callTool({ name: 'outis_snapshot', arguments: { profile: 'tmp-deadbeef' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /temporary profile no longer exists.*Omit "profile"/s);
});

test('outis_workflow_run: a profile that does not exist points at both places to check', async () => {
  const r = await client.callTool({ name: 'outis_workflow_run', arguments: { profile: 'missing', name: 'wf-missing' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /outis_list_profiles/);
});

test('outis_credential_status: a profile with no credential assigned for that service has nothing to record', async () => {
  const r = await client.callTool({
    name: 'outis_credential_status',
    arguments: { profile: 'demo', service: 'facebook', status: 'logged_in' },
  });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /"demo" has no facebook credential assigned/);
});

test('outis_stop_profile: a profile already stopped is safe to call again, returns the status', async () => {
  const r = await client.callTool({ name: 'outis_stop_profile', arguments: { profile: 'demo' } });
  assert.ok(!r.isError, textOf(r));
  assert.match(textOf(r), /^Stopped\.\n- demo: stopped/);
});

test('outis_start_profile: headless is offered for saved and temporary profiles alike', async () => {
  const { tools } = await client.listTools();
  const start = tools.find((t) => t.name === 'outis_start_profile');
  assert.equal(start.inputSchema.properties.headless.type, 'boolean');
  // The model has to know there is no window for the user to look at, and that switching mode needs a stop first.
  assert.match(start.inputSchema.properties.headless.description, /no window/i);
  assert.match(start.inputSchema.properties.headless.description, /stop/i);
});

test('outis_start_profile: reopen hands a headless run stuck on a checkpoint to a person, saved profiles only', async () => {
  const { tools } = await client.listTools();
  const start = tools.find((t) => t.name === 'outis_start_profile');
  // The model must know when to reach for it, that the page is kept, and what is lost.
  assert.match(start.inputSchema.properties.reopen.description, /checkpoint/i);
  assert.match(start.inputSchema.properties.reopen.description, /same page/i);
  assert.match(start.inputSchema.properties.reopen.description, /not submitted/i);
  for (const args of [{ profile: 'demo', reopen: true }, { reopen: true, headless: false }]) {
    const r = await client.callTool({ name: 'outis_start_profile', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /reopen needs "profile" and "headless"/, JSON.stringify(args));
  }
});

test('outis_start_profile: fresh is only for temp profiles', async () => {
  const r = await client.callTool({ name: 'outis_start_profile', arguments: { profile: 'demo', fresh: true } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /only apply to a temporary profile/);
});

test('outis_click: needs exactly one of ref or x+y, said before touching the browser', async () => {
  for (const args of [{ profile: 'demo' }, { profile: 'demo', x: 10 }, { profile: 'demo', ref: 3, x: 10, y: 10 }]) {
    const r = await client.callTool({ name: 'outis_click', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /either ref, or both x and y/, JSON.stringify(args));
  }
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_click');
  // The model must know where x/y come from, or it reads them off a downscaled screenshot and misses.
  assert.match(t.description, /outis_screenshot/);
  assert.match(t.description, /CSS px/);
});

test('outis_mouse: press, move and release by coordinates; the description rules out captcha puzzles', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_mouse');
  assert.deepEqual(t.inputSchema.required, ['action']);
  assert.deepEqual(t.inputSchema.properties.action.enum, ['down', 'move', 'up']);
  assert.match(t.description, /captcha/i);
  const r = await client.callTool({ name: 'outis_mouse', arguments: { profile: 'demo', action: 'move' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /"move" needs x and y/);
});

test('outis_press_key: shortcuts with modifiers, single letters allowed', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_press_key');
  assert.deepEqual(t.inputSchema.properties.modifiers.items.enum, ['Alt', 'Control', 'Meta', 'Shift']);
  for (const args of [{ profile: 'demo', key: 'ab' }, { profile: 'demo', key: 'a', modifiers: ['Hyper'] }]) {
    const r = await client.callTool({ name: 'outis_press_key', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /validation|Invalid/i, JSON.stringify(args));
  }
  // A letter with a modifier reaches the browser layer (which then says the profile is not running).
  const ok = await client.callTool({ name: 'outis_press_key', arguments: { profile: 'demo', key: 'a', modifiers: ['Control'] } });
  assert.match(textOf(ok), /not running/);
});

test('outis_wait: can wait for a condition instead of a fixed time, at most one condition', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_wait');
  assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['profile', 'seconds', 'text', 'text_gone', 'url_contains', 'url_not_contains']);
  assert.deepEqual(t.inputSchema.required, ['seconds']);
  const r = await client.callTool({ name: 'outis_wait', arguments: { profile: 'demo', seconds: 5, text: 'a', url_contains: 'b' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /at most one of/);
});

test('outis_tabs: select by url and wait for a tab (a popup that opens late)', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_tabs');
  assert.deepEqual(t.inputSchema.properties.action.enum, ['list', 'new', 'select', 'close', 'wait']);
  assert.ok(t.inputSchema.properties.url);
  for (const args of [{ profile: 'demo', action: 'wait' }, { profile: 'demo', action: 'select', index: 1, url: 'x' }]) {
    const r = await client.callTool({ name: 'outis_tabs', arguments: args });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(textOf(r), /needs (a url|an index or a url, not both)/, JSON.stringify(args));
  }
});

test('outis_downloads: lists the profile download folder, also when the browser is not running', async () => {
  const r = await client.callTool({ name: 'outis_downloads', arguments: { profile: 'demo' } });
  assert.ok(!r.isError, textOf(r));
  // The path matters: it is what the model passes to outis_upload or loadData next.
  assert.match(textOf(r), /downloads[\\/]demo/);
  assert.match(textOf(r), /No files yet/);
});

test('outis_network: reads captured XHR/fetch responses; untrusted, needs a running profile', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_network');
  assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['id', 'limit', 'path', 'profile', 'url_contains', 'wait_seconds']);
  assert.match(t.description, /untrusted/i);
  const r = await client.callTool({ name: 'outis_network', arguments: { profile: 'demo' } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /not running/);
});

test('outis_screenshot: the caption explains how image pixels map to click coordinates', async () => {
  const t = (await client.listTools()).tools.find((x) => x.name === 'outis_screenshot');
  assert.match(t.description, /outis_click/);
});

test('outis_downloads wait_seconds: a download that finished BEFORE the call still counts, once', async () => {
  // A small file is often complete by the time the model asks; reporting "no new download" then sends the model
  // clicking the link again. "New" means: not shown by an earlier outis_downloads call.
  const dir = join(dataDir, 'downloads', 'demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'report.csv'), 'a,b\r\n1,2\r\n');
  const first = await client.callTool({ name: 'outis_downloads', arguments: { profile: 'demo', wait_seconds: 1 } });
  assert.ok(!first.isError, textOf(first));
  assert.doesNotMatch(textOf(first), /No new download/);
  assert.match(textOf(first), /report\.csv[^\n]*\(new\)/);
  const again = await client.callTool({ name: 'outis_downloads', arguments: { profile: 'demo', wait_seconds: 1 } });
  assert.match(textOf(again), /No new download finished within 1 s/);
  assert.doesNotMatch(textOf(again), /\(new\)/);
});

test('outis_click: a ref click with the DEFAULT button/double is accepted; only a real x/y-only option is refused', async () => {
  // Models often fill optional fields with their defaults; refusing those costs a pointless retry.
  const ok = await client.callTool({ name: 'outis_click', arguments: { profile: 'demo', ref: 3, button: 'left', double: false } });
  assert.match(textOf(ok), /not running/);
  const bad = await client.callTool({ name: 'outis_click', arguments: { profile: 'demo', ref: 3, button: 'right' } });
  assert.equal(bad.isError, true);
  assert.match(textOf(bad), /apply to an x\/y click only/);
});
