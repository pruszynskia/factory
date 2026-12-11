---
name: factory-setup
description: Set up or change the issue factory for this project - which coding agent runs it, models per role, check and test commands, chat, limits. Use when installing the factory, switching agents, or changing its settings.
---

# Set up the factory

First install: run `npx @pruszynskia/factory init` (or `pnpm dlx` / `yarn dlx` in place of `npx`) in the project root and answer its questions. It writes
`AGENTS.md`, the docs, the skills and `.factory/`.

To change settings later, edit `.factory/config/factory.env` and run `factory doctor`:

| Setting | What it does |
|---|---|
| `FACTORY_AGENT` | the agent for every role: `claude`, `copilot` or `opencode` |
| `AGENT_REVIEW` (and `AGENT_IMPLEMENT`, `AGENT_FIX`, ...) | a different agent for one role |
| `COPILOT_MODEL`, `OPENCODE_MODEL` | the model that agent uses |
| `MODEL_IMPL`, `MODEL_REVIEW`, `MODEL_FIX` | Claude models per role |
| `MAX_TICKETS_DAY`, `MAX_AGENT_MINUTES_DAY` | daily caps for any agent |
| `CLAUDE_QUOTA` | Claude plan pacing: `auto`, `on`, `off` |
| `AUTO_MERGE`, `AUTO_MERGE_HIGH` | whether green PRs merge on their own |

The project's own commands (install, check, test) live in `.factory/project/project.env` and `.factory/project/gates.sh`.
After a change, run `factory doctor`: it checks tools, the agent logins and the project.
