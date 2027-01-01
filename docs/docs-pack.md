# Docs and skills pack

`pack/` is what `init` copies into a project, so every coding agent works to the same rules.

| Path in the project | From | Read by |
|---|---|---|
| `AGENTS.md` | `pack/AGENTS.md` | Copilot, OpenCode, Codex, Cursor, Gemini; Claude through `CLAUDE.md` |
| `CLAUDE.md` | `pack/CLAUDE.md` (one line: `@AGENTS.md`) | Claude Code |
| `docs/PRINCIPLES.md`, `CODING_STANDARDS.md`, `ARCHITECTURE.md`, `REVIEW.md`, `GLOSSARY.md`, `ISSUE-BRIEF-TEMPLATE.md`, `adr/` | `pack/docs/` | every agent, through `AGENTS.md`; the factory's role prompts |
| `.agents/skills/<name>/SKILL.md` | `pack/skills/` | Copilot CLI, OpenCode, Codex |
| `.claude/skills/<name>` | links to `.agents/skills/<name>` | Claude Code |

`{{PLACEHOLDERS}}` (project name, check and test commands) are filled by `init`. Sections marked *(stack)* and
`<!-- comments -->` are left for the project to fill.

## Skills

| Skill | Use it to |
|---|---|
| `write-brief` | turn a one-line issue into a brief with AC1…ACn |
| `split-ticket` | split an issue that is too big for one session |
| `implement` | build a ticket test-first, with AC-named tests that are proven to fail |
| `architecture-check` | check placement, imports and size against `ARCHITECTURE.md` |
| `review` | review a branch and write `.review.json` |
| `write-pr` | write a pull request description |
| `ship` | take a reviewed branch to merged |
| `regression-test` | add a test that fails without the fix, at the earliest level |
| `prove-it` | measure before and after, and only accept a gain larger than the noise |
| `write-adr` | record a structural decision |
| `factory` | talk to the factory from inside the agent |
| `factory-setup` | install the factory or change its settings |

The factory's own role prompts name skills ("Use the implement skill"), so they work with any agent that loads them.
`AGENTS.md` carries a routing table for agents that do not load skills on their own.
