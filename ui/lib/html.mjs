// Rendering helpers that are safe by default.
//
// `html` is a tagged template: every interpolated value is escaped unless it is wrapped
// in `raw()` or is itself the result of another `html`. That way nobody has to
// remember to call escapeHtml at each site; forgetting only breaks the display, it does not become XSS.
//
//   html`<h1>${profile.name}</h1>`            // name is escaped
//   html`<div>${rows.map(r => Row(r))}</div>` // arrays are joined, elements stay raw
//   html`<div>${raw(trustedSvg)}</div>`       // inserted as is

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Marks a string as trusted HTML, so it is no longer escaped. */
export class Raw {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

export const raw = (value) => new Raw(value);

const render = (value) => {
  if (value == null || value === false || value === true) return '';
  if (value instanceof Raw) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(value);
};

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Raw(out);
}

/** Joins classes, skipping empty values. cx('btn', isOn && 'is-active') */
export const cx = (...parts) => parts.filter(Boolean).join(' ');

/**
 * Builds an HTML attribute string from an object.
 * true  -> a flag attribute (`disabled`), false/null/undefined -> skipped.
 */
export function attrs(map = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(map)) {
    if (value == null || value === false) continue;
    if (value === true) parts.push(key);
    else parts.push(`${key}="${escapeHtml(value)}"`);
  }
  return new Raw(parts.length ? ' ' + parts.join(' ') : '');
}

/** Sets the content of an element, then redraws the Lucide icons. */
export function mount(target, content) {
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) return null;
  el.innerHTML = String(content ?? '');
  refreshIcons();
  return el;
}

// Lucide replaces every remaining <i data-lucide> with an <svg>; the ones already replaced no longer have
// that attribute, so calling it many times is cheap and harmless.
export function refreshIcons() {
  if (typeof window === 'undefined' || !window.lucide) return;
  window.lucide.createIcons();
}
