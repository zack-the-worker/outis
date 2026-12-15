// Each feature folder under src/ carries a short guide (AGENTS.md) so an agent dropped into that folder learns what it
// does, where to start and what must stay true, without reading the whole repo. These checks keep the guides from
// drifting: a guide that forgets a file, or names one that is gone, sends the next agent the wrong way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SRC = join(ROOT, 'src');
const features = readdirSync(SRC).filter((d) => statSync(join(SRC, d)).isDirectory());

test('every feature folder under src/ has an AGENTS.md guide', () => {
  assert.ok(features.length >= 8, `found only ${features.length} feature folders`);
  const missing = features.filter((f) => !existsSync(join(SRC, f, 'AGENTS.md')));
  assert.deepEqual(missing, [], `src/<feature>/AGENTS.md missing for: ${missing.join(', ')}`);
});

test('every feature folder has a CLAUDE.md that only loads its AGENTS.md', () => {
  // Claude Code reads CLAUDE.md, other agents read AGENTS.md: one line keeps a single source of truth.
  for (const f of features) {
    const p = join(SRC, f, 'CLAUDE.md');
    assert.ok(existsSync(p), `src/${f}/CLAUDE.md is missing`);
    assert.equal(readFileSync(p, 'utf8').trim(), '@AGENTS.md', `src/${f}/CLAUDE.md must contain only "@AGENTS.md"`);
  }
});

test('a feature guide mentions every module in its folder', () => {
  for (const f of features) {
    const guide = join(SRC, f, 'AGENTS.md');
    if (!existsSync(guide)) continue; // reported by the first test
    const text = readFileSync(guide, 'utf8');
    const modules = readdirSync(join(SRC, f)).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'));
    const missing = modules.filter((m) => !text.includes(`\`${m}\``));
    assert.deepEqual(missing, [], `src/${f}/AGENTS.md does not mention: ${missing.join(', ')}`);
  }
});

test('the files a feature guide names exist', () => {
  for (const f of features) {
    const guide = join(SRC, f, 'AGENTS.md');
    if (!existsSync(guide)) continue;
    const text = readFileSync(guide, 'utf8');
    // Data files (`profiles.json`, `proxies.json`) live in the data folder, not the repo, so only code and docs are checked.
    // `name.mjs` means a file in this folder (or a root file such as `.betterleaks.toml`); `src/x/name.mjs` or another
    // repo path means that path.
    for (const [, ref] of text.matchAll(/`([\w./-]+\.(?:mjs|md|rs|toml))`/g)) {
      const found = ref.includes('/') ? existsSync(join(ROOT, ref)) : existsSync(join(SRC, f, ref)) || existsSync(join(ROOT, ref));
      assert.ok(found, `src/${f}/AGENTS.md names ${ref}, which does not exist`);
    }
  }
});
