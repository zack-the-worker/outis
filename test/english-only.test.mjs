// Run: node --test test/english-only.test.mjs
//
// Every text in the repository is written in English: code comments, test names, error and log messages, docs. The repo
// is public and meant for every AI agent, so it has to read for outsiders (see AGENTS.md, "Code conventions").
//
// Deliberate exceptions, and only these:
// - README.vi.md, the Vietnamese edition of the README, and the video it shows (docs/media/outis-intro-vi.*, which this
//   test does not read: it is not text).
// - ui/lib/i18n.mjs, whose VI table holds the Vietnamese translation of each English UI sentence.
// - A line that carries the marker `lang-exempt` (in a comment), used only where Vietnamese is the subject itself:
//   a test of diacritic folding or of typing Vietnamese, a button named in the site's own language, the Vietnamese
//   translation a UI test expects. Translate everything else.
//
// The check looks for Vietnamese diacritics, so unaccented Vietnamese can slip through; it catches what matters most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
// Skipped by name anywhere in the tree (build output, dependencies, other worktrees).
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', '.claude', 'target', 'dist']);
// Skipped only at these exact paths.
// desktop/payload is the gitignored build output of desktop/prepare.mjs (a copy of the source), not source.
// engines/ is the downloaded fingerprint-chromium (gitignored), whose bundled data names Vietnamese search engines.
const SKIP_DIR_PATHS = new Set(['out', 'run', 'profiles', 'engines', join('desktop', 'payload')]);
// This file is excluded because it has to spell out Vietnamese letters to detect them.
const SKIP_FILES = new Set(['README.vi.md', 'ui/lib/i18n.mjs', 'package-lock.json', 'test/english-only.test.mjs']);
const TEXT_EXT = new Set(['.mjs', '.js', '.rs', '.css', '.html', '.md', '.yml', '.yaml', '.json', '.toml']);
const TEXT_NAMES = new Set(['.gitignore']);
const VIETNAMESE = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/iu;

function textFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    // Always '/', so the exception lists below match on Windows too.
    const rel = relative(ROOT, p).split(sep).join('/');
    if (e.isDirectory()) {
      if (!SKIP_DIR_NAMES.has(e.name) && !SKIP_DIR_PATHS.has(rel)) out.push(...textFiles(p));
    } else if (e.isFile() && (TEXT_EXT.has(extname(e.name)) || TEXT_NAMES.has(e.name))) {
      if (!SKIP_FILES.has(rel)) out.push(rel);
    }
  }
  return out;
}

/** Lines of one file's text that still contain Vietnamese, as "file:line: text". */
export function scanText(f, src) {
  const hits = [];
  src.split('\n').forEach((line, i) => {
    if (VIETNAMESE.test(line) && !line.includes('lang-exempt')) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
  });
  return hits;
}

/** Lines that still contain Vietnamese across the repository. */
export function vietnameseLines(files = textFiles(ROOT)) {
  return files.flatMap((f) => scanText(f, readFileSync(join(ROOT, f), 'utf8')));
}

test('the scan finds the files it is meant to check', () => {
  const files = textFiles(ROOT);
  for (const f of ['AGENTS.md', 'src/profile/launcher.mjs', 'ui/lib/app.mjs', '.github/workflows/ci.yml', 'e2e/shop.mjs', 'workflows/api-fill-form.json']) assert.ok(files.includes(f), f);
  for (const f of ['README.vi.md', 'ui/lib/i18n.mjs']) assert.ok(!files.includes(f), `${f} is an allowed exception`);
});

test('a Vietnamese i18n key is reported: UI keys are English, Vietnamese lives only in the translation table', () => {
  // The UI dictionary is keyed by the English sentence (ui/lib/i18n.mjs), so a Vietnamese t('...') is a string someone
  // forgot to translate.
  assert.equal(scanText('x.mjs', "label: t('Đang chạy'),").length, 1);
  assert.equal(scanText('x.mjs', 't(`Đã tạo {0}`, id)').length, 1);
});

test('a line marked lang-exempt is skipped, the same line without the marker is reported', () => {
  // The marker is for lines where Vietnamese is the subject (diacritic folding, a site's own button label).
  assert.deepEqual(scanText('x.mjs', 'fold("Đà Nẵng"); // lang-exempt: folding test'), []);
  assert.equal(scanText('x.mjs', 'fold("Đà Nẵng");').length, 1);
});

test('no Vietnamese text outside the allowed exceptions', () => {
  const hits = vietnameseLines();
  assert.equal(hits.length, 0, `${hits.length} line(s) still in Vietnamese:\n${hits.slice(0, 40).join('\n')}`);
});
