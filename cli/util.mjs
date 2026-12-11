// Small helpers shared by the CLI commands. Node built-ins only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The installed package's root: where engine/, pack/ and examples/ live. */
export const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")).version;

export function sh(cmd, args, opts = {}) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], ...opts }).trim();
  } catch {
    return "";
  }
}

/** The git repo the command runs in, or null. */
export function gitRoot(cwd = process.cwd()) {
  return sh("git", ["rev-parse", "--show-toplevel"], { cwd }) || null;
}

/** owner/name from the origin remote (https or ssh), or "". */
export function repoSlug(root) {
  const url = sh("git", ["remote", "get-url", "origin"], { cwd: root });
  const m = /github\.com[:/]([^/]+\/[^/]+?)(\.git)?$/.exec(url);
  return m ? m[1] : "";
}

/** How the user ran us, for the commands we print: npx, pnpm dlx, yarn dlx or bunx (from the runner's user agent). */
export function runner(ua = process.env.npm_config_user_agent ?? "") {
  const pm = ua.split("/")[0];
  return { pnpm: "pnpm dlx", yarn: "yarn dlx", bun: "bunx" }[pm] ?? "npx";
}
export const CMD = (ua) => `${runner(ua)} @pruszynskia/factory`;

export const sha = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Every file under dir, as paths relative to dir. */
export function walk(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)];
  });
}

export function write(file, text, mode) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, mode ? { mode } : undefined);
}

/** Replace {{KEY}} placeholders that have a value; leave the others for the project to fill. */
export const fill = (text, vars) =>
  text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (all, k) => (vars[k] !== undefined && vars[k] !== "" ? vars[k] : all));

export function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) opts._.push(a);
    else if (a.includes("=")) opts[a.slice(2, a.indexOf("="))] = a.slice(a.indexOf("=") + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) opts[a.slice(2)] = argv[++i];
    else opts[a.slice(2)] = true;
  }
  return opts;
}
