---
name: write-pr
description: Write a pull request description for the current branch - what changed, why, how each acceptance criterion is proven, and risk. Use when opening or updating a pull request.
---

# Write a pull request description

Read the issue (`gh issue view N`) and the diff (`git diff origin/main...HEAD`, `git log origin/main..HEAD`). Then write:

```markdown
## What
One or two sentences: what a user or developer can do now.

## Why
The issue it closes and the reason, in one line.

## How it is proven
| AC | Test |
|---|---|
| AC1 | `path/to/test` "AC1: ..." |

## Risk
normal, or high with one line why. Anything a reviewer should look at first.
```

Plain words, no marketing. If the diff is over about 400 lines, say why. Write the body to the file you were given
(the factory uses `.pr-body.md`).
