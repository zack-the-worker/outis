// The logic behind the profile forms that needs no DOM: names they pre-fill, and edits that survive a redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyName, formValues, freeName, restoreEdits } from './forms.mjs';

const input = (id, value) => ({ id, dataset: {}, value, getAttribute: () => null });
const toggle = (id, on) => {
  const a = { role: 'switch', 'aria-checked': String(on) };
  return { id, dataset: {}, getAttribute: (k) => a[k] ?? null, setAttribute: (k, v) => void (a[k] = v) };
};
const form = (...els) => ({ querySelectorAll: () => els });

test('a redraw keeps what the user changed and takes the rest from the server', () => {
  // Renaming from the drawer moves the focus to a dialog, and the drawer is redrawn behind it.
  const tz = input('dTz', 'auto');
  const locale = input('dLocale', 'auto');
  const compress = toggle('dCompress', false);
  const cred = { id: '', dataset: { credService: 'google' }, value: 'g1', getAttribute: () => null };
  const drawn = formValues(form(tz, locale, compress, cred));
  tz.value = 'Asia/Tokyo';
  compress.setAttribute('aria-checked', 'true');
  cred.value = 'g2';
  const now = formValues(form(tz, locale, compress, cred));

  const fresh = [input('dTz', 'auto'), input('dLocale', 'ja-JP'), toggle('dCompress', false), { ...cred, value: 'g1' }];
  restoreEdits(form(...fresh), drawn, now);
  assert.equal(fresh[0].value, 'Asia/Tokyo');
  assert.equal(fresh[1].value, 'ja-JP', 'a field nobody touched shows what the server says');
  assert.equal(fresh[2].getAttribute('aria-checked'), 'true');
  assert.equal(fresh[3].value, 'g2');
});

test('a choice that is gone falls back to what is saved, never to empty', () => {
  // The user picked proxy B without saving, then B was deleted elsewhere. An empty select would make Save drop the
  // proxy in use, and the profile would open on the real IP.
  let value = 'A';
  const proxy = { ...input('dProxyId', ''), options: [{ value: '' }, { value: 'A' }] };
  Object.defineProperty(proxy, 'value', { get: () => value, set: (v) => void (value = proxy.options.some((o) => o.value === v) ? v : '') });
  restoreEdits(form(proxy), new Map([['dProxyId', 'A']]), new Map([['dProxyId', 'B']]));
  assert.equal(proxy.value, 'A');
  restoreEdits(form(proxy), new Map([['dProxyId', 'A']]), new Map([['dProxyId', '']]));
  assert.equal(proxy.value, '', 'choosing no proxy is still a choice');
});

test('an opened section stays open after a redraw', () => {
  // Edits inside a section that closes by itself are out of sight, yet Save still sends them.
  const details = (open) => ({ id: 'dAdv', tagName: 'DETAILS', dataset: {}, open, getAttribute: () => null });
  const fresh = details(false);
  restoreEdits(form(fresh), formValues(form(details(false))), formValues(form(details(true))));
  assert.equal(fresh.open, true);
});

test('the name of a copy fits the limit the server enforces', () => {
  assert.equal(copyName('Shop'), 'Shop-copy');
  const long = copyName('\u{1F98A}'.repeat(64));
  assert.equal([...long].length, 64, 'counted in characters, as the server does');
  assert.ok(long.endsWith('-copy'));
});

test('the suggested name is free as a name and as an id, whatever the case', () => {
  assert.equal(freeName([]), 'profile-01');
  assert.equal(freeName([{ id: 'Profile-01', name: 'Main' }, { id: 'x', name: 'PROFILE-02' }]), 'profile-03');
});
