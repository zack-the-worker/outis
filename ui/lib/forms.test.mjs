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
