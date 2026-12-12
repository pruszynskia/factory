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
  V -->|no| R[Revert, reopen, file a bug]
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
- Slack or Telegram, step by step (tokens, channel, troubleshooting): [docs/chat-setup.md](docs/chat-setup.md); what the chat does: [docs/chat.md](docs/chat.md)
- Inside your agent, the `factory` skill answers "what is the factory doing?", "run issue 12", "turn this into a ticket"
- Update later: `npx @pruszynskia/factory update --pr` opens a PR; files you edited get the new version beside them

Only want the skills? `npx skills add pruszynskia/factory`, or in Claude Code
`/plugin marketplace add pruszynskia/factory`.

## Commands

Run each one as `npx @pruszynskia/factory <command>` (or `pnpm dlx` / `yarn dlx`) in the project's folder.

### Set up and maintain

| Command | What it does |
|---|---|
| `init` | Asks which agent runs the factory, the stack, the commands and the chat, then installs the engine, docs, skills and settings. `--yes` takes the defaults and flags |
| `doctor` | Checks the tools, each agent's login and the project's commands, and says what is missing |
| `agents` | Shows which agent runs each role (refine, implement, fix, review, PR, rescue) |
| `service install` / `uninstall` / `status` | Runs the factory in the background: a tick every 15 minutes (launchd on macOS, systemd on Linux), plus the chat bot when a chat is set up |
| `chat slack` / `chat telegram` | Connects a chat: walks you through the bot, keeps the tokens in the OS keychain, sends a test message |
| `update [--pr]` | Brings the engine, docs and skills to the newest version; files you edited get the new version beside them as `.factory-new`. `--pr` opens a pull request |
| `uninstall` | Removes the background service and the engine; your docs, skills and settings stay |

### Run and watch

| Command | What it does |
|---|---|
| `run` | Works the queue: builds approved tickets in order, refines new issues when nothing is approved, stops at the daily cap |
| `run --issue N` | Builds one ticket, start to finish |
| `refine` | Turns new issues into briefs with numbered acceptance criteria, without building anything |
| `status` | What is running, each ticket's state and why it stopped (`--all` includes finished ones) |
| `queue` | What is building now, what is next, and everything waiting for you: briefs, questions, stuck tickets, PRs |
| `report` | The latest run report |
| `digest` | Today's summary: merged, stuck, waiting for you (the tick also sends it to the chat once a day) |
| `limits` | Claude plan usage and pacing (only when a role runs on Claude) |
| `pause` / `resume` / `stop` | Start no new tickets / carry on / finish the current ticket, then stop |

### Answer the factory

| Command | What it does |
|---|---|
| `approve N` | Approves the brief for issue N, so it joins the build queue |
| `changes N` | Sends the brief back to the Refiner with your notes (text on stdin) |
| `answer N` | Answers the Refiner's questions on issue N (text on stdin; `ok` accepts every proposal) |
| `unstack N` | Puts a stuck ticket back in the queue, with your hint as a comment (text on stdin) |
| `revert N` | Reverts the merged PR of issue N and reopens it |
| `prep N` | Dry run of a ticket's setup (worktree, install, environment) without an agent session |
| `ask --thread KEY --file F` | Runs the chat agent on your message (the chat bot calls this; see below) |
| `mergepr N` | Squash-merges PR N, only when every check on it is green |
| `pick KIND` | Lists tickets for the chat's pickers (`approve`, `answer`, `unstack`, `merge`, `run`, `revert`) |

### Plan new work

| Command | What it does |
|---|---|
| `plan "idea" [--kind app\|feature\|bug]` | Turns an idea into a roadmap and GitHub issues. Asks its questions (repo, boilerplate, research, business model, pricing) and creates nothing until you approve the plan. See [docs/plan.md](docs/plan.md) |
| `plan answer ID GATE VALUE` / `next ID` / `show ID` / `list` / `cancel ID` | Answer a question, resume, look at, list or drop a plan |

### From Slack or Telegram

The chat bot answers you only, in your project's channel. It is built for tapping: send `menu` (on Slack also
`/<bot-name>`, on Telegram the ☰ Menu key under the text box) and everything is a button, including pickers that
list the tickets to approve, run, retry, merge or revert. Every answer and alert carries the next buttons, and revert
and stop ask before they act. Typing works too:

| You send | It does |
|---|---|
| `status`, `queue`, `agents`, `limits`, `report`, `digest` | Shows it |
| `run` / `run 12` | Starts a run (or one ticket) in the background |
| `refine` | Writes the next briefs |
| `approve 12`, `revert 12`, `unstack 12 <hint>` | Same as the commands above |
| `pause`, `resume`, `stop` | Same as the commands above (`stop` and `revert` ask first) |
| `menu` | The button menu (see [docs/chat.md](docs/chat.md#buttons)) |
| Approve / Needs changes buttons on a brief | Approves it, or asks you what to change |
| Accept all proposals / Answer myself buttons on questions | Accepts the Refiner's proposals, or waits for your reply |
| A reply to a brief, a questions message or a stuck alert | Sends your text as changes, answers or a hint |
| `plan <idea>` or the 🗺 Plan button | Plans a new app, feature or bug fix into issues; every question is a button |
| `merge 12` or the Merge PR button | Merges PR 12 once its checks are green |
| Anything else | Goes to the project's agent, with read and write access (below) |

**Talk to the agent.** Any other message starts a conversation with the project's agent, for example
"why is #12 stuck?" or "fix the failing lint on main". It answers in the same thread, and later messages in that
thread continue the same session. A question just gets an answer. If it changes code, it works on its own
`chat/<time>` branch, runs the gates and opens a PR with a Merge button; nothing is merged until you tap it. Name a
stuck ticket (`fix #12 ...`, or tap "Ask the agent to fix it" on the stuck alert) and it works on that ticket's
branch, then you tap Retry to let the factory carry on. See [docs/chat.md](docs/chat.md#talk-to-the-agent).

## A typical run

1. **You file an issue.** One line is enough: "Add CSV export to the report page".
2. **Refine.** When a run finds nothing approved to build (or you send `refine`), the Refiner reads your docs and the issue and rewrites it as a brief: goal, scope, risk, and acceptance criteria AC1, AC2, ... Questions it cannot answer come to your chat with a proposed answer for each; tap **Accept all proposals** or reply.
3. **Approve.** A brief that passes the checks is approved on its own (`AUTO_APPROVE=1`); otherwise it comes to your chat with **Approve** and **Needs changes** buttons. Approved issues get `ready-for-agent` and wait in issue-number order.
4. **Claim.** The factory takes the next ticket, labels it `agent:working`, creates a git worktree on branch `agent/N` and runs the install command there.
5. **Implement.** The Implementer (your chosen agent) builds it test-first, with a test named after each AC.
6. **Gates.** Outside the agent: no secrets, no switched-off tests, every AC covered by a test that fails without the change, only allowed packages, and the project's check and test commands. A failure goes to the Fixer, then the gates run again.
7. **Review.** A fresh session, optionally on another agent, reviews the diff against the brief. Blocking findings go to the Fixer and come back for a re-review.
8. **Pull request.** The factory writes the PR description (what changed, how each AC is proven, risk) and opens it; the issue gets `agent:pr-open`.
9. **Merge.** Green CI merges it. A PR that touches a risky path (`high-risk-globs.txt`) waits for you, with a note in the chat and the digest.
10. **Check main.** After the merge, the gates run on main. If main is red, the factory reverts the merge, reopens the issue and files a bug; the digest tells you. If main is still red after the revert, it pauses and alerts you at once.
11. **Next ticket.** The run goes on until the queue is empty or the daily cap is hit. In the evening the digest lists what merged, what is stuck and what waits for you.

If a ticket keeps failing, the Rescuer makes one deeper attempt. If that fails too, the issue gets `agent:stuck` and the reason comes to your chat. Reply with a hint, or send `unstack N`, and it goes back in the queue. Or fix it yourself from the chat: "fix #N: ..." puts the agent on that ticket's branch, then `unstack N`.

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
| `engine/standards/` | Short good-practice digests per language, the free slop lint, and the pinned upstream sources ([docs/standards.md](docs/standards.md)) |
| `pack/` | Docs and skills every project gets: `AGENTS.md`, standards, review guide, 11 skills |
| `examples/` | Stack presets `init` starts from |
| `.claude-plugin/` | Claude Code plugin and marketplace files for the skills |
| `docs/` | [install](docs/install.md), [agents](docs/agents.md), [chat](docs/chat.md), [chat setup](docs/chat-setup.md), [code quality standards](docs/standards.md), [docs pack](docs/docs-pack.md), [project profile](docs/project-profile.md) |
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
