// Search and pagination for the list pages (Profiles, Sessions, Proxies, Credentials,
// Workflows). Pure functions that never touch the DOM, so they can be tested with `node --test`.
//
// Every list lives entirely in memory (the API returns everything at once, and the SSE stream pushes it all again), so
// filtering and slicing into pages happen on the client. No `?page=` parameter is added to the API: one machine has
// only a few hundred items, and when the API returns everything, agents/MCP do not have to flip pages.

/** Default number of items per page. */
export const PAGE_SIZE = 20;

/** Normalises for matching: lowercase, strips Vietnamese diacritics (typing "mui gio" still finds "múi giờ"). */ // lang-exempt: Vietnamese folding example
export const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd') // lang-exempt: Vietnamese letter folding
    .replace(/Đ/g, 'D') // lang-exempt: Vietnamese letter folding
    .toLowerCase();

/**
 * Whether an item matches the query. `values` are the values to search in (nested arrays allowed, null skipped).
 * The query is split on whitespace; every word must be present in at least one value, so "us socks"
 * finds US proxies of the socks kind, not everything containing "us" or containing "socks".
 */
export function matches(values, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = values
    .flat(Infinity)
    .filter((v) => v != null && v !== '')
    .map(fold);
  return words.every((w) => hay.some((h) => h.includes(w)));
}

/**
 * Slices one page. `page` counts from 1 and is clamped to the valid range: if the list has just shrunk (an item deleted,
 * more search text typed) and we are still on page 5, the screen would be empty while data remains.
 */
export function paginate(list, page = 1, size = PAGE_SIZE) {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
  const start = (p - 1) * size;
  const items = list.slice(start, start + size);
  return { items, page: p, pages, total, from: total ? start + 1 : 0, to: start + items.length };
}

/**
 * The page numbers shown on the pagination bar, `null` is the "…" gap. Always includes the first page, the last page and
 * the two pages around the current one, so the bar does not grow with the number of pages.
 *   pageList(5, 10) → [1, null, 4, 5, 6, null, 10]
 */
export function pageList(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = new Set([1, pages, page - 1, page, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((n) => keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => keep.add(n));
  const nums = [...keep].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  for (const n of nums) {
    if (out.length && n - out[out.length - 1] > 1) out.push(null);
    out.push(n);
  }
  return out;
}
