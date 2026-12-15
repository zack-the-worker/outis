// What the profile forms need that has nothing to do with the DOM they live in: the names they pre-fill, and keeping
// the user's edits when a form is redrawn. No imports, so it can be tested under Node.

const controls = (root) => [...root.querySelectorAll('input, select, textarea, [role="switch"], details')];
// The credential selects have no id, only the service they belong to.
const keyOf = (el) => el.id || (el.dataset.credService ? `cred:${el.dataset.credService}` : null);
const isSwitch = (el) => el.getAttribute('role') === 'switch';

const isSection = (el) => el.tagName === 'DETAILS';
const valueOf = (el) => (isSwitch(el) ? el.getAttribute('aria-checked') : isSection(el) ? el.open : el.value);

/** The value of every field and switch under `root`, by key, and whether each collapsible section is open. */
export const formValues = (root) => new Map(controls(root).filter(keyOf).map((el) => [keyOf(el), valueOf(el)]));

/**
 * Puts back, after a redraw, what the user had changed: `drawn` is formValues() right after the previous draw, `now`
 * right before this one. A field nobody touched keeps the fresh value, and so does a select whose chosen option is gone
 * (the proxy was deleted elsewhere): left empty, it would read as "no proxy" and Save would drop the one in use.
 */
export function restoreEdits(root, drawn, now) {
  for (const el of controls(root)) {
    const key = keyOf(el);
    if (!key || !now.has(key) || now.get(key) === drawn.get(key)) continue;
    const value = now.get(key);
    if (isSwitch(el)) el.setAttribute('aria-checked', value);
    else if (isSection(el)) el.open = value;
    else if (!el.options || [...el.options].some((o) => o.value === value)) el.value = value;
  }
}

/** The name pre-filled for a copy, within the 64 characters the server allows. */
export const copyName = (name) => `${[...name].slice(0, 59).join('').trimEnd()}-copy`;

/**
 * The name pre-filled for a new profile: the first free "profile-NN". Most profiles are quick experiments, and having to
 * invent a name only stops people. The server refuses a name that is another profile's name or id, ignoring case.
 */
export function freeName(profiles) {
  const taken = new Set(profiles.flatMap((p) => [p.id.toLowerCase(), p.name.toLowerCase()]));
  for (let i = 1; i <= 999; i++) {
    const candidate = `profile-${String(i).padStart(2, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `profile-${Date.now()}`;
}
