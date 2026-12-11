# Example profile: Next.js + Supabase

A complete project profile for a Next.js app on pnpm, with a local Supabase stack, Vitest, Playwright and pgTAP.
The tests run the engine against it. See [docs/project-profile.md](../../docs/project-profile.md) for the contract.

| Folder | What it holds |
|---|---|
| `project/` | `project.env`, `hooks.sh`, `gates.sh`, `ac.sh` (set `FACTORY_PROJECT` to it) |
| `config/` | allowlist, high-risk paths, review checklist, `factory.env.example` (set `FACTORY_CONFIG` to it) |
| `hooks/claude/` | optional Claude Code hooks: a command guard and a stop check |
| `github/ci.yml` | CI that runs the same gates as the factory |
