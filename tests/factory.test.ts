import { mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brief, calls, type Ctx, fixture, setup, sh, ticket, ticketField } from "./harness";

describe("brief_ok (auto-approve check)", () => {
  const check = (text: string) =>
    sh(setup(), `printf '%s' "$BRIEF" | brief_ok`, { BRIEF: text }).code;

  it("passes 1 to 8 acceptance criteria and no open questions", () => {
    expect(check(brief(1, "None"))).toBe(0);
    expect(check(brief(8, "- None."))).toBe(0);
    expect(check(brief(3, ""))).toBe(0);
  });
  it("fails with no acceptance criteria or more than 8", () => {
    expect(check(brief(0, "None"))).toBe(1);
    expect(check(brief(9, "None"))).toBe(1);
  });
  it("fails when an open question is listed", () => {
    expect(check(brief(3, "- Should we split this?\n  Proposal: yes"))).toBe(1);
  });
});

describe("queue order", () => {
  const seed = (c: Ctx) => {
    fixture(c, "list-ready-for-agent", [
      { number: 4, title: "D", labels: [] },
      { number: 1, title: "A (agent)", labels: [{ name: "agent:working" }] },
      { number: 2, title: "B", labels: [{ name: "ready-for-agent" }] },
      { number: 3, title: "C (agent)", labels: [] },
    ]);
    fixture(c, "api-2", { issue_dependencies_summary: { blocked_by: 1 } });
    fixture(c, "api-3", { issue_dependencies_summary: { blocked_by: 0 } });
    fixture(c, "api-4", {});
  };

  it("next_ticket skips claimed and blocked issues, lowest number first", () => {
    const c = setup();
    seed(c);
    expect(sh(c, "next_ticket").out.trim()).toBe("3");
  });
  it("queue lists blocked issues apart and never shows claimed ones under next", () => {
    const c = setup();
    seed(c);
    const out = sh(c, "cmd_queue --all").out;
    expect(out).toMatch(/Next, in build order \(2\):\n {2}#3 C\n {2}#4 D/);
    expect(out).toMatch(/Blocked by open dependencies \(1\):\n {2}#2 B \(1 open\)/);
    expect(out).not.toContain("#1 A");
  });
});

describe("auto-approve", () => {
  it("approves passing briefs and leaves no-auto and failing ones", () => {
    const c = setup();
    fixture(c, "list-brief-ready", [
      { number: 5, labels: [{ name: "no-auto" }] },
      { number: 6, labels: [] },
      { number: 7, labels: [] },
    ]);
    fixture(c, "view-5", { body: brief(2, "None"), title: "five" });
    fixture(c, "view-6", { body: brief(2, "None"), title: "six" });
    fixture(c, "view-7", { body: brief(2, "- A real question"), title: "seven" });
    sh(c, "approve_ready");
    const edits = calls(c).filter((l) => l.startsWith("issue edit"));
    expect(edits).toHaveLength(1);
    expect(edits[0]).toContain("issue edit 6");
    expect(edits[0]).toContain("--add-label ready-for-agent");
  });
  it("does nothing when AUTO_APPROVE=0", () => {
    const c = setup();
    fixture(c, "list-brief-ready", [{ number: 6, labels: [] }]);
    fixture(c, "view-6", { body: brief(2, "None"), title: "six" });
    sh(c, "approve_ready", { AUTO_APPROVE: "0" });
    expect(calls(c)).toEqual([]);
  });
});

describe("sweep_waiting (status sync)", () => {
  it("closes merged tickets and abandons ones whose issue was closed", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "70" });
    ticket(c, 8, { status: "stuck", reason: "x" });
    ticket(c, 9, { status: "waiting", pr: "90" });
    fixture(c, "prs-agent_7", [{ number: 70 }]);
    fixture(c, "prs-agent_8", []);
    fixture(c, "prs-agent_9", []);
    fixture(c, "view-8", { state: "CLOSED" });
    fixture(c, "view-9", { state: "OPEN" });
    fixture(c, "prview-90", { state: "OPEN" });
    sh(c, "sweep_waiting");
    expect(ticketField(c, 7, "status")).toBe("done");
    expect(ticketField(c, 8, "status")).toBe("abandoned");
    expect(ticketField(c, 9, "status")).toBe("waiting");
    expect(calls(c).some((l) => l.startsWith("issue close 7"))).toBe(true);
  });
  it("status hides tickets that finished and does not report them stale", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "70", title: "seven" });
    fixture(c, "prs-agent_7", [{ number: 70 }]);
    const out = sh(c, "cmd_status").out;
    expect(out).not.toContain("#7 ");
    expect(out).toContain("1 done/abandoned hidden");
  });
});

describe("cmd_changes", () => {
  it("sends an auto-approved brief back to the Refiner", () => {
    const c = setup();
    fixture(c, "view-9", { labels: [{ name: "ready-for-agent" }] });
    const r = sh(c, `echo "split it" | cmd_changes 9`);
    expect(r.out).toContain("sent back to the Refiner");
    const edit = calls(c).find((l) => l.startsWith("issue edit 9")) ?? "";
    expect(edit).toContain("--remove-label ready-for-agent");
    expect(edit).toContain("--add-label needs-triage");
  });
  it("only comments once a build has started", () => {
    const c = setup();
    fixture(c, "view-9", { labels: [{ name: "agent:working" }] });
    const r = sh(c, `echo "split it" | cmd_changes 9`);
    expect(r.out).toContain("already being built");
    expect(calls(c).some((l) => l.startsWith("issue edit"))).toBe(false);
  });
});

describe("run loop", () => {
  // Stubs: the queue is a file, refining one brief approves one ticket, building a ticket marks it done.
  const harness = (max: number) => `
preflight(){ return 0; }; quota_gate(){ return 0; }; paused_now(){ return 1; }
sweep_waiting(){ :; }; unstack_tickets(){ :; }; approve_ready(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }
next_ticket(){ local q="$ROOT/queue"; local n; n="$(head -n 1 "$q" 2>/dev/null)"; [ -n "$n" ] && sed -i.bak 1d "$q"; echo "$n"; }
refine_pending(){ echo 9 >>"$ROOT/queue"; echo refine >>"$ROOT/log"; REFINE_LAST=1; REFINED_N=$((REFINED_N+1)); }
do_ticket(){ echo "build $1" >>"$ROOT/log"; return 0; }
echo 1 >"$ROOT/queue"
cmd_run --max ${String(max)}
cat "$ROOT/log"`;

  it("refines more when nothing is approved, up to REFINE_PER_RUN, then stops", () => {
    const c = setup();
    mkdirSync(c.root, { recursive: true });
    const lines = sh(c, harness(6), { REFINE_PER_RUN: "2", REFINE_BATCH: "1" })
      .out.trim()
      .split("\n");
    expect(lines).toEqual(["build 1", "refine", "build 9", "refine", "build 9"]);
  });
  it("stops at --max even when more could be refined", () => {
    const c = setup();
    mkdirSync(c.root, { recursive: true });
    const lines = sh(c, harness(2), { REFINE_PER_RUN: "8", REFINE_BATCH: "1" })
      .out.trim()
      .split("\n");
    expect(lines).toEqual(["build 1", "refine", "build 9"]);
  });
  it("--issue N never refines", () => {
    const c = setup();
    mkdirSync(c.root, { recursive: true });
    const out = sh(c, harness(6).replace("cmd_run --max 6", "cmd_run --issue 3"), {
      REFINE_PER_RUN: "8",
    }).out;
    expect(out).toContain("build 3");
    expect(out).not.toContain("refine");
  });
  it("the end line counts a resumed ticket that finished, and not one that got stuck", () => {
    const c = setup();
    mkdirSync(c.root, { recursive: true });
    const resumed = `${harness(6).replace("cmd_run --issue 3", "").replace(/cmd_run --max 6/, "")}
mkdir -p "$STATE/tickets"; echo '{"status":"active"}' >"$STATE/tickets/3.json"
do_ticket(){ echo '{"status":"done"}' >"$STATE/tickets/$1.json"; return 0; }
cmd_run --issue 3 2>&1`;
    expect(sh(c, resumed).out).toContain("run finished: 1 ticket(s) built in this run");
    const stuck = resumed.replace("return 0; }\ncmd_run", "return 30; }\ncmd_run");
    expect(sh(setup(), stuck).out).toContain("run finished: 0 ticket(s) built in this run");
  });
});
