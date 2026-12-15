// Creating a profile (POST /profiles), deleting one, the network check, and the time zone / language lists.
import { html, mount, raw } from '../html.mjs';
import { Button, Combobox, Field, Icon, Modal, Spinner, Switch, showToast } from '../components.mjs';
import { CheckRow, CheckSummary } from '../app-components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state, byId, nameOf } from './state.mjs';
import { refresh, run } from './stream.mjs';
import { pxOption, closeDrawer } from './drawer.mjs';
import { openConfirm, closeModal } from './modal.mjs';
import { loadProxies } from './proxies.mjs';
import { render } from './render.mjs';

// -----------------------------------------------------------------------------
// Modal: create a profile (POST /profiles)
// -----------------------------------------------------------------------------

export function openDeleteConfirm(id) {
  const p = byId(id);
  if (!p) return;
  openConfirm({
    title: t('Delete {0}?', p.name),
    description: t('Cannot be undone'),
    confirmLabel: t('Delete for good'),
    body: html`<div class="spatial-recessed rounded-tile px-3.5 py-3 text-sm space-y-1.5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-ink-3">${t('Profile folder')}</span><span class="text-ink tabular-nums">${p.diskSize}</span>
      </div>
      <div class="flex items-center justify-between gap-3">
        <span class="text-ink-3">${t('Cookies, history, device identity')}</span><span class="text-danger">${t('all gone')}</span>
      </div>
      <p class="text-xs text-ink-3 pt-1 leading-relaxed">${t('To keep it, turn on')}<span class="font-mono">compress</span>${t('then close it, or duplicate it under another name first.')}</p>
    </div>`,
    onYes: async () => {
      closeModal();
      await run(id, async () => {
        await api.deleteProfile(id);
        state.profiles = state.profiles.filter((x) => x.id !== id);
        if (state.selectedId === id) closeDrawer();
        showToast(t('Deleted {0}', p.name), 'warn');
        render();
      });
      refresh();
    },
  });
}

// Network check: opens a side tab inside the running profile itself, measures, then closes the tab.
// Takes about 10 seconds because it has to wait for WebRTC to gather all candidates.
export function netcheckModal(id, { loading = false, data = null, error = null } = {}) {
  const root = document.getElementById('modalRoot');
  root.classList.remove('hidden');
  root.classList.add('flex');

  let body;
  if (loading) {
    body = html`<div class="py-8 flex flex-col items-center gap-3 text-ink-2">
      ${Spinner('w-5 h-5')}<span class="text-body">${t('Measuring… waiting for WebRTC candidates, about 10 seconds')}</span>
    </div>`;
  } else if (error) {
    body = html`<div class="pill-error rounded-tile px-3.5 py-3 text-sm">${error}</div>`;
  } else {
    const d = data;
    const leaks = d.webrtcLeaksOtherIp ?? [];
    const rows = [
      { label: `${t('Exit IP')} · ${d.exitIp ?? d.exitError ?? t('unreadable')}`, status: d.exitIp ? 'pass' : 'fail', mono: true },
      { label: `${t('Through proxy')} · ${d.launcher?.proxied ? t('yes') : t('no')}`, status: d.launcher?.proxied ? 'pass' : 'warn' },
      {
        label: t('Timezone · browser {0}, IP {1}', d.browserTimezone, d.exitTimezone ?? '?'),
        status: d.timezoneMatches === true ? 'pass' : d.timezoneMatches === false ? 'fail' : 'warn',
        mono: true,
      },
      { label: t('Language · {0} · {1}', d.language, d.intlLocale), status: 'pass', mono: true },
      {
        label: leaks.length ? t('WebRTC leaks another IP · {0}', leaks.join(', ')) : t('WebRTC leaks no other IP'),
        status: leaks.length ? 'fail' : 'pass',
        mono: leaks.length > 0,
      },
      { label: `navigator.webdriver · ${d.webdriver}`, status: d.webdriver ? 'fail' : 'pass', mono: true },
    ];
    const failed = rows.filter((r) => r.status === 'fail').length;
    body = html`<div class="space-y-2">
      ${CheckSummary({
        passed: failed === 0,
        text: failed === 0 ? t('Network layer is clean') : t('{0} checks failed', failed),
      })}
      ${rows.map(CheckRow)}
      <p class="text-xs text-ink-3 pt-1 leading-relaxed">
        ${t('{0} WebRTC candidates. A time zone that differs from the IP is the clearest sign to anti-bot sites, more than using a proxy at all.', d.webrtcCandidates?.length ?? 0)}
      </p>
    </div>`;
  }

  mount(
    root,
    Modal({
      id: 'netcheck',
      title: `${t('Check network')} · ${nameOf(id)}`,
      description: t('Measured on the running profile, without closing it'),
      body,
      footer: Button({ label: t('Close'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } }),
    }),
  );
}

export async function runNetcheck(id) {
  netcheckModal(id, { loading: true });
  try {
    netcheckModal(id, { data: await api.netcheck(id) });
  } catch (e) {
    netcheckModal(id, { error: e.message });
  }
}

/**
 * Draft of the "New profile" form, kept when the user jumps to adding a proxy midway.
 *
 * There is only ONE `modalRoot`, so opening the proxy form on top of the profile form wipes everything typed. Keeping
 * it here and rebuilding it exactly on return means "quick add proxy" does not turn into
 * "retype the profile name from scratch", which would be slower than the old way.
 */
export const profileDraft = { value: null }; // an object so other modules can set and clear it

// --- Lists for the two selects, time zone / language -----------------------------
//
// Taken from the ICU built into the browser, with no hand-embedded table: a hand-written table is right today
// and next year is missing a few new time zones. `auto` always comes first because it is the right choice for
// most cases: it matches the exit IP, with nothing to think about.
/**
 * ICU in Chrome returns the OLD names of some time zones: `Asia/Saigon` rather than
 * `Asia/Ho_Chi_Minh`, `Asia/Calcutta` rather than `Asia/Kolkata`.
 *
 * For this tool that is not a cosmetic matter. A real Chrome of a real user in Vietnam
 * reports `Asia/Ho_Chi_Minh`; setting a profile to `Asia/Saigon` creates a rare value
 * by hand, which adds one more point of identification. So the list shows the new name, while the old name can still be found
 * (it is part of the text matched against) for anyone used to typing it.
 */
export const RENAMED_ZONES = {
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Europe/Kiev': 'Europe/Kyiv',
  'America/Godthab': 'America/Nuuk',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** 'Asia/Ho_Chi_Minh' -> 'GMT+7'; keeps the minutes when the offset is not a whole hour (India: GMT+5:30). */
export const gmtOffset = (tz) => {
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts();
    const raw = parts.find((x) => x.type === 'timeZoneName')?.value ?? '';
    const m = /GMT([+-])(\d{2}):(\d{2})/.exec(raw);
    if (!m) return 'GMT+0';
    const [, sign, hours, minutes] = m;
    return `GMT${sign}${Number(hours)}${minutes === '00' ? '' : `:${minutes}`}`;
  } catch {
    return '';
  }
};

export const timezoneOptions = () => {
  let zones = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['Asia/Ho_Chi_Minh', 'Asia/Tokyo', 'America/New_York', 'Europe/London', 'UTC'];
  }
  const localTime = (tz) => {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format();
    } catch {
      return '';
    }
  };
  return [
    { value: 'auto', label: 'auto', note: t('follows the exit IP; without a proxy, this machine') },
    ...zones.map((tz) => {
      const name = RENAMED_ZONES[tz] ?? tz;
      // `alias` is extra text matched against: typing "saigon" still finds the Asia/Ho_Chi_Minh row.
      return { value: name, label: name, note: `${gmtOffset(name)} · ${localTime(name)}`, alias: name === tz ? '' : tz };
    }),
  ];
};

// Languages are the opposite: `supportedValuesOf` has no locale list, and listing every
// language x region combination gives thousands of useless rows. Take just the common ones, with the full
// name so people who do not know BCP-47 codes can still find them by typing "Nhật" or "Japanese". // lang-exempt: Vietnamese search term example
export const COMMON_LOCALES = [
  'vi-VN', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN', 'en-SG', 'ja-JP', 'ko-KR',
  'zh-CN', 'zh-TW', 'zh-HK', 'th-TH', 'id-ID', 'ms-MY', 'tl-PH', 'hi-IN',
  'de-DE', 'fr-FR', 'es-ES', 'es-MX', 'it-IT', 'nl-NL', 'pt-BR', 'pt-PT', 'pl-PL',
  'ru-RU', 'tr-TR', 'uk-UA', 'cs-CZ', 'sv-SE', 'da-DK', 'fi-FI', 'nb-NO', 'ar-SA', 'he-IL',
];

export const localeOptions = () => {
  const displayName = (code) => {
    try {
      const vi = new Intl.DisplayNames(['vi'], { type: 'language' }).of(code);
      const en = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
      return vi === en ? vi : `${vi} · ${en}`;
    } catch {
      return '';
    }
  };
  return [
    { value: 'auto', label: 'auto', note: t('follows the exit IP; without a proxy, this machine') },
    ...COMMON_LOCALES.map((code) => ({ value: code, label: code, note: displayName(code) })),
  ];
};

/**
 * Suggested profile name: `profile-01`, `profile-02`... taking the smallest free number.
 *
 * Most profile creations are quick experiments and the name means nothing. Making people type a name makes
 * them stop and invent something they do not need. Prefilled, anyone who wants their own name can still
 * clear it and retype, while anyone who does not care just presses the create button.
 */
/**
 * The collapsible "Advanced" block, shared by the add form and the edit drawer.
 *
 * Uses HTML's own <details> instead of building one: open/close, keyboard and screen reader support
 * come for free, with no extra piece of state to keep in JS. The open state lives in the DOM,
 * so when the draft is collected to rebuild the form it is enough to read the `open` attribute.
 */
export const AdvancedSection = ({ id, body, open = false }) => html`<details
  id="${id}"
  class="rounded-tile border border-line"
  ${open ? raw('open') : null}
>
  <summary class="px-3.5 py-2.5 cursor-pointer text-body text-ink-2 select-none flex items-center gap-2">
    ${Icon('sliders-horizontal', 'w-4 h-4')}
    <span>${t('Advanced')}</span>
    <span class="text-xs text-ink-3">${t('time zone, language, device fingerprint')}</span>
  </summary>
  <div class="px-3.5 pb-3.5 pt-1">${body}</div>
</details>`;

/**
 * The device the site sees: every knob fingerprint-chromium really honours (measured on 148, see
 * docs/engineering-notes.md). Left empty, a field follows the seed. Memory and the GPU model have no switch of their own:
 * the seed picks them, so the form says so instead of showing a box wired to nothing.
 *
 * `prefix` names the inputs ("np" in the create form, "d" in the drawer); `resetId` adds the "new fingerprint" button,
 * which only a saved profile has.
 */
export const FpFields = ({ prefix, v = {}, resetId = null, spec = api.engineSpec(null, null) }) => {
  const val = (x) => (x === null || x === undefined ? '' : String(x));
  const keep = v.fpKeepReal ?? [];
  // An external engine only receives the settings its flags have a placeholder for: show those and nothing wired to nothing.
  const has = (f) => spec.fields.includes(f);
  if (spec.external && !spec.fields.length) {
    return html`<p class="text-xs text-ink-3 leading-relaxed">${t('{0} takes no device settings from Outis: the engine picks its own fingerprint.', spec.label)}</p>`;
  }
  return html`<div class="space-y-2.5">
  ${spec.external
    ? html`<p class="text-xs text-ink-3 leading-relaxed">${t('Only the settings {0} receives through its flags are shown. Outis does not check what the engine does with them.', spec.label)}</p>`
    : null}
  <div class="grid grid-cols-2 gap-2.5">
    ${has('fpPlatform')
      ? html`<div>
      <label class="field-label" for="${prefix}FpPlatform">${t('OS the site sees')}</label>
      <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
        <select id="${prefix}FpPlatform" class="field-input text-body bg-transparent">
          ${pxOption('', spec.external ? t('— engine default —') : t('— this machine\'s —'), val(v.fpPlatform))}
          ${spec.platforms.map((x) => pxOption(x, x, val(v.fpPlatform)))}
        </select>
      </div>
    </div>`
      : null}
    ${!has('fpPlatformVersion') ? null : Field({
      id: `${prefix}FpPlatformVersion`,
      label: t('OS version'),
      mono: true,
      size: 'md',
      value: val(v.fpPlatformVersion),
      placeholder: t('from the seed'),
      hint: t('For example 15.2.0 (macOS) or 19.0.0 (Windows 11).'),
    })}
    ${!has('fpCpuCores') ? null : html`<div>
      <label class="field-label" for="${prefix}FpCpuCores">${t('CPU cores')}</label>
      <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
        <select id="${prefix}FpCpuCores" class="field-input text-body bg-transparent">
          ${pxOption('', t('— from the seed —'), val(v.fpCpuCores))}
          ${api.cpuCoreChoices(v.fpCpuCores).map((n) => pxOption(String(n), String(n), val(v.fpCpuCores)))}
        </select>
      </div>
    </div>`}
    ${!has('fpBrand') ? null : html`<div>
      <label class="field-label" for="${prefix}FpBrand">${t('Browser')}</label>
      <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
        <select id="${prefix}FpBrand" class="field-input text-body bg-transparent">
          ${pxOption('', 'Chrome', val(v.fpBrand))}
          ${pxOption('Edge', 'Edge', val(v.fpBrand))}
        </select>
      </div>
    </div>`}
  </div>
  ${!has('fpSeed') ? null : Field({
    id: `${prefix}FpSeed`,
    label: t('Fingerprint seed'),
    mono: true,
    size: 'md',
    value: val(v.fpSeed),
    placeholder: t('derived from the profile ID'),
    hint: spec.external
      ? t('Passed to the engine as {seed}; what it changes is up to the engine.')
      : t('The seed picks the memory, GPU, audio noise and every field left empty above. Memory and GPU have no setting of their own.'),
  })}
  ${!has('fpKeepReal') ? null : html`<div>
    ${Switch({
      id: `${prefix}FpKeepAudio`,
      label: t('Real audio of this machine'),
      description: t('No audio noise: sites see this machine\'s real audio output'),
      checked: keep.includes('audio'),
      attrs: { 'data-action': 'toggle-switch' },
    })}
    ${Switch({
      id: `${prefix}FpKeepGpu`,
      label: t('Real GPU of this machine'),
      description: t('WebGL reports this machine\'s GPU instead of the one the seed picks'),
      checked: keep.includes('gpu'),
      attrs: { 'data-action': 'toggle-switch' },
    })}
  </div>`}
  ${resetId && has('fpSeed')
    ? html`<div class="flex items-center justify-between gap-3 pt-1">
        <p class="text-xs text-ink-3 leading-relaxed">${t('Switch to a brand-new device: a new seed, the settings above cleared.')}</p>
        ${Button({ label: t('New fingerprint'), size: 'sm', variant: 'secondary', icon: 'refresh-cw', attrs: { 'data-action': 'reset-fp', 'data-id': resetId } })}
      </div>`
    : null}
</div>`;
};

/**
 * The fingerprint fields of a form, as `fpChanges` takes them. A field the form does not show is undefined, so
 * `fpChanges` leaves it as it is instead of clearing it.
 */
export const readFp = (prefix) => {
  const el = (s) => document.getElementById(`${prefix}${s}`);
  const keepAudio = el('FpKeepAudio');
  const keepGpu = el('FpKeepGpu');
  return {
    fpPlatform: el('FpPlatform')?.value,
    fpSeed: el('FpSeed')?.value,
    fpPlatformVersion: el('FpPlatformVersion')?.value,
    fpCpuCores: el('FpCpuCores')?.value,
    fpBrand: el('FpBrand')?.value,
    fpKeepReal: keepAudio || keepGpu
      ? [
          ...(keepAudio?.getAttribute('aria-checked') === 'true' ? ['audio'] : []),
          ...(keepGpu?.getAttribute('aria-checked') === 'true' ? ['gpu'] : []),
        ]
      : undefined,
  };
};

/**
 * "New fingerprint": confirm first, and ask whether the cookies and sessions go too. Keeping them while the device
 * changes lets a site see the same logged-in account on a new device, which is the user's call.
 */
export function openResetFpConfirm(id) {
  const p = byId(id);
  if (!p) return;
  if (p.status !== 'stopped') return showToast(t('Close {0} before making a new fingerprint', p.name), 'warn', 4000);
  openConfirm({
    title: t('New fingerprint for {0}?', p.name),
    description: t('The seed and the device settings are replaced; the OS, proxy, time zone and language stay.'),
    confirmLabel: t('New fingerprint'),
    body: html`<label class="spatial-recessed rounded-tile px-3.5 py-3 text-sm flex items-start gap-3 cursor-pointer">
      <input type="checkbox" id="resetFpClear" class="mt-0.5" checked />
      <span>
        <span class="block text-ink">${t('Also delete cookies, logins and history')}</span>
        <span class="block text-xs text-ink-3 pt-0.5">${t('Cannot be undone: every account in the profile gets logged out. Downloaded files are kept.')}</span>
        <span class="block text-xs text-warn-soft-ink pt-1">${t('Keeping the cookies lets sites see the old accounts on the new device and link the two identities.')}</span>
      </span>
    </label>`,
    onYes: async () => {
      const clearData = !!document.getElementById('resetFpClear')?.checked;
      closeModal();
      await run(id, async () => {
        const v = await api.resetFingerprint(id, clearData);
        showToast(clearData ? t('{0}: new fingerprint (seed {1}), browsing data deleted', p.name, v.fpSeed) : t('{0}: new fingerprint (seed {1})', p.name, v.fpSeed), 'running', 5000);
        closeDrawer();
      });
      refresh();
    },
  });
}

export const suggestedName = () => {
  const taken = new Set(state.profiles.flatMap((p) => [p.id, p.name.toLowerCase()]));
  for (let i = 1; i <= 999; i++) {
    const candidate = `profile-${String(i).padStart(2, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `profile-${Date.now()}`;
};

export const readProfileForm = () => ({
  engine: document.getElementById('npEngine')?.value || null,
  template: document.getElementById('npTemplate')?.value || null,
  name: document.getElementById('npName')?.value ?? '',
  proxyId: document.getElementById('npProxyId')?.value ?? '',
  proxy: document.getElementById('npProxy')?.value ?? '',
  timezone: document.getElementById('npTz')?.value ?? 'auto',
  locale: document.getElementById('npLocale')?.value ?? 'auto',
  ...readFp('np'),
  compress: document.getElementById('npCompress')?.getAttribute('aria-checked') === 'true',
  reopenLast: document.getElementById('npReopenLast')?.getAttribute('aria-checked') !== 'false',
  headless: document.getElementById('npHeadless')?.getAttribute('aria-checked') === 'true',
  // If "Advanced" was opened and only then add proxy was pressed, it must still be open on return, otherwise what was just
  // typed in it vanishes from sight although it is still in the form.
  advancedOpen: document.getElementById('npAdv')?.open ?? false,
});

export function openModal(template = null, draft = null) {
  const root = document.getElementById('modalRoot');
  root.classList.remove('hidden');
  root.classList.add('flex');
  const candidates = state.profiles.filter((p) => p.status === 'stopped' && !p.archived);
  // Shared proxy list. On the first open of the form, if not yet loaded, call it right away; loadProxies()
  // calls render() when done, but the modal is not inside render() so it must rebuild itself.
  if (state.proxies === null) loadProxies().then(() => { if (document.getElementById('npName')) openModal(template, readProfileForm()); });
  const proxyList = state.proxies ?? [];
  const d = draft ?? {};
  // A clone runs on its template's engine, whether it came from the Duplicate menu or the "Copy from profile" select;
  // otherwise the user may pick one of the engines they registered.
  const copyOf = template ?? d.template ?? null;
  const fromTemplate = copyOf ? byId(copyOf)?.engine ?? api.MANAGED_ENGINE : null;
  const engineField = api.engineSelect(state.engines, { value: fromTemplate ?? d.engine ?? api.MANAGED_ENGINE, fixed: !!fromTemplate });
  const engine = engineField.value;
  const spec = api.engineSpec(state.engines, engine);

  mount(
    root,
    Modal({
      id: 'new-profile',
      title: template ? t('Duplicate {0}', nameOf(template)) : t('New profile'),
      description: template
        ? t('Copies the contents with a copy-on-write clone; the device identity is generated fresh')
        : t('A separate browser identity with its own data directory'),
      body: html`<div class="space-y-4">
        ${Field({
          id: 'npName',
          label: t('Profile name'),
          placeholder: t('for example Facebook Shop 1'),
          value: d.name ?? (template ? `${nameOf(template)}-copy` : suggestedName()),
          hint: t('Any name you like, spaces included. You can rename it later.'),
        })}
        <div>
          <div class="flex items-end justify-between gap-2 mb-1.5">
            <label class="field-label mb-0" for="npEngine">${t('Engine')}</label>
            ${engineField.addEngine
              ? Button({ label: t('Add engine'), variant: 'ghost', size: 'xs', icon: 'plus', attrs: { 'data-action': 'eng-from-profile' } })
              : null}
          </div>
          <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
            <select id="npEngine" class="field-input text-body bg-transparent" ${engineField.disabled ? raw('disabled') : null}>
              ${engineField.options.map((o) => pxOption(o.value, o.label, engine))}
            </select>
          </div>
          <p class="field-hint">${engineField.hint}</p>
        </div>
        <div>
          <div class="flex items-end justify-between gap-2 mb-1.5">
            <label class="field-label mb-0" for="npProxyId">Proxy</label>
            ${Button({
              label: t('Add proxy'),
              variant: 'ghost',
              size: 'xs',
              icon: 'plus',
              attrs: { 'data-action': 'px-new-from-profile' },
            })}
          </div>
          <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
            <select id="npProxyId" class="field-input text-body bg-transparent">
              ${pxOption('', t('— no proxy —'), d.proxyId ?? '')}
              ${proxyList.map((px) => pxOption(px.id, `${px.name} · ${px.endpoint}`, d.proxyId ?? ''))}
            </select>
          </div>
          <p class="field-hint">
            ${state.proxies === null
              ? t('Loading the proxy list…')
              : proxyList.length
                ? t('Pick a saved route, or type a URL below.')
                : t('No saved proxies yet. Use "Add proxy" above, or type a URL below.')}
          </p>
        </div>
        ${AdvancedSection({
          id: 'npAdv',
          open: d.advancedOpen ?? false,
          body: html`<div class="space-y-4">
            ${Field({
              id: 'npProxy',
              label: t('Or type a proxy URL'),
              mono: true,
              size: 'md',
              value: d.proxy ?? '',
              placeholder: 'socks5://user:pass@host:port',
              hint: t('For a route you do not want to store.'),
            })}
            <div class="grid grid-cols-2 gap-2.5">
              ${Combobox({ id: 'npTz', label: t('Time zone'), value: d.timezone ?? 'auto', options: timezoneOptions(), size: 'md' })}
              ${Combobox({ id: 'npLocale', label: t('Language'), value: d.locale ?? 'auto', options: localeOptions(), size: 'md' })}
            </div>
            ${FpFields({ prefix: 'np', v: d, spec })}
          </div>`,
        })}
        ${template
          ? html`<input type="hidden" id="npTemplate" value="${template}" />`
          : candidates.length
            ? html`<div>
                <label class="field-label" for="npTemplate">${t('Copy from profile (optional)')}</label>
                <div class="spatial-recessed h-ctl-md px-3 rounded-field flex items-center">
                  <select id="npTemplate" class="field-input text-body bg-transparent">
                    ${pxOption('', t('— do not copy —'), d.template ?? '')}
                    ${candidates.map((p) => pxOption(p.id, p.name, d.template ?? ''))}
                  </select>
                </div>
              </div>`
            : html`<input type="hidden" id="npTemplate" value="" />`}
        <div class="border-t border-line pt-2">
          ${Switch({
            id: 'npCompress',
            label: t('Archive on close'),
            description: t('Saves disk, slightly slower to reopen'),
            checked: d.compress ?? false,
            attrs: { 'data-action': 'toggle-switch' },
          })}
          ${Switch({
            id: 'npReopenLast',
            label: t('Reopen last page'),
            description: t('Starting the profile opens the last web page it was on'),
            checked: d.reopenLast ?? true,
            attrs: { 'data-action': 'toggle-switch' },
          })}
          ${Switch({
            id: 'npHeadless',
            label: t('Run without a window (headless)'),
            description: t('No window on screen; drive it through MCP or the Local API'),
            checked: d.headless ?? false,
            attrs: { 'data-action': 'toggle-switch' },
          })}
        </div>
        <p id="npError" class="field-error hidden"></p>
      </div>`,
      footer: html`${Button({ label: t('Cancel'), size: 'lg', attrs: { 'data-action': 'close-modal' } })}
      ${Button({
        label: t('Create profile'),
        variant: 'primary',
        size: 'lg',
        icon: 'check',
        attrs: { 'data-action': 'create' },
      })}`,
    }),
  );
  document.getElementById('npName')?.focus();
}

export function createProfile() {
  const name = document.getElementById('npName').value.trim();
  const proxyId = document.getElementById('npProxyId')?.value || '';
  const proxy = document.getElementById('npProxy').value.trim();
  const timezone = document.getElementById('npTz').value.trim();
  const locale = document.getElementById('npLocale').value.trim();
  const fp = api.fpChanges(readFp('np'));
  const template = document.getElementById('npTemplate')?.value || undefined;
  const compress = document.getElementById('npCompress').getAttribute('aria-checked') === 'true';
  const reopenLast = document.getElementById('npReopenLast').getAttribute('aria-checked') === 'true';
  const headless = document.getElementById('npHeadless').getAttribute('aria-checked') === 'true';
  const engine = document.getElementById('npEngine')?.value || api.MANAGED_ENGINE;
  const errBox = document.getElementById('npError');

  const fail = (msg) => {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  };
  // After fixing and pressing again, if the old error text is still there the user thinks it is still wrong.
  errBox.textContent = '';
  errBox.classList.add('hidden');
  if (!name) return fail(t('Enter a profile name.'));

  // Choosing in the select above and typing a URL directly are mutually exclusive; the server refuses if both are sent.
  // Say so here instead of letting it become a confusing 400 error after the button was pressed.
  if (proxyId && proxy) return fail(t('You picked a saved proxy and typed a URL. Keep only one.'));
  if (proxy) {
    const error = api.proxyUrlError(proxy);
    if (error) return fail(error);
  }

  if (fp.error) return fail(fp.error);

  const body = { name, compress };
  // The managed engine is the default: only an external one is sent. With a template the server checks the two match
  // (400 template_engine) rather than quietly cloning onto the template's engine.
  if (engine !== api.MANAGED_ENGINE) body.engine = engine;
  if (!reopenLast) body.reopenLast = false; // unset = on, so only send it when turned off
  if (headless) body.headless = true; // unset = a window
  if (proxyId) body.proxyId = proxyId;
  if (proxy) body.proxy = proxy;
  if (timezone) body.timezone = timezone;
  if (locale) body.locale = locale;
  Object.assign(body, fp.body);
  if (template) body.template = template;

  return run(null, async () => {
    await api.createProfile(body);
    showToast(t('Created {0}', name), 'running');
    closeModal();
  }, { onError: fail });
}
