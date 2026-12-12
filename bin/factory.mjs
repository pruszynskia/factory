#!/usr/bin/env node
// @pruszynskia/factory: set up the issue factory in a project, update it, run it.
//   init        ask a few questions, then install docs, skills, the engine and settings
//   update      bring the engine, docs and skills to this version (--pr opens a pull request)
//   service     install | uninstall | status: run the factory in the background
//   plan        turn an idea (new app, feature, bug) into a roadmap and GitHub issues, asking before it creates anything
//   uninstall   remove the background service and the engine (docs, skills and settings stay)
//   anything else goes to the installed engine: run, status, doctor, approve N, agents, digest, ...
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { init } from "../cli/init.mjs";
import { service } from "../cli/service.mjs";
import { update } from "../cli/update.mjs";
import { CMD, PKG, VERSION, gitRoot, parseArgs, repoSlug } from "../cli/util.mjs";

const argv = process.argv.slice(2);
const opts = parseArgs(argv);
const cmd = argv[0]?.startsWith("--") && ["--version", "--help"].includes(argv[0]) ? argv[0] : (opts._[0] ?? "help");

function engine(root) {
  const f = join(root, ".factory", "engine", "factory.sh");
  if (!existsSync(f)) throw new Error(`The factory is not installed here: run \`${CMD()} init\` first.`);
  return f;
}

try {
  switch (cmd) {
    case "init":
      await init(opts);
      break;
    case "update":
      update(opts);
      break;
    case "service":
      service(opts);
      break;
    case "uninstall": {
      const root = gitRoot();
      if (!root) throw new Error("Run this inside the project.");
      service({ _: ["service", "uninstall"] });
      for (const d of ["engine", "manifest.json"]) rmSync(join(root, ".factory", d), { recursive: true, force: true });
      process.stdout.write("Removed the engine and the service. Docs, skills, .factory/project and .factory/config stay: delete them by hand if you want.\n");
      break;
    }
    case "plan": {
      // with the engine installed the agent runs through it; without it the plan still works with `plan import` (a harness writes the files)
      const root = gitRoot();
      if (!root) throw new Error("Run this inside the project's git repository.");
      const eng = join(root, ".factory", "engine", "factory.sh");
      if (existsSync(eng)) {
        process.exitCode = spawnSync("bash", [eng, ...argv], { cwd: root, stdio: "inherit" }).status ?? 1;
      } else {
        const env = { ...process.env, FACTORY_STATE: join(root, ".factory"), FACTORY_ROOT: root, PLAN_REPO: process.env.PLAN_REPO ?? repoSlug(root) };
        process.exitCode = spawnSync("node", [join(PKG, "engine", "plan", "cli.mjs"), ...argv.slice(1)], { cwd: root, stdio: "inherit", env }).status ?? 1;
      }
      break;
    }
    case "--version":
    case "version":
      process.stdout.write(`${VERSION}\n`);
      break;
    case "help":
    case "--help":
      process.stdout.write(`factory ${VERSION}\n  init | update [--pr] | service install|uninstall|status | plan "idea" | uninstall\n  run [--issue N] | status | doctor | agents | approve N | ... (the engine's commands)\n`);
      break;
    default: {
      const root = gitRoot();
      if (!root) throw new Error("Run this inside the project's git repository.");
      const r = spawnSync("bash", [engine(root), ...argv], { cwd: root, stdio: "inherit" });
      process.exitCode = r.status ?? 1;
    }
  }
} catch (e) {
  process.stderr.write(`factory: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
}
