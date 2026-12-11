import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The npx entry: init sets a repo up, update brings it to the package's version without overwriting edits.
const BIN = resolve("bin/factory.mjs");
const PKG = JSON.parse(readFileSync("package.json", "utf8")) as { version: string; bin: Record<string, string>; files: string[] };

function repo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "factory-cli-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/shop.git"], { cwd: dir });
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  return dir;
}
const run = (dir: string, ...args: string[]) => execFileSync("node", [BIN, ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");

describe("factory CLI", () => {
  it("prints its version", () => {
    expect(run(tmpdir(), "--version").trim()).toBe(PKG.version);
  });

  it("init --yes with copilot writes the engine, profile, settings, skills and manifest", () => {
    const dir = repo({ "package.json": JSON.stringify({ scripts: { lint: "eslint .", test: "vitest run" } }) });
    run(dir, "init", "--yes", "--agent", "copilot", "--model", "gpt-5", "--review-agent", "claude");
    expect(existsSync(join(dir, ".factory/engine/factory.sh"))).toBe(true);
    expect(read(dir, ".factory/engine/VERSION").trim()).toBe(PKG.version);
    const env = read(dir, ".factory/config/factory.env");
    expect(env).toContain("REPO=acme/shop");
    expect(env).toContain("FACTORY_AGENT=copilot");
    expect(env).toContain("COPILOT_MODEL=gpt-5");
    expect(env).toContain("AGENT_REVIEW=claude");
    const proj = read(dir, ".factory/project/project.env");
    expect(proj).toContain(': "${PROJECT_CHECK_CMD:=npm run lint}"');
    expect(proj).toContain(': "${PROJECT_TEST_CMD:=npm test}"');
    expect(existsSync(join(dir, ".agents/skills/implement/SKILL.md"))).toBe(true);
    expect(lstatSync(join(dir, ".claude/skills/implement")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, ".claude/skills/implement/SKILL.md"))).toBe(true);
    expect(read(dir, "AGENTS.md")).toContain("npm test");
    expect(read(dir, ".gitignore")).toContain("!.factory/engine/");
    expect(JSON.parse(read(dir, ".factory/manifest.json")).version).toBe(PKG.version);
  });

  it("init rejects an unknown agent", () => {
    const dir = repo();
    expect(() => run(dir, "init", "--yes", "--agent", "nope")).toThrow(/--agent must be one of/);
  });

  it("init keeps files the project already has", () => {
    const dir = repo({ "AGENTS.md": "# ours\n" });
    const out = run(dir, "init", "--yes", "--factory", "no", "--skills-for", "opencode");
    expect(read(dir, "AGENTS.md")).toBe("# ours\n");
    expect(out).toContain("Kept 1 files");
    expect(existsSync(join(dir, ".factory/engine"))).toBe(false);
    expect(existsSync(join(dir, ".claude/skills"))).toBe(false);
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(false);
  });

  it("the installed engine runs from .factory/engine with the installed profile", () => {
    const dir = repo();
    run(dir, "init", "--yes", "--test", "true");
    const out = execFileSync("bash", [".factory/engine/factory.sh", "agents"], { cwd: dir, encoding: "utf8", env: { ...process.env, FACTORY_PROJECT: "", FACTORY_CONFIG: "" } });
    expect(out).toMatch(/claude/);
  });

  it("update replaces untouched files and puts the new version beside edited ones", () => {
    const dir = repo();
    run(dir, "init", "--yes");
    const m = JSON.parse(read(dir, ".factory/manifest.json")) as { files: Record<string, string>; version: string };
    writeFileSync(join(dir, "docs/REVIEW.md"), "my review rules\n");
    writeFileSync(join(dir, ".factory/engine/lib.sh"), "# old engine\n");
    m.files[".factory/engine/lib.sh"] = execFileSync("node", ["-e", `import("${resolve("cli/util.mjs")}").then(u=>process.stdout.write(u.sha("# old engine\\n")))`], { encoding: "utf8" });
    m.version = "0.0.1";
    writeFileSync(join(dir, ".factory/manifest.json"), JSON.stringify(m));
    const out = run(dir, "update");
    expect(out).toContain(`0.0.1 → ${PKG.version}`);
    expect(read(dir, ".factory/engine/lib.sh")).toBe(readFileSync("engine/lib.sh", "utf8"));
    expect(read(dir, "docs/REVIEW.md")).toBe("my review rules\n");
    expect(read(dir, "docs/REVIEW.md.factory-new")).toBe(readFileSync("pack/docs/REVIEW.md", "utf8"));
    expect(out).toContain("docs/REVIEW.md");
  });

  it("forwards other commands to the installed engine, and says when it is missing", () => {
    const dir = repo();
    expect(() => run(dir, "status")).toThrow(/not installed here/);
  });

  it("ships what the bin needs", () => {
    expect(PKG.bin.factory).toBe("bin/factory.mjs");
    for (const d of ["bin/", "cli/", "engine/", "pack/", "examples/"]) expect(PKG.files).toContain(d);
    const plugin = JSON.parse(readFileSync(".claude-plugin/plugin.json", "utf8")) as { skills: string[] };
    expect(plugin.skills).toEqual(["./pack/skills/"]);
  });
});

describe("stack detection", () => {
  it("python without a build system installs nothing; with one, an editable install", async () => {
    // @ts-expect-error plain ESM module without types
    const { detectStack } = (await import("../cli/init.mjs")) as { detectStack: (r: string) => { install: string; check: string; test: string } };
    const plain = repo({ "pyproject.toml": '[project]\nname = "x"\n' });
    expect(detectStack(plain)).toMatchObject({ install: "", check: "python3 -m compileall -q .", test: "python3 -m pytest -q" });
    const built = repo({ "pyproject.toml": '[build-system]\nrequires = ["hatchling"]\n[tool.ruff]\n' });
    expect(detectStack(built)).toMatchObject({ install: "python3 -m pip install -e .", check: "ruff check ." });
  });
  it("doctor names a command whose program is not on PATH", () => {
    const dir = repo();
    run(dir, "init", "--yes", "--install", "nosuchtool install", "--test", "true");
    const r = execFileSync("bash", ["-c", "FACTORY_SOURCE_ONLY=1 . .factory/engine/factory.sh; proj_tools_ok 2>&1; echo rc=$?"], { cwd: dir, encoding: "utf8", env: { ...process.env, FACTORY_PROJECT: "", FACTORY_CONFIG: "" } });
    expect(r).toContain("rc=1");
    expect(r).toContain("'nosuchtool'");
  });
});

describe("pack option", () => {
  it("--pack skills installs the skills and the engine but none of the docs", () => {
    const dir = repo();
    run(dir, "init", "--yes", "--pack", "skills", "--test", "true");
    expect(existsSync(join(dir, ".agents/skills/implement/SKILL.md"))).toBe(true);
    expect(existsSync(join(dir, ".claude/skills/implement"))).toBe(true);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(dir, "docs/CODING_STANDARDS.md"))).toBe(false);
    expect(existsSync(join(dir, ".factory/engine/factory.sh"))).toBe(true);
    expect(run(dir, "update")).toContain("0 added");
  });
});

describe("package managers", () => {
  type Stack = { pm: string; install: string; check: string; test: string };
  const detect = async (files: Record<string, string>): Promise<Stack> => {
    // @ts-expect-error plain ESM module without types
    const { detectStack } = (await import("../cli/init.mjs")) as { detectStack: (r: string) => Stack };
    return detectStack(repo(files));
  };
  const pkg = (extra: object = {}) => JSON.stringify({ scripts: { check: "tsc", test: "vitest run" }, ...extra });

  it("pnpm: from the lockfile, with `pnpm run` for the project's scripts", async () => {
    expect(await detect({ "package.json": pkg(), "pnpm-lock.yaml": "" })).toEqual(
      expect.objectContaining({ pm: "pnpm", install: "pnpm install --frozen-lockfile", check: "pnpm run check", test: "pnpm run test" }),
    );
  });
  it("yarn classic and yarn berry: `yarn run check`, never yarn's own `yarn check`", async () => {
    expect(await detect({ "package.json": pkg(), "yarn.lock": "" })).toEqual(
      expect.objectContaining({ pm: "yarn", install: "yarn install --frozen-lockfile", check: "yarn run check", test: "yarn run test" }),
    );
    expect(await detect({ "package.json": pkg(), "yarn.lock": "", ".yarnrc.yml": "" })).toEqual(
      expect.objectContaining({ pm: "yarn", install: "yarn install --immutable" }),
    );
  });
  it("the packageManager field wins over the lockfile", async () => {
    expect((await detect({ "package.json": pkg({ packageManager: "yarn@4.5.0" }), "package-lock.json": "" })).install).toBe("yarn install --immutable");
    expect((await detect({ "package.json": pkg({ packageManager: "pnpm@10.0.0" }) })).pm).toBe("pnpm");
  });
  it("npm: npm ci with a lockfile, npm install without", async () => {
    expect((await detect({ "package.json": pkg(), "package-lock.json": "" })).install).toBe("npm ci");
    expect((await detect({ "package.json": pkg() })).install).toBe("npm install");
  });
  it("prints next steps for the runner you used: pnpm dlx, yarn dlx or npx", () => {
    for (const [ua, cmd] of [["pnpm/10.0.0 npm/? node/v24", "pnpm dlx"], ["yarn/4.5.0 npm/? node/v24", "yarn dlx"], ["npm/11.0.0 node/v24", "npx"]]) {
      const dir = repo();
      const out = execFileSync("node", [BIN, "init", "--yes", "--test", "true"], { cwd: dir, encoding: "utf8", env: { ...process.env, npm_config_user_agent: ua } });
      expect(out).toContain(`${cmd} @pruszynskia/factory doctor`);
    }
  });
});
