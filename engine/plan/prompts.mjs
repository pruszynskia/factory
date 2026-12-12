// The prompts for the agent's two jobs: research (web, expensive) and roadmap (reads the repo, cheap).
import { PLAN_SCHEMA, RESEARCH_SCHEMA } from "./model.mjs";

const OUT = (id, what) => `.factory/plans/${id}-${what}`;
export const outFile = (id, stage) => OUT(id, stage === "research" ? "research.json" : "plan.json");

export function researchPrompt(st, { searches = 12 } = {}) {
  return `You research the market for a new product. Idea from the owner:

${st.idea}

Use web search, at most ${String(searches)} searches in total, and read only the pages you need. Find the best-selling or most used apps that do the same or nearly the same job: who they are, what they charge, how they make money, what their users praise and what they complain about (store reviews, forums). Then find the gaps and name the features that would let a new app beat them.
Rules:
- Facts only. If you could not verify a price or a claim, write "unknown" instead of guessing, and keep only real URLs in sources.
- 3 to 8 competitors, 3 to 6 gaps, 3 to 6 differentiators.
- Offer 3 to 5 business models that fit this idea, each with 2 to 4 concrete pricing options, so the owner can choose. Say which you recommend and why it can compete.
Write the result as JSON, exactly this shape, to ${OUT(st.id, "research.json")} using the Edit tool (create the file), and nothing else:
${RESEARCH_SCHEMA}
Finish with one line: RESULT: DONE`;
}

export function roadmapPrompt(st, { research, max, repo }) {
  const a = st.answers;
  const choices = st.kind === "app" ? `\nThe owner chose: business model "${String(a.model)}", pricing "${String(a.pricing)}"${a.stack ? `, boilerplate "${a.stack}"` : ""}. Plan the features that model needs (accounts, billing, limits) as issues too.` : "";
  const digest = research
    ? `\nMarket research (already done, do not repeat it):\n${JSON.stringify({ competitors: research.competitors.map((c) => ({ name: c.name, pricing: c.pricing, weaknesses: c.weaknesses })), gaps: research.gaps, differentiators: research.differentiators }, null, 1)}\nTurn the differentiators into issues labelled "differentiator", and plan so the app beats these competitors, not only matches them.`
    : "";
  const kind = {
    app: `a NEW APP. Milestones: MVP (the smallest thing people would use), Differentiators, Growth and polish.${a.stack ? ` The first issue is the project scaffold for "${a.stack}" (the repo only has a README, .gitignore and the factory set up); everything else is blocked by it.` : " The first issue is the project scaffold; everything else is blocked by it."}`,
    feature: "a NEW FEATURE in the existing project. Read AGENTS.md and the docs first, so the issues fit the architecture. Usually 1 to 3 milestones.",
    bug: "a BUG FIX in the existing project. Read AGENTS.md and the code involved. Start with an issue that adds a failing test reproducing the bug, then the fix. Usually 1 to 4 issues in one milestone.",
  }[st.kind];
  return `You turn an idea into a plan of GitHub issues for an automated builder. The idea is ${kind}

Idea from the owner:
${st.idea}
${choices}${digest}
${repo ? `\nThe project's repo is ${repo}. Run 'gh issue list -R ${repo} --state open --limit 100' and do not plan what an open issue already covers.\n` : ""}
Rules for the issues:
- At most ${String(max)} issues. Each one is one pull request: one feature, at most 8 acceptance criteria. Split anything bigger.
- Acceptance criteria are testable: "Given ... when ... then ...". Every threshold or ordering gets its own criterion naming the boundary.
- blockedBy lists the issue keys that must be done first; no cycles.
- Risk is "high" for migrations, auth, payments or personal data.
- Write for a builder who has not seen the research: each issue stands alone.
${st.feedback ? `\nThe owner read the previous plan and asked for these changes. Apply them:\n${st.feedback}\n` : ""}
Write the plan as JSON, exactly this shape, to ${OUT(st.id, "plan.json")} using the Edit tool (create the file), and nothing else:
${PLAN_SCHEMA}
Finish with one line: RESULT: DONE`;
}
