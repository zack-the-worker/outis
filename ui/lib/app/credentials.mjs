// The Credentials view: the vault, login accounts, TOTP, and which profile may use which account.
// No password or TOTP secret is ever kept in state.
import { html, mount, cx } from '../html.mjs';
import { Button, EmptyState, Field, Icon, IconButton, PageHeader, Pill, Segmented, Switch, showToast } from '../components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state, nameOf } from './state.mjs';
import { pageOf, typingIn, ListSearch, Pager, NoMatch } from './listing.mjs';
import { openConfirm, closeModal, showModal } from './modal.mjs';
import { render } from './render.mjs';

// -----------------------------------------------------------------------------
// Credentials — the login account store (vault.mjs) and the per-profile assignment state
//
// This page NEVER keeps a password or TOTP secret in state: the list from the API does not have
// them. The only two places that see the real value are the "Reveal" box (needs the vault password, hides itself after 30 seconds)
// and the live TOTP code, which is useless after one cycle.
// -----------------------------------------------------------------------------

export function ensureCredentialsView() {
  if (document.getElementById('view-credentials')) return;
  const before = document.getElementById('view-workflows');
  const section = document.createElement('section');
  section.id = 'view-credentials';
  section.className = 'w-full hidden';
  section.innerHTML =
    '<div id="credsHeader"></div><div id="credsVault" class="mb-3"></div><div id="credsList" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"></div>';
  before.parentNode.insertBefore(section, before);
}

export let credsLoading = false;

export async function loadCredentials() {
  if (credsLoading) return;
  credsLoading = true;
  state.credsError = null;
  try {
    state.creds = await api.listCredentials();
  } catch (e) {
    state.creds = state.creds ?? { vault: null, credentials: null };
    state.credsError = e.message;
  }
  credsLoading = false;
  render();
}

export const credList = () => state.creds?.credentials ?? [];
export const credById = (id) => credList().find((c) => c.id === id) ?? null;
export const vaultOf = () => state.creds?.vault ?? null;
export const statusOf = (s) => api.LOGIN_STATUS[s] ?? { label: s, tone: 'neutral' };

// --- Live TOTP code ------------------------------------------------------------
// One tick per second, only while on the Credentials page. Only edits the few text cells of the code and the countdown
// clock, without redrawing the page: redrawing every second would erase the text being typed in the vault password box.
export const totpCache = new Map(); // id -> { code, until }
export const totpFetching = new Set();

export async function fetchTotp(id) {
  if (totpFetching.has(id)) return;
  totpFetching.add(id);
  try {
    const r = await api.credentialTotp(id);
    totpCache.set(id, { code: r.code, until: Date.now() + r.remaining * 1000, period: r.period });
  } catch {
    totpCache.delete(id);
  }
  totpFetching.delete(id);
  paintTotp();
}

export function paintTotp() {
  for (const el of document.querySelectorAll('[data-totp-code]')) {
    const c = totpCache.get(el.dataset.totpCode);
    el.textContent = c ? `${c.code.slice(0, 3)} ${c.code.slice(3)}` : '··· ···';
  }
  for (const el of document.querySelectorAll('[data-totp-left]')) {
    const c = totpCache.get(el.dataset.totpLeft);
    const left = c ? Math.max(0, Math.ceil((c.until - Date.now()) / 1000)) : 0;
    el.textContent = c ? `${left}s` : '';
    el.classList.toggle('text-warn-soft-ink', left > 0 && left <= 5);
  }
}

setInterval(() => {
  if (state.nav !== 'credentials' || vaultOf()?.state !== 'unlocked') return;
  for (const c of credList()) {
    if (!c.hasTotp || c.broken) continue;
    const cached = totpCache.get(c.id);
    if (!cached || Date.now() >= cached.until) fetchTotp(c.id);
  }
  paintTotp();
}, 1000);

// --- Credential card -----------------------------------------------------------

/** A "login-style" credential (with username/password/2FA) or one that only has arbitrary fields (API key...). */
export const isLogin = (c) => !!(c.username || c.hasPassword || c.hasTotp) || !c.fields?.length;

export function CredentialCard(c) {
  const flag = c.state?.flag;
  const bindings = c.state?.bindings ?? [];
  const login = isLogin(c);
  const fields = c.fields ?? [];
  return html`<article class="spatial-card rounded-panel p-4 flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-body font-semibold text-ink truncate">${c.label || c.id}</h3>
        ${login
          ? html`<code class="font-mono text-sm text-ink-2 break-all">${c.username || t('(no username)')}</code>`
          : html`<span class="text-sm text-ink-3">${t('{0} fields', fields.length)}</span>`}
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        ${Pill({ label: c.service, tone: 'neutral' })}
        ${c.label ? Pill({ label: c.id, tone: 'neutral', class: 'font-mono' }) : null}
      </div>
    </div>

    ${c.broken
      ? html`<div class="pill-error rounded-tile px-3.5 py-2.5 text-sm">
          ${t('This record cannot be decrypted — the vault file was edited (for example its domains) or is corrupt. This credential cannot be typed.')}
        </div>`
      : null}

    ${flag
      ? html`<div class="pill-error rounded-tile px-3.5 py-2.5 text-sm flex items-start justify-between gap-3">
          <span>${t('Auto login paused on every profile: {0} (detected on {1}).', t(statusOf(flag.flag).label), nameOf(flag.profile))}</span>
          ${Button({ label: t('Resolved'), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'cred-clear-flag', 'data-id': c.id } })}
        </div>`
      : null}

    <div class="spatial-recessed rounded-tile px-3.5 py-2.5 space-y-1.5 text-sm">
      ${login || c.hasPassword
        ? html`<div class="flex items-center justify-between gap-3">
            <span class="text-ink-3">${t('Password')}</span>
            <span class="text-ink">${c.hasPassword ? '••••••••' : t('not set')}</span>
          </div>`
        : null}
      ${fields.map(
        (f) => html`<div class="flex items-center justify-between gap-3">
          <code class="font-mono text-ink-3 truncate">${f.name}</code>
          <span class="flex items-center gap-1.5 min-w-0">
            ${f.secret
              ? html`<span class="text-ink">${f.hasValue ? '••••••••' : t('not set')}</span>
                  ${f.hasValue && !c.broken
                    ? IconButton({ icon: 'eye', label: t('Reveal {0}', f.name), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'cred-reveal', 'data-id': c.id, 'data-value': f.name } })
                    : null}`
              : html`<code class="font-mono text-ink break-all text-right">${f.value}</code>`}
          </span>
        </div>`,
      )}
      ${login || c.hasTotp
        ? html`<div class="flex items-center justify-between gap-3">
        <span class="text-ink-3">${t('2FA code')}</span>
        ${c.hasTotp && !c.broken
          ? html`<span class="flex items-center gap-2">
              <code class="font-mono text-ink text-base tracking-wider tabular-nums" data-totp-code="${c.id}">··· ···</code>
              <span class="text-xs text-ink-3 tabular-nums w-7 text-right" data-totp-left="${c.id}"></span>
              ${IconButton({ icon: 'copy', label: t('Copy code'), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'cred-copy-totp', 'data-id': c.id } })}
            </span>`
          : html`<span class="text-ink-3">${t('not used')}</span>`}
      </div>`
        : null}
      <div class="flex items-center justify-between gap-3">
        <span class="text-ink-3">${t('Typed only on')}</span>
        <code class="font-mono text-ink text-right break-all">${c.origins.join(', ')}</code>
      </div>
    </div>

    <div class="space-y-1.5">
      <div class="text-xs text-ink-3">${t('Used by:')}</div>
      ${bindings.length
        ? bindings.map((b) => {
            const s = statusOf(b.status);
            return html`<div class="flex items-center justify-between gap-2 text-sm">
              <span class="text-ink truncate">${nameOf(b.profile)}</span>
              <span class="flex items-center gap-1.5 shrink-0">
                ${Pill({ label: t(s.label), tone: s.tone })}
                ${s.human
                  ? Button({
                      label: t('Resolved'),
                      variant: 'secondary',
                      size: 'sm',
                      attrs: { 'data-action': 'cred-clear-binding', 'data-id': c.id, 'data-profile': b.profile },
                    })
                  : b.status === 'logged_out'
                    ? Button({
                        label: t('Logged in'),
                        variant: 'secondary',
                        size: 'sm',
                        attrs: { 'data-action': 'cred-mark-logged-in', 'data-id': c.id, 'data-profile': b.profile },
                      })
                    : null}
              </span>
            </div>`;
          })
        : html`<span class="text-xs text-ink-3">${t('not assigned to any profile — assign it in the profile settings')}</span>`}
    </div>

    ${c.note ? html`<p class="text-sm text-ink-2 line-clamp-2">${c.note}</p>` : null}

    <div class="pt-2.5 mt-auto border-t border-line flex items-center justify-end gap-2">
      ${c.hasPassword && !c.broken
        ? Button({ label: t('Reveal'), variant: 'secondary', size: 'sm', icon: 'eye', attrs: { 'data-action': 'cred-reveal', 'data-id': c.id, 'data-value': 'password' } })
        : null}
      ${Button({ label: t('Edit'), variant: 'secondary', size: 'sm', icon: 'pencil', attrs: { 'data-action': 'cred-edit', 'data-id': c.id } })}
      ${IconButton({
        icon: 'trash-2',
        label: t('Delete credential {0}', c.id),
        variant: 'secondary',
        size: 'sm',
        attrs: { 'data-action': 'cred-delete', 'data-id': c.id },
      })}
    </div>
  </article>`;
}

// --- Vault status banner -----------------------------------------------------

export function VaultPanel(v) {
  if (v.state === 'uninitialized') {
    return html`<div class="spatial-card rounded-panel p-4 space-y-3">
      <div class="flex items-center gap-2 text-body font-semibold text-ink">${Icon('shield', 'w-4 h-4')} ${t('No credential vault yet')}</div>
      <p class="text-sm text-ink-2 leading-relaxed">
        ${v.autoKey === 'file'
          ? t('No operating system key is available (running outside the desktop app, and OUTIS_VAULT_KEY is not set). A master password is optional: leave it empty and the vault key is kept in a .vault-key file next to the vault — convenient, but anyone who copies the whole data folder can read the vault. With a master password you enter it every time the server starts, and losing it means losing the vault.')
          : t('The vault will be locked with the operating system key and opens automatically when the app runs. A master password is optional: you need it to reveal passwords and to export.')}
      </p>
      <div class="flex items-end gap-2.5 max-w-md">
        <div class="flex-1">
          ${Field({ id: 'vaultPw', type: 'password', label: t('Master password'), size: 'md', placeholder: t('optional, at least 8 characters') })}
        </div>
        ${Button({ label: t('Create vault'), variant: 'primary', icon: 'shield-check', attrs: { 'data-action': 'vault-setup' } })}
      </div>
    </div>`;
  }
  if (v.state === 'locked') {
    return html`<div class="spatial-card rounded-panel p-4 space-y-3">
      <div class="flex items-center gap-2 text-body font-semibold text-ink">${Icon('lock', 'w-4 h-4')} ${t('Vault is locked')}</div>
      <p class="text-sm text-ink-2">${t('Workflows and agents cannot type any credential until it is unlocked.')}</p>
      <div class="flex items-end gap-2.5 max-w-md">
        ${v.hasPassword ? html`<div class="flex-1">${Field({ id: 'vaultPw', type: 'password', label: t('Master password'), size: 'md' })}</div>` : null}
        ${Button({ label: t('Unlock'), variant: 'primary', icon: 'unlock', attrs: { 'data-action': 'vault-unlock' } })}
      </div>
    </div>`;
  }
  const secure = v.mode === 'secure';
  return html`<div class="spatial-recessed rounded-tile px-3.5 py-2.5 flex flex-wrap items-center gap-2.5 text-sm">
    ${Icon(secure ? 'shield-check' : 'shield', 'w-4 h-4 text-ink-2')}
    ${Pill({ label: secure ? t('High security') : t('Convenient'), tone: secure ? 'running' : 'neutral' })}
    <span class="text-ink-2">
      ${secure
        ? t('Opened with the master password, locks itself after {0} idle minutes', v.autoLockMinutes)
        : v.wraps?.includes('os')
          ? t('Opens automatically with the operating system key')
          : v.wraps?.includes('env')
            ? t('Opens automatically with OUTIS_VAULT_KEY')
            : t('Opens automatically with the key in .vault-key')}
    </span>
    ${!secure && !v.hasPassword ? Pill({ label: t('No master password'), tone: 'neutral' }) : null}
    <span class="flex-1"></span>
    ${Button({ label: t('TOTP generator'), variant: 'secondary', size: 'sm', icon: 'timer', attrs: { 'data-action': 'totp-tool' } })}
    ${Button({ label: t('Vault settings'), variant: 'secondary', size: 'sm', icon: 'settings', attrs: { 'data-action': 'vault-settings' } })}
    ${v.hasPassword
      ? Button({ label: t('Lock now'), variant: 'secondary', size: 'sm', icon: 'lock', attrs: { 'data-action': 'vault-lock' } })
      : null}
  </div>`;
}

export function renderCredentials() {
  const v = vaultOf();
  if (!typingIn('credentials')) {
    mount(
      '#credsHeader',
      PageHeader({
        title: t('Credentials'),
        description: t('Login accounts for workflows and agents. Passwords stay in an encrypted vault and are typed only on their own website.'),
        actions: html`${v?.state === 'unlocked' && credList().length
          ? ListSearch('credentials', t('Search credentials…'))
          : null}
        ${Button({ label: t('Reload'), icon: 'refresh-cw', attrs: { 'data-action': 'cred-reload' } })}
        ${v?.state === 'unlocked'
          ? Button({ label: t('Add credential'), variant: 'primary', size: 'lg', icon: 'plus', attrs: { 'data-action': 'cred-new' } })
          : null}`,
      }),
    );
  }
  if (state.creds === null) {
    mount('#credsVault', html``);
    return mount('#credsList', html`<p class="col-span-full text-body text-ink-3 py-10 text-center">${t('Loading…')}</p>`);
  }
  if (state.credsError && !v) {
    mount('#credsVault', html``);
    return mount('#credsList', html`<div class="col-span-full pill-error rounded-tile px-3.5 py-3 text-sm">${state.credsError}</div>`);
  }
  // If the vault password box is being typed in, do not rebuild the vault banner, otherwise the text is lost.
  const vaultBox = document.getElementById('credsVault');
  const typing = document.activeElement?.tagName === 'INPUT' && vaultBox.contains(document.activeElement);
  // Compare the state too: if the vault just changed (just created, just opened) it must be redrawn even though the box still has focus.
  if (!typing || vaultBox.dataset.state !== (v?.state ?? '')) {
    mount(vaultBox, v ? VaultPanel(v) : html``);
    vaultBox.dataset.state = v?.state ?? '';
  }
  if (v?.state !== 'unlocked') return mount('#credsList', html``);
  const list = credList();
  // Only search what the list already has: name, service, username, website, field names.
  // Never a secret value; the list from the API does not contain them in the first place.
  const r = pageOf('credentials', list, (c) => [
    c.id,
    c.label,
    c.service,
    c.username,
    c.origins,
    (c.fields ?? []).map((f) => f?.name ?? f),
  ]);
  mount(
    '#credsList',
    html`${r.items.length
      ? html`${r.items.map(CredentialCard)}${Pager('credentials', r)}`
      : list.length
        ? NoMatch('credentials')
        : EmptyState({
          icon: 'key-round',
          title: t('No credentials yet'),
          description: t('Add an account (username, password, 2FA secret) or any name/value pairs such as an API key, then assign it to profiles in the profile settings. Workflows use {{cred.facebook.password}} or {{cred.openai.api_key}}; agents use outis_type with the secret parameter.'),
          actions: Button({ label: t('Add credential'), variant: 'primary', icon: 'plus', attrs: { 'data-action': 'cred-new' } }),
        })}`,
  );
  paintTotp();
}

// --- Vault actions ---------------------------------------------------------

export async function vaultDo(action, body, okMsg) {
  try {
    await api.vaultAction(action, body);
    if (okMsg) showToast(okMsg, 'running');
    await loadCredentials();
    return true;
  } catch (e) {
    showToast(e.message, 'error', 5000);
    return false;
  }
}

export function vaultPwValue() {
  const el = document.getElementById('vaultPw');
  const v = el?.value ?? '';
  if (el) el.value = '';
  el?.blur();
  return v;
}

export function vaultSetup() {
  const pw = vaultPwValue();
  if (pw && pw.length < 8) return showToast(t('The master password needs at least 8 characters.'), 'error', 4000);
  return vaultDo('setup', pw ? { password: pw } : {}, t('Credential vault created'));
}

export function vaultUnlock() {
  const pw = vaultPwValue();
  // Vault without a password: opened with the automatic key (keystore, OUTIS_VAULT_KEY or the .vault-key file).
  if (!vaultOf()?.hasPassword) return vaultDo('unlock', {}, t('Unlocked'));
  if (!pw) return showToast(t('Enter the master password.'), 'error', 4000);
  return vaultDo('unlock', { password: pw }, t('Unlocked'));
}

export function openVaultSettings() {
  const v = vaultOf();
  if (!v) return;
  const keyInFile = v.autoKey === 'file';
  showModal({
    id: 'vault-settings',
    title: t('Credential vault settings'),
    description: t('Every change here needs the current master password (if one is set).'),
    body: html`<div class="space-y-5">
      <div class="space-y-2.5">
        <div class="text-sm font-semibold text-ink">${v.hasPassword ? t('Master password') : t('Set a master password (optional)')}</div>
        ${v.hasPassword ? Field({ id: 'vsCurrent', type: 'password', label: t('Current master password'), size: 'md' }) : null}
        ${Field({ id: 'vsNew', type: 'password', label: t('New master password'), size: 'md', hint: t('At least 8 characters. Needed to reveal secret values, export the vault and use high security mode.') })}
        <div class="flex flex-wrap gap-2">
          ${Button({ label: v.hasPassword ? t('Change') : t('Set'), variant: 'primary', size: 'sm', attrs: { 'data-action': 'vault-set-password' } })}
          ${v.hasPassword
            ? Button({ label: t('Turn off master password'), variant: 'secondary', size: 'sm', icon: 'unlock', attrs: { 'data-action': 'vault-remove-password' } })
            : null}
        </div>
        ${v.hasPassword
          ? html`<p class="field-hint">
              ${v.mode === 'secure'
                ? keyInFile
                  ? t('Turning off the master password switches to convenient mode: the vault key is kept in a .vault-key file next to the vault. Secret values can no longer be revealed and the vault cannot be exported until you set a master password again.')
                  : t('Turning off the master password switches to convenient mode (opens automatically with the operating system key). Secret values can no longer be revealed and the vault cannot be exported until you set a master password again.')
                : t('Turning off the master password: the vault still opens automatically as it does now, but secret values can no longer be revealed and the vault cannot be exported until you set a master password again.')}
            </p>`
          : null}
      </div>

      <div class="space-y-2.5 border-t border-line pt-4">
        <div class="text-sm font-semibold text-ink">${t('Mode')}</div>
        <p class="text-xs text-ink-3 leading-relaxed">
          ${t('Convenient: the vault opens with the operating system key and agents can use it right away. High security: the operating system key is removed, only the master password opens the vault, and it locks itself when idle — malware that can read the keystore still cannot open it.')}
        </p>
        <div class="flex gap-2">
          ${Button({
            label: t('Convenient'),
            variant: v.mode === 'convenient' ? 'primary' : 'secondary',
            size: 'sm',
            attrs: { 'data-action': 'vault-mode', 'data-value': 'convenient' },
          })}
          ${Button({
            label: t('High security'),
            variant: v.mode === 'secure' ? 'primary' : 'secondary',
            size: 'sm',
            disabled: !v.hasPassword,
            attrs: { 'data-action': 'vault-mode', 'data-value': 'secure' },
          })}
        </div>
        ${keyInFile ? html`<p class="field-hint">${t('No operating system key: convenient mode keeps the vault key in a .vault-key file next to the vault.')}</p>` : null}
        ${v.mode === 'secure'
          ? html`<div class="flex items-end gap-2 max-w-xs">
              <div class="flex-1">${Field({ id: 'vsAutolock', type: 'number', label: t('Auto-lock after (minutes)'), size: 'md', value: String(v.autoLockMinutes) })}</div>
              ${Button({ label: t('Save'), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'vault-autolock' } })}
            </div>`
          : null}
      </div>

      <div class="space-y-2.5 border-t border-line pt-4">
        <div class="text-sm font-semibold text-ink">${t('Move to another machine')}</div>
        <p class="text-xs text-ink-3 leading-relaxed">${t('The export file is encrypted with its own passphrase; without it the file is unreadable.')}</p>
        ${Field({ id: 'vsPassphrase', type: 'password', label: t('Passphrase'), size: 'md', hint: t('At least 8 characters. Export: choose a new one. Import: the passphrase used at export.') })}
        <div class="flex flex-wrap items-center gap-2">
          ${Button({ label: t('Export'), variant: 'secondary', size: 'sm', icon: 'download', disabled: !v.hasPassword, attrs: { 'data-action': 'vault-export' } })}
          <label class="btn btn-secondary h-ctl-sm px-3 text-sm rounded-field inline-flex items-center gap-1.5 cursor-pointer">
            ${Icon('upload', 'w-4 h-4')} ${t('Import')}
            <input id="vsImportFile" type="file" accept="application/json,.json" class="hidden" />
          </label>
          ${Switch({ id: 'vsReplace', label: t('Overwrite matching ids'), checked: false, attrs: { 'data-action': 'toggle-switch' } })}
        </div>
        ${!v.hasPassword ? html`<p class="field-hint">${t('Export needs a master password.')}</p>` : null}
      </div>
    </div>`,
    footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
  });
}

export const valOf = (id) => document.getElementById(id)?.value ?? '';

export async function vaultSettingsAction(action, el) {
  const current = valOf('vsCurrent');
  let ok = false;
  if (action === 'vault-set-password') {
    const pw = valOf('vsNew');
    if (pw.length < 8) return showToast(t('The master password needs at least 8 characters.'), 'error', 4000);
    ok = await vaultDo('password', { password: pw, current: current || null }, t('Master password saved'));
  } else if (action === 'vault-remove-password') {
    if (!current) return showToast(t('Enter the current master password.'), 'error', 4000);
    ok = await vaultDo('remove-password', { current }, t('Master password turned off'));
  } else if (action === 'vault-mode') {
    ok = await vaultDo('mode', { mode: el.dataset.value, password: current || null }, t('Mode changed'));
  } else if (action === 'vault-autolock') {
    ok = await vaultDo('autolock', { minutes: Number(valOf('vsAutolock')) }, t('Saved'));
  } else if (action === 'vault-export') {
    const passphrase = valOf('vsPassphrase');
    if (passphrase.length < 8) return showToast(t('The passphrase needs at least 8 characters.'), 'error', 4000);
    try {
      const bundle = await api.vaultAction('export', { password: current, passphrase });
      // Download right in the browser: the file is encrypted with a passphrase, so nothing in it is readable in the clear.
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `outis-credentials-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      URL.revokeObjectURL(url);
      showToast(t('Exported {0} credentials', bundle.count), 'running');
    } catch (e) {
      showToast(e.message, 'error', 5000);
    }
    return;
  }
  if (ok) openVaultSettings();
}

export async function vaultImport(file) {
  const passphrase = valOf('vsPassphrase');
  const replace = document.getElementById('vsReplace')?.getAttribute('aria-checked') === 'true';
  let bundle;
  try {
    bundle = JSON.parse(await file.text());
  } catch {
    return showToast(t('The file is not a vault export JSON.'), 'error', 5000);
  }
  try {
    const r = await api.vaultAction('import', { bundle, passphrase, replace });
    showToast(t('Imported: {0} new, {1} overwritten, {2} skipped', r.added.length, r.replaced.length, r.skipped.length), 'running', 4000);
    await loadCredentials();
  } catch (e) {
    showToast(e.message, 'error', 5000);
  }
}

// --- Add/edit form -----------------------------------------------------------

export let credEditing = null;
/** The kind selected in the form: 'login' (login account) or 'custom' (API key, name/value pairs). */
export let cfKind = 'login';
/**
 * The arbitrary-field rows being edited. `keep` = a secret field already stored: leaving the value box empty keeps it as is
 * (the UI never has the old secret value).
 */
export let cfRows = [];

export function openCredentialForm(id = null) {
  const c = id ? credById(id) : null;
  credEditing = c?.id ?? null;
  cfKind = c ? (isLogin(c) ? 'login' : 'custom') : 'login';
  cfRows = (c?.fields ?? []).map((f) => ({ name: f.name, value: f.secret ? '' : f.value, secret: f.secret, keep: f.secret && f.hasValue }));
  const serviceList = Object.keys(api.SERVICE_ORIGINS);
  showModal({
    id: 'cred-form',
    title: c ? t('Edit {0}', c.id) : t('Add credential'),
    description: c
      ? t('Leave password, 2FA and secret values empty to keep them — the app cannot read the old values')
      : t('One account or one set of keys, assignable to many profiles'),
    body: html`<div class="space-y-4">
      ${Segmented({
        options: [
          { key: 'login', label: t('Login account') },
          { key: 'custom', label: t('API key / custom') },
        ],
        value: cfKind,
        equal: true,
        ariaLabel: t('Credential type'),
        attrs: { 'data-action': 'cf-kind', id: 'cfKind' },
      })}
      <div class="grid grid-cols-2 gap-2.5">
        ${c ? null : Field({ id: 'cfId', label: t('Credential id'), size: 'md', mono: true, placeholder: 'facebook-1', hint: t('Profiles and the audit log refer to this id') })}
        ${Field({
          id: 'cfService',
          label: t('Service'),
          size: 'md',
          mono: true,
          value: c?.service ?? '',
          placeholder: 'facebook',
          attrs: { list: 'cfServices', disabled: !!c?.usedBy?.length },
          hint: c?.usedBy?.length ? t('Assigned to profiles, so it cannot change') : null,
        })}
        ${c ? Field({ id: 'cfLabel', label: t('Label'), size: 'md', value: c.label ?? '' }) : null}
      </div>
      <datalist id="cfServices">${serviceList.map((s) => html`<option value="${s}"></option>`)}</datalist>
      ${c ? null : Field({ id: 'cfLabel', label: t('Label'), size: 'md', placeholder: t('e.g. Shop page') })}
      <div id="cfLoginBox" class="${cx('space-y-4', cfKind !== 'login' && 'hidden')}">
        ${Field({ id: 'cfUsername', label: t('Username / email'), size: 'md', mono: true, value: c?.username ?? '', attrs: { autocomplete: 'off' } })}
        ${Field({
          id: 'cfPassword',
          type: 'password',
          label: t('Password'),
          size: 'md',
          placeholder: c?.hasPassword ? t('empty = keep') : '',
          attrs: { autocomplete: 'new-password' },
        })}
        ${Field({
          id: 'cfTotp',
          type: 'password',
          label: t('2FA secret (TOTP)'),
          size: 'md',
          mono: true,
          placeholder: c?.hasTotp ? t('empty = keep') : t('JBSW Y3DP … or otpauth://totp/…'),
          hint: t('Paste the base32 secret or the whole otpauth:// line (from "Can\'t scan the QR code?" when turning on 2FA).'),
          attrs: { autocomplete: 'off' },
        })}
        ${c?.hasTotp ? Switch({ id: 'cfTotpRemove', label: t('Remove 2FA from this credential'), checked: false, attrs: { 'data-action': 'toggle-switch' } }) : null}
      </div>
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-3">
          <div class="text-sm font-semibold text-ink">${t('Custom fields')}</div>
          ${Button({ label: t('Add field'), variant: 'secondary', size: 'sm', icon: 'plus', attrs: { 'data-action': 'cf-add-field' } })}
        </div>
        <div id="cfFieldRows" class="space-y-2"></div>
        <p class="field-hint">${t('Name/value pairs, e.g. api_key. Use them in workflows as {{cred.<service>.<name>}} — typed into a field, or inside the headers/body of an http step. Secret fields are never shown again; turn "secret" off for plain values such as client_id.')}</p>
      </div>
      ${Field({
        id: 'cfOrigins',
        label: t('Only type on these sites'),
        size: 'md',
        mono: true,
        value: c ? c.origins.join(', ') : '',
        placeholder: t('empty = the service default'),
        hint: t('Domains (facebook.com — includes subdomains, https only) or full origins (http://127.0.0.1:8080), comma separated. For an API key: the API\'s domain, e.g. api.openai.com.'),
      })}
      ${Field({ id: 'cfNote', label: t('Note'), size: 'md', value: c?.note ?? '' })}
      <p id="cfError" class="field-error hidden"></p>
    </div>`,
    footer: html`${Button({ label: t('Cancel'), variant: 'secondary', size: 'lg', attrs: { 'data-action': 'close-modal' } })}
    ${Button({ label: c ? t('Save') : t('Add'), variant: 'primary', size: 'lg', icon: 'check', attrs: { 'data-action': 'cred-save' } })}`,
  });
  renderCfRows();
  document.getElementById(c ? 'cfUsername' : 'cfId')?.focus();
}

/** Reads the text being typed in the field rows into `cfRows` before redrawing, otherwise it is lost. */
export function readCfRows() {
  for (const [i, r] of cfRows.entries()) {
    const n = document.querySelector(`[data-cf-name="${i}"]`);
    const v = document.querySelector(`[data-cf-value="${i}"]`);
    if (n) r.name = n.value;
    if (v) r.value = v.value;
  }
}

export function renderCfRows() {
  const box = document.getElementById('cfFieldRows');
  if (!box) return;
  mount(
    box,
    cfRows.length
      ? html`${cfRows.map(
          (r, i) => html`<div class="flex items-start gap-2">
            <div class="w-2/5 min-w-0">
              ${Field({ id: `cfFieldName${i}`, size: 'md', mono: true, value: r.name, placeholder: 'api_key', attrs: { 'data-cf-name': i, autocomplete: 'off', 'aria-label': t('Field name') } })}
            </div>
            <div class="flex-1 min-w-0">
              ${Field({
                id: `cfFieldValue${i}`,
                type: r.secret ? 'password' : 'text',
                size: 'md',
                mono: true,
                value: r.value,
                placeholder: r.keep ? t('empty = keep') : t('value'),
                attrs: { 'data-cf-value': i, autocomplete: r.secret ? 'new-password' : 'off', 'aria-label': t('Value') },
              })}
            </div>
            ${IconButton({
              icon: r.secret ? 'eye-off' : 'eye',
              label: r.secret ? t('Secret (click to make it a plain value)') : t('Plain value (click to make it secret)'),
              variant: r.secret ? 'secondary' : 'ghost',
              size: 'md',
              attrs: { 'data-action': 'cf-toggle-secret', 'data-value': i, title: r.secret ? t('Secret') : t('Plain value') },
            })}
            ${IconButton({ icon: 'trash-2', label: t('Remove field'), variant: 'ghost', size: 'md', attrs: { 'data-action': 'cf-remove-field', 'data-value': i } })}
          </div>`,
        )}`
      : html`<p class="text-xs text-ink-3">${t('No fields yet.')}</p>`,
  );
}

export function cfAction(action, i) {
  readCfRows();
  if (action === 'cf-add-field') cfRows.push({ name: '', value: '', secret: true, keep: false });
  else if (action === 'cf-remove-field') cfRows.splice(Number(i), 1);
  else if (action === 'cf-toggle-secret') {
    const r = cfRows[Number(i)];
    // A stored secret field changed to a normal one without typing a value: the server keeps the old value, so it will show up.
    if (r) r.secret = !r.secret;
  }
  renderCfRows();
  if (action === 'cf-add-field') document.querySelector(`[data-cf-name="${cfRows.length - 1}"]`)?.focus();
}

export function setCfKind(kind) {
  readCfRows();
  cfKind = kind;
  for (const b of document.querySelectorAll('#cfKind [data-value]')) {
    const on = b.dataset.value === kind;
    b.setAttribute('aria-selected', String(on));
    b.classList.toggle('chip-active', on);
    b.classList.toggle('text-ink-2', !on);
  }
  document.getElementById('cfLoginBox')?.classList.toggle('hidden', kind !== 'login');
  // Choosing API key while there are no fields yet suggests an api_key row.
  if (kind === 'custom' && !cfRows.length) {
    cfRows.push({ name: 'api_key', value: '', secret: true, keep: false });
    renderCfRows();
    document.querySelector('[data-cf-value="0"]')?.focus();
  }
}

export async function saveCredential() {
  const errBox = document.getElementById('cfError');
  if (!errBox) return;
  const fail = (msg) => {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  };
  readCfRows();
  const c = credEditing ? credById(credEditing) : null;
  const origins = valOf('cfOrigins').split(/[\s,]+/).filter(Boolean);
  const totpRemove = document.getElementById('cfTotpRemove')?.getAttribute('aria-checked') === 'true';
  const body = {
    service: valOf('cfService').trim().toLowerCase(),
    label: valOf('cfLabel').trim(),
    note: valOf('cfNote').trim(),
  };
  // A hidden login box (API key kind) is not sent: when creating it is left blank, when editing it is kept as is.
  if (cfKind === 'login') {
    body.username = valOf('cfUsername').trim();
    const password = valOf('cfPassword');
    const totp = valOf('cfTotp').trim();
    if (password) body.password = password;
    if (totp) body.totp = totp;
    if (totpRemove && !totp) body.totp = null;
  }
  const rows = cfRows.filter((r) => r.name.trim() || r.value);
  if (rows.some((r) => !r.name.trim())) return fail(t('Enter a name for every custom field.'));
  body.fields = rows.map((r) => ({ name: r.name.trim(), value: r.value, secret: r.secret }));
  if (origins.length) body.origins = origins;
  if (!body.service) return fail(t('Enter a service, e.g. facebook.'));
  if (!c) {
    body.id = valOf('cfId').trim();
    if (!body.id) return fail(t('Enter a credential id.'));
  } else {
    if (c.usedBy?.length) delete body.service;
    if (!origins.length) body.origins = null;
  }
  try {
    if (c) await api.patchCredential(c.id, body);
    else await api.createCredential(body);
  } catch (e) {
    return fail(e.message);
  }
  // Clear the text in the secret boxes right away; do not let it sit in the DOM (and in cfRows) a second longer.
  for (const f of ['cfPassword', 'cfTotp']) {
    const el = document.getElementById(f);
    if (el) el.value = '';
  }
  cfRows = [];
  closeModal();
  totpCache.delete(c?.id ?? body.id);
  showToast(c ? t('Saved {0}', c.id) : t('Added {0}', body.id), 'running');
  await loadCredentials();
}

export function openCredentialDelete(id) {
  const c = credById(id);
  if (!c) return;
  if (c.usedBy.length) {
    return showModal({
      id: 'cred-in-use',
      title: t('Could not delete {0}', c.id),
      description: t('{0} profiles still use this credential', c.usedBy.length),
      body: html`<div class="space-y-2.5">
        <div class="pill-warn rounded-tile px-3.5 py-3 text-sm">${t('Open the settings of each profile below, unassign this credential, then come back to delete it.')}</div>
        <div class="flex flex-wrap gap-1.5">${c.usedBy.map((pid) => Pill({ label: nameOf(pid), tone: 'neutral' }))}</div>
      </div>`,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    });
  }
  openConfirm({
    title: t('Delete credential {0}?', c.id),
    description: t('Cannot be undone'),
    confirmLabel: t('Delete for good'),
    body: html`<p class="text-sm text-ink-2">${t('The password and 2FA secret stored in the vault go with it. The account on the site is not affected.')}</p>`,
    onYes: async () => {
      closeModal();
      try {
        await api.deleteCredential(c.id);
        showToast(t('Deleted {0}', c.id), 'warn');
      } catch (e) {
        showToast(e.message, 'error', 5000);
      }
      loadCredentials();
    },
  });
}

// --- Reveal password -----------------------------------------------------------
export let revealTimer = null;

export function openReveal(id, field = 'password', value = null) {
  const c = credById(id);
  if (!c) return;
  clearTimeout(revealTimer);
  const hasVaultPassword = vaultOf()?.hasPassword;
  showModal({
    id: 'cred-reveal',
    title: field === 'password' ? t('Reveal password of {0}', c.id) : t('Reveal {0} of {1}', field, c.id),
    description: value
      ? t('Hidden again after 30 seconds')
      : hasVaultPassword
        ? t('Enter the master password. Every reveal is written to the audit log.')
        : t('The vault has no master password, so nobody can reveal secret values — not even you. Set a master password in Vault settings to use Reveal.'),
    body: value
      ? html`<div class="spatial-recessed rounded-tile px-3.5 py-3 flex items-center justify-between gap-3">
          <code class="font-mono text-ink break-all select-all" id="revealValue">${value}</code>
          ${IconButton({ icon: 'copy', label: t('Copy'), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'cred-copy-revealed' } })}
        </div>`
      : hasVaultPassword
        ? html`<div class="space-y-3">
            ${Field({ id: 'rvPassword', type: 'password', label: t('Master password'), size: 'md' })}
            <input type="hidden" id="rvId" value="${c.id}" />
            <input type="hidden" id="rvField" value="${field}" />
          </div>`
        : null,
    footer:
      value || !hasVaultPassword
        ? Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })
        : html`${Button({ label: t('Cancel'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })}
          ${Button({ label: t('Reveal'), variant: 'primary', icon: 'eye', attrs: { 'data-action': 'cred-reveal-go', 'data-id': c.id, 'data-value': field } })}`,
  });
  if (value) {
    revealTimer = setTimeout(() => {
      if (document.getElementById('revealValue')) closeModal();
    }, 30_000);
  } else {
    document.getElementById('rvPassword')?.focus();
  }
}

export async function revealGo(id, field = 'password') {
  const pw = valOf('rvPassword');
  if (!pw) return;
  try {
    const r = await api.revealCredential(id, field, pw);
    openReveal(id, field, r.value);
  } catch (e) {
    showToast(e.message, 'error', 5000);
  }
}

// --- Quick TOTP tool -------------------------------------------------------
export function openTotpTool(result = null) {
  showModal({
    id: 'totp-tool',
    title: t('TOTP generator'),
    description: t('Try a secret before saving it, or get a code for an account you have not stored. The secret is not kept.'),
    body: html`<div class="space-y-3">
      ${Field({ id: 'ttSecret', type: 'password', label: t('Base32 secret or otpauth://'), size: 'md', mono: true, attrs: { autocomplete: 'off' } })}
      ${result
        ? html`<div class="spatial-recessed rounded-tile px-3.5 py-3 flex items-center justify-between gap-3">
            <code class="font-mono text-2xl tracking-widest text-ink">${result.code.slice(0, 3)} ${result.code.slice(3)}</code>
            <span class="text-sm text-ink-3">${t('{0} seconds left', result.remaining)}</span>
            ${IconButton({ icon: 'copy', label: t('Copy code'), variant: 'secondary', size: 'sm', attrs: { 'data-action': 'copy-text', 'data-value': result.code } })}
          </div>`
        : null}
    </div>`,
    footer: html`${Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })}
    ${Button({ label: t('Generate'), variant: 'primary', icon: 'timer', attrs: { 'data-action': 'totp-preview' } })}`,
  });
  document.getElementById('ttSecret')?.focus();
}

export async function totpPreviewGo() {
  const secret = valOf('ttSecret').trim();
  if (!secret) return;
  try {
    openTotpTool(await api.totpPreview(secret));
  } catch (e) {
    showToast(e.message, 'error', 5000);
  }
}

// -----------------------------------------------------------------------------
