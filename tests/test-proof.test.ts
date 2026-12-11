import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, type Ctx } from "./harness";
import { bins, gates, repo } from "./gates-harness";

const AC = resolve("engine/ac-coverage.sh");
// Written with a join so this file does not itself contain the switched-off-test patterns it checks for.
const off = (call: string) => ["it", call].join(".") + '("AC1: x", () => {});';

/** A worktree on top of an origin/main commit; the branch adds `files`. The issue (#7) has the given body and ticket fields. */
function acRepo(c: Ctx, body: string, files: Record<string, string>, ticketFields = {}) {
  const state = join(c.dir, "state");
  mkdirSync(join(state, "issues"), { recursive: true });
  mkdirSync(join(state, "tickets"), { recursive: true });
  writeFileSync(join(state, "issues", "7.json"), JSON.stringify({ body }));
  writeFileSync(join(state, "tickets", "7.json"), JSON.stringify(ticketFields));
  const wt = repo(c, {}, files);
  return spawnSync(AC, [wt, "7", state], { encoding: "utf8", env: gitEnv });
}

describe("an AC id counts only inside a test title", () => {
  const miss = "FAIL: no test title in a test file changed in this branch mentions AC1";
  it("AC1: a comment or an identifier in a test file does not count", () => {
    const r = acRepo(setup(), "- AC1: a", {
      "src/a.test.ts": '// AC1 is covered\nconst AC1 = 1;\nit("works", () => {});',
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(miss);
  });
  it("AC1: a title counts, also one split over lines or given to it.each", () => {
    const files = {
      "src/a.test.ts": 'it(\n  "AC1: long title",\n  () => {},\n);',
      "src/b.test.ts": 'it.each([[1, f(2)]])("AC2: %s", () => {});',
      "src/c.spec.ts": "describe('group', () => { test.skipIf(!x)(`AC3 works`, () => {}); });",
    };
    expect(acRepo(setup(), "- AC1: a\n- AC2: b", files).status).toBe(0);
  });
  it("AC1: an AC comment in a migration does not count", () => {
    const files = {
      "supabase/migrations/20260101000000_a.sql": "-- AC1 covered here",
      "src/a.test.ts": 'it("other", () => {});',
    };
    expect(acRepo(setup(), "- AC1: a", files).stdout).toContain(miss);
  });
  it("AC1: SQL counts only as a quoted description under supabase/tests/", () => {
    const quoted = "select ok(true, 'AC1: works');";
    expect(acRepo(setup(), "- AC1: a", { "supabase/tests/a.test.sql": quoted }).status).toBe(0);
    expect(
      acRepo(setup(), "- AC1: a", { "supabase/tests/a.test.sql": "-- AC1\nselect ok(true);" })
        .stdout,
    ).toContain(miss);
    expect(acRepo(setup(), "- AC1: a", { "supabase/other/a.sql": quoted }).stdout).toContain(miss);
  });
});

describe("a switched-off test fails the gates", () => {
  const run = (call: string, before: Record<string, string> = {}) => {
    const c = setup();
    bins(c);
    return gates(
      c,
      repo(c, before, { "src/a.test.ts": `${before["src/a.test.ts"] ?? ""}\n${off(call)}` }),
    );
  };
  it("AC2: an added skip, only, todo or fixme fails", () => {
    for (const call of ["skip", "only", "todo", "fixme"]) {
      const r = run(call);
      expect(r.code, call).toBe(1);
      expect(r.out).toContain("src/a.test.ts switches a test off or focuses one");
    }
  });
  it("AC2: skipIf(!stack) stays allowed", () => {
    expect(run("skipIf(!stack)").code).toBe(0);
  });
  it("AC2: a skip that was already there is not added by this branch", () => {
    const before = { "src/a.test.ts": off("skip") };
    const c = setup();
    bins(c);
    expect(gates(c, repo(c, before, { "src/b.ts": "x" })).code).toBe(0);
  });
  it("AC2: a pgTAP skip fails too", () => {
    const c = setup();
    bins(c);
    const r = gates(
      c,
      repo(c, {}, { "supabase/tests/a.test.sql": ["select", "skip(1, 'later');"].join(" ") }),
    );
    expect(r.code).toBe(1);
  });
});

describe("a UI ticket needs a browser spec", () => {
  const test = { "src/a.test.ts": 'it("AC1: x", () => {});' };
  const spec = { ...test, "tests/e2e/a.spec.ts": 'test("AC1: y", () => {});' };
  const need = "FAIL: this ticket needs a Playwright spec";
  it("AC3: ui=1 without a tests/e2e spec fails, with one passes", () => {
    expect(acRepo(setup(), "- AC1: a", test, { ui: "1" }).stdout).toContain(need);
    expect(acRepo(setup(), "- AC1: a", spec, { ui: "1" }).status).toBe(0);
  });
  it("AC3: a test plan that names Playwright needs a spec even when ui=0", () => {
    const body =
      "- AC1: a\n\n## Test plan\n- Playwright: sign in and see the list\n\n## Risk\nnormal";
    expect(acRepo(setup(), body, test, { ui: "0" }).stdout).toContain(need);
    expect(acRepo(setup(), body, spec, { ui: "0" }).status).toBe(0);
  });
  it("AC3: Playwright named outside the test plan does not count", () => {
    const body = "- AC1: a\n\n## Goal\nPlaywright is mentioned here.\n\n## Test plan\n- unit tests";
    expect(acRepo(setup(), body, test, { ui: "0" }).status).toBe(0);
  });
});

describe("the schema guard is a guardrail file", () => {
  const stack = spawnSync("supabase", ["status"], { encoding: "utf8" }).status === 0;
  it.skipIf(!stack && process.env.REQUIRE_STACK !== "1")(
    "AC4: schema_guard.test.sql passes on this schema and catches an offender for each rule",
    () => {
      const r = spawnSync("supabase", ["test", "db", "supabase/tests/schema_guard.test.sql"], {
        encoding: "utf8",
      });
      expect(r.stdout + r.stderr).toContain("Result: PASS");
    },
    120_000,
  );
  it("AC5: checks.sh reports a branch that edits the guard file", () => {
    const c = setup();
    bins(c);
    const wt = repo(
      c,
      { "supabase/tests/schema_guard.test.sql": "select 1;" },
      { "supabase/tests/schema_guard.test.sql": "select 2;" },
    );
    const r = spawnSync("bash", [resolve("engine/checks.sh"), wt, "5"], {
      encoding: "utf8",
      env: {
        ...gitEnv,
        PATH: `${join(c.dir, "bin")}:${process.env.PATH ?? ""}`,
        LOG: join(c.dir, "calls"),
        FACTORY_ROOT: c.root,
      },
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL: guardrail files are human-only");
  });
  it("AC5: a factory session cannot edit the guard file, an interactive one can", () => {
    const hook = resolve("examples/nextjs-supabase/hooks/claude/block-dangerous.sh");
    const input = JSON.stringify({
      tool_name: "Edit",
      tool_input: { file_path: "/w/supabase/tests/schema_guard.test.sql" },
    });
    const run = (env: Record<string, string>) =>
      spawnSync("bash", [hook], { input, encoding: "utf8", env: { ...gitEnv, ...env } });
    expect(run({ FACTORY_RUN: "1" }).status).toBe(2);
    expect(run({ FACTORY_RUN: "" }).status).toBe(0);
  });
});
