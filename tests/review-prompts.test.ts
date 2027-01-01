import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { setup } from "./harness";
import { count, item, log, read, reviewTicket, run, verdict } from "./review-harness";

describe("blocking item format", () => {
  it("AC5: the prompt asks for [kind] path:line: failing scenario → fix", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, []);
    run(c);
    expect(read(c, "prompt-1")).toContain('"[kind] path:line: failing scenario → fix"');
  });
  it("AC5: an item without a scenario is nudged once, without a browser, then becomes a note", () => {
    const c = setup();
    const wt = reviewTicket(c, { ui: "0" });
    verdict(c, 1, ["src/a.ts looks wrong", item("sec", 3)]);
    verdict(c, 2, ["src/a.ts looks wrong", item("sec", 3)]);
    expect(run(c, undefined, { REVIEW_FIX_ROUNDS: "0" }).out).toContain("rc=62");
    expect(log(c).filter((l) => l.startsWith("session"))[1]).toContain("resume=1");
    expect(count(c, "browser")).toBe(1);
    expect(read(c, "prompt-2")).toContain("src/a.ts looks wrong");
    const v = JSON.parse(readFileSync(join(wt, ".review.json"), "utf8")) as {
      blocking: string[];
      notes: string[];
    };
    expect(v.blocking).toEqual([item("sec", 3)]);
    expect(v.notes.join()).toContain(
      "(not blocking: no kind, path:line or failing scenario) src/a.ts looks wrong",
    );
  });
  it("AC5: a verdict with only scenario-less items approves", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, ["vague worry"]);
    verdict(c, 2, ["vague worry"]);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "fix")).toBe(0);
  });
  it("AC5: the format needs a known kind, path:line and an arrow with text on both sides", () => {
    const c = setup();
    const bad = [
      "[ac] src/a.ts: no line → fix",
      "[style] src/a.ts:1: x → y",
      "[ac] src/a.ts:1: no arrow",
      5,
    ];
    const good = [
      "[rule] src/a.ts:10-12: two requests both pass -> lock the row",
      item("privacy", 1),
    ];
    writeFileSync(join(c.dir, "v.json"), JSON.stringify({ blocking: [...bad, ...good] }));
    const out = run(c, `review_malformed "${c.dir}/v.json"`).out.trim().split("\n");
    expect(out).toEqual(bad.map(String));
  });
});

describe("disputes", () => {
  it("AC6: the fixer is told it may dispute an item with evidence in .review-reply.md", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, []);
    run(c);
    expect(read(c, "fix-1")).toContain("dispute it in .review-reply.md");
    expect(read(c, "fix-1")).toContain(`1. ${item("ac", 1)}`);
  });
  it("AC6: a stale reply is removed before the fixer runs, and the reply file is git-ignored", () => {
    const c = setup();
    const wt = reviewTicket(c);
    writeFileSync(join(wt, ".review-reply.md"), "old");
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, []);
    run(c);
    expect(log(c).find((l) => l.startsWith("fix"))).toContain("reply-there=no");
    expect(readFileSync(resolve(".gitignore"), "utf8")).toContain(".review-reply.md");
  });
  it("AC6: the re-review is told the reply is a claim to verify", () => {
    const c = setup();
    reviewTicket(c);
    writeFileSync(join(c.dir, "reply-1"), "item 1 is wrong: see a.test.ts");
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, []);
    run(c);
    expect(read(c, "prompt-2")).toContain("These are claims, not facts");
    expect(read(c, "prompt-2")).toContain("item 1 is wrong: see a.test.ts");
  });
});

describe("gate results and browser", () => {
  it("AC7: the reviewer is told what the gates proved and not to run commands", () => {
    const c = setup();
    reviewTicket(c);
    mkdirSync(join(c.root, ".factory", "logs"), { recursive: true });
    const checks =
      "== static checks (pnpm check)\nnoise\nFLAKY: pnpm test failed once, passed on rerun\nALL CHECKS PASSED\n";
    writeFileSync(join(c.root, ".factory", "logs", "checks-7-0.log"), checks);
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, []);
    run(c);
    for (const k of ["prompt-1", "prompt-2"]) {
      expect(read(c, k)).toContain("static checks (pnpm check); FLAKY: pnpm test failed once");
      expect(read(c, k)).toContain("Do not run pnpm, tests, builds or servers");
      expect(read(c, k)).not.toContain("noise");
    }
  });
  it("AC7: a UI ticket gets the browser for the first review only, never for the re-review", () => {
    const c = setup();
    reviewTicket(c, { ui: "1" });
    verdict(c, 1, [item("ac", 1)]);
    verdict(c, 2, []);
    expect(run(c).out).toContain("rc=0");
    expect(count(c, "session")).toBe(2);
    expect(count(c, "browser")).toBe(1);
  });
});

describe("high-risk checklist", () => {
  const prompt = (fields: Record<string, string>, files: Record<string, string>) => {
    const c = setup();
    reviewTicket(c, fields, files);
    verdict(c, 1, []);
    run(c);
    return read(c, "prompt-1");
  };
  it("AC8: only the sections whose paths the diff touches go in", () => {
    const p = prompt(
      { risk: "high" },
      { "supabase/migrations/20260101000000_a.sql": "--", "src/features/billing/x.ts": "x" },
    );
    expect(p).toContain("## Database");
    expect(p).toContain("## Money and webhooks");
    expect(p).not.toContain("## Auth and sessions");
    expect(p).not.toContain("## Privacy");
  });
  it("AC8: all four sections when the risk came from the brief and no path matches", () => {
    const p = prompt({ risk: "high" }, { "src/a.ts": "x" });
    for (const s of [
      "## Database",
      "## Auth and sessions",
      "## Money and webhooks",
      "## Privacy",
    ])
      expect(p).toContain(s);
  });
  it("AC8: a normal-risk review carries no checklist, and a high-risk one uses the high model", () => {
    expect(
      prompt({ risk: "normal" }, { "supabase/migrations/20260101000000_a.sql": "--" }),
    ).not.toContain("## Database");
    const c = setup();
    reviewTicket(c, { risk: "high" });
    verdict(c, 1, []);
    run(c);
    expect(log(c)[1]).toContain("model=opus");
  });
});

describe("bug-fix tickets", () => {
  it("AC1: a bug-labelled issue makes the review demand a regression test", () => {
    const c = setup();
    reviewTicket(c);
    writeFileSync(
      join(c.root, ".factory", "issues", "7.json"),
      JSON.stringify({ body: "- AC1: x", labels: [{ name: "bug" }] }),
    );
    verdict(c, 1, []);
    run(c);
    expect(read(c, "prompt-1")).toContain("fails without the fix");
  });
  it("AC1: other issues do not get that rule", () => {
    const c = setup();
    reviewTicket(c);
    verdict(c, 1, []);
    run(c);
    expect(read(c, "prompt-1")).not.toContain("fails without the fix");
  });
});
