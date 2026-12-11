import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gitEnv, type Ctx } from "./harness";

export const GATES = resolve("engine/gates.sh");
export const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();

// Fake pnpm and supabase: they log every call to $LOG. STACK=down makes `supabase status` fail; HANG, FAIL_ON and FAIL_ONCE
// are call prefixes (e.g. "db reset", "check", "exec playwright"): that call sleeps, fails, or fails only the first time.
// FAIL_IF_FILE names a file: every pnpm call fails while it exists in the working directory (a merge that breaks main).
const FAKE_PNPM = `#!/usr/bin/env bash
echo "pnpm $*" >>"$LOG"
[ "$1" = install ] && exit 0
if [ -n "\${FAIL_IF_FILE:-}" ] && [ -f "$FAIL_IF_FILE" ]; then echo "src/x.ts(1,1): error TS2322: bad"; exit 1; fi
if [ -n "\${FAIL_ONCE:-}" ] && [[ "$*" == "$FAIL_ONCE"* ]] && [ ! -f "$LOG.once" ]; then touch "$LOG.once"; echo boom; exit 1; fi
if [ -n "\${FAIL_ON:-}" ] && [[ "$*" == "$FAIL_ON"* ]]; then echo "\${FAIL_MSG:-}"; exit 1; fi
if [ -n "\${HANG:-}" ] && [[ "$*" == "$HANG"* ]]; then sleep 30; fi
exit 0
`;
const FAKE_SUPABASE = `#!/usr/bin/env bash
echo "supabase $*" >>"$LOG"
if [ -n "\${FAIL_ON:-}" ] && [[ "$*" == "$FAIL_ON"* ]]; then echo "supabase: failed"; exit 1; fi
[ "$1" = status ] && { [ "\${STACK:-}" = down ] && exit 1; echo 'API_URL="http://127.0.0.1:1"'; exit 0; }
if [ -n "\${HANG:-}" ] && [[ "$*" == "$HANG"* ]]; then sleep 30; fi
exit 0
`;

export function bins(c: Ctx) {
  writeFileSync(join(c.dir, "bin", "pnpm"), FAKE_PNPM, { mode: 0o755 });
  writeFileSync(join(c.dir, "bin", "supabase"), FAKE_SUPABASE, { mode: 0o755 });
}

export const put = (dir: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
};

/** A repo whose `base` tag holds `before`; the working tree then gets `after` (commit) and the tip is committed. */
export function repo(
  c: Ctx,
  before: Record<string, string>,
  after: Record<string, string>,
  removed: string[] = [],
) {
  const wt = join(c.dir, "r");
  mkdirSync(wt, { recursive: true });
  git(wt, "init", "-q", "-b", "main");
  put(wt, { "package.json": '{"dependencies":{"zod":"1"}}', ...before });
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "base");
  git(wt, "tag", "base");
  git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
  put(wt, after);
  for (const f of removed) git(wt, "rm", "-q", f);
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "work");
  return wt;
}

// the suite itself may run inside gates.sh (REQUIRE_STACK=1) or CI: none of that may leak into the script under test
export const clean = { REQUIRE_STACK: "", GATES_E2E: "", CI: "", STACK_READY_FILE: "" };

export function gates(c: Ctx, wt: string, env: Record<string, string> = {}, base = "base") {
  const log = join(c.dir, "calls");
  const r = spawnSync("bash", [GATES, base], {
    cwd: wt,
    encoding: "utf8",
    env: {
      ...gitEnv,
      PATH: `${join(c.dir, "bin")}:${process.env.PATH ?? ""}`,
      LOG: log,
      ...clean,
      ...env,
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { out: r.stdout + r.stderr, code: r.status, calls };
}
