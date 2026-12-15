// The drawer that edits a profile's configuration (PATCH /profiles/:id).
import { html, mount, raw, cx } from '../html.mjs';
import { Avatar, Button, Combobox, Field, Icon, IconButton, Pill, Switch, showToast } from '../components.mjs';
import { StatusPill, toneOf } from '../app-components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { formValues, restoreEdits } from '../forms.mjs';
import { state, byId, shown } from './state.mjs';
import { run } from './stream.mjs';
import { renderProfilesGrid } from './profiles.mjs';
import { timezoneOptions, localeOptions, AdvancedSection, FpFields, readFp } from './profile-form.mjs';
import { loadProxies } from './proxies.mjs';
import { openConfirm, closeModal } from './modal.mjs';
import { loadCredentials, credList, credById } from './credentials.mjs';

// -----------------------------------------------------------------------------
// Drawer: edit the configuration (PATCH /profiles/:id)
// -----------------------------------------------------------------------------

/**
 * One <option>. The `selected` attribute must be ABSENT when not selected:
 * `selected=""` still counts as selected, so it cannot be written with plain interpolation.
 */
export const pxOption = (value, label, current) =>
  value === current
    ? html`<option value="${value}" selected>${label}</option>`
    : html`<option value="${value}">${label}</option>`;

// The form as last drawn: { id, values }. Renaming opens a dialog, which takes the focus away, and the drawer behind it
// is redrawn; what the user had changed but not saved must survive that.
let drawn = null;

export function renderDrawer() {
  const p = byId(state.selectedId);
  const drawer = document.getElementById('detailDrawer');
  if (!p || drawer.classList.contains('hidden')) return;
  // While typing in the drawer leave it alone; the next poll must not erase the text.
  if (drawer.contains(document.activeElement) && document.activeElement !== drawer) return;

  const v = shown(p);
  const parts = api.proxyParts(p.proxyUrl);
  const err = state.errors.get(p.id);
  // The proxy list is needed for the select below. Opening the drawer may be the first time the
  // user touches proxies in this session, so load it here and not only when entering the
  // Proxies section. loadProxies() calls render() again by itself when done.
  if (state.proxies === null) loadProxies();
  const proxyList = state.proxies ?? [];
  // The proxy was deleted from the store but the profile still points at it: there must be an entry for it
  // in the select, otherwise the box shows "no proxy" and the next save would drop the
  // link although the user chose nothing.
  const proxyOrphaned = !!p.proxyId && !proxyList.some((px) => px.id === p.proxyId);

  const edits = drawn?.id === p.id ? formValues(drawer) : null;
  mount(
    drawer,
    html`
      <div class="flex-1">
        <div class="flex items-start justify-between gap-3 mb-4">
          <div class="flex items-center gap-2.5 min-w-0">
            ${Avatar({ initials: p.initials, tone: toneOf(v.status) })}
            <div class="min-w-0">
              <div class="flex items-center gap-1 min-w-0">
                <h2 class="text-title font-semibold text-ink truncate">${p.name}</h2>
                ${IconButton({
                  icon: 'pencil',
                  label: t('Rename'),
                  variant: 'ghost',
                  size: 'sm',
                  class: 'w-7 h-7 shrink-0',
                  attrs: { 'data-action': 'rename', 'data-id': p.id },
                })}
              </div>
              <div class="mt-1 flex items-center gap-2">
                ${StatusPill(v.status)} ${p.archived ? Pill({ label: t('Archived'), tone: 'warn' }) : null}
              </div>
            </div>
          </div>
          ${IconButton({
            icon: 'x',
            label: t('Close'),
            variant: 'secondary',
            size: 'sm',
            class: 'w-7 h-7 shrink-0',
            attrs: { 'data-action': 'close-drawer' },
          })}
        </div>

        ${err
          ? html`<div class="pill-error rounded-tile px-3.5 py-2.5 text-sm mb-3.5">
              <span class="font-semibold">${t('Last start failed:')}</span> ${err}
            </div>`
          : null}

        <form id="drawerForm" class="space-y-3.5">
          <div class="spatial-recessed rounded-tile px-3.5 py-3 space-y-1.5 text-sm">
            ${p.name === p.id
              ? null
              : html`<div class="flex items-center justify-between gap-3">
                  <span class="text-ink-3">${t('ID (for AI apps and scripts)')}</span>
                  <code class="font-mono text-ink truncate">${p.id}</code>
                </div>`}
            <div class="flex items-center justify-between gap-3">
              <span class="text-ink-3">Proxy</span>
              <code class="${cx('font-mono truncate', p.proxyMissing ? 'text-warn-soft-ink' : 'text-ink')}"
                >${p.proxyUrl ?? (p.proxyMissing ? t('"{0}" was removed from the store', p.proxyId) : t('none'))}</code
              >
            </div>
            ${p.proxyId
              ? html`<div class="flex items-center justify-between gap-3">
                  <span class="text-ink-3">${t('From the Proxies page')}</span>
                  <code class="font-mono text-ink truncate">${p.proxyId}</code>
                </div>`
              : null}
            <div class="flex items-center justify-between gap-3">
              <span class="text-ink-3">${t('Exit IP')}</span>
              <code class="font-mono text-ink">${p.session?.exitIp ?? '—'}</code>
            </div>
            <div class="flex items-center justify-between gap-3">
              <span class="text-ink-3">${t('Size')}</span>
              <span class="text-ink tabular-nums">${p.diskSize}</span>
            </div>
            ${p.session?.proxyOkRecent == null
              ? null
              : html`<div class="flex items-center justify-between gap-3">
                  <span class="text-ink-3">${t('Connections / min')}</span>
                  <span class="text-ink tabular-nums"
                    >${t('{0} open · {1} failed', p.session.proxyOkRecent, p.session.proxyFailedRecent)}</span
                  >
                </div>`}
            ${p.proxyIssue?.hosts?.length
              ? html`<div class="pt-1 text-xs text-ink-3 leading-relaxed">${t('Failing targets:')}<span class="font-mono">${p.proxyIssue.hosts.join(', ')}</span>
                </div>`
              : null}
            <div class="pt-1.5">
              ${Button({
                label: t('Check network'),
                variant: 'secondary',
                size: 'sm',
                icon: 'activity',
                disabled: v.status !== 'running' && !v.running,
                attrs: { 'data-action': 'netcheck', 'data-id': p.id },
              })}
              ${v.status === 'running' || v.running
                ? null
                : raw(`<span class="ml-2 text-xs text-ink-3">${t('start the profile first')}</span>`)}
            </div>
          </div>

          <div>
            <label class="field-label" for="dProxyId">${t('Saved proxy')}</label>
            <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
              <select
                id="dProxyId"
                class="field-input text-body bg-transparent"
                ${state.proxies === null ? raw('disabled') : null}
              >
                ${pxOption('', t('— no proxy —'), p.proxyId ?? '')}
                ${proxyList.map((px) => pxOption(px.id, `${px.name} · ${px.endpoint}`, p.proxyId ?? ''))}
                ${proxyOrphaned ? pxOption(p.proxyId, t('{0} (no longer in the list)', p.proxyId), p.proxyId) : null}
              </select>
            </div>
            <p class="field-hint">
              ${state.proxies === null
                ? t('Loading the proxy list…')
                : proxyList.length
                  ? t('Pick one from Proxies so you never retype a password per profile.')
                  : t('No saved proxies yet — add one under Proxies, or type a URL below.')}
            </p>
          </div>

          ${CredBindings(p)}

          ${FpWarnings(p.fpWarnings)}
          ${p.engine && p.engine !== api.MANAGED_ENGINE
            ? html`<div class="spatial-recessed rounded-tile px-3.5 py-2.5 text-sm text-ink-2">
                ${t('Runs on {0}, an external engine you installed. Outis launches it but does not vouch for it; the engine cannot change.', api.engineSpec(state.engines, p.engine).label)}
              </div>`
            : null}

          ${AdvancedSection({
            id: 'dAdv',
            body: html`<div class="space-y-4">
              ${Field({
                id: 'dProxy',
                label: t('Change proxy (type it)'),
                mono: true,
                size: 'md',
                placeholder: parts.host ? `${parts.type.toLowerCase()}://…@${parts.host}:${parts.port}` : 'socks5://user:pass@host:port',
                hint: t('Leave empty to keep it, or if you picked one above. The API only returns masked passwords, so retype the whole line to change it.'),
              })}
              <div class="grid grid-cols-2 gap-2.5">
                ${Combobox({ id: 'dTz', label: t('Time zone'), value: p.timezone ?? '', placeholder: 'auto', options: timezoneOptions(), size: 'md' })}
                ${Combobox({ id: 'dLocale', label: t('Language'), value: p.locale ?? '', placeholder: 'auto', options: localeOptions(), size: 'md' })}
              </div>
              ${FpFields({ prefix: 'd', v: p, resetId: p.temporary ? null : p.id, spec: api.engineSpec(state.engines, p.engine) })}
            </div>`,
          })}

          <div class="border-t border-line pt-2">
            ${Switch({
              id: 'dCompress',
              label: t('Archive on close'),
              description: t('The folder becomes a .tar.zst beside it, unpacked on next start'),
              checked: !!p.compress,
              attrs: { 'data-action': 'toggle-switch' },
            })}
            ${Switch({
              id: 'dReopenLast',
              label: t('Reopen last page'),
              description: t('Starting the profile opens the last web page it was on'),
              checked: p.reopenLast !== false,
              attrs: { 'data-action': 'toggle-switch' },
            })}
            ${Switch({
              id: 'dHeadless',
              label: t('Run without a window (headless)'),
              description: t('No window on screen; drive it through MCP or the Local API'),
              checked: !!p.headless,
              attrs: { 'data-action': 'toggle-switch' },
            })}
          </div>
        </form>
      </div>

      <div class="pt-4 mt-4 border-t border-line flex items-center gap-2.5">
        ${p.proxy || p.proxyId
          ? Button({
              label: t('Remove proxy'),
              size: 'lg',
              variant: 'ghost',
              attrs: { 'data-action': 'drop-proxy', 'data-id': p.id },
            })
          : null}
        ${Button({
          label: t('Save changes'),
          variant: 'primary',
          size: 'lg',
          class: 'flex-1',
          attrs: { 'data-action': 'save-drawer', 'data-id': p.id },
        })}
      </div>
    `,
  );
  const values = formValues(drawer);
  if (edits) restoreEdits(drawer, drawn.values, edits);
  drawn = { id: p.id, values };
}

/**
 * The "Auto login" section in the drawer: one credential select per service, plus one box to assign another.
 * A profile has at most one credential per service; one credential can be assigned to many profiles.
 */
export function CredBindings(p) {
  if (state.creds === null) loadCredentials();
  const bound = p.credentials ?? {};
  const locked = state.creds && state.creds.vault?.state !== 'unlocked';
  const all = credList();
  const svcs = Object.keys(bound).sort();
  const loginOf = (svc) => all.find((c) => c.id === bound[svc])?.state?.bindings?.find((b) => b.profile === p.id);
  const option = (value, label, current) => pxOption(value, label, current);
  const unbound = all.filter((c) => !bound[c.service]);
  return html`<div>
    <div class="field-label">${t('Auto login')}</div>
    <div class="spatial-recessed rounded-tile px-3.5 py-3 space-y-2.5 text-sm">
      ${svcs.length
        ? svcs.map((svc) => {
            const b = loginOf(svc);
            const s = b ? api.LOGIN_STATUS[b.status] : null;
            return html`<div class="flex items-center gap-2">
              <span class="w-20 shrink-0 font-mono text-ink-2 truncate">${svc}</span>
              ${locked || !all.length
                ? html`<code class="flex-1 font-mono text-ink truncate">${bound[svc]}</code>`
                : html`<select class="field-input flex-1 min-w-0 bg-transparent text-sm" data-cred-service="${svc}">
                    ${option('', t('— unassign —'), bound[svc])}
                    ${all.filter((c) => c.service === svc).map((c) => option(c.id, `${c.id}${c.username ? ` · ${c.username}` : ''}`, bound[svc]))}
                    ${all.some((c) => c.id === bound[svc]) ? null : option(bound[svc], t('{0} (no longer in the vault)', bound[svc]), bound[svc])}
                  </select>`}
              ${s ? Pill({ label: t(s.label), tone: s.tone }) : null}
            </div>`;
          })
        : html`<p class="text-ink-3">${t('No credential assigned.')}</p>`}
      ${locked
        ? html`<p class="text-xs text-ink-3">${t('The credential vault is locked — unlock it under Credentials to change this.')}</p>`
        : unbound.length
          ? html`<select id="dCredAdd" class="field-input w-full bg-transparent text-sm">
              ${option('', t('+ Assign another credential…'), '')}
              ${unbound.map((c) => option(c.id, `${c.service} · ${c.id}${c.username ? ` · ${c.username}` : ''}`, ''))}
            </select>`
          : all.length
            ? null
            : html`<p class="text-xs text-ink-3">${t('Add an account under Credentials first.')}</p>`}
    </div>
    <p class="field-hint">${t('Workflows with an ensureLogin step log in with the credential assigned here when the session has expired.')}</p>
  </div>`;
}

/** Credential assignment changes in the drawer, in exactly the PATCH shape (null = unassign), or null. */
export function credBindingChanges(p) {
  const out = {};
  for (const el of document.querySelectorAll('[data-cred-service]')) {
    const svc = el.dataset.credService;
    const v = el.value || null;
    if (v !== (p.credentials?.[svc] ?? null)) out[svc] = v;
  }
  const add = document.getElementById('dCredAdd')?.value;
  if (add) {
    const c = credById(add);
    if (c) out[c.service] = c.id;
  }
  return Object.keys(out).length ? out : null;
}

export function openDrawer(id) {
  // A temporary profile has no persistent configuration to edit (the server returns 409 for PATCH), so the form is not opened.
  if (byId(id)?.temporary) return showToast(t('A temporary profile has no settings to edit; stopping it deletes it.'), 'neutral', 4000);
  state.selectedId = id;
  drawn = null; // opened afresh: show what is saved
  const drawer = document.getElementById('detailDrawer');
  drawer.classList.remove('hidden');
  drawer.classList.add('flex');
  document.getElementById('drawerBackdrop').classList.remove('hidden');
  renderDrawer();
  renderProfilesGrid();
}

export function closeDrawer() {
  const drawer = document.getElementById('detailDrawer');
  drawer.classList.add('hidden');
  drawer.classList.remove('flex');
  document.getElementById('drawerBackdrop').classList.add('hidden');
  state.selectedId = null;
  renderProfilesGrid();
}

export function saveDrawer(id) {
  const body = {};
  const proxy = document.getElementById('dProxy').value.trim();
  // If the list has not arrived, the select only has one empty entry. Taking its value then
  // would silently drop the profile's proxy, so treat it as the user not having touched it.
  const proxyId = state.proxies === null ? undefined : document.getElementById('dProxyId')?.value || null;
  const tz = document.getElementById('dTz').value.trim();
  const locale = document.getElementById('dLocale').value.trim();
  const fp = api.fpChanges(readFp('d'), byId(id));
  const compress = document.getElementById('dCompress').getAttribute('aria-checked') === 'true';
  const reopenLast = document.getElementById('dReopenLast').getAttribute('aria-checked') === 'true';
  const headless = document.getElementById('dHeadless').getAttribute('aria-checked') === 'true';
  const p = byId(id);

  // Two paths set the same thing. Guessing for the user ("the typed box wins") would leave them changing the
  // select next time without understanding why it has no effect, so ask again to be clear.
  const proxyIdChanged = proxyId !== undefined && proxyId !== (p.proxyId ?? null);
  if (proxy && proxyIdChanged && proxyId) {
    return showToast(t('Pick a saved proxy OR type a URL — not both'), 'warn', 4000);
  }
  if (proxy) {
    const error = api.proxyUrlError(proxy);
    if (error) return showToast(error, 'error', 5000);
  }

  if (proxy) body.proxy = proxy;
  if (proxyIdChanged) body.proxyId = proxyId;
  if (tz !== (p.timezone ?? '')) body.timezone = tz || null;
  if (locale !== (p.locale ?? '')) body.locale = locale || null;
  if (fp.error) return showToast(fp.error, 'error', 4000);
  Object.assign(body, fp.body);
  if (compress !== !!p.compress) body.compress = compress;
  if (reopenLast !== (p.reopenLast !== false)) body.reopenLast = reopenLast;
  if (headless !== !!p.headless) body.headless = headless;
  const creds = credBindingChanges(p);
  if (creds) body.credentials = creds;

  if (!Object.keys(body).length) return showToast(t('Nothing changed'), 'neutral');
  const save = () =>
    run(id, async () => {
      await api.patchProfile(id, body);
      showToast(t('Saved {0}', p.name), 'running');
      closeDrawer();
    });
  // A logged-in account that suddenly shows up on another device is easy to flag: ask before doing it.
  if (!api.deviceChangeRisk(body, p)) return save();
  openConfirm({
    title: t('Change the device of {0}?', p.name),
    description: t('This profile has been opened before, so it may hold cookies and logins. Sites that know an account will see it move to another device, which is easy to flag.'),
    body: html`<p class="text-sm text-ink-2 leading-relaxed">${t('For a whole new identity, use "New fingerprint" and delete the data too.')}</p>`,
    confirmLabel: t('Change it anyway'),
    onYes: () => {
      closeModal();
      return save();
    },
  });
}

/** Settings of this profile that work but are easy to spot (fpCheck on the server), in the UI language. */
const FpWarnings = (warnings = []) =>
  warnings.length
    ? html`<div class="rounded-tile border border-warn-soft-line bg-warn-soft px-3.5 py-3 space-y-1.5" data-fp-warnings>
        ${warnings.map(
          (w) => html`<div class="flex items-start gap-2 text-sm text-ink-2">
            ${Icon('alert-triangle', 'w-4 h-4 mt-0.5 shrink-0 text-warn-soft-ink')}<span>${api.fpText(w.code) ?? w.message}</span>
          </div>`,
        )}
      </div>`
    : null;
