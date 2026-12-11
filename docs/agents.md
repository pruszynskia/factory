# Agents

Every role the factory runs (refine, implement, fix, review, rereview, pr, audit, rescue, chat) starts its session through one
runner, `run_agent` in `engine/modules/agent.sh`. The runner picks the agent for the role and hands the run to that
agent's adapter in `engine/agents/`.

| Agent | Adapter | Command it runs | Login |
|---|---|---|---|
| Claude Code | `agents/claude.sh` | `claude -p ... --output-format json` | your Claude login, or `FACTORY_AUTH=token` |
| GitHub Copilot CLI | `agents/copilot.sh` | `copilot -p ... --output-format json` | `copilot` once, or `COPILOT_GITHUB_TOKEN` |
| OpenCode | `agents/opencode.sh` | `opencode run --format json ...` | `opencode auth login` |

## Choosing agents

In `factory.env`:

```sh
FACTORY_AGENT=claude      # every role
AGENT_REVIEW=copilot      # except review: a second agent checks the first one's work
COPILOT_MODEL=gpt-5       # the model Copilot uses where the factory asks for a Claude model
COPILOT_MODEL_opus=gpt-5  # or per Claude model name
```

`factory agents` prints the agent of every role. `factory doctor` checks that each agent in use is installed and answers
one tiny prompt.

## What the runner gives every agent

- **The same tool rules.** Allow and deny lists are written once, in Claude Code's names (`Read`, `Edit`, `Bash(git add *)`).
  Each adapter translates them: Copilot gets `--allow-tool write,shell(git add:*)`, OpenCode gets a per-run config that
  denies everything, opens the allow list and closes the deny list again.
- **The same result.** Each adapter leaves `{is_error, result, total_cost_usd, permission_denials}` behind, so the stages
  read every agent the same way. `engine/agentout.py` turns Copilot's and OpenCode's JSON Lines into that shape.
- **Resumable sessions.** The factory names each session with its own id. An agent that picks its own id gets a map entry
  in `.factory/sessions/`, which a resumed run uses.
- **Usage limits.** Each adapter knows what its agent's limit message looks like. A hit pauses the factory until the reset.

## Limits and pacing

- **Any agent:** `MAX_TICKETS_DAY` caps tickets per day, and `MAX_AGENT_MINUTES_DAY` caps the agent time all roles spend
  per day. The runner records each run's agent and duration in `.factory/runs.jsonl`.
- **Claude add-on:** a Claude plan has a 5-hour window and a weekly limit. `engine/modules/claude-quota.sh` reads them and
  starts no new session near `CAP_5H` / `CAP_7D`, and spreads the week with `DAY_BUDGET_7D`. It is on while some role runs
  on claude (`CLAUDE_QUOTA=auto`); `on` or `off` overrides that.

## What only Claude Code has today

- **Browser checks for UI tickets** (Playwright MCP). A UI role on another agent runs without a browser, and the log says so.
- **Hooks** (`examples/nextjs-supabase/hooks/claude/`). They are an extra layer; the gates the factory runs itself apply
  to every agent.
- **Slash commands in prompts.** The implement and PR prompts start with `/implement` and `/pr`, which are Claude Code
  commands. The skills pack (next phase) makes them skills every agent can load.

## Adding an agent

Write `engine/agents/<name>.sh` with five functions: `agent_<name>_bin` (the command), `agent_<name>_exec` (one run),
`agent_<name>_limit` (was it a usage limit?), `agent_<name>_auth` (load the login) and `agent_<name>_probe` (one tiny
call). `tests/agent-runner.test.ts` shows how to test one with a fake CLI.
