# factory

**Turns GitHub issues into reviewed, tested, merged pull requests, with any coding agent.**

```sh
npx @pruszynskia/factory init        # or: pnpm dlx @pruszynskia/factory init, yarn dlx @pruszynskia/factory init
```

You write a one-line issue. The factory turns it into a brief with numbered acceptance criteria, waits for
your approval, has a coding agent build it with a test for each criterion, checks the work with gates the
agent cannot switch off, has a second agent review it, opens the PR, and merges it when CI is green. Risky
changes wait for you. If main goes red after a merge, it reverts.

It runs on your own machine, with the agent you already pay for: Claude Code, GitHub Copilot CLI or OpenCode.

<!-- demo: docs/demo.tape renders docs/demo.gif with charmbracelet/vhs -->

## In production

The factory has built a real product since October 2026. Numbers from that repository, 25 Oct to 11 Dec 2026:

| | |
|---|---|
| Pull requests merged by the factory | **178** (of 181 opened; 3 closed by hand) |
| Merges reverted | **0** |
| Median time from PR opened to merged | **about 1 hour** |
| PRs that touched risky paths and waited for a human | 123 |

## How it works

```mermaid
flowchart LR
  You((You)) -->|one-line issue| GH[GitHub issues]
  You -->|phone| Chat[Slack or Telegram]
  You -->|at the desk| Agent[factory skill in your coding agent]
  Chat --> Engine
  Agent --> Engine
  subgraph Mac[Your machine]
    Engine[factory engine<br/>every 15 min]
    Engine --> Roles[Refiner · Implementer · Reviewer · Fixer<br/>on Claude Code, Copilot CLI or OpenCode]
  end
  Engine <-->|labels, PRs, CI| GH
  Engine -->|briefs, questions, alerts, daily digest| Chat
```

### A ticket's life

Labels on the issue are the state. You only act on the dashed steps.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> needs_triage: you file an issue
  needs_triage --> brief_ready: Refiner writes the brief
  needs_triage --> needs_info: Refiner has questions
  needs_info --> needs_triage: you answer
  brief_ready --> ready_for_agent: you approve
  brief_ready --> needs_triage: you ask for changes
  ready_for_agent --> working: next in the queue
  working --> pr_open: gates and review pass
  working --> stuck: gates or review keep failing
  stuck --> working: you reply with a hint
  pr_open --> merged: CI green (risk:high waits for you)
  merged --> reverted: main went red
  merged --> [*]
```

### One ticket, step by step

```mermaid
flowchart TD
  A[Brief with AC1..ACn] --> B[Implementer in its own git worktree<br/>writes a test named after each AC]
  B --> C{Gates, outside the agent}
  C -->|fail| F[Fixer] --> C
  C -->|pass| D{Reviewer: a fresh session,<br/>optionally another agent}
  D -->|blocking findings| F
  D -->|ok| E[PR opened, CI runs]
  E -->|red| F
  E -->|green, low risk| M[Merge]
  E -->|green, risky paths| H[Waits for your merge]
  M --> V{Main still green?}
  V -->|no| R[Revert, pause, alert]
  V -->|yes| Done((done))
  F -.->|still failing| Res[Rescuer: one deeper attempt] -.->|still failing| S[Stuck: alert to you]
```

### Safety layers

The agent is never the only check. Every layer below runs outside it:

1. **Allowlists.** Each role gets only the tools and commands it needs; packages not on `allowed-packages.txt` fail the gate.
2. **Gates.** No secrets, no skipped or deleted tests, a test for every acceptance criterion that fails without the change, append-only migrations, guardrail files untouched, and the project's own checks and tests.
3. **Independent review.** A fresh session (or a different agent) reviews the diff against the brief and a checklist.
4. **Human merge for risky paths.** Auth, money, migrations or whatever you list in `high-risk-globs.txt`.
5. **Circuit breakers.** Red main after a merge reverts it; repeated reverts turn auto-merge of risky PRs off; daily caps on tickets and agent minutes; Claude plan pacing when Claude runs a role.

### Any agent, one set of docs

```mermaid
flowchart LR
  Pack[AGENTS.md · docs/ · .agents/skills] --> C[Claude Code]
  Pack --> P[Copilot CLI]
  Pack --> O[OpenCode]
  Pack --> X[Codex, Cursor, Gemini]
  Runner[agent runner] --> C & P & O
  Runner -->|same JSON result, cost, session| Engine[factory engine]
```

Pick the agent at install time; move any role to another agent with one line, for example
`AGENT_REVIEW=copilot` so Claude builds and Copilot reviews. See [docs/agents.md](docs/agents.md).

## Quick start

You need git, Node 24, bash, jq, python3, the GitHub CLI (`gh auth login`) and one coding agent, signed in.

```sh
cd your-repo
npx @pruszynskia/factory init            # which agent, which stack, which chat
npx @pruszynskia/factory doctor          # says what is missing
npx @pruszynskia/factory run --issue 12  # one ticket, start to finish
npx @pruszynskia/factory service install # then it runs every 15 minutes
```

- pnpm, Yarn or Bun: use `pnpm dlx`, `yarn dlx` or `bunx` in place of `npx`. `init` reads your lockfile (or `packageManager`) and writes install, check and test commands for that package manager.
- Every question and flag: [docs/install.md](docs/install.md)
- Slack or Telegram: `npx @pruszynskia/factory chat slack`, see [docs/chat.md](docs/chat.md)
- Inside your agent, the `factory` skill answers "what is the factory doing?", "run issue 12", "turn this into a ticket"
- Update later: `npx @pruszynskia/factory update --pr` opens a PR; files you edited get the new version beside them

Only want the skills? `npx skills add pruszynskia/factory`, or in Claude Code
`/plugin marketplace add pruszynskia/factory`.

## Design decisions

- **Your machine, your agent plan.** No server and no API bill of ours: the factory drives the CLI you already use.
- **Gates outside the agent.** Agents are good at code and bad at grading their own homework. The checks that matter run in bash after the agent stops.
- **Acceptance criteria as test names.** `AC3` in the brief means a test named after `AC3` that fails before the change. Coverage is checked, not trusted.
- **Labels are the state.** Everything is visible on GitHub; you can always take a ticket over by hand.
- **Engine and profile apart.** The engine is the same everywhere; your stack lives in four small files under `.factory/project`. See [docs/project-profile.md](docs/project-profile.md).
- **No runtime dependencies.** Node built-ins, bash 3.2 (the macOS default) and the Python standard library.

## Add a stack

`init` ships two presets: `generic` (any stack: give install, check and test commands) and `nextjs-supabase`.
A preset is a folder in `examples/` with `project/` (`project.env`, `hooks.sh`, `gates.sh`, `ac.sh`) and
`config/`. Copy `examples/generic`, change what differs, and open a PR.

## Layout

| Path | What it is |
|---|---|
| `engine/` | The factory itself (bash, a little Python), the same for every project |
| `engine/agents/` | One adapter per coding agent: Claude Code, Copilot CLI, OpenCode |
| `engine/chat/` | Slack and Telegram behind one interface |
| `bin/`, `cli/` | The `npx` entry: `init`, `update`, `service`; other commands go to the engine |
| `pack/` | Docs and skills every project gets: `AGENTS.md`, standards, review guide, 10 skills |
| `examples/` | Stack presets `init` starts from |
| `.claude-plugin/` | Claude Code plugin and marketplace files for the skills |
| `docs/` | [install](docs/install.md), [agents](docs/agents.md), [chat](docs/chat.md), [docs pack](docs/docs-pack.md), [project profile](docs/project-profile.md) |
| `tests/` | Vitest tests that drive the engine with fake `gh`, agents and tools |

## Development

```sh
npm ci
npm test   # needs bash, git, jq, perl, python3 and uuidgen
```

## Roadmap

- Codex as a fourth agent
- GitLab issues
- More stack presets (Python, Go)

## License

MIT
