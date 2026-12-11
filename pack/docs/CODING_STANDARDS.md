# Coding standards

Written for a human developer first: a new developer opens the repo and finds what they expect. Rules marked **[tool]**
are enforced by `{{CHECK_CMD}}` or `{{TEST_CMD}}`; the rest are checked in review. Stack-specific rules live in the
sections marked *(stack)*: fill them in for this project.

## 1. Structure
- Code is organised by feature, not by file type. See `ARCHITECTURE.md`.
- Imports go one way (for example `app` → `features` → `lib`). Never backwards, never in a circle.
- A feature exposes a small public entry (an `index` file or module). Other code imports only that, never the internals.
- A file belongs in a feature if it would be deleted together with that feature.

## 2. Naming
- Name by what a thing is for in the domain (see `GLOSSARY.md`), not by how it is built: `shortlist`, not `resultList2`.
- Follow the language's own conventions for files, types, functions and constants. *(stack)*
- The file name tells the kind of file (a job, a store, a handler) instead of a type folder (`utils/`, `helpers/`).

## 3. Types and validation
- Strict types on. No escape hatches (`any`, unchecked casts) without a comment saying why it is safe.
- One source of truth for a shape: derive the type from the schema, never write both by hand.
- All external input (requests, files, webhooks, AI output) is validated before use.
- Model states with tagged unions, not boolean flags.

## 4. Functions and files
- Functions aim for under 40 lines (hard 60), at most 3 parameters (more: pass an object), early returns, no nested
  conditional expressions. Tests are exempt from the function-length limit.
- File size caps count code lines (blanks and comments skipped). Over the hard cap fails the checks. **[tool]**

| Kind | Soft (review note) | Hard (error) |
|---|---|---|
| source file | 150 | 250 |
| UI component | 120 | 200 |
| test file | 200 | 300 |

- One reason to change per module. If you cannot name it in one sentence, split it. Do not split below the soft cap just
  to split.
- A folder holds at most 15 files, grouped by sub-domain (see `ARCHITECTURE.md`).
- No dead code, no commented-out code, no unused exports. **[tool]**
- Never switch off a size or complexity rule for one file: split it instead.

## 5. Errors
- Expected failures return a typed result. Throw only for bugs and broken invariants.
- Never swallow an error silently. Log enough to act on it, and never personal data.

## 6. Data and security
- Database access only in the data layer of a feature. *(stack)*
- Schema changes are small, forward-only migrations, never edited after they were applied.
- Every query that reads tenant data is scoped to the caller's tenant, and a test proves another tenant cannot read it.
- Webhooks verify their signature and are idempotent. Secrets only from the environment, never in code, logs or tests.

## 7. Tests
- Test behaviour through a module's public interface, not its internals.
- Each acceptance criterion `ACn` from the issue appears in a test name: `it("AC2: refuses an expired link")`.
- No real network, no real AI calls, no sleeps. Fix flaky tests, do not retry them.

### Tests that prove nothing
Before you commit, break the line each AC test guards, run only that test, confirm it fails, then restore the line.
Name the mutation-checked ACs in the commit body. Watch for:
- an isolation check ("sees nothing") with no row seeded on the other side;
- an AC that names a condition while the test only covers a helper below it;
- asserting on the mock's own return value, or snapshot-only tests;
- unawaited promises, so the assertion runs before the data arrives;
- a `catch` that swallows every error, or "is defined" as the only assertion;
- a boundary (`<` vs `<=`, tie, empty, zero) with no test on both sides.

### Browser verification
UI tickets may get a headless browser. Use it to compare each screen with its design and to check console and network
errors, never instead of an end-to-end test. Localhost and seeded fake data only.

## 8. Comments and docs
- Comment the why, not the what. A TODO carries an issue number.
- A structural decision gets a short ADR in `docs/adr/` (context, decision, consequences).
- New domain words go into `GLOSSARY.md`.

## 9. Git
- Conventional commits: `feat(area): what changed (#12)`. One issue per branch and per pull request.
- Feature changes never touch agent instructions, CI workflows or the factory.
