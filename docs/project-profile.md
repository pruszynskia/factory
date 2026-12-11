# Project profile

The factory is split in two:

- **Engine** (`engine/`, the same for every project): `factory.sh`, `modules/`, `gates.sh`, `checks.sh`, `lib.sh`, `ac-coverage.sh`, `quota.py`, `agentout.py`, `agents/`, `chat/`.
- **Project profile**: everything about the project the factory works on. The engine finds it through two folders:
  - `FACTORY_PROJECT`: `project.env`, `hooks.sh`, `gates.sh`, `ac.sh`
  - `FACTORY_CONFIG`: `factory.env`, `allowed-packages.txt`, `high-risk-globs.txt`, `review-checklist.md`, `playwright-mcp.json`

  Both default to `project/` and `config/` next to the engine. `examples/nextjs-supabase/` is a complete profile for a
  Next.js app on pnpm with a local Supabase stack, Vitest, Playwright and pgTAP.

To use the factory on another project, keep the engine and write a profile for it.

## Files

| File | What it gives the engine |
|---|---|
| `project.env` | Settings: project name (Keychain item names), repo, labels a split issue inherits, install command, env files, migrations folder and release command, guardrail paths, allow and deny lists for agents, secret patterns, test-file patterns, and the project words used in role prompts |
| `hooks.sh` | Functions the engine calls (list below) |
| `gates.sh` | The project's own gates, run by the engine's `gates.sh` after the checks every project gets (no secrets, no switched-off tests) |
| `ac.sh` | Which changed files can hold acceptance-criteria tests, how to read an AC id from a test title, and which browser spec a UI ticket needs |

## Hooks the engine calls (`hooks.sh`)

| Function | Called when | Must |
|---|---|---|
| `proj_path` | start of every factory command | put the project toolchain on `PATH` (launchd starts with a bare one) |
| `proj_tools_ok` | preflight, before any Claude call | return 1 with a `log` line if the toolchain is broken |
| `proj_ready` | preflight | return 1 if the repo lacks what the gates run |
| `proj_warnings` | end of preflight | log problems that only degrade a run |
| `proj_install <dir>` | new worktree, verify main, rebuilt worktree | install dependencies in that checkout |
| `proj_uses_docker` | before stack work | 0 when the project needs Docker and a local stack |
| `proj_stack_up` / `proj_stack_ok` / `proj_stack_restart` | `ensure_docker`, `health_ok`, `heal_env` | start, check, restart the local stack |
| `proj_sync <wt>` | before every session (`prep_ticket`) | make local services match the worktree: 0 = they do, 2 = changed them, 1 = failed (set `DB_ERR`; `DB_KIND=dup` when only this ticket is affected) |
| `proj_dev_server <wt> <port>` | UI tickets | run the app's dev server in the foreground (`exec`) |
| `proj_destructive <wt>` | merge stage, with `HOLD_DESTRUCTIVE_SQL=1` | 0 when the branch destroys data (the PR then waits for the owner) |
| `proj_audit_input` | drift audit | print the product's feature list and screen index as markdown |

The engine's helpers are available inside hooks: `log`, `digest_note`, `with_timeout`, `ensure_docker`, and `$ROOT`, `$STATE`.
