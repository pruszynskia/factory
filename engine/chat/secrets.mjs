// Chat tokens live in the OS keychain (macOS Keychain, or libsecret's secret-tool on Linux), never in files.
// An env var wins when set (CI, containers): FACTORY_<NAME>, e.g. FACTORY_SLACK_BOT_TOKEN.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ENGINE = dirname(dirname(fileURLToPath(import.meta.url)));

/** Keychain items are named <PROJECT_NAME>-<key>; the name comes from the env or the project profile. */
export function projectName() {
  if (process.env.PROJECT_NAME) return process.env.PROJECT_NAME;
  const dirs = [process.env.FACTORY_PROJECT, join(ENGINE, "project"), join(ENGINE, "..", "project")].filter(Boolean);
  for (const d of dirs) {
    const f = join(d, "project.env");
    if (!existsSync(f)) continue;
    const m = /PROJECT_NAME:=([^}"]+)/.exec(readFileSync(f, "utf8"));
    if (m) return m[1];
  }
  return "factory";
}

const envName = (key) => `FACTORY_${key.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

export function getSecret(key) {
  if (process.env[envName(key)]) return process.env[envName(key)];
  const item = `${projectName()}-${key}`;
  const r =
    process.platform === "darwin"
      ? spawnSync("security", ["find-generic-password", "-s", item, "-w"], { encoding: "utf8" })
      : spawnSync("secret-tool", ["lookup", "service", "factory", "item", item], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

export function setSecret(key, value) {
  const item = `${projectName()}-${key}`;
  if (process.platform === "darwin")
    execFileSync("security", ["add-generic-password", "-U", "-a", "factory", "-s", item, "-w", value], { stdio: "ignore" });
  else execFileSync("secret-tool", ["store", "--label", item, "service", "factory", "item", item], { input: value, stdio: ["pipe", "ignore", "inherit"] });
  return item;
}
