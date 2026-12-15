// Redrawing the page from the state.
import { mount, refreshIcons, cx } from '../html.mjs';
import { Button } from '../components.mjs';
import { t } from '../i18n.mjs';
import { state, live } from './state.mjs';
import { renderSidebar, renderEngineBanner, renderBanner } from './sidebar.mjs';
import { renderProfilesHeader, renderProfilesGrid, renderSessions } from './profiles.mjs';
import { renderDrawer } from './drawer.mjs';
import { renderWorkflows } from './workflows.mjs';
import { renderProxies } from './proxies.mjs';
import { renderCredentials } from './credentials.mjs';
import { renderEngines } from './engines.mjs';
import { renderMcpBanner } from './mcp.mjs';

// -----------------------------------------------------------------------------
// Redraw
// -----------------------------------------------------------------------------

export function render() {
  renderSidebar();
  renderBanner();
  renderEngineBanner();
  renderMcpBanner();
  for (const key of ['profiles', 'sessions', 'proxies', 'credentials', 'workflows', 'engines']) {
    document.getElementById(`view-${key}`).classList.toggle('hidden', state.nav !== key);
  }

  if (state.nav === 'profiles') {
    renderProfilesHeader();
    renderProfilesGrid();
  } else if (state.nav === 'sessions') {
    renderSessions();
  } else if (state.nav === 'proxies') {
    renderProxies();
  } else if (state.nav === 'credentials') {
    renderCredentials();
  } else if (state.nav === 'workflows') {
    renderWorkflows();
  } else if (state.nav === 'engines') {
    renderEngines();
  }
  renderDrawer();

  const rows = live();
  const ramMb = rows.reduce((a, p) => a + (p.ramMb ?? 0), 0);
  document.getElementById('ornamentRunning').textContent = t('{0} running', rows.length);
  document.getElementById('ornamentRam').textContent = ramMb ? `${(ramMb / 1000).toFixed(2)} GB RAM` : '— RAM';
  document.getElementById('ornamentPulse').classList.toggle('hidden', rows.length === 0);
  document.getElementById('ornamentDot').className = cx(
    'relative inline-flex rounded-full h-2.5 w-2.5',
    rows.length ? 'bg-accent' : 'bg-ink-3',
  );
  mount(
    '#ornamentStop',
    Button({
      label: t('Stop all'),
      variant: 'stop',
      size: 'sm',
      disabled: rows.length === 0,
      attrs: { 'data-action': 'stop-all' },
    }),
  );
  refreshIcons();
}
