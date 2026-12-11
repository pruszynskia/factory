# Install

Needs Node 24, bash, git, jq, python3, the GitHub CLI (`gh`, logged in) and the coding agent you pick.

```sh
cd your-repo
npx @pruszynskia/factory init
```

`init` asks:

| Question | Flag for `--yes` runs | Default |
|---|---|---|
| Which agent runs the factory? (Claude Code, Copilot CLI, OpenCode) | `--agent claude\|copilot\|opencode` | `claude` |
| Model for that agent (not asked for Claude) | `--model` | `gpt-5` / `anthropic/claude-sonnet-4-5` |
| Review with a second agent? | `--review-agent` | same agent |
| Coding agents you use in this repo (where skills go) | `--skills-for claude,copilot` | the agents above |
| Stack | `--preset generic\|nextjs-supabase` | guessed from the repo |
| Install, check and test commands (generic) | `--install`, `--check`, `--test` | guessed from `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml` |
| Chat | `--chat none\|slack\|telegram` | `none` |
| Docs and skills pack | `--pack all\|skills\|none` | `all` |
| Install the factory too, or docs and skills only? | `--factory yes\|no` | yes |

`npx @pruszynskia/factory init --yes --agent copilot` answers everything from flags and defaults.

## What it writes

| Path | Who owns it | On `update` |
|---|---|---|
| `AGENTS.md`, `CLAUDE.md`, `docs/*.md`, `docs/adr/` | you, after init | replaced if you never edited it; otherwise the new version lands beside it as `.factory-new` |
| `.agents/skills/*` (and links in `.claude/skills/` for Claude Code) | the package | same as above |
| `.factory/engine/` | the package | same as above |
| `.factory/project/`, `.factory/config/` | you | never touched |
| `.factory/manifest.json` | the package | rewritten: it records what update may replace |

A file that already exists is never overwritten by `init`; it lists the ones it kept.

## Commands

```sh
npx @pruszynskia/factory doctor              # tools, agent logins, project checks
npx @pruszynskia/factory agents              # which agent runs each role
npx @pruszynskia/factory run --issue 12      # one ticket, start to finish
npx @pruszynskia/factory service install     # tick every 15 min (launchd on macOS, systemd user timer on Linux)
npx @pruszynskia/factory chat slack         # or telegram: see docs/chat.md
npx @pruszynskia/factory update [--pr]       # new engine, docs and skills; --pr opens a pull request
npx @pruszynskia/factory uninstall           # removes the service and the engine; your files stay
```

Every other command goes to `.factory/engine/factory.sh`, so `npx @pruszynskia/factory help`-style engine commands (`status`, `approve N`, `digest`, ...) work the same.

## Skills only

The skills work without the factory:

- `npx skills add pruszynskia/factory` (any agent that reads `.agents/skills`, `.claude/skills` or `.github/skills`)
- Claude Code: `/plugin marketplace add pruszynskia/factory`, then `/plugin install factory@factory`
- `npx @pruszynskia/factory init --factory no` also writes the docs pack
