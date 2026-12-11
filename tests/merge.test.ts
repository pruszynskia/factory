import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, sh, ticket, ticketField } from "./harness";
import { git } from "./gates-harness";
import { digestEvents, ghCalls, merge, mergeRepo, moveMain, pushes, tools } from "./merge-harness";

const M = "supabase/migrations/20260101000000_a.sql";

describe("risk:high goes down the normal merge path", () => {
  it("AC1: with AUTO_MERGE_HIGH=0 a risk:high PR waits for the owner and is labelled for review", () => {
    const c = setup();
    mergeRepo(c);
    expect(merge(c, { AUTO_MERGE_HIGH: "0" }).out).toContain("rc=40");
    expect(ticketField(c, 7, "status")).toBe("waiting");
    expect(ghCalls(c, "pr merge")).toHaveLength(0);
    expect(ghCalls(c, "pr edit 60").join()).toContain("needs-human-review");
  });
  it("AC1: with AUTO_MERGE_HIGH=1 it is merged, verified and closed like any other", () => {
    const c = setup();
    mergeRepo(c);
    expect(merge(c, { AUTO_MERGE_HIGH: "1" }).out).toContain("rc=0");
    expect(ghCalls(c, "pr merge 60")).toHaveLength(1);
    expect(ticketField(c, 7, "status")).toBe("done");
    expect(digestEvents(c)).toContain('"kind":"merged"');
  });
  it("AC1: a normal-risk PR never needed the switch", () => {
    const c = setup();
    mergeRepo(c, { risk: "normal" });
    expect(merge(c, { AUTO_MERGE_HIGH: "0" }).out).toContain("rc=0");
  });
});

describe("the branch is refreshed before the merge", () => {
  it("AC2: when main moved, the branch is rebased, the checks rerun and the new head is pushed", () => {
    const c = setup();
    const wt = mergeRepo(c);
    const before = git(wt, "rev-parse", "HEAD");
    moveMain(c);
    const r = merge(
      c,
      { AUTO_MERGE_HIGH: "1" },
      'stage_merge 7; echo rc=$?; git -C "$(wt_of 7)" rev-parse HEAD 2>/dev/null',
    );
    expect(r.out).toContain("rc=0");
    expect(tools(c)).toContain("pnpm check");
    git(c.root, "fetch", "-q", "origin");
    const merged = ghCalls(c, "pr merge 60")[0] ?? "";
    const sha = /--match-head-commit ([0-9a-f]{40})/.exec(merged)?.[1] ?? "";
    expect(sha).not.toBe(before);
    expect(pushes(c)).toContain(`refs/heads/agent/7 ${sha}`);
    expect(git(c.root, "merge-base", "--is-ancestor", "origin/main", sha)).toBe("");
  });
  it("AC2: a current branch is merged without rerunning the checks", () => {
    const c = setup();
    mergeRepo(c);
    expect(merge(c, { AUTO_MERGE_HIGH: "1" }).out).toContain("rc=0");
    expect(tools(c)).not.toContain("pnpm check");
  });
  it("AC2: checks that fail after the rebase stop the merge with code 82 and no fixer", () => {
    const c = setup();
    mergeRepo(c);
    moveMain(c);
    const r = merge(c, { AUTO_MERGE_HIGH: "1", FAIL_ON: "check" });
    expect(r.out).toContain("rc=82");
    expect(ghCalls(c, "pr merge")).toHaveLength(0);
    expect(ticketField(c, 7, "reason")).toContain("checks fail after the rebase onto main");
  });
  it("AC2: a conflict with main is code 82", () => {
    const c = setup();
    mergeRepo(c);
    moveMain(c, { "src/a.ts": "conflicting" });
    expect(merge(c, { AUTO_MERGE_HIGH: "1" }).out).toContain("rc=82");
    expect(ticketField(c, 7, "reason")).toContain("branch conflicts with origin/main");
  });
  it("AC3: the merge names the head commit the gates saw", () => {
    const c = setup();
    const wt = mergeRepo(c);
    const sha = git(wt, "rev-parse", "HEAD");
    merge(c, { AUTO_MERGE_HIGH: "1" });
    expect(ghCalls(c, "pr merge 60")[0]).toContain(`--squash --match-head-commit ${sha}`);
  });
});

describe("waiting risk:high PRs re-enter the merge", () => {
  const queue = (c: ReturnType<typeof setup>) => {
    ticket(c, 9, { status: "waiting", risk: "high", pr: "58" });
    ticket(c, 10, { status: "waiting", risk: "high", pr: "61" });
    ticket(c, 11, { status: "waiting", risk: "normal", pr: "57" });
    ticket(c, 12, { status: "stuck", risk: "high", pr: "56" });
    ticket(c, 13, { status: "waiting", risk: "high", pr: "55", hold: "sql" });
  };
  const body = (arg = "") =>
    `ensure_wt(){ return 0; }; do_ticket(){ echo "ticket $1 $(tget "$1" status) merge=$(tget "$1" done_merge)"; }\nrequeue_waiting ${arg}`;
  it("AC6: oldest PR first; normal-risk, stuck and SQL-held tickets are left alone", () => {
    const c = setup();
    queue(c);
    const out = sh(c, body(), { AUTO_MERGE_HIGH: "1", HOLD_DESTRUCTIVE_SQL: "1" }).out.trim();
    expect(out).toBe("ticket 9 active merge=\nticket 10 active merge=");
  });
  it("AC6: nothing moves while AUTO_MERGE_HIGH is off, and --issue limits it to one ticket", () => {
    const c = setup();
    queue(c);
    expect(sh(c, body(), { AUTO_MERGE_HIGH: "0" }).out.trim()).toBe("");
    expect(sh(c, body("9"), { AUTO_MERGE_HIGH: "1" }).out.trim()).toBe("ticket 9 active merge=");
  });
  it("AC6: a run requeues before it builds, and run --issue requeues only that ticket", () => {
    const stubs = `preflight(){ return 0; }; paused_now(){ return 1; }; sweep_waiting(){ :; }; close_done_parents(){ :; }
unstack_tickets(){ :; }; rescue_stuck(){ return 0; }; approve_ready(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }
quota_gate(){ return 0; }; next_ticket(){ :; }; refine_pending(){ REFINE_LAST=0; return 0; }; audit_due(){ return 1; }
ensure_wt(){ return 0; }; do_ticket(){ echo "ticket $1"; tset "$1" status done; }; mkdir -p "$STATE"`;
    const c = setup();
    queue(c);
    expect(sh(c, `${stubs}\ncmd_run --issue 10`, { AUTO_MERGE_HIGH: "1" }).out.trim()).toBe(
      "ticket 10",
    );
    // #13 (PR 55) was held for SQL, and the hold is off now: it goes first, as the oldest PR
    expect(sh(c, `${stubs}\ncmd_run`, { AUTO_MERGE_HIGH: "1" }).out.trim()).toBe(
      "ticket 13\nticket 9",
    );
  });
  it("AC6: a waiting PR whose worktree is gone gets it back from the pushed branch", () => {
    const c = setup();
    const wt = mergeRepo(c, { status: "waiting" });
    git(c.root, "worktree", "remove", "--force", wt);
    expect(sh(c, "ensure_wt 7; echo rc=$?", { HOME: c.dir }).out).toContain("rc=0");
    expect(existsSync(join(wt, "src", "a.ts"))).toBe(true);
  });
});

describe("destructive SQL can be held", () => {
  const held = (sql: string, hold: string) => {
    const c = setup();
    mergeRepo(c, {}, { [M]: sql });
    const out = merge(c, { AUTO_MERGE_HIGH: "1", HOLD_DESTRUCTIVE_SQL: hold }).out;
    return { c, out };
  };
  it("AC8: with HOLD_DESTRUCTIVE_SQL=1 a DROP, a TRUNCATE or RLS switched off holds the PR", () => {
    for (const sql of [
      "drop table public.x;",
      "TRUNCATE public.x;",
      "alter table public.x disable row level security;",
    ]) {
      const { c, out } = held(sql, "1");
      expect(out, sql).toContain("rc=40");
      expect(ticketField(c, 7, "hold")).toBe("sql");
      expect(ghCalls(c, "pr merge")).toHaveLength(0);
    }
  });
  it("AC8: the default (0) merges it, and harmless SQL is never held", () => {
    expect(held("drop table public.x;", "0").out).toContain("rc=0");
    expect(
      held("-- drop the old idea\ncreate table public.dropbox (workspace_id uuid);", "1").out,
    ).toContain("rc=0");
  });
});
