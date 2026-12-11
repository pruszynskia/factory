import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, setup, sh, type Ctx } from "./harness";

// The saved run (run.json) survives everything except an empty queue, `stop` and --issue runs.
const BASE = `preflight(){ return 0; }; paused_now(){ return 1; }
sweep_waiting(){ :; }; close_done_parents(){ :; }; unstack_tickets(){ :; }; rescue_stuck(){ return 0; }; approve_ready(){ :; }
write_report(){ :; }; waiting_on_you(){ :; }; quota_gate(){ return 0; }
next_ticket(){ local q="$ROOT/queue"; local n; n="$(head -n 1 "$q" 2>/dev/null)"; [ -n "$n" ] && sed -i.bak 1d "$q"; echo "$n"; }
do_ticket(){ echo "build $1" >>"$ROOT/log"; return \${DO_RC:-0}; }
mkdir -p "$STATE"
`;
const STUBS = `${BASE}refine_pending(){ REFINE_LAST=0; return 0; }; audit_due(){ return 1; }\n`;
const runJson = (c: Ctx) => join(c.root, ".factory", "run.json");
const readRun = (c: Ctx) =>
  JSON.parse(readFileSync(runJson(c), "utf8")) as { count: number; day: string; only: string };
const today = "$(date +%F)";

describe("keep the run alive", () => {
  it("AC1: refine_pending returns 20 on a quota trip", () => {
    const c = setup();
    fixture(c, "list-needs-triage", [{ number: 5, labels: [] }]);
    const r = sh(c, `${BASE}quota_gate(){ return 1; }\nrefine_pending 3; echo rc=$?`);
    expect(r.out).toContain("rc=20");
  });
  it("AC1: a quota trip during refine keeps run.json", () => {
    const c = setup();
    fixture(c, "list-needs-triage", [{ number: 5, labels: [] }]);
    sh(c, `${BASE}quota_gate(){ return 1; }\ncmd_run`);
    expect(existsSync(runJson(c))).toBe(true);
  });
  it("AC1: a quota trip inside the audit check returns 20 and keeps run.json", () => {
    const c = setup();
    const r = sh(
      c,
      `${BASE}refine_pending(){ REFINE_LAST=0; return 0; }; quota_gate(){ return 1; }
main_sha(){ echo abc; }
audit_due ""; echo rc=$?
cmd_run`,
    );
    expect(r.out).toContain("rc=20");
    expect(existsSync(runJson(c))).toBe(true);
  });
});

describe("keep the run alive: run.json lifetime", () => {
  it("AC2: run.json is removed when the queue is empty", () => {
    const c = setup();
    sh(c, `${STUBS}cmd_run`);
    expect(existsSync(runJson(c))).toBe(false);
  });
  it("AC2: run.json is removed for an --issue run", () => {
    const c = setup();
    sh(c, `${STUBS}cmd_run --issue 3`);
    expect(existsSync(runJson(c))).toBe(false);
  });
  it("AC2: run.json is removed on stop", () => {
    const c = setup();
    sh(c, `${STUBS}do_ticket(){ touch "$STATE/STOP"; }\nprintf '1\\n2\\n' >"$ROOT/queue"\ncmd_run`);
    expect(existsSync(runJson(c))).toBe(false);
  });
  it("AC2: run.json is kept when three tickets in a row get stuck (an automatic pause)", () => {
    const c = setup();
    sh(c, `${STUBS}heal_env(){ return 0; }; printf '1\\n2\\n3\\n4\\n' >"$ROOT/queue"\ncmd_run`, {
      DO_RC: "30",
    });
    expect(readRun(c).count).toBe(3);
    expect(readFileSync(join(c.root, ".factory", "PAUSE"), "utf8")).toContain("auto env");
  });
  it("AC2: run.json is kept while the PAUSE flag is on", () => {
    const c = setup();
    sh(c, `${STUBS}touch "$STATE/PAUSE"\ncmd_run`);
    expect(existsSync(runJson(c))).toBe(true);
  });
});

describe("keep the run alive: daily ticket cap", () => {
  it("AC3: the daily cap keeps run.json and builds nothing more today", () => {
    const c = setup();
    const r = sh(
      c,
      `${STUBS}echo '{"only":"","max":"","day":"'"${today}"'","count":2}' >"$STATE/run.json"
printf '1\\n2\\n' >"$ROOT/queue"
cmd_run --resume-run; cat "$ROOT/log" 2>/dev/null`,
      { MAX_TICKETS_DAY: "2" },
    );
    expect(r.out).not.toContain("build");
    expect(readRun(c).count).toBe(2);
  });
  it("AC3: the count resets on a new date and the run continues", () => {
    const c = setup();
    const r = sh(
      c,
      `${STUBS}echo '{"only":"","max":"","day":"2000-01-01","count":2}' >"$STATE/run.json"
printf '1\\n2\\n3\\n' >"$ROOT/queue"
cmd_run --resume-run; cat "$ROOT/log"`,
      { MAX_TICKETS_DAY: "2" },
    );
    expect(r.out.trim().split("\n")).toEqual(["build 1", "build 2"]);
    const run = readRun(c);
    expect(run.day).not.toBe("2000-01-01");
    expect(run.count).toBe(2);
  });
});

describe("keep the run alive: canrun", () => {
  it("AC4: canrun says why a run cannot start: lock held", () => {
    const c = setup();
    const r = sh(
      c,
      `${STUBS}mkdir "$STATE/lock"; echo $$ >"$STATE/lock/pid"\ncmd_canrun; echo rc=$?`,
      { LOCK_CMD_RE: "." }, // the test's own shell stands in for factory.sh
    );
    expect(r.out).toContain("already in progress");
    expect(r.out).toContain("rc=1");
  });
  it("AC4: canrun says why a run cannot start: PAUSE flag", () => {
    const c = setup();
    const r = sh(c, `${STUBS}touch "$STATE/PAUSE"\ncmd_canrun; echo rc=$?`);
    expect(r.out).toContain("PAUSE flag");
    expect(r.out).toContain("rc=2");
  });
  it("AC4: canrun says why a run cannot start: quota pause", () => {
    const c = setup();
    const r = sh(
      c,
      `mkdir -p "$STATE"; echo '{"until":'$(( $(date +%s) + 3600 ))',"why":"weekly limit above 90%"}' >"$STATE/paused.json"\ncmd_canrun; echo rc=$?`,
    );
    expect(r.out).toContain("quota pause");
    expect(r.out).toContain("weekly limit above 90%");
    expect(r.out).toContain("rc=2");
  });
  it("AC4: canrun is silent when a run can start", () => {
    const c = setup();
    const r = sh(c, `${STUBS}cmd_canrun; echo rc=$?`);
    expect(r.out.trim()).toBe("rc=0");
  });
});

describe("keep the run alive: resume", () => {
  it("AC5: resume clears PAUSE and STOP, and the next tick restarts the saved run", () => {
    const c = setup();
    const r = sh(
      c,
      `${STUBS}touch "$STATE/PAUSE" "$STATE/STOP"; echo '{"only":"","max":"","day":"x","count":1}' >"$STATE/run.json"
cmd_run(){ echo "$*" >>"$ROOT/ticked"; }
cmd_tick; echo "paused-ticks=$(wc -l <"$ROOT/ticked" 2>/dev/null || echo 0)"
cmd_resume
[ -f "$STATE/PAUSE" ] || [ -f "$STATE/STOP" ] || echo flags-cleared
cmd_tick; echo "tick=[$(cat "$ROOT/ticked")]"`,
    );
    expect(r.out).toContain("paused-ticks=0");
    expect(r.out).toContain("resumed: the saved run restarts");
    expect(r.out).toContain("flags-cleared");
    expect(r.out).toContain("tick=[--resume-run]");
  });
});
