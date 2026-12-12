#!/usr/bin/env node
// factory plan: turn an idea (a new app, a feature, a bug) into a roadmap and GitHub issues, after you approve.
//   plan "idea" [--kind app|feature|bug] [--repo private|public|existing] [--stack S] [--research yes|no]
//        [--model ID] [--pricing ID] [--create] [--yes] [--notify] [--thread KEY] [--idea-file F] [--json]
//   plan answer ID GATE VALUE [--text "..."|--text-file F]   plan next ID   plan show ID   plan list
//   plan cancel ID   plan import ID research|plan FILE   plan prompt ID research|roadmap   plan schema research|plan
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { advance, answer, gateOf, newPlan } from "./flow.mjs";
import { MAX_ISSUES, PLAN_SCHEMA, RESEARCH_SCHEMA, renderPlan, validatePlan, validateResearch } from "./model.mjs";
import { researchPrompt, roadmapPrompt } from "./prompts.mjs";
import { cachePut, cacheKey, fileOf, list, load, plansDir, readJson, save, stateDir, writeJson } from "./store.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) o._.push(argv[i]);
    else if (m[2] !== undefined) o[m[1]] = m[2];
    else if (["yes", "notify", "json", "create"].includes(m[1])) o[m[1]] = true;
    else o[m[1]] = argv[++i];
  }
  return o;
}

export function context(o, env = process.env) {
  const state = stateDir();
  const say = (text, buttons) => {
    process.stdout.write(`${text}\n`);
    if (o.notify) spawnSync("node", [join(HERE, "..", "chat", "notify.mjs"), ...(o.thread ? ["--thread", o.thread] : []), ...(buttons ? ["--buttons", JSON.stringify(buttons)] : []), text], { stdio: "ignore" });
  };
  const gh = (args, input) => {
    const r = spawnSync("gh", args, { input, encoding: "utf8", cwd: env.FACTORY_ROOT || process.cwd() });
    if (r.status !== 0) {
      const err = `${r.stderr ?? ""}`.trim();
      throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${err || "no output"}${/project/.test(err) && /scope/.test(err) ? " (run: gh auth refresh -s project)" : ""}`);
    }
    return r.stdout ?? "";
  };
  const root = env.FACTORY_ROOT || process.cwd();
  return {
    state,
    dir: plansDir(state),
    repo: env.PLAN_REPO ?? env.REPO ?? "",
    owner: o.owner ?? "",
    parent: o.dir ? resolve(o.dir) : dirname(root),
    searches: Number(env.PLAN_RESEARCH_SEARCHES ?? 12),
    maxIssues: Number(env.PLAN_MAX_ISSUES ?? MAX_ISSUES),
    say,
    gh,
    git: (dir, args) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${`${r.stderr}`.trim()}`);
    },
    factoryInit: (dir, stack) => {
      const bin = env.PLAN_FACTORY_BIN ?? join(HERE, "..", "..", "bin", "factory.mjs");
      if (!existsSync(bin)) return;
      const r = spawnSync("node", [bin, "init", "--yes", "--preset", stack], { cwd: dir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`factory init failed in ${dir}: ${`${r.stderr}${r.stdout}`.trim().slice(-300)}`);
    },
    save: (st) => save(plansDir(state), st),
    agent: (id, stage) => {
      const f = env.PLAN_FACTORY;
      if (!f || !existsSync(f)) throw new Error("no agent is set up here. Run `factory init` first, or write the file yourself and use `factory plan import`");
      const r = spawnSync("bash", [f, "plan-agent", id, stage], { stdio: ["ignore", "inherit", "inherit"] });
      if (r.status === 20) throw new Error("the agent's limit or budget is used up right now: try again later (`factory plan next " + id + "`)");
      if (r.status !== 0) throw new Error(`the agent run failed (exit ${String(r.status)}); see .factory/logs`);
    },
  };
}

const btn = (id, g) => g.options.map(([v, l]) => [l, `plan:${id}:${g.id}:${v}`.slice(0, 64)]);
const text = (st, g) => `${g.question}${g.note ? `\n\n${g.note}` : ""}${g.id === "approve" ? `\n\n(PLAN ${st.id}: reply to this message to ask for changes)` : ""}`;

async function ask(g) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(`\n${g.question}\n${g.note ? `${g.note}\n` : ""}`);
    g.options.forEach(([v, l], i) => process.stdout.write(`  ${String(i + 1)}) ${l}${v === g.recommended ? " (recommended)" : ""}\n`));
    for (;;) {
      const a = (await rl.question("> ")).trim();
      const hit = g.options[Number(a) - 1]?.[0] ?? g.options.find(([v]) => v === a)?.[0] ?? (!a ? g.recommended : undefined);
      if (!hit) continue;
      if (g.id === "approve" && hit === "changes") return [hit, (await rl.question("What should change? ")).trim()];
      return [hit];
    }
  } finally {
    rl.close();
  }
}

/** Run until a question needs the person (or the plan is done). */
export async function drive(ctx, st, o) {
  const pre = { repo: o.repo, stack: o.stack, research: o.research, model: o.model, pricing: o.pricing, approve: o.create ? "create" : undefined };
  for (;;) {
    let r;
    try {
      r = await advance(ctx, st);
    } catch (e) {
      ctx.say(`⚠️ Plan ${st.id}: ${e instanceof Error ? e.message : String(e)}\nResume with: factory plan next ${st.id}`, [["🔁 Try again", `plan:${st.id}:next`]]);
      process.exitCode = 1;
      return st;
    }
    if (r.cancelled) return ctx.say(`Plan ${st.id} cancelled. Nothing was created.`), st;
    if (r.done) {
      const d = r.done;
      ctx.say(`✅ Created ${String(d.issues)} issues in ${d.repo}${d.project ? " and a GitHub Project" : ""}.\nThe factory's Refiner writes the briefs; run it with: factory run${d.dir ? `\nNew repo cloned to ${d.dir}` : ""}`, [["🔗 Repo", d.repoUrl], ["🗺 Roadmap", d.roadmap], ...(d.project ? [["🗂 Project", d.project]] : [])]);
      return st;
    }
    const g = r.gate;
    const preset = g.id === "approve" ? pre.approve : g.id === "kind" ? undefined : pre[g.id];
    let pick = preset ? [preset] : null;
    if (!pick && o.yes && g.id !== "approve") pick = [g.recommended ?? g.options[0][0]];
    if (!pick && process.stdin.isTTY && !o.notify && !o.json) pick = await ask(g);
    if (!pick) {
      if (o.json) process.stdout.write(`${JSON.stringify({ id: st.id, gate: g })}\n`);
      else if (o.notify) ctx.say(text(st, g), btn(st.id, g));
      else process.stdout.write(`\nPlan ${st.id} is waiting.\n${text(st, g)}\n${g.options.map(([v, l]) => `  factory plan answer ${st.id} ${g.id} ${v}   # ${l}`).join("\n")}\n`);
      return st;
    }
    try {
      answer(ctx, st, g.id, pick[0], pick[1] ?? "");
    } catch (e) {
      ctx.say(`⚠️ ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
      return st;
    }
  }
}

const read = (o, key) => (o[`${key}-file`] ? readFileSync(o[`${key}-file`], "utf8") : (o[key] ?? ""));

export async function main(argv, env = process.env) {
  const o = parse(argv);
  const [cmd, ...rest] = o._;
  const ctx = context(o, env);
  const sub = new Set(["answer", "next", "show", "list", "cancel", "import", "prompt", "schema"]);
  if (!sub.has(cmd)) {
    const idea = o["idea-file"] ? readFileSync(o["idea-file"], "utf8") : o._.join(" ");
    if (o["idea-file"]) rmSync(o["idea-file"], { force: true });
    const st = newPlan(ctx, { idea, kind: o.kind, thread: o.thread });
    ctx.say(`Plan ${st.id} started.`);
    return drive(ctx, st, o);
  }
  if (cmd === "list") {
    for (const s of list(ctx.dir)) process.stdout.write(`${s.id}  ${s.status.padEnd(9)} ${String(s.kind ?? "?").padEnd(8)} ${s.idea.slice(0, 60).replace(/\s+/g, " ")}\n`);
    return;
  }
  if (cmd === "schema") return void process.stdout.write(`${rest[0] === "research" ? RESEARCH_SCHEMA : PLAN_SCHEMA}\n`);
  const st = load(ctx.dir, rest[0]);
  if (cmd === "show") {
    const g = gateOf(ctx, st);
    const p = readJson(fileOf(ctx.dir, st.id, "plan.json"));
    process.stdout.write(`${p?.title ? renderPlan(p, st) : st.idea}\n\nstatus: ${st.status}${g ? `, waiting on: ${g.id}` : ""}\n`);
    return;
  }
  if (cmd === "cancel") return (st.status = "cancelled"), save(ctx.dir, st), void ctx.say(`Plan ${st.id} cancelled. Nothing was created.`);
  if (cmd === "prompt") return void process.stdout.write(`${rest[1] === "research" ? researchPrompt(st, { searches: ctx.searches }) : roadmapPrompt(st, { research: readJson(fileOf(ctx.dir, st.id, "research.json")), max: ctx.maxIssues, repo: ctx.repo })}\n`);
  if (cmd === "import") {
    const [, stage, file] = rest;
    const data = JSON.parse(readFileSync(file, "utf8"));
    const errs = stage === "research" ? validateResearch(data) : stage === "plan" ? validatePlan(data, { kind: st.kind, max: ctx.maxIssues }) : ["stage is research or plan"];
    if (errs.length) throw new Error(`not accepted:\n- ${errs.join("\n- ")}`);
    writeJson(fileOf(ctx.dir, st.id, stage === "plan" ? "plan.json" : "research.json"), data);
    if (stage === "research") cachePut(ctx.state, cacheKey(st.idea), data);
    process.stdout.write(`${stage} saved for plan ${st.id}\n`);
    return;
  }
  if (cmd === "answer") {
    answer(ctx, st, rest[1], rest[2], read(o, "text"));
  }
  if (!ctx.repo && st.kind !== "app") process.stderr.write("warning: no repo known (set PLAN_REPO or run inside the project)\n");
  return drive(ctx, st, { ...o, repo: undefined, stack: undefined, research: undefined, model: undefined, pricing: undefined, create: false });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`factory plan: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  });
}
