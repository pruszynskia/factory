# Review guide

Used by every reviewer, human or agent. Standards: `CODING_STANDARDS.md`. Product rules: `AGENTS.md`.

## Blocking (must be fixed before merge)
- An acceptance criterion is not met, or no test really proves it (the test would still pass with the feature broken).
- A product rule is broken.
- Security or privacy: missing tenant scoping, a secret in code, an unvalidated external input, a non-idempotent
  webhook, personal data in logs, analytics, errors or URLs.
- An import rule is broken, or a dependency was added outside the allowlist.
- Failing or switched-off checks or tests.

## Notes (do not block)
Naming, small simplifications, missing comments, style, ideas for later. A file past its soft cap, a technical-kind
folder, a module with two reasons to change.

## Checklist
1. Read the issue brief: goal, AC1…ACn, "good looks like", "bad looks like".
2. For each AC, find the code and the test that proves it.
3. Walk the "bad looks like" list against the diff.
4. Read the diff for design: right layer, small public entry, no duplicated logic, no dead code, right folder.
5. Tests: names carry AC IDs, behaviour not internals, no network.

## Verdict format
`.review.json`: `{"blocking": ["..."], "notes": ["..."]}`. An empty `blocking` list approves.

Each blocking item is one string: `[kind] path:line: failing scenario → fix`.
- `kind`: `ac`, `test`, `sec`, `privacy` or `rule` (a product rule).
- The failing scenario is concrete: the input or the steps, and the wrong result.
- An item with no failing scenario is a note.

Example: `[privacy] src/billing/server/charge.ts:41: a declined card logs the full card holder name → log the payment id only`.

## Re-review
After a fix, a new reviewer judges only the fix: is each previous finding fixed or validly disputed (with evidence in
`.review-reply.md`), and does the fix add a new blocking problem?
