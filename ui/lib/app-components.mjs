// =============================================================================
// APP COMPONENTS — UI pieces tied to the stealth browser's domain.
//
// Unlike components.mjs (a pure design system that knows nothing about profiles),
// this file assembles those pieces into the profile card, the session row, the network
// check row... It is split out so the design system can be reused for other screens, while the part
// below changes with the domain without touching the tokens.
//
// Shape of a `profile` (matches profiles.json + the Local API):
//   { id, name, initials, status, debugPort,
//     proxySummary, proxyCountry, timezone, language,
//     diskSize, lastOpened, ramMb, cpuPct, uptime, frozen,
//     proxyIssue, running }
//   status: 'running' | 'starting' | 'stopped' | 'error'
//   proxyIssue: null, or { count, short, label, detail } when the upstream is refusing
//   running: flag saying the process is alive, even when status is 'error' because the proxy is broken
// =============================================================================

import { html, cx, raw, escapeHtml } from './html.mjs';
import { Avatar, Button, Icon, IconButton, MetaRow, Pill } from './components.mjs';
import { t } from './i18n.mjs';

/** Profile status -> colour tone shared by the pill and the avatar. */
export const toneOf = (status) =>
  status === 'running' || status === 'starting' ? 'running' : status === 'error' ? 'error' : 'neutral';

/** Standard status label. Use exactly these four states everywhere. */
export function StatusPill(status) {
  if (status === 'running') return Pill({ label: t('Running'), tone: 'running', dot: true });
  if (status === 'starting') return Pill({ label: t('Starting…'), tone: 'running', spinner: true });
  if (status === 'error') return Pill({ label: t('Proxy error'), tone: 'error', dot: true });
  return Pill({ label: t('Stopped'), tone: 'neutral' });
}

/** Main action button of a profile: Start / Stop / starting. */
export function RunButton(profile, { size = 'md' } = {}) {
  if (profile.status === 'starting') {
    return Button({ label: t('Starting…'), variant: 'secondary', size, loading: true, class: 'cursor-wait shrink-0' });
  }
  // status can be 'error' while the process is still alive (broken proxy); in that case
  // `running` is the flag that tells the truth about the process, and status is only for colouring.
  const running = profile.running ?? profile.status === 'running';
  return Button({
    label: running ? t('Stop') : t('Start'),
    variant: running ? 'stop' : 'start',
    size,
    minWidth: running ? 'min-w-[80px]' : 'min-w-[82px]',
    class: 'shrink-0',
    attrs: { 'data-action': 'toggle-run', 'data-id': profile.id },
  });
}

/** Country flag as two letters, enough without an SVG set. The code comes from proxy data so it is still escaped. */
export function CountryBadge(code) {
  const cls =
    'pill-neutral shrink-0 w-[22px] h-[15px] rounded-[3px] flex items-center justify-center ' +
    'font-mono text-[9px] font-semibold tracking-wide leading-none';
  return html`<span class="${cls}">${String(code ?? '??').toUpperCase().slice(0, 2)}</span>`;
}

/** Profile card in the grid. The whole card is clickable to open the drawer. */
export function ProfileCard(profile, { selected = false } = {}) {
  const running = profile.running ?? profile.status === 'running';
  return html`<article
    data-action="open-drawer"
    data-id="${profile.id}"
    tabindex="0"
    class="${cx(
      'spatial-card is-interactive rounded-card px-3.5 py-3 flex flex-col justify-between cursor-pointer',
      selected && 'is-selected',
    )}"
  >
    <div>
      <div class="flex items-center justify-between gap-2 mb-2.5">
        <div class="flex items-center gap-2.5 min-w-0">
          ${Avatar({ initials: profile.initials, tone: toneOf(profile.status) })}
          <h2 class="text-heading font-semibold text-ink truncate">${profile.name}</h2>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${profile.temporary ? Pill({ label: t('Temporary'), tone: 'warn' }) : null}
          ${StatusPill(profile.status)}
          ${IconButton({
            icon: 'more-horizontal',
            label: t('Options for {0}', profile.name),
            size: 'sm',
            class: 'w-7 h-7',
            attrs: { 'data-action': 'open-menu', 'data-id': profile.id },
          })}
        </div>
      </div>

      <div class="space-y-1 text-sm text-ink-2 tabular-nums">
        ${MetaRow({
          icon: 'chrome',
          text: raw(`<span class="text-ink font-medium">${'fingerprint-chromium'}</span>`),
          trailing: running && profile.debugPort ? `:${profile.debugPort}` : null,
        })}
        ${MetaRow({
          leading: CountryBadge(profile.proxyCountry),
          text: profile.proxySummary,
          // The proxy points at an entry that has been deleted from the store: nothing is broken until
          // Start is pressed, but finding out then is too late.
          tone: profile.status === 'error' ? 'error' : profile.proxyMissing ? 'warn' : null,
        })}
        ${profile.proxyIssue && profile.proxyIssue.level !== 'noise'
          ? MetaRow({
              icon: 'alert-triangle',
              tone: profile.proxyIssue.level === 'down' ? 'error' : 'warn',
              text: raw(
                `<span title="${escapeHtml(profile.proxyIssue.detail)}">${escapeHtml(profile.proxyIssue.label)}</span>`,
              ),
            })
          : null}
        ${MetaRow({
          icon: 'clock',
          text: raw(
            `${escapeHtml(profile.timezoneLabel ?? profile.timezone)}` +
              `<span class="text-ink-3 mx-1">·</span>${escapeHtml(profile.localeLabel ?? profile.language)}`,
          ),
        })}
      </div>
    </div>

    <div class="mt-3 pt-2.5 border-t border-line flex items-center justify-between gap-3">
      <span class="text-xs text-ink-3 tabular-nums truncate">${profile.diskSize} · ${profile.lastOpened}</span>
      ${RunButton(profile)}
    </div>
  </article>`;
}

/** A running session row. */
export function SessionRow(profile) {
  const ws = `ws://127.0.0.1:${profile.debugPort}`;
  return html`<div class="spatial-card rounded-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
    <div class="flex items-center gap-2.5 min-w-[185px]">
      ${Avatar({ initials: profile.initials, tone: profile.proxyIssue?.level === 'down' ? 'error' : 'running' })}
      <div>
        <div class="flex items-center gap-2">
          <span class="text-heading font-semibold text-ink">${profile.name}</span>
          ${profile.frozen ? Pill({ label: t('Frozen'), tone: 'warn' }) : null}
          ${profile.proxyIssue && profile.proxyIssue.level !== 'noise'
            ? Pill({
                label: profile.proxyIssue.short,
                tone: profile.proxyIssue.level === 'down' ? 'error' : 'warn',
                dot: true,
              })
            : null}
        </div>
        <div
          class="${cx(
            'text-sm flex items-center gap-1.5 mt-0.5',
            profile.proxyIssue?.level === 'down' ? 'text-danger' : 'text-ink-2',
          )}"
        >
          ${CountryBadge(profile.proxyCountry)}<span
            title="${profile.proxyIssue ? profile.proxyIssue.detail : ''}"
            >${profile.proxySummary}${profile.proxyIssue && profile.proxyIssue.level !== 'noise'
              ? t(' · {0}/{1} failed', profile.proxyIssue.fails, profile.proxyIssue.fails + profile.proxyIssue.oks)
              : ''}</span
          >
        </div>
      </div>
    </div>

    <div class="flex items-center gap-5 text-body">
      ${[
        { label: t('Uptime'), value: profile.uptime },
        { label: 'RAM', value: profile.ramMb == null ? '—' : `${profile.ramMb} MB` },
        { label: 'CPU', value: profile.cpuPct ?? '—' },
        { label: t('Process'), value: profile.processes ?? '—' },
      ].map(
        (c) => html`<div>
          <div class="text-xs text-ink-3">${c.label}</div>
          <div class="font-mono text-ink font-medium">${c.value}</div>
        </div>`,
      )}
    </div>

    <div class="spatial-recessed rounded-full pl-3.5 pr-1.5 py-1 flex items-center gap-2.5">
      <code class="font-mono text-sm text-ink">${ws}</code>
      ${Button({
        label: t('Copy'),
        size: 'xs',
        icon: 'copy',
        attrs: { 'data-action': 'copy', 'data-value': ws },
      })}
    </div>

    <div class="flex items-center gap-2">
      ${profile.freezable === false
        ? ''
        : Button({
            label: profile.frozen ? t('Resume') : t('Freeze'),
            variant: 'secondary',
            size: 'sm',
            icon: profile.frozen ? 'play' : 'pause',
            attrs: { 'data-action': 'toggle-freeze', 'data-id': profile.id },
          })}
      ${Button({
        label: t('Stop'),
        variant: 'stop',
        size: 'sm',
        attrs: { 'data-action': 'toggle-run', 'data-id': profile.id },
      })}
    </div>
  </div>`;
}

/** One network check result row. status: 'pass' | 'warn' | 'fail'. */
export function CheckRow({ label, status, mono = false }) {
  const badge =
    status === 'pass'
      ? Pill({ label: t('Pass'), tone: 'running' })
      : status === 'warn'
        ? Pill({ label: t('Warn'), tone: 'warn' })
        : Pill({ label: t('Fail'), tone: 'error' });
  return html`<div
    class="${cx(
      'spatial-card rounded-tile px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-sm',
      status === 'fail' && 'border-danger-soft-line',
    )}"
  >
    <span class="${cx('text-ink font-medium truncate', mono && 'font-mono text-sm')}">${label}</span>
    ${badge}
  </div>`;
}

/** Summary banner at the top of the check list. */
export function CheckSummary({ passed, text }) {
  return html`<div
    class="${cx('p-3.5 rounded-tile flex items-center justify-between gap-2', passed ? 'pill-running' : 'pill-error')}"
  >
    <div class="flex items-center gap-2 font-semibold text-body">
      ${Icon(passed ? 'check-circle-2' : 'alert-triangle', 'w-4 h-4 shrink-0')}<span>${text}</span>
    </div>
  </div>`;
}
