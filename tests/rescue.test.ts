import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, gitEnv, setup, sh, ticket, ticketField, type Ctx } from "./harness";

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

describe("Rescuer: verdicts", () => {
  it("fixed: reruns checks and review, keeps the PR, uses Opus high with the stop hook on", () => {
    const c = setup();
    const wt = active(c, 5, {
      done_checks: "1",
      done_review: "1",
      done_pr: "1",
      pr: "12",
      status: "active",
    });
    writeFileSync(join(wt, ".factory-blocked.md"), "x");
    const r = sh(
      c,
      `${stub(c, { verdict: "fixed", diagnosis: "lint rule" }, { commit: true })}\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=0");
    expect(ticketField(c, 5, "done_checks")).toBe("");
    expect(ticketField(c, 5, "done_review")).toBe("");
    expect(ticketField(c, 5, "done_pr")).toBe("");
    expect(ticketField(c, 5, "pr")).toBe("12");
    expect(ticketField(c, 5, "rescued")).toBe("checks");
    expect(existsSync(join(wt, ".factory-blocked.md"))).toBe(false);
    expect(runs(c)).toEqual([
      expect.stringMatching(/^opus\|2700\|high\|1\|.*Edit\(\.rescue\.json\)/) as unknown,
    ]);
    expect(runs(c)[0]).toContain("Bash(gh pr checks *)");
  });
  it("fixed at the implement stage also clears done_implement", () => {
    const c = setup();
    active(c, 5, { done_implement: "1" });
    sh(
      c,
      `${stub(c, { verdict: "fixed", diagnosis: "d" }, { commit: true })}\nrescue 5 implement 33`,
    );
    expect(ticketField(c, 5, "done_implement")).toBe("");
  });
});

describe("Rescuer: blocker and no-op fix", () => {
  it("fixed without new commits becomes human: stuck with the diagnosis", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "fixed", diagnosis: "looks fine" })}\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=30");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(ticketField(c, 5, "reason")).toContain(
      "rescue: rescue said fixed but made no new commits",
    );
  });
  it("blocker: files the blocker issue, links it, parks the ticket and returns 45", () => {
    const c = setup();
    active(c, 5, { done_claim: "1" });
    fixture(c, "list-", []);
    fixture(c, "view-5", {
      body: "Original brief",
      labels: [{ name: "milestone-1" }, { name: "ready-for-agent" }],
    });
    const r = sh(
      c,
      `${stub(c, { verdict: "blocker", diagnosis: "needs the pack table", blocker: { title: "Pack table", body: "Add it" } })}\nrescue 5 review 61; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=45");
    expect(ticketField(c, 5, "status")).toBe("parked");
    expect(ticketField(c, 5, "done_claim")).toBe("");
    const all = calls(c);
    expect(all.some((l) => l.startsWith("issue create"))).toBe(true);
    expect(all.some((l) => l.endsWith("--label needs-triage,milestone-1"))).toBe(true);
    expect(all.some((l) => l.startsWith("issue edit 5") && l.includes("--body-file"))).toBe(true);
    const edit = all.find((l) => l.includes("--add-label ready-for-agent")) ?? "";
    expect(edit).toContain("--remove-label agent:working");
    expect(edit).toContain("--remove-label agent:stuck");
    expect(readFileSync(join(c.root, ".factory", "issues", "5.body.md"), "utf8")).toContain(
      "Original brief\n\n## Blocked by\n#901",
    );
    expect(all.some((l) => l.startsWith("issue comment 5") && l.includes("parked"))).toBe(true);
    expect(readFileSync(join(c.root, ".factory", "digest-events.jsonl"), "utf8")).toContain(
      "#5 parked behind",
    );
  });
});

describe("Rescuer: other verdicts", () => {
  it("blocker without a title is treated as human", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "blocker", diagnosis: "d" })}\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=30");
    expect(ticketField(c, 5, "status")).toBe("stuck");
  });
  it("human: comments the diagnosis and marks the ticket stuck", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "human", diagnosis: "AC3 contradicts rule 2" })}\nrescue 5 review 60; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=30");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(ticketField(c, 5, "reason")).toBe("rescue: AC3 contradicts rule 2");
    expect(
      calls(c).some((l) => l.startsWith("issue comment 5") && l.includes("AC3 contradicts rule 2")),
    ).toBe(true);
  });
  it("missing .rescue.json is treated as human", () => {
    const c = setup();
    active(c, 5);
    expect(sh(c, `${stub(c, undefined)}\nrescue 5 checks 50; echo "rc=$?"`).out).toContain("rc=30");
    expect(ticketField(c, 5, "reason")).toContain(
      "rescue: the rescue session ended without a usable .rescue.json",
    );
  });
  it("invalid .rescue.json is treated as human", () => {
    const d = setup();
    active(d, 5);
    expect(
      sh(d, `${stub(d, undefined, { raw: "not json" })}\nrescue 5 checks 50; echo "rc=$?"`).out,
    ).toContain("rc=30");
    expect(ticketField(d, 5, "status")).toBe("stuck");
  });
  it("environment: stuck and the factory is paused", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "environment", diagnosis: "docker is down" })}\nrescue 5 checks 51; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=30");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(true);
  });
});

describe("Rescuer: eligibility", () => {
  it.each([
    ["claim", 1],
    ["implement", 35],
    ["checks", 52],
    ["review", 63],
    ["pr", 72],
    ["merge", 84],
  ])("does not rescue %s code %i", (st, code) => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "human", diagnosis: "d" })}\nrescue 5 ${st} ${String(code)}; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=99");
    expect(runs(c)).toEqual([]);
    expect(ticketField(c, 5, "rescued")).toBe("");
  });
  it.each([
    ["implement", 31],
    ["implement", 34],
    ["checks", 51],
    ["review", 62],
    ["pr", 70],
    ["merge", 80],
    ["merge", 83],
  ])("rescues %s code %i", (st, code) => {
    const c = setup();
    active(c, 5);
    sh(c, `${stub(c, { verdict: "human", diagnosis: "d" })}\nrescue 5 ${st} ${String(code)}`);
    expect(runs(c)).toHaveLength(1);
  });
  it("RESCUE=0 turns it off", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "human", diagnosis: "d" })}\nrescue 5 checks 50; echo "rc=$?"`,
      { RESCUE: "0" },
    );
    expect(r.out).toContain("rc=99");
    expect(runs(c)).toEqual([]);
  });
  it("pauses without using up the rescue when the quota gate says no", () => {
    const c = setup();
    active(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "human", diagnosis: "d" })}\nquota_gate(){ return 1; }\nrescue 5 checks 50; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=20");
    expect(ticketField(c, 5, "rescued")).toBe("");
    expect(runs(c)).toEqual([]);
  });
});

describe("Rescuer in do_ticket", () => {
  const stages = (c: Ctx, failing: string, passAfter: number) =>
    `stage_claim(){ return 0; }; stage_implement(){ return 0; }; stage_review(){ return 0; }; stage_pr(){ return 0; }; stage_merge(){ return 0; }
stage_checks(){ local k; k=$(cat "${c.dir}/checks" 2>/dev/null || echo 0); echo $((k+1)) >"${c.dir}/checks"; [ $k -lt ${String(passAfter)} ] && { tset "$1" reason boom; return ${failing}; }; return 0; }`;
  it("runs once per ticket: a second failure goes straight to stuck", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    worktree(c, 5);
    const body = `${stub(c, { verdict: "human", diagnosis: "d" })}\n${stages(c, "50", 99)}`;
    expect(sh(c, `${body}\ndo_ticket 5; echo "rc=$?"`).out).toContain("rc=30");
    expect(runs(c)).toHaveLength(1);
    expect(ticketField(c, 5, "rescued")).toBe("checks");
    sh(c, `${body}\ntset 5 status active\ndo_ticket 5`);
    expect(runs(c)).toHaveLength(1);
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(ticketField(c, 5, "reason")).toContain("stage checks failed (code 50)");
  });
  it("a fixed verdict reruns the pipeline from the cleared stage and finishes", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    worktree(c, 5);
    const r = sh(
      c,
      `${stub(c, { verdict: "fixed", diagnosis: "d" }, { commit: true })}\n${stages(c, "50", 2)}\ndo_ticket 5; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=0");
    expect(runs(c)).toHaveLength(1);
    expect(ticketField(c, 5, "done_merge")).toBe("1");
    expect(ticketField(c, 5, "done_checks")).toBe("1");
  });
  it("a blocker verdict ends do_ticket with 45 and leaves the ticket parked", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    worktree(c, 5);
    fixture(c, "list-", []);
    fixture(c, "view-5", { body: "b", labels: [] });
    const r = sh(
      c,
      `${stub(c, { verdict: "blocker", diagnosis: "d", blocker: { title: "T", body: "B" } })}\n${stages(c, "50", 99)}\ndo_ticket 5; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=45");
    expect(ticketField(c, 5, "status")).toBe("parked");
  });
  it("unstack clears rescued so a later failure can be rescued again", () => {
    const c = setup();
    ticket(c, 5, { status: "stuck", rescued: "1" });
    sh(c, "unstack 5");
    expect(ticketField(c, 5, "rescued")).toBe("");
  });
});
