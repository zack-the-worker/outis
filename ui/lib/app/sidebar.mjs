// The sidebar, the error banner, and the first-launch download of fingerprint-chromium.
import { html, mount, cx } from '../html.mjs';
import { Button, Icon, NavItem, Segmented, getTheme, showToast } from '../components.mjs';
import { LANGS, getLang, t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { state, NAV, live } from './state.mjs';
import { run } from './stream.mjs';

// -----------------------------------------------------------------------------
// Sidebar and error banner
// -----------------------------------------------------------------------------

export function renderSidebar() {
  mount(
    '#sidebarNav',
    html`${NAV.map((item) =>
      NavItem({
        ...item,
        // Labels in NAV are English sentences (dictionary keys), translated at draw time so switching language takes effect immediately.
        label: t(item.label),
        active: state.nav === item.key,
        badge:
          item.key === 'profiles'
            ? state.profiles.length
            : item.key === 'sessions'
              ? live().length
              : item.key === 'proxies'
                ? (state.proxies?.length ?? null)
                : item.key === 'credentials'
                  ? (state.creds?.credentials?.length ?? null)
                  : item.key === 'workflows'
                    ? (state.workflows?.length ?? null)
                    : null,
        badgeTone: item.key === 'sessions' && live().length ? 'running' : 'neutral',
      }),
    )}`,
  );

  // The running version next to the wordmark, so a screenshot or bug report says which build it came from.
  const version = document.querySelector('#appVersion');
  if (version) version.textContent = api.appVersion() ?? '';

  // Button that installs MCP + the Outis skill for AI apps, above the theme picker. It is the accent button until an AI
  // app has both (the banner asks for it too), and then steps back; a dot says an installed copy is out of date.
  const level = api.mcpSetup(state.mcp)?.level;
  const todo = level === 'missing' || level === 'skill';
  mount(
    '#mcpInstall',
    html`<div class="relative">
      ${Button({
        label: todo ? t('Install MCP & Skill') : t('MCP & Skill'),
        icon: 'plug-zap',
        variant: todo ? 'primary' : 'secondary',
        size: 'sm',
        class: 'w-full justify-center',
        attrs: {
          'data-action': 'mcp-open',
          title: level === 'update' ? t('An update for MCP & Skill is available') : t('Let Claude, ChatGPT (Codex), Gemini, Cursor... drive Outis over MCP, with the skill that teaches them how'),
        },
      })}
      ${level === 'update' ? html`<span class="absolute top-0 right-1 w-2 h-2 rounded-full bg-warn-soft-ink" aria-hidden="true"></span>` : null}
    </div>`,
  );

  // The Light/Dark pair says outright which mode is active, replacing a toggle that makes you read the label and infer the opposite.
  mount(
    '#themeSwitch',
    Segmented({
      equal: true,
      ariaLabel: t('Appearance'),
      value: getTheme(),
      attrs: { 'data-action': 'theme' },
      options: [
        { key: 'light', label: t('Light') },
        { key: 'dark', label: t('Dark') },
      ],
    }),
  );

  // Two buttons rather than one toggle: with two languages, a toggle forces the user to read the label
  // and work out where they are. Two buttons say outright which one is on.
  mount(
    '#langSwitch',
    html`${LANGS.map(
      (l) => html`<button
        type="button"
        class="${cx(
          'btn h-ctl-sm px-3 text-sm rounded-field flex-1',
          getLang() === l.code ? 'btn-primary' : 'btn-secondary',
        )}"
        data-action="set-lang"
        data-lang="${l.code}"
        aria-pressed="${getLang() === l.code ? 'true' : 'false'}"
        title="${l.name}"
      >
        ${l.short}
      </button>`,
    )}`,
  );

  // Labels in index.html are static HTML and cannot go through t(); set them again after every draw.
  document.getElementById('sidebarNav')?.setAttribute('aria-label', t('Main navigation'));
  document.getElementById('detailDrawer')?.setAttribute('aria-label', t('Profile settings'));
  document.getElementById('ornamentBar')?.setAttribute('aria-label', t('Process status'));

  const ok = !state.apiError;
  mount(
    '#engineStatus',
    html`<span class="flex items-center gap-1.5 shrink-0">
        <span class="${cx('w-1.5 h-1.5 rounded-full', ok ? 'bg-accent' : 'bg-danger')}"></span>
        <span>${ok ? 'Local API' : t('Disconnected')}</span>
      </span>
      <span class="text-ink-3 font-mono text-micro truncate min-w-0" title="${location.host}">${location.host}</span>`,
  );
}

// --- First-launch download of fingerprint-chromium ---------------------------

export async function loadEngines() {
  try {
    setEngines(await api.listEngines());
  } catch {
    // Not fatal: the banner simply does not show; the next reconnect tries again.
  }
}

export function setEngines(engines) {
  const fp = (list) => list?.find((e) => e.id === 'fingerprint-chromium')?.state;
  const before = fp(state.engines);
  state.engines = engines;
  // Say it once when the download finishes in front of the user; a page loaded later just shows no banner.
  if (before && before !== 'installed' && fp(engines) === 'installed') {
    showToast(t('fingerprint-chromium is installed; profiles can open now'), 'running', 5000);
  }
  renderEngineBanner();
}

export async function installEngine() {
  try {
    setEngines([...(state.engines ?? []).filter((e) => e.id !== 'fingerprint-chromium'), await api.installEngine('fingerprint-chromium')]);
  } catch (e) {
    showToast(e.message, 'error', 5000);
  }
}

// index.html is static; the banner slot is created next to the API error banner the first time it is needed.
export function renderEngineBanner() {
  let el = document.getElementById('engineBanner');
  if (!el) {
    const anchor = document.getElementById('apiBanner');
    if (!anchor) return;
    el = document.createElement('div');
    el.id = 'engineBanner';
    anchor.after(el);
  }
  const b = api.engineBanner(state.engines);
  // render() runs on every 2-second metrics beat; rebuilding an unchanged banner would steal focus from its button
  // and could swallow a click that lands mid-rebuild. The language is part of the key so switching it redraws.
  const key = JSON.stringify([b, getLang()]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.className = b ? 'mb-4' : 'hidden';
  if (!b) {
    el.innerHTML = '';
    return;
  }
  mount(
    el,
    html`<div class="${cx(b.tone === 'error' ? 'pill-error' : 'pill-neutral', 'rounded-tile px-4 py-3 flex items-start gap-2.5 text-body')}" role="status">
      ${Icon(b.tone === 'error' ? 'alert-triangle' : 'download', 'w-4 h-4 shrink-0 mt-0.5')}
      <div class="flex-1 min-w-0">
        <div class="font-semibold">${b.title}</div>
        <div class="mt-0.5 opacity-90 break-words">${b.detail}</div>
        ${b.pct != null
          ? html`<div class="mt-2 h-1.5 rounded-full bg-ink-3/20 overflow-hidden" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${b.pct}">
              <div class="h-full bg-accent rounded-full" style="width: ${b.pct}%"></div>
            </div>`
          : null}
      </div>
      ${b.action
        ? Button({ label: b.action === 'retry' ? t('Retry') : t('Download'), icon: b.action === 'retry' ? 'rotate-cw' : 'download', size: 'sm', variant: 'secondary', attrs: { 'data-action': 'engine-install' } })
        : null}
    </div>`,
  );
}

export function renderBanner() {
  const banner = document.getElementById('apiBanner');
  if (!state.apiError) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  banner.classList.remove('hidden');
  const noToken = state.apiError.code === 'no_token' || state.apiError.status === 401;
  mount(
    banner,
    html`<div class="pill-error rounded-tile px-4 py-3 flex items-start gap-2.5 text-body">
      ${Icon('alert-triangle', 'w-4 h-4 shrink-0 mt-0.5')}
      <div>
        <div class="font-semibold">${noToken ? t('No token on this page') : t('Cannot reach the Local API')}</div>
        <div class="mt-0.5 opacity-90">
          ${noToken
            ? html`${t('Open the UI through the Local API itself: run')} <code class="font-mono">npm run ui</code>${t('then into')}<code class="font-mono">http://127.0.0.1:7777/</code>.`
            : state.apiError.message}
        </div>
      </div>
    </div>`,
  );
}
