import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, ticketField } from "./harness";
import { git } from "./gates-harness";
import { count, item, log, read, reviewTicket, run, verdict } from "./review-harness";

const items = (k: number, kind = "ac") => Array.from({ length: k }, (_, i) => item(kind, i + 1));

describe("fix rounds", () => {
  it("AC4: 3 → 1 → 0 blocking passes after two fix rounds", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(3));
    verdict(c, 2, items(1));
    verdict(c, 3, [], ["tidy the name"]);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "fix")).toBe(2);
    expect(ticketField(c, 7, "review_notes")).toContain("tidy the name");
    expect(ticketField(c, 7, "review_round")).toBe("");
  });
  it("AC4: no second round when the first fix did not shrink the list (2 → 2): code 62", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(2));
    verdict(c, 2, items(2));
    expect(run(c).out).toContain("rc=62");
    expect(count(c, "fix")).toBe(1);
    expect(ticketField(c, 7, "reason")).toContain(
      "review not converging (2 blocking before the fix, 2 after)",
    );
  });
  it("AC4: still blocking after two rounds is code 62", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(3));
    verdict(c, 2, items(2));
    verdict(c, 3, items(1));
    expect(run(c).out).toContain("rc=62");
    expect(count(c, "fix")).toBe(2);
    expect(ticketField(c, 7, "reason")).toContain("review still blocking after 2 fix round(s)");
  });
});

describe("fix rounds survive a restart", () => {
  it("AC4: a failed review starts no new session on re-entry; unstack buys new rounds", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(1));
    verdict(c, 2, items(1));
    expect(run(c).out).toContain("rc=62");
    expect(run(c).out).toContain("rc=62");
    expect(count(c, "session")).toBe(2);
    verdict(c, 3, []);
    expect(run(c, "tset 7 status stuck; unstack 7; stage_review 7; echo rc=$?").out).toContain(
      "rc=0",
    );
    expect(count(c, "fix")).toBe(2);
  });
  it("AC4: a fixer interrupted by a pause runs again, and the round is counted once", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(1));
    expect(run(c, "run_fixer(){ return 20; }\nstage_review 7; echo rc=$?").out).toContain("rc=20");
    expect(ticketField(c, 7, "review_round")).toBe("1");
    verdict(c, 2, []);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "fix")).toBe(1);
  });
  it("AC4: a pause during the checks after a fix reruns the checks, not the fixer", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, items(1));
    expect(run(c, "stage_checks(){ return 20; }\nstage_review 7; echo rc=$?").out).toContain(
      "rc=20",
    );
    expect(count(c, "session")).toBe(1);
    verdict(c, 2, []);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "fix")).toBe(1);
    expect(count(c, "checks")).toBe(1);
    expect(count(c, "session")).toBe(2);
  });
});

describe("the re-review is a fresh, narrow session", () => {
  const twoRounds = (reply?: string) => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, [item("ac", 1), item("test", 2)]);
    verdict(c, 2, []);
    if (reply) writeFileSync(join(c.dir, "reply-1"), reply);
    expect(run(c).out).toContain("rc=0");
    return c;
  };
  it("AC3: a new session id, no resume, logged as stage rereview", () => {
    const c = twoRounds();
    const sessions = log(c).filter((l) => l.startsWith("session"));
    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toContain("resume=");
    expect(sessions[1]).not.toContain("resume=1");
    expect(sessions[0]?.split(" ")[1]).not.toBe(sessions[1]?.split(" ")[1]);
    const stages = readFileSync(join(c.root, ".factory", "runs.jsonl"), "utf8");
    expect(stages).toContain('"stage":"review"');
    expect(stages).toContain('"stage":"rereview"');
  });
  it("AC3: it gets the previous findings, the fix diff, the AC lines and the fixer's reply, not the whole branch", () => {
    const c = twoRounds("1. disputed: src/a.ts:1 already compares in cents");
    const p = read(c, "prompt-2");
    expect(p).toContain(`1. ${item("ac", 1)}`);
    expect(p).toContain(`2. ${item("test", 2)}`);
    expect(p).toContain("AC1: totals add up");
    expect(p).toContain("disputed: src/a.ts:1 already compares in cents");
    expect(p).toMatch(/git diff [0-9a-f]{40}\.\.HEAD/);
    expect(p).not.toContain("git diff origin/main...HEAD");
  });
  it("AC1: the prompt makes a new ac, test, sec, privacy or rule problem in the fix blocking", () => {
    const p = read(twoRounds(), "prompt-2");
    expect(p).toContain(
      "any NEW problem it introduces of kind ac, test, sec, privacy or rule is blocking",
    );
    expect(p).not.toContain("Anything else you notice is a note");
  });
  it("AC1: a privacy problem the fixer introduced keeps the ticket blocked", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, [item("privacy", 9)]);
    expect(run(c).out).toContain("rc=62");
    expect(ticketField(c, 7, "reason")).toContain("[privacy] src/a.ts:9");
  });
});

describe("fix_base", () => {
  it("AC2: run_fixer records fix_base after its rebase, and the re-review diffs from it", () => {
    const c = setup();
    const wt = reviewTicket(c);
    const before = git(wt, "rev-parse", "HEAD");
    writeFileSync(join(c.dir, "rebase"), "");
    verdict(c, 1, items(1));
    verdict(c, 2, []);
    expect(run(c).out).toContain("rc=0");
    const [base, headAtFix] = read(c, "fixbase-1").trim().split(" ");
    expect(base).toBe(headAtFix);
    expect(base).not.toBe(before);
    expect(read(c, "prompt-2")).toContain(`git diff ${base ?? ""}..HEAD`);
  });
  it("AC2: a second fix session in the same round keeps the first fix_base", () => {
    const c = setup();
    reviewTicket(c);
    run(c, 'run_fixer 7 "a"; run_fixer 7 "b"');
    expect(read(c, "fixbase-2").split(" ")[0]).toBe(read(c, "fixbase-1").split(" ")[0]);
  });
  it("AC2: after a later rebase the base is found by counting the branch's commits", () => {
    const c = setup();
    const wt = reviewTicket(c);
    git(wt, "commit", "-q", "--allow-empty", "-m", "fix");
    const out = run(
      c,
      `tset 7 fix_base ${"0".repeat(40)}; tset 7 reviewed_ahead 1; review_base 7 "${wt}"`,
    ).out;
    expect(out.trim()).toBe(git(wt, "rev-parse", "HEAD~1"));
  });
});

describe("commits added after an approval (step 6, review state)", () => {
  it("a Rescuer's commits get the narrow re-review, not a second full review", () => {
    const c = setup();
    const wt = reviewTicket(c);
    verdict(c, 1, []);
    expect(run(c).out).toContain("rc=0");
    git(wt, "commit", "-q", "--allow-empty", "-m", "rescue");
    verdict(c, 2, []);
    expect(run(c).out).toContain("rc=0");
    expect(read(c, "prompt-2")).toContain("(none: the last review approved the branch");
    expect(read(c, "prompt-2")).toMatch(/git diff [0-9a-f]{40}\.\.HEAD/);
    expect(count(c, "browser")).toBe(1);
  });
  it("an approved branch with no new commits is not reviewed again", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, []);
    run(c);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "session")).toBe(1);
  });
});
