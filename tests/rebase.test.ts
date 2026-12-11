import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, sh, ticket, ticketField, type Ctx } from "./harness";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });

/** Ticket branch with one commit on top of base; origin/main then moves ahead (touching `mainFile`). */
function stale(c: Ctx, n: number, mainFile = "main.txt") {
  const wt = c.wt(n);
  mkdirSync(wt, { recursive: true });
  git(wt, "init", "-q", "-b", "main");
  writeFileSync(join(wt, "a.txt"), "a");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "base");
  git(wt, "checkout", "-q", "-b", `agent/${String(n)}`);
  writeFileSync(join(wt, "work.txt"), "work");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "work");
  git(wt, "checkout", "-q", "main");
  writeFileSync(join(wt, mainFile), "new on main");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "main moved");
  git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(wt, "checkout", "-q", `agent/${String(n)}`);
  return wt;
}

/** run_claude stub: logs the prompt, optionally writes .factory-blocked.md on the first call, commits. */
const stub = (c: Ctx, blockFirst = false, moveMain = false) => `quota_gate(){ return 0; }
run_claude(){
  local k=$(( $(cat "${c.dir}/k" 2>/dev/null || echo 0) + 1 )); echo $k >"${c.dir}/k"
  echo "$6" >"${c.dir}/prompt-$k"; ls "$1" >"${c.dir}/ls-$k"
  LAST_OUT="${c.dir}/out.json"; echo '{"is_error":false,"total_cost_usd":0}' >"$LAST_OUT"
  ${blockFirst ? `[ $k = 1 ] && { echo "main is stale" >"$1/.factory-blocked.md"; ${moveMain ? `git -C "$1" update-ref refs/remotes/origin/main "$(git -C "$1" commit-tree -m up -p origin/main 'origin/main^{tree}')";` : ""} return 0; }` : ":"}
  echo x >"$1/impl.txt"; git -C "$1" add impl.txt; git -C "$1" commit -q -m impl
  return 0
}`;
const prompts = (c: Ctx): string[] => {
  const out: string[] = [];
  for (let k = 1; existsSync(join(c.dir, `prompt-${String(k)}`)); k++)
    out.push(readFileSync(join(c.dir, `prompt-${String(k)}`), "utf8"));
  return out;
};

describe("stale base", () => {
  it("rebases the branch onto origin/main before the implement session runs", () => {
    const c = setup();
    ticket(c, 7, { status: "active", ui: "0" });
    const wt = stale(c, 7);
    const r = sh(c, `${stub(c)}\nstage_implement 7; echo rc=$?`);
    expect(r.out).toContain("rc=0");
    expect(readFileSync(join(c.dir, "ls-1"), "utf8")).toContain("main.txt");
    expect(git(wt, "rev-list", "--count", "HEAD..origin/main").trim()).toBe("0");
  });

  it("blocked on a base that moved mid-session: rebases and reruns once, no stuck", () => {
    const c = setup();
    ticket(c, 8, { status: "active", ui: "0" });
    // the branch is current at start, then main moves while the session runs
    const wt = stale(c, 8);
    git(wt, "rebase", "-q", "origin/main");
    const body = `${stub(c, true, true)}\nstage_implement 8; echo rc=$?`;
    const r = sh(c, body);
    expect(r.out).toContain("rc=0");
    expect(prompts(c)).toHaveLength(2);
    expect(prompts(c)[1]).toContain("rebased onto current origin/main");
    expect(existsSync(join(wt, ".factory-blocked.md"))).toBe(false);
  });

  it("a rebase conflict returns 34 with the files in the reason and runs no session", () => {
    const c = setup();
    ticket(c, 9, { status: "active", ui: "0" });
    const wt = stale(c, 9, "work.txt"); // main also adds work.txt: conflict
    const r = sh(c, `${stub(c)}\nstage_implement 9; echo rc=$?`);
    expect(r.out).toContain("rc=34");
    expect(ticketField(c, 9, "reason")).toContain("work.txt");
    expect(prompts(c)).toHaveLength(0);
    expect(existsSync(join(wt, ".git", "rebase-merge"))).toBe(false);
  });

  it("a current branch that is blocked keeps today's behaviour: 34, no rerun", () => {
    const c = setup();
    ticket(c, 10, { status: "active", ui: "0" });
    const wt = stale(c, 10);
    git(wt, "rebase", "-q", "origin/main");
    const r = sh(c, `${stub(c, true)}\nstage_implement 10; echo rc=$?`);
    expect(r.out).toContain("rc=34");
    expect(ticketField(c, 10, "reason")).toContain("blocked: main is stale");
    expect(prompts(c)).toHaveLength(1);
  });
});
