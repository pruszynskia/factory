import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, sh, type Ctx } from "./harness";

const AC = resolve("engine/ac-coverage.sh");
const HOOK = resolve("examples/nextjs-supabase/hooks/claude/stop-checks.sh");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();

/** A worktree whose branch adds a test file mentioning only AC1; the issue asks for AC1 and AC10. */
function repo(c: Ctx) {
  const state = join(c.dir, "state");
  mkdirSync(join(state, "issues"), { recursive: true });
  writeFileSync(join(state, "issues", "7.json"), JSON.stringify({ body: "- AC1: a\n- AC10: b" }));
  const wt = join(c.dir, "wt");
  mkdirSync(wt, { recursive: true });
  git(wt, "init", "-q", "-b", "main");
  writeFileSync(join(wt, "a.txt"), "a");
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "base");
  git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(wt, "a.test.ts"), 'it("AC1: x")');
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "work");
  return { state, wt };
}

describe("ac-coverage.sh", () => {
  it("AC ids are read from the Acceptance criteria section only", () => {
    const { state, wt } = repo(setup());
    const body =
      "## Acceptance criteria\n- AC1: a, depends on AC9\n\n## Assumptions\n- parent AC10 is renumbered\n";
    writeFileSync(join(state, "issues", "7.json"), JSON.stringify({ body }));
    const r = spawnSync(AC, [wt, "7", state], { encoding: "utf8", env: gitEnv });
    expect(r.status).toBe(0);
  });
  describe("AC3: fixture tests for AC ids from the Acceptance criteria section", () => {
    /** Runs the script on a branch whose a.test.ts titles exactly `ids`, against issue `body`. */
    const check = (body: string, ids: string[]) => {
      const { state, wt } = repo(setup());
      writeFileSync(join(state, "issues", "7.json"), JSON.stringify({ body }));
      writeFileSync(join(wt, "a.test.ts"), ids.map((id) => `it("${id}: x");`).join("\n"));
      git(wt, "commit", "-qam", "titles");
      const r = spawnSync(AC, [wt, "7", state], { encoding: "utf8", env: gitEnv });
      const missing = [...r.stdout.matchAll(/^FAIL: .* mentions (AC\d+)$/gm)].map((m) => m[1]);
      return { status: r.status, out: r.stdout, missing };
    };
    const section = (lines: string) =>
      `## Goal\nx\n\n## Acceptance criteria\n${lines}\n\n## Design\nnone\n`;

    it("AC1: prose AC5-AC10 outside the section is not required; a missing AC3 title fails alone", () => {
      const body = `Found while rescuing #30: AC5-AC10\n\n${section("- AC1: a\n- AC2: b\n- AC3: c\n- AC4: d")}\n## Test plan\n| AC6 | unit |\n`;
      expect(check(body, ["AC1", "AC2", "AC3", "AC4"])).toMatchObject({ status: 0, out: "" });
      expect(check(body, ["AC1", "AC2", "AC4"])).toMatchObject({ status: 1, missing: ["AC3"] });
    });
    it("AC2: without the heading every id in the body counts, as before", () => {
      const body = "## Goal\nfix it, see AC5 in prose\n\n## Criteria\n- AC1: a\n";
      expect(check(body, ["AC1"])).toMatchObject({ status: 1, missing: ["AC5"] });
      expect(check(body, ["AC1", "AC5"]).status).toBe(0);
    });
    it("AC4: only the id that starts a line counts, in every bullet form", () => {
      const body = section(
        "- AC1: depends on AC9\n* AC2: b\nAC3: c\n- **AC4**: d\n  - AC5: e\n\t* **AC6** f\nsee AC8 here",
      );
      const r = check(body, []);
      expect(r.status).toBe(1);
      expect(r.missing).toEqual(["AC1", "AC2", "AC3", "AC4", "AC5", "AC6"]);
    });
    it("AC5: the section ends at the next '## ' heading; a '### ' subheading stays inside", () => {
      const body = "## Acceptance criteria\n- AC1: a\n### More\n- AC2: b\n## Notes\n- AC7: c\n";
      expect(check(body, []).missing).toEqual(["AC1", "AC2"]);
    });
    it("AC6: a section with no AC lines requires nothing, even with ids elsewhere", () => {
      expect(check(`AC3 in prose\n\n${section("none yet")}`, [])).toMatchObject({
        status: 0,
        out: "",
      });
    });
    it("AC7: duplicate ids are required once; lowercase ac ids do not count", () => {
      const r = check(section("- AC1: a\n- AC1: again\n- ac2: lower"), []);
      expect(r.missing).toEqual(["AC1"]);
    });
    it("AC8: exit codes unchanged: 0 covered, 1 gaps, 0 without an issue file; Playwright check still runs", () => {
      const body = `${section("- AC1: a")}\n## Test plan\n| AC1 | Playwright |\n`;
      const r = check(body, ["AC1"]);
      expect(r).toMatchObject({ status: 1, missing: [] });
      expect(r.out).toContain("needs a Playwright spec");
      expect(check(section("- AC1: a"), ["AC1"]).status).toBe(0);
      const { wt } = repo(setup());
      expect(spawnSync(AC, [wt, "8", "/nonexistent"], { encoding: "utf8" }).status).toBe(0);
    });
  });
  it("AC10 missing: prints a FAIL line and exits 1", () => {
    const { state, wt } = repo(setup());
    const r = spawnSync(AC, [wt, "7", state], { encoding: "utf8", env: gitEnv });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(
      "FAIL: no test title in a test file changed in this branch mentions AC10",
    );
    expect(r.stdout).not.toContain("mentions AC1\n");
  });
  it("reads the issue and state path from the environment", () => {
    const { state, wt } = repo(setup());
    writeFileSync(join(wt, "a.test.ts"), 'it("AC1: x"); it("AC10: y")');
    git(wt, "commit", "-qam", "more");
    const r = spawnSync(AC, [wt], {
      encoding: "utf8",
      env: { ...gitEnv, FACTORY_ISSUE: "7", FACTORY_STATE: state },
    });
    expect(r.status).toBe(0);
  });
  it("the template's '(unit / pgTAP / Playwright)' header does not demand an e2e spec; a real mention does", () => {
    const c = setup();
    const { state, wt } = repo(c);
    const plan = (row: string) =>
      JSON.stringify({
        body: `- AC1: a\n\n## Test plan\n| AC | Test (unit / pgTAP / Playwright) |\n${row}\n`,
      });
    writeFileSync(join(state, "issues", "7.json"), plan("| AC1 | unit |"));
    const run = () => spawnSync(AC, [wt, "7", state], { encoding: "utf8", env: gitEnv });
    expect(run().status).toBe(0);
    writeFileSync(join(state, "issues", "7.json"), plan("| AC1 | Playwright |"));
    expect(run().stdout).toContain("needs a Playwright spec");
  });
  it("does nothing without an issue file", () => {
    const { wt } = repo(setup());
    expect(spawnSync(AC, [wt, "8", "/nonexistent"], { encoding: "utf8" }).status).toBe(0);
  });
});

describe("stop-checks hook", () => {
  const run = (wt: string, env: Record<string, string>) => {
    // fake pnpm that always passes, so only the AC check can fail
    const bin = join(wt, "..", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    mkdirSync(join(wt, "scripts", "factory"), { recursive: true });
    writeFileSync(join(wt, "package.json"), "{}");
    execFileSync("cp", [AC, join(wt, "scripts", "factory", "ac-coverage.sh")]);
    return spawnSync(HOOK, [], {
      encoding: "utf8",
      input: JSON.stringify({ session_id: `t${String(Date.now())}${String(Math.random())}` }),
      env: { ...gitEnv, PATH: `${bin}:${process.env.PATH ?? ""}`, CLAUDE_PROJECT_DIR: wt, ...env },
    });
  };
  it("blocks the session on an uncovered AC and names it", () => {
    const { state, wt } = repo(setup());
    const r = run(wt, { FACTORY_STOP_CHECKS: "1", FACTORY_ISSUE: "7", FACTORY_STATE: state });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("mentions AC10");
  });
  it("is off without FACTORY_STOP_CHECKS", () => {
    const { state, wt } = repo(setup());
    expect(run(wt, { FACTORY_ISSUE: "7", FACTORY_STATE: state }).status).toBe(0);
  });
});

describe("check_failures", () => {
  it("returns the FAIL lines, or the tail when there are none", () => {
    const c = setup();
    writeFileSync(
      join(c.dir, "a.log"),
      "ok\nFAIL: no test changed in this branch mentions AC10\nCHECKS FAILED\n",
    );
    writeFileSync(join(c.dir, "b.log"), "l1\nl2\nl3\nl4\n");
    const r = sh(
      c,
      `check_failures "${c.dir}/a.log" 3; echo ---; check_failures "${c.dir}/b.log" 2`,
    );
    expect(r.out).toBe("FAIL: no test changed in this branch mentions AC10\n---\nl3\nl4\n");
  });
});
