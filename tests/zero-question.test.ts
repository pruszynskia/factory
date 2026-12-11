import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brief, calls, setup, sh } from "./harness";
import { edits, issue, questions, refine, script, sessions, withQuestions } from "./zero-harness";

describe("questions with proposals are accepted", () => {
  const go = (env: Record<string, string> = {}, labels: string[] = []) => {
    const c = setup();
    issue(c, labels);
    script(c, {
      "brief-1": withQuestions(questions()),
      "res-1": "RESULT: QUESTIONS",
      "brief-2":
        brief(2, "none") + "\n## Assumptions (auto-accepted)\nQ: currency -> accepted: EUR\n",
      "res-2": "RESULT: READY",
    });
    return { c, out: refine(c, env).out };
  };
  it("AC1: the same session is told the owner accepts all and the brief is published as READY, with no needs-info", () => {
    const { c } = go();
    const s = sessions(c);
    expect(s).toHaveLength(2);
    expect(s[1]).toContain("resume=1");
    expect(s[1]).toContain("Assumptions (auto-accepted)");
    expect(s[1]).toContain("accepts every Proposal");
    expect(edits(c)).toContain("--add-label brief-ready");
    expect(edits(c)).not.toContain("needs-info");
    expect(calls(c).some((l) => l.includes("QUESTIONS"))).toBe(false);
  });
  it("AC1: what was accepted is commented on the issue and kept for the digest", () => {
    const { c } = go();
    expect(calls(c).join("\n")).toContain("auto-accepted (Refiner proposals)");
    const rows = readFileSync(join(c.root, ".factory", "accepted.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(JSON.parse(rows[0] ?? "{}")).toMatchObject({ issue: "7", kind: "Refiner proposals" });
    expect(rows[0]).toContain("Proposal: EUR");
  });
  it("AC1: a question with no Proposal goes to the owner as before", () => {
    const c = setup();
    issue(c);
    script(c, {
      "brief-1": withQuestions("- Which currency?\n  Proposal: EUR\n- Show names?\n"),
      "res-1": "RESULT: QUESTIONS",
    });
    refine(c);
    expect(sessions(c)).toHaveLength(1);
    expect(edits(c)).toContain("--add-label needs-info");
  });
});

describe("when the proposals cannot be accepted", () => {
  it("AC1: when the resumed session does not deliver a clean READY the questions go to the owner", () => {
    const c = setup();
    issue(c);
    script(c, {
      "brief-1": withQuestions(questions()),
      "res-1": "RESULT: QUESTIONS",
      "brief-2": withQuestions(questions()),
      "res-2": "RESULT: READY",
    });
    refine(c);
    expect(edits(c)).toContain("--add-label needs-info");
    expect(existsSync(join(c.root, ".factory", "accepted.jsonl"))).toBe(false);
  });
  it("AC5: no-auto and AUTO_ANSWER=0 behave as today", () => {
    for (const [env, labels] of [
      [{ AUTO_ANSWER: "0" }, []],
      [{}, ["no-auto"]],
    ] as const) {
      const c = setup();
      issue(c, [...labels]);
      script(c, { "brief-1": withQuestions(questions()), "res-1": "RESULT: QUESTIONS" });
      refine(c, { ...env });
      expect(sessions(c)).toHaveLength(1);
      expect(edits(c)).toContain("--add-label needs-info");
    }
  });
});

describe("questions_all_proposed", () => {
  const check = (text: string) =>
    sh(
      setup(),
      `questions_all_proposed <<'EOF'\n## Open questions\n${text}\n\n## Next\nEOF\necho rc=$?`,
    ).out.trim();
  it("needs a Proposal after every question, in bullets or numbered lists", () => {
    expect(check(questions())).toBe("rc=0");
    expect(check("1. A?\n   Proposal: yes\n2) B?\n   Proposal: no")).toBe("rc=0");
    expect(check("- A? Proposal: inline")).toBe("rc=1");
    expect(check("- A?\n- B?\n  Proposal: x")).toBe("rc=1");
    expect(check("none")).toBe("rc=1");
  });
});
