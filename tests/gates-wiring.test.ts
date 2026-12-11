import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, calls, setup, sh, ticket, type Ctx, factorySource } from "./harness";
import { bins, clean, gates, git, repo } from "./gates-harness";

const read = (p: string) => readFileSync(resolve(p), "utf8");
const stackRepo = (c: Ctx) => {
  bins(c);
  return repo(c, { "supabase/config.toml": "" }, { "a.txt": "a" });
};

describe("a missing stack fails instead of skipping", () => {
  it("AC2: REQUIRE_STACK=1 with no stack fails and runs no database step", () => {
    const c = setup();
    const r = gates(c, stackRepo(c), { REQUIRE_STACK: "1", STACK: "down" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAIL: local Supabase stack is not running (REQUIRE_STACK=1)");
    expect(r.calls.some((l) => l.startsWith("supabase db"))).toBe(false);
  });
  it("AC2: without REQUIRE_STACK the database gates are skipped and the run passes", () => {
    const c = setup();
    const r = gates(c, stackRepo(c), { STACK: "down" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("SKIP: local Supabase stack is not running");
  });
  it("AC2: CI starts Supabase, sets REQUIRE_STACK=1 and calls gates.sh", () => {
    const ci = read("examples/nextjs-supabase/github/ci.yml");
    expect(ci).toContain("supabase start");
    expect(ci).toContain('REQUIRE_STACK: "1"');
    expect(ci).toContain('engine/gates.sh "$BASE"');
  });
});

describe("checks.sh and verify_main call gates.sh", () => {
  it("AC2: checks.sh runs the gates with REQUIRE_STACK=1", () => {
    const c = setup();
    const wt = stackRepo(c);
    const r = spawnSync("bash", [resolve("engine/checks.sh"), wt, "5"], {
      encoding: "utf8",
      env: {
        ...gitEnv,
        PATH: `${join(c.dir, "bin")}:${process.env.PATH ?? ""}`,
        LOG: join(c.dir, "calls"),
        FACTORY_ROOT: c.root,
      },
    });
    expect(r.stdout).toContain("GATES PASSED");
    expect(r.stdout).toContain("ALL CHECKS PASSED");
    expect(readFileSync(join(c.dir, "calls"), "utf8")).toContain("pnpm check");
  });
  it("AC2: checks.sh fails when the gates fail", () => {
    const c = setup();
    const wt = stackRepo(c);
    const r = spawnSync("bash", [resolve("engine/checks.sh"), wt, "5"], {
      encoding: "utf8",
      env: {
        ...gitEnv,
        PATH: `${join(c.dir, "bin")}:${process.env.PATH ?? ""}`,
        LOG: join(c.dir, "calls"),
        FACTORY_ROOT: c.root,
        STACK: "down",
      },
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL: local Supabase stack is not running");
  });
});

describe("timeouts", () => {
  it("AC4: a hanging Supabase call is cut off and reported as a timeout", () => {
    const c = setup();
    const t0 = Date.now();
    const r = gates(c, stackRepo(c), { HANG: "db reset", GATES_T_DB: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("FAIL: supabase db reset timed out after 1s");
    expect(Date.now() - t0).toBeLessThan(20_000);
  }, 30_000);
  it("AC4: stage_checks and verify_main run under with_timeout", () => {
    const src = factorySource();
    expect(src).toContain('with_timeout "$CHECKS_TIMEOUT" "$SCRIPTS/checks.sh"');
    expect(src).toContain('with_timeout "$VERIFY_TIMEOUT" env REQUIRE_STACK=1 "$SCRIPTS/gates.sh"');
  });
});

describe("verify_main runs the gates", () => {
  const origin = (c: Ctx) => {
    git(c.dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(c.dir, "clone", "-q", "origin.git", "root");
    git(c.root, "checkout", "-q", "-b", "main");
    writeFileSync(join(c.root, "a.txt"), "a");
    git(c.root, "add", "a.txt");
    git(c.root, "commit", "-q", "-m", "a");
    git(c.root, "push", "-q", "-u", "origin", "main");
    bins(c);
    ticket(c, 6, { status: "active", pr: "60" });
  };
  const env = (c: Ctx, more: Record<string, string> = {}) => ({
    HOME: c.dir,
    LOG: join(c.dir, "calls"),
    ...clean,
    ...more,
  });
  it("AC2: a passing main goes through gates.sh (pnpm check and test) and is left alone", () => {
    const c = setup();
    origin(c);
    expect(sh(c, "verify_main 6; echo rc=$?", env(c)).out).toContain("rc=0");
    const log = readFileSync(join(c.dir, "calls"), "utf8");
    expect(log).toContain("pnpm check");
    expect(log).toContain("pnpm test");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(false);
  });
  it("AC4: a gates run that exceeds VERIFY_TIMEOUT pauses the factory and reverts nothing", () => {
    const c = setup();
    origin(c);
    const r = sh(c, "verify_main 6; echo rc=$?", env(c, { HANG: "check", VERIFY_TIMEOUT: "1" }));
    expect(r.out).toContain("rc=0");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(true);
    expect(calls(c).some((l) => l.startsWith("issue create"))).toBe(false);
  }, 30_000);
});
