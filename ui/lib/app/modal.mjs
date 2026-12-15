// The one modal root: open, close, and the confirmation box for things that cannot be undone.
import { html, mount, refreshIcons } from '../html.mjs';
import { Button, Modal } from '../components.mjs';
import { t } from '../i18n.mjs';

// Confirmation box for things that cannot be undone. Only used for deletion: everything else
// can be fixed afterwards, so making people press twice would only annoy them.
export const pendingConfirm = { onYes: null }; // an object so other modules can clear it
export function openConfirm({ title, description, body, confirmLabel, onYes }) {
  const root = document.getElementById('modalRoot');
  root.classList.remove('hidden');
  root.classList.add('flex');
  pendingConfirm.onYes = onYes;
  mount(
    root,
    Modal({
      id: 'confirm',
      title,
      description,
      body,
      footer: html`${Button({ label: t('Cancel'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })}
      ${Button({ label: confirmLabel, variant: 'stop', attrs: { 'data-action': 'confirm-yes' } })}`,
    }),
  );
}

/** Whether a modal is open, or the one with this id. A closed modal is only hidden: its markup stays in the page. */
export const modalOpen = (id = null) => {
  const root = document.getElementById('modalRoot');
  return !root.classList.contains('hidden') && (!id || !!root.querySelector(`[data-modal="${id}"]`));
};

export const closeModal = () => {
  const root = document.getElementById('modalRoot');
  root.classList.add('hidden');
  root.classList.remove('flex');
  // If the confirmation box is closed without pressing Delete the action counts as abandoned; do not let the
  // action hang around waiting for the next "confirm-yes" of another box.
  pendingConfirm.onYes = null;
};

/** Opens the modal, then sets the content. Shared by every multi-step modal (workflow, proxy). */
export function showModal(opts) {
  const root = document.getElementById('modalRoot');
  root.classList.remove('hidden');
  root.classList.add('flex');
  mount(root, Modal(opts));
  refreshIcons();
}
