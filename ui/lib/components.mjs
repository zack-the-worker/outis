// =============================================================================
// COMPONENTS — reusable UI pieces, derived from the spatial mockup.
//
// Each function returns a `Raw` (see html.mjs), so they compose in templates:
//
//   import { html, mount } from './html.mjs';
//   import { Button, StatusPill } from './components.mjs';
//   mount('#grid', html`<div class="grid gap-4">${items.map(Card)}</div>`);
//
// No function reads or modifies the DOM, except the RUNTIME section at the end of the file. That way they can
// be tested by comparing strings, and reused on the server side if that is ever needed.
//
// Shared parameter conventions:
//   size   'lg' | 'md' | 'sm' | 'xs'   -> control height, see ui/README.md
//   tone   'running' | 'error' | 'warn' | 'neutral'
//   attrs  object of extra HTML attributes ({ 'data-id': p.id, onclick: '...' })
// =============================================================================

import { html, raw, cx, attrs as toAttrs } from './html.mjs';
import { t } from './i18n.mjs';

// -----------------------------------------------------------------------------
// Icon
// -----------------------------------------------------------------------------

export const ICON_SIZE = { lg: 'w-[17px] h-[17px]', md: 'w-4 h-4', sm: 'w-3.5 h-3.5', xs: 'w-3.5 h-3.5' };

/** Lucide icon. Names come from https://lucide.dev/icons */
export const Icon = (name, cls = 'w-4 h-4') => html`<i data-lucide="${name}" class="${cls}"></i>`;

/** Play triangle of the Start button, filled with `currentColor` so it changes colour on hover. */
export const PlayGlyph = (cls = 'w-3.5 h-3.5') =>
  raw(
    `<svg class="btn-start-icon ${cls} fill-current shrink-0" viewBox="0 0 16 16" aria-hidden="true">` +
      `<path d="M4.2 2.8a.9.9 0 0 1 1.38-.76l8.1 5.2a.9.9 0 0 1 0 1.52l-8.1 5.2A.9.9 0 0 1 4.2 13.2V2.8z"/></svg>`,
  );

/** Solid square of the Stop button. */
export const StopGlyph = (cls = 'w-2.5 h-2.5') =>
  raw(`<span class="${cls} rounded-[2px] bg-current inline-block shrink-0" aria-hidden="true"></span>`);

/** Waiting spinner. */
export const Spinner = (cls = 'w-3.5 h-3.5') =>
  raw(
    `<span class="${cls} rounded-full border-2 border-current border-t-transparent animate-spin shrink-0" aria-hidden="true"></span>`,
  );

// -----------------------------------------------------------------------------
// Button — 5 levels, see the table in ui/README.md
// -----------------------------------------------------------------------------

const BTN_SIZES = {
  lg: { box: 'h-ctl-lg px-4 text-body gap-2', square: 'h-ctl-lg w-ctl-lg' },
  md: { box: 'h-ctl-md px-3.5 text-body gap-1.5', square: 'h-ctl-md w-ctl-md' },
  sm: { box: 'h-ctl-sm px-3 text-sm gap-1.5', square: 'h-ctl-sm w-ctl-sm' },
  xs: { box: 'h-ctl-xs px-2.5 text-sm gap-1', square: 'h-ctl-xs w-ctl-xs' },
};

const BTN_VARIANTS = {
  primary: 'btn-primary',
  start: 'btn-start',
  stop: 'btn-stop',
  secondary: 'btn-secondary',
  ghost: 'btn-ghost',
};

/**
 * Button.
 * Variant `start` adds the play triangle by itself, `stop` adds the square by itself; do not pass
 * a separate icon for those two, so every place in the app uses the same symbol.
 */
export function Button({
  label,
  variant = 'secondary',
  size = 'md',
  icon = null,
  iconRight = null,
  loading = false,
  disabled = false,
  type = 'button',
  radius = 'rounded-full',
  minWidth = null,
  class: extra = '',
  attrs: extraAttrs = {},
} = {}) {
  const s = BTN_SIZES[size] ?? BTN_SIZES.md;
  let lead = null;
  if (loading) lead = Spinner(ICON_SIZE[size]);
  else if (icon) lead = Icon(icon, ICON_SIZE[size]);
  else if (variant === 'start') lead = PlayGlyph(ICON_SIZE[size]);
  else if (variant === 'stop') lead = StopGlyph();

  return html`<button
    type="${type}"
    class="${cx('btn', BTN_VARIANTS[variant] ?? BTN_VARIANTS.secondary, s.box, radius, minWidth, extra)}"
    ${toAttrs({ disabled: disabled || loading, ...extraAttrs })}
  >
    ${lead}<span>${label}</span>${iconRight ? Icon(iconRight, ICON_SIZE[size]) : null}
  </button>`;
}

/** Icon-only button. `label` becomes the aria-label and is not shown. */
export function IconButton({
  icon,
  label,
  variant = 'ghost',
  size = 'md',
  radius = 'rounded-full',
  class: extra = '',
  attrs: extraAttrs = {},
} = {}) {
  const s = BTN_SIZES[size] ?? BTN_SIZES.md;
  return html`<button
    type="button"
    aria-label="${label}"
    class="${cx('btn', BTN_VARIANTS[variant] ?? BTN_VARIANTS.ghost, s.square, radius, 'p-0', extra)}"
    ${toAttrs(extraAttrs)}
  >
    ${Icon(icon, ICON_SIZE[size])}
  </button>`;
}

// -----------------------------------------------------------------------------
// Pill & Avatar — share the four status tones
// -----------------------------------------------------------------------------

export const TONES = ['running', 'error', 'warn', 'neutral'];
const TONE_CLASS = {
  running: 'pill-running',
  error: 'pill-error',
  warn: 'pill-warn',
  neutral: 'pill-neutral',
};

/** Status label. `dot` is a round dot, `spinner` a spinner; pick one. */
export function Pill({ label, tone = 'neutral', dot = false, spinner = false, class: extra = '' } = {}) {
  const mark = spinner
    ? raw('<span class="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin"></span>')
    : dot
      ? raw('<span class="w-1.5 h-1.5 rounded-full bg-current"></span>')
      : null;
  return html`<span
    class="${cx(
      TONE_CLASS[tone] ?? TONE_CLASS.neutral,
      'px-2 py-px rounded-full text-xs font-semibold inline-flex items-center gap-1 leading-tight whitespace-nowrap',
      extra,
    )}"
    >${mark}${label}</span
  >`;
}

/** Initial-letter avatar. Same tone as the status label of the same object. */
export function Avatar({ initials, tone = 'neutral', size = 32, class: extra = '' } = {}) {
  return html`<div
    class="${cx(
      TONE_CLASS[tone] ?? TONE_CLASS.neutral,
      'rounded-full flex items-center justify-center font-semibold tracking-tight shrink-0',
      extra,
    )}"
    style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.35)}px"
    aria-hidden="true"
  >
    ${initials}
  </div>`;
}

// -----------------------------------------------------------------------------
// Field
// -----------------------------------------------------------------------------

const FIELD_SIZES = {
  lg: 'h-ctl-lg px-3 text-body',
  md: 'h-ctl-md px-3 text-body',
  sm: 'h-ctl-sm px-3 text-body',
};

/**
 * Input with a label, hint and error.
 * `suffix` is HTML placed on the right INSIDE the recessed frame (eye button, copy button).
 */
export function Field({
  id,
  label = null,
  type = 'text',
  value = '',
  placeholder = '',
  mono = false,
  size = 'lg',
  radius = 'rounded-field',
  hint = null,
  error = null,
  suffix = null,
  attrs: extraAttrs = {},
} = {}) {
  const box = FIELD_SIZES[size] ?? FIELD_SIZES.lg;
  const input = html`<input
    id="${id}"
    type="${type}"
    value="${value}"
    placeholder="${placeholder}"
    class="${cx('field-input', mono && 'font-mono', suffix ? 'h-full' : cx(box, radius))}"
    ${toAttrs(extraAttrs)}
  />`;

  return html`<div>
    ${label ? html`<label class="field-label" for="${id}">${label}</label>` : null}
    ${suffix
      ? html`<div class="${cx('spatial-recessed flex items-center gap-1', box, radius, error && 'is-invalid')}">
          ${input}${suffix}
        </div>`
      : html`<div class="${cx('spatial-recessed', box, radius, 'flex items-center', error && 'is-invalid')}">
          ${input}
        </div>`}
    ${hint && !error ? html`<p class="${cx('field-hint', mono && 'font-mono')}">${hint}</p>` : null}
    ${error ? html`<p class="field-error">${Icon('alert-circle', 'w-3.5 h-3.5 shrink-0')}<span>${error}</span></p>` : null}
  </div>`;
}

/** Rounded search box with a clear button. */
/** Search box. `clearAttrs` goes on the clear button (for example `data-list`, to know which list's box to clear). */
export function SearchInput({ id, value = '', placeholder = 'Search…', attrs: extraAttrs = {}, clearAttrs = {} } = {}) {
  return html`<div
    class="spatial-recessed relative flex-1 min-w-[200px] max-w-[300px] h-ctl-lg rounded-full flex items-center px-3"
  >
    ${Icon('search', 'w-3.5 h-3.5 text-ink-3 shrink-0')}
    <input
      id="${id}"
      type="text"
      value="${value}"
      placeholder="${placeholder}"
      autocomplete="off"
      class="field-input h-full pl-2 pr-6 text-body"
      ${toAttrs(extraAttrs)}
    />
    ${IconButton({
      icon: 'x',
      label: t('Clear search'),
      size: 'xs',
      // Always in the DOM, only hidden while the box is empty: the header is not redrawn while typing (to keep the
      // caret), so the caller toggles `hidden` according to the value instead of waiting for the next redraw.
      class: cx('w-6 h-6 shrink-0', !value && 'hidden'),
      attrs: { 'data-action': 'clear-search', ...clearAttrs },
    })}
  </div>`;
}

/**
 * Pagination bar: "21–40 / 57" on the left, previous button / page numbers / next button on the right.
 * Takes exactly the result of `paginate()` (paging.mjs). Each button carries `data-page` plus `attrs`
 * (usually `data-action` + `data-list`). With only one page nothing is drawn.
 */
export function Pagination({ page, pages, total, from, to, list = [], attrs: extraAttrs = {} } = {}) {
  if (!pages || pages <= 1) return null;
  const chip = 'h-chip min-w-[28px] px-2 rounded-full text-sm flex items-center justify-center transition';
  const nav = (n, icon, label) =>
    html`<button
      type="button"
      aria-label="${label}"
      class="${cx(chip, 'text-ink-2 hover:text-ink border border-transparent', 'disabled:opacity-35 disabled:pointer-events-none cursor-pointer')}"
      ${toAttrs({ ...extraAttrs, 'data-page': n, disabled: n < 1 || n > pages })}
    >
      ${Icon(icon, 'w-4 h-4')}
    </button>`;
  return html`<nav
    class="col-span-full flex flex-wrap items-center justify-between gap-3 pt-2 tabular-nums"
    aria-label="${t('Pagination')}"
  >
    <span class="text-sm text-ink-3">${t('{0}–{1} of {2}', from, to, total)}</span>
    <div class="spatial-recessed h-ctl-lg p-1 rounded-full flex items-center gap-0.5">
      ${nav(page - 1, 'chevron-left', t('Previous page'))}
      ${list.map((n) =>
        n == null
          ? html`<span class="${cx(chip, 'text-ink-3')}" aria-hidden="true">…</span>`
          : html`<button
              type="button"
              aria-label="${t('Page {0}', n)}"
              class="${cx(chip, 'cursor-pointer', n === page ? 'chip-active' : 'text-ink-2 hover:text-ink border border-transparent')}"
              ${toAttrs({ ...extraAttrs, 'data-page': n, 'aria-current': n === page ? 'page' : null })}
            >
              ${n}
            </button>`,
      )}
      ${nav(page + 1, 'chevron-right', t('Next page'))}
    </div>
  </nav>`;
}

/** On/off switch with a description. */
export function Switch({ id, label, description = null, checked = false, attrs: extraAttrs = {} } = {}) {
  return html`<div class="flex items-center justify-between gap-4 py-1">
    <div class="min-w-0">
      <div class="text-body font-medium text-ink">${label}</div>
      ${description ? html`<div class="text-sm text-ink-3">${description}</div>` : null}
    </div>
    <button
      type="button"
      id="${id}"
      role="switch"
      aria-checked="${checked ? 'true' : 'false'}"
      class="switch"
      ${toAttrs(extraAttrs)}
    >
      <span class="switch-knob"></span>
    </button>
  </div>`;
}

// Write each class out in full so Tailwind can see it; building the string dynamically would not generate CSS.
const EQUAL_COLS = { 2: 'grid grid-cols-2', 3: 'grid grid-cols-3', 4: 'grid grid-cols-4' };

/**
 * Segmented control. Used for filters (with `count`) and for binary choices
 * (SOCKS5 / HTTP). `equal` divides the cells evenly.
 */
export function Segmented({ options = [], value, equal = false, ariaLabel = null, attrs: extraAttrs = {} } = {}) {
  return html`<div
    role="tablist"
    aria-label="${ariaLabel}"
    class="${cx(
      'spatial-recessed h-ctl-lg p-1 rounded-full tabular-nums',
      equal ? (EQUAL_COLS[options.length] ?? 'flex items-center gap-0.5') : 'flex items-center gap-0.5',
    )}"
    ${toAttrs(extraAttrs)}
  >
    ${options.map((opt) => {
      const active = opt.key === value;
      return html`<button
        type="button"
        role="tab"
        aria-selected="${active ? 'true' : 'false'}"
        data-value="${opt.key}"
        class="${cx(
          'h-chip px-2.5 rounded-full text-sm flex items-center justify-center gap-1.5 transition cursor-pointer',
          active ? 'chip-active' : 'text-ink-2 hover:text-ink border border-transparent',
        )}"
      >
        <span>${opt.label}</span>
        ${opt.count == null
          ? null
          : html`<span class="${cx('text-xs', active ? 'opacity-90 font-semibold' : 'text-ink-3')}">${opt.count}</span>`}
      </button>`;
    })}
  </div>`;
}

// -----------------------------------------------------------------------------
// Content blocks
// -----------------------------------------------------------------------------

/** Large figure tile at the top of a view. */
export function StatTile({ label, value, dot = null } = {}) {
  return html`<div class="spatial-card rounded-card px-4 py-3">
    <div class="text-sm text-ink-2 font-medium">${label}</div>
    <div class="text-display font-semibold text-ink mt-0.5 flex items-center gap-2">
      <span>${value}</span>
      ${dot ? raw(`<span class="w-2.5 h-2.5 rounded-full ${dot === 'on' ? 'bg-accent' : 'bg-ink-3/40'}"></span>`) : null}
    </div>
  </div>`;
}

/** One metadata row in a card: icon + label on the left, secondary value on the right. */
export function MetaRow({ icon = null, leading = null, text, trailing = null, tone = null } = {}) {
  return html`<div class="flex items-center justify-between gap-2">
    <span class="flex items-center gap-2 truncate">
      ${leading ?? (icon ? Icon(icon, 'w-3.5 h-3.5 text-ink-3 shrink-0') : null)}
      <span
        class="${cx(
          'truncate',
          tone === 'error' && 'text-danger-soft-ink font-medium',
          tone === 'warn' && 'text-warn-soft-ink font-medium',
        )}"
        >${text}</span
      >
    </span>
    ${trailing ? html`<span class="font-mono text-micro text-ink-3 shrink-0">${trailing}</span>` : null}
  </div>`;
}

/** Empty state shared by every list. */
export function EmptyState({ icon = 'folder-plus', title, description = null, actions = null } = {}) {
  return html`<div class="col-span-full spatial-card rounded-card py-10 px-6 flex flex-col items-center text-center">
    <div class="w-10 h-10 rounded-full pill-neutral flex items-center justify-center mb-3">
      ${Icon(icon, 'w-5 h-5')}
    </div>
    <h2 class="text-heading font-semibold text-ink">${title}</h2>
    ${description ? html`<p class="text-body text-ink-2 mt-1 mb-4 max-w-sm">${description}</p>` : null}
    ${actions ? html`<div class="flex items-center gap-2.5">${actions}</div>` : null}
  </div>`;
}

/** Navigation item in the sidebar. */
export function NavItem({ key, icon, label, badge = null, badgeTone = 'neutral', active = false } = {}) {
  return html`<button
    type="button"
    data-nav="${key}"
    aria-current="${active ? 'page' : null}"
    class="${cx('nav-item h-ctl-md px-3 rounded-field text-body shrink-0', active && 'is-active')}"
  >
    <span class="flex items-center gap-2.5 min-w-0">${Icon(icon, 'w-[17px] h-[17px] shrink-0')}<span class="truncate whitespace-nowrap">${label}</span></span>
    ${badge == null
      ? null
      : html`<span class="${cx(TONE_CLASS[badgeTone], 'px-2 py-[1px] rounded-full text-xs font-semibold shrink-0')}"
          >${badge}</span
        >`}
  </button>`;
}

/** Content of the three-dot dropdown. `items`: {icon,label,danger,divider,attrs}. */
export function Menu({ items = [] } = {}) {
  return html`${items.map((item) =>
    item.divider
      ? raw('<div class="my-1 h-px bg-line"></div>')
      : html`<button
          type="button"
          class="${cx('menu-item h-ctl-sm px-2.5 rounded-field text-body', item.danger && 'is-danger')}"
          ${toAttrs(item.attrs ?? {})}
        >
          ${item.icon ? Icon(item.icon, 'w-4 h-4 shrink-0') : null}<span>${item.label}</span>
        </button>`,
  )}`;
}

/** Title of a view. */
export function PageHeader({ title, description = null, actions = null } = {}) {
  return html`<header class="flex flex-wrap items-center justify-between gap-3 mb-4">
    <div class="min-w-0">
      <h1 class="text-display font-semibold text-ink">${title}</h1>
      ${description ? html`<p class="text-body text-ink-2 mt-1">${description}</p>` : null}
    </div>
    ${actions ? html`<div class="flex flex-wrap items-center gap-3">${actions}</div>` : null}
  </header>`;
}

/** Modal frame centred on the screen. The backdrop is set by the caller (see index.html). */
export function Modal({ id, title, description = null, body, footer = null } = {}) {
  // Limit the height and scroll inside: a modal taller than the screen (vault settings) that is centred
  // would overflow above the top edge and could not be scrolled to.
  return html`<div class="spatial-drawer w-full max-w-[480px] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-panel p-5" data-modal="${id}">
    <div class="flex items-start justify-between gap-3 mb-4">
      <div class="min-w-0">
        <h2 class="text-title font-semibold text-ink">${title}</h2>
        ${description ? html`<p class="text-sm text-ink-2 mt-0.5">${description}</p>` : null}
      </div>
      ${IconButton({
        icon: 'x',
        label: t('Close'),
        variant: 'secondary',
        size: 'sm',
        class: 'w-7 h-7 shrink-0',
        attrs: { 'data-action': 'close-modal' },
      })}
    </div>
    ${body} ${footer ? html`<div class="pt-3 mt-4 border-t border-line flex items-center justify-end gap-2.5">${footer}</div>` : null}
  </div>`;
}

// =============================================================================
// RUNTIME — the only part that touches the DOM
// =============================================================================

const THEME_KEY = 'outis.theme';

/** 'dark' (default) or 'light'. */
export function getTheme() {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

export function setTheme(theme) {
  document.documentElement.classList.toggle('light', theme === 'light');
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // private mode blocks localStorage: the theme still changes, it is just not remembered
  }
  return theme;
}

export const toggleTheme = () => setTheme(getTheme() === 'dark' ? 'light' : 'dark');

/** Call early, before painting, so the wrong theme does not flash. */
export function restoreTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {
    /* ignore */
  }
  if (saved === 'light' || saved === 'dark') setTheme(saved);
}

let toastTimer = null;

export const TOAST_CLASS =
  'spatial-ornament fixed top-5 left-1/2 -translate-x-1/2 z-50 w-max max-w-[min(32rem,calc(100vw-2rem))] px-4 py-2.5 ' +
  'rounded-[20px] flex items-center gap-2.5 text-body font-medium text-ink pointer-events-none opacity-0 -translate-y-6 ' +
  'transition-all duration-300 ease-out';
export const TOAST_DOT_CLASS = 'w-2.5 h-2.5 shrink-0 rounded-full';

/**
 * Toast that drops down from the top edge, centred. tone: 'running' | 'error' | 'warn' | 'neutral'.
 *
 * Top centre rather than the right corner: the eye is on whatever was just clicked, and buttons are
 * spread all over the page, so the right corner is the easiest place to slip out of sight. Dropping from above also says
 * "something just happened" without the user having to be looking at exactly that spot.
 *
 * `-translate-x-1/2` stays in the fixed class and only `-translate-y-6` is toggled: Tailwind v4
 * writes the two axes into two separate variables, so turning off the Y axis does not lose the X-axis centring.
 *
 * Long messages (launch errors) wrap: the box has its own width cap and a 20px radius, which reads as a pill on one
 * line (41px tall) and still clears the text on four.
 */
export function showToast(message, tone = 'running', ms = 2400) {
  let el = document.getElementById('spatialToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'spatialToast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.className = TOAST_CLASS;
    el.innerHTML = `<span data-toast-dot class="${TOAST_DOT_CLASS}"></span><span data-toast-text></span>`;
    document.body.appendChild(el);
  }
  const dot = el.querySelector('[data-toast-dot]');
  dot.className = cx(
    TOAST_DOT_CLASS,
    tone === 'error' ? 'bg-danger' : tone === 'warn' ? 'bg-warn-soft-ink' : tone === 'neutral' ? 'bg-ink-3' : 'bg-accent',
  );
  el.querySelector('[data-toast-text]').textContent = message;
  el.classList.remove('opacity-0', '-translate-y-6');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('opacity-0', '-translate-y-6'), ms);
  return el;
}

// -----------------------------------------------------------------------------
// Combobox: a typeable box with a list filtered by the text being typed
// -----------------------------------------------------------------------------
//
// Why not <select>: the time zone list has over 400 entries. Scrolling by hand through 400 rows to
// find "Asia/Ho_Chi_Minh" is something nobody wants to do twice. And not <datalist> either:
// the browser draws it itself, it cannot follow the rest of the UI, and on macOS it looks very different.
//
// All data sits in the DOM, and filtering = toggling `hidden` on each row. No state is kept in JS, so
// however many times the modal is rebuilt there is nothing to keep in sync.

/**
 * @param options array of { value, label, note? }; `label` is what is shown and what text is matched against.
 * A value the user types by hand that is not in the list is STILL kept: this is an input, not
 * a select. A new IANA time zone should not be blocked just because the table here has not been updated yet.
 */
export function Combobox({
  id,
  label = null,
  value = '',
  options = [],
  placeholder = '',
  hint = null,
  size = 'md',
  mono = true,
} = {}) {
  const box = FIELD_SIZES[size] ?? FIELD_SIZES.md;
  return html`<div class="relative" data-combo-root="${id}">
    ${label ? html`<label class="field-label" for="${id}">${label}</label>` : null}
    <div class="${cx('spatial-recessed flex items-center gap-1', box, 'rounded-field')}">
      <input
        id="${id}"
        type="text"
        value="${value}"
        placeholder="${placeholder}"
        class="${cx('field-input bg-transparent', mono && 'font-mono')}"
        role="combobox"
        aria-expanded="false"
        aria-autocomplete="list"
        aria-controls="${id}-list"
        autocomplete="off"
        data-combo-input="${id}"
      />
      ${IconButton({
        icon: 'chevron-down',
        label: t('Open list'),
        variant: 'ghost',
        size: 'xs',
        attrs: { 'data-combo-toggle': id, tabindex: '-1' },
      })}
    </div>
    <div
      id="${id}-list"
      role="listbox"
      class="combo-list spatial-ornament hidden absolute z-30 left-0 min-w-full w-max max-w-[min(26rem,80vw)] mt-1 max-h-60 overflow-auto rounded-tile py-1"
      data-combo-list="${id}"
    >
      ${options.map(
        (o) => html`<div
          role="option"
          class="combo-opt px-3 py-1.5 text-body cursor-pointer flex items-baseline gap-2"
          data-combo-opt="${id}"
          data-value="${o.value}"
          data-match="${(o.label + ' ' + (o.note ?? '') + ' ' + (o.alias ?? '')).toLowerCase()}"
        >
          <span class="${cx(mono && 'font-mono')}">${o.label}</span>
          ${o.note ? html`<span class="text-xs text-ink-3">${o.note}</span>` : null}
        </div>`,
      )}
      <div class="combo-empty hidden px-3 py-2 text-body text-ink-3">${t('Nothing matches')}</div>
    </div>
    ${hint ? html`<p class="field-hint">${hint}</p>` : null}
  </div>`;
}

const comboList = (id) => document.querySelector(`[data-combo-list="${id}"]`);
const comboInput = (id) => document.querySelector(`[data-combo-input="${id}"]`);

function comboClose(id = null) {
  const lists = id ? [comboList(id)] : [...document.querySelectorAll('[data-combo-list]')];
  for (const l of lists) {
    if (!l) continue;
    l.classList.add('hidden');
    comboInput(l.dataset.comboList)?.setAttribute('aria-expanded', 'false');
    l.querySelectorAll('.is-on').forEach((x) => x.classList.remove('is-on'));
  }
}

/** Filters by the text being typed. Empty string = show everything, so pressing the arrow shows the whole list. */
function comboFilter(id, text) {
  const list = comboList(id);
  if (!list) return;
  const query = text.trim().toLowerCase();
  let count = 0;
  for (const o of list.querySelectorAll('[data-combo-opt]')) {
    const shown = !query || o.dataset.match.includes(query);
    o.classList.toggle('hidden', !shown);
    if (shown) count++;
  }
  list.querySelector('.combo-empty')?.classList.toggle('hidden', count > 0);
}

function comboOpen(id, filterByInput = false) {
  const list = comboList(id);
  if (!list) return;
  comboClose();
  comboFilter(id, filterByInput ? comboInput(id).value : '');
  list.classList.remove('hidden');
  comboInput(id)?.setAttribute('aria-expanded', 'true');
}

/** Moves the highlight. `delta` is +1 or -1. Only runs over the rows still visible after filtering. */
function comboMove(id, delta) {
  const list = comboList(id);
  if (!list || list.classList.contains('hidden')) return comboOpen(id);
  const visible = [...list.querySelectorAll('[data-combo-opt]:not(.hidden)')];
  if (!visible.length) return;
  const i = visible.findIndex((x) => x.classList.contains('is-on'));
  const j = i === -1 ? (delta > 0 ? 0 : visible.length - 1) : (i + delta + visible.length) % visible.length;
  visible.forEach((x) => x.classList.remove('is-on'));
  visible[j].classList.add('is-on');
  visible[j].scrollIntoView({ block: 'nearest' });
}

function comboPick(id, el) {
  const input = comboInput(id);
  if (!input || !el) return;
  input.value = el.dataset.value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  comboClose(id);
  input.focus();
}

// Attached once on the document: when a modal is rebuilt the new boxes still work, with no need to reattach.
// Wrapped in a `document` check: this file is also imported in tests run by Node, where there is
// no DOM; attaching directly at module level would make the whole file impossible to import.
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-combo-toggle]');
    if (btn) {
      const id = btn.dataset.comboToggle;
      const isOpen = !comboList(id)?.classList.contains('hidden');
      return isOpen ? comboClose(id) : comboOpen(id);
    }
    const opt = e.target.closest?.('[data-combo-opt]');
    if (opt) return comboPick(opt.dataset.comboOpt, opt);
    const input = e.target.closest?.('[data-combo-input]');
    if (input) return comboOpen(input.dataset.comboInput);
    comboClose();
  });

  document.addEventListener('input', (e) => {
    const input = e.target.closest?.('[data-combo-input]');
    if (input) comboOpen(input.dataset.comboInput, true);
  });

  document.addEventListener('keydown', (e) => {
    const input = e.target.closest?.('[data-combo-input]');
    if (!input) return;
    const id = input.dataset.comboInput;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      return comboMove(id, 1);
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      return comboMove(id, -1);
    }
    if (e.key === 'Enter') {
      const on = comboList(id)?.querySelector('[data-combo-opt].is-on:not(.hidden)');
      if (on) {
        // Only swallow Enter when a row is highlighted; otherwise let it carry on to the Save button.
        e.preventDefault();
        e.stopPropagation();
        return comboPick(id, on);
      }
      return;
    }
    if (e.key === 'Escape') {
      // When the list is open Escape only closes the list; do not close the modal behind it as well.
      if (!comboList(id)?.classList.contains('hidden')) {
        e.stopPropagation();
        comboClose(id);
      }
    }
  });
}
