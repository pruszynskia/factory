import { mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setup, sh } from "./harness";

describe("Rescuer in the run loop", () => {
  it("a parked ticket (45) does not count toward the three-stuck stop", () => {
    const c = setup();
    mkdirSync(c.root, { recursive: true });
    const out = sh(
      c,
      `preflight(){ return 0; }; quota_gate(){ return 0; }; paused_now(){ return 1; }
sweep_waiting(){ :; }; close_done_parents(){ :; }; unstack_tickets(){ :; }; approve_ready(){ :; }; write_report(){ :; }; waiting_on_you(){ :; }; heal_env(){ return 0; }
printf '1\\n2\\n3\\n4\\n5\\n6\\n' >"$ROOT/queue"
next_ticket(){ local n; n="$(head -n 1 "$ROOT/queue")"; [ -n "$n" ] && sed -i.bak 1d "$ROOT/queue"; echo "$n"; }
do_ticket(){ echo "build $1" >>"$ROOT/log"; case $1 in 2) return 45;; *) return 30;; esac; }
cmd_run --max 6 >/dev/null 2>&1
cat "$ROOT/log"`,
    ).out;
    // stuck, parked (not counted, not a reset), stuck, stuck = three stuck: stop before ticket 5
    expect(out.trim().split("\n")).toEqual(["build 1", "build 2", "build 3", "build 4"]);
  });
});
