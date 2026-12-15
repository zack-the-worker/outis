// Renaming a profile (PATCH /profiles/:id { name }). Only the name people see changes; the id, the data and the
// fingerprint stay, so it is safe while the profile runs.
import { html } from '../html.mjs';
import { Button, Field, showToast } from '../components.mjs';
import { t } from '../i18n.mjs';
import * as api from '../api.mjs';
import { byId } from './state.mjs';
import { run } from './stream.mjs';
import { closeModal, showModal } from './modal.mjs';

export function openRename(id) {
  const p = byId(id);
  if (!p || p.temporary) return;
  showModal({
    id: 'rename-profile',
    title: t('Rename {0}', p.name),
    description: t('Logins, settings and the fingerprint stay as they are.'),
    body: html`<div>
      <input type="hidden" id="rnId" value="${id}" />
      ${Field({ id: 'rnName', label: t('Profile name'), value: p.name, attrs: { maxlength: 64 } })}
      <p id="rnError" class="field-error hidden"></p>
    </div>`,
    footer: html`${Button({ label: t('Cancel'), variant: 'secondary', attrs: { 'data-action': 'close-modal' } })}
    ${Button({ label: t('Rename'), variant: 'primary', icon: 'check', attrs: { 'data-action': 'rename-save' } })}`,
  });
  document.getElementById('rnName')?.select();
}

export async function saveRename() {
  const id = document.getElementById('rnId').value;
  const name = document.getElementById('rnName').value.trim();
  const error = document.getElementById('rnError');
  const fail = (msg) => {
    error.textContent = msg;
    error.classList.remove('hidden');
  };
  if (!name) return fail(t('Enter a profile name.'));
  // `run` is not given the id: a refused name is not a failed start, so it must not paint the card red.
  return run(null, async () => {
    const p = await api.patchProfile(id, { name });
    closeModal();
    showToast(t('Renamed to {0}', p.name), 'running');
  }, { onError: fail });
}
