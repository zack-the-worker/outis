import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', '.github', 'workflows');

// GitHub's own actions (actions/*, github/*) are trusted at a tag; anything else runs third-party code with the job's
// token, and a tag can be moved to a malicious commit, so it must name a full commit SHA (CodeQL: actions/unpinned-tag).
const TRUSTED = /^(actions|github)\//;

function unpinnedActions(yaml) {
  const out = [];
  for (const m of yaml.matchAll(/^\s*(?:-\s+)?uses:\s*([^\s#]+)/gm)) {
    const ref = m[1];
    if (ref.startsWith('./') || ref.startsWith('docker://') || TRUSTED.test(ref)) continue;
    if (!/@[0-9a-f]{40}$/.test(ref)) out.push(ref);
  }
  return out;
}

test('unpinnedActions: flags a third-party tag, accepts a SHA and GitHub-owned actions', () => {
  const yaml = [
    '      - uses: actions/checkout@v7',
    '      - uses: dtolnay/rust-toolchain@stable',
    '        uses: EmbarkStudios/cargo-deny-action@bb119f768ea239e765aeaef5769558d4f21213aa # v2.1.5',
    '      - uses: ./local-action',
  ].join('\n');
  assert.deepEqual(unpinnedActions(yaml), ['dtolnay/rust-toolchain@stable']);
});

test('every third-party action in .github/workflows is pinned to a commit SHA', () => {
  for (const f of readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n))) {
    assert.deepEqual(unpinnedActions(readFileSync(join(DIR, f), 'utf8')), [], `${f}: pin these to a commit SHA`);
  }
});
