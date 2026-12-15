// MCP tools that record, save, list and replay workflows (outis_record_*, outis_workflow_*), and the op reference
// outis_workflow_ops returns. Keep OP_REFERENCE in step with OPS and validate() in validate.mjs.
// Tool descriptions and errors go straight into the model's context: short, correct, in English, and a reminder that
// page content is untrusted. A new or renamed tool also goes in the tool table in docs/technical-guide.md and .agents/skills/outis/SKILL.md.
import * as z from 'zod/v4';
import { ToolError } from '../browser/browser.mjs';
import { Recorder, WorkflowError } from './workflow.mjs';
import { profile, READS_LOCAL, ACTS_ON_WEB, LIFECYCLE, text } from '../mcp/kit.mjs';
import { api, browserOf, recorders } from '../mcp/session.mjs';

// Op lookup table for outis_workflow_ops. Written in English because it goes straight into the context of the
// model, the same language as every other tool description here.
const OP_REFERENCE = `Every step is an object with an "op" field. Fields in [brackets] are optional.

TARGET — how a step says which element it means:
  {"role":"button","name":"Post"}         role + accessible name, exactly as the snapshot line shows
  {"role":"paragraph","text":"Total:"}    match the text inside instead, for elements with no name
  add "nth":1 to pick the 2nd of several identical matches (0-based)
  Targets may contain {{placeholders}}, so which element to act on can be a parameter.

NAVIGATION
  navigate {url}            back {}            forward {}         reload {}
  newTab {[url]}            closeTab {[index]}
  switchTab {index|url}                         url: the newest tab whose URL contains it — use it for popups
  waitTab {url, [timeoutMs]}                    wait for a tab whose URL contains url (a popup), then switch to it;
                                                a tab opened since the last click/key wins over an older match

PAGE ACTIONS
  click {target} | {x, y, [button], [double]}  x/y: viewport CSS px, only for things with no target (canvas, map);
                                                button "left" (default) | "right" | "middle"
  mouse {action, [x], [y]}                      action "down" | "move" | "up": press, glide (drags while held), release
  type {target, text, [clear], [submit]}        clear empties the field first; submit presses Enter after
  key {name, [modifiers]}                       e.g. "Enter", "Escape", "Tab", or a letter/digit with modifiers:
                                                {"name":"a","modifiers":["Control"]}; modifiers: Alt, Control, Meta, Shift
  hover {target}            focus {target}
  select {target, value|label}                  a <select> dropdown
  check {target, [checked]}                     checkbox / radio; checked defaults to true
  upload {target, paths}                        a file input; paths is one path or a list
  dragAndDrop {from, to}                        both are targets
  scroll {[target], [pixels], [direction]}      with target: scroll it into view; without: move a screen

WAITING — prefer these over sleep; they finish as soon as the page is ready.
  waitFor {target, [timeoutMs]}         wait until it appears
  waitGone {target, [timeoutMs]}        wait until it disappears (a spinner, a "Saving…" label)
  waitForText {text, [gone], [timeoutMs]}   wait until the text shows up anywhere on the page (gone:true — until it is gone)
  waitUrl {contains|notContains, [timeoutMs]}   wait for a redirect, e.g. after login or submit
  sleep {ms, [maxMs]}                   fixed pause; with maxMs it picks a random pause in that range

READING THE PAGE — each stores a value under "as", usable later as {{out.<as>}}.
  extract {as, [what], [target], [name]}   what: "text" (default) | "value" | "url" | "title" | "attribute"
                                           "attribute" also needs name, e.g. name:"href"
  extractAll {target, as, [what]}          every match, as a list — use an empty name to take all of a role
  screenshot {path, [target], [fullPage], [as]}   path is a bare file name; the image is saved, and
                                           "as" receives the saved path, never the image itself
  script {code, [target], [as]}            run JavaScript in the page; with target, "el" is that element
  waitResponse {url, [path], [as], [timeoutMs]}   wait for an XHR/fetch response whose URL contains url (newer
                                           than the previous waitResponse, or than the run start); "as" receives its
                                           JSON body, or one field of it with path — usually cleaner than scraping

DATA — values that do not come from the page.
  set {as, value}                          assign directly; value may contain {{placeholders}}
  loadData {path, as, [sheet]}             read a .csv / .tsv / .xlsx / .json / .jsonl file (max 100 MB) into a list of rows
  writeData {file, rows, [overwrite], [as]}   save rows (an object or a list) to a .csv / .tsv / .xlsx / .json /
                                           .jsonl / .txt file in the app's exports folder; file is a bare name;
                                           appends unless overwrite:true; "as" receives the saved path
  waitDownload {[as], [timeoutMs]}         wait for a new file in the profile's download folder to finish;
                                           "as" receives its path (usable by upload or loadData)
  http {url, as, [method], [headers], [body], [path], [statusAs], [direct], [saveTo]}
                                           call an API; path picks a field out of the JSON, e.g. "data.items.0.id";
                                           saveTo (a bare file name) saves the raw body into the profile's download
                                           folder (never overwriting: a taken name becomes "name (1).ext") and "as"
                                           receives the saved path
                                           addresses inside private networks are refused.
                                           It goes out through the SAME proxy as the browser, so the API call and
                                           the page share one exit IP; direct:true sends it from this machine instead

FLOW CONTROL — this is what lets one workflow cover many cases without asking a model.
  if {cond, steps, [else]}
  switch {on, cases:[{value, [is], steps}], [else]}
  loop {times, steps, [as]}                as = the loop counter, 0-based
  forEach {list, steps, [as], [indexAs]}   list is an array, usually "{{out.<name from loadData>}}"
  while {cond, steps, [maxLoops]}          maxLoops defaults to 1000 and always applies
  break {}    continue {}                  only inside loop / forEach / while

CONDITIONS (the "cond" field) — plain data, never an expression to evaluate:
  {"left":"{{out.status}}","is":"equals","right":"done"}
  is: equals, notEquals, contains, notContains, startsWith, endsWith, matches (regex),
      gt, gte, lt, lte, empty, notEmpty
  {"exists":TARGET} / {"missing":TARGET}   ask the page instead of a value; add timeoutMs to wait for it
  {"cookie":{"name":"c_user","domain":"facebook.com"}}   is that cookie set? (yes/no only, never its value)
  {"not":COND}  {"all":[COND,…]}  {"any":[COND,…]}

LOGIN — credentials are stored in the app and assigned to profiles; workflows never contain passwords.
  type {target, text:"{{cred.facebook.password}}"}   types the profile's assigned credential; the whole text
                                           must be the placeholder. Fields: username, password, totp (current 2FA code),
                                           or a custom field of that credential (e.g. api_key).
                                           Only typed on that service's own website; hidden from results.
  http {…, headers:{Authorization:"Bearer {{cred.openai.api_key}}"}, body:{…}}
                                           {{cred.…}} may also appear inside http headers/body (not url); sent only if the
                                           request URL is on the credential's allowed domains.
  ensureLogin {service, check, workflow, [detect], [verifyMs]}
                                           check is a COND that is true when already logged in (often a cookie
                                           condition). If false, runs the saved workflow named "workflow" (the login
                                           steps), then waits up to verifyMs (default 15000) for check to become true.
                                           detect maps a status to a COND, e.g. {"checkpoint":{"exists":TARGET}};
                                           statuses: checkpoint, captcha, needs_verification, wrong_password, disabled.
                                           Logins are capped per day and paused on wrong_password across all profiles.

VALUES
  {{name}}        a parameter the caller passes to outis_workflow_run
  {{out.name}}    produced by an earlier step's "as" — never passed in
  {{out.row.email}} / {{out.rows.0.email}}   walk into a row or a list

EXAMPLE — post one message per row of a spreadsheet, skipping rows already marked done:
[
  {"op":"loadData","path":"/data/posts.xlsx","as":"rows"},
  {"op":"forEach","list":"{{out.rows}}","as":"row","steps":[
    {"op":"if","cond":{"left":"{{out.row.status}}","is":"equals","right":"done"},"steps":[{"op":"continue"}]},
    {"op":"navigate","url":"https://example.test/compose"},
    {"op":"type","target":{"role":"textbox","name":"What's happening?"},"text":"{{out.row.message}}"},
    {"op":"click","target":{"role":"button","name":"Post"}},
    {"op":"waitGone","target":{"role":"button","name":"Posting…"}},
    {"op":"sleep","ms":3000,"maxMs":9000}
  ]}
]`;

/** Registers these tools on one MCP server; `tool(name, config, run, opts)` is the wrapper in src/mcp/mcp.mjs. */
export function registerWorkflowTools(tool) {
  // ---------- Workflow: do it once, replay forever ----------

  const workflowName = z
    .string()
    .min(1)
    .max(64)
    .describe('Workflow name: letters, digits, "_", "." and "-", e.g. "post-tweet".');

  tool(
    'outis_record_start',
    {
      title: 'Start recording a workflow',
      description:
        'Start recording what you do in this profile as a replayable workflow. After this, every outis_navigate, outis_click, outis_type, outis_press_key and outis_wait on this profile is appended as a step. ' +
        'Element refs are converted to role+name descriptions at record time, so the workflow still works after the page reloads. ' +
        'Do the task once, for real, with real values — do NOT type "{{placeholder}}" into the page: the site would search for that literal text, find nothing, and every screen after it would be wrong. ' +
        'Instead pass outis_type the real text plus param="name", and the step is recorded as {{name}} while the page receives the real value. Then call outis_record_save; outis_workflow_run fills the placeholders in.',
      inputSchema: z.strictObject({ profile }),
      annotations: LIFECYCLE,
    },
    async ({ profile }) => {
      const b = await browserOf(profile);
      recorders.set(profile, new Recorder(b));
      return `Recording workflow steps for "${profile}". Do the task once, then call outis_record_save with a name. Call outis_record_cancel to throw the recording away.`;
    },
    { temp: 'auto' },
  );

  tool(
    'outis_record_save',
    {
      title: 'Save the recorded workflow',
      description:
        'Stop recording and save the steps under a name, so outis_workflow_run can replay them without you. Overwrites a workflow of the same name.',
      inputSchema: z.strictObject({
        profile,
        name: workflowName,
        description: z.string().max(400).default('').describe('One line on what this workflow does.'),
      }),
      annotations: LIFECYCLE,
    },
    async ({ profile, name, description }) => {
      const rec = recorders.get(profile);
      if (!rec) throw new ToolError(`Nothing is being recorded for "${profile}". Call outis_record_start first.`);
      if (!rec.steps.length) throw new ToolError('No steps were recorded. Do the task first, then save.');
      recorders.delete(profile);
      let saved;
      try {
        saved = await api('PUT', `/workflows/${encodeURIComponent(name)}`, rec.toWorkflow(description));
      } catch (e) {
        throw e instanceof WorkflowError ? new ToolError(e.message) : e;
      }
      const params = saved.params.length ? `Placeholders to pass on each run: ${saved.params.join(', ')}.` : 'It takes no parameters.';
      return `Saved workflow "${name}" with ${saved.steps.length} step(s). ${params}\nReplay it with outis_workflow_run.`;
    },
  );

  tool(
    'outis_record_cancel',
    {
      title: 'Throw away the recording',
      description: 'Stop recording this profile and discard the steps collected so far.',
      inputSchema: z.strictObject({ profile }),
      annotations: LIFECYCLE,
    },
    async ({ profile }) => {
      const n = recorders.get(profile)?.steps.length ?? 0;
      recorders.delete(profile);
      return n ? `Discarded ${n} recorded step(s) for "${profile}".` : `Nothing was being recorded for "${profile}".`;
    },
  );

  tool(
    'outis_workflow_list',
    {
      title: 'List saved workflows',
      description:
        'List saved workflows with their description, number of steps and the placeholders each one needs (placeholders of the form out.x are produced by the workflow itself and are not listed). Check here FIRST when the user asks for a repetitive task: replaying a workflow is far cheaper and faster than driving the page step by step.',
      inputSchema: z.strictObject({}),
      annotations: READS_LOCAL,
    },
    async () => {
      const { workflows } = await api('GET', '/workflows');
      if (!workflows.length) return 'No workflows saved yet. Record one with outis_record_start.';
      return workflows
        .map((w) =>
          w.broken
            ? `- ${w.name}: BROKEN (${w.broken})`
            : `- ${w.name}: ${w.description || '(no description)'} | ${w.steps} step(s) | params: ${w.params.join(', ') || 'none'}`,
        )
        .join('\n');
    },
  );

  tool(
    'outis_workflow_show',
    {
      title: 'Show a workflow',
      description: 'Show the steps of a saved workflow as JSON, so you can check what it will do before running it, or edit it with outis_workflow_save.',
      inputSchema: z.strictObject({ name: workflowName }),
      annotations: READS_LOCAL,
    },
    async ({ name }) => JSON.stringify(await api('GET', `/workflows/${encodeURIComponent(name)}`), null, 2),
  );

  tool(
    'outis_workflow_run',
    {
      title: 'Replay a workflow',
      description:
        'Replay a saved workflow on a running profile, with no further decisions from you. Returns whatever the workflow extracted. Without "profile" it runs on this session\'s temporary profile, opening one if needed (no stored credentials there). ' +
        'If a step fails it stops there and returns the step number, the reason and a snapshot of the page — read those and either fix the workflow with outis_workflow_save, or finish the task by hand from that point. ' +
        'It performs real actions (posting, sending, buying), so only run a workflow the user asked for.',
      inputSchema: z.strictObject({
        profile,
        name: workflowName,
        params: z
          // Do not force it to a string: a workflow using forEach needs to receive a whole array of data rows.
          .record(z.string(), z.unknown())
          .default({})
          .describe('Values for the {{placeholders}} the workflow asks for. {{out.x}} placeholders are filled by the workflow itself from an earlier extract step — never pass those.'),
      }),
      annotations: ACTS_ON_WEB,
    },
    async ({ profile, name, params }) => {
      const r = await api('POST', `/profiles/${encodeURIComponent(profile)}/workflows/${encodeURIComponent(name)}/run`, { params });
      const got = Object.keys(r.extracted ?? {}).length ? `\nExtracted: ${JSON.stringify(r.extracted)}` : '';
      if (r.ok) return `Workflow "${name}" finished all ${r.log.length} step(s).${got}`;
      return (
        `Workflow "${name}" stopped at step ${r.at ?? r.failedAt} (${r.failedStep?.op}): ${r.error}${got}\n\n` +
        `Step that failed: ${JSON.stringify(r.failedStep)}\n\nPage now:\n${r.snapshot ?? '(no snapshot)'}`
      );
    },
    { temp: 'auto' },
  );

  tool(
    'outis_workflow_save',
    {
      title: 'Write a workflow by hand',
      description:
        'Create or overwrite a workflow from steps you write yourself — use this to fix a workflow that broke, or to build one without recording. ' +
        'Call outis_workflow_ops FIRST for the full list of operations and their fields; it also covers conditions, loops and reading CSV/Excel/HTTP data. ' +
        'In short: a target is {role, name, nth?} exactly as shown in a snapshot line, e.g. {"role":"button","name":"Post"}, and {role, text} reaches an element with no accessible name. ' +
        'Put {{placeholders}} anywhere a value changes between runs, INCLUDING inside a target, so you can parameterise which element to act on. ' +
        'A step with as:"x" makes its value available to every LATER step as {{out.x}} — that is how one screen feeds the next; those are never passed in.',
      inputSchema: z.strictObject({
        name: workflowName,
        description: z.string().max(400).default(''),
        steps: z.array(z.record(z.string(), z.unknown())).min(1).max(500).describe('The steps, in order.'),
      }),
      annotations: LIFECYCLE,
    },
    async ({ name, description, steps }) => {
      const saved = await api('PUT', `/workflows/${encodeURIComponent(name)}`, { description, steps });
      return `Saved workflow "${name}" with ${saved.steps.length} step(s). Params: ${saved.params.join(', ') || 'none'}.`;
    },
  );

  // The op lookup table is kept OUT of the description of outis_workflow_save. Putting the whole table in the description makes every
  // session pay for it, including sessions that never hand-write a workflow — and those are the
  // majority. Kept apart, it costs only when someone really writes one.
  tool(
    'outis_workflow_ops',
    {
      title: 'Workflow operation reference',
      description:
        'The full list of operations outis_workflow_save accepts, with their fields: page actions, waits, data extraction, reading CSV/Excel/JSON files, HTTP calls, and flow control (if, switch, loop, forEach, while, break, continue). Read this before writing or editing a workflow by hand.',
      inputSchema: z.strictObject({}),
      annotations: READS_LOCAL,
    },
    async () => OP_REFERENCE,
  );

  tool(
    'outis_workflow_delete',
    {
      title: 'Delete a workflow',
      description: 'Delete a saved workflow. The profiles it ran against are not touched.',
      inputSchema: z.strictObject({ name: workflowName }),
      annotations: LIFECYCLE,
    },
    async ({ name }) => {
      await api('DELETE', `/workflows/${encodeURIComponent(name)}`);
      return `Deleted workflow "${name}".`;
    },
  );
}
