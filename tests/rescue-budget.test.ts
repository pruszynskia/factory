import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, sh, ticket, ticketField, type Ctx } from "./harness";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });

/** A worktree for ticket n whose origin/main is its first commit. */
function worktree(c: Ctx, n: number) {
  const wt = c.wt(n);
  mkdirSync(wt, { recursive: true });
  git(wt, "init", "-q", "-b", "main");
  writeFileSync(join(wt, "a.txt"), "a");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "base");
  git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(wt, "checkout", "-q", "-b", `agent/${String(n)}`);
  writeFileSync(join(wt, "b.txt"), "b");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "work");
  return wt;
}

/** The Rescuer session is stubbed: it logs how it was called, optionally commits, and writes the verdict the test chose. */
const stub = (c: Ctx, verdict: unknown, opts: { commit?: boolean; raw?: string } = {}) => {
  if (verdict !== undefined) writeFileSync(join(c.dir, "verdict.json"), JSON.stringify(verdict));
  if (opts.raw !== undefined) writeFileSync(join(c.dir, "verdict.json"), opts.raw);
  return `quota_gate(){ return 0; }
run_claude(){
  echo "$3|$4|$FACTORY_EFFORT|\${FACTORY_STOP_CHECKS:-unset}|$5" >>"${c.dir}/runs"
  LAST_OUT="${c.dir}/out.json"; echo '{"is_error":false,"total_cost_usd":0}' >"$LAST_OUT"
  ${opts.commit ? `echo fix >"$1/fix.txt"; git -C "$1" add fix.txt; git -C "$1" commit -q -m fix` : ":"}
  [ -f "${c.dir}/verdict.json" ] && cp "${c.dir}/verdict.json" "$1/.rescue.json"
  return 0
}`;
};
const runs = (c: Ctx): string[] => {
  const f = join(c.dir, "runs");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
};
const active = (c: Ctx, n: number, extra: Record<string, string> = {}) => {
  ticket(c, n, { status: "active", retried: "1", reason: "boom", ...extra });
  return worktree(c, n);
};

describe("Rescuer: budget per stage", () => {
  it("allows a new stage, refuses the same stage twice, caps at two", () => {
    const c = setup();
    const ask = (rescued: string, st: string) => {
      ticket(c, 5, { rescued });
      return sh(c, `rescue_budget 5 ${st} && echo yes || echo no`).out.trim();
    };
    expect(ask("", "checks")).toBe("yes");
    expect(ask("implement", "checks")).toBe("yes");
    expect(ask("checks", "checks")).toBe("no");
    expect(ask("implement checks", "review")).toBe("no");
    expect(ask("1", "checks")).toBe("yes");
  });
  it("rescues a second, different stage and records both", () => {
    const c = setup();
    active(c, 5, { rescued: "implement" });
    const r = sh(
      c,
      `${stub(c, { verdict: "fixed", diagnosis: "d" }, { commit: true })}\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=0");
    expect(ticketField(c, 5, "rescued")).toBe("implement checks");
  });
  it("does not rescue the same stage twice", () => {
    const c = setup();
    active(c, 5, { rescued: "checks" });
    const r = sh(
      c,
      `${stub(c, { verdict: "human", diagnosis: "d" })}\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=99");
    expect(runs(c)).toEqual([]);
  });
});
