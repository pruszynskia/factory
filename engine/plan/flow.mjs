// The plan's state machine. advance() runs what needs no decision and stops at the next question (a "gate"):
// the CLI asks it in the terminal, the chat shows it as buttons, a harness asks its user. Every answer is validated here.
import { mkdirSync, writeFileSync } from "node:fs";
import { createAll } from "./github.mjs";
import { renderPlan, renderResearch, validatePlan, validateResearch } from "./model.mjs";
import { researchPrompt, roadmapPrompt } from "./prompts.mjs";
import { cacheGet, cacheKey, cachePut, fileOf, newId, readJson, save, writeJson } from "./store.mjs";

export const KINDS = [["app", "🆕 New app"], ["feature", "✨ Feature"], ["bug", "🐞 Bug fix"]];
const DEFAULT_MODELS = [
  { id: "freemium", label: "Freemium", pricing: [{ id: "free-plus-pro", label: "Free tier, paid Pro plan" }, { id: "generous-free", label: "Generous free tier, small paid add-ons" }] },
  { id: "subscription", label: "Subscription", pricing: [{ id: "monthly", label: "Monthly plan" }, { id: "yearly-discount", label: "Monthly or yearly with a discount" }] },
  { id: "one-time", label: "One-time purchase", pricing: [{ id: "low", label: "Low price" }, { id: "market", label: "Market price" }, { id: "premium", label: "Premium price" }] },
  { id: "usage", label: "Pay per use", pricing: [{ id: "credits", label: "Credit packs" }, { id: "metered", label: "Metered billing" }] },
];
const MAX_REVISIONS = 3;
const opt = (list) => list.map((o) => (Array.isArray(o) ? o : [o.id, o.label]));

export function newPlan(ctx, { idea, kind, thread }) {
  if (!idea || idea.trim().length < 5) throw new Error("describe the idea in a sentence or more");
  if (idea.length > 6000) throw new Error("the idea is too long (6000 characters at most)");
  const st = { id: newId(), idea: idea.trim(), kind: kind ?? null, thread: thread ?? null, createdAt: new Date().toISOString(), answers: {}, revisions: 0, status: "open" };
  if (kind && !KINDS.some(([k]) => k === kind)) throw new Error("kind is app, feature or bug");
  save(ctx.dir, st);
  return st;
}

const research = (ctx, st) => readJson(fileOf(ctx.dir, st.id, "research.json"));
const plan = (ctx, st) => readJson(fileOf(ctx.dir, st.id, "plan.json"));
const modelsOf = (ctx, st) => research(ctx, st)?.businessModels ?? DEFAULT_MODELS;

/** The question the plan waits on, or null. */
export function gateOf(ctx, st) {
  const a = st.answers;
  if (!st.kind) return { id: "kind", question: "What do you want to plan?", options: KINDS, recommended: "app" };
  if (st.kind === "app") {
    if (!a.repo) return { id: "repo", question: "Where should the app live?", options: [["private", "🔒 New private repo"], ["public", "🌍 New public repo"], ["existing", `📁 This project's repo${ctx.repo ? ` (${ctx.repo})` : ""}`]], recommended: "private" };
    if (a.repo !== "existing" && !a.stack) return { id: "stack", question: "Which boilerplate?", options: [["generic", "Plain repo"], ["nextjs-supabase", "Next.js + Supabase"]], recommended: "generic" };
    if (!a.research && !research(ctx, st)?.summary)
      return { id: "research", question: "Run deep competitor research first?", note: `It searches the web (about ${String(ctx.searches)} searches), reads the best-selling similar apps and finds gaps and business models to choose from. It can use a lot of your agent budget; the result is saved and reused.`, options: [["yes", "🔎 Yes, research"], ["no", "⏭ Skip it"]], recommended: "yes" };
    if (a.research === "yes" && !research(ctx, st)?.summary) return null; // the research runs next
    if (!a.model) {
      const r = research(ctx, st);
      return { id: "model", question: "Which business model?", note: r ? renderResearch(r) : "", options: opt(modelsOf(ctx, st)), recommended: r?.recommended?.model };
    }
    if (!a.pricing) {
      const m = modelsOf(ctx, st).find((x) => x.id === a.model);
      return { id: "pricing", question: `Pricing for ${m?.label ?? a.model}?`, options: opt(m?.pricing ?? []), recommended: research(ctx, st)?.recommended?.model === a.model ? research(ctx, st).recommended.pricing : undefined };
    }
  }
  if (!plan(ctx, st)) return null;
  if (!a.approve) {
    const create = st.kind === "app" ? [["create", `✅ Create ${a.repo === "existing" ? "project and issues" : "repo, project and issues"}`]] : [["create", "✅ Create the issues"], ["createproject", "🗂 Create issues + new Project"]];
    return { id: "approve", question: "Create this on GitHub?", note: renderPlan(plan(ctx, st), st), options: [...create, ["changes", "✏️ Needs changes"], ["cancel", "🚫 Cancel"]] };
  }
  return null;
}

/** Records an answer, rejecting anything the gate did not offer. */
export function answer(ctx, st, gateId, value, text = "") {
  const g = gateOf(ctx, st);
  if (!g || g.id !== gateId) throw new Error(g ? `the plan is waiting on "${g.id}", not "${gateId}"` : "the plan is not waiting on a question");
  if (!g.options.some(([v]) => v === value)) throw new Error(`"${value}" is not one of: ${g.options.map(([v]) => v).join(", ")}`);
  if (gateId === "approve" && value === "changes") {
    if (st.revisions >= MAX_REVISIONS) throw new Error(`already revised ${String(MAX_REVISIONS)} times: cancel, or create it and edit the issues on GitHub`);
    if (!text.trim()) throw new Error("say what should change");
    st.feedback = text.trim().slice(0, 2000);
    st.revisions++;
    writeFileSync(fileOf(ctx.dir, st.id, "plan.json"), "");
  } else if (gateId === "kind") st.kind = value;
  else st.answers[gateId] = value;
  save(ctx.dir, st);
  return st;
}

async function runStage(ctx, st, stage, validate) {
  const out = fileOf(ctx.dir, st.id, stage === "research" ? "research.json" : "plan.json");
  const base = stage === "research" ? researchPrompt(st, { searches: ctx.searches }) : roadmapPrompt(st, { research: research(ctx, st), max: ctx.maxIssues, repo: st.answers.repo === "existing" || st.kind !== "app" ? ctx.repo : "" });
  let errors = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    mkdirSync(ctx.dir, { recursive: true });
    writeFileSync(out, "");
    writeFileSync(fileOf(ctx.dir, st.id, `${stage}.prompt.md`), attempt ? `${base}\n\nYour last answer was rejected:\n${errors.map((e) => `- ${e}`).join("\n")}\nFix these and write the whole file again.` : base);
    await ctx.agent(st.id, stage);
    const data = readJson(out);
    errors = validate(data);
    if (!errors.length) return data;
  }
  throw new Error(`the agent's ${stage} was not usable: ${errors.slice(0, 4).join("; ")}`);
}

/** Do the next step. Returns {gate}, {done: summary} or {cancelled}. */
export async function advance(ctx, st) {
  for (;;) {
    st.status = "open";
    if (st.kind === "app" && (st.answers.stack || st.answers.repo === "existing") && !research(ctx, st)?.summary) {
      const hit = st.answers.research !== "no" && cacheGet(ctx.state, cacheKey(st.idea));
      if (hit && !validateResearch(hit.research).length) {
        writeJson(fileOf(ctx.dir, st.id, "research.json"), hit.research);
        ctx.say(`🔎 Reusing the saved research for this idea (${hit.savedAt.slice(0, 10)}), no cost.`);
        continue;
      }
    }
    const g = gateOf(ctx, st);
    if (g) return { gate: g };
    const a = st.answers;
    if (a.approve === "cancel") return (st.status = "cancelled"), save(ctx.dir, st), { cancelled: true };
    if (a.approve) {
      ctx.say("⏳ Creating on GitHub…");
      const result = await createAll(ctx, st, plan(ctx, st));
      st.status = "done";
      st.result = result;
      save(ctx.dir, st);
      return { done: result };
    }
    if (st.kind === "app" && a.research === "yes" && !research(ctx, st)?.summary) {
      ctx.say("🔎 Researching competitors. This takes a few minutes…");
      const r = await runStage(ctx, st, "research", validateResearch);
      writeJson(fileOf(ctx.dir, st.id, "research.json"), r);
      cachePut(ctx.state, cacheKey(st.idea), r);
    } else if (!plan(ctx, st)) {
      ctx.say("🗺 Writing the roadmap and issues…");
      const p = await runStage(ctx, st, "roadmap", (d) => validatePlan(d, { kind: st.kind, max: ctx.maxIssues }));
      writeJson(fileOf(ctx.dir, st.id, "plan.json"), p);
    } else return { gate: gateOf(ctx, st) };
    save(ctx.dir, st);
  }
}
