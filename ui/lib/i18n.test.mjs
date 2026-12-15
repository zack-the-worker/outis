// Tests of the translation layer. The last one matters most: it scans the SOURCE for a new string added without a
// Vietnamese translation, which no other test can see, because a missing translation breaks nothing; it only leaves an
// English sentence in the Vietnamese UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { getLang, setLang, t, missingTranslations } from './i18n.mjs';

test('switches back and forth between the two languages', () => {
  setLang('en');
  assert.equal(getLang(), 'en');
  assert.equal(t('Add proxy'), 'Add proxy');
  assert.equal(setLang('vi'), true);
  assert.equal(t('Add proxy'), 'Thêm proxy'); // lang-exempt: the Vietnamese translation is the expected output
  // Setting the language already in use changes nothing: callers rely on this to skip a re-render.
  assert.equal(setLang('vi'), false);
  assert.equal(setLang('de'), false, 'an unknown language is ignored, not thrown');
  assert.equal(t('Add proxy'), 'Thêm proxy', 'and nothing else changes'); // lang-exempt: Vietnamese translation expected
});

test('a missing translation falls back to English, never to an empty key', () => {
  setLang('vi');
  // The key is the English sentence itself, so an untranslated one still reads correctly: the wrong language beats a
  // key code like "proxy.empty.title".
  assert.equal(t('A sentence nobody translated'), 'A sentence nobody translated');
});

test('substitutes variables by position, a missing variable becomes an empty string', () => {
  setLang('en');
  assert.equal(t('Created {0}', 'px1'), 'Created px1');
  assert.equal(t('{0} stopped at step {1}', 'wf', 3), 'wf stopped at step 3');
  setLang('vi');
  assert.equal(t('Created {0}', 'px1'), 'Đã tạo px1'); // lang-exempt: the Vietnamese translation is the expected output
  assert.equal(t('Created {0}'), 'Đã tạo ', 'a missing variable is left blank, not printed as "undefined"'); // lang-exempt: Vietnamese translation expected
});

test('every string passed to t() in the source has a Vietnamese translation', () => {
  const dir = import.meta.dirname;
  const sentences = [];
  // Blocks `.t(` and `xxxt(` so `createElement(`, `split(`, `mount(`… are not picked up. A key may hold the other kind
  // of quote ("Can't…"), so match up to the same closing quote, skipping escapes.
  const re = /(?<![A-Za-z0-9_$.])t\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gs;
  // Every source file of the UI, sub-folders included (app/ holds the views): a fixed list silently skipped new files.
  // i18n.mjs itself is the dictionary; its comments quote t('...') examples that are not real calls.
  const files = readdirSync(dir, { recursive: true })
    .map((f) => f.split(sep).join('/')) // Windows returns app\x.mjs
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'i18n.mjs');
  assert.ok(files.some((f) => f.startsWith('app/')), 'the views in app/ must be scanned too');
  for (const f of files) {
    const s = readFileSync(join(dir, f), 'utf8');
    for (const m of s.matchAll(re)) {
      if (m[1] === '`' && m[2].includes('${')) continue; // a template with a value inside is not a fixed key
      sentences.push((0, eval)(m[1] + m[2] + m[1])); // the literal's own value, escapes resolved
    }
  }
  assert.ok(sentences.length > 100, `too few strings found (${sentences.length}): is the regex broken?`);
  const missing = [...new Set(missingTranslations(sentences))];
  assert.deepEqual(missing, [], `missing Vietnamese translation for: ${missing.join(' | ')}`);
});
