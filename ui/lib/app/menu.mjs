// The three-dot menu of a profile card.
import { mount } from '../html.mjs';
import { Menu } from '../components.mjs';
import { t } from '../i18n.mjs';
import { byId } from './state.mjs';

// -----------------------------------------------------------------------------
// Three-dot menu
// -----------------------------------------------------------------------------

// `anchor` is the three-dot button itself. event.currentTarget cannot be used: the listener
// is attached on document, so currentTarget is always document, which has no coordinates.
export function openMenu(anchor, id) {
  const p = byId(id);
  if (!p) return;
  const menu = document.getElementById('cardMenu');
  const rect = anchor.getBoundingClientRect();
  menu.classList.remove('hidden');
  // Right-align with the button. Read the width from the element (set in index.html) instead of
  // repeating it here, so resizing the menu cannot leave it misaligned.
  menu.style.top = `${rect.bottom + 6}px`;
  menu.style.left = `${Math.max(8, rect.right - menu.offsetWidth)}px`;

  const runningNow = p.status === 'running';
  // Temporary profile: no configuration, no clone (its folder is deleted on stop), no separate delete.
  const temporary = !!p.temporary;
  mount(
    menu,
    Menu({
      items: [
        ...(temporary
          ? []
          : [
              { icon: 'sliders-horizontal', label: t('Open settings'), attrs: { 'data-action': 'open-drawer', 'data-id': id } },
              { icon: 'pencil', label: t('Rename'), attrs: { 'data-action': 'rename', 'data-id': id } },
              {
                icon: 'copy-plus',
                label: runningNow || p.archived ? t('Duplicate (close it first)') : t('Duplicate'),
                attrs: runningNow || p.archived ? { disabled: true } : { 'data-action': 'duplicate', 'data-id': id },
              },
            ]),
        ...(p.session?.wsUrl
          ? [{ icon: 'copy', label: t('Copy CDP endpoint'), attrs: { 'data-action': 'copy', 'data-value': p.session.wsUrl } }]
          : []),
        ...(runningNow
          ? [{ icon: 'activity', label: t('Check network'), attrs: { 'data-action': 'netcheck', 'data-id': id } }]
          : []),
        // A headless run stuck on a checkpoint or 2FA: reopen it with a window on the same page so a person can finish it.
        ...(runningNow && !temporary && p.session?.headless
          ? [{ icon: 'app-window', label: t('Open with a window'), attrs: { 'data-action': 'reopen-window', 'data-id': id } }]
          : []),
        ...(temporary
          ? [
              { divider: true },
              { icon: 'square', label: t('Stop and delete'), danger: true, attrs: { 'data-action': 'toggle-run', 'data-id': id } },
            ]
          : [
              { divider: true },
              {
                icon: 'trash-2',
                label: runningNow ? t('Delete (close it first)') : t('Delete'),
                danger: !runningNow,
                attrs: runningNow ? { disabled: true } : { 'data-action': 'delete', 'data-id': id },
              },
            ]),
      ],
    }),
  );
}

export const closeMenu = () => document.getElementById('cardMenu').classList.add('hidden');
