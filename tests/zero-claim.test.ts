import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brief, calls, fixture, setup, sh, ticket, ticketField, type Ctx } from "./harness";
import { digestEvents, merge, mergeRepo, notified } from "./merge-harness";
import { edits, issue, refine, script, sessions, withQuestions } from "./zero-harness";

describe("a valid split proposal is accepted", () => {
  const slices = "- a First part :: does x\n- b Second part :: does y\n";
  it("AC2: the split file is accepted and its children are filed", () => {
    const c = setup();
    issue(c, ["milestone-1"]);
    fixture(c, "api-901", { id: 1901 });
    fixture(c, "api-902", { id: 1902 });
    script(c, {
      "brief-1": withQuestions("- Split it?\n  Proposal: yes", 9),
      "res-1": "RESULT: QUESTIONS",
      split: slices,
    });
    refine(c);
    expect(calls(c).filter((l) => l.startsWith("issue create"))).toHaveLength(2);
    expect(edits(c)).toContain("--add-label split");
    expect(edits(c)).not.toContain("needs-info");
    expect(sessions(c)).toHaveLength(1);
    expect(readFileSync(join(c.root, ".factory", "accepted.jsonl"), "utf8")).toContain(
      '"kind":"split"',
    );
  });
  it("AC2: an invalid split file is not accepted: the questions go to the owner", () => {
    const c = setup();
    issue(c);
    script(c, {
      "brief-1": withQuestions("- Split it?", 9),
      "res-1": "RESULT: QUESTIONS",
      split: "- only one slice :: x\n",
    });
    refine(c);
    expect(calls(c).filter((l) => l.startsWith("issue create"))).toHaveLength(0);
    expect(edits(c)).toContain("--add-label needs-info");
  });
  it("AC5: with no-auto the proposed split waits for the owner", () => {
    const c = setup();
    issue(c, ["no-auto"]);
    script(c, {
      "brief-1": withQuestions("- Split it?\n  Proposal: yes", 9),
      "res-1": "RESULT: QUESTIONS",
      split: slices,
    });
    refine(c);
    expect(calls(c).filter((l) => l.startsWith("issue create"))).toHaveLength(0);
    expect(edits(c)).toContain("--add-label needs-info");
  });
});

describe("big and empty briefs", () => {
  const ready = (c: Ctx, n: number, body: string, labels: string[] = []) => {
    fixture(c, `view-${String(n)}`, { body, title: "T", labels: labels.map((name) => ({ name })) });
    fixture(c, "list-brief-ready", [{ number: n, labels: [{ name: "brief-ready" }] }]);
  };
  const approve = (c: Ctx, env: Record<string, string> = {}) => sh(c, "approve_ready", { ...env });
  it("AC3: a brief over 8 ACs gets one automatic 'split it', and only one", () => {
    const c = setup();
    ready(c, 5, brief(9, "none"));
    approve(c);
    expect(calls(c).join("\n")).toContain(
      "Owner feedback on the brief: This brief has 9 acceptance criteria",
    );
    expect(
      calls(c).some((l) => l.startsWith("issue edit 5") && l.includes("--add-label needs-triage")),
    ).toBe(true);
    approve(c);
    expect(calls(c).filter((l) => l.startsWith("issue comment 5"))).toHaveLength(1);
  });
  it("AC3: no 'split it' with no-auto or AUTO_ANSWER=0, and an 8-AC brief is simply approved", () => {
    const c = setup();
    ready(c, 5, brief(9, "none"), ["no-auto"]);
    approve(c);
    const c2 = setup();
    ready(c2, 5, brief(9, "none"));
    approve(c2, { AUTO_ANSWER: "0" });
    for (const x of [c, c2])
      expect(calls(x).some((l) => l.startsWith("issue comment 5"))).toBe(false);
    const c3 = setup();
    ready(c3, 5, brief(8, "none"));
    approve(c3);
    expect(calls(c3).some((l) => l.includes("--add-label ready-for-agent"))).toBe(true);
  });
  it("AC3: a brief that fails for another reason (no ACs, an open question) is not told to split", () => {
    for (const body of [brief(0, "none"), brief(3, "- Which currency?")]) {
      const c = setup();
      ready(c, 5, body);
      approve(c);
      expect(calls(c).some((l) => l.startsWith("issue comment 5"))).toBe(false);
    }
  });
});

describe("a brief with no ACs", () => {
  const claim = (c: Ctx, env: Record<string, string> = {}, labels: string[] = []) => {
    fixture(c, "view-8", {
      number: 8,
      title: "T",
      body: "## Goal\nno criteria",
      labels: labels.map((name) => ({ name })),
      comments: [],
    });
    return sh(c, "stage_claim 8; echo rc=$?", env);
  };
  it("AC3: a brief with no ACs goes back to needs-triage (code 38) instead of stuck", () => {
    const c = setup();
    expect(claim(c).out).toContain("rc=38");
    expect(ticketField(c, 8, "status")).toBe("retriaged");
    expect(
      calls(c).some((l) => l.startsWith("issue edit 8") && l.includes("--add-label needs-triage")),
    ).toBe(true);
    expect(sh(c, "stage_claim(){ return 38; }; do_ticket 8; echo rc=$?").out).toContain("rc=45");
  });
  it("AC3: it is sent back twice at most, then it is stuck as before", () => {
    const c = setup();
    expect(claim(c).out).toContain("rc=38");
    expect(claim(c).out).toContain("rc=38");
    expect(claim(c).out).toContain("rc=37");
  });
  it("AC5: with no-auto or AUTO_ANSWER=0 a brief with no ACs is code 37 as today", () => {
    expect(claim(setup(), {}, ["no-auto"]).out).toContain("rc=37");
    expect(claim(setup(), { AUTO_ANSWER: "0" }).out).toContain("rc=37");
  });
});

describe("CI that reported no checks is retried later", () => {
  const NOCI =
    'gh(){ if [ "$1 $2" = "pr checks" ]; then echo "no checks reported on the branch"; return 1; fi; command gh "$@"; }; sleep(){ :; }';
  const attempt = (c: Ctx, env: Record<string, string> = {}) =>
    merge(c, { AUTO_MERGE_HIGH: "1", ...env }, `${NOCI}\nstage_merge 7; echo rc=$?`).out;
  it("AC4: the first attempts leave the PR waiting quietly, with a retry time", () => {
    const c = setup();
    mergeRepo(c);
    const before = Math.floor(Date.now() / 1000);
    const o = attempt(c, { CI_RETRIES: "2", CI_RETRY_MIN: "10" });
    expect(o).toContain("rc=40");
    expect(ticketField(c, 7, "status")).toBe("waiting");
    expect(ticketField(c, 7, "hold")).toBe("ci");
    expect(Number(ticketField(c, 7, "retry_at"))).toBeGreaterThanOrEqual(before + 600);
    expect(ticketField(c, 7, "ci_retries")).toBe("1");
    expect(notified(c)).toBe("");
  });
  it("AC4: after CI_RETRIES attempts it waits for the owner, with a ping", () => {
    const c = setup();
    mergeRepo(c, { ci_retries: "2" });
    expect(attempt(c, { CI_RETRIES: "2" })).toContain("rc=40");
    expect(digestEvents(c)).toContain("CI reported no checks after 2 retries");
    expect(ticketField(c, 7, "hold")).toBe("");
  });
});

describe("retries that are due", () => {
  const queue = (c: Ctx) => {
    const now = Math.floor(Date.now() / 1000);
    ticket(c, 9, {
      status: "waiting",
      risk: "normal",
      pr: "61",
      hold: "ci",
      retry_at: String(now - 5),
    });
    ticket(c, 10, {
      status: "waiting",
      risk: "normal",
      pr: "58",
      hold: "ci",
      retry_at: String(now + 900),
    });
    ticket(c, 11, { status: "waiting", risk: "high", pr: "57" });
  };
  const body = (arg = "") =>
    `ensure_wt(){ return 0; }; do_ticket(){ echo "ticket $1 $(tget "$1" status)"; }\nrequeue_waiting ${arg}`;
  it("AC4: a due retry re-enters the merge, a retry not yet due and a high-risk PR (switch off) do not", () => {
    const c = setup();
    queue(c);
    expect(sh(c, body(), { AUTO_MERGE_HIGH: "0" }).out.trim()).toBe("ticket 9 active");
  });
  it("AC4: the saved run stays alive while a PR waits for a retry", () => {
    const c = setup();
    queue(c);
    const stubs = `preflight(){ return 0; }; paused_now(){ return 1; }; sweep_waiting(){ :; }; close_done_parents(){ :; }
unstack_tickets(){ :; }; rescue_stuck(){ return 0; }; approve_ready(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }
quota_gate(){ return 0; }; next_ticket(){ :; }; refine_pending(){ REFINE_LAST=0; return 0; }; audit_due(){ return 1; }; requeue_waiting(){ :; }
mkdir -p "$STATE"`;
    sh(c, `${stubs}\ncmd_run`);
    expect(existsSync(join(c.root, ".factory", "run.json"))).toBe(true);
    ticket(c, 9, { status: "done" });
    ticket(c, 10, { status: "done" });
    sh(c, `${stubs}\ncmd_run`);
    expect(existsSync(join(c.root, ".factory", "run.json"))).toBe(false);
  });
});
