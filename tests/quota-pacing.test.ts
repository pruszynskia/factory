import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, sh, type Ctx } from "./harness";

// Quota pacing.
const state = (c: Ctx) => join(c.root, ".factory");

/** Runs quota.cmd_check with a fake usage endpoint. `usage` is a python expression: dict, or None for a failed call. */
function check(c: Ctx, usage: string, pre = ""): { rc: number; out: string } {
  mkdirSync(state(c), { recursive: true });
  const code = `
import sys, time, json
sys.path.insert(0, "engine")
import quota
${pre}
quota.fetch_usage = lambda: ${usage}
a = type("A", (), dict(cap5=80, cap7=90, day_budget=13, state=${JSON.stringify(state(c))}))
rc = quota.cmd_check(a)
print("rc=%d" % rc)`;
  const r = spawnSync("python3", ["-c", code], { encoding: "utf8" });
  const m = /rc=(\d+)/.exec(r.stdout);
  return { rc: m ? Number(m[1]) : -1, out: r.stdout };
}
const usage = (p7: number, p5 = 10) =>
  `{"five_hour": {"utilization": ${String(p5)}}, "seven_day": {"utilization": ${String(p7)}}}`;

describe("daily budget", () => {
  it("AC1: pauses until tomorrow once weekly usage rose by DAY_BUDGET_7D today", () => {
    const c = setup();
    expect(check(c, usage(40)).rc).toBe(0); // first reading of the day is the baseline
    expect(check(c, usage(52)).rc).toBe(0); // 12 points: still inside the budget
    const r = check(c, usage(53));
    expect(r.rc).toBe(12);
    const until = Number(r.out.split("\n")[0]);
    expect(until).toBeGreaterThan(Date.now() / 1000);
    expect(until).toBeLessThanOrEqual(Date.now() / 1000 + 86400 + 600);
  });
  it("AC1: a new date starts a new baseline", () => {
    const c = setup();
    mkdirSync(state(c), { recursive: true });
    writeFileSync(join(state(c), "quota-day.json"), '{"day": "2000-01-01", "start": 10}');
    expect(check(c, usage(60)).rc).toBe(0);
  });
  it("AC1: the weekly cap still wins", () => {
    const c = setup();
    check(c, usage(40));
    expect(check(c, usage(91)).rc).toBe(11);
  });
});

describe("usage endpoint failure", () => {
  it("AC2: a failed usage call reuses the last good reading for 30 minutes", () => {
    const c = setup();
    expect(check(c, usage(95)).rc).toBe(11); // good call, cached
    expect(check(c, "None").rc).toBe(11); // endpoint down: the cached reading still applies
  });
  it("AC2: an older reading is not reused: the run-count fallback takes over", () => {
    const c = setup();
    check(c, usage(95));
    const f = join(state(c), "usage-cache.json");
    const cache = JSON.parse(readFileSync(f, "utf8")) as { ts: number };
    cache.ts -= 3600;
    writeFileSync(f, JSON.stringify(cache));
    expect(check(c, "None").rc).toBe(0);
  });
});

const bin = (c: Ctx, name: string, body: string) => {
  writeFileSync(join(c.dir, "bin", name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(c.dir, "bin", name), 0o755);
};

describe("preflight", () => {
  const prepare = (c: Ctx) => {
    bin(c, "node", "echo 24");
    bin(c, "pnpm", "exit 0");
    bin(c, "claude", `echo x >>"$FAKE_GH_DIR/claude.log"; echo '{"is_error": false}'`);
    mkdirSync(c.root, { recursive: true });
    writeFileSync(join(c.root, ".nvmrc"), "24\n");
    writeFileSync(join(c.root, "package.json"), '{"scripts": {"check": "x", "test": "x"}}');
  };
  it("AC3: quota_gate runs before auth_probe, so a full window costs no probe", () => {
    const c = setup();
    prepare(c);
    const r = sh(c, `quota_gate(){ return 1; }\npreflight; echo rc=$?`, { HOME: c.dir });
    expect(r.out).toContain("rc=2");
    expect(existsSync(join(c.dir, "gh", "claude.log"))).toBe(false);
  });
  it("AC3: with quota left the probe runs and preflight passes", () => {
    const c = setup();
    prepare(c);
    const r = sh(c, `quota_gate(){ return 0; }\npreflight; echo rc=$?`, { HOME: c.dir }); // HOME: factory.sh puts ~/.local/bin (the real claude) first on PATH
    expect(r.out).toContain("rc=0");
    expect(existsSync(join(c.dir, "gh", "claude.log"))).toBe(true);
  });
});

describe("pause alerts and wake-up", () => {
  const notified = (c: Ctx) =>
    existsSync(join(c.dir, "notified"))
      ? readFileSync(join(c.dir, "notified"), "utf8").split("\n").filter(Boolean)
      : [];
  it("AC4: notify_once sends one alert per key within the ttl", () => {
    const c = setup();
    sh(
      c,
      `mkdir -p "$STATE"\nnotify_once k 3600 first; notify_once k 3600 second; notify_once other 3600 third`,
    );
    expect(notified(c)).toEqual(["first", "third"]);
  });
  it("AC4: an expired key alerts again", () => {
    const c = setup();
    sh(
      c,
      `mkdir -p "$STATE/notified"; touch -t 200001010000 "$STATE/notified/k"\nnotify_once k 3600 again`,
    );
    expect(notified(c)).toEqual(["again"]);
  });
  it("AC4: set_pause no longer pings: a quota pause is a line in the digest", () => {
    const c = setup();
    bin(c, "pmset", "echo \"Now drawing from 'Battery Power'\"");
    sh(
      c,
      `mkdir -p "$STATE"; u=$(( $(date +%s) + 7200 ))\nset_pause $u "weekly limit above 90%"; set_pause $u "weekly limit above 90%"`,
    );
    expect(notified(c)).toHaveLength(0);
    expect(existsSync(join(state(c), "paused.json"))).toBe(true);
  });
  const pause = (c: Ctx, power: string) => {
    bin(c, "pmset", `echo "Now drawing from '${power}'"`);
    bin(c, "caffeinate", `echo "$*" >>"$FAKE_GH_DIR/caffeinate.log"`);
    sh(
      c,
      `mkdir -p "$STATE"; set_pause $(( $(date +%s) + 7200 )) "weekly limit above 90%"; sleep 1`,
    );
    const f = join(c.dir, "gh", "caffeinate.log");
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  };
  it("AC5: on AC power set_pause starts caffeinate for the length of the pause", () => {
    expect(pause(setup(), "AC Power")).toMatch(/^-i -t 7[12]\d\d$/m);
  });
  it("AC5: on battery set_pause does not keep the Mac awake", () => {
    expect(pause(setup(), "Battery Power")).toBe("");
  });
});
