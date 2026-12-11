import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, setup, sh, ticket, ticketField, type Ctx } from "./harness";

// prep_ticket: the factory, not the agent, brings env files and the local database in line with the worktree.

/** Worktree (not a git repo: refresh_base is a no-op) with the given migration files. */
function worktree(c: Ctx, n: number, migrations: string[] = []) {
  const wt = c.wt(n);
  mkdirSync(join(wt, "supabase", "migrations"), { recursive: true });
  for (const m of migrations) writeFileSync(join(wt, "supabase", "migrations", m), "-- sql");
  return wt;
}
/** fake `supabase` that logs its args and exits with `code` */
function fakeSupabase(c: Ctx, code = 0) {
  const f = join(c.dir, "bin", "supabase");
  writeFileSync(
    f,
    `#!/usr/bin/env bash\necho "$*" >>"${c.dir}/supabase.log"\nexit ${String(code)}\n`,
  );
  chmodSync(f, 0o755);
}
const supabaseCalls = (c: Ctx) => {
  const f = join(c.dir, "supabase.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
const applied = (versions: string[]) =>
  `ensure_docker(){ return 0; }; db_applied(){ printf '%s\\n' ${versions.map((v) => `' ${v}'`).join(" ")}; }`;

describe("prep_ticket: env files", () => {
  it("copies .env.local into a worktree that lacks it, then reports nothing to do", () => {
    const c = setup();
    ticket(c, 3, { status: "active" });
    const wt = worktree(c, 3);
    mkdirSync(c.root, { recursive: true });
    writeFileSync(join(c.root, ".env.local"), "A=1");
    const r = sh(c, `${applied([])}\nprep_ticket 3; echo rc=$?; prep_ticket 3; echo rc=$?`);
    expect(r.out).toContain("rc=2\nrc=0");
    expect(readFileSync(join(wt, ".env.local"), "utf8")).toBe("A=1");
  });

  it("refreshes a worktree copy that is older than the main checkout's", () => {
    const c = setup();
    ticket(c, 3, { status: "active" });
    const wt = worktree(c, 3);
    mkdirSync(c.root, { recursive: true });
    writeFileSync(join(wt, ".env.local"), "OLD=1");
    utimesSync(join(wt, ".env.local"), 1, 1);
    writeFileSync(join(c.root, ".env.local"), "NEW=1");
    sh(c, `${applied([])}\nprep_ticket 3`);
    expect(readFileSync(join(wt, ".env.local"), "utf8")).toBe("NEW=1");
  });
});

describe("prep_ticket: local database", () => {
  it("resets the stack when the worktree has a migration it has not applied (uncommitted counts)", () => {
    const c = setup();
    fakeSupabase(c);
    ticket(c, 4, { status: "active" });
    worktree(c, 4, ["20261101000000_a.sql", "20261108100000_logo.sql"]);
    const r = sh(c, `${applied(["20261101000000"])}\nprep_ticket 4; echo rc=$?`);
    expect(r.out).toContain("rc=2");
    expect(supabaseCalls(c)).toContain("db reset");
  });

  it("leaves a matching stack alone", () => {
    const c = setup();
    fakeSupabase(c);
    ticket(c, 4, { status: "active" });
    worktree(c, 4, ["20261101000000_a.sql"]);
    const r = sh(c, `${applied(["20261101000000"])}\nprep_ticket 4; echo rc=$?`);
    expect(r.out).toContain("rc=0");
    expect(supabaseCalls(c)).toBe("");
  });

  it("two migrations with one version and none of them this branch's own: returns 1, no reset, no pause", () => {
    const c = setup();
    fakeSupabase(c);
    ticket(c, 4, { status: "active" });
    worktree(c, 4, ["20261108100000_a.sql", "20261108100000_b.sql"]);
    const r = sh(c, `${applied([])}\nprep_ticket 4; echo rc=$?`);
    expect(r.out).toContain("rc=1");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(false);
    expect(ticketField(c, 4, "reason")).toContain("share version 20261108100000");
    expect(supabaseCalls(c)).toBe("");
  });

  it("a failed reset returns 3, sets the reason and pauses the factory", () => {
    const c = setup();
    fakeSupabase(c, 1);
    ticket(c, 4, { status: "active" });
    worktree(c, 4, ["20261101000000_a.sql"]);
    const r = sh(c, `${applied([])}\nprep_ticket 4; echo rc=$?`);
    expect(r.out).toContain("rc=3");
    expect(ticketField(c, 4, "reason")).toContain("database reset failed");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(true);
  });
});

describe("sessions get their own E2E port", () => {
  it("a non-UI session sees E2E_PORT from the factory range, never 3100", () => {
    const c = setup();
    ticket(c, 5, { status: "active", ui: "0" });
    const r = sh(
      c,
      `run_claude(){ echo "port=$E2E_PORT"; }\nrun_claude_ui 5 implement /tmp sid m 10 Read p`,
    );
    const port = Number(/port=(\d+)/.exec(r.out)?.[1]);
    expect(port).toBeGreaterThanOrEqual(3400);
    expect(port).toBeLessThan(3410);
  });
});

describe("record_run keeps denied commands", () => {
  it("stores the tool name plus the start of the denied command", () => {
    const c = setup();
    const out = join(c.dir, "out.json");
    writeFileSync(
      out,
      JSON.stringify({
        total_cost_usd: 0,
        permission_denials: [
          { tool_name: "Bash", tool_input: { command: "git fetch origin main" } },
          { tool_name: "mcp__playwright__browser_find", tool_input: {} },
        ],
      }),
    );
    sh(c, `LAST_OUT="${out}"; record_run 6 implement`);
    const row = JSON.parse(readFileSync(join(c.root, ".factory", "runs.jsonl"), "utf8")) as {
      denied: string[];
    };
    expect(row.denied).toEqual(["Bash git fetch origin main", "mcp__playwright__browser_find"]);
  });
});

describe("claim gate: numbered acceptance criteria", () => {
  const claim = (body: string) => {
    const c = setup();
    fixture(c, "view-8", { number: 8, title: "T", body, labels: [], comments: [] });
    return sh(c, "stage_claim 8; echo rc=$?", { AUTO_ANSWER: "0" }).out; // today's behaviour; AUTO_ANSWER=1 sends it back to triage (zero-question tests)
  };
  it("refuses a brief with no AC ids (code 37)", () => {
    expect(claim("## Acceptance criteria\n- the page works\n")).toContain("rc=37");
  });
  it("lets a brief with AC ids past the gate", () => {
    expect(claim("## Acceptance criteria\n- AC1: the page works\n")).not.toContain("rc=37");
  });
});
