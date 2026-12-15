// Element matching: how a recorded target (role + name + index) is found again in a fresh accessibility tree,
// and how a snapshot ref is turned into such a target when recording.
import { WorkflowError, clean } from './common.mjs';

// ---------------------------------------------------------------------------
// Locating elements: ref (changes on every load) <-> target (durable)
// ---------------------------------------------------------------------------

export const TRANSPARENT = new Set(['none', 'generic', 'presentation', 'InlineTextBox', 'LineBreak', 'RootWebArea']);

/**
 * The nodes worth considering, in EXACTLY the order the snapshot shows them.
 *
 * We must walk via childIds rather than array order: `nth` is the index among elements with the
 * same role and name, and a person (or model) writing a workflow by hand counts by the lines
 * they see in the snapshot. If the two orders differ, nth=1 in the file points at a different
 * element than nth=1 on screen.
 */
export function candidates(nodes) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const out = [];
  const seen = new Set();
  // The text inside a node, joined from its StaticText children.
  //
  // Why: a snapshot ONLY tags `[ref=N]` on things that are clickable or focusable, so prices,
  // order totals and post bodies - exactly what scraping needs - have no ref to point at, and
  // their accessibility `name` is empty (the text lives in StaticText children).
  // Measured on a real cart page: the "Total: 1,290,000 VND" row shows up in the snapshot but
  // a workflow had no way to read it. So a candidate carries its own text.
  const textOf = (n) => {
    const parts = [];
    const visit = (x, visited) => {
      if (!x || visited.has(x)) return;
      visited.add(x);
      if (x.role?.value === 'StaticText') parts.push(x.name?.value ?? '');
      for (const id of x.childIds ?? []) visit(byId.get(id), visited);
    };
    for (const id of n.childIds ?? []) visit(byId.get(id), new Set([n]));
    return clean(parts.join(' '), 400);
  };
  const take = (n) => {
    const role = n.role?.value ?? '';
    if (n.backendDOMNodeId && !n.ignored && !TRANSPARENT.has(role) && role !== 'StaticText') {
      out.push({
        ref: n.backendDOMNodeId,
        role,
        name: clean(n.name?.value),
        value: clean(n.value?.value, 200),
        text: textOf(n),
      });
    }
  };
  const walk = (n) => {
    if (!n || seen.has(n)) return; // childIds loop back: stop
    seen.add(n);
    take(n);
    for (const id of n.childIds ?? []) walk(byId.get(id));
  };
  walk(nodes[0]);
  // A tree without childIds (or with orphan nodes): we must still see them, in array order,
  // instead of silently skipping them.
  for (const n of nodes) if (!seen.has(n)) take(n);
  return out;
}

/** ref -> durable description. Returns null if the node is not in the tree. */
export function describeTarget(nodes, ref) {
  const list = candidates(nodes);
  const i = list.findIndex((c) => c.ref === Number(ref));
  if (i < 0) return null;
  const me = list[i];
  // nth = index among nodes with the same role and the same name. Almost always 0; non-zero
  // means the page has several identical buttons (a list of posts, for example).
  const same = list.filter((c) => c.role === me.role && c.name === me.name);
  const nth = same.findIndex((c) => c.ref === me.ref);
  return { role: me.role, name: me.name, ...(nth > 0 ? { nth } : {}) };
}

/**
 * target -> ref. Relaxes step by step: exact name, then case-insensitive, then containment.
 * Never matches on role alone - "any button" is a recipe for clicking the wrong one.
 */
export function findTarget(nodes, target) {
  const list = candidates(nodes).filter((c) => c.role === target.role);
  // Coerce to a number: `nth` can arrive via {{param}} and so be the string "1". `hits["1"]`
  // happens to work in JS, but relying on that breaks silently the next time the code changes.
  const nth = Number(target.nth) || 0;
  // `text` is the dedicated path for elements WITHOUT a name (paragraphs, table cells): match by
  // the text inside instead of the accessible name. Not merged with `name` because the two are
  // very different - a button named "Delete" has text "Delete" too, while a paragraph has no name.
  const byText = typeof target.text === 'string' && target.text !== '';
  const want = byText ? target.text : (target.name ?? '');
  const field = byText ? ((c) => c.text ?? '') : ((c) => c.name);
  const tries = [
    { loose: false, match: (c) => field(c) === want },
    { loose: false, match: (c) => field(c).toLowerCase() === want.toLowerCase() },
    { loose: true, match: (c) => want.length >= 3 && field(c).toLowerCase().includes(want.toLowerCase()) },
  ];
  for (const { loose, match } of tries) {
    const hits = list.filter(match);
    if (!hits.length) continue;
    // The containment step matches elements with DIFFERENT names, so more than one hit is real
    // ambiguity, not a shorter list. Seen on real Chrome: a workflow recorded "Add to cart", then
    // the site changed to "Cancel add to cart" + "Confirm add to cart", and this step silently
    // clicked the first one in DOM order - the Cancel button - and reported success. On a real
    // account that is exactly how the wrong Delete button gets clicked. Better to stop and let the
    // model fix the recording.
    if (loose && hits.length > 1) {
      const names = hits.slice(0, 5).map((h) => `"${field(h)}"`).join(', ');
      throw new WorkflowError(
        `"${want}" fuzzy-matches ${hits.length} ${target.role} elements: ${names}. Not guessing - fix the recording so it matches the name exactly.`,
      );
    }
    if (hits[nth]) return hits[nth];
    // IDENTICAL names but fewer than when recorded (the list got shorter): take the first rather
    // than give up silently. Only safe in the two exact-match steps, where every hit has one name.
    return hits[0];
  }
  return null;
}

/**
 * EVERY matching element, not just the first - to scrape a list in one step.
 *
 * Why separate from `findTarget`: `findTarget` deliberately throws on a fuzzy match with several
 * hits, because it is choosing where to CLICK. Here several hits are exactly what we want, so
 * sharing one function would be wrong from the start.
 */
export function findAllTargets(nodes, target) {
  const list = candidates(nodes).filter((c) => c.role === target.role);
  const byText = typeof target.text === 'string' && target.text !== '';
  const want = byText ? target.text : (target.name ?? '');
  const field = byText ? ((c) => c.text ?? '') : ((c) => c.name);
  // Empty name = take every element of that role (every link on a results page, say).
  if (want === '') return list;
  const exact = list.filter((c) => field(c).toLowerCase() === want.toLowerCase());
  if (exact.length) return exact;
  return list.filter((c) => want.length >= 3 && field(c).toLowerCase().includes(want.toLowerCase()));
}
