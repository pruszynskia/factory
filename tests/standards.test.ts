import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { gitEnv, setup, sh, type Ctx } from "./harness";

const LINT = resolve("engine/standards/slop-lint.sh");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, env: gitEnv, encoding: "utf8" }).trim();

/** A repo whose "main" holds the base files; `change` is committed on top. Returns the repo path. */
function repo(c: Ctx, base: Record<string, string>, change: Record<string, string>) {
  const d = join(c.dir, "repo");
  mkdirSync(d, { recursive: true });
  git(d, "init", "-q", "-b", "main");
  const put = (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(d, f, ".."), { recursive: true });
      writeFileSync(join(d, f), text);
    }
    git(d, "add", "-A");
    git(d, "commit", "-q", "--allow-empty", "-m", "c");
  };
  put({ "README.md": "x\n", ...base });
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  put(change);
  return d;
}
const lint = (d: string, env: Record<string, string> = {}) =>
  spawnSync("bash", [LINT, "origin/main"], { cwd: d, encoding: "utf8", env: { ...gitEnv, ...env } });

describe("slop-lint: the free gate on added lines", () => {
  it("fails on a blanket switch-off, a swallowed error and a leftover debugger", () => {
    const c = setup();
    const d = repo(c, {}, {
      "src/a.ts": "// @ts-nocheck\nexport const a = 1;\n",
      "src/b.ts": "try { run(); } catch (e) {}\n",
      "src/c.ts": "function f() {\n  debugger\n}\n",
    });
    const r = lint(d);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL: src\/a\.ts/);
    expect(r.stdout).toMatch(/FAIL: src\/b\.ts/);
    expect(r.stdout).toMatch(/FAIL: src\/c\.ts/);
  });
  it("only warns on console.log, any and a bare TODO, and exits 0", () => {
    const c = setup();
    const d = repo(c, {}, { "src/a.ts": "console.log(1);\nconst x: any = 1;\n// TODO later\n" });
    const r = lint(d);
    expect(r.status).toBe(0);
    expect(r.stdout.match(/WARN:/g)).toHaveLength(3);
  });
  it("accepts a TODO that names an issue, and skips test files and untouched lines", () => {
    const c = setup();
    const d = repo(c, { "src/old.ts": "try { x(); } catch (e) {}\n" }, {
      "src/a.ts": "// TODO(#12) later\n",
      "src/a.test.ts": "console.log(1); // @ts-nocheck\n",
    });
    const r = lint(d);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
  it("STANDARDS_GATE=warn turns FAIL into WARN and off prints nothing", () => {
    const c = setup();
    const d = repo(c, {}, { "src/a.ts": "// @ts-nocheck\n" });
    const w = lint(d, { STANDARDS_GATE: "warn" });
    expect(w.status).toBe(0);
    expect(w.stdout).toContain("WARN: src/a.ts");
    expect(lint(d, { STANDARDS_GATE: "off" }).stdout).toBe("");
  });
});

describe("standards_block: only the digests the change needs", () => {
  const block = (c: Ctx, d: string, mode: string, risk = "", env: Record<string, string> = {}) =>
    sh(c, `standards_block ${mode} "${d}" "${risk}"`, env).out;
  it("a TypeScript-only diff gets general and typescript, no react, no security", () => {
    const c = setup();
    const d = repo(c, {}, { "src/util.ts": "export const add = (a: number, b: number) => a + b;\n" });
    const out = block(c, d, "review");
    expect(out).toContain("# Code quality: all languages");
    expect(out).toContain("# TypeScript and JavaScript");
    expect(out).not.toContain("# React");
    expect(out).not.toContain("# Security checklist");
  });
  it("a .tsx file adds react; a diff that touches auth adds security", () => {
    const c = setup();
    const d = repo(c, {}, { "src/ui.tsx": "export const A = () => null;\n", "src/auth/login.ts": "export const x = 1;\n" });
    const out = block(c, d, "review");
    expect(out).toContain("# React and Next.js");
    expect(out).toContain("# Security checklist");
  });
  it("implement: react comes from package.json, security only on risk:high", () => {
    const c = setup();
    const d = repo(c, { "package.json": '{"dependencies":{"react":"19"}}', "src/a.ts": "export {};\n" }, {});
    expect(block(c, d, "implement")).toContain("# React and Next.js");
    expect(block(c, d, "implement")).not.toContain("# Security checklist");
    expect(block(c, d, "implement", "high")).toContain("# Security checklist");
  });
  it("a Python repo gets the python digest, STANDARDS=0 gets nothing", () => {
    const c = setup();
    const d = repo(c, {}, { "app/main.py": "print(1)\n" });
    expect(block(c, d, "review")).toContain("# Python");
    expect(block(c, d, "review", "", { STANDARDS: "0" })).toBe("");
  });
  it("the whole digest stays small (token cost): under 300 words per file", () => {
    for (const n of ["general", "typescript", "react", "python", "security"]) {
      const words = readFileSync(resolve(`engine/standards/digest/${n}.md`), "utf8").split(/\s+/).length;
      expect(words, n).toBeLessThan(300);
    }
  });
});

describe("upstream check and refresh", () => {
  /** A fake curl that serves every URL from files under <dir>/up/<repo path>. */
  function fakeNet(c: Ctx, files: Record<string, string>) {
    const up = join(c.dir, "up");
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(join(up, p, ".."), { recursive: true });
      writeFileSync(join(up, p), text);
    }
    const curl = join(c.dir, "bin", "curl");
    writeFileSync(
      curl,
      `#!/usr/bin/env bash\nout=""; while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done\nf="${up}/\${1#https://raw.githubusercontent.com/}"\n[ -f "$f" ] && cp "$f" "$out" || exit 22\n`,
    );
    chmodSync(curl, 0o755);
  }
  const pinned = () => JSON.parse(readFileSync(resolve("engine/standards/sources.json"), "utf8")) as {
    sources: { id: string; repo: string; branch: string; files: string[] }[];
  };
  it("a source that matches its pin costs nothing: no change reported", () => {
    const c = setup();
    const s = pinned().sources[0];
    // serve content whose hash differs, then compare against a pins file that already holds that hash
    fakeNet(c, { [`${s.repo}/${s.branch}/${s.files[0]}`]: "same\n" });
    const h = execFileSync("bash", ["-c", "printf 'same\\n' | sha256sum | cut -d' ' -f1"], { encoding: "utf8" }).trim();
    const pins = JSON.parse(readFileSync(resolve("engine/standards/sources.json"), "utf8"));
    pins.sources = [{ ...s, pins: { [s.files[0]]: h } }];
    mkdirSync(join(c.root, ".factory", "standards"), { recursive: true });
    writeFileSync(join(c.root, ".factory", "standards", "pins.json"), JSON.stringify(pins));
    expect(sh(c, "standards_check").out.trim()).toBe("");
  });
  it("a changed source is reported, re-digested by one agent run, and re-pinned", () => {
    const c = setup();
    const s = pinned().sources[0];
    fakeNet(c, { [`${s.repo}/${s.branch}/${s.files[0]}`]: "new upstream text\n" });
    const r = sh(
      c,
      `run_agent(){ printf '\\n- New rule about naming things clearly in every file you touch, always and everywhere in code.\\n' >>"$1/digest/general.md"; LAST_OUT=/dev/null; return 0; }
limit_hit(){ return 1; }
changed="$(standards_check)"; echo "CHANGED:$changed"
standards_refresh "$changed"
echo "AGAIN:$(standards_check)"`,
    );
    expect(r.out).toContain(`CHANGED:${s.id} ${s.files[0]}`);
    expect(r.out).toContain("AGAIN:");
    expect(r.out.split("AGAIN:")[1].trim()).not.toContain(s.id);
    const local = join(c.root, ".factory", "standards");
    expect(readFileSync(join(local, "digest", "general.md"), "utf8")).toContain("New rule about naming");
    expect(existsSync(join(local, "pins.json"))).toBe(true);
  });
  it("an unusable agent result (empty digest) is ignored and the pin stays", () => {
    const c = setup();
    const s = pinned().sources[0];
    fakeNet(c, { [`${s.repo}/${s.branch}/${s.files[0]}`]: "new upstream text\n" });
    const r = sh(
      c,
      `run_agent(){ : >"$1/digest/general.md"; LAST_OUT=/dev/null; return 0; }
limit_hit(){ return 1; }
standards_refresh "$(standards_check)"; echo "AGAIN:$(standards_check)"`,
    );
    expect(r.out).toContain(`AGAIN:${s.id} ${s.files[0]}`);
  });
  it("the weekly check runs once and notes a change without the agent when STANDARDS_AUTOREFRESH=0", () => {
    const c = setup();
    const s = pinned().sources[0];
    fakeNet(c, { [`${s.repo}/${s.branch}/${s.files[0]}`]: "new upstream text\n" });
    const r = sh(c, `standards_tick; standards_tick; cat "$STATE/digest-events.jsonl"`, { STANDARDS_AUTOREFRESH: "0" });
    expect(r.out.match(/changed upstream/g)).toHaveLength(1);
  });
});

describe("Claude Code rules from the digests", () => {
  it("writes one rule file per digest, each limited to matching paths", () => {
    const c = setup();
    const r = sh(c, `standards_rules "${c.dir}/rules"`);
    expect(r.out).toContain("wrote 5 rule files");
    const react = readFileSync(join(c.dir, "rules", "code-quality-react.md"), "utf8");
    expect(react).toMatch(/^---\npaths:\n  - "\*\*\/\*\.\{tsx,jsx\}"\n---\n/);
    expect(react).toContain("# React and Next.js");
    const sec = readFileSync(join(c.dir, "rules", "code-quality-security.md"), "utf8");
    expect(sec).toContain('"supabase/**"');
  });
  it("a refreshed local digest wins over the engine's", () => {
    const c = setup();
    const local = join(c.root, ".factory", "standards", "digest");
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, "python.md"), "# Python\n- refreshed rule\n");
    sh(c, `standards_rules "${c.dir}/rules"`);
    expect(readFileSync(join(c.dir, "rules", "code-quality-python.md"), "utf8")).toContain("refreshed rule");
  });
});
