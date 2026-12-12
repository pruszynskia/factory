import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module without types
import { handle } from "../engine/chat/commands.mjs";
// @ts-expect-error plain ESM module without types
import { advance, answer, gateOf, newPlan } from "../engine/plan/flow.mjs";
// @ts-expect-error plain ESM module without types
import { createAll } from "../engine/plan/github.mjs";
// @ts-expect-error plain ESM module without types
import { issueBody, order, validatePlan, validateResearch } from "../engine/plan/model.mjs";

// Planning: an idea becomes issues, with questions on the way and nothing created before approval.
const research = {
  summary: "Habit apps are crowded but none is built for ADHD.",
  competitors: [{ name: "HabitOne", url: "https://example.com", pricing: "$4.99/month", model: "subscription", strengths: ["polish"], weaknesses: ["guilt streaks"] }],
  gaps: ["streaks punish a missed day"],
  differentiators: [{ title: "Forgiving streaks", why: "users quit after one miss" }],
  businessModels: [
    { id: "freemium", label: "Freemium", why: "low friction", fit: "high", pricing: [{ id: "free-plus", label: "Free, Pro $3.99/month" }] },
    { id: "one-time", label: "One-time", why: "no subscription fatigue", fit: "medium", pricing: [{ id: "low", label: "$9.99" }, { id: "market", label: "$19.99" }] },
  ],
  recommended: { model: "freemium", pricing: "free-plus" },
  sources: ["https://example.com"],
};
const plan = (n = 3) => ({
  title: "Calm habits",
  summary: "A forgiving habit tracker.",
  app: { name: "calm-habits", description: "Habit tracker without guilt" },
  milestones: [{ key: "mvp", name: "MVP", goal: "usable" }, { key: "diff", name: "Differentiators", goal: "stand out" }],
  issues: [
    { key: "scaffold", title: "Scaffold the app", milestone: "mvp", goal: "A running app.", acceptance: ["Given a clone when I run it then it starts"] },
    { key: "habits", title: "Add and list habits", milestone: "mvp", goal: "Track habits.", acceptance: ["Given no habits when I add one then it is listed", "AC2: Given 3 habits then 3 rows"], blockedBy: ["scaffold"] },
    ...(n > 2 ? [{ key: "forgive", title: "Forgiving streaks", milestone: "diff", goal: "A miss does not reset.", acceptance: ["Given 1 missed day then the streak holds"], blockedBy: ["habits"], labels: ["differentiator"], risk: "normal" }] : []),
  ],
});

function ctxFor(over: Record<string, unknown> = {}) {
  const state = mkdtempSync(join(tmpdir(), "plan-"));
  const dir = join(state, "plans");
  mkdirSync(dir, { recursive: true });
  const calls: string[][] = [];
  const said: string[] = [];
  const stages: string[] = [];
  const ctx = {
    state, dir, repo: "me/host", owner: "me", parent: state, searches: 12, maxIssues: 40, said, calls, stages,
    say: (t: string) => said.push(t),
    gh: (args: string[]) => (calls.push(args), args[0] === "project" && args[1] === "create" ? JSON.stringify({ number: 4, url: "https://github.com/users/me/projects/4" }) : args[0] === "issue" ? `https://github.com/${args[args.indexOf("-R") + 1]}/issues/${String(100 + calls.length)}` : ""),
    git: () => undefined, factoryInit: () => undefined, save: (st: { id: string }) => writeFileSync(join(dir, `${st.id}-state.json`), JSON.stringify(st)),
    agent: (id: string, stage: string) => { stages.push(stage); writeFileSync(join(dir, `${id}-${stage === "research" ? "research" : "plan"}.json`), JSON.stringify(stage === "research" ? research : plan())); },
    ...over,
  };
  return ctx;
}

describe("plan validation", () => {
  it("accepts a good research and plan", () => {
    expect(validateResearch(research)).toEqual([]);
    expect(validatePlan(plan(), { kind: "app" })).toEqual([]);
  });
  it("rejects research with one business model or a bad recommendation", () => {
    expect(validateResearch({ ...research, businessModels: [research.businessModels[0]] }).join()).toContain("at least two");
    expect(validateResearch({ ...research, recommended: { model: "nope", pricing: "x" } }).join()).toContain("recommended.model");
    expect(validateResearch({ ...research, recommended: { model: "freemium", pricing: "x" } }).join()).toContain("recommended.pricing");
  });
  it("rejects unknown milestones, missing criteria, unknown blockers, cycles and too many issues", () => {
    const p = plan();
    expect(validatePlan({ ...p, issues: [{ ...p.issues[0], milestone: "zzz" }] }, { kind: "app" }).join()).toContain("milestone must be one of");
    expect(validatePlan({ ...p, issues: [{ ...p.issues[0], acceptance: [] }] }, { kind: "app" }).join()).toContain("acceptance");
    expect(validatePlan({ ...p, issues: [{ ...p.issues[0], blockedBy: ["ghost"] }] }, { kind: "app" }).join()).toContain("not another issue");
    const loop = [{ ...p.issues[0], blockedBy: ["habits"] }, p.issues[1]];
    expect(validatePlan({ ...p, issues: loop }, { kind: "app" }).join()).toContain("cycle");
    expect(validatePlan(p, { kind: "app", max: 2 }).join()).toContain("limit of 2");
    expect(validatePlan({ ...p, app: { name: "Bad Name" } }, { kind: "app" }).join()).toContain("app.name");
    expect(validatePlan({ ...p, app: undefined }, { kind: "feature" })).toEqual([]);
  });
  it("orders blockers first and writes the ticket text with AC numbers and blocker refs", () => {
    const p = plan();
    expect(order([...p.issues].reverse()).map((i: { key: string }) => i.key)).toEqual(["scaffold", "habits", "forgive"]);
    const body = issueBody(p.issues[1], "abc123", { scaffold: 7 });
    expect(body).toContain("## Acceptance criteria\n- AC1: Given no habits");
    expect(body).toContain("- AC2: Given 3 habits then 3 rows");
    expect(body).toContain("## Blocked by\n- #7");
    expect(body).toContain("<!-- factory:plan:abc123:habits -->");
  });
});

describe("plan flow", () => {
  it("asks the app questions in order, runs research only after yes, and creates nothing before approval", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "a habit tracker for people with ADHD", kind: "app" });
    const seen: string[] = [];
    for (const [g, v] of [["repo", "private"], ["stack", "generic"], ["research", "yes"], ["model", "freemium"], ["pricing", "free-plus"]]) {
      const r = await advance(ctx, st);
      seen.push(r.gate.id);
      expect(r.gate.id).toBe(g);
      answer(ctx, st, g, v);
    }
    expect(ctx.stages).toEqual(["research"]);
    const r = await advance(ctx, st);
    expect(ctx.stages).toEqual(["research", "roadmap"]);
    expect(r.gate.id).toBe("approve");
    expect(r.gate.note).toContain("3 issues");
    expect(ctx.calls).toEqual([]);
  });
  it("offers the researched models, with the recommendation, and rejects an answer the gate did not offer", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "a habit tracker for people with ADHD", kind: "app" });
    for (const [g, v] of [["repo", "private"], ["stack", "generic"], ["research", "yes"]]) { await advance(ctx, st); answer(ctx, st, g, v); }
    const { gate } = await advance(ctx, st);
    expect(gate.id).toBe("model");
    expect(gate.options.map((o: string[]) => o[0])).toEqual(["freemium", "one-time"]);
    expect(gate.recommended).toBe("freemium");
    expect(gate.note).toContain("HabitOne");
    expect(() => answer(ctx, st, "model", "barter")).toThrow(/not one of/);
    expect(() => answer(ctx, st, "pricing", "x")).toThrow(/waiting on "model"/);
  });
  it("skips the research question and its cost when the same idea was researched", async () => {
    const ctx = ctxFor();
    const idea = "a habit tracker for people with ADHD";
    for (const n of [1, 2]) {
      const st = newPlan(ctx, { idea, kind: "app" });
      answer(ctx, st, "repo", "existing");
      const r = await advance(ctx, st);
      if (n === 1) { expect(r.gate.id).toBe("research"); answer(ctx, st, "research", "yes"); await advance(ctx, st); }
      else { expect(r.gate.id).toBe("model"); expect(ctx.stages).toEqual(["research"]); }
    }
  });
  it("does no research when you skip it, and offers default business models", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "a habit tracker for people with ADHD", kind: "app" });
    answer(ctx, st, "repo", "existing");
    await advance(ctx, st);
    answer(ctx, st, "research", "no");
    const { gate } = await advance(ctx, st);
    expect(gate.id).toBe("model");
    expect(gate.options.length).toBeGreaterThan(2);
    expect(ctx.stages).toEqual([]);
  });
  it("revises the plan with your changes, at most three times", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    expect((await advance(ctx, st)).gate.id).toBe("approve");
    expect(() => answer(ctx, st, "approve", "changes")).toThrow(/say what should change/);
    answer(ctx, st, "approve", "changes", "split the export in two");
    expect((await advance(ctx, st)).gate.id).toBe("approve");
    expect(ctx.stages).toEqual(["roadmap", "roadmap"]);
    expect(readFileSync(join(ctx.dir, `${st.id}-roadmap.prompt.md`), "utf8")).toContain("split the export in two");
    for (const t of ["a", "b"]) { answer(ctx, st, "approve", "changes", t); await advance(ctx, st); }
    expect(() => answer(ctx, st, "approve", "changes", "again")).toThrow(/already revised/);
  });
  it("retries once when the agent writes an invalid plan, then gives up with the reason", async () => {
    let n = 0;
    const ctx = ctxFor({ agent: (id: string, stage: string) => { n++; ctx.stages.push(stage); writeFileSync(join(ctx.dir, `${id}-plan.json`), JSON.stringify({ title: "x" })); } });
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    await expect(advance(ctx, st)).rejects.toThrow(/roadmap was not usable: summary missing/);
    expect(n).toBe(2);
    expect(readFileSync(join(ctx.dir, `${st.id}-roadmap.prompt.md`), "utf8")).toContain("Your last answer was rejected");
  });
  it("cancel creates nothing", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    await advance(ctx, st);
    answer(ctx, st, "approve", "cancel");
    expect((await advance(ctx, st)).cancelled).toBe(true);
    expect(ctx.calls).toEqual([]);
  });
});

describe("plan creation", () => {
  it("creates the repo, project, labels, milestones, issues in order and a roadmap, and adds each issue to the project", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "a habit tracker", kind: "app" });
    st.answers = { repo: "private", stack: "generic", research: "no", model: "freemium", pricing: "free-plus", approve: "create" };
    const res = await createAll(ctx, st, plan());
    const joined = ctx.calls.map((c: string[]) => c.join(" "));
    expect(joined[0]).toContain("repo create me/calm-habits --private");
    expect(joined.some((c: string) => c.startsWith("project create --owner me"))).toBe(true);
    expect(joined.filter((c: string) => c.startsWith("label create")).length).toBe(3);
    expect(joined.filter((c: string) => c.startsWith("api repos/me/calm-habits/milestones")).length).toBe(2);
    const created = ctx.calls.filter((c: string[]) => c[0] === "issue" && c[1] === "create" && !c.includes("roadmap"));
    expect(created.map((c: string[]) => c[c.indexOf("--title") + 1])).toEqual(["Scaffold the app", "Add and list habits", "Forgiving streaks"]);
    expect(joined.filter((c: string) => c.startsWith("project item-add 4")).length).toBe(3);
    expect(res.issues).toBe(3);
    expect(res.roadmap).toContain("/issues/");
  });
  it("resumes after a failure without creating anything twice", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    st.answers = { approve: "create" };
    let failAt = 4;
    const real = ctx.gh;
    ctx.gh = (a: string[], i?: string) => { if (a[0] === "issue" && --failAt === 0) throw new Error("network"); return real(a, i); };
    await expect(createAll(ctx, st, plan())).rejects.toThrow("network");
    const done = Object.keys(st.created.issues);
    expect(done.length).toBeGreaterThan(0);
    ctx.gh = real;
    ctx.calls.length = 0;
    await createAll(ctx, st, plan());
    const again = ctx.calls.filter((c: string[]) => c[0] === "issue" && !c.includes("roadmap")).map((c: string[]) => c[c.indexOf("--title") + 1]);
    expect(again.length).toBe(3 - done.length);
    expect(ctx.calls.some((c: string[]) => c[0] === "label")).toBe(false);
  });
  it("a feature plan makes no repo and no project unless asked", async () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    st.answers = { approve: "create" };
    await createAll(ctx, st, plan(2));
    expect(ctx.calls.some((c: string[]) => c[0] === "repo" || c[0] === "project")).toBe(false);
    const st2 = newPlan(ctx, { idea: "export the report as PDF too", kind: "feature" });
    st2.answers = { approve: "createproject" };
    await createAll(ctx, st2, plan(2));
    expect(ctx.calls.some((c: string[]) => c[0] === "project" && c[1] === "create")).toBe(true);
  });
  it("gateOf on a finished answer set has no question", () => {
    const ctx = ctxFor();
    const st = newPlan(ctx, { idea: "export the report as PDF", kind: "feature" });
    expect(gateOf(ctx, st)).toBe(null);
  });
});

describe("plan CLI", () => {
  const CLI = resolve("engine/plan/cli.mjs");
  function sandbox() {
    const dir = mkdtempSync(join(tmpdir(), "plan-cli-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\necho "$*" >>"${dir}/gh.log"\ncase "$1 $2" in "project create") echo '{"number":9,"url":"https://github.com/users/me/projects/9"}';; "issue create") echo "https://github.com/$4/issues/$RANDOM";; "api user") echo me;; esac\n`);
    chmodSync(join(bin, "gh"), 0o755);
    // a stand-in for factory.sh plan-agent: writes what the real agent would
    writeFileSync(join(dir, "plan-r.json"), JSON.stringify(plan()));
    writeFileSync(join(dir, "factory.sh"), `#!/usr/bin/env bash\n[ "$1" = plan-agent ] || exit 2\ncp "${dir}/plan-r.json" "${dir}/state/plans/$2-plan.json"\n`);
    mkdirSync(join(dir, "state", "plans"), { recursive: true });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_STATE: join(dir, "state"), FACTORY_ROOT: dir, PLAN_REPO: "me/host", PLAN_FACTORY: join(dir, "factory.sh") };
    return { dir, run: (...a: string[]) => execFileSync("node", [CLI, ...a], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), log: () => (existsSync(join(dir, "gh.log")) ? readFileSync(join(dir, "gh.log"), "utf8") : "") };
  }
  it("stops at each question with --json, takes answers, and creates only after approve", () => {
    const s = sandbox();
    const first = JSON.parse(s.run("export the report as PDF", "--kind", "feature", "--json").split("\n").filter((l) => l.startsWith("{")).pop() as string);
    expect(first.gate.id).toBe("approve");
    expect(s.log()).toBe("");
    const out = s.run("answer", first.id, "approve", "create");
    expect(out).toContain("Created 3 issues in me/host");
    expect(s.log()).toContain("issue create -R me/host --title Scaffold the app");
    expect(s.log()).not.toContain("repo create");
  });
  it("--yes takes recommended answers but still waits at the approval", () => {
    const s = sandbox();
    const out = s.run("export the report as PDF", "--kind", "feature", "--yes");
    expect(out).toContain("waiting");
    expect(out).toContain("factory plan answer");
    expect(s.log()).toBe("");
  });
  it("imports a harness-written plan and rejects an invalid one with the reasons", () => {
    const s = sandbox();
    const id = (/Plan ([0-9a-f]{6}) started/.exec(s.run("export the report as PDF", "--kind", "feature", "--json")) as RegExpExecArray)[1];
    writeFileSync(join(s.dir, "bad.json"), JSON.stringify({ title: "x" }));
    expect(() => s.run("import", id, "plan", join(s.dir, "bad.json"))).toThrow(/not accepted/);
    writeFileSync(join(s.dir, "good.json"), JSON.stringify(plan(2)));
    expect(s.run("import", id, "plan", join(s.dir, "good.json"))).toContain("saved");
    expect(s.run("show", id)).toContain("waiting on: approve");
    expect(s.run("list")).toContain(id);
  });
});

describe("plan in the chat", () => {
  const fake = () => { const detached: string[][] = []; return { detached, run: () => ({ rc: 0, out: "" }), detach: (a: string[]) => detached.push(a) }; };
  it("has a menu entry, a kind picker and a dictation prompt", () => {
    const f = fake();
    const pick = handle({ button: "plan:start" }, f);
    expect(pick.buttons[0].map((b: string[]) => b[1])).toEqual(["plan:kind:app", "plan:kind:feature", "plan:kind:bug"]);
    expect(handle({ button: "plan:kind:app" }, f).text).toContain("PLAN app:");
    expect(handle({ text: "plan" }, f).text).toContain("What do you want to plan");
  });
  it("starts a plan from a reply to the prompt or from typed text, with the idea in a file, never an argument", () => {
    const f = fake();
    handle({ text: "a recipe app for students", replied: "🆕 PLAN app: describe the new app", thread: "t1" }, f);
    handle({ text: "plan feature export; rm -rf /", thread: "t2" }, f);
    expect(f.detached.length).toBe(2);
    for (const d of f.detached) { expect(d[0]).toBe("plan"); expect(d.join(" ")).not.toContain("recipe"); expect(d.join(" ")).not.toContain("rm -rf"); expect(d).toContain("--notify"); }
    expect(f.detached[0]).toContain("app");
    expect(f.detached[1]).toContain("feature");
  });
  it("relays button taps as answers, and asks for words on 'Needs changes'", () => {
    const f = fake();
    handle({ button: "plan:abc123:model:freemium" }, f);
    expect(f.detached[0]).toEqual(["plan", "answer", "abc123", "model", "freemium", "--notify"]);
    expect(handle({ button: "plan:abc123:approve:changes" }, f).text).toContain("PLAN abc123");
    expect(f.detached.length).toBe(1);
    handle({ text: "split it", replied: "Create this?\n\n(PLAN abc123: reply to this message to ask for changes)" }, f);
    expect(f.detached[1].slice(0, 5)).toEqual(["plan", "answer", "abc123", "approve", "changes"]);
    expect(handle({ button: "plan:zzz:model:x" }, f)).toBe(null);
    expect(handle({ button: "plan:abc123:model:a;b" }, f)).toBe(null);
  });
});
