# {{PROJECT_NAME}}: instructions for coding agents

{{PROJECT_SUMMARY}}

## Read first
- `docs/PRINCIPLES.md`: how we work
- `docs/CODING_STANDARDS.md`: what good code looks like here
- `docs/ARCHITECTURE.md`: where things go
- `docs/REVIEW.md`: what blocks a merge
- `docs/GLOSSARY.md`: the words of the domain

## Product rules (never break)
<!-- The few rules a reviewer blocks on, whatever the ticket says. Number them. -->
1. {{RULE_1}}

## Commands
- `{{CHECK_CMD}}`: static checks (types, lint, format, import rules)
- `{{TEST_CMD}}`: tests

Both must pass before you say a task is done.

## Skills: when to use which
| To... | Use skill |
|---|---|
| turn an issue into a brief with numbered acceptance criteria | `write-brief` |
| split an issue that is too big for one session | `split-ticket` |
| turn an idea, a feature or a bug into a roadmap and GitHub issues | `plan` |
| build a ticket, test first, with AC-named tests | `implement` |
| check a change against the architecture before or after building | `architecture-check` |
| review a branch and write a verdict | `review` |
| write a pull request description | `write-pr` |
| take a reviewed branch to merged | `ship` |
| fix a bug so it stays fixed | `regression-test` |
| check a speed or size claim is real | `prove-it` |
| record a structural decision | `write-adr` |
| ask the factory what it is doing, run it, approve briefs | `factory` |
| set up or change the factory for this project | `factory-setup` |

Skills live in `.agents/skills/` (and `.claude/skills/` for Claude Code). An agent that does not load skills on its own
finds them through this table: open the skill's `SKILL.md` and follow it.

## Workflow
- One issue at a time, small commits, conventional commit messages that mention the issue (`feat(area): what (#12)`).
- Work only from the issue brief. Acceptance criteria are numbered AC1…ACn; each ID appears in a test name.
- Ask before adding a dependency or a paid service.
- If the brief is unclear or contradicts the docs, stop and ask instead of guessing.
- Secrets live in environment files that are never committed. Never print or commit a secret.

## Factory runs
When the factory runs you (the session tells you so):
- Add a dependency only if it is on the factory's allowlist; otherwise write the reason to `.factory-blocked.md` and stop.
- Never edit the guardrail files: agent instructions (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/`), CI workflows, the factory itself.
- Never push or open pull requests: the factory does that.
