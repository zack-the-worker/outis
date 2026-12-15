// The app version: where it is declared, how it is bumped, and what the release workflow reads.
//
// package.json is the source of truth. The other files that carry the version (the npm lockfile, tauri.conf.json, both
// Cargo manifests and their lockfiles) must say the same, which test/version.test.mjs checks on every run.
// .github/workflows/release.yml publishes a GitHub release when a push to main carries a version with no tag yet, and
// takes its notes from that version's section of CHANGELOG.md.
//
// Run:
//   node scripts/release.mjs bump <x.y.z>   (npm run release:bump -- <x.y.z>) set the version everywhere and move the
//                                           [Unreleased] section of CHANGELOG.md under it, dated today
//   node scripts/release.mjs check          print the version; fail if a file disagrees or CHANGELOG.md has no section
//   node scripts/release.mjs notes <x.y.z>  print that version's CHANGELOG.md section (the release notes)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Plain MAJOR.MINOR.PATCH, no leading zeros, no pre-release, within the Windows MSI ProductVersion limits
// (major and minor up to 255, patch up to 65535): the MSI bundler accepts nothing else.
export function isVersion(v) {
  if (typeof v !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v)) return false;
  const [major, minor, patch] = v.split('.').map(Number);
  return major <= 255 && minor <= 255 && patch <= 65535;
}

export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const json = (text) => JSON.parse(text);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tomlPackageVersion = (text) => /^\[package\][^[]*?^version\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? null;
const lockEntry = (name) => new RegExp(`(\\[\\[package\\]\\]\\nname = "${name}"\\nversion = ")([^"]*)(")`);
const lockVersion = (text, name) => lockEntry(name).exec(text)?.[2] ?? null;

/** Every place that declares the app version, with a reader and a writer for it. package.json comes first. */
const SOURCES = [
  { file: 'package.json', read: (t) => json(t).version, write: (t, v) => setJsonVersion(t, v) },
  {
    file: 'package-lock.json',
    read: (t) => json(t).version,
    write: (t, v) => setJsonVersion(t, v, (o) => o.packages[''].version),
    also: (t) => json(t).packages?.['']?.version,
  },
  { file: 'desktop/src-tauri/tauri.conf.json', read: (t) => json(t).version, write: (t, v) => setJsonVersion(t, v) },
  { file: 'desktop/src-tauri/Cargo.toml', read: tomlPackageVersion, write: (t, v) => setCargoTomlVersion(t, v) },
  { file: 'desktop/src-tauri/Cargo.lock', read: (t) => lockVersion(t, 'outis'), write: (t, v) => setCargoLockVersion(t, 'outis', v) },
  { file: 'forwarder/Cargo.toml', read: tomlPackageVersion, write: (t, v) => setCargoTomlVersion(t, v) },
  { file: 'forwarder/Cargo.lock', read: (t) => lockVersion(t, 'forwarder'), write: (t, v) => setCargoLockVersion(t, 'forwarder', v) },
];

/** The files that declare the version, relative to the repo root. */
export const versionFiles = SOURCES.map((s) => s.file);

/**
 * Replaces the `"version": "<old>"` text in place, so a hand-formatted file keeps its layout: the top-level one, and
 * for package-lock.json also the one of the root package (`packages[""]`, the next occurrence of the same value).
 * The result is parsed back to be sure the right fields changed.
 */
function setJsonVersion(text, version, alsoField) {
  const old = json(text).version;
  const pattern = new RegExp(`("version"\\s*:\\s*")${escape(old)}(")`, 'g');
  let left = alsoField ? 2 : 1;
  const out = text.replace(pattern, (m, a, b) => (left-- > 0 ? `${a}${version}${b}` : m));
  const o = json(out);
  if (o.version !== version || (alsoField && alsoField(o) !== version)) throw new Error('could not set the version in place');
  return out;
}

/** [{ file, version }] for every source, read from `root`. */
export function versionSources(root) {
  return SOURCES.flatMap((s) => {
    const text = readFileSync(join(root, s.file), 'utf8');
    const found = [{ file: s.file, version: s.read(text) }];
    if (s.also) found.push({ file: `${s.file} (packages[""])`, version: s.also(text) });
    return found;
  });
}

/** The sources whose version differs from package.json's; empty when they all agree. */
export function versionMismatches(root) {
  const [pkg, ...rest] = versionSources(root);
  return rest.filter((s) => s.version !== pkg.version);
}

export function setCargoTomlVersion(text, version) {
  if (tomlPackageVersion(text) == null) throw new Error('no version in the [package] table');
  return text.replace(/^(\[package\][^[]*?^version\s*=\s*")[^"]*(")/m, `$1${version}$2`);
}

export function setCargoLockVersion(text, name, version) {
  if (lockVersion(text, name) == null) throw new Error(`no package "${name}" in the lockfile`);
  return text.replace(lockEntry(name), `$1${version}$3`);
}

/** The body of `## [version]` in a Keep a Changelog file, trimmed; null when there is no such section. */
export function changelogSection(md, version) {
  const m = new RegExp(`^## \\[${escape(version)}\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|^\\[[^\\]]+\\]: |(?![\\s\\S]))`, 'm').exec(md);
  return m ? m[1].trim() : null;
}

/**
 * Moves what is under `## [Unreleased]` into a new `## [version] - date` section and updates the link list at the
 * bottom: Unreleased compares from the new tag, and the new version links to its release page (the release workflow
 * creates that tag).
 */
export function bumpChangelog(md, version, date) {
  if (!/^## \[Unreleased\]/m.test(md)) throw new Error('CHANGELOG.md has no "## [Unreleased]" section');
  if (changelogSection(md, version) != null) throw new Error(`CHANGELOG.md already has a section for ${version}`);
  if (!changelogSection(md, 'Unreleased')) throw new Error('the Unreleased section of CHANGELOG.md is empty: write the release notes first');
  let out = md.replace(/^## \[Unreleased\]\n/m, `## [Unreleased]\n\n## [${version}] - ${date}\n`);
  const link = /^\[Unreleased\]: (https:\/\/github\.com\/[^/\s]+\/[^/\s]+)\/compare\/v[^.\s]+\.[^.\s]+\.[^.\s]+\.\.\.HEAD$/m.exec(out);
  if (link) {
    out = out.replace(link[0], `[Unreleased]: ${link[1]}/compare/v${version}...HEAD\n[${version}]: ${link[1]}/releases/tag/v${version}`);
  }
  return out;
}

/** Sets `version` in every source and moves the Unreleased notes under it. Returns { from, to }. */
export function bump(root, version, date) {
  if (!isVersion(version)) throw new Error(`"${version}" is not a MAJOR.MINOR.PATCH version (e.g. 0.2.0, no "v")`);
  const from = versionSources(root)[0].version;
  if (compareVersions(version, from) <= 0) throw new Error(`the new version must be greater than ${from}`);
  // Everything is computed before anything is written, so a failure leaves the repo as it was.
  const changelog = join(root, 'CHANGELOG.md');
  const writes = [[changelog, bumpChangelog(readFileSync(changelog, 'utf8'), version, date)]];
  for (const s of SOURCES) {
    const file = join(root, s.file);
    writes.push([file, s.write(readFileSync(file, 'utf8'), version)]);
  }
  for (const [file, text] of writes) writeFileSync(file, text);
  return { from, to: version };
}

/** The `check` command: the version on stdout, or the reasons it cannot be released on stderr with exit code 1. */
export function check(root) {
  const version = versionSources(root)[0].version;
  const problems = [];
  if (!isVersion(version)) problems.push(`package.json version "${version}" is not MAJOR.MINOR.PATCH`);
  for (const s of versionMismatches(root)) problems.push(`${s.file} says ${s.version}, package.json says ${version}`);
  if (!changelogSection(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version)) problems.push(`CHANGELOG.md has no "## [${version}]" section`);
  return { version, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const ROOT = join(import.meta.dirname, '..');
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'bump') {
      const { from, to } = bump(ROOT, arg, new Date().toISOString().slice(0, 10));
      console.log(`${from} -> ${to}: package.json, lockfiles, tauri.conf.json, Cargo manifests and CHANGELOG.md updated`);
    } else if (cmd === 'check') {
      const { version, problems } = check(ROOT);
      if (problems.length) throw new Error(problems.join('\n'));
      console.log(version);
    } else if (cmd === 'notes') {
      const notes = changelogSection(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), arg ?? '');
      if (!notes) throw new Error(`CHANGELOG.md has no section for "${arg}"`);
      console.log(notes);
    } else {
      throw new Error('usage: node scripts/release.mjs bump <x.y.z> | check | notes <x.y.z>');
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
