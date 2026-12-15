// Installing the MCP server and the Outis skill into AI apps.
import { html, mount } from '../html.mjs';
import { Button, Icon, Pill, Spinner, showToast } from '../components.mjs';
import { getLang, t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { SKILL_ON_DISK, mcpRowState } from '../api.mjs';
import { state } from './state.mjs';
import { showModal } from './modal.mjs';
import { render } from './render.mjs';

// Install MCP + the Outis skill into AI apps
//
// The server (mcpinstall.mjs) knows where each client keeps its config and its skills folder, writes exactly one
// "outis" entry and copies the skill. The page only shows the state and calls install/uninstall by id. A client with
// no shared file ("other" entry) or an unreadable file (JSON with comments) gets a button to copy the config snippet
// (plus "Install skill" when it has a skills folder); Claude Desktop gets the skill as a zip to upload.
// -----------------------------------------------------------------------------

// What GET /mcp-clients said is in state.mcp: the sidebar and the reminder banner read it too.
export const mcp = { error: null, busy: null };

export const MCP_STATE = {
  installed: { label: 'Installed', tone: 'running' },
  outdated: { label: 'Needs update', tone: 'warn' },
  absent: { label: 'Not installed', tone: 'neutral' },
  unreadable: { label: 'Unreadable', tone: 'error' },
  manual: { label: 'Via prompt', tone: 'neutral' },
};

export async function openMcpInstall() {
  mcp.error = null;
  renderMcpModal();
  try {
    state.mcp = await api.listMcpClients();
  } catch (e) {
    mcp.error = e.message;
  }
  if (mcpModalOpen()) renderMcpModal();
  render();
}

/** Reads the state quietly, for the reminder; a failure only means no reminder this time. */
export async function loadMcp() {
  try {
    state.mcp = await api.listMcpClients();
  } catch {
    return;
  }
  render();
}

/**
 * The reminder above every page until an AI app has both MCP and the skill (api.mcpSetup decides). It has no close
 * button on purpose: without the two, no AI can use Outis, and it goes away by itself once one app is set up.
 */
export function renderMcpBanner() {
  let el = document.getElementById('mcpBanner');
  if (!el) {
    // index.html is static; the slot goes right below the engine download banner.
    const anchor = document.getElementById('engineBanner') ?? document.getElementById('apiBanner');
    if (!anchor) return;
    el = document.createElement('div');
    el.id = 'mcpBanner';
    anchor.after(el);
  }
  // With the API gone its own banner says what is wrong; installing would fail anyway.
  const s = state.apiError ? null : api.mcpSetup(state.mcp);
  const b = { missing: missingText, skill: skillText }[s?.level]?.(s.apps) ?? null;
  // As for the engine banner: render() runs every 2 seconds, and an unchanged banner must keep its button's focus.
  const key = JSON.stringify([b, getLang()]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.className = b ? 'mb-4' : 'hidden';
  if (!b) return void (el.innerHTML = '');
  mount(
    el,
    html`<div class="pill-running rounded-tile px-4 py-3 flex flex-wrap items-center gap-3 text-body" role="status">
      ${Icon('plug-zap', 'w-5 h-5 shrink-0')}
      <div class="flex-1 min-w-[220px]">
        <div class="font-semibold">${b.title}</div>
        <div class="mt-0.5 opacity-90">${b.detail}</div>
      </div>
      ${Button({ label: b.button, icon: 'download', variant: 'primary', attrs: { 'data-action': 'mcp-open' } })}
    </div>`,
  );
}

const missingText = (apps) => ({
  title: t('One step left: connect Outis to your AI app'),
  detail: apps.length
    ? t('Found on this computer: {0}. Install MCP & Skill so the AI can open and use your profiles.', apps.join(', '))
    : t('Install MCP & Skill so Claude, Codex, Gemini, Cursor or another AI app can open and use your profiles.'),
  button: t('Install MCP & Skill'),
});
const skillText = (apps) => ({
  title: t('The Outis skill is still missing'),
  detail: t('{0} can reach Outis, but nothing has taught the AI how to use it yet. Install the skill too.', apps.join(', ')),
  button: t('Install skill'),
});

export const mcpModalOpen = () => !!document.querySelector('[data-modal="mcp-install"]');

export function mcpRow(c) {
  const state = mcpRowState(c);
  const st = MCP_STATE[state] ?? MCP_STATE.absent;
  const busy = mcp.busy === c.id;
  const hasConfigFile = c.format !== 'manual' && c.state !== 'unreadable';
  const sk = c.skill?.state;
  return html`<li class="spatial-recessed rounded-tile px-3.5 py-3">
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <div class="text-sm font-semibold text-ink truncate">${c.id === 'other' ? t('Other apps') : c.name}</div>
        ${c.detected === false && state === 'absent'
          ? html`<div class="text-micro text-ink-3">${t('This app was not found on this computer')}</div>`
          : null}
      </div>
      ${Pill({ label: t(st.label), tone: st.tone, class: 'shrink-0' })}
    </div>
    ${c.path
      ? html`<div class="mt-1.5 font-mono text-micro text-ink-3 break-all">${c.path}</div>`
      : html`<div class="mt-1.5 text-xs text-ink-2">${t('Copy the prompt and paste it into the AI app\'s chat (Cline, Zed, Orca...): its AI adds Outis to its own MCP config and installs the skill if the app supports skills.')}</div>`}
    ${SKILL_ON_DISK.has(sk) && c.skill.path
      ? html`<div class="mt-1 font-mono text-micro text-ink-3 break-all">${t('Skill: {0}', c.skill.path)}${sk === 'installed' ? '' : html` · <span class="text-ink-2">${sk === 'outdated' ? t('skill needs update') : t('no skill yet')}</span>`}</div>`
      : null}
    ${sk === 'upload'
      ? html`<div class="mt-1.5 text-xs text-ink-2">${t('Claude Desktop does not read skills from a folder: download the zip and upload it under Skills in Claude\'s Settings.')}</div>`
      : null}
    ${sk === 'unsupported'
      ? html`<div class="mt-1.5 text-xs text-ink-3">${t('This app does not support skills yet; only MCP is installed.')}</div>`
      : null}
    ${c.state === 'unreadable'
      ? html`<div class="mt-1.5 text-xs text-danger">${t('The file is not plain JSON (it has comments or a syntax error), so Outis will not overwrite it. Copy the config and paste it by hand.')}</div>`
      : null}
    <div class="mt-2.5 flex flex-wrap items-center gap-2">
      ${hasConfigFile
        ? Button({
            label: state === 'installed' ? t('Reinstall') : state === 'outdated' ? t('Update') : t('Install'),
            variant: state === 'installed' ? 'secondary' : 'primary',
            size: 'xs',
            icon: state === 'installed' ? 'refresh-cw' : 'download',
            loading: busy,
            disabled: !!mcp.busy,
            attrs: { 'data-action': 'mcp-install', 'data-id': c.id },
          })
        : null}
      ${c.state === 'unreadable' && SKILL_ON_DISK.has(sk)
        ? Button({
            label: sk === 'installed' ? t('Reinstall skill') : t('Install skill'),
            variant: sk === 'installed' ? 'secondary' : 'primary',
            size: 'xs',
            icon: 'book-open',
            loading: busy,
            disabled: !!mcp.busy,
            attrs: { 'data-action': 'mcp-skill', 'data-id': c.id },
          })
        : null}
      ${sk === 'upload'
        ? Button({
            label: t('Download skill (.zip)'),
            variant: 'secondary',
            size: 'xs',
            icon: 'file-down',
            disabled: !!mcp.busy,
            attrs: { 'data-action': 'mcp-skill-zip', 'data-id': c.id },
          })
        : null}
      ${hasConfigFile && (c.state === 'installed' || c.state === 'outdated' || sk === 'installed' || sk === 'outdated')
        ? Button({
            label: t('Remove'),
            variant: 'ghost',
            size: 'xs',
            icon: 'trash-2',
            disabled: !!mcp.busy,
            attrs: { 'data-action': 'mcp-uninstall', 'data-id': c.id },
          })
        : null}
      ${c.prompt
        ? Button({
            label: t('Copy prompt'),
            variant: 'primary',
            size: 'xs',
            icon: 'message-square-text',
            attrs: { 'data-action': 'copy-text', 'data-value': c.prompt },
          })
        : null}
      ${Button({
        label: t('Copy config'),
        variant: 'ghost',
        size: 'xs',
        icon: 'copy',
        attrs: { 'data-action': 'copy-text', 'data-value': c.snippet },
      })}
    </div>
  </li>`;
}

export function renderMcpModal() {
  const d = state.mcp;
  showModal({
    id: 'mcp-install',
    title: t('Install MCP & Skill for AI apps'),
    description: t('Press Install next to the AI app you use, then restart that app. One app is enough to start.'),
    body: mcp.error
      ? html`<div class="pill-error rounded-tile px-3.5 py-3 text-sm">${mcp.error}</div>`
      : !d
        ? html`<div class="py-8 flex justify-center">${Spinner('w-5 h-5')}</div>`
        : html`<div class="space-y-3">
            <ul class="space-y-2 max-h-[52vh] overflow-y-auto pr-0.5">${[...d.clients].sort((a, b) => !!b.detected - !!a.detected).map(mcpRow)}</ul>
            <p class="field-hint">
              ${t('ChatGPT: use it through Codex (listed above). The ChatGPT app only connects to remote MCP servers over HTTPS and cannot run a local MCP server.')}
            </p>
            <p class="field-hint">
              ${t('Outis writes one "outis" entry into the app\'s MCP config file and leaves the others untouched. That file holds no token: the MCP server reads it from the Outis data folder. The skill teaches the AI to use the outis_* tools well; after updating Outis, press Update to copy the new skill.')}
            </p>
            <details class="text-xs text-ink-2">
              <summary class="cursor-pointer select-none">${t('Command that gets written')}</summary>
              <pre class="mt-2 spatial-recessed rounded-tile px-3 py-2 font-mono text-micro text-ink-2 whitespace-pre-wrap break-all">${JSON.stringify(d.spec, null, 2)}</pre>
            </details>
          </div>`,
    footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
  });
}

// what: 'install' | 'uninstall' | 'skill' (skill only).
export async function mcpAction(id, what) {
  const c = state.mcp?.clients.find((x) => x.id === id);
  if (!c || mcp.busy) return;
  mcp.busy = id;
  renderMcpModal();
  try {
    const call = { install: api.installMcpClient, uninstall: api.uninstallMcpClient, skill: api.installMcpSkill }[what];
    const next = await call(id);
    state.mcp.clients = state.mcp.clients.map((x) => (x.id === id ? next : x));
    const withSkill = SKILL_ON_DISK.has(next.skill?.state);
    const msg =
      what === 'skill'
        ? t('Installed the skill for {0}', c.name)
        : what === 'install'
          ? withSkill ? t('Installed MCP & Skill for {0}. Restart it to use Outis.', c.name) : t('Installed MCP for {0}. Restart it to use Outis.', c.name)
          : withSkill ? t('Removed MCP & Skill from {0}', c.name) : t('Removed MCP from {0}', c.name);
    showToast(msg, 'running', 5000);
  } catch (e) {
    showToast(e.message, 'error', 6000);
  } finally {
    mcp.busy = null;
    if (mcpModalOpen()) renderMcpModal();
    render(); // the reminder and the sidebar button follow at once
  }
}

// Claude Desktop only takes skills uploaded in its own Settings, so hand the user the zip (same download path as
// the vault export).
export async function mcpSkillZip(id) {
  try {
    const { name, base64 } = await api.mcpSkillZip(id);
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    URL.revokeObjectURL(url);
    showToast(t('Downloaded {0}: upload it under Skills in Claude\'s Settings', name), 'running', 6000);
  } catch (e) {
    showToast(e.message, 'error', 6000);
  }
}

export const copyText = (text, msg) =>
  navigator.clipboard?.writeText(text).then(
    () => showToast(msg, 'running'),
    () => showToast(t('The browser refused to copy'), 'error'),
  );
