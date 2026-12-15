// Search box and pagination shared by every list page (the pure logic is in ../paging.mjs).
import { Button, EmptyState, Pagination, SearchInput } from '../components.mjs';
import { t } from '../i18n.mjs';
import { matches, pageList, paginate } from '../paging.mjs';
import { state } from './state.mjs';

// -----------------------------------------------------------------------------
// Search and pagination: shared by every list page (paging.mjs)
//
// Filtering and slicing into pages happen on the client: the API returns the full list at once and the SSE stream pushes it all again.
// The search box lives in each page's header and carries `data-search="<list>"`; the header does NOT
// redraw while that box has focus (typingIn), otherwise the caret would jump away mid-typing.
// -----------------------------------------------------------------------------

/** Filters by the search box, then slices a page. `values(item)` returns the values to search in. */
export function pageOf(key, items, values) {
  const ls = state.lists[key];
  const found = items.filter((x) => matches(values(x), ls.q));
  const r = paginate(found, ls.page);
  ls.page = r.page; // if the list shrank, also remember the clamped page
  return r;
}

export const typingIn = (key) => document.activeElement?.dataset?.search === key;

export const ListSearch = (key, placeholder) =>
  SearchInput({
    id: `search-${key}`,
    value: state.lists[key].q,
    placeholder,
    attrs: { 'data-search': key, 'aria-label': placeholder },
    clearAttrs: { 'data-list': key },
  });

export const Pager = (key, r) =>
  Pagination({ ...r, list: pageList(r.page, r.pages), attrs: { 'data-action': 'page', 'data-list': key } });

/** Empty card for when the list has items but the search box matches none of them. */
export const NoMatch = (key) =>
  EmptyState({
    icon: 'search-x',
    title: t('Nothing matches "{0}"', state.lists[key].q.trim()),
    description: t('Try other words, or clear the search to see the whole list.'),
    actions: Button({ label: t('Clear search'), attrs: { 'data-action': 'clear-search', 'data-list': key } }),
  });
