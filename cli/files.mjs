// What init and update put into a project, and the manifest that lets update tell your edits from ours.
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { PKG, VERSION, fill, sha, walk, write } from "./util.mjs";

export const MANIFEST = ".factory/manifest.json";
export const SKILL_DIRS = { claude: ".claude/skills", copilot: ".agents/skills", opencode: ".agents/skills" };

/** Pack files (docs, AGENTS.md, skills) and engine files: [dest, text, mode] for a project with these answers. */
export function managedFiles(a) {
  const out = [];
  const pack = join(PKG, "pack");
  const which = a.pack ?? "all"; // all | skills (an existing project keeps its own docs) | none
  for (const f of walk(pack)) {
    if (which === "none" || (which === "skills" && !f.startsWith("skills/"))) continue;
    if (f === "CLAUDE.md" && !a.skillAgents.includes("claude")) continue;
    const dest = f.startsWith("skills/") ? `.agents/${f}` : f;
    out.push([dest, fill(readFileSync(join(pack, f), "utf8"), a.vars)]);
  }
  if (a.docsOnly) return out;
  for (const f of walk(join(PKG, "engine"))) {
    const src = join(PKG, "engine", f);
    out.push([`.factory/engine/${f}`, readFileSync(src, "utf8"), lstatSync(src).mode & 0o777]);
  }
  out.push([".factory/engine/VERSION", `${VERSION}\n`]);
  return out;
}

/** The project profile from the preset: the project owns these after init, update never overwrites them. */
export function profileFiles(a) {
  const dir = join(PKG, "examples", a.preset);
  const out = [];
  for (const sub of ["project", "config"])
    for (const f of walk(join(dir, sub))) {
      const src = join(dir, sub, f);
      let text = readFileSync(src, "utf8");
      if (f === "project.env") text = profileEnv(text, a);
      out.push([`.factory/${sub}/${f}`, text, lstatSync(src).mode & 0o777]);
    }
  if (a.preset === "nextjs-supabase")
    for (const f of walk(join(dir, "hooks", "claude")))
      out.push([`.factory/hooks/claude/${f}`, readFileSync(join(dir, "hooks", "claude", f), "utf8"), 0o755]);
  return out;
}

function profileEnv(text, a) {
  const set = (t, k, v) => t.replace(new RegExp(`^: "\\$\\{${k}:=[^}]*\\}"`, "m"), `: "\${${k}:=${v.replace(/"/g, '\\"')}}"`);
  let t = set(text, "PROJECT_NAME", a.name);
  if (a.repo) t = set(t, "REPO", a.repo);
  if (a.preset === "generic") {
    t = set(t, "PROJECT_INSTALL", a.install);
    t = set(t, "PROJECT_CHECK_CMD", a.check);
    t = set(t, "PROJECT_TEST_CMD", a.test);
    const words = [a.check, a.test].filter(Boolean).map((c) => `Bash(${c.split(" ")[0]} *)`);
    t = t.replace('PROJECT_ALLOW_BASH="${PROJECT_ALLOW_BASH:-}"', `PROJECT_ALLOW_BASH="\${PROJECT_ALLOW_BASH:-${[...new Set(words)].join(",")}}"`);
  }
  return t;
}

export function factoryEnv(a) {
  const lines = [
    "# Factory settings for this project. Every setting and its default: docs/agents.md and the engine's factory.sh.",
    `REPO=${a.repo || "your-org/your-repo"}`,
    "",
    "# Which agent runs the factory's roles (claude | copilot | opencode); AGENT_<ROLE> moves one role to another agent",
    `FACTORY_AGENT=${a.agent}`,
  ];
  if (a.reviewAgent && a.reviewAgent !== a.agent) lines.push(`AGENT_REVIEW=${a.reviewAgent}`, `AGENT_REREVIEW=${a.reviewAgent}`);
  for (const [ag, m] of Object.entries(a.models)) if (m) lines.push(`${ag.toUpperCase()}_MODEL=${m}`);
  lines.push(
    "",
    "# Limits for any agent; Claude plan pacing (CAP_5H, CAP_7D, DAY_BUDGET_7D) is on while some role runs on claude",
    "MAX_TICKETS_DAY=12",
    "MAX_AGENT_MINUTES_DAY=0",
    "CLAUDE_QUOTA=auto",
    "",
    "# Merging: green PRs merge on their own; risk:high PRs wait for you",
    "AUTO_MERGE=1",
    "AUTO_MERGE_HIGH=0",
    "",
    `# Chat: slack | telegram | none (factory chat <name> stores the tokens in the OS keychain, never here)`,
    `FACTORY_CHAT=${a.chat}`,
    "# The bot's name in Slack and Telegram; default \"<Project> Factory\" from the project name, one Slack app per project",
    "# FACTORY_CHAT_NAME=",
  );
  return `${lines.join("\n")}\n`;
}

/** Write files; an existing file that differs is kept unless `force`. Returns {written, kept}. */
export function place(root, files, { force = false } = {}) {
  const written = [];
  const kept = [];
  for (const [dest, text, mode] of files) {
    const p = join(root, dest);
    if (existsSync(p) && !force && readFileSync(p, "utf8") !== text) {
      kept.push(dest);
      continue;
    }
    write(p, text, mode);
    written.push(dest);
  }
  return { written, kept };
}

/** Claude Code reads .claude/skills only: link each skill there. */
export function linkSkills(root) {
  const linked = [];
  for (const s of walk(join(root, ".agents", "skills")).filter((f) => f.endsWith("/SKILL.md")).map((f) => f.split("/")[0])) {
    const link = join(root, ".claude", "skills", s);
    if (existsSync(link)) continue;
    mkdirSync(join(root, ".claude", "skills"), { recursive: true });
    symlinkSync(join("..", "..", ".agents", "skills", s), link);
    linked.push(`.claude/skills/${s}`);
  }
  return linked;
}

export function saveManifest(root, files, a) {
  const hashes = Object.fromEntries(files.map(([d, t]) => [d, sha(t)]));
  write(join(root, MANIFEST), `${JSON.stringify({ version: VERSION, answers: a, files: hashes }, null, 2)}\n`);
}
export const readManifest = (root) =>
  existsSync(join(root, MANIFEST)) ? JSON.parse(readFileSync(join(root, MANIFEST), "utf8")) : null;

export const GITIGNORE = [
  "# factory: keep the engine, the profile and the manifest; ignore its working state",
  ".factory/*",
  "!.factory/engine/",
  "!.factory/project/",
  "!.factory/config/",
  "!.factory/hooks/",
  "!.factory/manifest.json",
  ".review.json",
  ".review-reply.md",
  ".pr-body.md",
  ".factory-blocked.md",
  ".rescue.json",
  ".playwright-mcp/",
];
