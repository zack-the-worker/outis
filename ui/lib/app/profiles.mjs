// The Profiles and Sessions views.
import { html, mount } from '../html.mjs';
import { Button, EmptyState, PageHeader, Segmented, StatTile } from '../components.mjs';
import { ProfileCard, SessionRow } from '../app-components.mjs';
import { t } from '../i18n.mjs';
import { state, shown, live } from './state.mjs';
import { pageOf, typingIn, ListSearch, Pager, NoMatch } from './listing.mjs';

// -----------------------------------------------------------------------------
// View: Profiles
// -----------------------------------------------------------------------------

export function renderProfilesHeader() {
  // While typing in the search box do not redraw the header, otherwise the caret would jump.
  if (typingIn('profiles')) return;

  const counts = {
    all: state.profiles.length,
    running: state.profiles.filter((p) => shown(p).status === 'running' || shown(p).status === 'starting').length,
    stopped: state.profiles.filter((p) => shown(p).status === 'stopped').length,
    error: state.profiles.filter((p) => shown(p).status === 'error').length,
  };

  mount(
    '#profilesHeader',
    html`<header class="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div class="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
        <h1 class="text-display font-semibold text-ink">${t('Profiles')}</h1>
        ${ListSearch('profiles', t('Search by name, IP, time zone…'))}
      </div>
      <div class="flex flex-wrap items-center gap-3">
        ${Segmented({
          ariaLabel: t('Filter profiles'),
          value: state.filter,
          attrs: { 'data-action': 'filter' },
          options: [
            { key: 'all', label: t('All'), count: counts.all },
            { key: 'running', label: t('Running'), count: counts.running },
            { key: 'stopped', label: t('Stopped'), count: counts.stopped },
            { key: 'error', label: t('Error'), count: counts.error },
          ],
        })}
        ${Button({
          label: t('Temporary profile'),
          variant: 'secondary',
          size: 'lg',
          icon: 'timer',
          attrs: { 'data-action': 'start-temp', title: t('Open a one-off profile: random fingerprint, not saved, deleted when stopped') },
        })}
        ${Button({
          label: t('New profile'),
          variant: 'primary',
          size: 'lg',
          icon: 'plus',
          attrs: { 'data-action': 'open-modal' },
        })}
      </div>
    </header>`,
  );
}

export function renderProfilesGrid() {
  const byStatus = state.profiles.map(shown).filter((p) => {
    if (state.filter === 'running' && p.status !== 'running' && p.status !== 'starting') return false;
    if (state.filter === 'stopped' && p.status !== 'stopped') return false;
    if (state.filter === 'error' && p.status !== 'error') return false;
    return true;
  });
  const r = pageOf('profiles', byStatus, (p) => [p.name, p.id, p.proxySummary, p.timezoneLabel, p.localeLabel]);
  const list = r.items;

  if (!state.loaded) {
    return mount('#profilesGrid', html`<p class="col-span-full text-body text-ink-3 py-10 text-center">${t('Loading…')}</p>`);
  }

  mount(
    '#profilesGrid',
    html`${list.length
      ? html`${list.map((p) => ProfileCard(p, { selected: state.selectedId === p.id }))}${Pager('profiles', r)}`
      : EmptyState({
          title: state.profiles.length ? t('No profile matches') : t('No profiles yet'),
          description: state.profiles.length
            ? t('Clear the active filter or create a new profile.')
            : t('Create your first profile to get started.'),
          actions: html`${state.profiles.length
            ? Button({ label: t('Clear filter'), attrs: { 'data-action': 'reset-filter' } })
            : null}
          ${Button({ label: t('Create profile'), variant: 'primary', icon: 'plus', attrs: { 'data-action': 'open-modal' } })}`,
        })}`,
  );
}

// -----------------------------------------------------------------------------
// View: Sessions
// -----------------------------------------------------------------------------

export function renderSessions() {
  const rows = live();
  const ramMb = rows.reduce((a, p) => a + (p.ramMb ?? 0), 0);

  if (!typingIn('sessions')) {
    mount(
      '#sessionsHeader',
      PageHeader({
        title: t('Sessions'),
        description: t('Running Chrome processes and their local DevTools endpoints'),
        actions: rows.length
          ? html`${ListSearch('sessions', t('Search sessions…'))}
            ${Button({ label: t('Stop all'), variant: 'stop', attrs: { 'data-action': 'stop-all' } })}`
          : null,
      }),
    );
  }

  mount(
    '#sessionStats',
    html`${StatTile({ label: t('Running'), value: rows.length, dot: rows.length ? 'on' : 'off' })}
    ${StatTile({ label: t('Memory in use'), value: ramMb ? `${(ramMb / 1000).toFixed(2)} GB` : '—' })}
    ${StatTile({ label: t('Process'), value: rows.reduce((a, p) => a + (p.processes ?? 0), 0) || '—' })}`,
  );

  const r = pageOf('sessions', rows, (p) => [p.name, p.id, p.proxySummary, p.debugPort, p.timezoneLabel, p.localeLabel]);
  mount(
    '#sessionsList',
    html`${r.items.length
      ? html`${r.items.map(SessionRow)}${Pager('sessions', r)}`
      : rows.length
        ? NoMatch('sessions')
        : EmptyState({
          icon: 'activity',
          title: t('No session is running'),
          description: t('Start a profile under Profiles to see its memory, CPU and debug WebSocket.'),
          actions: Button({ label: t('Go to Profiles'), variant: 'primary', attrs: { 'data-action': 'go-profiles' } }),
        })}`,
  );
}
