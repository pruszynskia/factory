---
name: ship
description: Take a reviewed branch to merged - checks green, pull request open, review findings answered, merge when allowed, main verified after. Use when a change is ready to go out.
---

# Ship a change

1. Run the project's checks and tests (see `AGENTS.md`). Fix anything red; never switch a test off.
2. Make sure the branch is on current main (merge main in; do not rewrite shared history).
3. Open or update the pull request (`write-pr` skill). Link the issue.
4. Wait for CI. A red check: find the root cause and fix it. "Flaky" is not a root cause.
5. Answer every review finding: fix it, or dispute it with evidence.
6. Merge only when CI is green and the merge policy allows it: risky paths (data, auth, money, privacy) wait for a human.
7. After the merge, check main is green. If main broke, revert first, investigate second.
