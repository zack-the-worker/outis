@AGENTS.md

## Claude Code specifics

All repo rules live in `AGENTS.md` (the line above loads it). This file only records what is true for Claude Code alone:

- The `outis` skill is loaded through the symlink `.claude/skills/outis` → `.agents/skills/outis`. Edit the skill via the
  path `.agents/skills/outis/`; the sandbox blocks writes to `.claude/skills/` from Bash.
- Opening Chrome from Bash has to run outside the sandbox, because the sandbox blocks GUI applications.
