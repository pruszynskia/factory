import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calls, fixture, sh, ticket, type Ctx } from "./harness";
import { bins, clean, git, put } from "./gates-harness";

export const N = 7;
export const PR = "60";

/**
 * A bare origin, the main checkout (c.root) and ticket #7's worktree on branch agent/7, pushed, with PR #60.
 * The fake gh says every check passed and accepts every merge; the fake pnpm and supabase log to c.dir/calls.
 */
export function mergeRepo(
  c: Ctx,
  fields: Record<string, string> = {},
  files: Record<string, string> = { "src/a.ts": "x" },
) {
  git(c.dir, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(c.dir, "clone", "-q", "origin.git", "root");
  git(c.root, "checkout", "-q", "-b", "main");
  put(c.root, {
    "a.txt": "a",
    ".github/workflows/ci.yml": "name: CI",
    ".gitignore": ".factory/\n",
  });
  git(c.root, "add", ".");
  git(c.root, "commit", "-q", "-m", "base");
  git(c.root, "push", "-q", "-u", "origin", "main");
  // origin records every ref update, so a test can tell what was pushed even after the branch is deleted
  writeFileSync(
    join(c.dir, "origin.git", "hooks", "update"),
    `#!/bin/sh\necho "$1 $3" >>"${c.dir}/pushes"\n`,
    { mode: 0o755 },
  );
  const wt = c.wt(N);
  git(c.root, "worktree", "add", "-q", "-B", "agent/7", wt, "origin/main");
  put(wt, files);
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "work");
  git(wt, "push", "-q", "-u", "origin", "agent/7");
  bins(c);
  ticket(c, N, { status: "active", risk: "high", pr: PR, ...fields });
  return wt;
}

/** A commit on main that the ticket branch does not have yet. */
export function moveMain(c: Ctx, files: Record<string, string> = { "other.txt": "o" }) {
  put(c.root, files);
  git(c.root, "add", ".");
  git(c.root, "commit", "-q", "-m", "main moved");
  git(c.root, "push", "-q", "origin", "main");
}

/** What GitHub does on a squash merge: one commit on main with the PR's files. Tells the fake gh its sha. */
export function squashMerge(c: Ctx, files: Record<string, string>) {
  put(c.root, files);
  git(c.root, "add", ".");
  git(c.root, "commit", "-q", "-m", "feature (#60)");
  git(c.root, "push", "-q", "origin", "main");
  const oid = git(c.root, "rev-parse", "HEAD");
  fixture(c, `prview-${PR}`, { mergeCommit: { oid } });
  return oid;
}

const stubs = (c: Ctx) => `D="${c.dir}"
ensure_docker(){ return 0; }
verify_main(){ echo verify >>"$D/log"; return \${VERIFY_RC:-0}; }
`;
const env = (c: Ctx, more: Record<string, string>) => ({
  HOME: c.dir,
  LOG: join(c.dir, "calls"),
  CI_POLL: "0",
  ...clean,
  ...more,
});

/** stage_merge with verify_main stubbed. */
export const merge = (
  c: Ctx,
  more: Record<string, string> = {},
  body = "stage_merge 7; echo rc=$?",
) => sh(c, `${stubs(c)}\n${body}`, env(c, more));
/** The real verify_main (gates.sh with the fake pnpm). */
export const verify = (c: Ctx, more: Record<string, string> = {}) =>
  sh(c, "verify_main 7; echo rc=$?", env(c, more));

export const ghCalls = (c: Ctx, start: string) => calls(c).filter((l) => l.startsWith(start));
export const tools = (c: Ctx) =>
  existsSync(join(c.dir, "calls")) ? readFileSync(join(c.dir, "calls"), "utf8") : "";
export const notified = (c: Ctx) =>
  existsSync(join(c.dir, "notified")) ? readFileSync(join(c.dir, "notified"), "utf8") : "";
export const pushes = (c: Ctx) =>
  existsSync(join(c.dir, "pushes")) ? readFileSync(join(c.dir, "pushes"), "utf8") : "";
export const paused = (c: Ctx) => existsSync(join(c.root, ".factory", "PAUSE"));
export const mainTip = (c: Ctx) => {
  git(c.root, "fetch", "-q", "origin");
  return git(c.root, "log", "-1", "--format=%H %s", "origin/main");
};
/** Makes origin refuse every push from now on. */
export const refusePushes = (c: Ctx) => {
  writeFileSync(join(c.dir, "origin.git", "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", {
    mode: 0o755,
  });
};
export const digestEvents = (c: Ctx) =>
  existsSync(join(c.root, ".factory", "digest-events.jsonl"))
    ? readFileSync(join(c.root, ".factory", "digest-events.jsonl"), "utf8")
    : "";
