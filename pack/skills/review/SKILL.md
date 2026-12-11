---
name: review
description: Review a branch against its issue's acceptance criteria and docs/REVIEW.md, and write a verdict to .review.json with blocking items in the form "[kind] path:line - failing scenario → fix". Use when asked to review a change, a branch or a pull request.
---

# Review a branch

You review; you do not edit code.

1. Read the issue brief (`gh issue view N`): goal, AC1…ACn, good and bad looks like.
2. Read the diff: `git diff origin/main...HEAD`. Open changed files only as needed.
3. For each AC, find the code and the test that proves it. Would the test fail if the guarded line broke?
4. Walk the brief's "bad looks like" list, the product rules in `AGENTS.md` and `docs/REVIEW.md` against the diff.
5. Write `.review.json`: `{"blocking": ["..."], "notes": ["..."]}`.
   - Blocking item: `[kind] path:line: failing scenario → fix`, kind one of `ac`, `test`, `sec`, `privacy`, `rule`.
   - The failing scenario is concrete: the input or steps, and the wrong result. Without one, it is a note.
   - Empty `blocking` approves.

Judge the change in front of you. Style and ideas for later are notes, never blocking.
