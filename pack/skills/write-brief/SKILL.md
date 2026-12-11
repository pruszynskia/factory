---
name: write-brief
description: Turn a one-line issue into a brief with goal, scope and numbered acceptance criteria (AC1, AC2, ...) that a builder can implement and test. Use when an issue is new, vague or missing acceptance criteria.
---

# Write a brief

1. Read `AGENTS.md`, `docs/ISSUE-BRIEF-TEMPLATE.md` and the docs it points to, then the issue with its comments
   (`gh issue view N --comments`) and any issue it mentions.
2. Fill the template. Facts come from the repo and the issue; anything you inferred goes under **Assumptions**.
3. Acceptance criteria are testable and numbered: `AC1: Given ... when ... then ...`. Every comparison, threshold,
   ordering or tie gets its own AC naming the operator and the boundary.
4. **Good looks like** and **Bad looks like** are concrete and observable, and use the product rules where they apply.
5. Set `Risk: high` when the change touches data migrations, auth, money or privacy.
6. Only real owner decisions go under **Open questions**, each ending with `Proposal: <your recommended answer>`.
7. More than about 8 ACs or more than 3 features: use the `split-ticket` skill instead of writing one brief.

Done when: every AC can become a test name, and a builder needs no answer from you to start.
