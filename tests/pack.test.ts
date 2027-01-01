import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The docs and skills pack that init copies into a project. Every agent that reads the open skills format
// (Claude Code, Copilot CLI, OpenCode, Codex) needs a name and a description in the frontmatter.
const PACK = resolve("pack");
const SKILLS = join(PACK, "skills");
const skills = readdirSync(SKILLS).sort();
const front = (name: string): Record<string, string> => {
  const text = readFileSync(join(SKILLS, name, "SKILL.md"), "utf8");
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  return Object.fromEntries(
    m[1].split("\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]),
  );
};

describe("skills pack", () => {
  it("has the general and the factory skills", () => {
    expect(skills).toEqual(
      [
        "architecture-check",
        "factory",
        "factory-setup",
        "implement",
        "plan",
        "prove-it",
        "regression-test",
        "review",
        "ship",
        "split-ticket",
        "write-adr",
        "write-brief",
        "write-pr",
      ].sort(),
    );
  });
  it.each(skills)("%s has a kebab-case name that matches its folder and a one-line description", (s) => {
    const f = front(s);
    expect(f.name).toBe(s);
    expect(f.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(f.description.length).toBeGreaterThan(40);
    expect(f.description.length).toBeLessThan(1024);
    expect(f.description).not.toMatch(/: /); // a plain YAML scalar may not hold ": "
  });
  it("AGENTS.md routes to every skill", () => {
    const agents = readFileSync(join(PACK, "AGENTS.md"), "utf8");
    for (const s of skills) expect(agents).toContain(`\`${s}\``);
  });
  it("CLAUDE.md imports AGENTS.md so both agents read the same rules", () => {
    expect(readFileSync(join(PACK, "CLAUDE.md"), "utf8").split("\n")[0]).toBe("@AGENTS.md");
  });
  it("the engine's prompts name skills, not one agent's slash commands", () => {
    const src = ["implement.sh", "pr.sh"].map((f) => readFileSync(resolve("engine/modules", f), "utf8")).join("\n");
    expect(src).toContain("Use the implement skill");
    expect(src).toContain("Use the write-pr skill");
    expect(src).not.toMatch(/"\/(implement|pr)\b/);
  });
});
