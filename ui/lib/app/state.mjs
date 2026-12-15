// The UI's state: what the API last returned, the current page, and the small lookups every view uses.

// -----------------------------------------------------------------------------
// State
// -----------------------------------------------------------------------------

export const state = {
  nav: 'profiles',
  filter: 'all',
  /** Search box and current page of each list. Each section remembers its own, so switching sections and coming back keeps them. */
  lists: Object.fromEntries(
    ['profiles', 'sessions', 'proxies', 'credentials', 'workflows'].map((k) => [k, { q: '', page: 1 }]),
  ),
  selectedId: null,
  profiles: [],
  /** id -> error message of the most recent open. The API does not remember errors, so this does it. */
  errors: new Map(),
  /** ids waiting on start/stop, so the button changes immediately instead of waiting for the next poll. */
  busy: new Set(),
  loaded: false,
  apiError: null,
  /** null = never loaded. */
  workflows: null,
  workflowsError: null,
  /** null = never loaded. */
  proxies: null,
  proxiesError: null,
  /** id of the proxy being measured, so the button shows a spinner right away; the measurement takes a few seconds. */
  pxTesting: new Set(),
  /** { vault, credentials } of GET /credentials; null = never loaded. */
  creds: null,
  credsError: null,
  /** GET /engines, then updates over the `engines` event; null = not loaded yet. */
  engines: null,
};

export const NAV = [
  { key: 'profiles', icon: 'users', label: 'Profile' },
  { key: 'sessions', icon: 'activity', label: 'Sessions' },
  { key: 'proxies', icon: 'globe', label: 'Proxy' },
  { key: 'credentials', icon: 'key-round', label: 'Credentials' },
  { key: 'workflows', icon: 'repeat', label: 'Workflow' },
  { key: 'engines', icon: 'cpu', label: 'Engines' },
  { key: 'gallery', icon: 'sliders-horizontal', label: 'Design system' },
];

// index.html has no ready-made <section id="view-proxies"> (and that file is outside
// the scope of what may be edited), so build it here once, right before the Design system section.
export function ensureProxiesView() {
  if (document.getElementById('view-proxies')) return;
  const gallery = document.getElementById('view-gallery');
  const section = document.createElement('section');
  section.id = 'view-proxies';
  section.className = 'w-full hidden';
  section.innerHTML =
    '<div id="proxiesHeader"></div><div id="proxiesList" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"></div>';
  gallery.parentNode.insertBefore(section, gallery);
}

export const byId = (id) => state.profiles.find((p) => p.id === id);

/** The state to display: merges the API state with the error and the pending action. */
export function shown(p) {
  if (state.busy.has(p.id)) return { ...p, status: p.status === 'running' ? 'running' : 'starting' };
  if (p.status === 'stopped' && state.errors.has(p.id)) {
    return { ...p, status: 'error', proxySummary: state.errors.get(p.id) };
  }
  if (p.status === 'stopping') return { ...p, status: 'running' };
  // The process is alive but the upstream cannot open any connection: the card must be red, whereas
  // before it stayed green "Running" while every request failed.
  // Only red when fully broken; a few percent failing is noise, see proxyIssue().
  // `running` keeps the truth about the process, so the button stays Stop instead of turning into Start.
  if (p.status === 'running' && p.proxyIssue?.level === 'down') {
    return { ...p, status: 'error', running: true };
  }
  return p;
}

export const live = () => state.profiles.filter((p) => p.status === 'running' || p.status === 'stopping');
