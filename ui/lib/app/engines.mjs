// The Engines view: fingerprint-chromium (managed by Outis) and the external browsers the user installed and registered
// by path. Outis launches an external engine and drives it over CDP; it never installs, updates or vouches for one.
import { html, mount } from '../html.mjs';
import { Button, EmptyState, Field, Icon, IconButton, PageHeader, Pill, showToast } from '../components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state } from './state.mjs';
import { openConfirm, closeModal, showModal } from './modal.mjs';
import { loadEngines } from './sidebar.mjs';
import { profileDraft, openModal } from './profile-form.mjs';
import { render } from './render.mjs';

// index.html has no ready-made section for this view; build it once, right before the Design system section.
export function ensureEnginesView() {
  if (document.getElementById('view-engines')) return;
  const gallery = document.getElementById('view-gallery');
  const section = document.createElement('section');
  section.id = 'view-engines';
  section.className = 'w-full hidden';
  section.innerHTML =
    '<div id="enginesHeader"></div><div id="enginesNotice" class="mb-3"></div><div id="enginesList" class="grid grid-cols-1 md:grid-cols-2 gap-3"></div>';
  gallery.parentNode.insertBefore(section, gallery);
}

export const externalEngines = () => (state.engines ?? []).filter((e) => e.kind === 'external');
const engineById = (id) => externalEngines().find((e) => e.id === id) ?? null;

const MANAGED_STATE = {
  installed: () => [t('Installed'), 'running'],
  downloading: () => [t('Downloading'), 'warn'],
  extracting: () => [t('Unpacking…'), 'warn'],
  missing: () => [t('Not installed'), 'neutral'],
  unsupported: () => [t('No build for this machine'), 'error'],
  error: () => [t('Error'), 'error'],
};

function ManagedCard(e) {
  const [label, tone] = (MANAGED_STATE[e.state] ?? MANAGED_STATE.missing)();
  return html`<article class="spatial-card rounded-panel p-4 flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-body font-semibold text-ink truncate">fingerprint-chromium</h3>
        <p class="text-sm text-ink-2">${t('Default engine. Downloaded, pinned and checked by Outis.')}</p>
      </div>
      ${Pill({ label, tone, class: 'shrink-0' })}
    </div>
    ${e.version ? html`<code class="font-mono text-sm text-ink-2">${e.version}</code>` : null}
  </article>`;
}

function ExternalCard(e) {
  return html`<article class="spatial-card rounded-panel p-4 flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-body font-semibold text-ink truncate">${e.label}</h3>
        <code class="font-mono text-sm text-ink-2 break-all">${e.bin}</code>
      </div>
      <div class="flex flex-col items-end gap-1 shrink-0">
        ${Pill({ label: e.id, tone: 'neutral', class: 'font-mono' })}
        ${e.state === 'found' ? null : Pill({ label: t('File not found'), tone: 'error' })}
      </div>
    </div>
    <div class="spatial-recessed rounded-tile px-3.5 py-2.5 text-sm space-y-1">
      ${e.args.length
        ? e.args.map((a) => html`<code class="block font-mono text-xs text-ink-2 break-all">${a}</code>`)
        : html`<span class="text-xs text-ink-3">${t('No extra flags')}</span>`}
    </div>
    <div class="text-xs text-ink-3">${t('Platforms: {0}', e.platforms.join(', '))}</div>
    <div class="flex flex-wrap items-center gap-1.5">
      <span class="text-xs text-ink-3">${t('Used by:')}</span>
      ${e.usedBy.length
        ? e.usedBy.map((pid) => Pill({ label: pid, tone: 'neutral', class: 'font-mono' }))
        : html`<span class="text-xs text-ink-3">${t('not set')}</span>`}
    </div>
    <div class="pt-2.5 mt-auto border-t border-line flex items-center justify-end gap-2">
      ${Button({ label: t('Edit'), variant: 'secondary', size: 'sm', icon: 'pencil', attrs: { 'data-action': 'eng-edit', 'data-id': e.id } })}
      ${IconButton({ icon: 'trash-2', label: t('Remove engine {0}', e.label), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'eng-delete', 'data-id': e.id } })}
    </div>
  </article>`;
}

export function renderEngines() {
  mount(
    '#enginesHeader',
    PageHeader({
      title: t('Engines'),
      description: t('The browsers profiles can run on. Add one you installed yourself to pick it for a profile.'),
      actions: html`${Button({ label: t('Reload'), icon: 'refresh-cw', attrs: { 'data-action': 'eng-reload' } })}
      ${Button({ label: t('Add engine'), variant: 'primary', size: 'lg', icon: 'plus', attrs: { 'data-action': 'eng-new' } })}`,
    }),
  );
  mount(
    '#enginesNotice',
    html`<div class="spatial-recessed rounded-tile px-3.5 py-3 text-sm text-ink-2 leading-relaxed flex items-start gap-2.5">
      ${Icon('info', 'w-4 h-4 mt-0.5 shrink-0 text-ink-3')}
      <span>${t('External engines are browsers you install yourself. Outis starts them and drives them like any other profile; updates, licenses and how well each one hides are up to its own project.')}</span>
    </div>`,
  );
  if (state.engines === null) {
    return mount('#enginesList', html`<p class="col-span-full text-body text-ink-3 py-10 text-center">${t('Loading…')}</p>`);
  }
  const managed = state.engines.find((e) => e.kind !== 'external');
  const external = externalEngines();
  mount(
    '#enginesList',
    html`${managed ? ManagedCard(managed) : null}
    ${external.length
      ? external.map(ExternalCard)
      : EmptyState({
          icon: 'cpu',
          title: t('No external engines'),
          description: t('Install a Chromium-based browser such as CloakBrowser yourself, then add its executable here.'),
          actions: Button({ label: t('Add engine'), variant: 'primary', icon: 'plus', attrs: { 'data-action': 'eng-new' } }),
        })}`,
  );
}

/**
 * Where to get a browser, at the top of the Add engine form. A plain link opens in the browser; the desktop window may
 * not follow it, so each one also has a copy button.
 */
const DownloadLinks = () => html`<div class="spatial-recessed rounded-tile px-3.5 py-3 space-y-2">
  <p class="text-xs text-ink-3">${t('No browser yet? Download one from its project, then point Outis at its executable below.')}</p>
  ${api.ENGINE_DOWNLOADS.map(
    (d) => html`<div class="flex items-center justify-between gap-3">
      <a href="${d.url}" target="_blank" rel="noopener noreferrer" class="text-sm text-ink font-medium hover:underline flex items-center gap-1.5 min-w-0">
        ${Icon('external-link', 'w-3.5 h-3.5 shrink-0 text-ink-3')}<span class="shrink-0">${d.name}</span>
        <span class="font-mono text-xs text-ink-3 truncate">${d.url.replace('https://', '')}</span>
      </a>
      ${IconButton({ icon: 'copy', label: t('Copy link to {0}', d.name), variant: 'ghost', size: 'sm', attrs: { 'data-action': 'copy-text', 'data-value': d.url } })}
    </div>`,
  )}
</div>`;

/** id of the engine being edited in the modal; null means adding a new one. */
let editing = null;

const PLACEHOLDER_HINT = '{seed} {platform} {platformVersion} {cpuCores} {timezone} {locale}';

/**
 * `backToProfile`: opened from the New profile form, whose draft waits in `profileDraft`; saving or closing returns to
 * it (the close path is the same one "Add proxy" uses in app.mjs).
 */
export function openEngineForm(id = null, backToProfile = false) {
  if (!backToProfile) profileDraft.value = null;
  const e = id ? engineById(id) : null;
  editing = e?.id ?? null;
  const platforms = e?.platforms ?? ['macos', 'windows', 'linux'];
  showModal({
    id: 'engine-form',
    title: e ? t('Edit {0}', e.label) : t('Add engine'),
    description: t('A Chromium-based browser you installed yourself'),
    body: html`<div class="space-y-4">
      ${e ? null : DownloadLinks()}
      ${e ? null : Field({ id: 'engId', label: t('Engine id'), placeholder: t('letters, digits, "_", "." and "-"'), hint: t('Profiles refer to it by this id; it cannot change later') })}
      ${Field({ id: 'engLabel', label: t('Label'), value: e?.label ?? '', placeholder: 'CloakBrowser' })}
      ${Field({
        id: 'engBin',
        label: t('Executable path'),
        mono: true,
        value: e?.bin ?? '',
        placeholder: '/Applications/Chromium.app/Contents/MacOS/Chromium',
        hint: t('The full path to the browser program itself, not to a folder.'),
      })}
      <div>
        <label class="field-label" for="engArgs">${t('Flags, one per line')}</label>
        <div class="spatial-recessed rounded-field px-3 py-2">
          <textarea id="engArgs" rows="4" class="field-input font-mono text-sm bg-transparent w-full resize-y" placeholder="--fingerprint={seed}">${(e?.args ?? []).join('\n')}</textarea>
        </div>
        <p class="field-hint">${t('Placeholders take each profile\'s settings: {0}. Never put a license key here: every program on the machine can read the flags.', PLACEHOLDER_HINT)}</p>
      </div>
      <div>
        <span class="field-label">${t('Platforms it can claim')}</span>
        <div class="flex gap-4">
          ${['macos', 'windows', 'linux'].map(
            (p) => html`<label class="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" data-eng-platform="${p}" ${platforms.includes(p) ? 'checked' : ''} /> ${p}
            </label>`,
          )}
        </div>
      </div>
      <p id="engError" class="field-error hidden"></p>
    </div>`,
    footer: html`${Button({ label: t('Cancel'), variant: 'secondary', size: 'lg', attrs: { 'data-action': 'close-modal' } })}
    ${Button({ label: e ? t('Save') : t('Add'), variant: 'primary', size: 'lg', icon: 'check', attrs: { 'data-action': 'eng-save' } })}`,
  });
  document.getElementById(e ? 'engLabel' : 'engId')?.focus();
}

export async function saveEngine() {
  const errBox = document.getElementById('engError');
  if (!errBox) return;
  const fail = (msg) => {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  };
  const current = editing ? engineById(editing) : null;
  const form = {
    id: document.getElementById('engId')?.value ?? '',
    label: document.getElementById('engLabel').value,
    bin: document.getElementById('engBin').value,
    args: document.getElementById('engArgs').value,
    platforms: [...document.querySelectorAll('[data-eng-platform]')].filter((x) => x.checked).map((x) => x.dataset.engPlatform),
  };
  const { body, error } = api.engineBody(form, current);
  if (error) return fail(error);
  if (current && !Object.keys(body).length) {
    closeModal();
    return showToast(t('Nothing changed'), 'neutral');
  }
  try {
    const saved = current ? await api.patchEngine(current.id, body) : await api.createEngine(body);
    closeModal();
    showToast(current ? t('Saved {0}', saved.label) : t('Added {0}', saved.label), 'running');
    await loadEngines();
    render();
    // Back to the half-typed New profile form, with the engine just added selected.
    if (profileDraft.value) {
      const draft = { ...profileDraft.value, engine: saved.id };
      profileDraft.value = null;
      openModal(draft.template, draft);
    }
  } catch (e) {
    return fail(e.message);
  }
}

export function openEngineDeleteConfirm(id) {
  const e = engineById(id);
  if (!e) return;
  // Profiles on this engine would have nothing to open with; the server refuses too (409 engine_in_use).
  if (e.usedBy.length) {
    return showModal({
      id: 'eng-in-use',
      title: t('Could not remove {0}', e.label),
      description: t('{0} profile(s) still run on this engine', e.usedBy.length),
      body: html`<div class="space-y-2.5">
        <div class="pill-warn rounded-tile px-3.5 py-3 text-sm">${t('A profile cannot change engine. Delete these profiles first, then remove the engine.')}</div>
        <div class="flex flex-wrap gap-1.5">${e.usedBy.map((pid) => Pill({ label: pid, tone: 'neutral', class: 'font-mono' }))}</div>
      </div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }
  openConfirm({
    title: t('Remove engine {0}?', e.label),
    description: t('Outis forgets it; the browser stays installed on this machine.'),
    confirmLabel: t('Remove'),
    body: html`<code class="block spatial-recessed rounded-tile px-3.5 py-3 font-mono text-sm text-ink break-all">${e.bin}</code>`,
    onYes: async () => {
      closeModal();
      try {
        await api.deleteEngine(e.id);
        showToast(t('Removed engine {0}', e.label), 'warn');
      } catch (err) {
        showToast(err.message, 'error', 5000);
      }
      await loadEngines();
      render();
    },
  });
}
