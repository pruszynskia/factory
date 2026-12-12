// Plan state on disk: .factory/plans/<id>-<what> (flat files, so an agent can be allowed to write them with one glob).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ID = /^[0-9a-f]{6}$/;
export const stateDir = () => process.env.FACTORY_STATE ?? join(process.cwd(), ".factory");
export const plansDir = (state = stateDir()) => join(state, "plans");
export const newId = () => randomBytes(3).toString("hex");
export const fileOf = (dir, id, what) => join(dir, `${id}-${what}`);

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
export function writeJson(file, data) {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export function load(dir, id) {
  if (!ID.test(id ?? "")) throw new Error(`"${String(id)}" is not a plan id`);
  const st = readJson(fileOf(dir, id, "state.json"));
  if (!st) throw new Error(`no plan ${id}`);
  return st;
}
export const save = (dir, st) => writeJson(fileOf(dir, st.id, "state.json"), st);
export function list(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith("-state.json"))
    .map((f) => readJson(join(dir, f)))
    .filter(Boolean)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Research is the expensive step: the same idea reuses a saved result for 30 days. */
export const cacheKey = (idea) => createHash("sha256").update(idea.toLowerCase().replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);
const CACHE_DAYS = 30;
export function cacheGet(state, key, now = Date.now()) {
  const c = readJson(join(state, "plan-cache", `${key}.json`));
  return c && now - Date.parse(c.savedAt) < CACHE_DAYS * 864e5 ? c : null;
}
export const cachePut = (state, key, research, now = new Date()) => writeJson(join(state, "plan-cache", `${key}.json`), { savedAt: now.toISOString(), research });
