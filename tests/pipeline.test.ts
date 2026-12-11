import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calls, fixture, gitEnv, setup, sh, ticket, ticketField, type Ctx } from "./harness";

const writeRoot = (c: Ctx, rel: string, text: string) => {
  mkdirSync(join(c.root, rel, ".."), { recursive: true });
  writeFileSync(join(c.root, rel), text);
};

describe("review budget", () => {
  it("stops the review before it starts once the ticket's review runs cost the cap", () => {
    const c = setup();
    ticket(c, 7, { status: "active" });
    const row = (stage: string, usd: number, n = "7") =>
      JSON.stringify({ ticket: n, stage, est_cost_usd: usd });
    writeRoot(
      c,
      ".factory/runs.jsonl",
      [row("review", 1.6), row("review", 1.5), row("implement", 9), row("review", 5, "8")].join(
        "\n",
      ) + "\n",
    );
    expect(sh(c, "stage_review 7", { REVIEW_BUDGET_USD: "3" }).code).toBe(63);
    expect(ticketField(c, 7, "reason")).toContain("review budget spent");
  });
});

describe("one immediate retry", () => {
  const stubs = (c: Ctx, failTimes: number) =>
    `stage_claim(){ return 0; }; stage_checks(){ return 0; }; stage_review(){ return 0; }; stage_pr(){ return 0; }; stage_merge(){ return 0; }
quota_gate(){ return 0; }
stage_implement(){ local k; k=$(cat "${c.dir}/runs" 2>/dev/null || echo 0); echo $((k+1)) >"${c.dir}/runs"; [ $k -lt ${String(failTimes)} ] && { tset "$1" reason boom; return 32; }; return 0; }`;
  it("retries a failed stage once and carries on when the retry works", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    const r = sh(c, `${stubs(c, 1)}\ndo_ticket 5; echo "rc=$?"`);
    expect(r.out).toContain("rc=0");
    expect(ticketField(c, 5, "retried")).toBe("1");
    expect(ticketField(c, 5, "done_merge")).toBe("1");
  });
  it("gets stuck when the retry fails too, and never retries a second time", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    const r = sh(c, `${stubs(c, 9)}\ndo_ticket 5; echo "rc=$?"`, { RESCUE: "0" });
    expect(r.out).toContain("rc=30");
    expect(ticketField(c, 5, "status")).toBe("stuck");
    expect(existsSync(join(c.dir, "runs"))).toBe(true);
    expect(sh(c, "cat " + join(c.dir, "runs")).out.trim()).toBe("2");
  });
  it("does not retry a blocked ticket", () => {
    const c = setup();
    ticket(c, 5, { status: "active" });
    const r = sh(c, `${stubs(c, 9).replace("return 32", "return 34")}\ndo_ticket 5; echo "rc=$?"`, {
      RESCUE: "0",
    });
    expect(r.out).toContain("rc=30");
    expect(sh(c, "cat " + join(c.dir, "runs")).out.trim()).toBe("1");
  });
});

describe("Blocked by in the brief", () => {
  it("keeps an issue out of next_ticket while a ticket it names is open", () => {
    const c = setup();
    fixture(c, "list-ready-for-agent", [
      { number: 2, title: "B", labels: [] },
      { number: 3, title: "C", labels: [] },
    ]);
    fixture(c, "api-2", {});
    fixture(c, "api-3", {});
    fixture(c, "view-2", {
      body: "## Blocked by\n#9\n\n## Assumptions\n#1 is unrelated",
      state: "OPEN",
    });
    fixture(c, "view-3", { body: "## Blocked by\n#…\n", state: "OPEN" });
    fixture(c, "view-9", { state: "OPEN" });
    expect(sh(c, "next_ticket").out.trim()).toBe("3");
    fixture(c, "view-9", { state: "CLOSED" });
    expect(sh(c, "next_ticket").out.trim()).toBe("2");
  });
  it("ignores refs inside prose: only lines made of refs block", () => {
    const c = setup();
    fixture(c, "view-9", { state: "OPEN" });
    expect(
      sh(c, 'open_blockers "$(printf "## Blocked by\\n#9 for a real run only\\n")"').out.trim(),
    ).toBe("");
    expect(sh(c, 'open_blockers "$(printf "## Blocked by\\n- #9, #9\\n")"').out.trim()).toBe("#9");
  });
});

describe("UI flag", () => {
  const claim = (c: Ctx, labels: string[], body: string) => {
    fixture(c, "view-8", {
      number: 8,
      title: "T",
      body,
      labels: labels.map((name) => ({ name })),
      comments: [],
    });
    sh(c, "stage_claim 8");
    return ticketField(c, 8, "ui");
  };
  it("is set by the ui label or by screens under ## Design", () => {
    expect(claim(setup(), ["ui"], "## Design\nnone")).toBe("1");
    expect(claim(setup(), [], "## Design\n03, 12\n")).toBe("1");
  });
  it("is not set by paths or the word Playwright in the text", () => {
    expect(
      claim(
        setup(),
        [],
        "Touches src/app/api/x and src/components/y. Uses Playwright.\n## Design\nnone\n",
      ),
    ).toBe("0");
    expect(claim(setup(), [], "## Design\n`none`\n")).toBe("0");
  });
});

describe("ac_table", () => {
  it("lists only test files this branch changed that mention each AC", () => {
    const c = setup();
    const git = (cwd: string, ...a: string[]) =>
      execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();
    writeRoot(
      c,
      ".factory/issues/4.json",
      JSON.stringify({ body: "- AC1: a\n- AC2: b\n- AC10: c" }),
    );
    const wt = join(c.dir, "wt");
    mkdirSync(join(wt, "src"), { recursive: true });
    git(wt, "init", "-q", "-b", "main");
    writeFileSync(join(wt, "src", "old.test.ts"), 'it("AC2: old")');
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "base");
    git(wt, "update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(wt, "src", "a.test.ts"), 'it("AC1: x"); it("AC10: y")');
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "work");
    const out = sh(c, `ac_table 4 "${wt}"`).out;
    expect(out).toContain("| AC1 | src/a.test.ts |");
    expect(out).toContain("| AC2 | none |");
    expect(out).toContain("| AC10 | src/a.test.ts |");
    expect(out.indexOf("AC2")).toBeLessThan(out.indexOf("AC10"));
  });
});

describe("verify_main", () => {
  const git = (cwd: string, ...a: string[]) =>
    execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();
  const repo = (c: Ctx, pnpmLog: string) => {
    git(c.dir, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(c.dir, "clone", "-q", "origin.git", "root");
    git(c.root, "checkout", "-q", "-b", "main");
    writeFileSync(join(c.root, "a.txt"), "a");
    git(c.root, "add", "a.txt");
    git(c.root, "commit", "-q", "-m", "a");
    git(c.root, "push", "-q", "-u", "origin", "main");
    // fake pnpm: install works, check fails with the given log line
    writeFileSync(
      join(c.dir, "bin", "pnpm"),
      `#!/usr/bin/env bash\n[ "$1" = install ] && exit 0\necho "${pnpmLog}"; exit 1\n`,
      { mode: 0o755 },
    );
    ticket(c, 6, { status: "active", pr: "60" });
  };
  it("pauses instead of reverting when the failure is the environment", () => {
    const c = setup();
    repo(c, "Error: connect ECONNREFUSED 127.0.0.1:54322");
    expect(sh(c, "verify_main 6; echo rc=$?", { HOME: c.dir }).out).toContain("rc=0");
    expect(existsSync(join(c.root, ".factory", "PAUSE"))).toBe(true);
    expect(calls(c).some((l) => l.startsWith("issue create"))).toBe(false);
  });
});

describe("Opus-first recovery", () => {
  const stub = (c: Ctx) =>
    `run_agent_ui(){ echo "$1 model=$5 effort=\${FACTORY_EFFORT:-}" >>"${c.dir}/m"; return 0; }; LAST_OUT=/dev/null; record_run(){ :; }; limit_hit(){ return 1; }`;
  it("first implement uses the implement model; a resumed implement and the fixer start on Opus", () => {
    const c = setup();
    ticket(c, 3, { status: "active" });
    sh(
      c,
      `${stub(c)}\nstage_implement 3; tset 3 impl_sid x; stage_implement 3; run_fixer 3 "fix it"`,
      {
        MODEL_IMPL: "sonnet",
        MODEL_FIX: "opusX",
        EFFORT_FIX: "medium",
      },
    );
    const lines = sh(c, `cat "${c.dir}/m"`).out.trim().split("\n");
    expect(lines[0]).toContain("model=sonnet");
    expect(lines[1]).toContain("model=opusX effort=medium");
    expect(lines[2]).toContain("model=opusX effort=medium");
  });
});

describe("claim errors", () => {
  it("say why the claim failed: the install command's last lines and its log", () => {
    const c = setup();
    fixture(c, "view-8", { number: 8, title: "T", body: "## Acceptance criteria\n- AC1: a\n", labels: [], comments: [] });
    const r = sh(c, 'git(){ return 0; }; proj_install(){ echo "ERROR: pip: no such option -e"; return 1; }; mkdir -p "$(wt_of 8)"; stage_claim 8; echo rc=$?', { AUTO_ANSWER: "0" });
    expect(r.out).toContain("rc=1");
    const why = ticketField(c, 8, "reason");
    expect(why).toContain("install command failed");
    expect(why).toContain("install-8.log");
    expect(why).toContain("no such option -e");
  });
  it("say why when git cannot fetch main", () => {
    const c = setup();
    fixture(c, "view-8", { number: 8, title: "T", body: "## Acceptance criteria\n- AC1: a\n", labels: [], comments: [] });
    sh(c, 'git(){ [ "$3" = fetch ] && { echo "fatal: could not read from remote" >&2; return 128; }; return 0; }; stage_claim 8', { AUTO_ANSWER: "0" });
    expect(ticketField(c, 8, "reason")).toContain("git fetch origin main failed: fatal: could not read from remote");
  });
});
