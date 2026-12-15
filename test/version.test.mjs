// One app version, said the same way everywhere, and the release tooling that changes it.
// Run: node --test test/version.test.mjs
//
// Why it matters: .github/workflows/release.yml publishes a release when package.json carries a version that has no
// tag yet. If the Cargo manifests, the lockfiles or tauri.conf.json said another number, the installers, the About box
// and the MCP handshake would each report a different version of the same build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import {
  bump,
  bumpChangelog,
  changelogSection,
  check,
  compareVersions,
  isVersion,
  setCargoLockVersion,
  setCargoTomlVersion,
  versionFiles,
  versionMismatches,
  versionSources,
} from '../scripts/release.mjs';

const ROOT = join(import.meta.dirname, '..');
const pkgVersion = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

test('every file that declares the app version agrees with package.json', () => {
  // The UI injects it into an inline script unescaped (src/api/ui.mjs): it must stay digits and dots.
  assert.ok(isVersion(pkgVersion()), `package.json version "${pkgVersion()}" must be MAJOR.MINOR.PATCH`);
  assert.deepEqual(versionMismatches(ROOT), [], 'run `npm run release:bump -- <version>` instead of editing one file by hand');
});

test('the version sources cover the npm, Tauri and both Cargo projects', () => {
  const files = versionFiles;
  for (const f of ['package.json', 'package-lock.json', 'desktop/src-tauri/tauri.conf.json', 'desktop/src-tauri/Cargo.toml',
    'desktop/src-tauri/Cargo.lock', 'forwarder/Cargo.toml', 'forwarder/Cargo.lock']) {
    assert.ok(files.includes(f), `${f} must be checked: it ends up in a build`);
  }
});

test('CHANGELOG.md has a section for the current version: it becomes the release notes', () => {
  const md = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  assert.ok(changelogSection(md, pkgVersion()), `CHANGELOG.md needs a "## [${pkgVersion()}] - <date>" section`);
});

test('isVersion: plain MAJOR.MINOR.PATCH only, because the Windows MSI rejects anything else', () => {
  for (const v of ['0.1.0', '1.20.300']) assert.ok(isVersion(v), v);
  for (const v of ['v0.1.0', '0.1', '0.1.0-beta', '01.2.3', '0.1.0 ', '', undefined]) assert.ok(!isVersion(v), String(v));
  // MSI ProductVersion limits: major and minor up to 255, patch up to 65535.
  for (const v of ['255.255.65535']) assert.ok(isVersion(v), v);
  for (const v of ['256.0.0', '0.256.0', '0.1.65536']) assert.ok(!isVersion(v), v);
});

test('compareVersions orders numerically, not as text', () => {
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0, '0.10 comes after 0.9');
  assert.ok(compareVersions('1.0.0', '1.0.1') < 0);
  assert.equal(compareVersions('2.3.4', '2.3.4'), 0);
});

const MD = `# Changelog

Intro.

## [Unreleased]

### Added

- A new thing.

## [0.1.0] - 2026-12-07

First release.

[Unreleased]: https://github.com/o/r/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/o/r/releases/tag/v0.1.0
`;

test('changelogSection returns the body of one version, without the next section or the link list', () => {
  assert.equal(changelogSection(MD, '0.1.0'), 'First release.');
  assert.equal(changelogSection(MD, '0.2.0'), null, 'a version with no section has no notes');
  assert.equal(changelogSection(MD, '0.1'), null, 'the version is matched whole, not as a prefix');
});

test('bumpChangelog moves Unreleased under the new version and leaves an empty Unreleased on top', () => {
  const out = bumpChangelog(MD, '0.2.0', '2026-12-14');
  assert.match(out, /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2026-12-14\n\n### Added\n\n- A new thing\.\n\n## \[0\.1\.0\]/);
  assert.equal(changelogSection(out, '0.2.0'), '### Added\n\n- A new thing.');
  // The tag of the new version is created by the release workflow, so the link points at its release page.
  assert.match(out, /\[Unreleased\]: https:\/\/github\.com\/o\/r\/compare\/v0\.2\.0\.\.\.HEAD\n\[0\.2\.0\]: https:\/\/github\.com\/o\/r\/releases\/tag\/v0\.2\.0\n\[0\.1\.0\]/);
});

test('bumpChangelog refuses an empty Unreleased section: a release needs notes', () => {
  const empty = MD.replace('### Added\n\n- A new thing.\n\n', '');
  assert.throws(() => bumpChangelog(empty, '0.2.0', '2026-12-14'), /Unreleased.*empty/);
  assert.throws(() => bumpChangelog('# Changelog\n', '0.2.0', '2026-12-14'), /no "## \[Unreleased\]"/);
  assert.throws(() => bumpChangelog(MD, '0.1.0', '2026-12-14'), /already has a section/);
});

test('setCargoTomlVersion changes the [package] version only, not a dependency version', () => {
  const toml = '[package]\nname = "outis"\nversion = "0.1.0"\n\n[dependencies]\ntauri = { version = "2" }\nfoo = "0.1.0"\n';
  assert.equal(setCargoTomlVersion(toml, '0.2.0'), toml.replace('version = "0.1.0"', 'version = "0.2.0"'));
});

test('setCargoLockVersion changes only the named package entry', () => {
  const lock = '[[package]]\nname = "other"\nversion = "0.1.0"\n\n[[package]]\nname = "outis"\nversion = "0.1.0"\ndependencies = []\n';
  const out = setCargoLockVersion(lock, 'outis', '0.2.0');
  assert.match(out, /name = "other"\nversion = "0\.1\.0"/);
  assert.match(out, /name = "outis"\nversion = "0\.2\.0"/);
  assert.throws(() => setCargoLockVersion(lock, 'missing', '0.2.0'), /no package "missing"/);
});

test('bump rewrites every version source and the changelog in a copy of the repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'outis-bump-'));
  try {
    for (const f of [...versionFiles, 'CHANGELOG.md']) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      cpSync(join(ROOT, f), join(dir, f));
    }
    const from = pkgVersion();
    const [major, minor] = from.split('.').map(Number);
    const to = `${major}.${minor + 1}.0`;
    // The copy's Unreleased section may be empty right after a release; give it something to release.
    const md = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8').replace('## [Unreleased]\n', '## [Unreleased]\n\n- Test entry.\n');
    writeFileSync(join(dir, 'CHANGELOG.md'), md);

    const before = Object.fromEntries(versionFiles.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    const r = bump(dir, to, '2026-12-14');
    assert.deepEqual(r, { from, to });
    // Only the version lines change: a bump must not reformat a hand-written manifest.
    for (const f of versionFiles) {
      const changed = (t) => t.split('\n').filter((l, i) => l !== before[f].split('\n')[i]);
      const lines = changed(readFileSync(join(dir, f), 'utf8'));
      assert.ok(lines.length >= 1 && lines.length <= 2 && lines.every((l) => l.includes(to)), `${f}: ${lines.join(' | ')}`);
    }
    assert.deepEqual(versionMismatches(dir), [], 'every source must carry the new version');
    assert.equal(versionSources(dir)[0].version, to);
    assert.ok(changelogSection(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), to));

    assert.throws(() => bump(dir, from, '2026-12-14'), /must be greater/, 'a release never goes backwards');
    assert.throws(() => bump(dir, 'v9.0.0', '2026-12-14'), /MAJOR\.MINOR\.PATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check: what the release workflow runs before building; it lists every reason not to release', () => {
  assert.deepEqual(check(ROOT), { version: pkgVersion(), problems: [] });
  const dir = mkdtempSync(join(tmpdir(), 'outis-check-'));
  try {
    for (const f of [...versionFiles, 'CHANGELOG.md']) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      cpSync(join(ROOT, f), join(dir, f));
    }
    const conf = join(dir, 'desktop/src-tauri/tauri.conf.json');
    writeFileSync(conf, readFileSync(conf, 'utf8').replace(`"version": "${pkgVersion()}"`, '"version": "9.9.9"'));
    writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n');
    const { problems } = check(dir);
    assert.equal(problems.length, 2, problems.join('; '));
    assert.match(problems[0], /tauri\.conf\.json says 9\.9\.9/);
    assert.match(problems[1], /no "## \[/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the commands the release workflow runs: check prints the version, notes prints the release notes', () => {
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'scripts', 'release.mjs'), ...args], { encoding: 'utf8' });
  const c = run('check');
  assert.deepEqual([c.status, c.stdout.trim()], [0, pkgVersion()], c.stderr);
  const n = run('notes', pkgVersion());
  assert.equal(n.status, 0, n.stderr);
  assert.equal(n.stdout.trim(), changelogSection(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), pkgVersion()));
  // A wrong call fails loudly, so the workflow stops instead of publishing a release with empty notes.
  // Only read-only commands run against the real repo; bump's refusals are tested on a copy above.
  for (const args of [['notes', '0.0.0'], ['nope']]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.ok(r.stderr.trim(), args.join(' '));
  }
});
