// What a plan is: validation of what the agent writes, the ticket text, and the summaries the person reads.
const KEY = /^[a-z0-9][a-z0-9-]{0,23}$/;
const LABEL = /^[\w .:-]{1,40}$/;
export const MAX_ISSUES = 40;
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 39);
const str = (v, max = 400) => typeof v === "string" && v.trim() !== "" && v.length <= max;
const strs = (v, max = 400) => Array.isArray(v) && v.every((x) => str(x, max));

export const RESEARCH_SCHEMA = `{
  "summary": "3-5 sentences: the market and where the opening is",
  "competitors": [{ "name": "", "url": "https://", "pricing": "what it costs, or unknown", "model": "business model", "strengths": [""], "weaknesses": [""] }],
  "gaps": ["what users of these apps are not getting"],
  "differentiators": [{ "title": "", "why": "why it would win users" }],
  "businessModels": [{ "id": "kebab-id", "label": "", "why": "", "fit": "high|medium|low",
                       "pricing": [{ "id": "kebab-id", "label": "e.g. $4.99 / month, free tier with 3 projects" }] }],
  "recommended": { "model": "a businessModels id", "pricing": "one of its pricing ids" },
  "sources": ["https://"]
}`;
export const PLAN_SCHEMA = `{
  "title": "the plan's name",
  "summary": "2-4 sentences",
  "app": { "name": "kebab-case repo name", "description": "one line" },      // new apps only
  "milestones": [{ "key": "mvp", "name": "MVP", "goal": "one line" }],
  "issues": [{
    "key": "kebab-key", "title": "short, imperative", "milestone": "a milestone key",
    "goal": "one or two sentences: what the user can do after this",
    "scope": "what is in (optional)",
    "acceptance": ["Given ... when ... then ...", "..."],
    "blockedBy": ["keys of issues that must be done first"],
    "labels": ["optional extra labels, e.g. differentiator"],
    "risk": "normal | high"
  }]
}`;

export function validateResearch(r) {
  const e = [];
  if (!r || typeof r !== "object") return ["not a JSON object"];
  if (!str(r.summary, 1500)) e.push("summary missing");
  if (!Array.isArray(r.competitors) || r.competitors.length < 1) e.push("competitors: at least one");
  else r.competitors.forEach((c, i) => str(c?.name, 80) && str(c?.pricing, 200) || e.push(`competitors[${String(i)}]: name and pricing are required`));
  if (!strs(r.gaps ?? [], 300) || !r.gaps?.length) e.push("gaps: at least one string");
  if (!Array.isArray(r.differentiators) || !r.differentiators.length || !r.differentiators.every((d) => str(d?.title, 120))) e.push("differentiators: at least one with a title");
  const ms = Array.isArray(r.businessModels) ? r.businessModels : [];
  if (ms.length < 2) e.push("businessModels: at least two to choose from");
  ms.forEach((m, i) => {
    if (!KEY.test(m?.id ?? "") || !str(m?.label, 80)) e.push(`businessModels[${String(i)}]: id (kebab-case) and label are required`);
    else if (!Array.isArray(m.pricing) || !m.pricing.length || !m.pricing.every((p) => KEY.test(p?.id ?? "") && str(p?.label, 120))) e.push(`businessModels[${String(i)}] (${m.id}): pricing needs at least one {id, label}`);
  });
  const rec = ms.find((m) => m?.id === r.recommended?.model);
  if (!rec) e.push("recommended.model must be one of the businessModels ids");
  else if (!rec.pricing?.some?.((p) => p.id === r.recommended?.pricing)) e.push("recommended.pricing must be one of that model's pricing ids");
  return e;
}

export function validatePlan(p, { kind, max = MAX_ISSUES } = {}) {
  const e = [];
  if (!p || typeof p !== "object") return ["not a JSON object"];
  if (!str(p.title, 120)) e.push("title missing");
  if (!str(p.summary, 1500)) e.push("summary missing");
  if (kind === "app" && !/^[a-z0-9][a-z0-9-]{1,38}$/.test(p.app?.name ?? "")) e.push("app.name must be a kebab-case repo name");
  const ms = Array.isArray(p.milestones) ? p.milestones : [];
  if (!ms.length || !ms.every((m) => KEY.test(m?.key ?? "") && str(m?.name, 80))) e.push("milestones: at least one with a key and a name");
  const mkeys = new Set(ms.map((m) => m?.key));
  const issues = Array.isArray(p.issues) ? p.issues : [];
  if (!issues.length) e.push("issues: at least one");
  if (issues.length > max) e.push(`issues: ${String(issues.length)} is more than the limit of ${String(max)}`);
  const keys = new Set();
  issues.forEach((it, i) => {
    const at = `issues[${String(i)}]${it?.key ? ` (${it.key})` : ""}`;
    if (!KEY.test(it?.key ?? "")) return void e.push(`${at}: key must be kebab-case, 24 characters at most`);
    if (keys.has(it.key)) e.push(`${at}: duplicate key`);
    keys.add(it.key);
    if (!str(it.title, 90)) e.push(`${at}: title is required, 90 characters at most`);
    if (!mkeys.has(it.milestone)) e.push(`${at}: milestone must be one of ${[...mkeys].join(", ")}`);
    if (!str(it.goal, 600)) e.push(`${at}: goal is required`);
    if (!Array.isArray(it.acceptance) || !it.acceptance.length || !strs(it.acceptance, 400)) e.push(`${at}: acceptance needs at least one criterion`);
    if (it.scope !== undefined && !str(it.scope, 600)) e.push(`${at}: scope must be a short string`);
    if (it.labels !== undefined && !(Array.isArray(it.labels) && it.labels.every((l) => LABEL.test(l)))) e.push(`${at}: labels must be short plain names`);
    if (it.risk !== undefined && !["normal", "high"].includes(it.risk)) e.push(`${at}: risk is normal or high`);
  });
  for (const it of issues) for (const b of it.blockedBy ?? []) if (!keys.has(b) || b === it.key) e.push(`${it.key}: blockedBy "${b}" is not another issue`);
  if (!e.length && order(issues) === null) e.push("blockedBy has a cycle");
  return e;
}

/** Issues in an order where every blocker comes first, or null when blockedBy loops. */
export function order(issues) {
  const done = new Set();
  const out = [];
  let left = [...issues];
  while (left.length) {
    const ready = left.filter((i) => (i.blockedBy ?? []).every((b) => done.has(b)));
    if (!ready.length) return null;
    for (const i of ready) (done.add(i.key), out.push(i));
    left = left.filter((i) => !done.has(i.key));
  }
  return out;
}

/** The issue text: the first half of a brief. The Refiner (needs-triage) completes it. nums maps a key to its issue number. */
export function issueBody(it, planId, nums = {}) {
  const ac = it.acceptance.map((a, n) => (/^AC\d+:/.test(a) ? a : `AC${String(n + 1)}: ${a}`));
  const blockers = (it.blockedBy ?? []).filter((b) => nums[b]).map((b) => `- #${String(nums[b])}`);
  return [
    `## Goal\n${it.goal}`,
    it.scope ? `## Scope\n${it.scope}` : "",
    `## Acceptance criteria\n${ac.map((a) => `- ${a}`).join("\n")}`,
    `Risk: ${it.risk ?? "normal"}`,
    blockers.length ? `## Blocked by\n${blockers.join("\n")}` : "",
    `<!-- factory:plan:${planId}:${it.key} -->`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function renderResearch(r) {
  const top = r.competitors.slice(0, 4).map((c) => `• ${c.name}: ${c.pricing}`).join("\n");
  return [
    r.summary,
    `\nCompetitors\n${top}`,
    `\nGaps\n${r.gaps.slice(0, 3).map((g) => `• ${g}`).join("\n")}`,
    `\nHow you could stand out\n${r.differentiators.slice(0, 3).map((d) => `• ${d.title}`).join("\n")}`,
  ].join("\n");
}

export function renderPlan(p, st, shown = 25) {
  const by = new Map(p.milestones.map((m) => [m.key, []]));
  for (const i of p.issues) by.get(i.milestone)?.push(i);
  const lines = [];
  let n = 0;
  for (const m of p.milestones) {
    lines.push(`\n${m.name} (${String(by.get(m.key).length)}): ${m.goal ?? ""}`.trimEnd());
    for (const i of by.get(m.key)) lines.push(++n <= shown ? `  • ${i.title}${i.labels?.includes("differentiator") ? " ⭐" : ""}` : "");
  }
  const more = p.issues.length - shown;
  const what = st.kind === "app" ? (st.answers.repo === "existing" ? "in this project's repo" : `a new ${String(st.answers.repo)} repo ${p.app?.name ?? ""}, set up with the factory`) : "in this project's repo";
  return [
    `${p.title}\n${p.summary}`,
    `\nWill create ${what}, ${String(p.milestones.length)} milestones and ${String(p.issues.length)} issues (all start as needs-triage; the factory's Refiner writes the full briefs).`,
    ...lines.filter(Boolean),
    more > 0 ? `  …and ${String(more)} more` : "",
    st.answers.model ? `\nBusiness model: ${st.answers.model}, pricing: ${st.answers.pricing ?? "-"}` : "",
  ]
    .filter((l) => l !== "")
    .join("\n");
}
