// ensureLogin in a REAL Chrome, along the product's own path: the Local API holds the credential vault, the workflow
// runs through POST /profiles/:id/workflows/:name/run, and secrets are typed with Browser.typeSecret.
//
// Why it is apart from `npm test`: it needs a real Chrome and the fake sign-in pages (e2e/shop.mjs).
//
// Run:
//   node e2e/shop.mjs &       # demo shop with /login -> /2fa -> /account, port 7788
//   npm run e2e:login         # uses its own OUTIS_DATA_DIR
//
// Expected (measured on 2026-12-05):
//   PASS   session expired -> signs in by itself: email, password, TOTP code, then reaches the account page
//   PASS   session still valid -> goes straight through, no extra sign-in counted
//   PASS   page on another origin (localhost instead of 127.0.0.1) -> does NOT type, the workflow fails
//   PASS   a script reading the password field back -> the result is masked
//   PASS   wrong password -> wrong_password flag, ANOTHER profile is paused too
//   PASS   checkpoint on profile 2 -> only that binding needs a person; profile 1 can still sign in

import { randomBytes } from 'node:crypto';
import { createApi } from '../src/api/api.mjs';
import { createCredState } from '../src/credential/credstate.mjs';
import * as launcher from '../src/profile/launcher.mjs';

const BASE = process.env.SHOP ?? 'http://127.0.0.1:7788';
const ORIGIN = new URL(BASE).origin;
// The same values as ACCOUNTS in e2e/shop.mjs; only fake fixture data.
const ACCT = { email: 'an@shop.test', password: 'pw-shop-1234', totp: 'JBSWY3DPEHPK3PXPJBSWY3DP' };

const token = randomBytes(16).toString('hex');
const api = createApi({
  token,
  osKek: randomBytes(32), // like the desktop shell: the vault opens itself with the OS key
  credState: createCredState(launcher.DATA_ROOT, { maxPerDay: 20 }),
});
await new Promise((r) => api.server.listen(0, '127.0.0.1', r));
const API_URL = `http://127.0.0.1:${api.server.address().port}`;
const call = async (method, path, body) => {
  const r = await fetch(API_URL + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

const results = [];
const record = (label, ok, detail = '') => {
  results.push({ label, ok });
  console.log(`${ok ? 'PASS ' : 'FAIL '}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const DETECT = {
  wrong_password: { exists: { role: 'heading', name: 'Wrong password' } },
  checkpoint: { exists: { role: 'heading', name: 'Verify your identity' } },
};
const WF_SIGN_IN = {
  description: 'Sign in to the demo shop: email, password, TOTP code',
  steps: [
    { op: 'navigate', url: `${BASE}/login` },
    { op: 'type', target: { role: 'textbox', name: 'Email' }, text: '{{cred.shop.username}}' },
    { op: 'type', target: { role: 'textbox', name: 'Password' }, text: '{{cred.shop.password}}', submit: true },
    {
      op: 'if',
      cond: { exists: { role: 'textbox', name: 'Verification code' }, timeoutMs: 5000 },
      steps: [{ op: 'type', target: { role: 'textbox', name: 'Verification code' }, text: '{{cred.shop.totp}}', submit: true }],
    },
  ],
};
const WF_OPEN_ACCOUNT = {
  description: 'Open the account page, signing in first if the session has expired',
  steps: [
    { op: 'ensureLogin', service: 'shop', check: { cookie: { name: 'sid', domain: '127.0.0.1' } }, workflow: 'shop-sign-in', detect: DETECT, verifyMs: 8000 },
    { op: 'navigate', url: `${BASE}/account` },
    { op: 'extract', what: 'title', as: 'title' },
  ],
};

const P1 = 'login-e2e-1';
const P2 = 'login-e2e-2';
const started = [];
try {
  await fetch(`${BASE}/reset`).catch(() => {
    throw new Error(`No demo shop at ${BASE}. Run: node e2e/shop.mjs &`);
  });
  for (const id of ['shop-1', 'shop-cp']) if ((await call('GET', `/credentials/${id}`)).status === 200) await call('DELETE', `/credentials/${id}`);
  let r = await call('POST', '/credentials', { id: 'shop-1', service: 'shop', username: ACCT.email, password: ACCT.password, totp: ACCT.totp, origins: [ORIGIN] });
  if (r.status !== 201 && r.body.error?.code !== 'exists') throw new Error(`Could not create the credential: ${JSON.stringify(r.body)}`);
  await call('POST', '/credentials', { id: 'shop-cp', service: 'shop', username: 'checkpoint@shop.test', password: ACCT.password, totp: ACCT.totp, origins: [ORIGIN] });
  for (const p of [P1, P2]) {
    if ((await call('GET', `/profiles/${p}`)).status === 404) await call('POST', '/profiles', { name: p, proxy: null });
  }
  await call('PATCH', `/profiles/${P1}`, { credentials: { shop: 'shop-1' } });
  await call('PATCH', `/profiles/${P2}`, { credentials: { shop: 'shop-1' } });
  for (const [n, w] of [['shop-sign-in', WF_SIGN_IN], ['open-account', WF_OPEN_ACCOUNT]]) {
    r = await call('PUT', `/workflows/${n}`, w);
    if (r.status >= 300) throw new Error(`Saving workflow ${n} failed: ${JSON.stringify(r.body)}`);
  }
  for (const p of [P1, P2]) {
    await call('POST', `/credentials/shop-1/bindings/${p}/clear`);
    r = await call('POST', `/profiles/${p}/start`);
    if (r.status >= 300) throw new Error(`Could not open ${p}: ${JSON.stringify(r.body)}`);
    started.push(p);
  }
  const run = (p, wf = 'open-account') => call('POST', `/profiles/${p}/workflows/${wf}/run`, {}).then((x) => x.body);
  const bindingOf = async (p, cid = 'shop-1') => (await call('GET', `/credentials/${cid}`)).body.state?.bindings?.find((b) => b.profile === p);

  // Make sure to start from an expired session.
  await call('PUT', '/workflows/sign-out', { steps: [{ op: 'navigate', url: `${BASE}/logout` }] });
  await run(P1, 'sign-out');
  await run(P2, 'sign-out');

  // 1. Session expired -> signs in by itself through all three steps.
  r = await run(P1);
  record('session expired -> signs in by itself (email, password, TOTP)', r.ok && /Account an@shop.test/.test(r.extracted?.title ?? ''), r.error ?? r.extracted?.title);
  const firstCount = (await bindingOf(P1))?.attempts?.count;
  record('binding status = logged_in', (await bindingOf(P1))?.status === 'logged_in');

  // 2. Session still valid -> does not sign in again.
  r = await run(P1);
  record('session still valid -> goes straight through, nothing extra counted', r.ok && (await bindingOf(P1))?.attempts?.count === firstCount, `attempts ${firstCount} -> ${(await bindingOf(P1))?.attempts?.count}`);

  // 3. Another origin: localhost:7788 is the same server but a DIFFERENT origin from the credential's (127.0.0.1:7788).
  const OTHER = BASE.replace('127.0.0.1', 'localhost');
  await call('PUT', '/workflows/type-on-wrong-origin', {
    steps: [
      { op: 'navigate', url: `${OTHER}/login` },
      { op: 'type', target: { role: 'textbox', name: 'Password' }, text: '{{cred.shop.password}}' },
    ],
  });
  r = await run(P2, 'type-on-wrong-origin');
  record('page on another origin -> does not type, the workflow fails', !r.ok && /origin|is not one of/i.test(r.error ?? ''), r.error);

  // 4. A script reading the password field back -> the result is masked.
  await call('PUT', '/workflows/read-back', {
    steps: [
      { op: 'navigate', url: `${BASE}/login` },
      { op: 'type', target: { role: 'textbox', name: 'Password' }, text: '{{cred.shop.password}}' },
      { op: 'script', code: 'document.querySelector("#password").value', as: 'o' },
    ],
  });
  r = await run(P2, 'read-back');
  record('a script reading the password field back -> masked', r.ok && r.extracted?.o === '«masked»' && !JSON.stringify(r).includes(ACCT.password), JSON.stringify(r.extracted ?? r.error));

  // 5. Wrong password on P2 -> a flag on the account, so P1 is paused too.
  await call('PATCH', '/credentials/shop-1', { password: 'old-password-since-changed' });
  await run(P1, 'sign-out');
  r = await run(P2);
  const flag = (await call('GET', '/credentials/shop-1')).body.state?.flag;
  record('wrong password -> wrong_password flag', !r.ok && flag?.flag === 'wrong_password', r.error);
  r = await run(P1);
  record('the account flag blocks the other profile too', !r.ok && /is paused/.test(r.error ?? ''), r.error);
  await call('PATCH', '/credentials/shop-1', { password: ACCT.password });
  await call('POST', '/credentials/shop-1/clear-flag');

  // 6. Checkpoint only on P2 (binding to a credential the site distrusts), P1 still signs in normally.
  await call('PATCH', `/profiles/${P2}`, { credentials: { shop: 'shop-cp' } });
  r = await run(P2);
  record('checkpoint on profile 2 -> needs human', !r.ok && (await bindingOf(P2, 'shop-cp'))?.status === 'checkpoint', r.error);
  r = await run(P2);
  record('profile 2 does not retry before it is dealt with', !r.ok && /a person must deal with it/.test(r.error ?? ''), r.error);
  r = await run(P1);
  record('profile 1 can still sign in', r.ok, r.error);

  const audit = (await import('node:fs')).readFileSync(`${launcher.DATA_ROOT}/credential-audit.log`, 'utf8');
  record('the audit log holds no password', !audit.includes(ACCT.password) && /"credential":"shop-1"/.test(audit));
} catch (e) {
  console.log(`\nERROR OUTSIDE THE WORKFLOW: ${e.stack}`);
  results.push({ label: 'outside the workflow', ok: false });
} finally {
  for (const p of started) await call('POST', `/profiles/${p}/stop`).catch(() => {});
  await api.stopAll();
  api.closeStreams?.();
  api.server.close();
}
const failed = results.filter((k) => !k.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
