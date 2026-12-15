// What the profile forms need that has nothing to do with the DOM they live in: the names they pre-fill, and keeping
// the user's edits when a form is redrawn. No imports, so it can be tested under Node.

const controls = (root) => [...root.querySelectorAll('input, select, textarea, [role="switch"]')];
// The credential selects have no id, only the service they belong to.
const keyOf = (el) => el.id || (el.dataset.credService ? `cred:${el.dataset.credService}` : null);
const isSwitch = (el) => el.getAttribute('role') === 'switch';

/** The value of every field and switch under `root`, by key. */
export const formValues = (root) =>
  new Map(controls(root).filter(keyOf).map((el) => [keyOf(el), isSwitch(el) ? el.getAttribute('aria-checked') : el.value]));

/**
 * Puts back, after a redraw, what the user had changed: `drawn` is formValues() right after the previous draw, `now`
 * right before this one. A field nobody touched keeps the fresh value.
 */
export function restoreEdits(root, drawn, now) {
  for (const el of controls(root)) {
    const key = keyOf(el);
    if (!key || !now.has(key) || now.get(key) === drawn.get(key)) continue;
    if (isSwitch(el)) el.setAttribute('aria-checked', now.get(key));
    else el.value = now.get(key);
  }
}

/** The name pre-filled for a copy, within the 64 characters the server allows. */
export const copyName = (name) => `${[...name].slice(0, 59).join('').trimEnd()}-copy`;

/** The first free "profile-NN". The server refuses a name that is another profile's name or id, ignoring case. */
export function freeName(profiles) {
  const taken = new Set(profiles.flatMap((p) => [p.id.toLowerCase(), p.name.toLowerCase()]));
  for (let i = 1; i <= 999; i++) {
    const candidate = `profile-${String(i).padStart(2, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `profile-${Date.now()}`;
}
