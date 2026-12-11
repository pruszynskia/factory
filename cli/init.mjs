// factory init: asks a few questions, then sets the project up (docs and skills pack, engine, profile, settings).
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { asker } from "./ask.mjs";
import { GITIGNORE, factoryEnv, linkSkills, managedFiles, place, profileFiles, saveManifest } from "./files.mjs";
import { CMD, gitRoot, repoSlug, write } from "./util.mjs";

const AGENTS = [
  ["claude", "Claude Code"],
  ["copilot", "GitHub Copilot CLI"],
  ["opencode", "OpenCode"],
];
const MODEL_HINT = { copilot: "gpt-5", opencode: "anthropic/claude-sonnet-4-5" };

/** install / check / test commands guessed from the files in the repo */
/** npm, pnpm, yarn (classic), yarnBerry (2+) or bun: the packageManager field first, then the lockfile. */
export function packageManager(root, pkg = {}) {
  const has = (f) => existsSync(join(root, f));
  const field = String(pkg.packageManager ?? "");
  const m = /^(npm|pnpm|yarn|bun)@(\d+)/.exec(field);
  if (m) return m[1] === "yarn" && Number(m[2]) >= 2 ? "yarnBerry" : m[1];
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return has(".yarnrc.yml") ? "yarnBerry" : "yarn";
  if (has("bun.lockb") || has("bun.lock")) return "bun";
  return "npm";
}

export function detectStack(root) {
  const has = (f) => existsSync(join(root, f));
  if (has("package.json")) {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const s = pkg.scripts ?? {};
    const pm = packageManager(root, pkg);
    const install = {
      pnpm: "pnpm install --frozen-lockfile",
      yarn: "yarn install --frozen-lockfile",
      yarnBerry: "yarn install --immutable",
      bun: "bun install --frozen-lockfile",
      npm: has("package-lock.json") ? "npm ci" : "npm install",
    }[pm];
    const bin = pm === "yarnBerry" ? "yarn" : pm;
    // `<pm> run <script>`: `yarn check` and `pnpm check` can be the package manager's own commands, never the project's script
    const run = (n) => `${bin} run ${n}`;
    const check = s.check ? run("check") : s.lint ? run("lint") : s.typecheck ? run("typecheck") : "";
    const nextSupabase = has("supabase") && Boolean(pkg.dependencies?.next);
    return { preset: nextSupabase && pm === "pnpm" ? "nextjs-supabase" : "generic", pm: bin, install, check, test: s.test ? (bin === "npm" ? "npm test" : run("test")) : "" };
  }
  if (has("pyproject.toml") || has("requirements.txt")) {
    const py = has("pyproject.toml") ? readFileSync(join(root, "pyproject.toml"), "utf8") : "";
    // an editable install needs a [build-system]; without one (tests import from src via pythonpath) there is nothing to install
    const install = has("requirements.txt") ? "python3 -m pip install -r requirements.txt" : /^\[build-system\]/m.test(py) ? "python3 -m pip install -e ." : "";
    const check = /^\[tool\.ruff/m.test(py) || has("ruff.toml") ? "ruff check ." : "python3 -m compileall -q .";
    return { preset: "generic", install, check, test: "python3 -m pytest -q" };
  }
  if (has("go.mod")) return { preset: "generic", install: "go mod download", check: "go vet ./...", test: "go test ./..." };
  if (has("Cargo.toml")) return { preset: "generic", install: "cargo fetch", check: "cargo clippy -- -D warnings", test: "cargo test" };
  return { preset: "generic", install: "", check: "", test: "" };
}

export async function init(opts) {
  const root = gitRoot();
  if (!root) throw new Error("Run init inside a git repository (git init first).");
  const q = asker(opts);
  const stack = detectStack(root);
  const a = { name: basename(root), repo: repoSlug(root), models: {} };
  try {
    a.agent = await q.pick("Which agent runs the factory?", AGENTS, "claude", "agent");
    if (a.agent !== "claude") a.models[a.agent] = await q.text(`Model for ${a.agent}`, MODEL_HINT[a.agent], "model");
    a.reviewAgent = await q.pick("Review with a second agent? A different agent catches different mistakes.", [["", "no, the same agent"], ...AGENTS.filter(([v]) => v !== a.agent)], "", "review-agent");
    if (a.reviewAgent && a.reviewAgent !== "claude") a.models[a.reviewAgent] ||= await q.text(`Model for ${a.reviewAgent}`, MODEL_HINT[a.reviewAgent], "review-model");
    const used = await q.text("Coding agents you use in this repo (skills go where they look)", [...new Set(["claude", a.agent, a.reviewAgent].filter(Boolean))].join(","), "skills-for");
    a.skillAgents = used.split(",").map((s) => s.trim()).filter(Boolean);
    a.preset = await q.pick("Stack", [["generic", "any stack: you give install, check and test commands"], ["nextjs-supabase", "Next.js + pnpm + Supabase"]], stack.preset, "preset");
    a.install = a.check = a.test = "";
    if (a.preset === "generic") {
      a.install = await q.text("Install command", stack.install, "install");
      a.check = await q.text("Check command (lint, types)", stack.check, "check");
      a.test = await q.text("Test command", stack.test, "test");
    }
    a.chat = await q.pick("Chat to reach the factory from your phone", [["none", "none for now"], ["slack", "Slack"], ["telegram", "Telegram"]], "none", "chat");
    a.pack = await q.pick("Docs and skills pack", [["all", "AGENTS.md, docs and skills"], ["skills", "skills only (keep your own docs)"], ["none", "none"]], "all", "pack");
    a.docsOnly = !(await q.yes("Install the factory too (no = docs and skills only)?", true, "factory"));
  } finally {
    q.close();
  }
  const presetCmds = a.preset === "nextjs-supabase" ? { check: "pnpm check", test: "pnpm test" } : a;
  a.vars = { PROJECT_NAME: a.name, CHECK_CMD: presetCmds.check || "<check command>", TEST_CMD: presetCmds.test || "<test command>" };
  return install(root, a);
}

export function install(root, a) {
  const managed = managedFiles(a);
  const res = place(root, managed);
  if (!a.docsOnly) {
    const prof = place(root, profileFiles(a));
    res.written.push(...prof.written);
    res.kept.push(...prof.kept);
    const env = place(root, [[".factory/config/factory.env", factoryEnv(a)]]);
    res.written.push(...env.written);
    res.kept.push(...env.kept);
    gitignore(root);
  }
  if (a.skillAgents.includes("claude") && a.pack !== "none") res.written.push(...linkSkills(root));
  saveManifest(root, managed, a);
  report(a, res);
  return res;
}

function gitignore(root) {
  const p = join(root, ".gitignore");
  const cur = existsSync(p) ? readFileSync(p, "utf8") : "";
  const add = GITIGNORE.filter((l) => !cur.split("\n").includes(l));
  if (add.length) write(p, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${add.join("\n")}\n`);
}

function report(a, { written, kept }) {
  const log = (s) => process.stdout.write(`${s}\n`);
  log(`\nWrote ${String(written.length)} files.`);
  if (kept.length) log(`Kept ${String(kept.length)} files you already had (compare them with the pack when you like):\n  ${kept.join("\n  ")}`);
  log("\nNext:");
  const steps = ["Fill the product rules in AGENTS.md and the folder map in docs/ARCHITECTURE.md."];
  if (!a.docsOnly) {
    const f = CMD();
    steps.push(`${f} doctor            checks tools, agent logins and the project`);
    if (a.chat !== "none") steps.push(`${f} chat ${a.chat}       connects ${a.chat} (tokens go to the keychain)`);
    steps.push(`${f} run --issue N     one ticket, start to finish`);
    steps.push(`${f} service install   runs the factory in the background`);
  }
  steps.forEach((s, i) => log(`  ${String(i + 1)}. ${s}`));
}
