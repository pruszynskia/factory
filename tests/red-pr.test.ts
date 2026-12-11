import { describe, expect, it } from "vitest";
import { setup, sh, ticket, ticketField, type Ctx } from "./harness";

// A PR left waiting whose checks went red has no stage running: the Rescuer takes it as a merge-stage CI failure (code 80).
const run = (c: Ctx, rescueRc: string, body = "rescue_red_prs", env: Record<string, string> = {}) =>
  sh(
    c,
    `RESCUE=1; mkdir -p "$STATE/logs"; ensure_wt(){ return 0; }; quota_gate(){ return 0; }
gh(){ case "$1 $2" in
  "pr checks") case "$*" in *"any("*) case " $RED_PRS " in *" $3 "*) echo true;; *) echo false;; esac;; esac;;
  "pr view") echo "sha-$3";;
esac; }
rescue(){ echo "rescue $1 $2 $3" >>"$ROOT/log"; return ${rescueRc}; }
do_ticket(){ echo "do_ticket $1" >>"$ROOT/log"; return 0; }
${body}
echo "rc=$?"; cat "$ROOT/log" 2>/dev/null`,
    { RED_PRS: "61", ...env },
  ).out;

describe("red waiting PRs go to the Rescuer", () => {
  it("AC1: a waiting PR with a failing check is rescued as a merge failure, once per head", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "61" });
    expect(run(c, "30", "rescue_red_prs; rescue_red_prs").trim().split("\n")).toEqual([
      "rc=0",
      "rescue 7 merge 80",
    ]);
    expect(ticketField(c, 7, "red_sha")).toBe("sha-61");
  });

  it("AC2: a fixed PR reruns its ticket so the fix is pushed", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "61" });
    expect(run(c, "0").trim().split("\n")).toEqual(["rc=0", "rescue 7 merge 80", "do_ticket 7"]);
    expect(ticketField(c, 7, "status")).toBe("active");
  });

  it("AC3: a spent rescue budget leaves the PR to the owner with a digest line", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "61" });
    run(c, "99");
    const events = sh(c, `cat "$STATE/digest-events.jsonl"`).out;
    expect(events).toContain('"kind":"red"');
    expect(events).toContain("#7 PR #61 is red");
  });

  it("AC4: a green PR, a ticket that is not waiting and RESCUE=0 are left alone", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "62" });
    ticket(c, 8, { status: "active", pr: "61" });
    expect(run(c, "30").trim()).toBe("rc=0");
    ticket(c, 9, { status: "waiting", pr: "61" });
    expect(run(c, "30", "RESCUE=0; rescue_red_prs").trim()).toBe("rc=0");
  });

  it("AC5: the tick starts a run for a red waiting PR even with no saved run", () => {
    const c = setup();
    ticket(c, 7, { status: "waiting", pr: "61" });
    const tick = (red: string) =>
      sh(
        c,
        `digest_due(){ return 1; }; paused_now(){ return 1; }; cmd_run(){ echo "run $*"; }
gh(){ case "$*" in *"any("*) echo ${red};; "pr view"*) echo sha;; esac; }
mkdir -p "$STATE"; cmd_tick`,
      ).out.trim();
    expect(tick("true")).toBe("run --resume-run");
    expect(tick("false")).toBe("");
  });
});
