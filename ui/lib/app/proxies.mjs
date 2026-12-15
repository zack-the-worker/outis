// The Proxies view: shared proxies a profile points at by proxyId; the password goes up and never comes back.
import { html, mount } from '../html.mjs';
import { Button, EmptyState, Field, IconButton, MetaRow, PageHeader, Pill, showToast } from '../components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state } from './state.mjs';
import { pageOf, typingIn, ListSearch, Pager, NoMatch } from './listing.mjs';
import { openConfirm, closeModal, showModal } from './modal.mjs';
import { profileDraft, openModal } from './profile-form.mjs';
import { render } from './render.mjs';

// -----------------------------------------------------------------------------
// View: Proxies
//
// A proxy is a shared way out: a profile points at it by `proxyId` instead of
// every profile carrying its own URL line. That way changing a password in one place is enough,
// and you can see at once which profile goes through which route.
//
// The password travels in ONE DIRECTION only: it can be sent up but not read back. Every place that
// displays one is rebuilt from scheme/host/port/user (api.toProxyView), so there is
// no path by which `***` could turn back into the real password on save.
// -----------------------------------------------------------------------------

export let pxLoading = false;

export async function loadProxies() {
  if (pxLoading) return;
  pxLoading = true;
  state.proxiesError = null;
  try {
    state.proxies = await api.listProxies();
  } catch (e) {
    state.proxies = [];
    state.proxiesError = e.message;
  }
  pxLoading = false;
  render();
}

export function ProxyCard(px) {
  const measuring = state.pxTesting.has(px.id);
  const last = px.lastTest;

  return html`<article class="spatial-card rounded-panel p-4 flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-body font-semibold text-ink truncate">${px.name}</h3>
        <code class="font-mono text-sm text-ink-2 break-all">${px.endpoint}</code>
      </div>
      ${Pill({ label: px.id, tone: 'neutral', class: 'font-mono shrink-0' })}
    </div>

    ${px.note ? html`<p class="text-sm text-ink-2 line-clamp-2">${px.note}</p>` : null}

    <div class="spatial-recessed rounded-tile px-3.5 py-2.5 space-y-1 text-sm">
      ${MetaRow({
        icon: last ? (last.ok ? 'check-circle-2' : 'alert-circle') : 'globe',
        text: px.testSummary,
        trailing: px.testMs,
        tone: last && !last.ok ? 'error' : null,
      })}
      <div class="text-xs text-ink-3">
        ${last ? t('Measured {0}', px.testAgo) : t('Press Test to see this route’s real exit IP, country and time zone')}
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <span class="text-xs text-ink-3">${t('Used by:')}</span>
      ${px.usedBy.length
        ? px.usedBy.map((pid) => Pill({ label: pid, tone: 'neutral', class: 'font-mono' }))
        : html`<span class="text-xs text-ink-3">${t('not set')}</span>`}
    </div>

    <div class="pt-2.5 mt-auto border-t border-line flex items-center justify-end gap-2">
      ${Button({
        label: measuring ? t('Measuring…') : t('Test'),
        variant: 'secondary',
        size: 'sm',
        icon: measuring ? null : 'activity',
        loading: measuring,
        class: measuring ? 'cursor-wait' : '',
        attrs: { 'data-action': 'px-test', 'data-id': px.id },
      })}
      ${Button({
        label: t('Edit'),
        variant: 'secondary',
        size: 'sm',
        icon: 'pencil',
        attrs: { 'data-action': 'px-edit', 'data-id': px.id },
      })}
      ${IconButton({
        icon: 'trash-2',
        label: t('Delete proxy {0}', px.name),
        variant: 'secondary',
        size: 'sm',
        attrs: { 'data-action': 'px-delete', 'data-id': px.id },
      })}
    </div>
  </article>`;
}

export function renderProxies() {
  if (!typingIn('proxies')) {
    mount(
      '#proxiesHeader',
      PageHeader({
        title: t('Proxy'),
        description: t('Exit routes shared by many profiles. Passwords go in, never come back out.'),
        actions: html`${state.proxies?.length ? ListSearch('proxies', t('Search proxies…')) : null}
        ${Button({ label: t('Reload'), icon: 'refresh-cw', attrs: { 'data-action': 'px-reload' } })}
        ${Button({
          label: t('Add proxy'),
          variant: 'primary',
          size: 'lg',
          icon: 'plus',
          attrs: { 'data-action': 'px-new' },
        })}`,
      }),
    );
  }

  if (state.proxies === null) {
    return mount('#proxiesList', html`<p class="col-span-full text-body text-ink-3 py-10 text-center">${t('Loading…')}</p>`);
  }

  if (state.proxiesError) {
    return mount(
      '#proxiesList',
      html`<div class="col-span-full pill-error rounded-tile px-3.5 py-3 text-sm">${state.proxiesError}</div>`,
    );
  }

  const r = pageOf('proxies', state.proxies, (px) => [px.id, px.name, px.endpoint, px.note, px.testSummary, px.usedBy]);
  mount(
    '#proxiesList',
    html`${r.items.length
      ? html`${r.items.map(ProxyCard)}${Pager('proxies', r)}`
      : state.proxies.length
        ? NoMatch('proxies')
        : EmptyState({
          icon: 'globe',
          title: t('No proxies yet'),
          description:
            t('Add an exit route, then assign it to a profile under Profiles. Without one, every profile goes out on this machine’s IP.'),
          actions: Button({
            label: t('Add proxy'),
            variant: 'primary',
            icon: 'plus',
            attrs: { 'data-action': 'px-new' },
          }),
        })}`,
  );
}

/** id of the proxy being edited in the modal; null means adding a new one. */
export let pxEditing = null;

export const pxById = (id) => state.proxies?.find((x) => x.id === id) ?? null;

export function openProxyForm(id = null, backToProfile = false) {
  const px = id ? pxById(id) : null;
  pxEditing = px?.id ?? null;
  // Remember the way back: this form may be opened from the Proxies page (closing is enough) or from
  // the middle of the create-profile form (closing means rebuilding that form, with the proxy just added).
  if (!backToProfile) profileDraft.value = null;

  showModal({
    id: 'proxy-form',
    title: px ? t('Edit {0}', px.name) : t('Add proxy'),
    description: px
      ? t('An empty URL keeps the current one — the API never returns the password, so it cannot be pre-filled')
      : t('One exit route, shared by many profiles'),
    body: html`<div class="space-y-4">
      ${px
        ? null
        : Field({
            id: 'pxId',
            label: t('Proxy code'),
            placeholder: t('letters, digits, "_", "." and "-"'),
            hint: t('Profiles refer to it by this code'),
          })}
      ${Field({ id: 'pxLabel', label: t('Label'), value: px?.label ?? '', placeholder: t('e.g. Home A · London') })}
      ${Field({
        id: 'pxUrl',
        label: 'URL proxy',
        mono: true,
        placeholder: px ? px.endpoint : 'socks5://user:pass@host:port',
        hint: px
          ? t('Leave empty to keep it. To change it, retype the whole line, password included.')
          : t('socks5://, socks5h:// or http://'),
      })}
      ${Field({ id: 'pxNote', label: t('Note'), value: px?.note ?? '', placeholder: t('provider, expiry…') })}
      <p id="pxError" class="field-error hidden"></p>
    </div>`,
    footer: html`${Button({ label: t('Cancel'), variant: 'secondary', size: 'lg', attrs: { 'data-action': 'close-modal' } })}
    ${Button({
      label: px ? t('Save') : t('Add'),
      variant: 'primary',
      size: 'lg',
      icon: 'check',
      attrs: { 'data-action': 'px-save' },
    })}`,
  });
  document.getElementById(px ? 'pxLabel' : 'pxId')?.focus();
}

export async function saveProxy() {
  const errBox = document.getElementById('pxError');
  if (!errBox) return;
  const fail = (msg) => {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  };

  const id = pxEditing;
  const px = id ? pxById(id) : null;
  const url = document.getElementById('pxUrl').value.trim();
  const label = document.getElementById('pxLabel').value.trim();
  const note = document.getElementById('pxNote').value.trim();

  // Checking the shape before sending is only to speak early, in the UI language; the server still
  // checks again and its message also lands in this same error box.
  if (url) {
    const error = api.proxyUrlError(url);
    if (error) return fail(error);
  }

  let body;
  if (!px) {
    const newId = document.getElementById('pxId').value.trim();
    if (!newId) return fail(t('Enter a proxy code.'));
    if (!url) return fail(api.proxyUrlError(''));
    body = { id: newId, url };
    if (label) body.label = label;
    if (note) body.note = note;
  } else {
    body = {};
    if (url) body.url = url;
    if (label !== (px.label ?? '')) body.label = label;
    if (note !== (px.note ?? '')) body.note = note;
    if (!Object.keys(body).length) {
      closeModal();
      return showToast(t('Nothing changed'), 'neutral');
    }
  }

  let saved;
  try {
    saved = px ? await api.patchProxy(px.id, body) : await api.createProxy(body);
    closeModal();
    showToast(px ? t('Saved {0}', saved.name) : t('Added {0}', saved.name), 'running');
  } catch (e) {
    return fail(e.message);
  }
  await loadProxies();
  // If we got here from the create-profile form, return to exactly that place, keeping what was typed and
  // preselecting the proxy just added; that is what makes it "quick add".
  if (profileDraft.value) {
    const draft = { ...profileDraft.value, proxyId: saved.id };
    profileDraft.value = null;
    openModal(draft.template, draft);
  }
}

// The measurement takes a few seconds (it has to open a real connection through the upstream), so the button shows a
// spinner right away and only that proxy's row changes; the whole list is not reloaded.
export async function testProxyNow(id) {
  if (state.pxTesting.has(id)) return;
  state.pxTesting.add(id);
  render();

  let r;
  try {
    r = await api.testProxy(id);
  } catch (e) {
    state.pxTesting.delete(id);
    render();
    return showToast(`${id}: ${e.message}`, 'error', 5000);
  }
  state.pxTesting.delete(id);

  // POST /test returns the measurement result, not the whole record, so the timestamp
  // is the client's. It is a few hundred ms off from the server, accurate enough for "how long ago".
  const lastTest = { at: new Date().toISOString(), ...r };
  state.proxies = (state.proxies ?? []).map((px) =>
    px.id === id ? api.toProxyView({ ...px, lastTest }) : px,
  );
  render();
  showToast(
    r.ok ? `${id}: ${[r.ip, r.country].filter(Boolean).join(' · ')}` : `${id}: ${r.error ?? t('cannot connect')}`,
    r.ok ? 'running' : 'error',
    r.ok ? 2400 : 5000,
  );
}

export function openProxyDeleteConfirm(id) {
  const px = pxById(id);
  if (!px) return;

  // A proxy that profiles still point at cannot be deleted; the server also returns 409 "proxy_in_use",
  // but saying so up front tells the user which profiles to fix.
  if (px.usedBy.length) {
    return showModal({
      id: 'px-in-use',
      title: t('Could not delete {0}', px.name),
      description: t('{0} profile(s) still use this route', px.usedBy.length),
      body: html`<div class="space-y-2.5">
        <div class="pill-warn rounded-tile px-3.5 py-3 text-sm">${t('Go to Profiles, open each profile below and pick another proxy (or none), then come back and delete.')}</div>
        <div class="flex flex-wrap gap-1.5">
          ${px.usedBy.map((pid) => Pill({ label: pid, tone: 'neutral', class: 'font-mono' }))}
        </div>
      </div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }

  openConfirm({
    title: t('Delete proxy {0}?', px.name),
    description: t('Cannot be undone'),
    confirmLabel: t('Delete for good'),
    body: html`<div class="spatial-recessed rounded-tile px-3.5 py-3 text-sm space-y-1.5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-ink-3">${t('Exit route')}</span><code class="font-mono text-ink break-all">${px.endpoint}</code>
      </div>
      <p class="text-xs text-ink-3 pt-1 leading-relaxed">${t('The stored password goes too. The interface cannot read it, so there is no way to copy it first.')}</p>
    </div>`,
    onYes: async () => {
      closeModal();
      try {
        await api.deleteProxy(px.id);
        showToast(t('Deleted proxy {0}', px.name), 'warn');
      } catch (e) {
        // The list in hand may be stale: a profile may have just been assigned this proxy
        // while the page was open.
        showToast(
          e.code === 'proxy_in_use' ? t('{0} is still used by profiles — {1}', px.name, e.message) : e.message,
          'error',
          5000,
        );
      }
      loadProxies();
    },
  });
}
