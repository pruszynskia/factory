import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, sh, type Ctx, factorySource } from "./harness";
import { bins, git, put } from "./gates-harness";
import { moveMain } from "./merge-harness";

const M = (v: string) => `supabase/migrations/${v}_x.sql`;
const PUSH = ["db", "push"].join(" ");
const env = (c: Ctx, more: Record<string, string> = {}) => ({
  HOME: c.dir,
  LOG: join(c.dir, "calls"),
  ...more,
});
const tools = (c: Ctx) =>
  existsSync(join(c.dir, "calls")) ? readFileSync(join(c.dir, "calls"), "utf8") : "";
const remote = (c: Ctx, ref: string) => {
  try {
    return git(c.dir, "--git-dir=origin.git", "rev-parse", "--verify", "-q", ref);
  } catch {
    return "";
  }
};

/** A bare origin and the main checkout (c.root) on origin/main, holding one migration. */
function repo(c: Ctx) {
  git(c.dir, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(c.dir, "clone", "-q", "origin.git", "root");
  git(c.root, "checkout", "-q", "-b", "main");
  put(c.root, { "a.txt": "a", [M("20260101000000")]: "--" });
  git(c.root, "add", ".");
  git(c.root, "commit", "-q", "-m", "base");
  git(c.root, "push", "-q", "-u", "origin", "main");
  bins(c);
}
/** The release branch on origin, at main's current commit. */
const releaseAtMain = (c: Ctx) => git(c.root, "push", "-q", "origin", "HEAD:refs/heads/release");
const release = (c: Ctx, more: Record<string, string> = {}) =>
  sh(c, "release_do; echo rc=$?", env(c, more));

describe("only the owner can release", () => {
  it("AC2: without a terminal the command refuses and touches nothing", () => {
    const c = setup();
    repo(c);
    const r = sh(c, "cmd_release; echo rc=$?", env(c));
    expect(r.out).toContain("owner-run only");
    expect(r.out).toContain("rc=2");
    expect(tools(c)).toBe("");
    expect(remote(c, "refs/heads/release")).toBe("");
  });
  it("AC2: the hook refuses it for any agent session, factory or interactive", () => {
    const hook = resolve("examples/nextjs-supabase/hooks/claude/block-dangerous.sh");
    const run = (command: string, run: string) =>
      spawnSync("bash", [hook], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
        encoding: "utf8",
        env: { ...gitEnv, FACTORY_RUN: run },
      }).status;
    for (const cmd of [
      "engine/factory.sh release",
      "factory release",
      "bash ./factory.sh   release",
    ])
      for (const fr of ["1", ""]) expect(run(cmd, fr), `${cmd} ${fr}`).toBe(2);
    expect(run("engine/factory.sh run", "")).toBe(0);
    expect(run("git log --oneline release", "")).toBe(0);
  });
  it("AC2: the dispatcher knows the command, and the agents' allowlists do not cover it", () => {
    const src = factorySource();
    expect(src).toContain("release) cmd_release;;");
    expect(src).not.toMatch(/ALLOW_[A-Z]+="[^"]*factory\.sh/);
  });
});

describe("the release shows what will happen", () => {
  it("AC2: it lists the migrations that are not released and the commits going live", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    moveMain(c, { [M("20260201000000")]: "--", "feature.txt": "f" });
    const out = sh(c, "release_plan", env(c)).out;
    expect(out).toContain("Migrations to apply");
    expect(out).toContain("20260201000000_x.sql");
    expect(out).not.toContain("20260101000000_x.sql");
    expect(out).toContain("main moved");
  });
  it("AC2: before the first release every migration is pending and the branch is to be created", () => {
    const c = setup();
    repo(c);
    const out = sh(c, "release_plan", env(c)).out;
    expect(out).toContain("does not exist yet");
    expect(out).toContain("20260101000000_x.sql");
  });
});

describe("the release itself", () => {
  it("AC2: migrations are applied first, then release moves to main and is tagged", () => {
    const c = setup();
    repo(c);
    const main = git(c.root, "rev-parse", "HEAD");
    expect(release(c).out).toContain("rc=0");
    expect(tools(c)).toContain(`supabase ${PUSH}`);
    expect(remote(c, "refs/heads/release")).toBe(main);
    expect(git(c.root, "ls-remote", "--tags", "origin")).toMatch(/refs\/tags\/release-\d{8}-\d{4}/);
  });
  it("AC2: a second release fast-forwards, and with no new migration it runs no db push", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    moveMain(c, { "feature.txt": "f" });
    const main = git(c.root, "rev-parse", "HEAD");
    expect(release(c).out).toContain("rc=0");
    expect(tools(c)).not.toContain(PUSH);
    expect(remote(c, "refs/heads/release")).toBe(main);
  });
  it("AC2: a failed push of migrations moves nothing and creates no tag", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    const before = remote(c, "refs/heads/release");
    moveMain(c, { [M("20260201000000")]: "--" });
    const r = release(c, { FAIL_ON: PUSH });
    expect(r.out).toContain("rc=1");
    expect(r.out).toContain("release was not moved");
    expect(remote(c, "refs/heads/release")).toBe(before);
    expect(git(c.root, "ls-remote", "--tags", "origin")).toBe("");
  });
});

describe("the release refuses unsafe states", () => {
  it("AC2: it refuses a diverged release branch, a checkout that is not on origin/main, and a dirty supabase/", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    git(c.root, "commit", "-q", "--allow-empty", "-m", "elsewhere");
    git(c.root, "push", "-q", "-f", "origin", "HEAD:refs/heads/release");
    git(c.root, "reset", "-q", "--hard", "HEAD~1");
    moveMain(c, { "feature.txt": "f" });
    expect(release(c).out).toContain("not an ancestor of main");
    expect(tools(c)).not.toContain(PUSH);

    const c2 = setup();
    repo(c2);
    git(c2.root, "commit", "-q", "--allow-empty", "-m", "unpushed");
    expect(release(c2).out).toContain("must be on origin/main");
    const c3 = setup();
    repo(c3);
    put(c3.root, { [M("20260301000000")]: "-- local only" });
    expect(release(c3).out).toContain("no changes under supabase/");
    for (const x of [c, c2, c3]) expect(tools(x)).not.toContain(PUSH);
  });
  it("AC2: when release is already at main there is nothing to do", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    expect(release(c).out).toContain("already at main");
    expect(tools(c)).toBe("");
  });
});

describe("the digest lists unreleased migrations", () => {
  it("AC3: nothing is said before the release branch exists", () => {
    const c = setup();
    repo(c);
    expect(sh(c, "unreleased_line", env(c)).out.trim()).toBe("");
  });
  it("AC3: merged migrations that are not released are listed, and the line goes away after the release", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    moveMain(c, { [M("20260201000000")]: "--", [M("20260202000000")]: "--" });
    const line = sh(c, "unreleased_line", env(c)).out.trim();
    expect(line).toContain("migrations merged, not released (2)");
    expect(line).toContain("20260201000000_x.sql");
    expect(line).toContain("factory.sh release");
    release(c);
    expect(sh(c, "unreleased_line", env(c)).out.trim()).toBe("");
  });
  it("AC3: the line is part of what the run-finished message tells the owner", () => {
    const c = setup();
    repo(c);
    releaseAtMain(c);
    moveMain(c, { [M("20260201000000")]: "--" });
    const out = sh(c, "next_ticket(){ :; }; gh(){ :; }; waiting_on_you", env(c)).out;
    expect(out).toContain("migrations merged, not released (1)");
  });
});
