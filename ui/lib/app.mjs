// =============================================================================
// APP — the UI running on real data from the Local API (src/api/api.mjs).
//
// Open with:  npm run ui   then go to http://127.0.0.1:7777/
//
// State comes from the SSE stream GET /events: the server pushes immediately on a change and
// on a 2-second beat for RAM/CPU. If the stream drops we fall back to the polling loop on
// GET /profiles as before so the UI does not freeze; see app/stream.mjs.
// =============================================================================
import { setTheme, restoreTheme, showToast } from './components.mjs';
import { setLang, t } from './i18n.mjs';
import * as api from './api.mjs';
import { state, ensureProxiesView, byId, nameOf, live } from './app/state.mjs';
import { connect, refresh, run } from './app/stream.mjs';
import { installEngine, loadEngines } from './app/sidebar.mjs';
import { renderProfilesGrid, renderSessions } from './app/profiles.mjs';
import { renderDrawer, openDrawer, closeDrawer, saveDrawer } from './app/drawer.mjs';
import { pendingConfirm, closeModal, modalOpen } from './app/modal.mjs';
import { openDeleteConfirm, openResetFpConfirm, runNetcheck, profileDraft, readProfileForm, openModal, createProfile } from './app/profile-form.mjs';
import { openMenu, closeMenu } from './app/menu.mjs';
import { openRename, saveRename } from './app/rename.mjs';
import { loadWorkflows, renderWorkflows, openWorkflowSteps, openWorkflowRun, runWorkflowNow, openWorkflowDeleteConfirm } from './app/workflows.mjs';
import { loadProxies, renderProxies, openProxyForm, saveProxy, testProxyNow, openProxyDeleteConfirm } from './app/proxies.mjs';
import { ensureEnginesView, openEngineForm, saveEngine, openEngineDeleteConfirm } from './app/engines.mjs';
import { ensureCredentialsView, loadCredentials, vaultOf, totpCache, renderCredentials, vaultDo, vaultSetup, vaultUnlock, openVaultSettings, vaultSettingsAction, vaultImport, openCredentialForm, cfAction, setCfKind, saveCredential, openCredentialDelete, openReveal, revealGo, openTotpTool, totpPreviewGo } from './app/credentials.mjs';
import { loadMcp, openMcpInstall, mcpAction, mcpSkillZip, copyText } from './app/mcp.mjs';
import { render } from './app/render.mjs';

// Entry point of the UI page: the page-wide event listeners and the start-up calls. Everything else lives in app/:
// state.mjs · stream.mjs (SSE + polling) · render.mjs · listing.mjs (search, paging) · modal.mjs · sidebar.mjs ·
// profiles.mjs (Profiles, Sessions) · drawer.mjs (edit a profile) · profile-form.mjs (create, delete, network check) ·
// rename.mjs · menu.mjs · workflows.mjs · proxies.mjs · credentials.mjs · mcp.mjs (install MCP + skill into AI apps).

// -----------------------------------------------------------------------------
// Events: one listener for the whole page, components only set data-action
// -----------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) {
    state.nav = nav.dataset.nav;
    closeDrawer();
    closeMenu();
    if (state.nav === 'workflows') loadWorkflows();
    if (state.nav === 'proxies' && state.proxies === null) loadProxies();
    if (state.nav === 'credentials') loadCredentials();
    if (state.nav === 'engines') loadEngines().then(render);
    return render();
  }

  const kindSeg = e.target.closest('[data-action="cf-kind"] [data-value]');
  if (kindSeg) return setCfKind(kindSeg.dataset.value);

  const themeSeg = e.target.closest('[data-action="theme"] [data-value]');
  if (themeSeg) {
    setTheme(themeSeg.dataset.value);
    return render();
  }

  const seg = e.target.closest('[data-action="filter"] [data-value]');
  if (seg) {
    state.filter = seg.dataset.value;
    state.lists.profiles.page = 1;
    return render();
  }

  const el = e.target.closest('[data-action]');
  if (!el) return closeMenu();
  const { action, id, tone, value } = el.dataset;
  if (action !== 'open-menu') closeMenu();

  switch (action) {
    case 'toggle-run': {
      e.stopPropagation();
      const p = byId(id);
      if (!p || state.busy.has(id)) return;
      const stopping = p.status === 'running' || p.status === 'stopping';
      return run(id, async () => {
        await (stopping ? api.stopProfile(id) : api.startProfile(id));
        if (stopping && p.temporary) showToast(t('Closed and deleted temporary profile {0}', nameOf(id)), 'neutral');
        else showToast(stopping ? t('Closed {0}', nameOf(id)) : t('Started {0}', nameOf(id)), stopping ? 'neutral' : 'running');
      });
    }

    case 'start-temp':
      return run(null, async () => {
        const p = await api.startTempProfile();
        showToast(t('Opened temporary profile {0}', p.id), 'running');
      });

    case 'stop-all':
      return run(null, async () => {
        const rows = live();
        const results = await Promise.allSettled(rows.map((p) => api.stopProfile(p.id)));
        const failed = results.filter((r) => r.status === 'rejected').length;
        showToast(failed ? t('{0} profile(s) could not be closed', failed) : t('All closed'), failed ? 'error' : 'neutral');
      });

    case 'open-drawer':
      return openDrawer(id);
    case 'close-drawer':
      return closeDrawer();
    case 'save-drawer':
      return saveDrawer(id);
    case 'drop-proxy':
      // Remove both paths: the profile may carry its own URL, point into the store,
      // or (if someone PATCHed both) both. Removing only `proxy` would make the button say one
      // thing and do another: Chrome would still go through the store's proxy.
      return run(id, async () => {
        await api.patchProfile(id, { proxy: null, proxyId: null });
        showToast(t('{0}: proxy removed', nameOf(id)), 'warn');
        closeDrawer();
      });

    case 'open-menu':
      e.stopPropagation();
      return openMenu(el, id);
    case 'duplicate':
      return openModal(id);
    case 'rename':
      closeMenu();
      return openRename(id);
    case 'rename-save':
      return saveRename();
    case 'delete':
      closeMenu();
      return openDeleteConfirm(id);
    case 'reset-fp':
      return openResetFpConfirm(id);
    case 'netcheck':
      closeMenu();
      return runNetcheck(id);
    case 'confirm-yes': {
      const fn = pendingConfirm.onYes;
      pendingConfirm.onYes = null;
      return fn?.();
    }
    case 'reopen-window':
      closeMenu();
      return run(id, async () => {
        await api.reopenProfile(id, false);
        showToast(t('Reopened {0} with a window', nameOf(id)), 'running');
      });
    case 'toggle-freeze': {
      const p = byId(id);
      const on = !p?.session?.frozen;
      return run(id, async () => {
        await api.freezeProfile(id, on);
        showToast(t('{0}: {1}', nameOf(id), on ? t('frozen') : t('resumed')), on ? 'warn' : 'running');
      });
    }

    case 'wf-reload':
      state.workflows = null;
      render();
      return loadWorkflows();
    case 'wf-steps':
      return openWorkflowSteps(el.dataset.name);
    case 'wf-run':
      return openWorkflowRun(el.dataset.name);
    case 'wf-run-go':
      return runWorkflowNow(el.dataset.name);
    case 'wf-delete':
      return openWorkflowDeleteConfirm(el.dataset.name);

    case 'px-reload':
      state.proxies = null;
      render();
      return loadProxies();
    case 'set-lang':
      if (setLang(el.dataset.lang)) {
        render();
        renderDrawer();
        // Some labels ("never opened", "auto (follows this machine)") are built in api.toView when the data
        // arrives, not at draw time, so redrawing alone is not enough: they stay in the old language
        // until the next poll. Poll again right away so the whole page changes in a single click.
        refresh();
        if (state.proxies !== null) loadProxies();
        if (state.workflows !== null) loadWorkflows();
      }
      return;

    case 'px-new':
      return openProxyForm();
    case 'px-new-from-profile':
      // Save what is being typed BEFORE the proxy form covers it, otherwise it is lost entirely.
      profileDraft.value = readProfileForm();
      return openProxyForm(null, true);
    case 'px-edit':
      return openProxyForm(id);
    case 'px-save':
      return saveProxy();
    case 'px-test':
      return testProxyNow(id);
    case 'px-delete':
      return openProxyDeleteConfirm(id);

    case 'cred-reload':
      return loadCredentials();
    case 'cred-new':
      return openCredentialForm();
    case 'cred-edit':
      return openCredentialForm(id);
    case 'cred-save':
      return saveCredential();
    case 'cred-delete':
      return openCredentialDelete(id);
    case 'cred-reveal':
      return openReveal(id, value ?? 'password');
    case 'cred-reveal-go':
      return revealGo(id, value ?? 'password');
    case 'cred-copy-revealed':
      return copyText(document.getElementById('revealValue')?.textContent ?? '', t('Copied'));
    case 'cf-add-field':
    case 'cf-remove-field':
    case 'cf-toggle-secret':
      return cfAction(action, value);
    case 'cred-copy-totp': {
      const c = totpCache.get(id);
      return c ? copyText(c.code, t('2FA code copied')) : null;
    }
    case 'copy-text':
      return copyText(value, t('Copied'));
    case 'mcp-open':
      return openMcpInstall();
    case 'engine-install':
      return installEngine();
    case 'eng-reload':
      return loadEngines().then(render);
    case 'eng-new':
      return openEngineForm();
    case 'eng-from-profile':
      // Save what is being typed BEFORE the engine form covers it; saving or closing that form comes back here.
      profileDraft.value = readProfileForm();
      return openEngineForm(null, true);
    case 'eng-edit':
      return openEngineForm(id);
    case 'eng-save':
      return saveEngine();
    case 'eng-delete':
      return openEngineDeleteConfirm(id);
    case 'mcp-install':
      return mcpAction(id, 'install');
    case 'mcp-uninstall':
      return mcpAction(id, 'uninstall');
    case 'mcp-skill':
      return mcpAction(id, 'skill');
    case 'mcp-skill-zip':
      return mcpSkillZip(id);
    case 'cred-clear-flag':
      return api.clearCredentialFlag(id).then(loadCredentials, (err) => showToast(err.message, 'error', 5000));
    case 'cred-clear-binding':
      return api.clearBinding(id, el.dataset.profile).then(loadCredentials, (err) => showToast(err.message, 'error', 5000));
    case 'cred-mark-logged-in':
      return api.markLoggedIn(id, el.dataset.profile).then(loadCredentials, (err) => showToast(err.message, 'error', 5000));
    case 'vault-setup':
      return vaultSetup();
    case 'vault-unlock':
      return vaultUnlock();
    case 'vault-lock':
      totpCache.clear();
      return vaultDo('lock', {}, t('Vault locked'));
    case 'vault-settings':
      return openVaultSettings();
    case 'vault-set-password':
    case 'vault-remove-password':
    case 'vault-mode':
    case 'vault-autolock':
    case 'vault-export':
      return vaultSettingsAction(action, el);
    case 'totp-tool':
      return openTotpTool();
    case 'totp-preview':
      return totpPreviewGo();

    case 'open-modal':
      return openModal();
    case 'close-modal':
      // Clicking inside the modal does not close it; only the backdrop and the Cancel/X buttons do.
      if (el.id === 'modalRoot' && e.target !== el) return;
      closeModal();
      // If adding a proxy is abandoned, return to the half-typed create-profile form instead of throwing it away.
      if (profileDraft.value) {
        const draft = profileDraft.value;
        profileDraft.value = null;
        openModal(draft.template, draft);
      }
      return;
    case 'create':
      return createProfile();

    case 'toggle-switch': {
      const on = el.getAttribute('aria-checked') === 'true';
      el.setAttribute('aria-checked', String(!on));
      return;
    }

    case 'reset-filter':
      state.filter = 'all';
      state.lists.profiles = { q: '', page: 1 };
      return render();
    case 'go-profiles':
      state.nav = 'profiles';
      return render();
    case 'clear-search': {
      const key = el.dataset.list ?? 'profiles';
      state.lists[key] = { q: '', page: 1 };
      // The header skips redrawing while the search box has focus, and pressing a button in WebKit (the Tauri shell) does not take
      // focus away from the box, so release focus first, otherwise the box keeps the old text.
      document.activeElement?.blur?.();
      render();
      document.getElementById(`search-${key}`)?.focus();
      return;
    }
    case 'page': {
      state.lists[el.dataset.list].page = Number(el.dataset.page);
      render();
      // On a new page go to the top of the list, otherwise the user ends up at the bottom of the new page.
      document.querySelector('main')?.scrollTo({ top: 0 });
      return;
    }

    case 'copy':
      navigator.clipboard?.writeText(value).then(
        () => showToast(t('Endpoint copied'), 'running'),
        () => showToast(t('The browser refused to copy'), 'error'),
      );
      return;
  }
});

document.addEventListener('change', (e) => {
  // The device settings shown depend on the engine: rebuild the create form, keeping what was typed.
  // So does the template picked to copy from: the copy runs on that template's engine.
  if (e.target.id === 'npEngine' || e.target.id === 'npTemplate') return openModal(null, readProfileForm());
  if (e.target.id === 'vsImportFile' && e.target.files?.[0]) {
    vaultImport(e.target.files[0]);
    e.target.value = '';
  }
});

const RENDER_LIST = {
  profiles: () => renderProfilesGrid(),
  sessions: () => renderSessions(),
  proxies: () => renderProxies(),
  credentials: () => renderCredentials(),
  workflows: () => renderWorkflows(),
};

document.addEventListener('input', (e) => {
  const key = e.target.dataset?.search;
  if (!RENDER_LIST[key]) return;
  // Typing new text goes back to page 1: the results change entirely, and staying on page 3 of the old results makes no sense.
  state.lists[key] = { q: e.target.value, page: 1 };
  e.target.parentElement.querySelector('[data-action="clear-search"]')?.classList.toggle('hidden', !e.target.value);
  RENDER_LIST[key](); // the header skips itself because the search box has focus; only the list redraws
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenu();
    // One layer at a time: the drawer behind a dialog may hold edits that are not saved yet.
    if (modalOpen()) closeModal();
    else closeDrawer();
    return;
  }
  // Enter in a modal form = press that form's own primary button. We must ask which
  // modal it is: before, every Enter called createProfile(), so opening another form
  // made it look for a #npName box that does not exist.
  if (e.key === 'Enter' && e.target.closest('#modalRoot') && e.target.tagName === 'INPUT') {
    const which = e.target.closest('[data-modal]')?.dataset.modal;
    if (which === 'new-profile') {
      e.preventDefault();
      createProfile();
    } else if (which === 'rename-profile') {
      e.preventDefault();
      saveRename();
    } else if (which === 'proxy-form') {
      e.preventDefault();
      saveProxy();
    } else if (which === 'engine-form') {
      e.preventDefault();
      saveEngine();
    } else if (which === 'cred-form') {
      e.preventDefault();
      saveCredential();
    } else if (which === 'cred-reveal' && e.target.id === 'rvPassword') {
      e.preventDefault();
      revealGo(document.getElementById('rvId')?.value, document.getElementById('rvField')?.value);
    } else if (which === 'totp-tool') {
      e.preventDefault();
      totpPreviewGo();
    }
  }
  if (e.key === 'Enter' && e.target.id === 'vaultPw') {
    e.preventDefault();
    vaultOf()?.state === 'locked' ? vaultUnlock() : vaultSetup();
  }
});

// MCP may be installed outside this page (by hand, or by the AI app itself from the prompt): look again when the user
// comes back, so the reminder does not outlive its reason.
window.addEventListener('focus', () => {
  if (state.mcp && api.mcpSetup(state.mcp).level !== 'ok') loadMcp();
});

restoreTheme();
ensureProxiesView();
ensureCredentialsView();
ensureEnginesView();
render();
connect();
// Preload the other three lists so the numbers on the menu show right from app start, without waiting for each section to be clicked.
loadProxies();
loadCredentials();
loadWorkflows();
