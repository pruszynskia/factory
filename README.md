# factory

Turns GitHub issues into reviewed, tested, merged pull requests, with any coding agent.

> Work in progress. The engine runs in production on a private project; this repo is being turned into a reusable package.
> A full README with install steps and diagrams comes with the first release.

## How it works

1. **Refine.** A one-line issue becomes a brief with numbered acceptance criteria (AC1, AC2, ...).
2. **Implement.** An agent works in its own git worktree and writes a test named after each AC.
3. **Gate.** The factory's own checks run outside the agent: no secrets, no switched-off tests, append-only migrations, an allowlist for new packages, and the project's checks and tests.
4. **Review.** A second, independent agent session reviews the diff against the ACs. Blocking findings go back to a fixer.
5. **Merge.** Green CI merges low-risk PRs; risky paths wait for a human. If main breaks after a merge, the factory reverts it.

Each role runs on the coding agent you choose: for example Claude Code implements and GitHub Copilot reviews.

## Install

```sh
cd your-repo
npx @pruszynskia/factory init      # pick the agent: Claude Code, Copilot CLI or OpenCode
npx @pruszynskia/factory doctor
npx @pruszynskia/factory run --issue 12
```

Details, flags and what each file is for: [docs/install.md](docs/install.md).

## Layout

| Path | What it is |
|---|---|
| `engine/` | The factory itself (bash and a little Python), the same for every project |
| `examples/` | Project profiles `init` starts from: `generic` (any stack) and `nextjs-supabase` (the one the tests run against) |
| `bin/`, `cli/` | The `npx` entry: `init`, `update`, `service`, and everything else forwarded to the engine |
| `.claude-plugin/` | Claude Code plugin and marketplace files for the skills |
| `engine/agents/` | One adapter per coding agent: Claude Code, GitHub Copilot CLI, OpenCode |
| `pack/` | Docs and skills every project gets: `AGENTS.md`, coding standards, review guide, 10 skills |
| `docs/docs-pack.md` | What the pack holds and which agent reads what |
| `docs/chat.md` | Slack and Telegram: setup, commands, safety |
| `docs/agents.md` | Choosing an agent per role, and what the runner gives every agent |
| `docs/project-profile.md` | The contract between the engine and a project |
| `tests/` | Vitest tests that drive the engine with fake `gh`, agents and tools |

## Development

Needs Node 24, bash, git, jq, perl, python3 and `uuidgen`.

```sh
npm ci
npm test
```

## License

MIT
