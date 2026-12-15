// Every test file must be run by the `test` and `test:coverage` scripts of package.json.
// Run: node --test test/test-registry.test.mjs
//
// Why it is needed: the scripts name test files through a few scoped globs ("src/**/*.test.mjs"...), never the bare
// default of `node --test`, because that default scans `.claude/worktrees/` too and runs the tests of other worktrees.
// The cost is that a test file put somewhere no glob reaches silently never runs, even on CI, and nobody knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.claude', 'target', 'dist', 'out', 'run', 'profiles', 'e2e']);

function findTestFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      // desktop/payload is the gitignored copy desktop/prepare.mjs makes for the app bundle, not source.
      if (!SKIP_DIRS.has(e.name) && relative(ROOT, join(dir, e.name)) !== join('desktop', 'payload')) out.push(...findTestFiles(join(dir, e.name)));
    } else if (/\.test\.mjs$/.test(e.name) || (e.name === 'test.mjs' && dir !== ROOT)) {
      // package.json names files with '/', on Windows too.
      out.push(relative(ROOT, join(dir, e.name)).split(sep).join('/'));
    }
  }
  return out;
}

/** The glob dialect `node --test` accepts, as far as these scripts use it: `**` spans folders, `*` stays in one. */
export function globToRegExp(glob) {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('**/', '\0')
    .replaceAll('*', '[^/]*')
    .replaceAll('\0', '(?:[^/]+/)*');
  return new RegExp(`^${re}$`);
}

const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
// The file arguments of a script: words ending in .mjs, with the quotes that keep the shell from expanding globs.
const patternsOf = (cmd) => (cmd ?? '').split(/\s+/).map((w) => w.replace(/^["']|["']$/g, '')).filter((w) => /\.mjs$/.test(w));

test('globToRegExp: ** spans folders, * stays inside one', () => {
  assert.ok(globToRegExp('src/**/*.test.mjs').test('src/api/api.test.mjs'));
  assert.ok(globToRegExp('src/**/*.test.mjs').test('src/a/b/x.test.mjs'));
  assert.ok(!globToRegExp('src/**/*.test.mjs').test('test/x.test.mjs'));
  assert.ok(globToRegExp('ui/lib/*.test.mjs').test('ui/lib/api.test.mjs'));
  assert.ok(!globToRegExp('ui/lib/*.test.mjs').test('ui/lib/x/api.test.mjs'), '* must not cross a folder');
  assert.ok(globToRegExp('forwarder/test.mjs').test('forwarder/test.mjs'));
  assert.ok(!globToRegExp('forwarder/test.mjs').test('forwarderXtest.mjs'), 'a dot is a dot, not any character');
});

test('test files are found to compare against', () => {
  assert.ok(findTestFiles(ROOT).length >= 15, 'too few test files found, the scan function may be broken');
});

for (const script of ['test', 'test:coverage']) {
  test(`script "${script}" runs every test file, and each of its patterns matches something`, () => {
    const patterns = patternsOf(scripts[script]);
    assert.ok(patterns.length > 0, `package.json is missing the script "${script}"`);
    const files = findTestFiles(ROOT);
    const regs = patterns.map(globToRegExp);
    const unreached = files.filter((f) => !regs.some((r) => r.test(f)));
    assert.deepEqual(unreached, [], `test files that no pattern of the script "${script}" in package.json reaches`);
    const unmatched = patterns.filter((p, i) => !files.some((f) => regs[i].test(f)));
    assert.deepEqual(unmatched, [], `patterns of the script "${script}" that match no test file`);
    // An unquoted glob is expanded by sh (which knows no **) before node sees it, and by nobody on Windows cmd.
    const unquoted = (scripts[script].match(/(?:^|\s)[^\s"']*\*[^\s"']*/g) ?? []).map((w) => w.trim());
    assert.deepEqual(unquoted, [], `globs in the script "${script}" must be in double quotes so node, not the shell, expands them`);
  });
}

test('test:coverage has thresholds for lines, branches and functions', () => {
  // The thresholds are a floor against regression: if coverage drops below it, CI goes red.
  for (const k of ['lines', 'branches', 'functions']) {
    assert.match(scripts['test:coverage'] ?? '', new RegExp(`--test-coverage-${k}=\\d+`), `missing --test-coverage-${k}`);
  }
});
