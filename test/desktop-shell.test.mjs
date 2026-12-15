// What the desktop app shell (Tauri) depends on outside its Rust code. Run: node --test test/desktop-shell.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const identifier = JSON.parse(read('desktop/src-tauri/tauri.conf.json')).identifier;

test('the app identifier is the reverse-DNS name of the public repo', () => {
  // The identifier names the data folder and the keystore entry on every user's machine, so it must not carry the name
  // of an organisation the project does not belong to; the public repo's own reverse-DNS name is the neutral choice.
  assert.equal(identifier, 'io.github.zack-the-worker.outis');
});

test('the installer publisher is set, not derived from the identifier', () => {
  // Unset, Tauri takes the identifier's second segment as the Windows publisher ("github" here), shown in Apps &
  // features and used as the HKCU\Software\<publisher> key; that is how an organisation's name once leaked there.
  assert.equal(JSON.parse(read('desktop/src-tauri/tauri.conf.json')).bundle.publisher, 'Outis');
});

test('every doc that names the app-data folder names the current identifier', () => {
  // Users look for their profiles where the README says they are; a doc naming an old identifier sends them to a folder
  // that no longer exists.
  const docs = ['README.md', 'README.vi.md', 'desktop/README.md', '.agents/skills/outis/references/local-api.md'];
  // Only reverse-DNS names (a.b.c): the same docs also name other apps' folders, such as Claude's config.
  const id = String.raw`([a-z0-9-]+(?:\.[a-z0-9-]+){2,})`;
  const patterns = [`Application Support/${id}`, String.raw`%APPDATA%\\${id}`, String.raw`\.local/share/${id}`].map((p) => new RegExp(p, 'g'));
  for (const doc of docs) {
    const named = patterns.flatMap((re) => [...read(doc).matchAll(re)].map((m) => m[1]));
    assert.ok(named.length > 0, `${doc} should say where the desktop app keeps its data`);
    for (const id of named) assert.equal(id, identifier, `${doc} names the app-data folder "${id}"`);
  }
});

test('the app-shell positioning of the status bar does not leak onto other ornaments', () => {
  // .spatial-ornament is a material shared by the status bar, the toast and the combobox list. Pinning the shared
  // class to the bottom of the window stretched the toast (top + bottom both set) into a full-height pill over modals.
  const css = read('ui/src/components.css');
  assert.ok(!/\[data-shell='app'\]\s+\.spatial-ornament\s*\{/.test(css), 'app-shell rules must target #ornamentBar');
  assert.match(css, /\[data-shell='app'\]\s+#ornamentBar\s*\{[^}]*bottom:/);
  assert.match(read('ui/index.html'), /id="ornamentBar"/);
});

test('the app-shell full-height rule only reaches the window frame', () => {
  // `body > div` also matched the toast, the card menu and the modal root (all appended to <body>): the toast became a
  // 100vh-tall pill and the card menu a 100vh-tall panel. Only the frame wrapper should fill the window.
  const css = read('ui/src/components.css');
  assert.ok(!/\[data-shell='app'\]\s+body\s*>\s*div\s*\{/.test(css), 'target #appFrame, not every div under <body>');
  assert.match(css, /\[data-shell='app'\]\s+#appFrame\s*\{[^}]*height:\s*100vh/);
  assert.match(read('ui/index.html'), /<body[^>]*>\s*<div id="appFrame"/);
});
