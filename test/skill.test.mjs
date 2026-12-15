// Keep the `.agents/skills/outis` skill in line with the source. Run: node --test test/skill.test.mjs
// It cannot replace re-reading the docs when code changes (see AGENTS.md), but it catches the two easiest kinds of drift:
// adding a tool and forgetting to put it in the skill, and renaming/deleting a tool while the skill still mentions the old name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
// The canonical copy lives in the neutral `.agents/skills/` folder so every agent shares it; Claude Code reads only
// `.claude/skills/`, so there is a symlink pointing back here (the last test in the file keeps it that way).
const SKILL_DIR = join(ROOT, '.agents', 'skills', 'outis');
const skillMd = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
const refDir = join(SKILL_DIR, 'references');
const refs = existsSync(refDir) ? readdirSync(refDir).filter((f) => f.endsWith('.md')) : [];
const allSkillText = [skillMd, ...refs.map((f) => readFileSync(join(refDir, f), 'utf8'))].join('\n');

// Tool names registered by the MCP server: each feature registers its own in src/<feature>/tools.mjs, and a tool is a
// line holding only 'outis_xxx', at the start of a tool(...) call.
const toolFiles = readdirSync(join(ROOT, 'src'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, 'src', d.name, 'tools.mjs')))
  .map((d) => join(ROOT, 'src', d.name, 'tools.mjs'));
const registered = toolFiles.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/^\s+'(outis_[a-z_]+)',\s*$/gm)].map((m) => m[1]));

test('src/*/tools.mjs register tools to compare against', () => {
  assert.ok(registered.length >= 30, `found only ${registered.length} tools, the regex may be broken`);
});

test('SKILL.md has a valid name + description frontmatter', () => {
  const m = skillMd.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'frontmatter is missing');
  assert.match(m[1], /^name: outis$/m);
  const desc = m[1].match(/^description: (.+)$/m)?.[1];
  assert.ok(desc, 'description is missing');
  assert.ok(desc.length <= 1024, `description is ${desc.length} characters (max 1024)`);
});

test('every MCP tool is mentioned in SKILL.md', () => {
  const missing = registered.filter((n) => !skillMd.includes(`\`${n}\``));
  assert.deepEqual(missing, [], `tools missing from .agents/skills/outis/SKILL.md: ${missing.join(', ')}`);
});

test('the skill does not mention tools that no longer exist', () => {
  const mentioned = new Set([...allSkillText.matchAll(/`(outis_[a-z_]+)[` ]/g)].map((m) => m[1]));
  const ghost = [...mentioned].filter((n) => !registered.includes(n));
  assert.deepEqual(ghost, [], `the skill mentions tools no src/*/tools.mjs registers: ${ghost.join(', ')}`);
});

test('relative links in SKILL.md point to files that exist', () => {
  const links = [...skillMd.matchAll(/\]\((?!https?:)([^)#]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length > 0);
  for (const l of links) assert.ok(existsSync(join(dirname(join(SKILL_DIR, 'SKILL.md')), l)), `broken link: ${l}`);
});

test('every file in references/ is linked from SKILL.md', () => {
  for (const f of refs) assert.ok(skillMd.includes(`references/${f}`), `references/${f} is not mentioned in SKILL.md`);
});

test('.claude/skills/outis is a symlink to the canonical copy, not a copy', () => {
  // There once were two copies of the skill in two places and they drifted apart. A symlink cannot drift.
  const link = join(ROOT, '.claude', 'skills', 'outis');
  assert.ok(lstatSync(link).isSymbolicLink(), '.claude/skills/outis must be a symlink, do not copy the directory into it');
  assert.equal(realpathSync(link), realpathSync(SKILL_DIR));
});

test('SKILL.md is not tied to one specific AI', () => {
  // The skill serves every agent that reads Agent Skills, so it must not point at one agent's own files or folders.
  // Naming an app as a fact (e.g. the list of MCP clients Outis can install into) is fine.
  assert.doesNotMatch(allSkillText, /CLAUDE\.md|\.claude\//);
});
