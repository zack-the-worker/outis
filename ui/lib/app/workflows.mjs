// The Workflows view: list, review the steps, run, delete.
import { html, mount } from '../html.mjs';
import { Button, EmptyState, Field, IconButton, MetaRow, PageHeader, Pill, Spinner, showToast } from '../components.mjs';
import { CheckRow, CheckSummary } from '../app-components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state, byId, nameOf } from './state.mjs';
import { pageOf, typingIn, ListSearch, Pager, NoMatch } from './listing.mjs';
import { openConfirm, closeModal, showModal } from './modal.mjs';
import { render } from './render.mjs';

// -----------------------------------------------------------------------------
// View: Workflows
//
// A workflow is a recorded sequence of actions (see workflow.mjs). An agent records it once
// through MCP and replays it forever; this screen lets the user review what exists, run it by hand
// on an open profile, and delete what is no longer used.
// -----------------------------------------------------------------------------

export async function loadWorkflows() {
  state.workflowsError = null;
  try {
    state.workflows = await api.listWorkflows();
  } catch (e) {
    state.workflows = [];
    state.workflowsError = e.message;
  }
  render(); // always redraw: the number on the Workflow menu item also reads from this list
}

export function WorkflowCard(w) {
  if (w.broken) {
    return html`<article class="spatial-card rounded-panel p-4 space-y-2">
      <h3 class="text-body font-semibold text-ink font-mono">${w.name}</h3>
      ${MetaRow({ icon: 'alert-circle', text: t('Broken file — {0}', w.broken), tone: 'error' })}
      ${Button({
        label: t('Delete'),
        variant: 'stop',
        size: 'sm',
        attrs: { 'data-action': 'wf-delete', 'data-name': w.name },
      })}
    </article>`;
  }

  return html`<article class="spatial-card rounded-panel p-4 flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-body font-semibold text-ink font-mono truncate">${w.name}</h3>
        <p class="text-sm text-ink-2 mt-0.5 line-clamp-2">${w.description || t('No description')}</p>
      </div>
      ${Pill({ label: t('{0} steps', w.steps), tone: 'neutral' })}
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      ${w.params.length
        ? w.params.map((x) => Pill({ label: `{{${x}}}`, tone: 'warn', class: 'font-mono' }))
        : html`<span class="text-xs text-ink-3">${t('No parameters')}</span>`}
    </div>

    <div class="pt-2 mt-auto border-t border-line">
      <p class="text-xs text-ink-3 mb-2">${w.updatedAt ? t('Edit {0}', api.relativeTime(w.updatedAt)) : ''}</p>
      <div class="flex items-center justify-end gap-2">
        ${Button({
          label: t('View steps'),
          variant: 'secondary',
          size: 'sm',
          attrs: { 'data-action': 'wf-steps', 'data-name': w.name },
        })}
        ${Button({
          label: t('Run'),
          variant: 'primary',
          size: 'sm',
          icon: 'play',
          attrs: { 'data-action': 'wf-run', 'data-name': w.name },
        })}
        ${IconButton({
          icon: 'trash-2',
          label: t('Delete {0}', w.name),
          variant: 'secondary',
          size: 'sm',
          attrs: { 'data-action': 'wf-delete', 'data-name': w.name },
        })}
      </div>
    </div>
  </article>`;
}

export function renderWorkflows() {
  if (!typingIn('workflows')) {
    mount(
      '#workflowsHeader',
      PageHeader({
        title: t('Workflows'),
        description: t('Recorded steps, replayable without asking the model again'),
        actions: html`${state.workflows?.length ? ListSearch('workflows', t('Search workflows…')) : null}
        ${Button({ label: t('Reload'), icon: 'refresh-cw', attrs: { 'data-action': 'wf-reload' } })}`,
      }),
    );
  }

  if (state.workflows === null) {
    return mount('#workflowsList', html`<p class="col-span-full text-body text-ink-3 py-10 text-center">${t('Loading…')}</p>`);
  }

  if (state.workflowsError) {
    return mount(
      '#workflowsList',
      html`<div class="col-span-full pill-error rounded-tile px-3.5 py-3 text-sm">${state.workflowsError}</div>`,
    );
  }

  const r = pageOf('workflows', state.workflows, (w) => [w.name, w.description, w.params]);
  mount(
    '#workflowsList',
    html`${r.items.length
      ? html`${r.items.map(WorkflowCard)}${Pager('workflows', r)}`
      : state.workflows.length
        ? NoMatch('workflows')
        : EmptyState({
          icon: 'repeat',
          title: t('No workflows recorded'),
          description:
            t('Have the assistant do it once over MCP, then call outis_record_start / outis_record_save. Next time it replays without thinking it through again.'),
        })}`,
  );
}

export async function openWorkflowSteps(name) {
  showModal({
    id: 'wf-steps',
    title: name,
    body: html`<div class="py-8 flex justify-center">${Spinner('w-5 h-5')}</div>`,
    footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
  });
  let wf;
  try {
    wf = await api.getWorkflow(name);
  } catch (e) {
    return showModal({
      id: 'wf-steps',
      title: name,
      body: html`<div class="pill-error rounded-tile px-3.5 py-3 text-sm">${e.message}</div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }

  showModal({
    id: 'wf-steps',
    title: name,
    description: wf.description || t('{0} steps', wf.steps.length),
    body: html`<ol class="space-y-1.5 max-h-[52vh] overflow-y-auto">
      ${wf.steps.map(
        (st, i) => html`<li class="spatial-recessed rounded-tile px-3 py-2 flex items-start gap-2.5">
          <span class="text-xs text-ink-3 tabular-nums pt-0.5 w-5 shrink-0">${i + 1}</span>
          <span class="text-sm text-ink font-mono break-all">${stepText(st)}</span>
        </li>`,
      )}
    </ol>`,
    footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
  });
}

/** One step written as a single human-readable line, not raw JSON. */
export function stepText(st) {
  const targetText = st.target ? `${st.target.role} "${st.target.name}"${st.target.nth ? ` #${st.target.nth + 1}` : ''}` : '';
  switch (st.op) {
    case 'navigate':
      return t('open {0}', st.url);
    case 'click':
      return t('click {0}', targetText);
    case 'type':
      return t('type "{0}" into {1}{2}', st.text, targetText, st.submit ? t(' then Enter') : '');
    case 'key':
      return t('press {0}', st.key);
    case 'waitFor':
      return t('wait for {0}', targetText);
    case 'waitForText':
      return t('wait for the text "{0}"', st.text);
    case 'extract':
      return t('read {0} into "{1}"', st.what ?? targetText, st.as);
    case 'sleep':
      return t('sleep {0}ms', st.ms);
    default:
      return JSON.stringify(st);
  }
}

export function openWorkflowRun(name) {
  const w = state.workflows?.find((x) => x.name === name);
  // Allow choosing a profile that is not open yet: pressing Run opens it and runs right away. Open profiles are listed first and
  // preselected, because running on the session already in use is the most common case.
  const rows = [...state.profiles].sort((a, b) => (b.status === 'running') - (a.status === 'running'));
  const params = w?.params ?? [];

  if (!rows.length) {
    return showModal({
      id: 'wf-run',
      title: t('Run {0}', name),
      body: html`<div class="pill-warn rounded-tile px-3.5 py-3 text-sm">${t('No profiles yet. Create one under Profiles first.')}</div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }

  showModal({
    id: 'wf-run',
    title: t('Run {0}', name),
    description: w?.description || null,
    body: html`<div class="space-y-4">
      <div>
        <label class="field-label" for="wfProfile">${t('Run on profile')}</label>
        <div class="spatial-recessed h-ctl-lg rounded-field flex items-center">
          <select id="wfProfile" class="field-input w-full px-3.5 bg-transparent">
            ${rows.map((p) => html`<option value="${p.id}">${p.name}${p.status === 'running' ? '' : ` — ${t('not open, will open automatically')}`}</option>`)}
          </select>
        </div>
      </div>
      ${params.map((x) =>
        Field({ id: `wfp-${x}`, label: x, placeholder: t('value for {{{0}}}', x), mono: true }),
      )}
      ${params.length ? null : html`<p class="text-sm text-ink-2">${t('This workflow takes no parameters.')}</p>`}
    </div>`,
    footer: html`${Button({ label: t('Cancel'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })}
    ${Button({
      label: t('Run'),
      variant: 'primary',
      icon: 'play',
      attrs: { 'data-action': 'wf-run-go', 'data-name': name },
    })}`,
  });
}

export async function runWorkflowNow(name) {
  const id = document.getElementById('wfProfile')?.value;
  if (!id) return;
  const w = state.workflows?.find((x) => x.name === name);
  const params = {};
  for (const x of w?.params ?? []) params[x] = document.getElementById(`wfp-${x}`)?.value ?? '';

  if (byId(id)?.status !== 'running') {
    showModal({
      id: 'wf-run',
      title: t('Opening {0}', nameOf(id)),
      body: html`<div class="py-8 flex flex-col items-center gap-3 text-ink-2">${Spinner('w-5 h-5')}</div>`,
    });
    try {
      await api.startProfile(id);
    } catch (e) {
      return showModal({
        id: 'wf-run',
        title: t('Could not open {0}', nameOf(id)),
        body: html`<div class="pill-error rounded-tile px-3.5 py-3 text-sm">${e.message}</div>`,
        footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
      });
    }
  }

  showModal({
    id: 'wf-run',
    title: t('Running {0}', name),
    description: t('on {0}', nameOf(id)),
    body: html`<div class="py-8 flex flex-col items-center gap-3 text-ink-2">
      ${Spinner('w-5 h-5')}<span class="text-body">${t('Watch the Chrome window to follow along')}</span>
    </div>`,
  });

  let r;
  try {
    r = await api.runWorkflow(id, name, params);
  } catch (e) {
    return showModal({
      id: 'wf-run',
      title: t('{0} could not run', name),
      body: html`<div class="pill-error rounded-tile px-3.5 py-3 text-sm">${e.message}</div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }

  const got = Object.entries(r.extracted ?? {});
  showModal({
    id: 'wf-run',
    title: r.ok ? t('Finished {0}', name) : t('{0} stopped at step {1}', name, r.failedAt),
    description: t('on {0}', nameOf(id)),
    body: html`<div class="space-y-2.5 max-h-[52vh] overflow-y-auto">
      ${CheckSummary({
        passed: r.ok,
        text: r.ok ? t('Ran all {0} steps', r.log.length) : r.error,
      })}
      ${r.log.map((l) =>
        CheckRow({
          label: `${l.step}. ${l.op}${l.error ? ` — ${l.error}` : ''} · ${l.ms}ms`,
          status: l.error ? 'fail' : 'pass',
        }),
      )}
      ${got.length
        ? html`<div class="spatial-recessed rounded-tile px-3.5 py-3 space-y-1.5">
            <p class="text-xs text-ink-3">${t('Captured')}</p>
            ${got.map(
              ([k, v]) => html`<div class="flex items-start justify-between gap-3 text-sm">
                <span class="text-ink-2 font-mono shrink-0">${k}</span>
                <span class="text-ink font-mono break-all text-right">${String(v)}</span>
              </div>`,
            )}
          </div>`
        : null}
      ${r.ok
        ? null
        : html`<details class="spatial-recessed rounded-tile px-3.5 py-3">
            <summary class="text-sm text-ink-2 cursor-pointer">${t('Page when it failed')}</summary>
            <pre class="text-xs text-ink-3 font-mono whitespace-pre-wrap mt-2 max-h-56 overflow-y-auto">
${r.snapshot ?? ''}</pre
            >
          </details>`}
    </div>`,
    footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
  });
}

export function openWorkflowDeleteConfirm(name) {
  openConfirm({
    title: t('Delete workflow {0}?', name),
    description: t('Cannot be undone'),
    confirmLabel: t('Delete for good'),
    body: html`<p class="text-sm text-ink-2">${t('The recorded steps will be gone. To run this again later you would have to record it from scratch.')}</p>`,
    onYes: async () => {
      closeModal();
      try {
        await api.deleteWorkflow(name);
        showToast(t('Deleted workflow {0}', name), 'warn');
      } catch (e) {
        showToast(e.message, 'error');
      }
      loadWorkflows();
    },
  });
}
