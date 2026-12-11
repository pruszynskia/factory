// factory update: brings the engine, docs and skills to this package's version without overwriting your edits.
// A file you never changed is replaced. A file you edited gets the new version beside it as <file>.factory-new.
// The project profile (.factory/project, .factory/config) is yours and never touched.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { linkSkills, managedFiles, readManifest, saveManifest } from "./files.mjs";
import { VERSION, gitRoot, sh, sha, write } from "./util.mjs";

export function plan(root) {
  const m = readManifest(root);
  if (!m) throw new Error("No .factory/manifest.json here: run init first.");
  const files = managedFiles(m.answers);
  const steps = files.map(([dest, text, mode]) => {
    const p = join(root, dest);
    if (!existsSync(p)) return { dest, text, mode, action: "add" };
    const cur = readFileSync(p, "utf8");
    if (cur === text) return { dest, text, mode, action: "same" };
    const ours = m.files[dest] && sha(cur) === m.files[dest];
    return { dest, text, mode, action: ours ? "update" : "suggest" };
  });
  const keep = new Set(files.map(([d]) => d));
  const gone = Object.keys(m.files).filter((d) => !keep.has(d) && d.startsWith(".factory/engine/") && existsSync(join(root, d)));
  return { manifest: m, files, steps, gone };
}

export function update(opts) {
  const root = gitRoot();
  if (!root) throw new Error("Run update inside the project's git repository.");
  const { manifest, files, steps, gone } = plan(root);
  const log = (s) => process.stdout.write(`${s}\n`);
  if (opts.pr) {
    if (sh("git", ["status", "--porcelain"], { cwd: root })) throw new Error("Commit or stash your changes first: update --pr makes a branch.");
    sh("git", ["checkout", "-b", `factory-update-${VERSION}`], { cwd: root });
  }
  for (const s of steps) {
    if (s.action === "add" || s.action === "update") write(join(root, s.dest), s.text, s.mode);
    if (s.action === "suggest") write(join(root, `${s.dest}.factory-new`), s.text, s.mode);
  }
  for (const d of gone) rmSync(join(root, d));
  if (manifest.answers.skillAgents?.includes("claude")) linkSkills(root);
  saveManifest(root, files, manifest.answers);
  const n = (k) => steps.filter((s) => s.action === k).length;
  log(`factory ${manifest.version} → ${VERSION}: ${String(n("update"))} updated, ${String(n("add"))} added, ${String(gone.length)} removed.`);
  const sug = steps.filter((s) => s.action === "suggest").map((s) => s.dest);
  if (sug.length) log(`You edited these, so the new version is beside each as .factory-new:\n  ${sug.join("\n  ")}`);
  if (!opts.pr) return;
  sh("git", ["add", "-A"], { cwd: root });
  sh("git", ["commit", "-m", `chore(factory): update to ${VERSION}`], { cwd: root });
  sh("git", ["push", "-u", "origin", `factory-update-${VERSION}`], { cwd: root });
  const body = `Updates the factory from ${manifest.version} to ${VERSION}.${sug.length ? `\n\nFiles you edited get the new version as \`.factory-new\` beside them:\n${sug.map((s) => `- \`${s}\``).join("\n")}` : ""}`;
  log(sh("gh", ["pr", "create", "--title", `Update the factory to ${VERSION}`, "--body", body], { cwd: root }) || "Pushed the branch; open the PR on GitHub.");
}
