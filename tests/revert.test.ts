import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, setup, sh, ticketField } from "./harness";
import { git } from "./gates-harness";
import {
  digestEvents,
  mainTip,
  mergeRepo,
  notified,
  paused,
  refusePushes,
  squashMerge,
  verify,
} from "./merge-harness";
import { item, reviewTicket, run, verdict } from "./review-harness";

// The fake pnpm fails while bad.txt exists: the merge that adds it breaks main, the revert that removes it heals main.
const BAD = { "bad.txt": "x" };
const red = { FAIL_IF_FILE: "bad.txt" };

describe("the revert after a red main", () => {
  it("AC4: the known merge commit is reverted, the ticket forgets its PR, main is verified again and stays unpaused", () => {
    const c = setup();
    mergeRepo(c, { done_pr: "1" });
    const oid = squashMerge(c, BAD);
    expect(verify(c, red).out).toContain("rc=1");
    expect(mainTip(c)).toContain('Revert "feature (#60)"');
    expect(git(c.root, "show", "-s", "--format=%b", "origin/main")).toContain(oid);
    expect(ticketField(c, 7, "pr")).toBe("");
    expect(ticketField(c, 7, "done_pr")).toBe("");
    expect(calls(c).some((l) => l.startsWith("issue reopen 7"))).toBe(true);
    expect(calls(c).some((l) => l.startsWith("issue create"))).toBe(true);
    expect(paused(c)).toBe(false);
    expect(digestEvents(c)).toContain("main is green again");
    expect(notified(c)).toBe("");
  });
  it("AC4: with no merge commit known nothing is reverted: pause and ping", () => {
    const c = setup();
    mergeRepo(c);
    squashMerge(c, BAD);
    fixture(c, "prview-60", { mergeCommit: null });
    const tip = mainTip(c);
    expect(verify(c, red).out).toContain("rc=1");
    expect(mainTip(c)).toBe(tip);
    expect(paused(c)).toBe(true);
    expect(notified(c)).toContain("its merge commit could not be found, so nothing was reverted");
  });
  it("AC4: a merge commit that is not on main is not trusted", () => {
    const c = setup();
    const wt = mergeRepo(c);
    squashMerge(c, BAD);
    fixture(c, "prview-60", { mergeCommit: { oid: git(wt, "rev-parse", "HEAD") } });
    const tip = mainTip(c);
    verify(c, red);
    expect(mainTip(c)).toBe(tip);
    expect(paused(c)).toBe(true);
    expect(notified(c)).toContain("its merge commit could not be found");
  });
});

describe("when the revert cannot heal main", () => {
  it("AC4: a refused revert push is noticed: pause, ping, and the ticket keeps its PR", () => {
    const c = setup();
    mergeRepo(c);
    squashMerge(c, BAD);
    refusePushes(c);
    expect(verify(c, red).out).toContain("rc=1");
    expect(mainTip(c)).toContain("feature (#60)");
    expect(paused(c)).toBe(true);
    expect(notified(c)).toContain("the automatic revert failed");
    expect(ticketField(c, 7, "pr")).toBe("60");
  });
  it("AC4: when main is still red after the revert the factory pauses", () => {
    const c = setup();
    mergeRepo(c);
    squashMerge(c, BAD);
    expect(
      verify(c, { FAIL_ON: "check", FAIL_MSG: "src/x.ts(1,1): error TS1: bad" }).out,
    ).toContain("rc=1");
    expect(mainTip(c)).toContain("Revert");
    expect(paused(c)).toBe(true);
    expect(notified(c)).toContain("main is still not green");
  });
  it("AC4: a green main is left alone", () => {
    const c = setup();
    mergeRepo(c);
    squashMerge(c, { "good.txt": "x" });
    expect(verify(c, red).out).toContain("rc=0");
    expect(mainTip(c)).toContain("feature (#60)");
    expect(paused(c)).toBe(false);
  });
});

describe("circuit breaker", () => {
  const seed = (c: ReturnType<typeof setup>, agesInDays: number[]) => {
    mkdirSync(join(c.root, ".factory"), { recursive: true });
    const now = Math.floor(Date.now() / 1000);
    const lines = agesInDays.map((d) => `${String(now - d * 86_400)} 1`).join("\n");
    writeFileSync(join(c.root, ".factory", "reverts.log"), `${lines}\n`);
  };
  const flag = (c: ReturnType<typeof setup>) =>
    existsSync(join(c.root, ".factory", "AUTO_MERGE_HIGH_OFF"));
  const probe = "record_revert 7; merge_high_on && echo on || echo off";
  it("AC5: the third revert in 7 days turns AUTO_MERGE_HIGH off and pings the owner", () => {
    const c = setup();
    seed(c, [1, 3]);
    expect(sh(c, probe, { AUTO_MERGE_HIGH: "1" }).out).toContain("off");
    expect(flag(c)).toBe(true);
    expect(notified(c)).toContain("Auto-merge of risk:high PRs is now off");
  });
  it("AC5: reverts older than 7 days do not count", () => {
    const c = setup();
    seed(c, [8, 9, 30]);
    expect(sh(c, probe, { AUTO_MERGE_HIGH: "1" }).out).toContain("on");
    expect(flag(c)).toBe(false);
  });
  it("AC5: once tripped, a risk:high PR waits again even with AUTO_MERGE_HIGH=1", () => {
    const c = setup();
    mergeRepo(c);
    writeFileSync(join(c.root, ".factory", "AUTO_MERGE_HIGH_OFF"), "x");
    expect(sh(c, "stage_merge 7; echo rc=$?", { AUTO_MERGE_HIGH: "1" }).out).toContain("rc=40");
  });
});

describe("PR comments", () => {
  const posted = (c: ReturnType<typeof setup>) =>
    readFileSync(join(c.root, ".factory", "prc", "7.posted.md"), "utf8");
  it("AC7: each review round's findings are posted on the PR", () => {
    const c = setup();
    reviewTicket(c, { pr: "60" });
    verdict(c, 1, [item("sec", 4)], ["rename x"]);
    verdict(c, 2, []);
    run(c);
    const comments = calls(c).filter((l) => l.startsWith("pr comment 60"));
    expect(comments).toHaveLength(2);
    expect(readFileSync(join(c.root, ".factory", "logs", "factory.log"), "utf8")).toContain(
      "review: 1 blocking",
    );
    expect(posted(c)).toContain("**rereview** (after 1 fix round(s)): 0 blocking");
    expect(posted(c)).not.toContain("**review** (after 0 fix round(s))");
  });
  it("AC7: findings from before the PR exists are kept and posted with the gate summary once it does", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, [], ["rename x"]);
    run(c);
    expect(calls(c).some((l) => l.startsWith("pr comment"))).toBe(false);
    mkdirSync(join(c.root, ".factory", "logs"), { recursive: true });
    const checks =
      "== static checks (pnpm check)\nFLAKY: pnpm test failed once, passed on rerun\nALL CHECKS PASSED\n";
    writeFileSync(join(c.root, ".factory", "logs", "checks-7-0.log"), checks);
    sh(c, "tset 7 pr 60; pr_gates 7; pr_flush 7");
    expect(calls(c).filter((l) => l.startsWith("pr comment 60"))).toHaveLength(1);
    expect(posted(c)).toContain("**review** (after 0 fix round(s)): 0 blocking");
    expect(posted(c)).toContain("- note: rename x");
    expect(posted(c)).toContain(
      "ALL CHECKS PASSED\n- static checks (pnpm check)\n  - FLAKY: pnpm test failed once",
    );
  });
});
