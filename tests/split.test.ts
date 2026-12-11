import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, sh, setup, type Ctx } from "./harness";

// bodies are multi-line, so one create spans several log lines: cut the log at each "issue create"
const creates = (c: Ctx) =>
  (existsSync(join(c.dir, "gh", "calls.log"))
    ? readFileSync(join(c.dir, "gh", "calls.log"), "utf8")
    : ""
  )
    .split(/^(?=issue create)/m)
    .filter((e) => e.startsWith("issue create"));
const splitFile = (c: Ctx, n: number, text: string) => {
  mkdirSync(join(c.root, ".factory", "briefs"), { recursive: true });
  writeFileSync(join(c.root, ".factory", "briefs", `${String(n)}.split.md`), text);
};

describe("create_split_children", () => {
  const slices = "- a First part :: does x\n- b Second part :: does y\n";
  const prep = (c: Ctx) => {
    splitFile(c, 5, slices);
    fixture(c, "list-", []);
    fixture(c, "view-5", {
      title: "Big",
      labels: [{ name: "milestone-1" }, { name: "needs-triage" }, { name: "risk:high" }],
    });
    fixture(c, "api-901", { id: 1901 });
    fixture(c, "api-902", { id: 1902 });
  };
  it("creates one child per slice, links them as sub-issues, then swaps the parent labels", () => {
    const c = setup();
    prep(c);
    expect(sh(c, "create_split_children 5").code).toBe(0);
    expect(creates(c)).toHaveLength(2);
    expect(creates(c).join("\n")).not.toContain("--body-file");
    expect(creates(c)[0]).toContain("--label needs-triage,milestone-1");
    expect(creates(c)[0]).not.toContain("risk:high");
    const l = calls(c);
    expect(
      l.filter(
        (x) =>
          x.includes("issues/5/sub_issues sub_issue_id") ||
          x.includes("-X POST repos/o/r/issues/5/sub_issues"),
      ),
    ).toHaveLength(2);
    expect(l.some((x) => x.includes("sub_issue_id=1901"))).toBe(true);
    const edit = l.find((x) => x.startsWith("issue edit 5")) ?? "";
    expect(edit).toContain("--remove-label needs-triage");
    expect(edit).toContain("--add-label split");
    expect(l.indexOf(edit)).toBeGreaterThan(l.findLastIndex((x) => x.startsWith("issue create")));
  });
  it("accepts slices written without a title ('- id :: scope')", () => {
    const c = setup();
    prep(c);
    splitFile(c, 5, "- a :: does x\n- b :: does y\n");
    expect(sh(c, "create_split_children 5").code).toBe(0);
    expect(creates(c)).toHaveLength(2);
    expect(creates(c)[0]).toContain("Big: a");
  });
  it("reuses a slice whose marker already exists", () => {
    const c = setup();
    prep(c);
    fixture(c, "list-", [{ number: 850, body: "x\n<!-- factory:split-of #5 a -->" }]);
    fixture(c, "api-850", { id: 1850 });
    expect(sh(c, "create_split_children 5").code).toBe(0);
    expect(creates(c)).toHaveLength(1);
  });
  it("creates nothing when the list call fails", () => {
    const c = setup();
    prep(c);
    fixture(c, "list-", []);
    // no fixture file => fake gh exits 1
    const r = sh(c, `rm "${join(c.dir, "gh", "list-.json")}"; create_split_children 5`);
    expect(r.code).not.toBe(0);
    expect(creates(c)).toHaveLength(0);
  });
  it("rejects a split of one slice", () => {
    const c = setup();
    prep(c);
    splitFile(c, 5, "- a Only :: x\n");
    expect(sh(c, "create_split_children 5").code).not.toBe(0);
    expect(creates(c)).toHaveLength(0);
  });
});

describe("close_done_parents", () => {
  it("closes only umbrellas with every part done", () => {
    const c = setup();
    fixture(c, "list-split", [{ number: 1 }, { number: 2 }, { number: 3 }]);
    fixture(c, "api-1", { number: 1, sub_issues_summary: { total: 2, completed: 2 } });
    fixture(c, "api-2", { number: 2, sub_issues_summary: { total: 2, completed: 1 } });
    fixture(c, "api-3", { number: 3, sub_issues_summary: { total: 0, completed: 0 } });
    sh(c, "close_done_parents");
    const closed = calls(c).filter((l) => l.startsWith("issue close"));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toContain("issue close 1");
  });
});

describe("run --issue on a split umbrella", () => {
  it("builds nothing", () => {
    const c = setup();
    fixture(c, "view-3", { labels: [{ name: "split" }] });
    const r = sh(
      c,
      `preflight(){ return 0; }; quota_gate(){ return 0; }; paused_now(){ return 1; }
sweep_waiting(){ :; }; close_done_parents(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }
do_ticket(){ echo "build $1"; }
cmd_run --issue 3`,
    );
    expect(r.out).not.toContain("build");
  });
});

describe("out_untagged", () => {
  const run = (c: Ctx, scope: string) =>
    sh(
      c,
      `out_untagged <<'EOF'\n## Scope\n**In:** x\n**Out (not in this ticket):**${scope}\n\n## Acceptance criteria\n- AC1: y\nEOF`,
    ).out.trim();
  it("flags untagged bullets and prose", () => {
    const c = setup();
    expect(run(c, "\n- logo upload\n- emails #12")).toBe("- logo upload");
    expect(run(c, " logo upload and more")).toContain("logo upload");
  });
  it("passes tagged bullets and none", () => {
    const c = setup();
    expect(run(c, "\n- a #12\n- b (v1.1)\n- c (backlog)\n- d (new: Logo upload)")).toBe("");
    expect(run(c, " none")).toBe("");
    expect(run(c, "\n- none")).toBe("");
  });
});

describe("refine_one", () => {
  const stub = (c: Ctx, brief: string) => `
newid(){ echo sid; }
run_claude(){ mkdir -p "$STATE/briefs"; printf '%s' '${brief.replaceAll("'", "'\\''")}' >"$STATE/briefs/7.md"; LAST_OUT="$STATE/o.json"; echo '{"result":"RESULT: READY"}' >"$LAST_OUT"; }
record_run(){ :; }; limit_hit(){ return 1; }
refine_one 7
cat "$STATE/briefs/7.md"`;
  it("turns (new: X) into an issue and rewrites the tag to its number", () => {
    const c = setup();
    fixture(c, "list-", []);
    fixture(c, "view-7", { body: "## Goal\nx", title: "T", labels: [] });
    const r = sh(
      c,
      stub(
        c,
        "## Scope\n**Out (not in this ticket):**\n- logo (new: Logo upload)\n\n## Acceptance criteria\n- AC1: a\n",
      ),
      { AUTO_APPROVE: "0" },
    );
    expect(creates(c)).toHaveLength(1);
    expect(r.out).toContain("- logo #901");
    expect(r.out).not.toContain("(new:");
    expect(readFileSync(join(c.dir, "gh", "calls.log"), "utf8")).toContain("issue edit 7");
  });
  it("counts an untagged Out as a failed attempt after one nudge", () => {
    const c = setup();
    fixture(c, "view-7", { body: "## Goal\nx", title: "T", labels: [] });
    sh(
      c,
      stub(
        c,
        "## Scope\n**Out (not in this ticket):**\n- logo\n\n## Acceptance criteria\n- AC1: a\n",
      ),
    );
    expect(calls(c).some((l) => l.startsWith("issue edit 7"))).toBe(false);
    expect(readFileSync(join(c.root, ".factory", "briefs", "7.fails"), "utf8").trim()).toBe("1");
  });
});

describe("audit", () => {
  it("files at most AUDIT_MAX_NEW new gaps and skips existing markers", () => {
    const c = setup();
    fixture(c, "list-", [
      { number: 800, title: "old", state: "OPEN", body: "<!-- factory:audit k1 -->" },
    ]);
    const findings = Array.from({ length: 7 }, (_, i) => ({
      key: `k${String(i + 1)}`,
      title: `Gap ${String(i + 1)}`,
      feature: "f",
      evidence: "e",
    }));
    const json = JSON.stringify(findings);
    const r = sh(
      c,
      `main_sha(){ echo abc; }; quota_gate(){ return 0; }; record_run(){ :; }; limit_hit(){ return 1; }
run_claude(){ printf '%s' '${json}' >"$STATE/audit.json"; LAST_OUT="$STATE/o.json"; echo '{}' >"$LAST_OUT"; }
run_audit; echo "rc=$?"`,
    );
    expect(r.out).toContain("rc=0");
    expect(creates(c)).toHaveLength(5);
    expect(creates(c).join("\n")).toContain("--label needs-triage,audit");
    expect(creates(c).join("\n")).not.toContain("Gap 1");
  });
  it("is not due when main has not changed", () => {
    const c = setup();
    mkdirSync(join(c.root, ".factory"), { recursive: true });
    writeFileSync(join(c.root, ".factory", "audit.sha"), "abc\n");
    const r = sh(
      c,
      `main_sha(){ echo abc; }; quota_gate(){ return 0; }; audit_due && echo due || echo no`,
    );
    expect(r.out.trim()).toBe("no");
  });
  it("is due for a new sha with no previous audit, but never for --issue", () => {
    const c = setup();
    const r = sh(
      c,
      `main_sha(){ echo abc; }; quota_gate(){ return 0; }; audit_due && echo due || echo no; audit_due 4 && echo due || echo no`,
    );
    expect(r.out.trim().split("\n")).toEqual(["due", "no"]);
  });
});
