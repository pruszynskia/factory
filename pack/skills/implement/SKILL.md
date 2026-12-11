---
name: implement
description: Build one issue test-first, with a test named after each acceptance criterion and proof that each test can fail. Use when implementing a ticket, a brief or a bug fix.
---

# Implement a ticket

1. Read the brief and the owner's comments first (`gh issue view N --comments`). Work only on this issue.
2. Read `docs/CODING_STANDARDS.md` and `docs/ARCHITECTURE.md`. Decide where each new file goes before you write it.
3. For each acceptance criterion, write the test first, named after it: `it("AC1: ...")`. Run it and watch it fail.
4. Write the smallest code that makes it pass. Keep functions and files under their caps; split before you pass one.
5. **Prove each test.** Break the line the test guards, run only that test, confirm it fails, restore the line.
   List the mutation-checked ACs in the commit body.
6. Run the project's checks and tests (see `AGENTS.md`). Both must pass.
7. Commit with a conventional message that mentions the issue: `feat(area): what changed (#N)`.

If something blocks you (missing information, a dependency not on the allowlist, a brief that contradicts the docs),
stop and write the reason to `.factory-blocked.md` instead of guessing. Do not review your own work: an independent
review follows.
