# Code quality standards

The factory gives every agent session a short, language-matched set of good-practice rules, and checks added lines for obvious slop. It is built to cost almost nothing in tokens.

## What runs where

| Where | What | Cost |
|---|---|---|
| **Implement** (first session) | The digests for the languages in the repo (`general`, plus `typescript`, `react`, `python`). `security` only on `risk:high` tickets. | about 300 to 600 tokens |
| **Review** (first review) | The digests for the languages in the diff. `security` only when the diff touches an auth, input, data or secret path, adds such a word, or the ticket is `risk:high`. A miss with a concrete failing scenario is a blocking `[rule]` item; anything else is a note. | about 300 to 600 tokens |
| **Gates** (`slop-lint.sh`) | Looks only at lines the change adds, in non-test code. FAIL: `@ts-nocheck`, a blanket `eslint-disable`, a `ts-ignore` with no reason, an empty `catch` or bare `except`, a leftover `debugger`. WARN: `console.log`, `any`, a TODO with no issue number. | no tokens |
| **Fix, re-review, refine, PR text** | Nothing added. The fixer already has the review items, and a re-review only sees the fix. | none |
| **Weekly upstream check** | One HTTP request per watched file, compared with a pinned hash. | no tokens |
| **Refresh** (only when a watched file changed) | One small session (`MODEL_LIGHT`) rewrites the affected digest. | a few thousand tokens, rarely |

## Sources

Listed in `engine/standards/sources.json`, each with its license and the hash of the files the digests were written from.

| Source | License | Used for |
|---|---|---|
| [clean-code-javascript](https://github.com/ryanmcdermott/clean-code-javascript) | MIT | `general`, `typescript` |
| [OWASP Cheat Sheet Series](https://github.com/OWASP/CheatSheetSeries) | CC BY-SA 4.0 | `security` (credited in the file) |
| [Vercel agent-skills: react-best-practices](https://github.com/vercel-labs/agent-skills) | no license found at the repo root | `react` (reference only, nothing copied) |

The digests are written in our own words, so no upstream text is vendored. Add a source by adding an entry (and its digest) to `sources.json`.

## Keeping it current

The tick checks the sources every `STANDARDS_CHECK_DAYS` days (default 7). If a watched file changed and `STANDARDS_AUTOREFRESH=1` (default), one agent session updates the digest into `.factory/standards/digest/` (these win over the engine's), and the pin moves. With `STANDARDS_AUTOREFRESH=0` the daily digest tells you instead. An unusable agent result is ignored and the pin stays, so it retries next week. By hand: `factory.sh standards check`, `factory.sh standards refresh`, `factory.sh standards show`.

## Settings (`factory.env`)

`STANDARDS=0` turns all of it off. `STANDARDS_GATE=warn|off` softens or removes the lint gate. `STANDARDS_LANGS="general typescript"` forces the digests instead of detecting them. `STANDARDS_SEC_RE` is the pattern that pulls the security digest into a review. `AGENT_STANDARDS` and `MODEL_LIGHT` pick the agent and model for refreshes.

## Outside the factory: plain Claude Code sessions

`factory.sh standards rules` writes the current digests as Claude Code rules in `.claude/rules/code-quality-*.md`. Each file starts with a `paths:` list (see `engine/standards/rules-paths.json`), so a session loads a rule only when it touches a matching file: React rules for `.tsx`, security rules for auth, api, webhook and database paths. Commit the files; nothing else is needed.

`engine/standards/upstream-check.sh` is the same free hash check as a standalone script (bash, curl, jq). A scheduled CI job can run it and open an issue when a source changed. Refreshing then means: re-digest, run `standards rules`, commit.
