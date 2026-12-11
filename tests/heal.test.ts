import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup } from "./harness";
import { git, put } from "./gates-harness";
import { envCalls, fakeEnv, readState, run, stateFile } from "./heal-harness";
import { notified } from "./merge-harness";

describe("heal_env", () => {
  it("AC1: it starts Docker and waits for it", () => {
    const c = setup();
    fakeEnv(c, { docker: true, openFixesDocker: true });
    expect(run(c, "heal_env; echo rc=$?").out).toContain("rc=0");
    expect(envCalls(c)).toContain("open -a Docker");
  });
  it("AC1: it restarts the Supabase stack when it is unhealthy, and leaves a healthy one alone", () => {
    const c = setup();
    fakeEnv(c, { stack: true, startFixesStack: true });
    expect(run(c, "heal_env; echo rc=$?").out).toContain("rc=0");
    expect(envCalls(c)).toMatch(/supabase stop[\s\S]*supabase start/);
    const c2 = setup();
    fakeEnv(c2);
    run(c2, "heal_env");
    expect(envCalls(c2)).not.toContain("supabase stop");
  });
  it("AC1: it reports failure when the environment is still unhealthy", () => {
    const c = setup();
    fakeEnv(c, { docker: true });
    expect(run(c, "heal_env; echo rc=$?").out).toContain("rc=1");
  });
});

describe("heal_env cleans up after dead runs", () => {
  it("AC1: it looks for orphans on every port the factory uses", () => {
    const c = setup();
    fakeEnv(c);
    run(c, "heal_env");
    for (const port of ["3300", "3309", "3199", "3208", "3400", "3409"])
      expect(envCalls(c)).toContain(`lsof -ti tcp:${port}`);
  });
  it("AC1: it prunes worktrees that no longer exist", () => {
    const c = setup();
    fakeEnv(c);
    git(c.dir, "init", "-q", "-b", "main", "root");
    put(c.root, { "a.txt": "a" });
    git(c.root, "add", ".");
    git(c.root, "commit", "-q", "-m", "a");
    const wt = c.wt(5);
    git(c.root, "worktree", "add", "-q", "-B", "agent/5", wt);
    renameSync(join(c.dir, "root-wt"), join(c.dir, "gone"));
    expect(git(c.root, "worktree", "list")).toContain("agent/5");
    run(c, "heal_env");
    expect(git(c.root, "worktree", "list")).not.toContain("agent/5");
  });
  it("AC1: it aborts a rebase a dead run left half done", () => {
    const c = setup();
    fakeEnv(c);
    git(c.dir, "init", "-q", "-b", "main", "root");
    put(c.root, { "a.txt": "base" });
    git(c.root, "add", ".");
    git(c.root, "commit", "-q", "-m", "base");
    const wt = c.wt(5);
    git(c.root, "worktree", "add", "-q", "-B", "agent/5", wt);
    put(wt, { "a.txt": "branch" });
    git(wt, "commit", "-qam", "branch");
    put(c.root, { "a.txt": "main" });
    git(c.root, "commit", "-qam", "main");
    try {
      git(wt, "rebase", "main");
    } catch {
      /* the conflict is the point */
    }
    expect(git(wt, "status")).toContain("rebase in progress");
    run(c, "heal_env");
    expect(git(wt, "status")).not.toContain("rebase in progress");
  });
});

const pause = (c: ReturnType<typeof setup>, kind: string, extra = "") =>
  `auto_pause ${kind} "the reason"; ${extra}`;

describe("automatic pauses", () => {
  it("AC2: an automatic pause stores its kind and reason, a manual one is just manual", () => {
    const c = setup();
    const out = run(
      c,
      'auto_pause env "Docker is down"; echo "$(pause_kind)|$(pause_reason)"; echo manual >"$STATE/PAUSE"; pause_kind; : >"$STATE/PAUSE"; pause_kind',
    ).out;
    expect(out.trim().split("\n")).toEqual(["env|Docker is down", "manual", "manual"]);
  });
});

describe("the tick heals automatic pauses", () => {
  it("AC2: a due heal that works clears the pause and lands in the digest", () => {
    const c = setup();
    fakeEnv(c);
    run(c, `${pause(c, "env")}\nheal_tick; echo rc=$?`);
    expect(readState(c, "PAUSE")).toBe("");
    expect(readState(c, "digest-events.jsonl")).toContain("healed");
  });
  it("AC2: failed heals back off 15 min, 1 h, then 4 h, and the owner is pinged once, at the third", () => {
    const c = setup();
    fakeEnv(c, { docker: true });
    const attempt = (n: number) => {
      const before = Math.floor(Date.now() / 1000);
      run(c, `heal_tick; echo rc=$?`);
      const h = JSON.parse(readState(c, "heal.json")) as { attempts: number; next: number };
      expect(h.attempts).toBe(n);
      return h.next - before;
    };
    run(c, pause(c, "env"));
    const waits = [attempt(1)];
    writeFileSync(stateFile(c, "heal.json"), JSON.stringify({ attempts: 1, next: 0 }));
    waits.push(attempt(2));
    expect(notified(c)).toBe("");
    writeFileSync(stateFile(c, "heal.json"), JSON.stringify({ attempts: 2, next: 0 }));
    waits.push(attempt(3));
    expect(waits.map((w) => Math.round(w / 60))).toEqual([15, 60, 240]);
    expect(notified(c)).toContain("could not heal itself after 3 tries: the reason");
    writeFileSync(stateFile(c, "heal.json"), JSON.stringify({ attempts: 3, next: 0 }));
    attempt(4);
    expect(notified(c).match(/could not heal/g)).toHaveLength(1);
  });
  it("AC2: nothing is tried before the backoff is over", () => {
    const c = setup();
    fakeEnv(c, { docker: true });
    mkdirSync(join(c.root, ".factory"), { recursive: true });
    writeFileSync(
      stateFile(c, "heal.json"),
      JSON.stringify({ attempts: 1, next: Math.floor(Date.now() / 1000) + 600 }),
    );
    run(c, `${pause(c, "env")}\nheal_tick; echo rc=$?`);
    expect(envCalls(c)).toBe("");
  });
  it("AC2: a manual pause and a pause for a red main are never cleared by the factory", () => {
    const c = setup();
    fakeEnv(c);
    run(c, 'echo manual >"$STATE/PAUSE"; heal_tick; echo rc=$?');
    expect(readState(c, "PAUSE")).toContain("manual");
    run(c, `${pause(c, "red")}\nheal_tick; echo rc=$?`);
    expect(readState(c, "PAUSE")).toContain("auto red");
    expect(envCalls(c)).toBe("");
  });
});

describe("the tick, resume and the pings", () => {
  it("AC2: the tick heals first and then restarts the saved run; a manual pause stops it", () => {
    const stubs =
      'cmd_run(){ echo "run $*"; }; paused_now(){ return 1; }; digest_due(){ return 1; }\necho \'{"only":""}\' >"$STATE/run.json"';
    const c = setup();
    fakeEnv(c);
    expect(run(c, `${stubs}\n${pause(c, "env")}\ncmd_tick`).out).toContain("run --resume-run");
    expect(readState(c, "PAUSE")).toBe("");
    const c2 = setup();
    fakeEnv(c2);
    expect(run(c2, `${stubs}\necho manual >"$STATE/PAUSE"\ncmd_tick`).out).not.toContain(
      "run --resume-run",
    );
  });
  it("AC2: resume clears the pause and the heal state", () => {
    const c = setup();
    run(
      c,
      `${pause(c, "env")}\necho '{"attempts":2,"next":9999999999}' >"$STATE/heal.json"\ncmd_resume`,
    );
    expect(readState(c, "PAUSE")).toBe("");
    expect(readState(c, "heal.json")).toBe("");
  });
  it("AC2: the environment failures pause automatically instead of pinging", () => {
    const c = setup();
    run(c, 'verify_env_fail 7 "install failed"');
    expect(readState(c, "PAUSE")).toContain("auto env");
    expect(readState(c, "PAUSE")).toContain(
      "#7 merged, but main could not be verified: install failed",
    );
    expect(notified(c)).toBe("");
  });
});
