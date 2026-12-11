import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, sh, type Ctx } from "./harness";
import { notified } from "./merge-harness";
import { readState } from "./heal-harness";

// AUTO_START_HOUR starts the day's run by itself, once, with no message.
const tick = (c: Ctx, env: Record<string, string>, extra = "") =>
  sh(
    c,
    `digest_due(){ return 1; }; paused_now(){ return 1; }; cmd_run(){ echo "run $*"; }\nmkdir -p "$STATE"\n${extra}\ncmd_tick`,
    env,
  );

describe("AUTO_START_HOUR", () => {
  it("starts a fresh run after the hour, once a day, and tells nobody", () => {
    const c = setup();
    const first = tick(c, { AUTO_START_HOUR: "0" }).out;
    expect(first.trim()).toBe("run");
    expect(readState(c, "auto-start.date").trim()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(tick(c, { AUTO_START_HOUR: "0" }).out.trim()).toBe("");
    expect(notified(c)).toBe("");
  });
  it("is off when empty, and waits for the hour", () => {
    const c = setup();
    expect(tick(c, {}).out.trim()).toBe("");
    expect(tick(c, { AUTO_START_HOUR: "24" }).out.trim()).toBe("");
  });
  it("does not start over a run that is in progress, a pause, or a saved run", () => {
    const c = setup();
    const held = 'mkdir -p "$STATE/lock"; echo $$ >"$STATE/lock/pid"';
    expect(tick(c, { AUTO_START_HOUR: "0", LOCK_CMD_RE: "." }, held).out.trim()).toBe("");
    const c2 = setup();
    expect(tick(c2, { AUTO_START_HOUR: "0" }, 'echo manual >"$STATE/PAUSE"').out.trim()).toBe("");
    const c3 = setup();
    expect(tick(c3, { AUTO_START_HOUR: "0" }, "paused_now(){ return 0; }").out.trim()).toBe("");
  });
  it("a saved run still resumes on a day it already auto-started", () => {
    const c = setup();
    tick(c, { AUTO_START_HOUR: "0" });
    const out = tick(c, { AUTO_START_HOUR: "0" }, 'echo \'{"only":""}\' >"$STATE/run.json"').out;
    expect(out.trim()).toBe("run --resume-run");
  });
  it("is documented where the owner looks", () => {
    expect(readFileSync(resolve("examples/nextjs-supabase/config/factory.env.example"), "utf8")).toContain(
      "AUTO_START_HOUR=",
    );
  });
});
