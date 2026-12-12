// Creating things on GitHub, after the owner approved: the repo, the Project, labels, milestones, issues, a roadmap issue.
// Each step is recorded in st.created as it happens, so a failed run resumes where it stopped and never duplicates.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { issueBody, order } from "./model.mjs";

const README = (p) => `# ${p.app?.name ?? p.title}\n\n${p.app?.description ?? p.summary}\n\nBuilt with [factory](https://github.com/pruszynskia/factory): issues become reviewed pull requests.\n`;
const GITIGNORE = "node_modules/\n.env\n.env.*\n!.env.example\n.DS_Store\n.factory/logs/\n.factory/state/\n";
const STACK_NOTE = { "nextjs-supabase": "Next.js, TypeScript, pnpm and Supabase", generic: "any stack" };

/** ctx: { gh(args, input?) -> stdout, git(dir, args), factoryInit(dir, stack), repo, owner, save(st), say(text), parent (where new repos are cloned) } */
export async function createAll(ctx, st, plan) {
  const c = (st.created ??= { issues: {}, milestones: {}, labels: [] });
  const newRepo = st.kind === "app" && st.answers.repo !== "existing";
  const withProject = st.kind === "app" || st.answers.approve === "createproject";
  const step = async (name, fn) => {
    if (c[name]) return;
    c[name] = await fn();
    ctx.save(st);
  };

  const owner = ctx.owner || ctx.gh(["api", "user", "--jq", ".login"]).trim();
  if (newRepo) {
    await step("repo", () => {
      const slug = `${owner}/${plan.app.name}`;
      ctx.gh(["repo", "create", slug, st.answers.repo === "public" ? "--public" : "--private", "--description", String(plan.app.description ?? plan.summary).slice(0, 300)]);
      return slug;
    });
    await step("clone", () => {
      const dir = join(ctx.parent, plan.app.name);
      ctx.gh(["repo", "clone", c.repo, dir]);
      mkdirSync(dir, { recursive: true });
      for (const [f, t] of [["README.md", README(plan)], [".gitignore", GITIGNORE]]) if (!existsSync(join(dir, f))) writeFileSync(join(dir, f), t);
      ctx.git(dir, ["add", "-A"]);
      ctx.git(dir, ["commit", "-m", "Add README and .gitignore"]);
      ctx.factoryInit(dir, st.answers.stack ?? "generic");
      ctx.git(dir, ["add", "-A"]);
      ctx.git(dir, ["commit", "-m", `Set up the factory (${STACK_NOTE[st.answers.stack ?? "generic"] ?? "generic"})`]);
      ctx.git(dir, ["push", "-u", "origin", "HEAD"]);
      return dir;
    });
  } else c.repo = ctx.repo;
  const repo = c.repo;

  if (withProject)
    await step("project", () => {
      const p = JSON.parse(ctx.gh(["project", "create", "--owner", owner, "--title", plan.title, "--format", "json"]));
      ctx.gh(["project", "link", String(p.number), "--owner", owner, "--repo", repo]);
      return { number: p.number, url: p.url };
    });

  const labels = new Set(["needs-triage", "roadmap", ...plan.issues.flatMap((i) => i.labels ?? [])]);
  for (const l of labels) if (!c.labels.includes(l)) (ctx.gh(["label", "create", l, "-R", repo, "--force"]), c.labels.push(l), ctx.save(st));
  for (const m of plan.milestones)
    if (!c.milestones[m.key]) {
      ctx.gh(["api", `repos/${repo}/milestones`, "-X", "POST", "-f", `title=${m.name}`, "-f", `description=${m.goal ?? ""}`]);
      c.milestones[m.key] = m.name;
      ctx.save(st);
    }

  const ordered = order(plan.issues);
  for (const it of ordered) {
    if (c.issues[it.key]) continue;
    const args = ["issue", "create", "-R", repo, "--title", it.title, "--body-file", "-", "--label", ["needs-triage", ...(it.labels ?? [])].join(","), "--milestone", c.milestones[it.milestone]];
    const url = ctx.gh(args, issueBody(it, st.id, c.issues)).trim().split("\n").pop();
    c.issues[it.key] = Number(/(\d+)$/.exec(url)?.[1]);
    (c.urls ??= {})[it.key] = url;
    ctx.save(st);
    if (c.project) ctx.gh(["project", "item-add", String(c.project.number), "--owner", owner, "--url", url]);
  }

  await step("roadmap", () => {
    const body = plan.milestones
      .map((m) => `## ${m.name}\n${m.goal ?? ""}\n\n${plan.issues.filter((i) => i.milestone === m.key).map((i) => `- [ ] #${String(c.issues[i.key])} ${i.title}`).join("\n")}`)
      .join("\n\n");
    const url = ctx.gh(["issue", "create", "-R", repo, "--title", `Roadmap: ${plan.title}`, "--body-file", "-", "--label", "roadmap"], `${plan.summary}\n\n${body}\n\n<!-- factory:plan:${st.id}:roadmap -->`).trim().split("\n").pop();
    return Number(/(\d+)$/.exec(url)?.[1]);
  });
  return { repo, repoUrl: `https://github.com/${repo}`, project: c.project?.url, issues: Object.keys(c.issues).length, roadmap: `https://github.com/${repo}/issues/${String(c.roadmap)}`, dir: c.clone };
}
